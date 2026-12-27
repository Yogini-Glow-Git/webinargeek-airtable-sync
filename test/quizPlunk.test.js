import test from "node:test";
import assert from "node:assert/strict";
import { quizFields, quizPlunkDeps, CONTACT_DEFAULTS } from "../lib/quizPlunk.js";
import { processQuizLead, confirmQuizLead, unsubscribeQuizLead } from "../lib/quizLead.js";

const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
const TOKEN = "a".repeat(48), BASE = "https://dein-test.yogini-glow.de", PLAN = `${BASE}/plan/p.pdf`;
function setup({ found = [], fail = "", findHistory } = {}) {
  const reqs = [], alerts = [];
  const fetchFn = async (url, o) => {
    const path = new URL(url).pathname;
    reqs.push({ path, key: o.headers.Authorization, body: JSON.parse(o.body) });
    if (path === fail) return new Response("x", { status: 500 });
    return Response.json(path === "/contacts/lookup" ? { found } : { success: true, data: {} });
  };
  return { reqs, alerts, plunk: quizPlunkDeps("plunk", { env, fetchFn, templateId: "tpl", findHistory, alert: async (...a) => { alerts.push(a); } }) };
}
const body = () => ({
  firstname: "Anna", email: "anna@test.de", consent: true, consent_version: "2026-12-27-sc", quiz_version: "sc-1", score: 45, schwaechste: "vertrauen",
  saeulen: { gefunden: 20, vertrauen: 0, erwaehnt: 25, spezial: 0 }, public_url: BASE,
});
const lead = (over = {}) => ({ id: "rec1", fields: { email: "anna@test.de", first_name: "Anna", doi_status: "offen", consent_version: "2026-12-27-sc", quiz_punkte: "45 | schwaechste=vertrauen | gefunden20", quiz_profil: "version: sc-1\nprioritaet: ja", utm_source: "fb", utm_campaign: "123456", utm_term: "{{ad.name}}", ...over } });
const air = (existing) => ({ findLead: async () => existing, createLead: async () => ({ id: "recN" }), updateLead: async () => {}, findByToken: async () => existing });

test("aus: keine Plunk-Bausteine, Antworten wie bisher", async () => {
  assert.deepEqual(quizPlunkDeps("none", {}), {});
  const r = await processQuizLead(body(), { deps: air(null) });
  assert.equal("doiMailSent" in r, false);
  assert.equal((await confirmQuizLead({ token: TOKEN, plan_url: PLAN }, { deps: air(lead()) })).planMailSent, false);
});

test("Bestaetigungsmail: neuer Kontakt mit Startwerten, nie subscribed, Token nur fuer diese Mail", async () => {
  const s = setup();
  const r = await processQuizLead(body(), { deps: { ...air(null), ...s.plunk } });
  assert.equal(r.doiMailSent, true);
  const send = s.reqs.find((x) => x.path === "/v1/send");
  assert.equal(send.key, "Bearer sk");
  assert.equal("subscribed" in send.body, false);
  assert.equal(send.body.tracking, false);
  assert.deepEqual(send.body.data.confirm_url, { value: `${BASE}/bestaetigen?t=${r.doiToken}`, persistent: false });
  assert.equal(send.body.data.kaeuferin, false);
});

test("Bestaetigungsmail: bekannter Kontakt ohne Startwerte, bestaetigter Lead bekommt keine", async () => {
  const s = setup({ found: ["anna@test.de"] });
  await processQuizLead(body(), { deps: { ...air(null), ...s.plunk } });
  assert.deepEqual(Object.keys(s.reqs[1].body.data), ["vorname", "confirm_url"]);
  const t = setup();
  assert.equal("doiMailSent" in (await processQuizLead(body(), { deps: { ...air(lead({ doi_status: "bestaetigt" })), ...t.plunk } })), false);
  assert.equal(t.reqs.length, 0);
});

