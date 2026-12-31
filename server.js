import express from "express";
import crypto from "node:crypto";
import { processRegistration } from "./lib/registration.js";
import { processFormSubmitted } from "./lib/leadMagnet.js";
import { registerForNextBroadcast, resolveFunnel, findUpcomingBroadcasts } from "./lib/webinarRegistration.js";
import { alertFailure } from "./lib/alert.js";
import { processOrderCreated } from "./lib/orders.js";
import { orderDeps } from "./lib/orderDeps.js";
import { processBookingCall, processBookingCancel, CALL_TABLE as BOOKING_CALL_TABLE, LEAD_TABLE as BOOKING_LEAD_TABLE } from "./lib/bookings.js";
import { plunkSender, findCallsByEmail, findHistory } from "./lib/plunkDeps.js";
import { findOneByField, findAllByField, createRecord, updateRecord, deleteRecord, getRecord, listByFormula } from "./lib/airtable.js";
import { processQuizLead, confirmQuizLead, getQuizResult, unsubscribeQuizLead, offeneTermineFormel, LEADS_TABLE as QUIZ_LEADS_TABLE } from "./lib/quizLead.js";
import { quizPlunkDeps } from "./lib/quizPlunk.js";
import { cleanupDays, deleteQuizContact, openLeadsFormula, previewCleanup, runCleanup, scheduleCleanup } from "./lib/quizCleanup.js";
import { CALLS_TABLE as FOLLOWUP_TABLE, OPEN_FORMULA as FOLLOWUP_OPEN, runFollowupMails, scheduleFollowupMails } from "./lib/followupMail.js";
import { processWaitlistLead, sendToMailTarget, redact as redactWaitlist, LEADS_TABLE as WAITLIST_LEADS_TABLE } from "./lib/waitlistLead.js";
import { MAIL_MODES, mailDeps, scheduleMails } from "./lib/plunkMails.js";
import { ATTENDANCE_MODES, scheduleAttendance } from "./lib/attendance.js";
import { sendSignup } from "./lib/signup.js";
import { linkDuplicateLeadsByEmail } from "./lib/duplicates.js";
import { processCheckoutOrder, processCheckoutPaid, processCheckoutInvoice, getCheckoutOrderState, getIndividualPlan } from "./lib/checkoutOrders.js";
import { checkoutDeps } from "./lib/checkoutDeps.js";

