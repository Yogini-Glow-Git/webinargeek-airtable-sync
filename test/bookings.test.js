import test from "node:test";
import assert from "node:assert/strict";
import { planBookingCall, processBookingCall, processBookingCancel, CLOSER_IDS } from "../lib/bookings.js";

const body = () => ({
  fields: { call_id: "book_123e4567-e89b-12d3-a456-426614174000", scheduled_at: "2026-12-16T15:30:00.000Z", booking_email: " Anna@Test.de ", phone: "+49 170 1234567", termin_typ: "Webinar-Orientierungsgespräch", desired_start: "Später", fremd: "x" },
  closerName: "Sophia",
});
const quiet = { log() {} };

test("Plan: nur erlaubte Felder, E-Mail klein, Closer per Record-ID", () => {
  const { fields } = planBookingCall(body());
  assert.equal(fields.booking_email, "anna@test.de");
  assert.equal(fields.fremd, undefined);
  assert.deepEqual(fields.closer, [CLOSER_IDS.Sophia]);
});

test("Plan: lehnt fremde call_id, falschen Typ, kaputte Zeit ab", () => {
  for (const mut of [(b) => (b.fields.call_id = "429"), (b) => (b.fields.termin_typ = "Haustuer"), (b) => (b.fields.scheduled_at = "nie"), (b) => (b.fields.booking_email = "x")]) {
    const b = body(); mut(b);
    assert.throws(() => planBookingCall(b), (e) => e.status === 400);
  }
});

test("shadow schreibt nichts, off ignoriert", async () => {
  const deps = { findCall: async () => assert.fail("kein Zugriff"), createCall: async () => assert.fail("nicht schreiben"), updateCall: async () => assert.fail("nicht schreiben") };
  assert.equal((await processBookingCall(body(), { mode: "shadow", deps, log: quiet })).shadow, true);
  assert.equal((await processBookingCall(body(), { mode: "off", deps, log: quiet })).ignored, true);
});

test("live: legt an, bei zweitem Aufruf Update ohne Closer-Aenderung (idempotent)", async () => {
  const store = new Map(); let n = 0;
  const deps = {
    findCall: async (id) => store.get(id) || null,
    createCall: async (f) => { const r = { id: `rec${++n}`, fields: f }; store.set(f.call_id, r); return r; },
    updateCall: async (id, f) => { assert.equal(f.closer, undefined); return { id }; },
  };
  const a = await processBookingCall(body(), { mode: "live", deps, log: quiet });
  const b = await processBookingCall(body(), { mode: "live", deps, log: quiet });
  assert.equal(a.action, "created");
  assert.equal(b.action, "updated");
  assert.equal(n, 1);
});

test("live: neuer Call bekommt termin_status gebucht, Storno setzt abgesagt, unbekannt ist ok", async () => {
  const store = new Map(); let n = 0; const updates = [];
  const deps = {
    findCall: async (id) => store.get(id) || null,
    createCall: async (f) => { const r = { id: `rec${++n}`, fields: f }; store.set(f.call_id, r); return r; },
    updateCall: async (id, f) => { updates.push([id, f]); return { id }; },
  };
  const a = await processBookingCall(body(), { mode: "live", deps, log: quiet });
  assert.equal(store.get(body().fields.call_id).fields.termin_status, "gebucht");
  const c = await processBookingCancel({ call_id: body().fields.call_id }, { mode: "live", deps, log: quiet });
  assert.equal(c.action, "cancelled");
  assert.deepEqual(updates.at(-1), [a.recordId, { termin_status: "abgesagt" }]);
  assert.equal((await processBookingCancel({ call_id: "book_00000000-0000-0000-0000-000000000000" }, { mode: "live", deps, log: quiet })).action, "not_found");
  assert.equal((await processBookingCancel({ call_id: body().fields.call_id }, { mode: "shadow", deps, log: quiet })).shadow, true);
  await assert.rejects(processBookingCancel({ call_id: "429" }, { mode: "live", deps, log: quiet }), (e) => e.status === 400);
});
