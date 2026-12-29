import crypto from "node:crypto";
import { cleanCheck, QUIZ_TYPE } from "./bookings.js";
import { BASE_RE } from "./quizPlunk.js";
import { istOffen, quizText } from "./quizText.js";
// Yoga-Business-Quiz (dein-test.yogini-glow.de) -> Leads. Der Service ist der einzige Schreiber nach Airtable.
// Modus (QUIZ_LEADS_MODE): "off" | "shadow" (prueft und loggt, schreibt NICHTS) | "live" (Default).
export const LEADS_TABLE = "Leads";
export const QUIZ_MAGNET = "yoga_business_report_2027";
// Record in "Lead-Magnete" (angelegt 2026-12-15), damit die Funnel-KPIs den Quiz-Funnel mitzaehlen.
export const QUIZ_MAGNET_RECORD_ID = "recyP5ImBuK4dNZrv";

const TYPES = ["U", "A", "I", "D"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const points = (o) => TYPES.map((t) => `${t}${Math.max(0, Math.min(100, Number(o?.[t]) || 0))}`).join(" ");
const lines = (o, keys) => keys.map((k) => `${k}: ${text(o?.[k], 120)}`).filter((l) => !l.endsWith(": ")).join("\n");

const SC_KEYS = ["gefunden", "vertrauen", "erwaehnt", "spezial"];
const SC_QIDS = ["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9", "q10", "q11", "q12", "q13"];
const SC_VERSION_RE = /^version: (sc-\S+)/m; // Zeile in quiz_profil
const digits = (v) => (typeof v === "string" ? v.replace(/\D/g, "").slice(0, 15) : "");

/** Sichtbarkeits-Check 2027 (ab quiz_version sc-*): nutzt die bestehenden Felder, ohne Schema-Aenderung.
 *  quiz_punkte = "62 | schwaechste=vertrauen | gefunden25 vertrauen12 erwaehnt0 spezial25", phone = WhatsApp-Nummer,
 *  quiz_profil = Version, Prioritaet, WhatsApp-Einwilligung; quiz_antworten = q1..q13. quiz_typ_* bleiben leer. */
function planSichtbarkeitsCheck(body, email, utm) {
  const score = Math.max(0, Math.min(100, Math.round(Number(body.score) || 0)));
  const weak = text(body.schwaechste, 20);
  const saeulen = SC_KEYS.map((k) => `${k}${Math.max(0, Math.min(25, Math.round(Number(body.saeulen?.[k]) || 0)))}`).join(" ");
  const wa = digits(body.whatsapp);
  const fields = {
    lead_id: `quiz_${email}`,
    email,
    first_name: text(body.firstname, 60),
    funnel_type: "quiz",
    lead_magnet: QUIZ_MAGNET,
    lead_magnet_ref: [QUIZ_MAGNET_RECORD_ID],
    quiz_punkte: `${score} | schwaechste=${weak} | ${saeulen}`,
    quiz_profil: [`version: ${text(body.quiz_version, 20)}`, `prioritaet: ${body.prioritaet ? "ja" : "nein"}`, `whatsapp_einwilligung: ${wa && body.consent_whatsapp === true ? "ja" : "nein"}`, cleanCheck(body.event_id) && `check: ${body.event_id}`].filter(Boolean).join("\n"),
    quiz_antworten: lines(body.antworten, SC_QIDS),
    consent_version: text(body.consent_version, 20),
    utm_source: text(utm.source, 100) || "direct",
    utm_medium: text(utm.medium, 100) || "none",
    utm_campaign: text(utm.campaign, 100) || "direct-organic",
    utm_content: text(utm.content, 100),
    utm_term: text(utm.term, 100),
  };
  if (wa.length >= 9) fields.phone = `+${wa}`;
  return { fields };
}

/** Baut aus dem Quiz-Payload die Airtable-Felder. Wirft bei ungueltigen Daten einen 400er. */
export function planQuizLead(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("body fehlt");
  const email = text(body.email, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad("email ungueltig");
  if (body.consent !== true) throw bad("consent fehlt");
  const utm = body.utm && typeof body.utm === "object" ? body.utm : {};
  if (/^sc-/.test(text(body.quiz_version, 20))) {
    if (!SC_KEYS.includes(text(body.schwaechste, 20)) && body.schwaechste !== "spezial") throw bad("schwaechste ungueltig");
    return planSichtbarkeitsCheck(body, email, utm);
  }
  const main = text(body.typ_haupt, 1);
  if (!TYPES.includes(main)) throw bad("typ_haupt ungueltig");
  const side = text(body.typ_neben, 1);
  const fields = {
    lead_id: `quiz_${email}`,
    email,
    first_name: text(body.firstname, 60),
    funnel_type: "quiz",
    lead_magnet: QUIZ_MAGNET,
    lead_magnet_ref: [QUIZ_MAGNET_RECORD_ID],
    quiz_typ_haupt: main,
    quiz_punkte: points(body.punkte),
    quiz_profil: lines(body.profil, ["form", "erfahrung", "einkommen"]),
    quiz_antworten: lines(body.antworten, ["q4", "q5", "q6", "q7", "q8", "q9", "q10", "q11", "q12"]),
    consent_version: text(body.consent_version, 20),
    utm_source: text(utm.source, 100) || "direct",
    utm_medium: text(utm.medium, 100) || "none",
    utm_campaign: text(utm.campaign, 100) || "direct-organic",
    utm_content: text(utm.content, 100),
    utm_term: text(utm.term, 100),
  };
  if (TYPES.includes(side)) fields.quiz_typ_neben = side;
  return { fields };
}

/** Anstehende Quiz-Gespraeche ohne Ergebnis. Enthaelt keine Personendaten, verglichen wird danach im Code. */
export const offeneTermineFormel = `AND({termin_typ} = '${QUIZ_TYPE}', {termin_status} = 'gebucht', IS_AFTER({scheduled_at}, NOW()), FIND('gibt es kein Ergebnis', {quiz_ergebnis}))`;

/** Test erst nach der Buchung gemacht: Ergebnis an die anstehenden Termine derselben Person schreiben.
 *  Ein Fehler hier darf den Lead nie verlieren, deshalb nur melden. */
async function trageNach(fields, deps, log) {
  if (!deps.findOpenQuizCalls) return;
  try {
    const nummer = digits(fields.phone);
    for (const c of await deps.findOpenQuizCalls()) {
      const f = c.fields || {}, gleich = String(f.booking_email || "").trim().toLowerCase() === fields.email || (nummer.length >= 9 && digits(f.phone) === nummer);
      const t = gleich && istOffen(f.quiz_ergebnis) && quizText(fields, { thema: f.qualifier_focus, frage: f.qualifier_open_questions });
      if (t) await deps.updateCall(c.id, { quiz_ergebnis: t });
    }
  } catch (err) {
    log.log(`[quiz] Ergebnis nicht am Termin nachgetragen: ${err?.message}`);
    await deps.alert?.("Quiz-Ergebnis nicht am Termin nachgetragen", { error: err?.message });
  }
}

const newToken = () => crypto.randomBytes(24).toString("hex");
const TOKEN_RE = /^[a-f0-9]{48}$/;
const CODE_RE = TOKEN_RE; // ergebnis_code hat dasselbe Format, ist aber immer ein eigener Wert

/** Ein Test meldet sich bis zu zweimal: nach der E-Mail und noch einmal mit der WhatsApp-Nummer. Aufrufe je Adresse
 *  laufen nacheinander, sonst entstuenden zwei Datensaetze. Die Bestaetigungsmail geht je Test und Adresse nur einmal raus. */
const schlange = new Map(), gemailt = new Map();
const MAIL_RUHE_MS = 2 * 3600e3;
export async function processQuizLead(body, opts) {
  const key = text(body?.email, 200).toLowerCase();
  const lauf = Promise.resolve(schlange.get(key)).catch(() => {}).then(() => processOnce(body, opts));
  schlange.set(key, lauf);
  try { return await lauf; } finally { if (schlange.get(key) === lauf) schlange.delete(key); }
}

/** Zweite Meldung ohne Nummer darf eine frueher erteilte WhatsApp-Einwilligung nicht loeschen. */
function behalteWhatsapp(fields, alt = {}) {
  const ja = /^whatsapp_einwilligung: ja$/m;
  if (fields.phone || !alt.phone || !ja.test(alt.quiz_profil || "")) return fields;
  return { ...fields, quiz_profil: String(fields.quiz_profil).replace(/^whatsapp_einwilligung: nein$/m, "whatsapp_einwilligung: ja") };
}

async function processOnce(body, { mode = "live", deps, log = console }) {
  if (mode === "off") return { ignored: true, reason: "off" };
  let { fields } = planQuizLead(body);
  if (mode !== "live") {
    log.log(`[quiz-shadow] wuerde Lead schreiben: ${fields.lead_id} ${fields.quiz_typ_haupt || fields.quiz_punkte}`);
    return { shadow: true };
  }
  const existing = await deps.findLead(fields.lead_id);
  if (existing) {
    fields = behalteWhatsapp(fields, existing.fields);
    // Wiederholung des Quiz: Ergebnis aktualisieren, Bestaetigungsstatus bleibt erhalten. Der Anmeldezeitpunkt auch,
    // ausser der Eintrag ist noch offen: dann beginnt die Loeschfrist (quizCleanup.js) mit der neuen Mail von vorn.
    const status = existing.fields?.doi_status || "offen";
    const extra = {};
    let token = existing.fields?.doi_token || "";
    if (status === "offen" && !token) { token = newToken(); extra.doi_token = token; extra.doi_status = "offen"; }
    if (status === "offen") extra.registered_at = new Date().toISOString();
    await deps.updateLead(existing.id, { ...fields, ...extra });
    await trageNach(fields, deps, log);
    const mail = status === "offen" ? await confirmMail(body, fields, token, deps) : {};
    return { ok: true, action: "updated", leadId: fields.lead_id, recordId: existing.id, doiStatus: status, ...(status === "offen" ? { doiToken: token } : {}), ...mail };
  }
  const token = newToken();
  const created = await deps.createLead({ ...fields, registered_at: new Date().toISOString(), doi_status: "offen", doi_token: token });
  await trageNach(fields, deps, log);
  const dup = deps.linkDuplicates ? await deps.linkDuplicates(created.id, fields.email).catch(() => ({ linked: 0 })) : { linked: 0 };
  const mail = await confirmMail(body, fields, token, deps);
  return { ok: true, action: "created", leadId: fields.lead_id, recordId: created.id, duplicateLeadsLinked: dup.linked, doiStatus: "offen", doiToken: token, ...mail };
}

/** doiMailSent: true = Plunk hat die Bestaetigungsmail uebernommen, sonst verschickt das Quiz sie selbst. */
async function confirmMail(body, fields, token, deps) {
  if (!deps.sendConfirmMail) return {};
  const check = cleanCheck(body.event_id), key = check && `${fields.email} ${check} ${token}`, jetzt = Date.now();
  for (const [k, t] of gemailt) if (jetzt - t > MAIL_RUHE_MS) gemailt.delete(k);
  if (key && gemailt.has(key)) return { doiMailSent: true };
  const sent = await deps.sendConfirmMail({ email: fields.email, firstname: fields.first_name, token, baseUrl: text(body.public_url, 100) });
  if (sent && key) gemailt.set(key, jetzt); // nur bei Erfolg: sonst verschickt das Quiz selbst
  return { doiMailSent: sent };
}

/** Abmelden ueber den Token aus der Mail: setzt doi_status=abgemeldet. Idempotent. Unbekannter Token -> ok:false. */
export async function unsubscribeQuizLead(body, { mode = "live", deps }) {
  if (mode !== "live") return { ignored: true, reason: mode };
  const token = typeof body?.token === "string" ? body.token : "";
  if (!TOKEN_RE.test(token)) throw bad("token ungueltig");
  const lead = await deps.findByToken(token);
  if (!lead) return { ok: false, reason: "unknown" };
  if (lead.fields?.doi_status === "abgemeldet") return { ok: true, alreadyUnsubscribed: true };
  await deps.updateLead(lead.id, { doi_status: "abgemeldet" });
  if (lead.fields?.email) await deps.trackUnsubscribed?.(lead.fields.email);
  return { ok: true, alreadyUnsubscribed: false };
}

/** Persoenlicher Link zur Ergebnisseite. Ohne Code oder erlaubte Adresse leer, dann laeuft alles wie ohne Link. */
function ergebnisLink(baseUrl, code) {
  const base = text(baseUrl, 100);
  return CODE_RE.test(code || "") && BASE_RE.test(base) ? `${base}/ergebnis?c=${code}` : "";
}

/** Double-Opt-in: Token aus dem Bestaetigungslink einloesen. Idempotent (zweiter Klick aendert nichts).
 *  Doppelklick: der zweite Aufruf wartet auf den ersten, sonst entstuenden zwei Codes und der Link in der Mail waere tot. */
const laufend = new Map();
export async function confirmQuizLead(body, { mode = "live", deps }) {
  if (mode !== "live") return { ignored: true, reason: mode };
  const token = typeof body?.token === "string" ? body.token : "";
  if (!TOKEN_RE.test(token)) throw bad("token ungueltig");
  const lauf = Promise.resolve(laufend.get(token)).catch(() => {}).then(() => confirmOnce(token, body, deps));
  laufend.set(token, lauf);
  try { return await lauf; } finally { if (laufend.get(token) === lauf) laufend.delete(token); }
}

async function confirmOnce(token, body, deps) {
  const lead = await deps.findByToken(token);
  const f = lead?.fields;
  if (!lead || f?.doi_status === "abgemeldet") return { ok: false, reason: "unknown" };
  const out = { ok: true, firstname: f.first_name || "", email: f.email || "", typ_haupt: f.quiz_typ_haupt?.name ?? f.quiz_typ_haupt ?? "", typ_neben: f.quiz_typ_neben?.name ?? f.quiz_typ_neben ?? "", quiz_punkte: f.quiz_punkte || "" };
  const mitLink = (code) => { const url = ergebnisLink(body.public_url, code); return url ? { ergebnis_url: url } : {}; };
  // Wer vor dem Ergebnislink bestaetigt hat, bekommt bewusst keinen Code nachgetragen.
  if (f.doi_status === "bestaetigt") return { ...out, alreadyConfirmed: true, ...mitLink(f.ergebnis_code) };
  const consentAt = new Date().toISOString();
  // Eigener Code: doi_token kann auch abmelden, die Kennung des Tests geht an Meta und in den Buchungslink.
  const code = f.ergebnis_code || newToken();
  await deps.updateLead(lead.id, { doi_status: "bestaetigt", doi_confirmed_at: consentAt, ...(f.ergebnis_code ? {} : { ergebnis_code: code }) });
  // Alte Typ-Quiz-Leads haben keine Ergebnisseite, dort also auch kein Link.
  const link = SC_VERSION_RE.test(f.quiz_profil || "") ? mitLink(code) : {};
  // planMailSent: true = der Ablauf in Plunk schickt den Plan, sonst verschickt ihn das Quiz selbst.
  const planUrl = text(body.plan_url, 300);
  const planMailSent = deps.trackConfirmed && f.email && /^https:\/\//.test(planUrl) ? await deps.trackConfirmed({ email: f.email, fields: f, planUrl, ergebnisUrl: link.ergebnis_url, consentAt }) : false;
  return { ...out, alreadyConfirmed: false, planMailSent, ...link };
}

/** Ergebnis zum persoenlichen Link. Gibt nur heraus, was die Ergebnisseite braucht: nie E-Mail, Telefon, Token oder UTMs. */
export async function getQuizResult(body, { mode = "live", deps }) {
  if (mode !== "live") return { ignored: true, reason: mode };
  const code = typeof body?.code === "string" ? body.code : "";
  if (!CODE_RE.test(code)) throw bad("code ungueltig");
  let lead;
  try { lead = await deps.findByCode(code); }
  catch (err) { throw new Error(String(err?.message).replaceAll(code, "***")); } // die Meldung geht ans Team und enthaelt sonst den Code
  const f = lead?.fields || {}, profil = String(f.quiz_profil || "");
  const version = SC_VERSION_RE.exec(profil)?.[1];
  if (!version) return { ok: false, reason: "unknown" };
  const antworten = {};
  for (const zeile of String(f.quiz_antworten || "").split("\n")) {
    const [, id, wert] = /^(q\d+): (.+)$/.exec(zeile.trim()) || [];
    if (SC_QIDS.includes(id)) antworten[id] = wert;
  }
  return { ok: true, firstname: f.first_name || "", antworten, quiz_version: version, check: /^check: (\S+)/m.exec(profil)?.[1] || "" };
}