const {
  PORT = 3000,
  WEBINARGEEK_WEBHOOK_SECRET,
  WEBINARGEEK_API_TOKEN,
  EASY2_WEBHOOK_SECRET,
  // Easy2-Subscriber-Liste, die "hat sich fuers Webinar angemeldet" signalisiert
  // (live verifiziert 2026-08-08 an echten Kontakten: Liste "8. Webinar Anmeldung").
  EASY2_WEBINAR_SIGNUP_LIST_ID = "238677122",
  AIRTABLE_TOKEN,
  AIRTABLE_BASE_ID,
  // Shared Secret fuer POST /register-lead (von der eigenen Landing Page
  // shift.yogini-glow.de aufgerufen, oeffentlich erreichbar). Ohne dieses
  // Secret laeuft der Endpoint, aber OHNE Absender-Pruefung - siehe Warnung unten.
  REGISTER_LEAD_SECRET,
  // Optional: weitere akzeptierte Secrets (komma-getrennt), z.B. eigenes je Landing Page
  // (glow-grow) - ohne Zugriff auf das bestehende Secret, Bestandsseiten bleiben unberuehrt.
  REGISTER_LEAD_SECRET_EXTRA,
  // Komma-getrennte Liste erlaubter Event-Namen fuer "New registration".
  // WebinarGeeks Doku nennt als Beispiel-Payload "webinar_subscribed" - bis der erste
  // echte Webhook durch ist, decken wir gaengige Varianten ab und LOGGEN jedes
  // unbekannte Event laut, statt es zu verwerfen. Nach dem ersten echten Test ggf.
  // per ENV (ohne Code-Aenderung) auf den tatsaechlichen Namen einschraenken.
  // Easy2 order_created -> Deals (ersetzt den Zap "Easy2 New Order -> Deals"):
  // "off" | "shadow" (Default: liest nur, loggt [order-shadow], schreibt NICHTS) | "live".
  EASY2_ORDERS_MODE = "shadow",
  BOOKING_SECRET,
  // Eigene Kasse (checkout.yogini-glow.de) -> Deals/Payments. Ohne CHECKOUT_SECRET ist der Endpoint zu (503).
  // CHECKOUT_ORDERS_MODE: "off" | "shadow" (Default: schreibt NICHTS) | "live".
  CHECKOUT_SECRET,
  CHECKOUT_ORDERS_MODE = "shadow",
  BOOKING_CALLS_MODE = "shadow",
  // Buchungen und Kaeufe -> Plunk (PLUNK_API_URL, PLUNK_API_KEY, PLUNK_PUBLIC_KEY). Wirkt nur, wo der jeweilige Weg selbst "live" ist.
  // PLUNK_EVENTS_MODE: "off" (Default) | "shadow" (schreibt NICHTS) | "live".
  PLUNK_EVENTS_MODE = "off",
  // Verschickte Plunk-Mails -> Feld "Mails" in der Airtable-Tabelle Personen, alle 15 Minuten.
  // PLUNK_MAILS_MODE: "off" (Default) | "shadow" (liest und zaehlt, schreibt NICHTS) | "live".
  PLUNK_MAILS_MODE = "off",
  // Sophias Knopf "E-Mail nach dem Gespraech": "off" (Default) | "live". Antwortadresse: FOLLOWUP_REPLY_TO.
  FOLLOWUP_MAIL_MODE = "off",
  // PLUNK_ATTENDANCE_MODE: "off" (Default) | "shadow" (liest und zaehlt, schreibt NICHTS) | "live".
  PLUNK_ATTENDANCE_MODE = "off",
  // "true": Teilnehmerinnen, die Plunk noch nicht kennt, als abonnierte Kontakte anlegen. Default: auslassen.
  PLUNK_ATTENDANCE_CREATE = "",
  // Nur im Shadow-Modus: weiter zurueck lesen als 72 Stunden, zum Pruefen mit alten Terminen.
  PLUNK_ATTENDANCE_WINDOW_HOURS = "",
  // Yoga-Business-Quiz (dein-test.yogini-glow.de) -> Leads. Ohne QUIZ_SECRET ist der Endpoint zu (503).
  // QUIZ_LEADS_MODE: "off" | "shadow" (schreibt NICHTS) | "live" (Default).
  QUIZ_SECRET,
  QUIZ_LEADS_MODE = "live",
  // QUIZ_MAIL_TARGET: "none" (Default, das Quiz mailt selbst) | "plunk" (PLUNK_API_URL, PLUNK_API_KEY, PLUNK_PUBLIC_KEY, QUIZ_DOI_TEMPLATE).
  QUIZ_MAIL_TARGET = "none",
  QUIZ_DOI_TEMPLATE,
  // Unbestaetigte Quiz-Eintraege nach so vielen Tagen loeschen. Leer oder unter 7 = aus.
  QUIZ_CLEANUP_DAYS = "",
  // Wartelisten-Seite (warteliste.yogini-glow.de) -> Leads. Ohne WAITLIST_SECRET ist der Endpoint zu (503).
  // WAITLIST_LEADS_MODE: "off" (Default) | "shadow" (schreibt NICHTS) | "live".
  // WAITLIST_MAIL_TARGET: "none" (Default) | "easy2" (EASY2_API_KEY) | "plunk" (PLUNK_API_URL, PLUNK_API_KEY, PLUNK_PUBLIC_KEY).
  WAITLIST_SECRET,
  WAITLIST_LEADS_MODE = "off",
  WAITLIST_MAIL_TARGET = "none",
  // Name des Leads-Felds fuer den Zeitpunkt der Einwilligung. Erst setzen, wenn das Feld in Airtable existiert.
  WAITLIST_CONSENT_AT_FIELD = "",
  WG_REGISTRATION_EVENTS = "webinar_subscribed,participant.registered,subscription_created,registration_created",
} = process.env;

if (!AIRTABLE_TOKEN || !AIRTABLE_BASE_ID) {
  console.error("FATAL: AIRTABLE_TOKEN und/oder AIRTABLE_BASE_ID fehlen in der Umgebung.");
  process.exit(1);
}
if (!WEBINARGEEK_WEBHOOK_SECRET) {
  console.warn(
    "WARNUNG: WEBINARGEEK_WEBHOOK_SECRET ist nicht gesetzt - Signatur-Pruefung ist AUS. " +
      "Nur fuer lokales Testen akzeptabel, niemals so live schalten."
  );
}
if (!EASY2_WEBHOOK_SECRET) {
  console.warn(
    "WARNUNG: EASY2_WEBHOOK_SECRET ist nicht gesetzt - Signatur-Pruefung fuer den " +
      "Easy2-Webhook ist AUS. Nur fuer lokales Testen akzeptabel, niemals so live schalten."
  );
}
if (!WEBINARGEEK_API_TOKEN) {
  console.warn(
    "WARNUNG: WEBINARGEEK_API_TOKEN ist nicht gesetzt - Webinar-Anmeldungen ueber " +
      "die API (Ersatz fuer 'Easy2 to Webinargeek Anmeldung') werden NICHT verarbeitet, " +
      "nur geloggt."
  );
}
if (!REGISTER_LEAD_SECRET && !REGISTER_LEAD_SECRET_EXTRA) {
  console.warn(
    "WARNUNG: REGISTER_LEAD_SECRET ist nicht gesetzt - /register-lead nimmt Requests " +
      "von JEDEM Absender an. Nur fuer lokales Testen akzeptabel, niemals so live schalten."
  );
}
const REGISTER_LEAD_SECRETS = [REGISTER_LEAD_SECRET, ...(REGISTER_LEAD_SECRET_EXTRA || "").split(",")]
  .map((s) => (s || "").trim())
  .filter(Boolean);
const registerSecretOk = (provided) => REGISTER_LEAD_SECRETS.some((s) => safeEqual(provided, s));

