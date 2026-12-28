import test from "node:test";
import assert from "node:assert/strict";
import { planBookingCall, processBookingCall, processBookingCancel, CLOSER_IDS } from "../lib/bookings.js";
import { quizText } from "../lib/quizText.js";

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

test("Erstgespräch: ohne vorhandenen Lead wird ein easy2_direct-Lead angelegt und am Call verknüpft", async () => {
  const leads = []; const calls = [];
  const deps = {
    findCall: async () => null,
    createCall: async (f) => { calls.push(f); return { id: "recCall1" }; },
    updateCall: async () => ({}),
    findLeadByEmail: async (e) => leads.find((l) => l.fields.email === e) || null,
    createLead: async (f) => { const l = { id: `recLead${leads.length + 1}`, fields: f }; leads.push(l); return l; },
  };
  const mk = (typ) => { const b = body(); b.fields.termin_typ = typ; b.fields.call_id = "book_123e4567-e89b-12d3-a456-426614174001"; b.lead = { name: "Anna Maria Test", phone: "+491701234567", tracking: { utm_source: "www", utm_medium: "organisch" } }; return b; };
  const r = await processBookingCall(mk("Erstgespräch"), { mode: "live", deps, log: quiet });
  assert.equal(r.leadCreated, true);
  assert.equal(leads.length, 1);
  assert.equal(leads[0].fields.lead_id, "easy2_anna@test.de");
  assert.equal(leads[0].fields.funnel_type, "easy2_direct");
  assert.equal(leads[0].fields.first_name, "Anna");
  assert.equal(leads[0].fields.last_name, "Maria Test");
  assert.equal(leads[0].fields.utm_source, "www");
  assert.ok(leads[0].fields.registered_at);
  assert.deepEqual(calls[0].lead, ["recLead1"]);
  // zweite Buchung derselben Person: kein weiterer Lead, Call ohne direkte Verknuepfung (Automation uebernimmt)
  const r2 = await processBookingCall({ ...mk("Erstgespräch"), fields: { ...mk("Erstgespräch").fields, call_id: "book_123e4567-e89b-12d3-a456-426614174002" } }, { mode: "live", deps, log: quiet });
  assert.equal(r2.leadCreated, undefined);
  assert.equal(leads.length, 1);
  assert.equal(calls[1].lead, undefined);
  // Warteliste/Orientierung: nie ein Lead
  await processBookingCall({ ...mk("Warteliste"), fields: { ...mk("Warteliste").fields, booking_email: "neu@test.de", call_id: "book_123e4567-e89b-12d3-a456-426614174003" } }, { mode: "live", deps, log: quiet });
  assert.equal(leads.length, 1);
});

