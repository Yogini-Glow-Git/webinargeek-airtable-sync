// Wartelisten-Seite (warteliste.yogini-glow.de) -> Leads, danach optional an das Mailtool.
// Modus (WAITLIST_LEADS_MODE): "off" (Default) | "shadow" (prueft und loggt ohne PII, schreibt NICHTS) | "live".
// Mail-Ziel (WAITLIST_MAIL_TARGET): "none" (Default) | "easy2" | "plunk".
import { knownContacts, plunkSend } from "./plunk.js";

export const LEADS_TABLE = "Leads";
/** Startwerte fuer NEUE Plunk-Kontakte: "ungleich"-Regeln treffen Kontakte nicht, denen das Feld fehlt.
 *  Nie an bekannte Kontakte senden, das wuerde Kaeufe und Webinar-Historie ueberschreiben. */
export const PLUNK_DEFAULTS = {
  kaeuferin: false, kauf_feminine_balance: false, kauf_maternity_balance: false, kauf_hormon_yoga: false, kauf_storniert: false,
  webinare_angemeldet: "|", webinare_teilgenommen: "|", webinare_replay: "|", webinar_einladungen: "|", aktionen: "|",
};
export const WAITLIST_LIST_ID = 178254506; // Easy2 "7. Ausbildungsbroschuere+LM"
export const WAITLIST_EASY2_TAG = "Warteliste-2026-Lead"; // startet in Easy2 die Mailserie
export const WAITLIST_EASY2_TAGS = [WAITLIST_EASY2_TAG, "Warteliste-2026-nurture-aktiv"]; // beide wie das alte Formular
export const WAITLIST_YEAR = "2026";
export const PLUNK_EVENT = "warteliste_eingetragen";
// Gleiche Werte wie in lib/leadMagnet.js fuer Liste 178254506, damit der alte Easy2-Webhook denselben Lead trifft.
export const WAITLIST_MAGNET = "ausbildungsbroschuere";
export const WAITLIST_MAGNET_RECORD_ID = "recX2e9z9APvlEztp";

const EASY2_API = "https://yogini-glow.easy2.de/api/site";
const UTM_KEYS = ["source", "medium", "campaign", "content", "term"];
// Vorgaben fuer Eintraege ohne Kampagne. Schickt die Seite genau diese Werte, gilt das nicht als Herkunft.
const UTM_DEFAULTS = { source: "direct", medium: "none", campaign: "direct-organic" };
const EMAIL_RE = /^[^\s@<>"(),:;[\]\\]+@(?:[^\s@<>"'(),:;[\]\\.]+\.)+[^\s@<>"'(),:;[\]\\.]{2,}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const text = (v, max) =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max).trim() : "";