const EASY2_WEBINAR_SIGNUP_LISTS = new Set(
  EASY2_WEBINAR_SIGNUP_LIST_ID.split(",").map((s) => Number(s.trim())).filter(Boolean)
);

const REGISTRATION_EVENTS = new Set(
  WG_REGISTRATION_EVENTS.split(",").map((s) => s.trim()).filter(Boolean)
);

const app = express();

// Generelles Request-Log VOR allem anderen - damit Verbindungstests (GET/HEAD/OPTIONS
// von WebinarGeek o.ae.), die von keiner Route erfasst werden, trotzdem im Log auftauchen.
app.use((req, _res, next) => {
  console.log(`[http] ${req.method} ${req.originalUrl} - UA: ${req.get("user-agent") || "-"}`);
  next();
});

app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

app.get("/health", (_req, res) => res.json({ ok: true }));

// Manche Webhook-Anbieter pruefen die Erreichbarkeit vorab per GET/HEAD auf dieselbe
// URL, bevor sie das erste echte Event schicken. Beides hier freundlich beantworten,
// damit so ein "Verbindungstest" nicht faelschlich als Fehler gewertet wird.
app.get("/webhooks/webinargeek", (_req, res) => res.status(200).json({ ok: true }));
app.head("/webhooks/webinargeek", (_req, res) => res.sendStatus(200));

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Generische Signatur-Pruefung fuer beide Webhooks (WebinarGeek + Easy2). Beide
// Anbieter dokumentieren den genauen Header-Namen/Format nicht zuverlaessig -
// deshalb pruefen wir mehrere plausible Kandidaten-Header und Hash-Algorithmen,
// und loggen bei Fehlschlag ALLE Header + die selbst berechneten Signaturen zum
// Abgleich. Fuer Easy2 am 2026-08-08 real bestaetigt: Header `X-Webhook-Signature`,
// Algorithmus HMAC-**SHA512** (128 Hex-Zeichen) - nicht SHA256 wie urspruenglich
// angenommen. WebinarGeeks Format ist weiterhin nicht real bestaetigt, deshalb
// bleiben dort beide Algorithmen als Kandidaten drin.
function verifySignatureGeneric(req, secret, label) {
  if (!secret) return true; // s.o. - bewusst nur fuer lokales Testen

  const candidates = [
    req.get("X-Webhook-Signature"), // Easy2, real bestaetigt 2026-08-08
    req.get("Signature"),
    req.get("X-Webinargeek-Signature"),
    req.get("X-Easy2-Signature"),
    req.get("X-Signature"),
    req.get("X-Hub-Signature-256"),
    req.get("X-Hub-Signature"),
  ].filter(Boolean);

  const validValues = new Set();
  for (const algo of ["sha512", "sha256"]) {
    const hex = crypto.createHmac(algo, secret).update(req.rawBody).digest("hex");
    const base64 = crypto.createHmac(algo, secret).update(req.rawBody).digest("base64");
    validValues.add(hex);
    validValues.add(base64);
    validValues.add(`${algo}=${hex}`);
    validValues.add(`${algo}=${base64}`);
  }

  const matched = candidates.some((c) => [...validValues].some((v) => v.length === c.length && safeEqual(v, c)));

  if (!matched) {
    console.warn(`[${label}] Signatur-Check fehlgeschlagen. Alle Header:`, JSON.stringify(req.headers));
    console.warn(`[${label}] erwartete Werte:`, JSON.stringify([...validValues]));
  }
  return matched;
}

function verifySignature(req) {
  return verifySignatureGeneric(req, WEBINARGEEK_WEBHOOK_SECRET, "wg-webhook");
}

app.post("/webhooks/webinargeek", async (req, res) => {
  if (!verifySignature(req)) {
    console.warn("[wg-webhook] ungueltige/fehlende Signatur - abgelehnt.");
    return res.status(401).json({ error: "invalid signature" });
  }

  const { id, event, entity_type, entity } = req.body || {};
  console.log(`[wg-webhook] event="${event}" entity_type="${entity_type}" id=${id}`);

  try {
    if (entity_type !== "Subscription") {
      console.log(`[wg-webhook] ignoriere entity_type="${entity_type}"`);
      return res.status(200).json({ ignored: true, reason: "entity_type" });
    }
    if (!REGISTRATION_EVENTS.has(event)) {
      console.log(
        `[wg-webhook] ignoriere unbekanntes event="${event}" - falls das eine ECHTE ` +
          `Neuanmeldung war, WG_REGISTRATION_EVENTS um "${event}" ergaenzen. Payload:`,
        JSON.stringify(req.body)
      );
      return res.status(200).json({ ignored: true, reason: "event" });
    }
    if (entity?.unsubscribed) {
      console.log(`[wg-webhook] ueberspringe abgemeldete subscription ${entity?.id}`);
      return res.status(200).json({ ignored: true, reason: "unsubscribed" });
    }

    const result = await processRegistration(entity);
    console.log(`[wg-webhook] ok:`, result);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    await alertFailure("Verarbeitung einer WebinarGeek-Registrierung fehlgeschlagen", {
      event,
      id,
      error: err?.message,
    });
    // 500 zurueckgeben, falls WebinarGeek fehlgeschlagene Zustellungen retried.
    return res.status(500).json({ error: "processing failed" });
  }
});

