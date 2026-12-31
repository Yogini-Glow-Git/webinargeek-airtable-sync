// Live-Teilnahme am Shift-Webinar: WebinarGeek -> Plunk (Event webinar_teilgenommen, Feld webinare_teilgenommen).
// Modus (PLUNK_ATTENDANCE_MODE): "off" (Default) | "shadow" (liest und zaehlt, schreibt NICHTS) | "live".
// Abgefragt statt per Webhook, damit in WebinarGeek nichts einzurichten ist. Kein eigener Speicher:
// Was schon gemeldet ist, steht am Plunk-Kontakt im Feld webinare_teilgenommen.
import { plunkSend } from "./plunk.js";
import { PLUNK_DEFAULTS, redact } from "./waitlistLead.js";

export const ATTENDANCE_MODES = ["off", "shadow", "live"];
export const ATTENDANCE_EVENT = "webinar_teilgenommen";
const WG_API = "https://app.webinargeek.com/api/v2";
const WINDOW_MS = 72 * 3600e3; // nur Termine der letzten drei Tage, aeltere loesen nie Mails aus
const PER_PAGE = 1000;
const TIMEOUT_MS = 10_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export async function fetchLiveViewers({ webinarId, now = Date.now(), windowMs = WINDOW_MS, env = process.env, fetchFn = fetch }) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const q = new URLSearchParams({
      webinar_id: String(webinarId), watched_live: "true", nested_resources: "broadcast",
      watch_end_from: iso(now - windowMs), watch_end_to: iso(now), per_page: String(PER_PAGE), page: String(page),
    });
    const res = await fetchFn(`${WG_API}/subscriptions?${q}`, { headers: { "Api-Token": env.WEBINARGEEK_API_TOKEN }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`WebinarGeek GET /subscriptions -> HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.subscriptions)) throw new Error("WebinarGeek GET /subscriptions -> unerwartete Antwort");
    out.push(...data.subscriptions);
    if (!data.pages?.next) break;
  }
  return out;
}

/** E-Mail -> Kennungen "shift-JJJJ-MM-TT". Die Abfragefilter werden hier noch einmal geprueft. */
export function attendances(subscriptions, { funnel = "shift", now = Date.now(), windowMs = WINDOW_MS } = {}) {
  const out = new Map();
  for (const s of subscriptions) {
    const email = String(s.email || "").trim().toLowerCase();
    const start = Number(s.broadcast?.date) * 1000;
    if (!email || s.watched_live !== true || s.unsubscribed || !(start > now - windowMs && start <= now)) continue;
    if (!out.has(email)) out.set(email, new Set());
    out.get(email).add(`${funnel}-${new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(start)}`);
  }
  return out;
}

const split = (v) => String(v || "").split("|").filter(Boolean);
const join = (set) => `|${[...set].sort((a, b) => a.slice(-10).localeCompare(b.slice(-10))).join("|")}|`;

/** Ein Durchlauf. Unbekannte Adressen werden nur mit createUnknown angelegt, Abgemeldete bekommen kein Event. */
export async function runAttendance({ mode, webinarId, createUnknown = false, windowHours, verbose = false, now = Date.now(), env = process.env, fetchFn = fetch, log = console }) {
  const stats = { teilnehmerinnen: 0, gemeldet: 0, schonGemeldet: 0, unbekannt: 0, abgemeldet: 0, fehler: 0 };
  if (mode !== "shadow" && mode !== "live") return stats;
  const opts = { env, fetchFn, timeoutMs: TIMEOUT_MS };
  // Groesseres Fenster nur zum Probelesen im Shadow-Modus, live bleibt es bei drei Tagen.
  const windowMs = mode === "shadow" && windowHours > 0 ? windowHours * 3600e3 : WINDOW_MS;
  const subs = await fetchLiveViewers({ webinarId, now, windowMs, env, fetchFn });
  const viewers = attendances(subs, { now, windowMs });
  stats.teilnehmerinnen = viewers.size;
  let lastError;
  for (const [email, keys] of viewers) {
    try {
      const { data } = await plunkSend("GET", `/contacts?limit=20&search=${encodeURIComponent(email)}`, undefined, opts);
      if (!Array.isArray(data)) throw new Error("Plunk GET /contacts -> unerwartete Antwort");
      const contact = data.find((c) => String(c.email).toLowerCase() === email);
      if (!contact && !createUnknown) { stats.unbekannt++; continue; }
      const had = new Set(split(contact?.data?.webinare_teilgenommen));
      if ([...keys].every((k) => had.has(k))) { stats.schonGemeldet++; continue; }
      if (contact && contact.subscribed === false) { stats.abgemeldet++; continue; }
      // "subscribed" wird nie gesendet: neue Kontakte legt Plunk abonniert an, Abgemeldete bleiben abgemeldet.
      if (mode === "live") await plunkSend("POST", "/v1/track", {
        event: ATTENDANCE_EVENT, email,
        data: { ...(contact ? {} : PLUNK_DEFAULTS), webinare_teilgenommen: join(new Set([...had, ...keys])) },
      }, opts);
      stats.gemeldet++;
    } catch (err) {
      stats.fehler++;
      lastError = redact(err?.message);
    }
  }
  if (stats.teilnehmerinnen || verbose) log.log(`[teilnahme${mode === "shadow" ? "-shadow" : ""}]`, JSON.stringify({ eintraege: subs.length, ...stats }));
  if (stats.fehler) throw new Error(`${stats.fehler} von ${viewers.size} nicht gemeldet: ${lastError}`);
  return stats;
}

/** Alle 15 Minuten, nie zwei Laeufe gleichzeitig. Alarm nach einer Stunde ohne Erfolg. */
export function scheduleAttendance({ alert, firstMs = 120_000, everyMs = 15 * 60_000, log = console, ...run }) {
  let fails = 0, first = true;
  const tick = async () => {
    try {
      await runAttendance({ ...run, verbose: first, log }); // erster Lauf meldet sich auch ohne Treffer
      first = false;
      fails = 0;
    } catch (err) {
      const error = redact(err?.message);
      log.error("[teilnahme] Lauf fehlgeschlagen:", error);
      if (++fails === 4) await Promise.resolve(alert?.("Webinar-Teilnahmen kommen seit einer Stunde nicht in Plunk an, Versuche laufen weiter", { error })).catch(() => {});
    }
    setTimeout(tick, everyMs).unref();
  };
  setTimeout(tick, firstMs).unref();
}
