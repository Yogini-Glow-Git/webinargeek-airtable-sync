// Zwei Stufen: nach der E-Mail (ohne Nummer) und danach mit WhatsApp-Nummer.
import test from "node:test";
import assert from "node:assert/strict";
import { processQuizLead } from "../lib/quizLead.js";

const quiet = { log() {} };
const body = (email, extra = {}) => ({
  firstname: "Anna", email, consent: true, consent_version: "x", quiz_version: "sc-2027-2", score: 40, schwaechste: "vertrauen",
  saeulen: {}, antworten: { q1: "gross" }, whatsapp: "", consent_whatsapp: false, event_id: "test-0001", public_url: "https://dein-test.yogini-glow.de", ...extra,
});
const NR = { whatsapp: "4915123456789", consent_whatsapp: true };
function welt({ mailOk = true } = {}) {
  const db = [], mails = [];
  const pause = () => new Promise((r) => setTimeout(r, 5));
  return { db, mails, deps: {
    findLead: async (id) => { await pause(); const r = db.find((x) => x.fields.lead_id === id); return r ? { id: r.id, fields: { ...r.fields } } : null; },
    createLead: async (f) => { await pause(); const r = { id: `rec${db.length}`, fields: { ...f } }; db.push(r); return r; },
    updateLead: async (id, f) => { await pause(); Object.assign(db.find((x) => x.id === id).fields, f); },
    sendConfirmMail: async (m) => { mails.push(m); return mailOk; },
  } };
}
const lauf = (b, w) => processQuizLead(b, { mode: "live", deps: w.deps, log: quiet });

test("Absprung nach der E-Mail: Lead ohne Nummer, Bestaetigungsmail geht raus", async () => {
  const w = welt(), r = await lauf(body("a@test.de"), w);
  assert.equal(r.doiMailSent, true); assert.equal(w.mails.length, 1);
  assert.equal("phone" in w.db[0].fields, false); assert.match(w.db[0].fields.quiz_profil, /whatsapp_einwilligung: nein/);
});

test("Nummer folgt: selber Lead, keine zweite Mail, Quiz verschickt auch keine", async () => {
  const w = welt(); await lauf(body("b@test.de"), w);
  const r = await lauf(body("b@test.de", NR), w);
  assert.equal(w.db.length, 1); assert.equal(w.mails.length, 1); assert.equal(r.doiMailSent, true);
  assert.equal(w.db[0].fields.phone, "+4915123456789"); assert.match(w.db[0].fields.quiz_profil, /whatsapp_einwilligung: ja/);
});

test("beide Stufen fast gleichzeitig: ein Datensatz, eine Mail", async () => {
  const w = welt(); await Promise.all([lauf(body("c@test.de"), w), lauf(body("C@test.de", NR), w)]);
  assert.equal(w.db.length, 1); assert.equal(w.mails.length, 1); assert.equal(w.db[0].fields.phone, "+4915123456789");
});

test("neuer Test derselben Adresse: neue Mail, frueher erteilte WhatsApp-Einwilligung bleibt", async () => {
  const w = welt(); await lauf(body("d@test.de", NR), w);
  await lauf(body("d@test.de", { event_id: "test-0002" }), w);
  assert.equal(w.mails.length, 2); assert.equal(w.db[0].fields.phone, "+4915123456789"); assert.match(w.db[0].fields.quiz_profil, /whatsapp_einwilligung: ja/);
});

test("Plunk-Mail gescheitert: die zweite Stufe versucht es wieder", async () => {
  const w = welt({ mailOk: false }); await lauf(body("e@test.de"), w);
  const r = await lauf(body("e@test.de", NR), w);
  assert.equal(w.mails.length, 2); assert.equal(r.doiMailSent, false);
});

test("Fehler in der ersten Stufe blockiert die zweite nicht", async () => {
  const w = welt(), find = w.deps.findLead; w.deps.findLead = async () => { throw new Error("Airtable 500"); };
  const eins = lauf(body("f@test.de"), w).catch((e) => e.message); await new Promise((r) => setTimeout(r, 1)); w.deps.findLead = find;
  const zwei = lauf(body("f@test.de", NR), w);
  assert.equal(await eins, "Airtable 500"); assert.equal((await zwei).ok, true); assert.equal(w.mails.length, 1);
});
