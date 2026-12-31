import test from "node:test";
import assert from "node:assert/strict";
import { attendances, runAttendance } from "../lib/attendance.js";

const NOW = Date.parse("2027-01-10T21:00:00Z");
const START = Date.parse("2027-01-10T18:30:00Z") / 1000;
const env = { PLUNK_API_URL: "https://plunk.test", PLUNK_API_KEY: "sk_t", PLUNK_PUBLIC_KEY: "pk_t", WEBINARGEEK_API_TOKEN: "wg" };
const sub = (email, extra = {}) => ({ email, watched_live: true, broadcast: { date: START }, ...extra });
const quiet = { log() {}, error() {} };

function world({ subs, contacts = [], trackStatus = 200 }) {
  const tracked = [], urls = [];
  const fetchFn = async (url, init) => {
    urls.push(url);
    const u = new URL(url);
    if (u.host === "app.webinargeek.com") return { ok: true, status: 200, json: async () => ({ subscriptions: subs, pages: { next: null } }) };
    if (u.pathname === "/contacts") return { ok: true, status: 200, json: async () => ({ data: contacts.filter((c) => c.email.includes(u.searchParams.get("search"))) }) };
    const body = JSON.parse(init.body);
    tracked.push(body);
    if (trackStatus < 400) { const c = contacts.find((x) => x.email === body.email); if (c) Object.assign(c.data, body.data); else contacts.push({ email: body.email, subscribed: true, data: body.data }); }
    return { ok: trackStatus < 400, status: trackStatus, json: async () => ({}) };
  };
  return { tracked, urls, run: (extra = {}) => runAttendance({ mode: "live", webinarId: 517362, now: NOW, env, fetchFn, log: quiet, ...extra }) };
}
const known = (email, data = {}, subscribed = true) => ({ email, subscribed, data });

test("nur Live-Teilnahme an Terminen der letzten drei Tage zaehlt", () => {
  const map = attendances([
    sub("A@test.de "), sub("a@test.de"),
    sub("replay@test.de", { watched_live: false }),
    sub("alt@test.de", { broadcast: { date: START - 28 * 86400 } }),
    sub("weg@test.de", { unsubscribed: true }),
    sub("ohne@test.de", { broadcast: undefined }),
  ], { now: NOW });
  assert.deepEqual([...map.keys()], ["a@test.de"]);
  assert.deepEqual([...map.get("a@test.de")], ["shift-2027-01-10"]);
});

test("bekannter Kontakt wird einmal gemeldet, alte Teilnahmen bleiben, ohne subscribed", async () => {
  const w = world({ subs: [sub("a@test.de")], contacts: [known("a@test.de", { webinare_teilgenommen: "|shift-2026-09-27|" })] });
  assert.equal((await w.run()).gemeldet, 1);
  assert.equal((await w.run()).schonGemeldet, 1);
  assert.deepEqual(w.tracked, [{ event: "webinar_teilgenommen", email: "a@test.de", data: { webinare_teilgenommen: "|shift-2026-09-27|shift-2027-01-10|" } }]);
  assert.match(w.urls[0], /watched_live=true/);
  assert.match(w.urls[0], /webinar_id=517362/);
});

test("Unbekannte und Abgemeldete bekommen kein Event", async () => {
  const w = world({ subs: [sub("neu@test.de"), sub("ab@test.de")], contacts: [known("ab@test.de", {}, false)] });
  const s = await w.run();
  assert.deepEqual([s.unbekannt, s.abgemeldet, s.gemeldet], [1, 1, 0]);
  assert.equal(w.tracked.length, 0);
});

test("createUnknown legt neue Kontakte mit Startwerten an", async () => {
  const w = world({ subs: [sub("neu@test.de")] });
  await w.run({ createUnknown: true });
  assert.equal(w.tracked[0].data.webinare_teilgenommen, "|shift-2027-01-10|");
  assert.equal(w.tracked[0].data.webinare_angemeldet, "|");
  assert.ok(!("subscribed" in w.tracked[0]));
});

test("shadow und off schreiben nichts", async () => {
  const w = world({ subs: [sub("a@test.de")], contacts: [known("a@test.de")] });
  assert.equal((await w.run({ mode: "shadow" })).gemeldet, 1);
  assert.equal((await w.run({ mode: "off" })).teilnehmerinnen, 0);
  assert.equal(w.tracked.length, 0);
});

test("groesseres Fenster wirkt nur im Shadow-Modus", async () => {
  const w = world({ subs: [sub("a@test.de", { broadcast: { date: START - 28 * 86400 } })], contacts: [known("a@test.de")] });
  assert.equal((await w.run({ mode: "shadow", windowHours: 800 })).gemeldet, 1);
  assert.equal((await w.run({ windowHours: 800 })).teilnehmerinnen, 0);
});

test("Plunk-Fehler wird gemeldet, ohne Adresse im Text", async () => {
  const w = world({ subs: [sub("a@test.de")], contacts: [known("a@test.de")], trackStatus: 500 });
  await assert.rejects(w.run(), (e) => /1 von 1/.test(e.message) && !e.message.includes("a@test.de"));
});
