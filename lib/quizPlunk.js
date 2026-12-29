// Quiz (Sichtbarkeits-Check) -> Plunk. Schalter QUIZ_MAIL_TARGET: "none" (Default) | "plunk".
// Ablauf: Eintrag -> Bestaetigungsmail (Vorlage in Plunk). Klick -> Event quiz_bestaetigt, der Ablauf in Plunk schickt den Plan.
// Meldet eine Funktion false, verschickt der Quiz-Server die Mail wie frueher selbst (SMTP). Kein Lead haengt an Plunk.
import { knownContacts, plunkPost } from "./plunk.js";
import { redact } from "./waitlistLead.js";

export const QUIZ_EVENT = "quiz_bestaetigt";
const TIMEOUT_MS = 5000; // der Quiz-Server wartet 30 s, Airtable braucht davon nach langer Ruhe rund 14
/** Startwerte fuer NEUE Kontakte: "ungleich"-Regeln in Plunk treffen Kontakte nicht, denen das Feld fehlt.
 *  Nie an bekannte Kontakte senden, das wuerde Kaeufe und Webinar-Historie ueberschreiben. */
export const CONTACT_DEFAULTS = {
  kaeuferin: false, kauf_feminine_balance: false, kauf_maternity_balance: false, kauf_hormon_yoga: false, kauf_storniert: false,
  webinare_angemeldet: "|", webinare_teilgenommen: "|", webinare_replay: "|", webinar_einladungen: "|", aktionen: "|",
};
/** Schwaechste Saeule -> Schritt im Plan, wie SCHRITT in mails.js des Quiz. */
const SCHRITT = { gefunden: [1, "Gefunden werden"], vertrauen: [2, "Vertrauen beweisen"], erwaehnt: [3, "Erwähnt werden"], spezial: [1, "Gefunden werden"] };
const UTM_KEYS = ["source", "medium", "campaign", "content", "term"];
export const BASE_RE = /^https:\/\/([a-z0-9-]+\.)*yogini-glow\.de$/;
const once = (value) => ({ value, persistent: false }); // nur fuer diese Mail, wird nicht am Kontakt gespeichert

/** Felder fuer den bestaetigten Kontakt aus dem Airtable-Lead. */
export function quizFields(f, consentAt) {
  const punkte = String(f.quiz_punkte || "");
  const weak = /schwaechste=(gefunden|vertrauen|erwaehnt|spezial)/.exec(punkte)?.[1] || "gefunden";
  const [nr, titel] = SCHRITT[weak];
  const out = {
    quiz_schwaechste: weak, quiz_schritt: nr, quiz_schritt_titel: titel,
    einwilligung_at: consentAt, einwilligung_quelle: `quiz-${f.consent_version || "doi"}`,
  };
  const score = /^(\d{1,3}) \|/.exec(punkte);
  if (score) out.quiz_punkte = Number(score[1]);
  const version = /version: (\S+)/.exec(String(f.quiz_profil || ""));
  if (version) out.quiz_version = version[1];
  if (f.first_name) out.firstname = f.first_name;
  for (const k of UTM_KEYS) {
    const v = f[`utm_${k}`];
    // Wie beim Kontaktimport: Platzhalter weglassen, reine Ziffern-IDs mit "id-" als Text halten.
    if (v && !v.includes("{{")) out[`utm_${k}`] = /^\d+$/.test(v) ? `id-${v}` : v;
  }
  return out;
}

/** Bestaetigungsmail. Legt neue Kontakte NICHT abonniert an und laesst den Status bekannter Kontakte unveraendert. */
export async function sendConfirmMail({ email, firstname, token, baseUrl, templateId }, opts = {}) {
  if (!templateId) throw new Error("QUIZ_DOI_TEMPLATE fehlt");
  if (!BASE_RE.test(baseUrl || "")) throw new Error("Quiz-Adresse fehlt oder ist nicht erlaubt");
  const o = { timeoutMs: TIMEOUT_MS, ...opts };
  const neu = !(await knownContacts([email], o)).length;
  await plunkPost("/v1/send", {
    to: email, template: templateId, tracking: false, // der Link enthaelt den Token und soll nicht umgeschrieben werden
    data: { ...(neu ? CONTACT_DEFAULTS : {}), vorname: once(firstname || "du"), confirm_url: once(`${baseUrl}/bestaetigen?t=${token}`) },
  }, o);
}

/** Einwilligung liegt mit dem Klick frisch vor, deshalb hier bewusst subscribed: true, auch fuer frueher Abgemeldete. */
export async function trackConfirmed({ email, fields, history = {}, planUrl, ergebnisUrl, consentAt }, opts = {}) {
  const o = { timeoutMs: TIMEOUT_MS, ...opts };
  const neu = !(await knownContacts([email], o)).length;
  await plunkPost("/v1/track", {
    event: QUIZ_EVENT, email, subscribed: true,
    data: { ...(neu ? CONTACT_DEFAULTS : {}), ...history, ...quizFields(fields, consentAt), plan_url: planUrl, ...(ergebnisUrl ? { ergebnis_url: ergebnisUrl } : {}) },
  }, o);
}

/** Abmeldung ueber den alten Link /abmelden. Unbekannte Adressen werden nicht angelegt. */
export async function trackUnsubscribed(email, opts = {}) {
  const o = { timeoutMs: TIMEOUT_MS, ...opts };
  if (!(await knownContacts([email], o)).length) return;
  await plunkPost("/v1/track", { event: "quiz_abgemeldet", email, subscribed: false }, o);
}

/** Bausteine fuer quizDeps(). Ohne "plunk" leer, dann bleibt alles wie bisher. Fehler: Team benachrichtigen, false melden. */
export function quizPlunkDeps(target, { templateId, findHistory, alert, ...opts }) {
  if (target !== "plunk") return {};
  const safe = async (title, run) => {
    try { await run(); return true; }
    catch (err) {
      await Promise.resolve(alert?.(title, { error: redact(err?.message) })).catch(() => {});
      return false;
    }
  };
  return {
    sendConfirmMail: (m) => safe("Quiz: Bestaetigungsmail ueber Plunk fehlgeschlagen, das Quiz verschickt sie selbst", () => sendConfirmMail({ ...m, templateId }, opts)),
    trackConfirmed: (m) => safe("Quiz: Bestaetigung nicht in Plunk angekommen, Plan-Mail kommt vom Quiz. Kontakt bitte in Plunk nachtragen", async () => {
      // Kauf- und Terminstand nur zur Vorsicht fuer spaetere Verkaufsmails: ein Fehler hier darf den Plan nicht aufhalten
      const history = await Promise.resolve(findHistory?.(m.email)).catch(() => ({}));
      await trackConfirmed({ ...m, history: history || {} }, opts);
    }),
    trackUnsubscribed: (email) => safe("Quiz: Abmeldung nicht in Plunk angekommen, bitte dort von Hand abmelden", () => trackUnsubscribed(email, opts)),
  };
}
