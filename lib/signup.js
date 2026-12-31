// Webinar-Anmeldung von der eigenen Seite -> Plunk (Event webinar_angemeldet). Nur Shift, Schalter PLUNK_SIGNUP_MODE: "off" (Default) | "live".
// Nur mit consent_version: ohne die neue Einwilligung im Formular wird nichts angelegt.
import { plunkSend } from "./plunk.js";
import { PLUNK_DEFAULTS } from "./waitlistLead.js";

export const SIGNUP_EVENT = "webinar_angemeldet";
const TIMEOUT_MS = 2500; // die Anmeldeseite wartet auf die Antwort
const VERSION_RE = /^shift-[a-z0-9-]{1,40}$/;
const UTM_DEFAULTS = { source: "direct", medium: "none", campaign: "direct-organic" };
const split = (v) => String(v || "").split("|").filter(Boolean);
const join = (set) => `|${[...set].sort((a, b) => a.slice(-10).localeCompare(b.slice(-10))).join("|")}|`;

export async function sendSignup({ email, firstname, broadcastDate, utm, consentVersion }, { env = process.env, fetchFn = fetch, now = Date.now() } = {}) {
  if (!VERSION_RE.test(String(consentVersion || ""))) return { skipped: "no_consent" };
  const opts = { env, fetchFn, timeoutMs: TIMEOUT_MS };
  const address = String(email).trim().toLowerCase();
  const { data: found } = await plunkSend("GET", `/contacts?limit=20&search=${encodeURIComponent(address)}`, undefined, opts);
  if (!Array.isArray(found)) throw new Error("Plunk GET /contacts -> unerwartete Antwort");
  const contact = found.find((c) => String(c.email).toLowerCase() === address);
  const start = Number(broadcastDate) * 1000;
  const key = `shift-${new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(start)}`;
  // Aus MeetAlfred importierte Kontakte sind gesperrt, weil keine Einwilligung vorlag. Die liegt jetzt vor.
  const linkedin = contact?.subscribed === false && contact.data?.kontaktart === "meetalfred";
  const data = {
    ...(contact ? {} : PLUNK_DEFAULTS),
    ...(linkedin ? { kontaktart: "newsletter" } : {}),
    ...(firstname ? { firstname: String(firstname).trim().slice(0, 120) } : {}),
    letztes_webinar: key,
    letztes_webinar_at: new Date(start).toISOString(),
    webinare_angemeldet: join(new Set([...split(contact?.data?.webinare_angemeldet), key])),
    einwilligung_at: new Date(now).toISOString(),
    einwilligung_quelle: consentVersion,
  };
  for (const [k, v] of Object.entries(utm || {})) {
    if (["source", "medium", "campaign", "content", "term"].includes(k) && v && v !== UTM_DEFAULTS[k]) data[`utm_${k}`] = /^\d+$/.test(v) ? `id-${v}` : String(v).slice(0, 200);
  }
  // "subscribed" bleibt weg (ausser oben): Abgemeldete bleiben abgemeldet, neue Kontakte sind abonniert.
  await plunkSend("POST", "/v1/track", { event: SIGNUP_EVENT, email: address, ...(linkedin ? { subscribed: true } : {}), data }, opts);
  return { ok: true, key, created: !contact };
}
