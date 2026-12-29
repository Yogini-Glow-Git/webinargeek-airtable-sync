import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { once } from "node:events";
import { processQuizLead, confirmQuizLead, getQuizResult } from "../lib/quizLead.js";
import { quizPlunkDeps } from "../lib/quizPlunk.js";

const TOKEN = "a".repeat(48), CODE = "c".repeat(48), BASE = "https://dein-test.yogini-glow.de", PLAN = `${BASE}/plan/p.pdf`;
const CHECK = "0b9f6a52-5b1e-4b7e-9d51-0f7f3a1c2d3e";
const felder = (mehr = {}) => ({
  lead_id: "quiz_anna@test.de", email: "anna@test.de", first_name: "Anna", phone: "+491701234567", doi_status: "offen", doi_token: TOKEN,
  quiz_punkte: "42 | schwaechste=vertrauen | gefunden20", quiz_profil: `version: sc-2027-2\nprioritaet: ja\nwhatsapp_einwilligung: ja\ncheck: ${CHECK}`,
  quiz_antworten: "q1: gross,klein\nq2: miete\nq13: nein\nq99: fremd", utm_source: "facebook", ...mehr,
});
/** Ein Lead im Speicher statt Airtable. */
function speicher(f = felder()) {
  const lead = { id: "rec1", fields: f }, upd = [];
  const kopie = () => ({ id: lead.id, fields: { ...lead.fields } });
  return { lead, upd, findLead: async () => kopie(), createLead: async () => assert.fail("kein neuer Lead"),
    findByToken: async (t) => (t === lead.fields.doi_token ? kopie() : null), findByCode: async (c) => (c === lead.fields.ergebnis_code ? kopie() : null),
    updateLead: async (_, neu) => { await new Promise((r) => setTimeout(r, 5)); upd.push(neu); Object.assign(lead.fields, neu); } };
}
const check = (antworten) => ({ firstname: "Anna", email: "anna@test.de", consent: true, quiz_version: "sc-2027-2", score: 80, schwaechste: "spezial", saeulen: {}, antworten, event_id: CHECK });

test("Code entsteht bei der Bestaetigung, ist eigenstaendig und bleibt bei Testwiederholung gleich", async () => {
  const deps = speicher();
  const r = await confirmQuizLead({ token: TOKEN, public_url: BASE }, { deps });
  const code = deps.lead.fields.ergebnis_code;
  assert.match(code, /^[a-f0-9]{48}$/); assert.notEqual(code, TOKEN);
  assert.equal(deps.upd[0].doi_status, "bestaetigt"); assert.equal(deps.upd[0].ergebnis_code, code);
  assert.equal(r.ergebnis_url, `${BASE}/ergebnis?c=${code}`);
  await processQuizLead(check({ q1: "land" }), { deps, log: { log() {} } });
  assert.equal(deps.lead.fields.ergebnis_code, code);
  assert.deepEqual((await getQuizResult({ code }, { deps })).antworten, { q1: "land" }, "zeigt das neueste Ergebnis");
  assert.equal((await confirmQuizLead({ token: TOKEN, public_url: BASE }, { deps })).ergebnis_url, r.ergebnis_url);
});

test("Vorhandener Code wird nie ueberschrieben, frueher Bestaetigte bekommen keinen", async () => {
  const a = speicher(felder({ ergebnis_code: CODE }));
  assert.equal((await confirmQuizLead({ token: TOKEN, public_url: BASE }, { deps: a })).ergebnis_url, `${BASE}/ergebnis?c=${CODE}`);
  assert.equal("ergebnis_code" in a.upd[0], false);
  const b = speicher(felder({ doi_status: "bestaetigt" }));
  assert.equal("ergebnis_url" in (await confirmQuizLead({ token: TOKEN, public_url: BASE }, { deps: b })), false);
  assert.equal(b.upd.length, 0);
});

test("Doppelklick: ein Code, ein Event, beide Antworten mit demselben Link", async () => {
  const deps = speicher(); let events = 0;
  deps.trackConfirmed = async () => { events++; return true; };
  const [x, y] = await Promise.all([1, 2].map(() => confirmQuizLead({ token: TOKEN, plan_url: PLAN, public_url: BASE }, { deps })));
  assert.equal(deps.upd.length, 1); assert.equal(events, 1);
  assert.equal(x.ergebnis_url, y.ergebnis_url); assert.equal(y.alreadyConfirmed, true);
});

