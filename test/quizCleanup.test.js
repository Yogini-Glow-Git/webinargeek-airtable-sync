import test from "node:test";
import assert from "node:assert/strict";
import { cleanupDays, judge, previewCleanup, runCleanup, deleteQuizContact, MAX_PER_RUN } from "../lib/quizCleanup.js";
import { CONTACT_DEFAULTS } from "../lib/quizPlunk.js";

const now = Date.parse("2027-02-01T12:00:00Z");
const ago = (d) => new Date(now - d * 864e5).toISOString();
const lead = (over = {}, id = "rec1") => ({ id, createdTime: ago(60), fields: { lead_id: "quiz_a@b.de", email: "a@b.de", doi_status: "offen", registered_at: ago(31), lead_magnet_ref: ["recyP5ImBuK4dNZrv"], ...over } });
const quiet = { log() {}, error() {} };

test("Frist: nur ganze Zahlen ab 7, sonst aus", () => {
  assert.deepEqual(["30", " 30 ", "", undefined, "0", "3", "-30", "abc", "30.5"].map(cleanupDays), [30, 30, 0, 0, 0, 0, 0, 0, 0]);
});

test("faellig nur offen, quiz_, aelter als die Frist und nicht in Bearbeitung", () => {
  assert.equal(judge(lead(), 30, now), "loeschen");
  assert.equal(judge(lead({ duplicate_leads: ["rect1WUeOT0J7HLFG"] }), 30, now), "loeschen");
  assert.equal(judge(lead({ Calls: ["rect1WUeOT0J7HLFG"] }), 30, now), "behalten");
  for (const over of [{ Notiz: "angerufen" }, { nachfassen_am: "2027-03-01" }, { next_action_owner: ["rect1WUeOT0J7HLFG"] }]) assert.equal(judge(lead(over), 30, now), "behalten");
  assert.equal(judge(lead({ Calls: [], Notiz: "", "From field: duplicate_leads": ["rect1WUeOT0J7HLFG"] }), 30, now), "loeschen");
  for (const over of [{ registered_at: ago(29) }, { registered_at: "" }, { registered_at: undefined }, { doi_status: "bestaetigt" }, { doi_status: "abgemeldet" }, { doi_status: undefined }, { lead_id: "easy2_a@b.de" }]) {
    assert.equal(judge(lead(over), 30, now), "", JSON.stringify(over));
  }
});

test("Vorschau zaehlt und schreibt nichts", async () => {
  const deps = { listOpen: async () => [lead(), lead({ registered_at: ago(1) }), lead({ Calls: ["rect1WUeOT0J7HLFG"] })], deleteLead: () => assert.fail("nicht loeschen") };
  assert.deepEqual(await previewCleanup({ days: 30, deps, now }), { ok: true, tage: 30, offen: 3, faellig: 1, in_bearbeitung: 1 });
});

test("Lauf: liest frisch, erst Plunk, dann Airtable; inzwischen Bestaetigte bleiben", async () => {
  const log = [];
  const a = lead({}, "recA"), b = lead({}, "recB");
  const deps = {
    listOpen: async () => [a, b, lead({ registered_at: ago(2) }, "recC")],
    getLead: async (id) => (id === "recB" ? lead({ doi_status: "bestaetigt" }, "recB") : a),
    deleteContact: async (m, at) => { assert.equal(at, now - 60 * 864e5); log.push("plunk " + m); }, deleteLead: async (id) => { log.push("airtable " + id); },
  };
  assert.deepEqual(await runCleanup({ days: 30, deps, now, log: quiet }), { deleted: 1, failed: 0 });
  assert.deepEqual(log, ["plunk a@b.de", "airtable recA"]);
});

test("Lauf: Plunk-Fehler laesst den Lead stehen und meldet, die anderen laufen weiter", async () => {
  const weg = [], alerts = [];
  const all = [lead({ email: "x@y.de" }, "recX"), lead({}, "recA")];
  const deps = {
    listOpen: async () => all, getLead: async (id) => all.find((r) => r.id === id),
    deleteContact: async (m) => { if (m === "x@y.de") throw new Error("HTTP 500"); }, deleteLead: async (id) => { weg.push(id); }, alert: async (t) => { alerts.push(t); },
  };
  assert.deepEqual(await runCleanup({ days: 30, deps, now, log: quiet }), { deleted: 1, failed: 1 });
  assert.deepEqual(weg, ["recA"]);
  assert.equal(alerts.length, 1);
});

test("Lauf: aus ohne Frist, Obergrenze je Lauf", async () => {
  assert.deepEqual(await runCleanup({ days: 0, deps: { listOpen: () => assert.fail("kein Zugriff") }, log: quiet }), { skipped: "off" });
  const deps = { listOpen: async () => Array.from({ length: MAX_PER_RUN + 5 }, (_, i) => lead({}, `r${i}`)), getLead: async () => lead(), deleteLead: async () => {} };
  assert.equal((await runCleanup({ days: 30, deps, now, log: quiet })).deleted, MAX_PER_RUN);
});

test("Plunk: loescht nur Kontakte, die allein das Quiz angelegt hat", async () => {
  const reg = now - 31 * 864e5;
  const run = async (c) => {
    const calls = [];
    const fetchFn = async (url, o) => { calls.push(o.method); return { ok: true, status: o.method === "DELETE" ? 204 : 200, json: async () => ({ data: [{ id: "c0", email: "aa@b.de", subscribed: false, createdAt: ago(30), data: {} }, ...(c ? [{ id: "c1", email: "a@b.de", subscribed: false, createdAt: ago(31), data: { ...CONTACT_DEFAULTS }, ...c }] : [])] }) }; };
    return [await deleteQuizContact("A@b.de", reg, { env: { PLUNK_API_URL: "https://p.test", PLUNK_API_KEY: "sk_x" }, fetchFn }), calls.join()];
  };
  assert.deepEqual(await run({}), [true, "GET,DELETE"]);
  for (const c of [null, { subscribed: true }, { createdAt: ago(200) }, { data: { firstname: "Anna" } }, { data: { ...CONTACT_DEFAULTS, kaeuferin: true } }]) assert.deepEqual(await run(c), [false, "GET"]);
});