// Manche Webhook-Anbieter pruefen die Erreichbarkeit vorab per GET/HEAD.
app.get("/webhooks/easy2", (_req, res) => res.status(200).json({ ok: true }));
app.head("/webhooks/easy2", (_req, res) => res.sendStatus(200));

app.post("/webhooks/easy2", async (req, res) => {
  if (!verifySignatureGeneric(req, EASY2_WEBHOOK_SECRET, "easy2-webhook")) {
    console.warn("[easy2-webhook] ungueltige/fehlende Signatur - abgelehnt.");
    return res.status(401).json({ error: "invalid signature" });
  }

  const body = req.body || {};
  // Real bestaetigt 2026-08-08: Easy2 schickt den Event-Namen NICHT im Body,
  // sondern im Header "X-Webhook-Topic" (Body enthaelt nur die Nutzlast, z.B.
  // {website, contact, formName, formValues} bei form_submitted). Body.event
  // bleibt als Fallback drin, falls Easy2 das Format je aendert.
  const event = req.get("X-Webhook-Topic") || body.event;
  // Volles Payload IMMER loggen (auch bei bekannten Events) - Webhook-Form von
  // Easy2 war bis 2026-08-08 nicht an einem echten Event verifiziert, siehe
  // lib/leadMagnet.js.
  console.log(`[easy2-webhook] event="${event}" payload:`, JSON.stringify(body));

  try {
    if (event === "form_submitted") {
      // Real bestaetigtes Payload-Format: Contact steckt unter body.contact
      // (nicht direkt im Body wie urspruenglich angenommen).
      const contact = body.contact || body.data || body;
      const results = {};

      const lists = contact.subscriberLists || contact.subscriberListIds || [];
      const isWebinarSignup = lists.some((id) => EASY2_WEBINAR_SIGNUP_LISTS.has(id));

      if (isWebinarSignup) {
        // Ersetzt "Easy2 to Webinargeek Anmeldung": registriert direkt per API
        // fuer den naechsten Termin des Haupt-Webinars, statt via Zapier. Laeuft
        // parallel zum bestehenden Zap (WebinarGeek ist bei Doppel-Registrierung
        // gleiche Email+Termin idempotent, siehe lib/webinarRegistration.js).
        if (!WEBINARGEEK_API_TOKEN) {
          console.log(`[easy2-webhook] Webinar-Anmeldung erkannt, aber WEBINARGEEK_API_TOKEN fehlt - nur geloggt:`, contact.email);
          results.webinarRegistration = { skipped: true, reason: "no WEBINARGEEK_API_TOKEN" };
        } else {
          results.webinarRegistration = await registerForNextBroadcast(contact);
          console.log(`[easy2-webhook] Webinar-Registrierung ok:`, results.webinarRegistration);
        }
      }

      results.leadMagnet = await processFormSubmitted(contact);
      console.log(`[easy2-webhook] form_submitted ok:`, results);
      return res.status(200).json({ ok: true, ...results });
    }

    if (event === "booking_created") {
      // Calls-Erstellung (naechster Schritt, noch nicht gebaut) - bewusst nur
      // loggen statt schreiben, siehe Projekt-Notiz: Closer/Qualifier-Mapping
      // erst nach echtem Payload-Abgleich verifizieren.
      console.log(`[easy2-webhook] booking_created noch nicht verarbeitet (Calls-Logik folgt) - nur geloggt.`);
      return res.status(200).json({ ignored: true, reason: "booking_created not yet implemented" });
    }

    if (event === "order_created") {
      const result = await processOrderCreated(body, { mode: EASY2_ORDERS_MODE, deps: { ...orderDeps, ...plunkEvents } });
      return res.status(200).json({ ok: true, ...result });
    }

    console.log(`[easy2-webhook] ignoriere unbehandeltes event="${event}"`);
    return res.status(200).json({ ignored: true, reason: "event" });
  } catch (err) {
    await alertFailure("Verarbeitung eines Easy2-Webhooks fehlgeschlagen", {
      event,
      error: err?.message,
    });
    return res.status(500).json({ error: "processing failed" });
  }
});

/* ============================================================
   REGISTER-LEAD  (von den eigenen Landing Pages)
   ============================================================
   Ersetzt fuer diese Funnel den Umweg ueber Easy2: die Landing Page nimmt
   die Anmeldung selbst entgegen und ruft diesen Endpoint direkt auf, statt
   ueber ein Easy2-Formular zu gehen. Registriert trotzdem bei WebinarGeek
   UND Easy2 (Tag), damit beide Systeme wie gewohnt befuellt bleiben - siehe
   lib/webinarRegistration.js::registerForNextBroadcast.

   Aufrufer (Stand 2026-09-09):
     shift.yogini-glow.de       -> funnel "shift" (Default, schickt kein Feld)
     live-event.yogini-glow.de  -> funnel "path"

   Das optionale Body-Feld `funnel` entscheidet, fuer WELCHES Webinar registriert
   und welcher Easy2-Tag-Prefix gesetzt wird. Fehlt es, gilt "shift" - dadurch
   bleibt die bestehende Shift-Landing-Page ohne Aenderung funktionsfaehig. Ein
   unbekannter Wert fuehrt bewusst zu HTTP 400 statt zu einer stillen
   Registrierung im falschen Funnel. */
