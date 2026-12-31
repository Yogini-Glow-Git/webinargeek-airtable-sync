const WG_API = "https://app.webinargeek.com/api/v2";
const EASY2_API = "https://yogini-glow.easy2.de/api/site";

// Deutsche 3-Buchstaben-Monatskuerzel, wie sie in den aktuellsten echten
// Easy2-Tags verwendet werden (per API verifiziert 2026-08-08: "Web_19Jul26_
// angemeldet", "Web_30Aug26_angemeldet" - neueste Konvention, aeltere Tags
// waren uneinheitlich: mal ohne Jahr, mal volles "April", mal ganz ohne Tag).
const GERMAN_MONTH_ABBR = ["Jan", "Feb", "Mrz", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

/* ------------------------------------------------------------------
   Funnel-Registry
   ------------------------------------------------------------------
   Bis 2026-09-09 gab es hier nur EIN Webinar (Pierre 2026-08-08: "Yoga Shift
   2026 - Yoga Expertin fuer Frauengesundheit", id 517362, alle 4 Wochen ein
   neuer Termin). Seither laeuft parallel ein ZWEITES Webinar mit eigener
   Zielgruppe und eigener Landing Page:

     shift -> "Yoga Shift 2026" (517362), B2B-Zielgruppe, shift.yogini-glow.de
     path  -> "The Yogini Path"  (583070), B2C-Zielgruppe, live-event.yogini-glow.de

   Warum je Funnel ein eigener Easy2-Tag-PREFIX: der Tag ist der Anker fuer
   Easy2-Automationen (Nurture-Mails, Call-Buchungsflow). Wuerden beide Funnel
   dieselbe Konvention "Web_<Datum>_angemeldet" benutzen, waeren B2C- und
   B2B-Anmeldungen in Easy2 nur noch am Termindatum unterscheidbar - die
   B2B-Strecke wuerde also auch B2C-Leads bearbeiten. Pierre hat deshalb
   (2026-09-09) getrennte Prefixes entschieden: Shift behaelt "Web" (alle
   Bestandstags/Automationen bleiben gueltig), Path bekommt "Path".

   Alles per ENV ueberschreibbar, damit ein neues Webinar die Rolle eines
   Funnels ohne Code-Aenderung uebernehmen kann. */
const FUNNELS = {
  shift: {
    key: "shift",
    label: "Yoga Shift 2026 (B2B)",
    webinarId: Number(process.env.WEBINARGEEK_MAIN_WEBINAR_ID || 517362),
    tagPrefix: process.env.EASY2_TAG_PREFIX_SHIFT || "Web",
  },
  path: {
    key: "path",
    label: "The Yogini Path (B2C)",
    webinarId: Number(process.env.WEBINARGEEK_PATH_WEBINAR_ID || 583070),
    tagPrefix: process.env.EASY2_TAG_PREFIX_PATH || "Path",
  },
  // Glow & Grow Wochenende (Advents-Special 12./13.12.2026, glow-grow.yogini-glow.de).
  // EIN Webinar mit ZWEI Episoden (je ein Termin): eine Anmeldung gilt fuer BEIDE
  // Tage. `allBroadcasts` schaltet deshalb von "naechster Termin" auf "alle
  // kuenftigen Termine des Webinars" um (siehe registerForAllBroadcasts).
  glowgrow: {
    key: "glowgrow",
    label: "Glow & Grow Wochenende (2 Tage)",
    webinarId: Number(process.env.WEBINARGEEK_GLOWGROW_WEBINAR_ID || 637003),
    tagPrefix: process.env.EASY2_TAG_PREFIX_GLOWGROW || "GlowGrow",
    allBroadcasts: true,
  },
};
// Wer keinen Funnel mitschickt, bekommt Shift - haelt jeden Bestands-Aufrufer
// (shift.yogini-glow.de, Easy2-Webhook, alter Zap) unveraendert am Laufen.
const DEFAULT_FUNNEL = "shift";

/** Funnel-Konfiguration aus einem Funnel-Schluessel ("shift"/"path"). Unbekannte
 *  Schluessel werfen bewusst, statt still auf Shift zu fallen - ein Tippfehler in
 *  der Landing-Page-Konfiguration soll NICHT dazu fuehren, dass B2C-Leads leise
 *  fuer das B2B-Webinar registriert werden. */
export function resolveFunnel(key) {
  if (!key) return FUNNELS[DEFAULT_FUNNEL];
  const funnel = FUNNELS[String(key).trim().toLowerCase()];
  if (!funnel) {
    throw new Error(`Unbekannter Funnel "${key}" - erlaubt: ${Object.keys(FUNNELS).join(", ")}`);
  }
  return funnel;
}

/** Umgekehrter Weg: aus einer WebinarGeek-webinar.id (z.B. aus dem eingehenden
 *  Webhook-Payload) den Funnel bestimmen, um den richtigen Tag-Prefix zu waehlen.
 *  Fallback auf Shift ist hier ABSICHT und kein Fehlerfall: fuer jedes andere
 *  Webinar im Account (Test-Webinare, On-Demand-Beispiel) bleibt damit exakt das
 *  Verhalten von vor der Funnel-Trennung erhalten. */
export function funnelForWebinarId(webinarId) {
  return (
    Object.values(FUNNELS).find((f) => f.webinarId === Number(webinarId)) || FUNNELS[DEFAULT_FUNNEL]
  );
}

function wgHeaders() {
  return { "Api-Token": process.env.WEBINARGEEK_API_TOKEN, "Content-Type": "application/json" };
}

class WebinarGeekApiError extends Error {
  constructor(message, { status, data } = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function wgFetch(url, options = {}) {
  const res = await fetch(url, { ...options, headers: wgHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new WebinarGeekApiError(
      `WebinarGeek ${options.method || "GET"} ${url} -> HTTP ${res.status}: ${JSON.stringify(data)}`,
      { status: res.status, data }
    );
  }
  return data;
}

// Real bestaetigt 2026-08-08 (echte Doppel-Zustellung vom selben Easy2-Kontakt):
// WebinarGeeks eigene API-Doku behauptet, eine Doppel-Registrierung (gleiche
// Email + gleicher Termin) werde "silently skip[ped]" - stimmt NICHT, die API
// antwortet mit HTTP 422 {"errors":[{"field":"email","message":"is already
// registered to this broadcast"}]}. Muessen wir selbst als Erfolgsfall
// behandeln, sonst wirft jede Wiederholzustellung (Easy2 schickt denselben
// Kontakt bei jeder Aenderung erneut) einen Fehler.
function isAlreadyRegisteredError(err) {
  if (!(err instanceof WebinarGeekApiError) || err.status !== 422) return false;
  const errors = err.data?.errors || [];
  return errors.some((e) => /already registered/i.test(e.message || ""));
}

/**
 * Findet den naechsten NOCH NICHT stattgefundenen Termin (broadcast) eines
 * Webinars - dynamisch bei jedem Aufruf ermittelt, NICHT hartkodiert. Damit
 * "datiert" sich die Registrierung automatisch auf den naechsten Termin um,
 * sobald Pierre nach einem Webinar den naechsten Termin in WebinarGeek anlegt
 * (kein Code-Redeploy noetig).
 *
 * `webinarId` optional - ohne Angabe der Shift-Funnel (Bestandsverhalten).
 */
export async function findNextBroadcast(webinarId = FUNNELS[DEFAULT_FUNNEL].webinarId) {
  return (await findUpcomingBroadcasts(webinarId))[0]; // fruehester zukuenftiger Termin
}

/**
 * Alle noch kommenden Termine eines Webinars, aufsteigend nach Datum, ueber ALLE
 * Episoden hinweg. Grundlage fuer mehrtaegige Funnel (Glow & Grow: zwei Episoden
 * mit je einem Termin) - findNextBroadcast() nimmt davon nur den ersten.
 */
export async function findUpcomingBroadcasts(webinarId = FUNNELS[DEFAULT_FUNNEL].webinarId) {
  const wantedId = Number(webinarId);
  const data = await wgFetch(`${WG_API}/webinars`);
  const webinar = (data.webinars || []).find((w) => w.id === wantedId);
  if (!webinar) {
    throw new Error(`Webinar ${wantedId} nicht gefunden - webinars: ${JSON.stringify((data.webinars || []).map((w) => w.id))}`);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const candidates = [];
  for (const ep of webinar.episodes || []) {
    for (const b of ep.broadcasts || []) {
      if (!b.cancelled && !b.has_ended && b.date > nowSec) candidates.push(b);
    }
  }
  candidates.sort((a, b) => a.date - b.date);
  if (!candidates.length) {
    throw new Error(`Kein zukuenftiger Termin fuer Webinar ${wantedId} gefunden - Pierre muss vermutlich einen neuen Termin in WebinarGeek anlegen.`);
  }
  return candidates;
}

/**
 * Sucht eine bestehende Subscription per E-Mail + Broadcast (fuer den
 * "already_registered"-Fall, wo die POST-Antwort keinen watch_link liefert -
 * es gibt keinen dedizierten GET /broadcasts/{id}/subscriptions-Endpoint,
 * laut WebinarGeek-API-Doku ist der generische GET /subscriptions mit
 * email+broadcast_id-Filter der richtige Weg).
 */
async function findSubscriptionByEmail(email, broadcastId) {
  const params = new URLSearchParams({ email, broadcast_id: String(broadcastId) });
  const data = await wgFetch(`${WG_API}/subscriptions?${params.toString()}`);
  const subs = data.subscriptions || data || [];
  return Array.isArray(subs) ? subs[0] || null : null;
}

function splitName(fullName) {
  const trimmed = (fullName || "").trim();
  if (!trimmed) return { first: "", last: "" };
  const parts = trimmed.split(/\s+/);
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

/**
 * Ersetzt den Zap "Easy2 to Webinargeek Anmeldung" (Add Registrant). Registriert
 * `contact` fuer den naechsten Termin des Haupt-Webinars. Easy2 schickt bei
 * JEDER Aenderung am Kontakt (z.B. neue Liste, neuer Tag) den `form_submitted`-
 * Event erneut - deshalb muss eine Doppel-Registrierung (gleiche Email +
 * gleicher Termin) hier explizit als Erfolg behandelt werden, s.u.
 * `skipConfirmationMail` nur fuer eigene Tests nutzen, NIE bei echten
 * Kontakten (sonst bekommt die Person keine Zugangs-Mail!).
 *
 * `funnel` waehlt Webinar + Easy2-Tag-Prefix ("shift" | "path", Default "shift" -
 * siehe FUNNELS oben). Ohne Angabe verhaelt sich die Funktion exakt wie vor der
 * Funnel-Trennung, damit Bestands-Aufrufer unberuehrt bleiben.
 */
export async function registerForNextBroadcast(contact, { skipConfirmationMail = false, utm = null, funnel = null } = {}) {
  const email = (contact.email || "").trim();
  if (!email) return { skipped: true, reason: "keine email im Payload" };

  const funnelConfig = resolveFunnel(funnel);
  if (funnelConfig.allBroadcasts) {
    return registerForAllBroadcasts(contact, funnelConfig, { skipConfirmationMail, utm });
  }
  const broadcast = await findNextBroadcast(funnelConfig.webinarId);
  const { first, last } = splitName(contact.name);

  const body = {
    firstname: first || email.split("@")[0],
    email,
    surname: last || undefined,
    phone: contact.phone || undefined,
    external_id: contact.id != null ? String(contact.id) : undefined,
    skip_confirmation_mail: skipConfirmationMail,
    // WebinarGeeks "extra_fields" sind an intern konfigurierte Formularfelder
    // gebunden (extra_field_123 o.ae.), kein freier UTM-Schluessel - deshalb
    // UTM-Daten stattdessen im freien custom_field als JSON durchschleusen.
    // Kommt im Webhook-Payload (sub.custom_field) zurueck und wird dort von
    // processRegistration() bevorzugt gegenueber extra_fields/Defaults gelesen
    // (siehe lib/registration.js) - so bleibt EINE Quelle der Wahrheit fuer den
    // Lead statt eines zweiten, potenziell widerspruechlichen Airtable-Writes.
    custom_field: utm ? JSON.stringify(utm) : undefined,
  };
  // undefined-Felder raus, WebinarGeek mag ggf. keine expliziten nulls.
  Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);

  let sub = null;
  let action = "registered";
  try {
    sub = await wgFetch(`${WG_API}/broadcasts/${broadcast.id}/subscriptions`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (!isAlreadyRegisteredError(err)) throw err;
    console.log(`[webinarRegistration] ${email} war bereits fuer Broadcast ${broadcast.id} registriert - kein Fehler, no-op.`);
    action = "already_registered";
    // POST-Antwort liefert bei diesem Fehlerpfad keinen watch_link mit -
    // separat nachschlagen, damit der persoenliche Zugangslink trotzdem
    // zurueckgegeben werden kann (z.B. fuer den Kalender-Eintrag auf /danke).
    try {
      sub = await findSubscriptionByEmail(email, broadcast.id);
    } catch (lookupErr) {
      console.warn(`[webinarRegistration] watch_link-Nachschlag fuer ${email} fehlgeschlagen:`, lookupErr?.message);
    }
  }

  let easy2Tag = null;
  try {
    easy2Tag = await tagEasy2ForBroadcast(email, broadcast.date, contact.name, utm, funnelConfig.tagPrefix);
  } catch (err) {
    // Tag ist Nice-to-have (Reporting/Nurture) - die eigentliche Registrierung
    // ist bereits erfolgreich, deshalb hier NICHT die ganze Funktion scheitern
    // lassen, nur loggen.
    console.warn(`[webinarRegistration] Easy2-Tag setzen fehlgeschlagen fuer ${email}:`, err?.message);
    easy2Tag = { error: err?.message };
  }

  return {
    action,
    funnel: funnelConfig.key,
    webinarId: funnelConfig.webinarId,
    broadcastId: broadcast.id,
    broadcastDate: broadcast.date,
    subscriptionId: sub?.id ?? null,
    watchLink: sub?.watch_link ?? null, // persoenlicher Zugangslink zum Webinar-Raum
    easy2Tag,
  };
}

/**
 * Mehrtaegige Webinare (Funnel mit `allBroadcasts`, z.B. Glow & Grow): EINE Anmeldung
 * registriert die Person fuer ALLE noch kommenden Termine des Webinars. Pro Termin
 * ein eigener POST .../broadcasts/{id}/subscriptions (die API kennt keine Sammel-
 * Registrierung); jeder Termin loest wie gewohnt den WebinarGeek-Webhook aus, der
 * den Airtable-Lead je Termin anlegt (lead_id enthaelt das Datum).
 *
 * Teilfehler: scheitert ein Termin, ein anderer klappt, wirft die Funktion NICHT -
 * sonst haette die Person einen Zugang und die Landing Page zeigte trotzdem
 * "fehlgeschlagen". Der Fehler steht dann in `failed`. Nur wenn KEIN Termin klappt,
 * wird geworfen (-> HTTP 500 / registrationFailed).
 *
 * Rueckgabe abwaertskompatibel zum Einzeltermin-Format (broadcastId/broadcastDate/
 * subscriptionId/watchLink = erster Termin) plus `broadcasts[]` mit allen Terminen
 * und dem jeweiligen persoenlichen Zugangslink.
 */
async function registerForAllBroadcasts(contact, funnelConfig, { skipConfirmationMail, utm }) {
  const email = (contact.email || "").trim();
  const broadcasts = await findUpcomingBroadcasts(funnelConfig.webinarId);
  const { first, last } = splitName(contact.name);

  const body = {
    firstname: first || email.split("@")[0],
    email,
    surname: last || undefined,
    phone: contact.phone || undefined,
    external_id: contact.id != null ? String(contact.id) : undefined,
    skip_confirmation_mail: skipConfirmationMail,
    custom_field: utm ? JSON.stringify(utm) : undefined,
  };
  Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);

  // WICHTIG (Bug 2026-12-02: Person bekam zwei Bestaetigungsmails): jede einzelne
  // Registrierung loest bei WebinarGeek eine eigene Bestaetigungsmail aus. Die Serie
  // ("Neue Teilnehmer werden automatisch fuer spaetere Ausstrahlungen angemeldet")
  // meldet bei der ERSTEN Registrierung automatisch fuer alle weiteren Termine an
  // und verschickt dann EINE Mail mit allen Links. Deshalb: nur beim ersten Termin
  // normal registrieren; die uebrigen Termine nur nachschlagen (kurze Wiederholung,
  // falls die Serien-Anmeldung einen Moment braucht). Fehlt die Anmeldung dort
  // trotzdem (Serien-Einstellung aus), wird sie OHNE zweite Mail nachgeholt.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const failed = [];
  for (const [index, broadcast] of broadcasts.entries()) {
    let sub = null;
    let action = "registered";
    if (index > 0) {
      for (let attempt = 0; attempt < 4 && !sub; attempt++) {
        if (attempt > 0) await sleep(700);
        try {
          sub = await findSubscriptionByEmail(email, broadcast.id);
        } catch (lookupErr) {
          console.warn(`[webinarRegistration] Nachschlag ${email} (Broadcast ${broadcast.id}) fehlgeschlagen:`, lookupErr?.message);
        }
      }
      if (sub) action = "series_registered";
    }
    if (!sub) {
      try {
        sub = await wgFetch(`${WG_API}/broadcasts/${broadcast.id}/subscriptions`, {
          method: "POST",
          // Sobald ein frueherer Termin geklappt hat: KEINE weitere Bestaetigungsmail.
          body: JSON.stringify(results.length > 0 ? { ...body, skip_confirmation_mail: true } : body),
        });
        if (results.length > 0) action = "registered_silently";
      } catch (err) {
        if (!isAlreadyRegisteredError(err)) {
          console.warn(`[webinarRegistration] ${email}: Registrierung fuer Broadcast ${broadcast.id} fehlgeschlagen:`, err?.message);
          failed.push({ broadcastId: broadcast.id, broadcastDate: broadcast.date, error: err?.message });
          continue;
        }
        action = "already_registered";
        try {
          sub = await findSubscriptionByEmail(email, broadcast.id);
        } catch (lookupErr) {
          console.warn(`[webinarRegistration] watch_link-Nachschlag fuer ${email} (Broadcast ${broadcast.id}) fehlgeschlagen:`, lookupErr?.message);
        }
      }
    }
    results.push({
      action,
      broadcastId: broadcast.id,
      broadcastDate: broadcast.date,
      subscriptionId: sub?.id ?? null,
      watchLink: sub?.watch_link ?? null,
    });
  }

  if (!results.length) {
    throw new Error(`Registrierung fuer alle ${broadcasts.length} Termine von Webinar ${funnelConfig.webinarId} fehlgeschlagen: ${JSON.stringify(failed)}`);
  }

  // Easy2-Tag je Termin (additiv; der Webhook setzt ihn ohnehin auch).
  const easy2Tags = [];
  for (const r of results) {
    try {
      easy2Tags.push(await tagEasy2ForBroadcast(email, r.broadcastDate, contact.name, utm, funnelConfig.tagPrefix));
    } catch (err) {
      console.warn(`[webinarRegistration] Easy2-Tag setzen fehlgeschlagen fuer ${email}:`, err?.message);
      easy2Tags.push({ error: err?.message });
    }
  }

  const head = results[0];
  return {
    action: results.every((r) => r.action === "already_registered") ? "already_registered" : "registered",
    funnel: funnelConfig.key,
    webinarId: funnelConfig.webinarId,
    broadcastId: head.broadcastId,
    broadcastDate: head.broadcastDate,
    subscriptionId: head.subscriptionId,
    watchLink: head.watchLink,
    broadcasts: results,
    failed: failed.length ? failed : undefined,
    easy2Tag: easy2Tags[0] ?? null,
    easy2Tags,
  };
}

/**
 * Baut den Tag im aktuellen Format (z.B. "Web_30Aug26_angemeldet" fuer den
 * Shift-Funnel, "Path_11Okt26_angemeldet" fuer The Yogini Path: Prefix +
 * zweistelliger Tag + dt. Monatskuerzel + zweistelliges Jahr) und setzt ihn auf
 * dem Easy2-Kontakt via POST /contacts. Das ist ein additiver Upsert (live verifiziert
 * 2026-08-08: bestehende Tags/Listen bleiben erhalten, kein Ueberschreiben) -
 * ersetzt das manuelle Nachpflegen des Tag-Strings in der alten Zap-Config bei
 * jedem neuen Webinar-Zyklus.
 *
 * `name` optional mitgeben (z.B. von der eigenen Landing Page /register-lead):
 * ohne das wurde bei Kontakten, die Easy2 vorher noch nicht kannte, per Upsert
 * ein Kontakt OHNE Namen angelegt (per API bestaetigt 2026-08-24: alle
 * Web_30Aug26_angemeldet-Kontakte seit dem Landing-Page-Rollout 2026-08-12
 * hatten leeren `name`, aeltere Zyklen - die noch ueber ein Easy2-Formular mit
 * Namensfeld liefen - nicht). Nur setzen wenn vorhanden, damit ein bestehender
 * Easy2-Name nie mit leer ueberschrieben wird.
 *
 * `utm` optional mitgeben ({source, medium, campaign, content, term}, gleiche
 * Form wie fuer das WebinarGeek-custom_field): wird zusaetzlich als Easy2-
 * "properties" (utm_source/utm_medium/...) geschrieben, damit Pierre die UTMs
 * auch direkt am Easy2-Kontakt sieht - nicht nur im Airtable-Lead. Per API
 * bestaetigt 2026-08-24, dass POST /contacts ein properties-Array annimmt.
 * Nur gesetzte Werte werden geschickt (additiver Upsert, wie bei Tags).
 *
 * `tagPrefix` trennt die Funnel voneinander (siehe FUNNELS oben). Default "Web"
 * = Shift, damit jeder Aufrufer, der den Parameter nicht kennt, weiterhin exakt
 * die bisherigen Tags schreibt.
 */
export async function tagEasy2ForBroadcast(email, broadcastDateUnix, name, utm, tagPrefix = FUNNELS[DEFAULT_FUNNEL].tagPrefix) {
  if (!process.env.EASY2_API_KEY) {
    return { skipped: true, reason: "no EASY2_API_KEY" };
  }
  // Shift laeuft ueber Plunk (lib/signup.js), Easy2 bekommt dafuer keine Anmeldungen mehr.
  if (process.env.PLUNK_SIGNUP_MODE === "live" && tagPrefix === FUNNELS.shift.tagPrefix) {
    return { skipped: true, reason: "plunk" };
  }
  const d = new Date(broadcastDateUnix * 1000);
  const day = String(d.getUTCDate()).padStart(2, "0");
  const month = GERMAN_MONTH_ABBR[d.getUTCMonth()];
  const year = String(d.getUTCFullYear()).slice(-2);
  const tag = `${tagPrefix}_${day}${month}${year}_angemeldet`;
  const trimmedName = (name || "").trim();
  const properties = utmToEasy2Properties(utm);

  const body = { email, tags: [tag] };
  if (trimmedName) body.name = trimmedName;
  if (properties.length) body.properties = properties;

  const res = await fetch(`${EASY2_API}/contacts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.EASY2_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    throw new Error(`Easy2 POST /contacts (Tag) -> HTTP ${res.status}: ${JSON.stringify(data)}`);
  }
  return { tag, contactId: data.id, utmPropertiesSet: properties.length > 0 };
}

/** Wandelt {source, medium, campaign, content, term} in Easy2s properties-Format um
 * ([{name: "utm_source", value, type: "string"}, ...]), nur gesetzte Werte. */
function utmToEasy2Properties(utm) {
  if (!utm) return [];
  return Object.entries(utm)
    .filter(([, v]) => v)
    .map(([k, v]) => ({ name: `utm_${k}`, value: String(v), type: "string" }));
}
