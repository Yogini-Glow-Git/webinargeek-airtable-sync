import test from "node:test";
import assert from "node:assert/strict";
import { changedContacts, mailsFromEvents, mergeText, runMails, stamp } from "../lib/plunkMails.js";

const ev = (name, emailId, createdAt, data = {}, contactId = "c1") => ({ name, emailId, createdAt, data, contactId, contact: { email: "Anna@Test.de" } });
const sent = (id, at, subject = "Hallo", extra = {}) => ev("email.sent", id, at, { subject, sentAt: at, ...extra });
const log = { log() {}, error() {} };

test("Berliner Zeit, Sommer, Winter und Mitternacht", () => {
  assert.equal(stamp("2026-12-29T09:16:41Z"), "29.12.2026 10:16");
  assert.equal(stamp("2026-07-01T22:05:00Z"), "02.07.2026 00:05");
});

test("Mail mit erster Oeffnung und erstem Klick, neueste zuerst", () => {
  const m = mailsFromEvents([
    ev("email.open", "a", "2026-12-29T12:00:00Z", { openedAt: "2026-12-29T10:00:00Z" }), ev("email.open", "a", "2026-12-29T10:00:01Z", { openedAt: "2026-12-29T10:00:00Z" }),
    ev("email.click", "a", "2026-12-29T10:05:00Z"), sent("a", "2026-12-29T09:00:00Z", "Eins\nzwei"), sent("b", "2026-12-29T11:00:00Z", "Neu"), ev("email.open", "fremd", "2026-12-29T10:00:00Z"),
  ]);
  assert.deepEqual(m.map((x) => x.head), ["29.12.2026 12:00  Mail: Neu", "29.12.2026 10:00  Mail: Eins zwei"]);
  assert.equal(m[1].detail, "Geöffnet 29.12.2026 11:00 · Geklickt 29.12.2026 11:05");
});

test("Zusammenfuehren: Altes bleibt, Neues ergaenzt, Wiederholung aendert nichts, Jahreswechsel richtig sortiert", () => {
  const a = mergeText("", mailsFromEvents([sent("a", "2026-12-31T09:00:00Z", "Alt")]));
  const neu = mailsFromEvents([sent("b", "2027-01-01T09:00:00Z", "Neu"), ev("email.bounce", "b", "2027-01-01T09:01:00Z")]);
  const b = mergeText(a, neu);
  assert.equal(b, "01.01.2027 10:00  Mail: Neu\n  Nicht zugestellt\n31.12.2026 10:00  Mail: Alt");
  assert.equal(mergeText(b, neu), b);
  assert.equal(mergeText("31.12.2026 10:00  Mail: Alt\n  Geöffnet 31.12.2026 11:00", mailsFromEvents([sent("a", "2026-12-31T09:00:00Z", "Alt")])), "31.12.2026 10:00  Mail: Alt\n  Geöffnet 31.12.2026 11:00");
});

test("grosser Newsletter: Liste wird vergroessert, niemand fehlt", async () => {
  const all = Array.from({ length: 3390 }, (_, i) => ev("email.sent", "e" + i, new Date(Date.parse("2027-01-01T09:00:00Z") - i * 10).toISOString(), {}, "c" + i));
  const limits = [];
  const r = await changedContacts(Date.parse("2027-01-01T00:00:00Z"), async (n, l) => { if (n !== "email.sent") return []; limits.push(l); return all.slice(0, l); });
  assert.equal(r.size, 3390);
  assert.deepEqual(limits, [500, 2000, 8000]);
});

const setup = (rows, events) => {
  const writes = [];
  return { writes, deps: { doiTemplate: "doi", listEvents: async (n) => events.filter((e) => e.name === n), contactEvents: async (id) => events.filter((e) => e.contactId === id), contactName: async () => "Anna Test", findPersons: async () => rows, write: async (m, r) => { writes.push([m, r]); } } };
};
const since = Date.parse("2026-12-01T00:00:00Z");

test("vorhandene Person: nur das Feld Mails, Gross- und Kleinschreibung egal", async () => {
  const s = setup([{ id: "rec1", fields: { "E-Mail": "ANNA@test.de" } }], [sent("a", "2026-12-29T09:00:00Z")]);
  assert.deepEqual(await runMails({ since, mode: "live", deps: s.deps, log }), { personen: 1, geaendert: 1, neu: 0, unbestaetigt: 0 });
  assert.deepEqual(s.writes, [["PATCH", [{ id: "rec1", fields: { Mails: "29.12.2026 10:00  Mail: Hallo" } }]]]);
});

test("unveraendert wird nicht geschrieben, shadow schreibt nie", async () => {
  const e = [sent("a", "2026-12-29T09:00:00Z")];
  const s = setup([{ id: "rec1", fields: { "E-Mail": "anna@test.de", Mails: "29.12.2026 10:00  Mail: Hallo" } }], e);
  await runMails({ since, mode: "live", deps: s.deps, log });
  const t = setup([], e);
  assert.equal((await runMails({ since, mode: "shadow", deps: t.deps, log })).neu, 1);
  assert.deepEqual([s.writes, t.writes], [[], []]);
});

test("neue Person nur mit echter Mail, nicht nach blosser Quiz-Bestaetigungsmail", async () => {
  const doi = sent("a", "2026-12-29T09:00:00Z", "Bestätige", { templateId: "doi" });
  const s = setup([], [doi]);
  assert.equal((await runMails({ since, mode: "live", deps: s.deps, log })).unbestaetigt, 1);
  assert.deepEqual(s.writes, []);
  const t = setup([], [doi, sent("b", "2026-12-29T10:00:00Z", "Plan", { templateId: "x" })]);
  await runMails({ since, mode: "live", deps: t.deps, log });
  assert.equal(t.writes[0][0], "POST");
  assert.equal(t.writes[0][1][0].fields["E-Mail"], "anna@test.de");
  assert.match(t.writes[0][1][0].fields.Mails, /Plan\n.*Bestätige/);
});