/* ---------- Gespraech aus dem Sichtbarkeits-Check ---------- */
const quizLead = { id: "recQuiz", fields: { quiz_profil: "version: sc-2027-2\nprioritaet: ja", quiz_punkte: "42 | schwaechste=vertrauen | gefunden20 vertrauen5 erwaehnt12 spezial5", quiz_antworten: "q1: klein,land\nq4: schwankt\nq12: nische\nq13: neu_im_quiz" } };
const quizBody = () => { const b = body(); b.fields.termin_typ = "Quiz-Orientierungsgespräch"; b.lead = { name: "Anna Test", phone: "+49 170 1234567" }; return b; };
function quizDeps({ byId = {}, byPhone = [], byEmail = null } = {}) {
  const calls = [], leads = [];
  return { calls, leads, findCall: async () => null, createCall: async (f) => { calls.push(f); return { id: "recCall" }; }, updateCall: async () => ({}), findLeadByEmail: async () => byEmail, createLead: async (f) => { leads.push(f); return { id: "recNeu" }; }, findLeadByLeadId: async (id) => byId[id] || null, findLeadsByPhone: async (p) => (p === "+491701234567" ? byPhone : []) };
}
test("Quiz-Gespräch: Antworten stehen lesbar am Call, unbekannte Kürzel bleiben sichtbar", async () => {
  const deps = quizDeps({ byId: { "quiz_anna@test.de": quizLead }, byEmail: quizLead });
  const r = await processBookingCall(quizBody(), { mode: "live", deps, log: quiet });
  const t = deps.calls[0].quiz_ergebnis, [oben, unten, punkte] = t.split("\n\n");
  assert.match(oben, /^BRIEFING\nWer: Kleinstadt, auf dem Land\. Kurse schwanken stark\.\nZiel 2027: /);
  assert.match(oben, /Tipp zum Mitgeben: .*Google-Bewertung/);
  assert.match(unten, /^ALLE ANTWORTEN\nWichtigstes Ziel für 2027: Neues Wissen/); assert.match(unten, /Schritte Richtung Nische: neu_im_quiz/);
  assert.match(punkte, /^Score: 42 von 100\n.*Vertrauen beweisen 5\/25.*\nSchwächste Säule: Vertrauen beweisen$/);
  assert.equal(r.quizErgebnis, deps.calls[0].quiz_ergebnis);
  assert.equal(deps.leads.length, 0);
});
test("Quiz-Gespräch: andere E-Mail, gleiche Telefonnummer findet das Ergebnis, neuer Lead behält die Herkunft quiz", async () => {
  const deps = quizDeps({ byPhone: [{ id: "x", fields: {} }, quizLead] });
  await processBookingCall(quizBody(), { mode: "live", deps, log: quiet });
  assert.match(deps.calls[0].quiz_ergebnis, /Score: 42 von 100/);
  assert.equal(deps.leads[0].funnel_type, "quiz");
});
test("Quiz-Gespräch: ohne Ergebnis steht ein Hinweis, andere Termintypen bekommen kein Quiz-Feld", async () => {
  const deps = quizDeps();
  await processBookingCall(quizBody(), { mode: "live", deps, log: quiet });
  assert.match(deps.calls[0].quiz_ergebnis, /kein Ergebnis/);
  const b = quizBody(); b.fields.termin_typ = "Warteliste";
  assert.equal((await processBookingCall(b, { mode: "live", deps, log: quiet })).quizErgebnis, undefined);
  assert.equal(deps.calls[1].quiz_ergebnis, undefined);
});
test("Quiz-Gespräch: Suche schlägt fehl, dann wird nichts geschrieben und der Aufruf kann wiederholt werden", async () => {
  const deps = { ...quizDeps(), findLeadByLeadId: async () => { throw new Error("Airtable weg"); } };
  await assert.rejects(processBookingCall(quizBody(), { mode: "live", deps, log: quiet }), /Airtable weg/);
  assert.equal(deps.calls.length, 0);
});
const brief = (antworten, buchung) => quizText({ quiz_profil: "version: sc-2027-2", quiz_punkte: "10 | schwaechste=gefunden | gefunden0", quiz_antworten: Object.entries(antworten).map(([k, v]) => `${k}: ${v}`).join("\n") }, buchung);
test("Briefing: der erste Widerspruch wird zum Aufhänger, passend zu dem, was sie schon macht", () => {
  const frauen = { q9: "fast_nur", q12: "verdienen", q4: "gut" };
  assert.match(brief({ ...frauen, q10: "geplant" }), /Einstieg: „Du möchtest 2027 mehr pro Stunde verdienen, und zu dir kommen vor allem Frauen\. Was hat dich bisher davon abgehalten/);
  assert.match(brief({ ...frauen, q10: "nein", q3: "hatha,schwanger" }), /Du gibst auch schon Schwangeren-/);
  assert.match(brief({ ...frauen, q10: "nein", q13: "ueberlege" }), /Du überlegst auch schon/);
  assert.match(brief({ ...frauen, q10: "nein", q13: "nein" }), /Welche Themen bringen sie mit/);
  assert.match(brief({ q9: "gemischt", q12: "voll", q6: "nichts" }), /Aufhänger: Will volle Kurse, weiß nicht, woher/);
  assert.match(brief({ q9: "gemischt", q12: "verdienen", q4: "gut" }), /Aufhänger: Kurse sind gut besucht/);
  assert.match(brief({ q9: "wenige", q12: "nische", q13: "ueberlege" }), /Spezialisierung aufbauen und überlegst noch/);
});
test("Briefing: Wunschthema und Frage aus dem Formular stehen dabei, fehlende Antworten erzeugen keine leeren Zeilen", () => {
  const t = brief({ q12: "leben" }, { thema: "Die Frau in all ihren Lebensphasen", frage: "Was kostet\n das?" });
  assert.match(t, /\nWunschthema: Die Frau in all ihren Lebensphasen\nIhre Frage vorab: Was kostet das\?\n\nALLE ANTWORTEN/);
  assert.doesNotMatch(t, /undefined|Wer:/);
  assert.doesNotMatch(brief({ q1: "land" }), /Einstieg|Aufhänger|undefined/);
});

test("Quiz-Gespräch: Kennung aus dem Test findet das Ergebnis auch bei anderer E-Mail und Nummer", async () => {
  const check = "0b9f6a52-5b1e-4b7e-9d51-0f7f3a1c2d3e", gesucht = [];
  const deps = { ...quizDeps(), findLeadByCheck: async (c) => { gesucht.push(c); return quizLead; } };
  const b = quizBody(); b.lead.check = check;
  await processBookingCall(b, { mode: "live", deps, log: quiet });
  assert.deepEqual(gesucht, [check]); assert.match(deps.calls[0].quiz_ergebnis, /Score: 42 von 100/);
  assert.equal("check" in deps.leads[0], false); // kein Airtable-Feld
  const boese = quizBody(); boese.lead.check = "x'), 1, {email}";
  await processBookingCall(boese, { mode: "live", deps, log: quiet });
  assert.equal(gesucht.length, 1); assert.match(deps.calls[1].quiz_ergebnis, /kein Ergebnis/);
});
test("Quiz-Gespräch: unbekannte Kennung fällt auf E-Mail und Telefon zurück", async () => {
  const deps = { ...quizDeps({ byId: { "quiz_anna@test.de": quizLead } }), findLeadByCheck: async () => null };
  const b = quizBody(); b.lead.check = "0b9f6a52-5b1e";
  await processBookingCall(b, { mode: "live", deps, log: quiet });
  assert.match(deps.calls[0].quiz_ergebnis, /Score: 42/);
});
