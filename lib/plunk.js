// Termin- und Kaufstand -> Plunk, damit die Wartelisten-Serie nach Buchung oder Kauf keine Verkaufsmails mehr schickt.
// Modus (PLUNK_EVENTS_MODE): "off" (Default) | "shadow" (sucht nur, schreibt NICHTS) | "live".
// Events und Felder laut wiki/easy2-abloesung/events-und-felder-plunk.md.
import { redact } from "./waitlistLead.js";

const TIMEOUT_MS = 2500; // Buchung und Kasse warten auf die Antwort
const RECENT_MS = 30 * 864e5;

const sel = (v) => (v && typeof v === "object" ? v.name : v);

/* ---------- Stand aus Airtable-Records ableiten (ohne I/O) ---------- */

/** Anstehender oder hoechstens 30 Tage alter Termin. Easy2-Termine haben ein leeres termin_status und zaehlen mit.
 *  Direktkaeufe ohne Gespraech (Downsell_ohne_Call) zaehlen nicht. Der spaeteste Termin gewinnt. */
export function activeCall(calls, now = Date.now()) {
  return calls
    .filter(({ fields: f }) => sel(f.termin_status) !== "abgesagt" && sel(f.termin_typ) !== "Downsell_ohne_Call" && Date.parse(f.scheduled_at) > now - RECENT_MS)
    .sort((a, b) => Date.parse(b.fields.scheduled_at) - Date.parse(a.fields.scheduled_at))[0] || null;
}

export function terminFields(status, f = {}) {
  const out = { termin_status: status };
  if (sel(f.termin_typ)) out.termin_typ = sel(f.termin_typ);
  if (f.scheduled_at) out.termin_at = f.scheduled_at;
  return out;
}

/** Produkttext -> Kauf-Felder. Leeres Produkt gilt als Hauptausbildung (kommt bei von Hand gepflegten Deals vor). */
export function kaufFields(product, orderDate) {
  const p = String(product || "").toLowerCase();
  const out = { kaeuferin: true };
  if (!p || p.includes("feminine balance")) out.kauf_feminine_balance = true;
  if (p.includes("maternity balance")) out.kauf_maternity_balance = true;
  if (p.includes("hormon yoga ausbildung")) out.kauf_hormon_yoga = true;
  if (orderDate) out.letzter_kauf_at = orderDate;
  return out;
}

const isSold = ({ fields: f }) =>
  !!f.order_date && sel(f.deal_stage) !== "storniert" && !["refunded", "cancelled"].includes(sel(f.status)) && sel(f.deal_valid_flag) !== "dead";

/** Kauf-Felder aus allen gueltigen Deals, {} ohne Kauf. */
export function kaufFieldsFromDeals(deals) {
  const sold = deals.filter(isSold).sort((a, b) => a.fields.order_date.localeCompare(b.fields.order_date));
  return Object.assign({}, ...sold.map((d) => kaufFields(d.fields.product, d.fields.order_date)));
}

/** Vorgeschichte beim Wartelisten-Eintrag. Ohne aktiven Termin "keiner": loescht ein altes "gebucht" aus dem Vorjahr. */
export function historyFields(calls, deals, now = Date.now()) {
  const call = activeCall(calls, now);
  return { ...terminFields(call ? "gebucht" : "keiner", call?.fields), ...kaufFieldsFromDeals(deals) };
}

/* ---------- Plunk ---------- */

/** /v1/track nimmt nur den Public Key (pk_), alle anderen Routen nur den Secret Key (sk_), sonst 401. */
export function plunkKey(path, env = process.env) {
  const name = path === "/v1/track" ? "PLUNK_PUBLIC_KEY" : "PLUNK_API_KEY";
  if (!env[name]) throw new Error(`${name} fehlt`);
  return env[name];
}

export const plunkPost = (path, body, opts) => plunkSend("POST", path, body, opts);

export async function plunkSend(method, path, body, { env = process.env, fetchFn = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const api = (env.PLUNK_API_URL || "").replace(/\/+$/, "");
  if (!api) throw new Error("PLUNK_API_URL fehlt");
  const key = plunkKey(path, env);
  const res = await fetchFn(api + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Plunk ${method} ${path.split("?")[0]} -> HTTP ${res.status}`);
  return res.status === 204 ? {} : res.json();
}

/** Welche der Adressen kennt Plunk? Hoechstens 500 je Aufruf. */
export async function knownContacts(emails, opts) {
  const { found } = await plunkPost("/contacts/lookup", { emails }, opts);
  if (!Array.isArray(found)) throw new Error("Plunk POST /contacts/lookup -> unerwartete Antwort");
  return found;
}

/** Event samt Feldern fuer einen BEKANNTEN Kontakt. /v1/track wuerde unbekannte als abonniert anlegen,
 *  wer nur bucht oder kauft, hat aber nicht in Werbemails eingewilligt. "subscribed" wird nie gesendet:
 *  Abgemeldete bleiben abgemeldet. Beim spaeteren Wartelisten-Eintrag holt historyFields den Stand nach. */
export async function sendEvent(event, email, data, { mode = "off", log = console, ...opts } = {}) {
  if (mode !== "live" && mode !== "shadow") return { skipped: "off" };
  if (!(await knownContacts([email], opts)).length) return { skipped: "unknown_contact" };
  if (mode === "shadow") {
    log.log(`[plunk-shadow] wuerde ${event} senden (${Object.keys(data).join(", ")})`);
    return { shadow: true, event };
  }
  await plunkPost("/v1/track", { event, email, data }, opts);
  return { ok: true, event };
}

/** Ein Plunk-Fehler darf Termin und Bestellung nie stoppen: melden, weitermachen. Ohne deps.sendEvent passiert nichts. */
export async function notifyPlunk(deps, recordId, run) {
  if (!deps.sendEvent) return undefined;
  try {
    return await run();
  } catch (err) {
    await Promise.resolve(deps.alert?.("In Airtable gespeichert, Uebergabe an Plunk fehlgeschlagen (scripts/plunk-abgleich.js holt es nach)", { recordId, error: redact(err?.message) })).catch(() => {});
    return { failed: true };
  }
}