/** Fehlertexte ohne URLs (Airtable-Filter enthalten die E-Mail) und ohne E-Mail-Adressen. */
export function redact(message) {
  return String(message || "")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[^\s"'<>:,{}]+(@|%40)[^\s"'<>,{}]+/gi, "<email>")
    .slice(0, 300);
}

/** Prueft die Eingabe und baut die Airtable-Felder. Wirft bei ungueltigen Daten einen 400er. */
export function planWaitlistLead(body, now = new Date()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("body fehlt");
  const email = text(body.email, 201).toLowerCase();
  if (email.length > 200 || !EMAIL_RE.test(email)) throw bad("email ungueltig");
  const firstName = text(body.first_name, 60).replace(/[<>{}]/g, "").trim();
  if (!firstName) throw bad("first_name fehlt");
  if (body.consent !== true) throw bad("consent fehlt");

  const raw = body.utm && typeof body.utm === "object" ? body.utm : {};
  const utm = Object.fromEntries(UTM_KEYS.map((k) => [k, text(raw[k], 100)]));
  const hasUtm = UTM_KEYS.some((k) => utm[k] && utm[k] !== UTM_DEFAULTS[k]);
  // Einwilligung nie in die Zukunft datieren, unlesbare Werte durch den Eingangszeitpunkt ersetzen.
  const sent = typeof body.consent_at === "string" && ISO_RE.test(body.consent_at) ? Date.parse(body.consent_at) : NaN;
  const consentAt = (sent <= now.getTime() ? new Date(sent) : now).toISOString();

  const fields = {
    lead_id: `easy2_${email}`,
    email,
    first_name: firstName,
    last_name: "",
    phone: "",
    funnel_type: "easy2_direct",
    lead_magnet: WAITLIST_MAGNET,
    lead_magnet_ref: [WAITLIST_MAGNET_RECORD_ID],
    utm_source: utm.source || UTM_DEFAULTS.source,
    utm_medium: utm.medium || UTM_DEFAULTS.medium,
    utm_campaign: utm.campaign || UTM_DEFAULTS.campaign,
    utm_content: utm.content,
    utm_term: utm.term,
    consent_version: text(body.consent_version, 40),
  };
  return { fields, hasUtm, consentAt };
}

/** Felder fuer einen bestehenden Lead: Leeres ueberschreibt nichts. UTMs nur als kompletter Satz und nur,
 *  wenn der neue Eintrag welche mitbringt. Beim alten Weg behielt der Easy2-Kontakt ohne neue UTMs seine
 *  bisherigen, eine bezahlte Herkunft wurde also nie durch "direct" ersetzt. Ein vorhandener Vorname bleibt
 *  stehen ("Anna Maria" wird nicht zu "Anna"), der Lead-Magnet wird wie beim alten Easy2-Weg ersetzt. */
export function updateFieldsFor({ fields, hasUtm }, existingFields = {}) {
  const out = { ...fields };
  if (existingFields.first_name) delete out.first_name;
  for (const k of ["last_name", "phone", "consent_version"]) if (!out[k]) delete out[k];
  if (!hasUtm) for (const k of UTM_KEYS) delete out[`utm_${k}`];
  return out;
}

const inflight = new Map(); // lead_id -> laufende Verarbeitung (Doppelklick legt keinen zweiten Lead an)

export async function processWaitlistLead(body, { mode = "off", mailTarget = "none", consentAtField = "", deps, log = console } = {}) {
  if (mode !== "live" && mode !== "shadow") return { ok: false, ignored: true, reason: "off" };
  const plan = planWaitlistLead(body);
  if (mode === "shadow") {
    log.log(`[warteliste-shadow] gueltiger Eintrag, nichts geschrieben (UTM: ${plan.hasUtm ? "ja" : "nein"}, Mail-Ziel: ${mailTarget})`);
    return { shadow: true };
  }
  const key = plan.fields.lead_id;
  if (inflight.has(key)) return inflight.get(key);
  const run = writeLead(plan, { mailTarget, consentAtField, deps, log }).finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** Nachname aus einem anderen Lead derselben E-Mail (Webinar, Quiz), wenn der eigene keinen hat. */
async function lastNameFor(existing, email, { mailTarget, deps, log }) {
  if (existing?.fields?.last_name) return existing.fields.last_name;
  if (mailTarget !== "easy2") return ""; // nur Easy2 bekommt den vollen Namen
  try {
    return (await deps.findLeadsByEmail(email)).map((r) => r.fields?.last_name).find(Boolean) || "";
  } catch (err) {
    log.warn(`[warteliste] Nachname nicht ermittelt: ${redact(err?.message)}`);
    return "";
  }
}

/** Schon gebucht oder gekauft? Steht der Stand nicht im Eintrag, bekaeme sie trotzdem die Verkaufsmails.
 *  Die Seite wartet, deshalb mit Zeitlimit. Ohne Antwort geht der Eintrag ohne Vorgeschichte raus. */
async function historyFor(email, recordId, { mailTarget, deps, historyMs = 2000 }) {
  if (mailTarget !== "plunk" || !deps.findHistory) return {};
  let timer;
  const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error("Zeitlimit")), historyMs); });
  try {
    return await Promise.race([deps.findHistory(email), limit]);
  } catch (err) {
    await deps.alert("Warteliste: Termine und Kaeufe nicht ermittelt, bitte scripts/plunk-abgleich.js laufen lassen", { recordId, error: redact(err?.message) });
    return {};
  } finally {
    clearTimeout(timer);
  }
}

