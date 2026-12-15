import test from "node:test";
import assert from "node:assert/strict";
import { planQuizLead, processQuizLead, QUIZ_MAGNET_RECORD_ID } from "../lib/quizLead.js";

const body = () => ({
  firstname: " Anna ", email: " Anna@Test.de ", consent: true, consent_version: "2026-12-15",
  typ_haupt: "U", typ_neben: "A", punkte: { U: 7, A: 2, I: 0, D: 0 },
  profil: { form: "studio_eigen,online", erfahrung: "1_3", einkommen: "" },
  antworten: { q4: "U", q5: "A", fremd: "x" },
  utm: { source: "facebook", medium: "paid", campaign: "test" },
});
const quiet = { log() {} };

test("Plan: Felder, E-Mail klein, lead_id quiz_, Lead-Magnet verlinkt", () => {
  const { fields } = planQuizLead(body());
  assert.equal(fields.lead_id, "quiz_anna@test.de");
  assert.equal(fields.first_name, "Anna");
  assert.equal(fields.funnel_type, "quiz");
  assert.deepEqual(fields.lead_magnet_ref, [QUIZ_MAGNET_RECORD_ID]);
  assert.equal(fields.quiz_punkte, "U7 A2 I0 D0");
  assert.equal(fields.quiz_typ_neben, "A");
  assert.equal(fields.quiz_profil, "form: studio_eigen,online\nerfahrung: 1_3");
  assert.equal(fields.quiz_antworten, "q4: U\nq5: A");
  assert.equal(fields.utm_source, "facebook");
});

test("Plan: UTM-Defaults und kein Nebentyp ohne gueltigen Wert", () => {
  const b = body(); delete b.utm; b.typ_neben = "";
  const { fields } = planQuizLead(b);
  assert.equal(fields.utm_campaign, "direct-organic");
  assert.equal("quiz_typ_neben" in fields, false);
});

test("Plan: lehnt ungueltige Eingaben mit 400 ab", () => {
  for (const mut of [(b) => (b.email = "x"), (b) => (b.consent = false), (b) => (b.typ_haupt = "Z")]) {
    const b = body(); mut(b);
    assert.throws(() => planQuizLead(b), (e) => e.status === 400);
  }
  assert.throws(() => planQuizLead(null), (e) => e.status === 400);
});

test("shadow schreibt nichts, off ignoriert", async () => {
  const deps = { findLead: async () => assert.fail("kein Zugriff"), createLead: async () => assert.fail("nicht schreiben"), updateLead: async () => assert.fail("nicht schreiben") };
  assert.equal((await processQuizLead(body(), { mode: "shadow", deps, log: quiet })).shadow, true);
  assert.equal((await processQuizLead(body(), { mode: "off", deps, log: quiet })).ignored, true);
});

test("live: legt neu an, bei Wiederholung nur Update ohne registered_at", async () => {
  const calls = [];
  const deps = {
    findLead: async () => null,
    createLead: async (f) => { calls.push(["create", f]); return { id: "recNEW" }; },
    updateLead: async (id, f) => { calls.push(["update", id, f]); },
    linkDuplicates: async () => ({ linked: 1 }),
  };
  const r1 = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r1.action, "created");
  assert.equal(r1.duplicateLeadsLinked, 1);
  assert.ok(calls[0][1].registered_at);
  deps.findLead = async () => ({ id: "recOLD" });
  const r2 = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r2.action, "updated");
  assert.equal(calls[1][0], "update");
  assert.equal("registered_at" in calls[1][2], false);
});

test("live: Fehler beim Duplikat-Check blockiert den Lead nicht", async () => {
  const deps = { findLead: async () => null, createLead: async () => ({ id: "recX" }), updateLead: async () => {}, linkDuplicates: async () => { throw new Error("boom"); } };
  const r = await processQuizLead(body(), { mode: "live", deps, log: quiet });
  assert.equal(r.ok, true);
  assert.equal(r.duplicateLeadsLinked, 0);
});
