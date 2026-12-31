import test from "node:test";
import assert from "node:assert/strict";
import { cleanName, mailHtml, runFollowupMails, OFFER_URL } from "../lib/followupMail.js";

const env = { PLUNK_API_URL: "https://plunk.test", PLUNK_API_KEY: "sk_x", FOLLOWUP_REPLY_TO: "sophia@test.de" };
const now = Date.parse("2027-01-05T10:00:00Z");
const call = (o = {}) => ({ id: "rec1", fields: { followup_mail_angefordert: "2027-01-05T09:59:00Z", termin_typ: "Warteliste", lead: ["recL"], ...o } });
function setup(open, ...antworten) {
  const sent = [], updates = [];
  const fetchFn = async (url, o) => {
    sent.push({ url, headers: o.headers, body: JSON.parse(o.body) });
    const a = antworten.shift() ?? 200;
    if (a instanceof Error) throw a;
    return { ok: a < 300, status: a, text: async () => '{"originalStatusCode":200}' };
  };
  const deps = { listOpen: async () => open, getLead: async () => ({ fields: { email: "Anna@Test.de", first_name: "Anna" } }), updateCall: async (id, f) => updates.push(f.followup_mail_status) };
  return { sent, updates, run: () => runFollowupMails({ deps, env, fetchFn, now }) };
}

test("Auftrag wird verschickt und als gesendet markiert", async () => {
  const s = setup([call()]);
  assert.deepEqual(await s.run(), { sent: 1, failed: 0 });
  const { url, headers, body } = s.sent[0];
  assert.equal(url, "https://plunk.test/v1/send");
  assert.equal(body.to, "anna@test.de");
  assert.equal(body.reply, "sophia@test.de");
  assert.ok(body.body.includes("Hey Anna,") && body.body.includes(OFFER_URL));
  assert.ok(!("subscribed" in body));
  assert.match(headers["Idempotency-Key"], /^followup-rec1-\d+$/);
  assert.equal(s.updates[0], "gesendet 05.01.2027 11:00");
});

test("Abbruch: zweiter Versuch mit gleichem Schluessel, 409 mit Erfolg zaehlt", async () => {
  const s = setup([call()], new Error("timeout"), 409);
  assert.deepEqual(await s.run(), { sent: 1, failed: 0 });
  assert.equal(s.sent[0].headers["Idempotency-Key"], s.sent[1].headers["Idempotency-Key"]);
});

test("nichts verschickt: falscher Termintyp, alter Auftrag; Plunk-Fehler wird vermerkt", async () => {
  for (const o of [{ termin_typ: "Erstgespräch" }, { followup_mail_angefordert: "2027-01-03T09:00:00Z" }]) {
    const s = setup([call(o)]);
    assert.deepEqual(await s.run(), { sent: 0, failed: 1 });
    assert.equal(s.sent.length, 0);
    assert.match(s.updates[0], /^fehler: /);
  }
  const s = setup([call()], 500);
  await s.run();
  assert.match(s.updates[0], /^fehler: .*500/);
});

test("Vorname aus Formularen kann nichts einschleusen", () => {
  assert.equal(cleanName("Anne-Marie"), "Anne-Marie");
  for (const bad of ["{{email}}", "<b>x</b>", "www://x", ""]) assert.equal(cleanName(bad), "");
  assert.ok(mailHtml("<a>").includes("Hey,"));
});
