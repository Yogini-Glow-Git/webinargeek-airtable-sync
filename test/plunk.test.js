import test from "node:test";
import assert from "node:assert/strict";
import { sendEvent, activeCall, kaufFields, kaufFieldsFromDeals, historyFields } from "../lib/plunk.js";
import { processBookingCall, processBookingCancel } from "../lib/bookings.js";
import { processOrderCreated } from "../lib/orders.js";
import { processWaitlistLead } from "../lib/waitlistLead.js";
import { planAbgleich } from "../scripts/plunk-abgleich.js";

const env = { PLUNK_API_URL: "https://plunk.test/", PLUNK_API_KEY: "sk_test", PLUNK_PUBLIC_KEY: "pk_test" };
const quiet = { log() {}, warn() {}, error() {} };
const ID_A = "book_123e4567-e89b-12d3-a456-426614174000", ID_B = "book_123e4567-e89b-12d3-a456-426614174001";
const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString();
const body = (id = ID_A, at = inDays(3)) => ({ fields: { call_id: id, scheduled_at: at, booking_email: "Anna@Test.de", termin_typ: "Warteliste" }, closerName: "Sophia" });
const live = (deps) => ({ mode: "live", deps, log: quiet });
const EASY2 = "Feminine Balance Ausbildung,Hormon Nährstoffguide,Maternity Balance Ausbildung,Zahlungskonditionen: Einmalzahlung";

function plunk({ known = true, status = 200 } = {}) {
  const calls = [];
  return { calls, fetchFn: async (url, init) => {
    const b = JSON.parse(init.body);
    calls.push({ path: new URL(url).pathname, body: b, key: init.headers.Authorization });
    return { ok: status < 400, status, json: async () => (url.endsWith("/lookup") ? { found: known ? b.emails : [] } : { success: true }) };
  } };
}
function airtable(extra = {}) {
  const rows = new Map(), sent = [], alerts = []; let n = 0;
  const deps = {
    findCall: async (id) => rows.get(id) || null,
    createCall: async (f) => { const r = { id: `rec${++n}`, fields: f }; rows.set(f.call_id, r); return r; },
    updateCall: async (id, f) => { Object.assign([...rows.values()].find((r) => r.id === id).fields, f); },
    findCallsByEmail: async (e) => [...rows.values()].filter((r) => r.fields.booking_email === e),
    sendEvent: async (event, email, data) => { sent.push({ event, email, ...data }); return { ok: true }; },
    alert: async (title, d) => { alerts.push({ title, ...d }); },
    ...extra,
  };
  return { deps, sent, alerts };
}

test("sendEvent: bekannter Kontakt bekommt Event und Felder, ohne subscribed", async () => {
  const p = plunk();
  await sendEvent("gekauft", "a@test.de", { kaeuferin: true }, { mode: "live", env, fetchFn: p.fetchFn });
  assert.deepEqual(p.calls.map((c) => c.path), ["/contacts/lookup", "/v1/track"]);
  assert.deepEqual(p.calls.map((c) => c.key), ["Bearer sk_test", "Bearer pk_test"]);
  await assert.rejects(sendEvent("gekauft", "a@test.de", {}, { mode: "live", env: { ...env, PLUNK_PUBLIC_KEY: "" }, fetchFn: p.fetchFn }), /PLUNK_PUBLIC_KEY fehlt/);
  assert.deepEqual(p.calls[1].body, { event: "gekauft", email: "a@test.de", data: { kaeuferin: true } });
});
test("sendEvent: unbekannter Kontakt wird nicht angelegt, shadow schreibt nichts, off fragt nicht, Fehler wirft", async () => {
  const u = plunk({ known: false }), s = plunk(), o = plunk();
  const run = (p, mode) => sendEvent("gekauft", "a@test.de", {}, { mode, env, fetchFn: p.fetchFn, log: quiet });
  assert.deepEqual(await run(u, "live"), { skipped: "unknown_contact" });
  await run(s, "shadow"); await run(o, "off");
  assert.deepEqual([u, s, o].map((p) => p.calls.length), [1, 1, 0]);
  await assert.rejects(run(plunk({ status: 500 }), "live"), /HTTP 500/);
});

test("activeCall: Easy2-Termin ohne Status zaehlt, abgesagt, Downsell und Altes nicht", () => {
  const c = (id, f) => ({ id, fields: f });
  assert.equal(activeCall([c("e", { scheduled_at: inDays(2) })]).id, "e");
  assert.equal(activeCall([c("e", { scheduled_at: inDays(-10) })]).id, "e");
  assert.equal(activeCall([c("a", { scheduled_at: inDays(2), termin_status: "abgesagt" }), c("d", { scheduled_at: inDays(-1), termin_typ: "Downsell_ohne_Call" }), c("o", { scheduled_at: inDays(-45) }), c("n", {})]), null);
});
test("Kauf-Felder je Produkt, stornierte und unbestellte Deals zaehlen nicht", () => {
  assert.deepEqual(kaufFields(EASY2, "2026-12-01"), { kaeuferin: true, kauf_feminine_balance: true, kauf_maternity_balance: true, letzter_kauf_at: "2026-12-01" });
  assert.deepEqual(kaufFields("Hormon Yoga Ausbildung (Downsell 490)"), { kaeuferin: true, kauf_hormon_yoga: true });
  assert.equal(kaufFields("").kauf_feminine_balance, true);
  const d = (f) => ({ fields: { product: EASY2, order_date: "2026-12-01", ...f } });
  assert.deepEqual(kaufFieldsFromDeals([d({ deal_stage: "storniert" }), d({ deal_valid_flag: "dead" }), d({ order_date: undefined })]), {});
});