test("Plunk-Fehler oder fremde Adresse: Lead bleibt, false plus Meldung ohne E-Mail", async () => {
  const s = setup({ fail: "/v1/send" });
  const r = await processQuizLead(body(), { deps: { ...air(null), ...s.plunk } });
  assert.equal(r.ok, true); assert.equal(r.doiMailSent, false);
  assert.equal(s.alerts.length, 1); assert.doesNotMatch(JSON.stringify(s.alerts), /anna@/);
  const t = setup();
  for (const public_url of ["https://boese.example", "https://yogini-glow.de.boese.example", "http://dein-test.yogini-glow.de", undefined]) {
    assert.equal((await processQuizLead({ ...body(), public_url }, { deps: { ...air(null), ...t.plunk } })).doiMailSent, false);
  }
  assert.equal(t.reqs.length, 0);
});

test("Bestaetigung: Event mit subscribed true, Feldern, Vorgeschichte und Plan-Link", async () => {
  const s = setup({ found: ["anna@test.de"], findHistory: async () => ({ kaeuferin: true }) });
  const r = await confirmQuizLead({ token: TOKEN, plan_url: PLAN }, { deps: { ...air(lead()), ...s.plunk } });
  assert.equal(r.planMailSent, true);
  const { key, body: b } = s.reqs.find((x) => x.path === "/v1/track");
  assert.equal(key, "Bearer pk");
  assert.equal(b.event, "quiz_bestaetigt"); assert.equal(b.subscribed, true);
  const { einwilligung_at, ...data } = b.data;
  assert.ok(Date.parse(einwilligung_at));
  assert.deepEqual(data, { kaeuferin: true, quiz_schwaechste: "vertrauen", quiz_schritt: 2, quiz_schritt_titel: "Vertrauen beweisen", einwilligung_quelle: "quiz-2026-12-27-sc", quiz_punkte: 45, quiz_version: "sc-1", firstname: "Anna", utm_source: "fb", utm_campaign: "id-123456", plan_url: PLAN });
});

test("Bestaetigung: zweiter Klick loest nichts aus, Fehler der Vorgeschichte stoppt nichts, Plunk-Fehler meldet false", async () => {
  const s = setup();
  await confirmQuizLead({ token: TOKEN, plan_url: PLAN }, { deps: { ...air(lead({ doi_status: "bestaetigt" })), ...s.plunk } });
  assert.equal(s.reqs.length, 0);
  const h = setup({ findHistory: async () => { throw new Error("Airtable"); } });
  assert.equal((await confirmQuizLead({ token: TOKEN, plan_url: PLAN }, { deps: { ...air(lead()), ...h.plunk } })).planMailSent, true);
  assert.equal(h.reqs.at(-1).body.data.webinare_angemeldet, CONTACT_DEFAULTS.webinare_angemeldet);
  const f = setup({ fail: "/v1/track" });
  const r = await confirmQuizLead({ token: TOKEN, plan_url: PLAN }, { deps: { ...air(lead()), ...f.plunk } });
  assert.equal(r.ok, true); assert.equal(r.planMailSent, false); assert.equal(f.alerts.length, 1);
});

test("Abmelden: subscribed false nur fuer bekannte Kontakte", async () => {
  const s = setup({ found: ["anna@test.de"] });
  await unsubscribeQuizLead({ token: TOKEN }, { deps: { ...air(lead()), ...s.plunk } });
  assert.deepEqual(s.reqs[1].body, { event: "quiz_abgemeldet", email: "anna@test.de", subscribed: false });
  const u = setup();
  assert.equal((await unsubscribeQuizLead({ token: TOKEN }, { deps: { ...air(lead()), ...u.plunk } })).ok, true);
  assert.equal(u.reqs.length, 1);
});

test("Felder: ohne Punkte Schritt 1", () => assert.equal(quizFields({}, "x").quiz_schritt, 1));