app.post("/register-lead", async (req, res) => {
  if (REGISTER_LEAD_SECRETS.length) {
    const provided = req.get("X-Internal-Secret") || "";
    if (!registerSecretOk(provided)) {
      console.warn("[register-lead] ungueltiges/fehlendes Secret - abgelehnt.");
      return res.status(401).json({ error: "invalid secret" });
    }
  }

  const { firstname, email, utm, funnel, consent_version: consentVersion } = req.body || {};
  const cleanEmail = (email || "").trim();
  if (!cleanEmail) {
    return res.status(400).json({ error: "email fehlt" });
  }

  let funnelConfig;
  try {
    funnelConfig = resolveFunnel(funnel);
  } catch (err) {
    console.warn(`[register-lead] ${err.message} (email ${cleanEmail}) - abgelehnt.`);
    return res.status(400).json({ error: err.message });
  }

  console.log(`[register-lead] Anfrage fuer ${cleanEmail}, funnel=${funnelConfig.key}, utm:`, JSON.stringify(utm || {}));

  if (!WEBINARGEEK_API_TOKEN) {
    console.log(`[register-lead] WEBINARGEEK_API_TOKEN fehlt - nur geloggt, keine Registrierung:`, cleanEmail);
    return res.status(200).json({ skipped: true, reason: "no WEBINARGEEK_API_TOKEN" });
  }

  try {
    const result = await registerForNextBroadcast(
      { email: cleanEmail, name: firstname },
      { utm, funnel: funnelConfig.key }
    );
    console.log(`[register-lead] ok:`, result);
    // Die Anmeldung steht. Ein Plunk-Fehler darf sie nicht kippen.
    let plunk;
    if (process.env.PLUNK_SIGNUP_MODE === "live" && result.funnel === "shift" && result.broadcastDate) {
      try {
        plunk = await sendSignup({ email: cleanEmail, firstname, broadcastDate: result.broadcastDate, utm, consentVersion });
        console.log(`[register-lead] plunk:`, JSON.stringify(plunk));
      } catch (err) {
        await alertFailure("Webinar-Anmeldung steht, aber nicht in Plunk (Nachfass-Mails fehlen)", { error: redactWaitlist(err?.message) });
        plunk = { failed: true };
      }
    }
    return res.status(200).json({ ok: true, ...result, ...(plunk ? { plunk } : {}) });
  } catch (err) {
    await alertFailure(`Registrierung ueber Landing Page (register-lead, funnel ${funnelConfig.key}) fehlgeschlagen`, {
      email: cleanEmail,
      funnel: funnelConfig.key,
      error: err?.message,
    });
    // 500, damit die Landing Page den Fehlschlag erkennt (registrationFailed-Flag)
    // und der Person keinen erfundenen Termin vorspiegelt.
    return res.status(500).json({ error: "registration failed" });
  }
});

/* ============================================================
   NEXT-BROADCAST  (Termin-Auskunft fuer die Landing Pages)
   ============================================================
   Damit die Landingpages ihre Datums-Angaben ("LIVE am Sonntag, 11.10. um
   11:00 Uhr", Countdown, Kalender-Fallback) nicht mehr hartkodiert im HTML
   tragen muessen. Genau das ist in diesem Projekt schon dreimal still
   veraltet - zuletzt bewarb live-event.yogini-glow.de einen Termin, der einen
   Monat vorbei war, und der Countdown zeigte dauerhaft 00T:00Std.

   Dieser Service kennt WebinarGeek ohnehin, also beantwortet er die Frage
   "wann ist der naechste Termin von Funnel X?" zentral - dieselbe Quelle, aus
   der auch die Registrierung selbst ihren Termin nimmt (findNextBroadcast).
   Damit KANN Anzeige und tatsaechliche Anmeldung nicht mehr auseinanderlaufen.

   Antwort: { funnel, webinarId, broadcastId, broadcastDate }  (Unix-Sekunden)

   Gecacht, weil das pro Seitenaufruf sonst ein WebinarGeek-API-Call waere.
   Bei einem API-Fehler wird bewusst ein abgelaufener Cache-Eintrag
   weitergegeben (`stale: true`) statt ein Fehler: ein leicht veralteter, aber
   real existierender Termin ist besser als eine Landing Page ohne Datum. */
const NEXT_BROADCAST_TTL_MS = Number(process.env.NEXT_BROADCAST_TTL_MS || 10 * 60 * 1000);
const nextBroadcastCache = new Map(); // funnelKey -> { payload, fetchedAt }

