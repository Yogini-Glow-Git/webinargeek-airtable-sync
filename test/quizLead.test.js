import test from "node:test";
import assert from "node:assert/strict";
import { QUIZ_FEHLT } from "../lib/quizText.js";
import { planQuizLead, processQuizLead, confirmQuizLead, unsubscribeQuizLead, QUIZ_MAGNET_RECORD_ID } from "../lib/quizLead.js";

const body = () => ({
  firstname: " Anna ", email: " Anna@Test.de ", consent: true, consent_version: "2026-12-15",
  typ_haupt: "U", typ_neben: "A", punkte: { U: 7, A: 2, I: 0, D: 0 },
  profil: { form: "studio_eigen,online", erfahrung: "1_3", einkommen: "" },
  antworten: { q4: "U", q5: "A", fremd: "x" },
  utm: { source: "facebook", medium: "paid", campaign: "test" },
});
const quiet = { log() {} };

test("Plan: Felder, E-Mail klein, lead_id quiz_, Lead-Magnet verlinkt", () => {
  const { fields } = planQuizLead(body());
  assert.equal(fields.lead_id, "quiz_anna@test.de");
  assert.equal(fields.first_name, "Anna");
  assert.equal(fields.funnel_type, "quiz");
  assert.deepEqual(fields.lead_magnet_ref, [QUIZ_MAGNET_RECORD_ID]);
  assert.equal(fields.quiz_punkte, "U7 A2 I0 D0");
  assert.equal(fields.quiz_typ_neben, "A");
  assert.equal(fields.quiz_profil, "form: studio_eigen,online\nerfahrung: 1_3");
  assert.equal(fields.quiz_antworten, "q4: U\nq5: A");
  assert.equal(fields.utm_source, "facebook");
});

test("Plan: UTM-Defaults und kein Nebentyp ohne gueltigen Wert", () => {
  const b = body(); delete b.utm; b.typ_neben = "";
  const { fields } = planQuizLead(b);
  assert.equal(fields.utm_campaign, "direct-organic");
  assert.equal("quiz_typ_neben" in fields, false);
});

test("Plan: lehnt ungueltige Eingaben mit 400 ab", () => {
  for (const mut of [(b) => (b.email = "x"), (b) => (b.consent = false), (b) => (b.typ_haupt = "Z")]) {
    const b = body(); mut(b);
    assert.throws(() => planQuizLead(b), (e) => e.status === 400);
  }
  assert.throws(() => planQuizLead(null), (e) => e.status === 400);
});

test("shadow schreibt nichts, off ignoriert", async () => {
  const deps = { findLead: async () => assert.fail("kein Zugriff"), createLead: async () => assert.fail("nicht schreiben"), updateLead: async () => assert.fail("nicht schreiben") };
  assert.equal((await processQuizLead(body(), { mode: "shadow", deps, log: quiet })).shadow, true);
  assert.equal((await processQuizLead(body(), { mode: "off", deps, log: quiet })).ignored, true);
});

test("live: legt neu an, bei Wiederholung nur Update, registered_at bleibt nur bei bestaetigten", async () => {
  const calls = [];
  const deps = {
    findLead: async () => null,
    createLead: async (f) => { calls.push(["create", f]); return { id: "recNEW" }; },
    updateLead: async (id, f) => { calls.push(["update", id, f]); },
    linkDuplicates: async () => ({ linked: 1 }),
  };
  const r1 = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r1.action, "created");
  assert.equal(r1.duplicateLeadsLinked, 1);
  assert.ok(calls[0][1].registered_at);
  deps.findLead = async () => ({ id: "recOLD", fields: { doi_status: "bestaetigt" } });
  const r2 = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r2.action, "updated");
  assert.equal(calls[1][0], "update");
  assert.equal("registered_at" in calls[1][2], false);
  deps.findLead = async () => ({ id: "recOPEN", fields: { doi_status: "offen", doi_token: "a".repeat(48) } });
  await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.ok(Date.parse(calls[2][2].registered_at) > Date.now() - 60_000, "offen: Loeschfrist beginnt neu");
});

test("live: Fehler beim Duplikat-Check blockiert den Lead nicht", async () => {
  const deps = { findLead: async () => null, createLead: async () => ({ id: "recX" }), updateLead: async () => {}, linkDuplicates: async () => { throw new Error("boom"); } };
  const r = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r.ok, true);
  assert.equal(r.duplicateLeadsLinked, 0);
});

