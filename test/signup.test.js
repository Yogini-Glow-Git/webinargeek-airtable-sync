import test from "node:test";
import assert from "node:assert/strict";
import { sendSignup } from "../lib/signup.js";

const env = { PLUNK_API_URL: "https://plunk.test", PLUNK_API_KEY: "sk_t", PLUNK_PUBLIC_KEY: "pk_t" };
const input = { email: " Anna@Test.de", firstname: "Anna", broadcastDate: Date.parse("2027-01-10T18:30:00Z") / 1000, consentVersion: "shift-2026-12-31", utm: { source: "meta", medium: "none", campaign: "120" } };
function world(contacts = []) {
  const tracked = [];
  const fetchFn = async (url, init) => {
    if (init.method === "GET") return { ok: true, status: 200, json: async () => ({ data: contacts }) };
    tracked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  return { tracked, run: (over = {}) => sendSignup({ ...input, ...over }, { env, fetchFn }) };
}

test("neuer Kontakt: Startwerte, Termin, Einwilligung, ohne subscribed", async () => {
  const w = world();
  assert.deepEqual(await w.run(), { ok: true, key: "shift-2027-01-10", created: true });
  const [t] = w.tracked;
  assert.equal(t.event, "webinar_angemeldet");
  assert.equal(t.email, "anna@test.de");
  assert.ok(!("subscribed" in t));
  assert.equal(t.data.kaeuferin, false);
  assert.equal(t.data.webinare_angemeldet, "|shift-2027-01-10|");
  assert.equal(t.data.einwilligung_quelle, "shift-2026-12-31");
  assert.deepEqual([t.data.utm_source, t.data.utm_medium, t.data.utm_campaign], ["meta", undefined, "id-120"]);
});

test("bekannter Kontakt behaelt Kauf-Stand und alte Termine", async () => {
  const w = world([{ email: "anna@test.de", subscribed: true, data: { kaeuferin: true, webinare_angemeldet: "|shift-2026-09-27|" } }]);
  await w.run();
  assert.ok(!("kaeuferin" in w.tracked[0].data));
  assert.equal(w.tracked[0].data.webinare_angemeldet, "|shift-2026-09-27|shift-2027-01-10|");
});

test("gesperrter LinkedIn-Kontakt wird mit der Anmeldung abonniert", async () => {
  const w = world([{ email: "anna@test.de", subscribed: false, data: { kontaktart: "meetalfred" } }]);
  await w.run();
  assert.equal(w.tracked[0].subscribed, true);
});

test("ohne Einwilligung passiert nichts", async () => {
  const w = world();
  assert.deepEqual(await w.run({ consentVersion: undefined }), { skipped: "no_consent" });
  assert.equal(w.tracked.length, 0);
});