app.get("/next-broadcast", async (req, res) => {
  // Gleiches Shared Secret wie /register-lead, weil derselbe Aufrufer (der
  // Landing-Page-Server) es ohnehin schon mitschickt. Ist keins konfiguriert,
  // bleibt der Endpoint offen - der Termin ist ohnehin oeffentliche Information,
  // das Secret schuetzt hier vor allem gegen fremden API-Verbrauch.
  if (REGISTER_LEAD_SECRETS.length) {
    const provided = req.get("X-Internal-Secret") || "";
    if (!registerSecretOk(provided)) {
      console.warn("[next-broadcast] ungueltiges/fehlendes Secret - abgelehnt.");
      return res.status(401).json({ error: "invalid secret" });
    }
  }

  let funnelConfig;
  try {
    funnelConfig = resolveFunnel(req.query.funnel);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  if (!WEBINARGEEK_API_TOKEN) {
    return res.status(503).json({ error: "no WEBINARGEEK_API_TOKEN" });
  }

  const cached = nextBroadcastCache.get(funnelConfig.key);
  if (cached && Date.now() - cached.fetchedAt < NEXT_BROADCAST_TTL_MS) {
    return res.status(200).json({ ...cached.payload, cached: true });
  }

  try {
    const upcoming = await findUpcomingBroadcasts(funnelConfig.webinarId);
    const broadcast = upcoming[0];
    const payload = {
      funnel: funnelConfig.key,
      webinarId: funnelConfig.webinarId,
      broadcastId: broadcast.id,
      broadcastDate: broadcast.date,
      // Mehrtaegige Funnel (z.B. glowgrow): alle noch kommenden Termine.
      ...(funnelConfig.allBroadcasts
        ? { broadcasts: upcoming.map((b) => ({ broadcastId: b.id, broadcastDate: b.date })) }
        : {}),
    };
    nextBroadcastCache.set(funnelConfig.key, { payload, fetchedAt: Date.now() });
    return res.status(200).json(payload);
  } catch (err) {
    if (cached) {
      console.warn(
        `[next-broadcast] Abruf fuer ${funnelConfig.key} fehlgeschlagen (${err?.message}) - liefere veralteten Cache-Eintrag.`
      );
      return res.status(200).json({ ...cached.payload, cached: true, stale: true });
    }
    console.warn(`[next-broadcast] Abruf fuer ${funnelConfig.key} fehlgeschlagen:`, err?.message);
    return res.status(502).json({ error: err?.message || "lookup failed" });
  }
});

/* ============================================================
   BOOKINGS  (Eigenbau-Terminbuchung termin.yogini-glow.de -> Calls)
   ============================================================
   Das Terminmodul hat keinen eigenen Airtable-Zugang: es meldet jede Buchung
   hierher, der Service bleibt einziger Schreiber. Ohne BOOKING_SECRET ist der
   Endpoint zu (503). Modus per BOOKING_CALLS_MODE: off | shadow | live. */
const plunkEvents = plunkSender(PLUNK_EVENTS_MODE.trim().toLowerCase());
const bookingDeps = () => ({
  findCall: (id) => findOneByField(BOOKING_CALL_TABLE, "call_id", id),
  createCall: (fields) => createRecord(BOOKING_CALL_TABLE, fields),
  findLeadByEmail: (email) => findOneByField(BOOKING_LEAD_TABLE, "email", email),
  findLeadByLeadId: (id) => findOneByField(BOOKING_LEAD_TABLE, "lead_id", id),
  findLeadsByPhone: (phone) => findAllByField(BOOKING_LEAD_TABLE, "phone", phone),
  findLeadByCheck: async (check) => (await listByFormula(BOOKING_LEAD_TABLE, `FIND('check: ${check}', {quiz_profil})`))[0] || null, // check ist geprueft (cleanCheck)
  createLead: (fields) => createRecord(BOOKING_LEAD_TABLE, fields),
  updateCall: (id, fields) => updateRecord(BOOKING_CALL_TABLE, id, fields),
  findCallsByEmail,
  alert: alertFailure,
  ...plunkEvents,
});
const bookingRoute = (handler, failTitle) => async (req, res) => {
  if (!BOOKING_SECRET) return res.status(503).json({ error: "bookings not configured" });
  if (!safeEqual(req.get("X-Internal-Secret") || "", BOOKING_SECRET)) {
    console.warn("[bookings] ungueltiges/fehlendes Secret - abgelehnt.");
    return res.status(401).json({ error: "invalid secret" });
  }
  try {
    return res.status(200).json(await handler(req.body || {}, { mode: BOOKING_CALLS_MODE, deps: bookingDeps() }));
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    await alertFailure(failTitle, { error: err?.message });
    return res.status(500).json({ error: "processing failed" });
  }
};
app.post("/bookings/call", bookingRoute(processBookingCall, "Terminbuchung -> Calls fehlgeschlagen"));
app.post("/bookings/cancel", bookingRoute(processBookingCancel, "Terminstorno -> Calls fehlgeschlagen"));

/* ============================================================
   KASSE  (checkout.yogini-glow.de -> Kaeuferinnen/Deals/Payments)
   ============================================================ */
const checkoutRoute = (handler, failTitle, extra = () => ({})) => async (req, res) => {
  if (!CHECKOUT_SECRET) return res.status(503).json({ error: "checkout not configured" });
  if (!safeEqual(req.get("X-Internal-Secret") || "", CHECKOUT_SECRET)) {
    console.warn("[checkout] ungueltiges/fehlendes Secret - abgelehnt.");
    return res.status(401).json({ error: "invalid secret" });
  }
  try {
    return res.status(200).json(await handler(req.body || {}, { mode: CHECKOUT_ORDERS_MODE, deps: { ...checkoutDeps(), ...plunkEvents }, ...extra() }));
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    await alertFailure(failTitle, { error: err?.message });
    return res.status(500).json({ error: "processing failed" });
  }
};
const berlinToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
app.post("/orders", checkoutRoute(processCheckoutOrder, "Kasse-Bestellung -> Airtable fehlgeschlagen"));
app.post("/orders/invoice", checkoutRoute(processCheckoutInvoice, "Kasse-Rechnung -> Airtable fehlgeschlagen"));
// Lesende Endpunkte fuer die Kasse (Einzugs-Stopp, individueller Plan). Schreiben nichts.
const checkoutGet = (fn, failTitle) => async (req, res) => {
  if (!CHECKOUT_SECRET) return res.status(503).json({ error: "checkout not configured" });
  if (!safeEqual(req.get("X-Internal-Secret") || "", CHECKOUT_SECRET)) return res.status(401).json({ error: "invalid secret" });
  try { return res.status(200).json(await fn(req.params.id, { deps: checkoutDeps(), query: req.query })); }
  catch (err) {
    if (err?.status === 400 || err?.status === 404) return res.status(err.status).json({ error: err.code || err.message });
    await alertFailure(failTitle, { error: err?.message });
    return res.status(500).json({ error: "processing failed", detail: String(err?.message || "").replace(/https?:\/\/\S+/g, "<url>").slice(0, 200) });
  }
};
app.get("/orders/:id/state", checkoutGet(getCheckoutOrderState, "Kasse-Status lesen fehlgeschlagen"));
app.get("/deals/:id/plan", checkoutGet(getIndividualPlan, "Kasse-Individualplan lesen fehlgeschlagen"));
app.post("/orders/paid", checkoutRoute(processCheckoutPaid, "Kasse-Zahlung -> Airtable fehlgeschlagen", () => ({ today: berlinToday() })));

/* ============================================================
   QUIZ  (Yoga-Business-Quiz dein-test.yogini-glow.de -> Leads)
   ============================================================ */
const quizDeps = () => ({
  findLead: (id) => findOneByField(QUIZ_LEADS_TABLE, "lead_id", id),
  createLead: (fields) => createRecord(QUIZ_LEADS_TABLE, fields),
  updateLead: (id, fields) => updateRecord(QUIZ_LEADS_TABLE, id, fields),
  findOpenQuizCalls: () => listByFormula(BOOKING_CALL_TABLE, offeneTermineFormel),
  updateCall: (id, fields) => updateRecord(BOOKING_CALL_TABLE, id, fields),
  alert: alertFailure,
  linkDuplicates: (recordId, email) => linkDuplicateLeadsByEmail(recordId, email),
  findByToken: (token) => findOneByField(QUIZ_LEADS_TABLE, "doi_token", token),
  findByCode: (code) => findOneByField(QUIZ_LEADS_TABLE, "ergebnis_code", code),
  ...quizPlunkDeps(QUIZ_MAIL_TARGET.trim().toLowerCase(), { templateId: QUIZ_DOI_TEMPLATE, findHistory, alert: alertFailure }),
});
const quizRoute = (handler, failTitle, notFoundStatus) => async (req, res) => {
  if (!QUIZ_SECRET) return res.status(503).json({ error: "quiz not configured" });
  if (!safeEqual(req.get("X-Internal-Secret") || "", QUIZ_SECRET)) {
    console.warn("[quiz] ungueltiges/fehlendes Secret - abgelehnt.");
    return res.status(401).json({ error: "invalid secret" });
  }
  try {
    const result = await handler(req.body || {}, { mode: QUIZ_LEADS_MODE, deps: quizDeps() });
    return res.status(result?.ok === false ? notFoundStatus : 200).json(result);
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    await alertFailure(failTitle, { error: err?.message });
    return res.status(500).json({ error: "processing failed" });
  }
};
app.post("/register-quiz-lead", quizRoute(processQuizLead, "Quiz-Lead -> Leads fehlgeschlagen", 400));
app.post("/confirm-quiz-lead", quizRoute(confirmQuizLead, "Quiz-Bestaetigung fehlgeschlagen", 404));
app.post("/unsubscribe-quiz-lead", quizRoute(unsubscribeQuizLead, "Quiz-Abmeldung fehlgeschlagen", 404));
app.post("/quiz-result", quizRoute(getQuizResult, "Quiz-Ergebnis nicht abrufbar", 404));

const CLEANUP_DAYS = QUIZ_LEADS_MODE === "live" ? cleanupDays(QUIZ_CLEANUP_DAYS) : 0;
const cleanupDeps = {
  listOpen: () => listByFormula(QUIZ_LEADS_TABLE, openLeadsFormula),
  getLead: (id) => getRecord(QUIZ_LEADS_TABLE, id),
  deleteLead: (id) => deleteRecord(QUIZ_LEADS_TABLE, id),
  ...(QUIZ_MAIL_TARGET.trim().toLowerCase() === "plunk" ? { deleteContact: deleteQuizContact } : {}),
  alert: alertFailure,
};
// Vorschau: zaehlt nur, loescht nie. Body {tage} optional, sonst die eingestellte Frist.
app.post("/quiz-cleanup-preview", quizRoute(
  async (body) => ({ aktiv: CLEANUP_DAYS, ...(await previewCleanup({ days: Number.isInteger(body.tage) && body.tage >= 0 ? body.tage : CLEANUP_DAYS || 30, deps: cleanupDeps })) }),
  "Quiz-Loeschvorschau fehlgeschlagen", 404));
if (CLEANUP_DAYS) scheduleCleanup(() => runCleanup({ days: CLEANUP_DAYS, deps: cleanupDeps }), { alert: alertFailure });
console.log(`[quiz-loeschung] ${CLEANUP_DAYS ? `an, nach ${CLEANUP_DAYS} Tagen` : "aus"}`);

/* ============================================================
   MAIL-VERLAUF  (Plunk -> Personen in Airtable)
   ============================================================ */
const MAILS_MODE = MAIL_MODES.includes(PLUNK_MAILS_MODE) ? PLUNK_MAILS_MODE : "off";
if (MAILS_MODE !== "off") scheduleMails({ mode: MAILS_MODE, deps: mailDeps({ doiTemplate: QUIZ_DOI_TEMPLATE }), alert: alertFailure });
console.log(`[mail-verlauf] ${MAILS_MODE}`);

/* ============================================================
   WEBINAR-TEILNAHME  (WebinarGeek -> Plunk, nur Shift)
   ============================================================ */
const ATTENDANCE_MODE = ATTENDANCE_MODES.includes(PLUNK_ATTENDANCE_MODE) ? PLUNK_ATTENDANCE_MODE : "off";
if (ATTENDANCE_MODE !== "off") scheduleAttendance({ mode: ATTENDANCE_MODE, webinarId: resolveFunnel("shift").webinarId, createUnknown: PLUNK_ATTENDANCE_CREATE === "true", windowHours: Number(PLUNK_ATTENDANCE_WINDOW_HOURS), alert: alertFailure });
console.log(`[teilnahme] ${ATTENDANCE_MODE}`);

/* ============================================================
   WARTELISTE  (warteliste.yogini-glow.de -> Leads, danach Mailtool)
   ============================================================ */
const waitlistDeps = () => ({
  findLead: (id) => findOneByField(WAITLIST_LEADS_TABLE, "lead_id", id),
  findLeadsByEmail: (email) => findAllByField(WAITLIST_LEADS_TABLE, "email", email),
  createLead: (fields) => createRecord(WAITLIST_LEADS_TABLE, fields),
  updateLead: (id, fields) => updateRecord(WAITLIST_LEADS_TABLE, id, fields),
  linkDuplicates: (recordId, email) => linkDuplicateLeadsByEmail(recordId, email),
  findHistory,
  sendMail: (target, plan) => sendToMailTarget(target, plan),
  alert: alertFailure,
});
app.post("/register-waitlist-lead", async (req, res) => {
  if (!WAITLIST_SECRET) return res.status(503).json({ error: "waitlist not configured" });
  if (!safeEqual(req.get("X-Internal-Secret") || "", WAITLIST_SECRET)) {
    console.warn("[warteliste] ungueltiges/fehlendes Secret - abgelehnt.");
    return res.status(401).json({ error: "invalid secret" });
  }
  try {
    const result = await processWaitlistLead(req.body || {}, {
      mode: WAITLIST_LEADS_MODE.trim().toLowerCase(),
      mailTarget: WAITLIST_MAIL_TARGET.trim().toLowerCase() || "none",
      consentAtField: WAITLIST_CONSENT_AT_FIELD.trim(),
      deps: waitlistDeps(),
    });
    // "off" ist hier 503 statt 200: die Seite darf keinen Erfolg zeigen, wenn nichts gespeichert wurde.
    return res.status(result.ignored ? 503 : 200).json(result);
  } catch (err) {
    if (err?.status === 400) return res.status(400).json({ error: err.message });
    await alertFailure("Warteliste-Lead -> Leads fehlgeschlagen", { error: redactWaitlist(err?.message) });
    return res.status(500).json({ error: "processing failed" });
  }
});

if (FOLLOWUP_MAIL_MODE.trim().toLowerCase() === "live") {
  const deps = {
    listOpen: () => listByFormula(FOLLOWUP_TABLE, FOLLOWUP_OPEN),
    getLead: (id) => getRecord("Leads", id),
    updateCall: (id, fields) => updateRecord(FOLLOWUP_TABLE, id, fields),
    alert: alertFailure,
  };
  scheduleFollowupMails(() => runFollowupMails({ deps }), { alert: alertFailure });
}
console.log(`[followup-mail] ${FOLLOWUP_MAIL_MODE}`);

app.listen(PORT, () => {
  console.log(`WebinarGeek-Airtable-Sync laeuft auf Port ${PORT}`);
});