const TOKEN = "a".repeat(48);
test("DOI: neuer Lead bekommt Status offen und Token, Antwort liefert ihn", async () => {
  let written;
  const deps = { findLead: async () => null, createLead: async (f) => { written = f; return { id: "recN" }; }, updateLead: async () => {} };
  const r = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(written.doi_status, "offen");
  assert.match(written.doi_token, /^[a-f0-9]{48}$/);
  assert.equal(r.doiToken, written.doi_token);
});

test("DOI: Wiederholung behaelt Token, bestaetigter Lead bekommt keinen neuen", async () => {
  const upd = [];
  const mk = (fields) => ({ findLead: async () => ({ id: "recO", fields }), createLead: async () => assert.fail(), updateLead: async (id, f) => upd.push(f) });
  const r1 = await processQuizLead(body(), { mode: "live", deps: mk({ doi_status: "offen", doi_token: TOKEN }), log: quiet });
  assert.equal(r1.doiToken, TOKEN);
  assert.equal("doi_token" in upd[0], false);
  const r2 = await processQuizLead(body(), { mode: "live", deps: mk({ doi_status: "bestaetigt", doi_token: TOKEN }), log: quiet });
  assert.equal(r2.doiStatus, "bestaetigt");
  assert.equal("doiToken" in r2, false);
});

test("DOI bestaetigen: setzt Status, ist idempotent, kennt unbekannte und abgemeldete nicht", async () => {
  const upd = [];
  const lead = (st) => ({ id: "recL", fields: { first_name: "Anna", email: "a@t.de", quiz_typ_haupt: "U", quiz_typ_neben: "A", doi_status: st } });
  const deps = (l) => ({ findByToken: async () => l, updateLead: async (id, f) => upd.push(f) });
  const r1 = await confirmQuizLead({ token: TOKEN }, { mode: "live", deps: deps(lead("offen")) });
  assert.equal(r1.alreadyConfirmed, false);
  assert.equal(upd[0].doi_status, "bestaetigt");
  assert.ok(upd[0].doi_confirmed_at);
  assert.equal(r1.typ_haupt, "U");
  const r2 = await confirmQuizLead({ token: TOKEN }, { mode: "live", deps: deps(lead("bestaetigt")) });
  assert.equal(r2.alreadyConfirmed, true);
  assert.equal(upd.length, 1);
  assert.equal((await confirmQuizLead({ token: TOKEN }, { mode: "live", deps: deps(null) })).ok, false);
  assert.equal((await confirmQuizLead({ token: TOKEN }, { mode: "live", deps: deps(lead("abgemeldet")) })).ok, false);
  await assert.rejects(() => confirmQuizLead({ token: "x" }, { mode: "live", deps: deps(null) }), (e) => e.status === 400);
});

test("Abmelden: setzt abgemeldet, idempotent, unbekannter Token und Fehler", async () => {
  const TOKEN = "b".repeat(48);
  const upd = [];
  const deps = (lead) => ({ findByToken: async () => lead, updateLead: async (id, f) => { upd.push(f); } });
  const mk = (s) => ({ id: "recX", fields: { doi_status: s } });
  const r1 = await unsubscribeQuizLead({ token: TOKEN }, { mode: "live", deps: deps(mk("bestaetigt")) });
  assert.deepEqual(r1, { ok: true, alreadyUnsubscribed: false });
  assert.deepEqual(upd, [{ doi_status: "abgemeldet" }]);
  const r2 = await unsubscribeQuizLead({ token: TOKEN }, { mode: "live", deps: deps(mk("abgemeldet")) });
  assert.equal(r2.alreadyUnsubscribed, true);
  assert.equal(upd.length, 1);
  assert.equal((await unsubscribeQuizLead({ token: TOKEN }, { mode: "live", deps: deps(null) })).ok, false);
  assert.equal((await unsubscribeQuizLead({ token: TOKEN }, { mode: "shadow", deps: deps(mk("offen")) })).ignored, true);
  await assert.rejects(() => unsubscribeQuizLead({ token: "x" }, { mode: "live", deps: deps(null) }), (e) => e.status === 400);
});