test("Buchung, Storno, nachgeholter Aufruf", async () => {
  const a = airtable();
  await processBookingCall(body(), live(a.deps));
  await processBookingCancel({ call_id: ID_A }, live(a.deps));
  await processBookingCall(body(), live(a.deps)); // meldet einen abgesagten Termin nicht wieder als gebucht
  assert.deepEqual(a.sent.map((s) => [s.event, s.email, s.termin_status]), [["termin_gebucht", "anna@test.de", "gebucht"], ["termin_abgesagt", "anna@test.de", "abgesagt"]]);
});
test("Umbuchung: Storno des alten Termins laesst sie gebucht, mit den Daten des neuen", async () => {
  const a = airtable(), at = inDays(5);
  await processBookingCall(body(), live(a.deps));
  await processBookingCall(body(ID_B, at), live(a.deps));
  await processBookingCancel({ call_id: ID_A }, live(a.deps));
  assert.deepEqual([a.sent.at(-1).termin_status, a.sent.at(-1).termin_at], ["gebucht", at]);
});
test("Plunk-Ausfall kippt die Buchung nicht, Meldung ohne E-Mail-Adresse", async () => {
  const a = airtable({ sendEvent: async () => { throw new Error("kaputt bei anna@test.de"); } });
  const r = await processBookingCall(body(), live(a.deps));
  assert.deepEqual([r.ok, r.plunk.failed, a.alerts.length], [true, true, 1]);
  assert.ok(!JSON.stringify(a.alerts).includes("anna@test.de"));
});

test("Easy2-Bestellung ohne passenden Deal meldet den Kauf trotzdem, shadow und Abbruch nicht", async () => {
  const order = (status = "completed") => ({ id: 1, status, created: 1793461269, customerEmail: "Kauf@Test.de", total: 2690, items: [{ name: "Feminine Balance Ausbildung" }] });
  const a = airtable({ findDealsByEmail: async () => [] });
  await processOrderCreated(order(), { mode: "shadow", deps: a.deps, log: quiet });
  await processOrderCreated(order("cancelled"), { mode: "live", deps: a.deps, log: quiet });
  assert.equal(a.sent.length, 0);
  await processOrderCreated(order(), { mode: "live", deps: a.deps, log: quiet });
  assert.deepEqual([a.sent[0].event, a.sent[0].email, a.sent[0].kauf_feminine_balance], ["gekauft", "kauf@test.de", true]);
});

const entry = { first_name: "Anna", email: "anna@test.de", consent: true, consent_version: "v1" };
function waitlist(findHistory, mailTarget = "plunk") {
  const plans = [], alerts = [];
  const deps = { findLead: async () => null, findLeadsByEmail: async () => [], createLead: async () => ({ id: "rec1" }), linkDuplicates: async () => ({}), sendMail: async (_, p) => { plans.push(p); return {}; }, alert: async (t) => { alerts.push(t); }, findHistory };
  return { plans, alerts, run: () => processWaitlistLead(entry, { mode: "live", mailTarget, deps, log: quiet }) };
}
test("Wartelisten-Eintrag nimmt Termin und Kauf mit, loescht altes gebucht, nur bei Plunk", async () => {
  assert.equal(historyFields([], []).termin_status, "keiner");
  const w = waitlist(async () => historyFields([{ fields: { scheduled_at: inDays(1), termin_typ: "Erstgespräch" } }], [{ fields: { product: EASY2, order_date: "2026-12-01" } }]));
  await w.run();
  assert.equal(w.plans[0].history.termin_status, "gebucht");
  assert.equal(w.plans[0].history.kauf_feminine_balance, true);
  const e = waitlist(async () => assert.fail("nicht fragen"), "easy2");
  await e.run();
  assert.equal(e.alerts.length, 0);
});
test("Wartelisten-Eintrag geht auch ohne Vorgeschichte raus, Team wird gewarnt", async () => {
  const w = waitlist(async () => { throw new Error("Airtable weg"); });
  assert.equal((await w.run()).ok, true);
  assert.deepEqual([w.plans[0].history, w.alerts.length], [{}, 1]);
});

test("Abgleich: fuehrt Termine und Kaeufe je Person zusammen, ohne Ruecksicht auf Grossbuchstaben", () => {
  const plan = planAbgleich(
    [{ fields: { booking_email: "Dora@Test.de", scheduled_at: inDays(4) } }, { fields: { lead_email: ["alt@test.de"], scheduled_at: inDays(4), termin_status: "abgesagt" } }],
    [{ fields: { lead_email_text: "dora@test.de", product: EASY2, order_date: "2026-12-01" } }]);
  assert.deepEqual([...plan.keys()], ["dora@test.de"]);
  assert.equal(plan.get("dora@test.de").termin_status, "gebucht");
  assert.equal(plan.get("dora@test.de").kauf_feminine_balance, true);
});