async function writeLead(plan, { mailTarget, consentAtField, deps, log }) {
  const { fields } = plan;
  const consent = consentAtField ? { [consentAtField]: plan.consentAt } : {};
  const existing = await deps.findLead(fields.lead_id);
  let recordId, action;
  if (existing) {
    await deps.updateLead(existing.id, { ...updateFieldsFor(plan, existing.fields), ...consent });
    recordId = existing.id;
    action = "updated";
  } else {
    recordId = (await deps.createLead({ ...fields, ...consent, registered_at: new Date().toISOString() })).id;
    action = "created";
  }

  // Ab hier ist der Lead gespeichert: Folgefehler werden gemeldet, kippen die Antwort aber nicht.
  // Namen aus Airtable mitgeben: Easy2 kennt nur EIN Namensfeld und wuerde sie sonst ueberschreiben.
  const [lastName, history] = await Promise.all([
    lastNameFor(existing, fields.email, { mailTarget, deps, log }),
    historyFor(fields.email, recordId, { mailTarget, deps }),
  ]);
  const mailPlan = {
    ...plan,
    history,
    fields: { ...fields, first_name: existing?.fields?.first_name || fields.first_name },
    lastName,
  };
  const [dup, mail] = await Promise.all([
    deps.linkDuplicates(recordId, fields.email).catch((err) => {
      log.warn(`[warteliste] Duplikat-Verlinkung fehlgeschlagen: ${redact(err?.message)}`);
      return { linked: 0 };
    }),
    deps.sendMail(mailTarget, mailPlan).catch(async (err) => {
      await deps.alert("Warteliste: Lead gespeichert, Uebergabe ans Mailtool fehlgeschlagen", {
        ziel: mailTarget,
        recordId,
        error: redact(err?.message),
      });
      return { target: mailTarget, failed: true };
    }),
  ]);
  // Abgemeldete werden nicht nebenbei wieder angemeldet. Das Team muss es aber wissen, sonst wartet sie vergeblich.
  if (mail?.unsubscribed) {
    await deps.alert("Warteliste: Kontakt ist im Mailtool abgemeldet und bekommt keine Mails, bitte persoenlich melden", {
      ziel: mailTarget,
      recordId,
    });
  }
  if (mail?.defaultsUnchecked) {
    await deps.alert("Warteliste: in Plunk eingetragen, aber ohne Startwerte (Pruefung auf bekannten Kontakt fehlgeschlagen), bitte newsletter-plunk/set_webinare.py laufen lassen", { recordId });
  }
  return { ok: true, action, recordId, duplicateLeadsLinked: dup?.linked ?? 0, mail };
}

/** Uebergabe ans Mailtool. Wirft bei Fehlern, Antworttexte bleiben wegen PII aussen vor. */
export async function sendToMailTarget(target, plan, { env = process.env, fetchFn = fetch, timeoutMs = 4000 } = {}) {
  if (target === "none") return { target };
  if (target === "easy2") return sendEasy2(plan, { env, fetchFn, timeoutMs });
  if (target === "plunk") return sendPlunk(plan, { env, fetchFn, timeoutMs });
  throw new Error("WAITLIST_MAIL_TARGET unbekannt");
}

/** Additiver Upsert wie tagEasy2ForBroadcast in lib/webinarRegistration.js. "subscribed" nur bei neuen Kontakten:
 *  Wer in Easy2 schon auf false steht, hat sich evtl. abgemeldet und bleibt so (das Team bekommt eine Meldung). */