test("Plan Sichtbarkeits-Check: nutzt bestehende Felder, WhatsApp in phone, kein Typ", () => {
  const { fields } = planQuizLead({
    firstname: "Anna", email: "Anna@Test.de", whatsapp: "4915112345678", consent: true, consent_whatsapp: true, consent_version: "2026-12-21-sc",
    quiz_version: "sc-2027-1", score: 62, schwaechste: "vertrauen", prioritaet: true,
    saeulen: { gefunden: 25, vertrauen: 12, erwaehnt: 0, spezial: 25 }, antworten: { q1: "gross", q5: "google,instagram", fremd: "x" },
    utm: { source: "facebook" },
  });
  assert.equal(fields.quiz_punkte, "62 | schwaechste=vertrauen | gefunden25 vertrauen12 erwaehnt0 spezial25");
  assert.equal(fields.phone, "+4915112345678");
  assert.match(fields.quiz_profil, /prioritaet: ja\nwhatsapp_einwilligung: ja/);
  assert.equal(fields.quiz_antworten, "q1: gross\nq5: google,instagram");
  assert.equal("quiz_typ_haupt" in fields, false);
  assert.throws(() => planQuizLead({ email: "a@b.de", consent: true, quiz_version: "sc-2027-1", schwaechste: "x" }), (e) => e.status === 400);
});

/* ---------- Test erst nach der Buchung ---------- */
const check27 = (mehr = {}) => ({ firstname: "Anna", email: "Anna@test.de", consent: true, consent_whatsapp: true, whatsapp: "491701234567", quiz_version: "sc-2027-2", score: 42, schwaechste: "vertrauen", saeulen: { gefunden: 20, vertrauen: 5, erwaehnt: 12, spezial: 5 }, antworten: { q1: "klein", q12: "nische" }, event_id: "0b9f6a52-5b1e-4b7e-9d51-0f7f3a1c2d3e", ...mehr });
const FEHLT_ALT = "Zu dieser E-Mail und Telefonnummer gibt es kein Ergebnis aus dem Sichtbarkeits-Check. Vielleicht hat sie im Test eine andere Adresse angegeben.";
function nachDeps(calls, existing = null) {
  const neu = {}, leads = [], alarm = [];
  return { neu, leads, alarm, findLead: async () => existing, createLead: async (f) => { leads.push(f); return { id: "recL" }; }, updateLead: async (_, f) => { leads.push(f); }, findOpenQuizCalls: async () => calls, updateCall: async (id, f) => { neu[id] = f; }, alert: async (t) => { alarm.push(t); } };
}
test("Nachtragen: Kennung steht am Lead, Ergebnis kommt an passende Termine, fremde bleiben unberührt", async () => {
  const mk = (id, f) => ({ id, fields: { quiz_ergebnis: QUIZ_FEHLT, ...f } });
  const calls = [mk("mail", { booking_email: "ANNA@test.de" }), mk("tel", { booking_email: "b@test.de", phone: "+49 170 1234567" }), mk("fremd", { booking_email: "c@test.de", phone: "+49 170 7654321" }), mk("leer", { booking_email: "", phone: "" }), mk("alt", { booking_email: "anna@test.de", quiz_ergebnis: FEHLT_ALT }), mk("schon", { booking_email: "anna@test.de", quiz_ergebnis: "BRIEFING\nWer: x" })];
  for (const existing of [null, { id: "recL", fields: { doi_status: "bestaetigt" } }]) {
    const deps = nachDeps(calls, existing);
    assert.equal((await processQuizLead(check27(), { deps, log: quiet })).ok, true);
    assert.match(deps.leads[0].quiz_profil, /^version: sc-2027-2\n[^]*\ncheck: 0b9f6a52-5b1e-4b7e-9d51-0f7f3a1c2d3e$/);
    assert.deepEqual(Object.keys(deps.neu).sort(), ["alt", "mail", "tel"]);
    assert.match(deps.neu.mail.quiz_ergebnis, /^BRIEFING[^]*Score: 42 von 100/);
  }
});
test("Nachtragen: Fehler verliert den Lead nicht, ungültige Kennung wird nicht gespeichert", async () => {
  const deps = { ...nachDeps([]), findOpenQuizCalls: async () => { throw new Error("weg"); } };
  assert.equal((await processQuizLead(check27({ event_id: "a b" }), { deps, log: quiet })).ok, true);
  assert.equal(deps.alarm.length, 1); assert.equal(/check:/.test(deps.leads[0].quiz_profil), false);
});
