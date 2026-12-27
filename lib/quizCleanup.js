// Unbestaetigte Quiz-Eintraege nach QUIZ_CLEANUP_DAYS Tagen loeschen (Zusage in der Datenschutzerklaerung, Entscheidung Pierre 27.12.2026: 30 Tage).
// Geloescht wird nur: lead_id quiz_*, doi_status "offen", registered_at aelter als die Frist, ohne Termin, Webinar, Wiedervorlage oder Notiz.
import { plunkSend } from "./plunk.js";
import { CONTACT_DEFAULTS } from "./quizPlunk.js";
import { redact } from "./waitlistLead.js";

const DAY = 864e5;
const MIN_DAYS = 7; // Schutz vor Tippfehlern in der Variable
export const MAX_PER_RUN = 100; // begrenzt den Schaden bei einem Fehler, der Rest folgt am naechsten Tag

/** "30" -> 30. Leer, ungueltig oder unter 7 -> 0 (aus). */
export function cleanupDays(value) {
  const n = Number(String(value ?? "").trim());
  return Number.isInteger(n) && n >= MIN_DAYS ? n : 0;
}

const sel = (v) => (v && typeof v === "object" ? v.name : v);

export const openLeadsFormula = "AND({doi_status} = 'offen', LEFT({lead_id}, 5) = 'quiz_')";

/** Diese Felder zeigen, dass das Team mit der Person arbeitet: Termin, Webinar, Wiedervorlage oder Notiz. Dann bleibt der Eintrag. */
const KEEP_FIELDS = ["Calls", "deals_via_calls", "webinar", "next_action_owner", "next_action_note", "next_action_open", "nachfassen_am", "Notiz"];
const inUse = (f) => KEEP_FIELDS.some((k) => (Array.isArray(f[k]) ? f[k].length > 0 : !!f[k]));

/** "loeschen" | "behalten" (in Bearbeitung) | "" (nicht faellig). Unlesbares Datum gilt nie als faellig. */
export function judge(record, days, now = Date.now()) {
  const f = record?.fields || {};
  if (sel(f.doi_status) !== "offen" || !String(f.lead_id || "").startsWith("quiz_")) return "";
  const at = Date.parse(f.registered_at);
  if (!(at <= now - days * DAY)) return "";
  return inUse(f) ? "behalten" : "loeschen";
}

/** Zaehlt nur, schreibt nichts. */
export async function previewCleanup({ days, deps, now = Date.now() }) {
  const leads = await deps.listOpen();
  const urteile = leads.map((r) => judge(r, days, now));
  return { ok: true, tage: days, offen: leads.length, faellig: urteile.filter((u) => u === "loeschen").length, in_bearbeitung: urteile.filter((u) => u === "behalten").length };
}

export async function runCleanup({ days, deps, now = Date.now(), log = console }) {
  if (!days) return { skipped: "off" };
  const open = await deps.listOpen();
  const due = open.filter((r) => judge(r, days, now) === "loeschen").slice(0, MAX_PER_RUN);
  // "ohne Frist": waere heute ohne Wartezeit loeschbar, zeigt im Protokoll, dass die Regeln die offenen Leads erkennen.
  log.log(`[quiz-loeschung] offen ${open.length}, faellig ${due.length}, ohne Frist ${open.filter((r) => judge(r, 0, now) === "loeschen").length}`);
  let deleted = 0, failed = 0;
  for (const { id } of due) {
    try {
      // Frisch lesen: zwischen Liste und Loeschen kann jemand den Link angeklickt haben.
      const fresh = await deps.getLead(id);
      if (judge(fresh, days, now) !== "loeschen") continue;
      // Erst Plunk: scheitert das, bleibt der Lead stehen und der naechste Lauf holt beides nach.
      // createdTime statt registered_at: bei einer Wiederholung ist der Kontakt aelter als registered_at.
      await deps.deleteContact?.(fresh.fields.email, Date.parse(fresh.createdTime));
      await deps.deleteLead(id);
      deleted++;
    } catch (err) {
      failed++;
      log.error(`[quiz-loeschung] ${id}: ${redact(err?.message)}`);
    }
  }
  log.log(`[quiz-loeschung] ${deleted} unbestaetigte Eintraege geloescht, ${failed} Fehler`);
  if (failed) await Promise.resolve(deps.alert?.("Quiz: unbestaetigte Eintraege nicht vollstaendig geloescht, naechster Versuch in 24 Stunden", { fehler: failed })).catch(() => {});
  return { deleted, failed };
}

/** Kontakt in Plunk loeschen, aber nur, wenn ihn allein die Bestaetigungsmail angelegt hat:
 *  nicht abonniert, nicht aelter als der Eintrag, keine Felder ausser den Startwerten. Andere bleiben (Sperrliste, Kundinnen). */
export async function deleteQuizContact(email, leadCreatedAt, opts = {}) {
  const o = { timeoutMs: 10_000, ...opts };
  const addr = String(email || "").trim().toLowerCase();
  if (!addr) return false;
  const { data } = await plunkSend("GET", `/contacts?limit=20&search=${encodeURIComponent(addr)}`, undefined, o);
  if (!Array.isArray(data)) throw new Error("Plunk GET /contacts -> unerwartete Antwort");
  const c = data.find((x) => String(x.email).toLowerCase() === addr);
  if (!c || c.subscribed !== false || !(Date.parse(c.createdAt) >= leadCreatedAt - 5 * 60_000)) return false;
  if (Object.entries(c.data || {}).some(([k, v]) => !(k in CONTACT_DEFAULTS) || v !== CONTACT_DEFAULTS[k])) return false;
  await plunkSend("DELETE", `/contacts/${encodeURIComponent(c.id)}`, undefined, o);
  return true;
}

/** Erster Lauf eine Minute nach dem Start, danach taeglich. */
export function scheduleCleanup(run, { alert, firstMs = 60_000, everyMs = DAY } = {}) {
  const safe = () => run().catch((err) => {
    const error = redact(err?.message);
    console.error("[quiz-loeschung] Lauf fehlgeschlagen:", error);
    return Promise.resolve(alert?.("Quiz: Loeschlauf fehlgeschlagen, naechster Versuch in 24 Stunden", { error })).catch(() => {});
  });
  setTimeout(() => { safe(); setInterval(safe, everyMs).unref(); }, firstMs).unref();
}