async function sendEasy2({ fields, hasUtm, lastName }, { env, fetchFn, timeoutMs }) {
  if (!env.EASY2_API_KEY) throw new Error("EASY2_API_KEY fehlt");
  const signal = AbortSignal.timeout(timeoutMs); // gilt fuer beide Aufrufe zusammen, die Seite wartet hoechstens 8 s
  const post = async (body) => {
    const res = await fetchFn(`${EASY2_API}/contacts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.EASY2_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.id) throw new Error(`Easy2 POST /contacts -> HTTP ${res.status}`);
    return data;
  };
  const body = {
    email: fields.email,
    name: [fields.first_name, lastName].filter(Boolean).join(" "),
    subscriberLists: [WAITLIST_LIST_ID],
  };
  if (hasUtm) {
    body.properties = UTM_KEYS.map((k) => `utm_${k}`)
      .filter((name) => fields[name])
      .map((name) => ({ name, value: fields[name], type: "string" }));
  }
  // Per API angelegte Kontakte sind NICHT abonniert, und die Serie nimmt nur Abonnierte auf (Test 22.12.2026).
  // Deshalb erst anlegen, am Erstellzeitpunkt neu/bekannt unterscheiden, dann Status und Kennzeichen setzen.
  const first = await post(body);
  const created = Number(first.createdOn) || 0;
  const isNew = created > 0 && Math.abs(Date.now() - (created < 1e12 ? created * 1000 : created)) < 120_000;
  const data = await post({ email: fields.email, tags: WAITLIST_EASY2_TAGS, ...(isNew ? { subscribed: true } : {}) });
  return { target: "easy2", unsubscribed: data.subscribed === false };
}

/** Plunk-Event laut wiki/easy2-abloesung/events-und-felder-plunk.md.
 *  "subscribed" fehlt absichtlich: Plunk legt neue Kontakte dann als abonniert an (die Einwilligung liegt vor)
 *  und laesst den Status bestehender Kontakte unveraendert, Abgemeldete bleiben also abgemeldet
 *  (docs.useplunk.com, trackEvent). Ein festes subscribed: true wuerde sie wieder anmelden. */
async function sendPlunk({ fields, hasUtm, consentAt, history }, { env, fetchFn, timeoutMs }) {
  const api = (env.PLUNK_API_URL || "").replace(/\/+$/, "");
  // /v1/track nimmt nur den Public Key (pk_), das Lesen des Kontakts danach nur den Secret Key (sk_).
  const missing = ["PLUNK_API_URL", "PLUNK_PUBLIC_KEY", "PLUNK_API_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`${missing.join(", ")} fehlt`);
  // null = Pruefung fehlgeschlagen: Eintrag geht trotzdem raus, ohne Startwerte, das Team bekommt eine Meldung
  const known = await knownContacts([fields.email], { env, fetchFn, timeoutMs: 1500 }).then((f) => f.length > 0, () => null);
  const linkedin = known === true && (await isLinkedinOnly(fields.email, { env, fetchFn }));
  const data = {
    ...(known === false ? PLUNK_DEFAULTS : {}),
    ...(linkedin ? { kontaktart: "newsletter" } : {}),
    ...history, // echte Kaeufe gewinnen
    firstname: fields.first_name,
    warteliste_jahrgang: WAITLIST_YEAR,
    einwilligung_at: consentAt,
    einwilligung_quelle: fields.consent_version || "warteliste",
  };
  if (hasUtm) {
    for (const k of UTM_KEYS) {
      const v = fields[`utm_${k}`];
      // Wie beim Kontaktimport: Platzhalter weglassen, reine Ziffern-IDs mit "id-" als Text halten.
      if (v && !v.includes("{{")) data[`utm_${k}`] = /^\d+$/.test(v) ? `id-${v}` : v;
    }
  }
  const res = await fetchFn(`${api}/v1/track`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.PLUNK_PUBLIC_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ event: PLUNK_EVENT, email: fields.email, ...(linkedin ? { subscribed: true } : {}), data }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Plunk POST /v1/track -> HTTP ${res.status}`);
  const contactId = (await res.json().catch(() => null))?.data?.contact;
  return { target: "plunk", unsubscribed: await isPlunkUnsubscribed(api, contactId, { env, fetchFn }), ...(known === null ? { defaultsUnchecked: true } : {}) };
}

/** Aus MeetAlfred importierte LinkedIn-Kontakte sind gesperrt, weil keine Einwilligung vorlag, nicht weil sie sich
 *  abgemeldet haben. Mit dem Eintrag liegt sie vor. Danach gilt kontaktart "newsletter", eine spaetere Abmeldung bleibt also.
 *  Fehler zaehlen als "nein": dann bleibt der Kontakt gesperrt und das Team bekommt die Meldung. */
async function isLinkedinOnly(email, { env, fetchFn }) {
  try {
    const { data } = await plunkSend("GET", `/contacts?limit=20&search=${encodeURIComponent(email)}`, undefined, { env, fetchFn, timeoutMs: 1500 });
    const c = data.find((x) => String(x.email).toLowerCase() === email);
    return c?.subscribed === false && c.data?.kontaktart === "meetalfred";
  } catch {
    return false;
  }
}

/** Liest den Status nach dem Event. Nur zur Meldung ans Team: Fehler zaehlen als "unbekannt" (null). */
async function isPlunkUnsubscribed(api, contactId, { env, fetchFn }) {
  if (!contactId) return null;
  try {
    const res = await fetchFn(`${api}/contacts/${encodeURIComponent(contactId)}`, {
      headers: { Authorization: `Bearer ${env.PLUNK_API_KEY}` },
      signal: AbortSignal.timeout(1000), // die Seite wartet insgesamt nur 8 Sekunden
      redirect: "error",
    });
    const contact = res.ok ? await res.json() : null;
    return typeof contact?.subscribed === "boolean" ? !contact.subscribed : null;
  } catch {
    return null;
  }
}