test("Plunk bekommt ergebnis_url nur bei erlaubter Adresse, die Bestaetigung laeuft immer durch", async () => {
  for (const [public_url, erwartet] of [[BASE, true], [undefined, false], ["https://boese.example", false], ["http://dein-test.yogini-glow.de", false], ["https://yogini-glow.de.boese.example", false], [42, false]]) {
    const deps = speicher(), reqs = [];
    const fetchFn = async (url, o) => { reqs.push({ path: new URL(url).pathname, body: JSON.parse(o.body) }); return Response.json({ found: [], success: true, data: {} }); };
    const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
    const r = await confirmQuizLead({ token: TOKEN, plan_url: PLAN, public_url }, { deps: { ...deps, ...quizPlunkDeps("plunk", { env, fetchFn, templateId: "t" }) } });
    assert.equal(r.ok, true); assert.equal(r.planMailSent, true); assert.equal(deps.lead.fields.doi_status, "bestaetigt");
    const { data } = reqs.find((x) => x.path === "/v1/track").body;
    assert.equal(data.ergebnis_url, erwartet ? `${BASE}/ergebnis?c=${deps.lead.fields.ergebnis_code}` : undefined);
    assert.equal("ergebnis_url" in r, erwartet); assert.equal(data.plan_url, PLAN);
  }
});

test("Ergebnis: genau fuenf Schluessel, nichts Privates", async () => {
  const r = await getQuizResult({ code: CODE }, { deps: speicher(felder({ ergebnis_code: CODE })) });
  assert.deepEqual(r, { ok: true, firstname: "Anna", antworten: { q1: "gross,klein", q2: "miete", q13: "nein" }, quiz_version: "sc-2027-2", check: CHECK });
  assert.doesNotMatch(JSON.stringify(r), /@|49170|facebook|aaaaaaaa|cccccccc/);
});

test("Ergebnis: falsches Format 400, unbekannt oder altes Typ-Quiz ohne Treffer, Fehler ohne Code", async () => {
  const deps = speicher(felder({ ergebnis_code: CODE }));
  for (const code of [undefined, "", "x", CODE.toUpperCase(), CODE + "a", `${CODE}\n`, [CODE], "' OR 1=1"]) await assert.rejects(() => getQuizResult({ code }, { deps }), (e) => e.status === 400);
  assert.equal((await getQuizResult({ code: "d".repeat(48) }, { deps })).ok, false);
  assert.equal((await getQuizResult({ code: CODE }, { deps: speicher(felder({ ergebnis_code: CODE, quiz_profil: "form: online" })) })).ok, false);
  await assert.rejects(() => getQuizResult({ code: CODE }, { deps: { findByCode: async () => { throw new Error(`GET ?f=${CODE} -> 500`); } } }), (e) => !e.message.includes(CODE));
});

test("Route /quiz-result: ohne oder mit falschem Secret 401, falsches Format 400", async (t) => {
  const frei = http.createServer().listen(0, "127.0.0.1"); await once(frei, "listening");
  const port = frei.address().port; frei.close(); await once(frei, "close");
  const kind = spawn(process.execPath, ["server.js"], { cwd: new URL("..", import.meta.url), env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, PORT: String(port), AIRTABLE_TOKEN: "x", AIRTABLE_BASE_ID: "x", QUIZ_SECRET: "geheim" } });
  t.after(() => kind.kill());
  const post = (secret, body) => fetch(`http://127.0.0.1:${port}/quiz-result`, { method: "POST", headers: { "Content-Type": "application/json", ...(secret ? { "X-Internal-Secret": secret } : {}) }, body: JSON.stringify(body) });
  for (let i = 0; ; i++) { try { await post("", {}); break; } catch (e) { if (i > 50) throw e; await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal((await post("", { code: CODE })).status, 401);
  assert.equal((await post("falsch", { code: CODE })).status, 401);
  assert.equal((await post("geheim", { code: "abc" })).status, 400);
});
