# WebinarGeek/Easy2 → Airtable Sync

Ersetzt Zapier-Zaps (siehe `wiki/workflows/workflows-zaps.md` im
Finanz-Dashboard-Projekt) durch direkte Webhook-Empfänger auf einem Service:

- **`POST /webhooks/webinargeek`** — ersetzt **"WebinarGeek Registration →
  Leads"** (344 Tasks/Monat). Bildet dieselbe Logik nach: dynamische `wg_id`,
  UTM-Fallback (`direct`/`none`/`direct-organic`), Campaign- und
  Webinar-Find-or-Create, Lead-Upsert auf `lead_id = {wg_id}_{datum}_{email}`.
  **Live, alter Zap ist aus.**
- **`POST /webhooks/easy2`** (Event `form_submitted`) — zwei unabhängige
  Aktionen pro eingehendem Contact, je nach Easy2-Liste:
  - Liste `178254506`/`105659590` (Ausbildungsbroschüre/YogaReport) → ersetzt
    **"Easy2 yogareport+LM → Airtable Lead"** + **"Easy2 Warteliste+LM →
    Airtable Lead"** (zusammen ~231 Tasks/Monat, siehe `lib/leadMagnet.js`).
    Lead-Upsert auf `lead_id = easy2_{email}`.
  - Liste `238677122` ("8. Webinar Anmeldung") → ersetzt **"Easy2 to
    Webinargeek Anmeldung"** (183 Tasks/Monat, größter Einzelposten, siehe
    `lib/webinarRegistration.js`): registriert direkt per WebinarGeek-API für
    den **nächsten** Termin des einen dauerhaft aktiven Webinars (Id
    `517362`, dynamisch ermittelt — kein Hardcoding eines Datums, "datet"
    sich nach jedem Webinar automatisch auf den nächsten Termin um). Löst
    danach automatisch den bestehenden `/webhooks/webinargeek`-Endpoint aus
    (WebinarGeeks eigenes "New registration"-Webhook), der den Lead in
    Airtable anlegt — kein separater Airtable-Write hier nötig. Setzt danach
    zusätzlich den Tag `Web_{Tag}{Monat}{Jahr}_angemeldet` (z.B.
    `Web_30Aug26_angemeldet`, dynamisch aus dem gefundenen Termin gebaut,
    aktuellste beobachtete Konvention) auf dem Easy2-Kontakt via `POST
    /contacts` — additiver Upsert, überschreibt keine bestehenden
    Tags/Listen (live verifiziert 2026-08-08). Ersetzt damit auch das manuelle
    Nachpflegen dieses Tag-Strings, das vorher pro Webinar-Zyklus in der
    Zap-Config nötig war.
  - **Läuft parallel im Shadow-Modus** zu den bestehenden Zaps — Airtable-
    Upserts sind idempotent auf `lead_id`; WebinarGeek ist laut eigener
    API-Doku bei Doppel-Registrierung (gleiche Email + gleicher Termin)
    ebenfalls idempotent ("silently skip"), kein Doppel-Versand-Risiko.
  - Noch NICHT gebaut: `booking_created` → Calls (ersetzt "Easy2 Termin
    Webinartermin to Airtable", 29 Tasks) — wird aktuell nur geloggt.

**Ersetzt NICHT** die Live-/Replay-Viewer-Zaps — die laufen unverändert weiter.

**Easy2→Deals-Zap (`order_created`):** Handler gebaut, Default-Modus `shadow` (nur
loggen, nichts schreiben), siehe `docs/easy2-orders-cutover.md`. Zap läuft weiter.

## `POST /register-lead` — die eigenen Landingpages

Wird direkt von den selbst gehosteten Landingpages aufgerufen (statt über ein
Easy2-Formular), geschützt per Shared Secret im Header `X-Internal-Secret`
(`REGISTER_LEAD_SECRET`). Registriert bei WebinarGeek **und** setzt den
Easy2-Tag; der Airtable-Lead entsteht daraufhin wie immer über WebinarGeeks
eigenen `/webhooks/webinargeek`.

Body: `{ firstname, email, utm: {source, medium, campaign, content, term}, funnel }`
Antwort: `{ ok, funnel, webinarId, broadcastId, broadcastDate, subscriptionId, watchLink, easy2Tag }`
— `watchLink` ist der persönliche WebinarGeek-Zugangslink, den die Danke-Seite
für ihre Kalender-Buttons braucht.

### Zwei Funnel, zwei Zielgruppen (seit 2026-09-09)

| `funnel` | Webinar | WG-Id | Landing Page | Easy2-Tag |
|---|---|---|---|---|
| `shift` (Default) | Yoga Shift 2026 | `517362` | `shift.yogini-glow.de` | `Web_{Datum}_angemeldet` |
| `path` | The Yogini Path | `583070` | `live-event.yogini-glow.de` | `Path_{Datum}_angemeldet` |
| `glowgrow` | Grow&Glow Workshop-Wochenende (2 Episoden, Sa 12.12. + So 13.12.2026) | `637003` | `glow-grow.yogini-glow.de` | `GlowGrow_{Datum}_angemeldet` (je Termin) |

Fehlt das Feld `funnel`, gilt `shift` — die Shift-Landingpage funktioniert also
unverändert weiter. Ein **unbekannter** Wert führt bewusst zu HTTP 400, damit ein
Tippfehler nicht still B2C-Leads für das B2B-Webinar anmeldet.

### `GET /next-broadcast?funnel=path` — Termin-Auskunft für die Landingpages

Beantwortet „wann ist der nächste Termin von Funnel X?" — aus **derselben** Quelle
(`findNextBroadcast()`), aus der auch die Registrierung selbst ihren Termin nimmt. Damit können
angezeigter und tatsächlich gebuchter Termin nicht auseinanderlaufen.

Antwort: `{ funnel, webinarId, broadcastId, broadcastDate }` (`broadcastDate` in Unix-Sekunden).
Gleiches Shared Secret wie `/register-lead` (Header `X-Internal-Secret`); unbekannter `funnel` →
HTTP 400, fehlendes API-Token → 503.

Die Antwort ist **gecacht** (`NEXT_BROADCAST_TTL_MS`, Default 10 Min), sonst wäre jeder
Seitenaufruf ein WebinarGeek-API-Call. Schlägt der Abruf fehl und liegt ein abgelaufener
Cache-Eintrag vor, wird dieser mit `stale: true` zurückgegeben statt eines Fehlers — ein leicht
veralteter, aber real existierender Termin ist besser als eine Landingpage ohne Datum.

Hintergrund: Ein hartkodierter Termin im HTML ist in diesem Projekt dreimal still veraltet
(zuletzt bewarb `live-event.yogini-glow.de` einen Termin, der einen Monat vorbei war, während der
Countdown dauerhaft `00T:00Std` zeigte). `The-Yogini-Path` holt seine Datums-Angaben jetzt von
hier — siehe dort `server/eventDate.js`.

**Mehrtaegiger Funnel `glowgrow`:** Eine Anmeldung gilt fuer ALLE noch kommenden Termine des Webinars
(`allBroadcasts` in `FUNNELS`). Pro Termin ein POST auf `/broadcasts/{id}/subscriptions`; "bereits
angemeldet" (WebinarGeeks Serien-Einstellung meldet Neue automatisch fuer spaetere Ausstrahlungen an)
zaehlt als Erfolg. **Nur die erste Registrierung loest die Bestaetigungsmail aus** (eine Mail mit allen Links); die uebrigen Termine werden nur nachgeschlagen bzw. ohne Mail nachgeholt (`skip_confirmation_mail`). Antwort enthaelt zusaetzlich `broadcasts[]` (je Termin `broadcastId`, `broadcastDate`,
`watchLink`); `watchLink`/`broadcastDate` auf oberster Ebene = erster Termin (abwaertskompatibel).
Scheitert nur ein Termin, steht er in `failed`; nur wenn alle scheitern -> HTTP 500. Ein Lead je Termin
in Airtable (lead_id enthaelt das Datum). `GET /next-broadcast?funnel=glowgrow` liefert alle Termine in `broadcasts[]`.
`REGISTER_LEAD_SECRET_EXTRA` (komma-getrennt) erlaubt zusaetzliche Secrets neben `REGISTER_LEAD_SECRET`.

**Warum getrennte Tag-Prefixes:** Der Easy2-Tag ist der Anker für Nurture-Mails
und den Call-Buchungsflow. Bei gemeinsamer Konvention wären B2C- und
B2B-Anmeldungen in Easy2 nur noch am Termindatum unterscheidbar — die B2B-Strecke
würde also auch B2C-Leads bearbeiten. Der Prefix hängt am **Webinar**, nicht am
Anmeldeweg: `processRegistration()` leitet ihn über `funnelForWebinarId()` aus
`webinar.id` im Webhook-Payload ab, damit auch Direkt-Registrierungen bei
WebinarGeek (`registration_source: "api"`) den zielgruppenrichtigen Tag bekommen.
Alle Ids/Prefixes sind per ENV überschreibbar (siehe `.env.example`).

## Setup

```bash
npm install
cp .env.example .env
# .env ausfuellen: AIRTABLE_TOKEN, WEBINARGEEK_WEBHOOK_SECRET
npm start
```

## Deployment

Läuft als simpler Node/Express-Prozess (`Dockerfile` liegt bei). Braucht eine
öffentlich erreichbare HTTPS-URL für den Webhook-Endpoint
(`POST /webhooks/webinargeek`).

## WebinarGeek-Webhook einrichten

**Wichtig:** Lässt sich nur im Dashboard konfigurieren, nicht per API.

1. WebinarGeek → **Account → Integrations → Webhooks** → neuen Webhook anlegen.
2. **URL:** `https://<deine-deployment-domain>/webhooks/webinargeek`
3. **Secret:** ein zufälliger String, exakt derselbe Wert wie
   `WEBINARGEEK_WEBHOOK_SECRET` in `.env`.
4. **Event:** "New registration" auswählen.
5. Bestehenden Zap **NICHT sofort abschalten** — beide können parallel laufen
   (Schatten-Modus), da WebinarGeek mehrere Webhooks gleichzeitig unterstützt.
   Erst nach ein paar Tagen Beobachtung den alten Zap deaktivieren.

## Easy2-Webhook einrichten

Anders als WebinarGeek lässt sich der Easy2-Webhook per API anlegen (kein
Dashboard-Klick nötig):

```bash
curl -X POST https://yogini-glow.easy2.de/api/site/webhooks \
  -H "Authorization: Bearer $EASY2_API_KEY" -H "Content-Type: application/json" \
  -d '{"target":"https://<deployment-domain>/webhooks/easy2","secret":"<EASY2_WEBHOOK_SECRET>","events":["form_submitted","booking_created"]}'
```

Bestehender Webhook (Zapier, `easy2toolbox.de`) bleibt unangetastet — Easy2
unterstützt mehrere parallele Webhook-Ziele.

## Offene Punkte: exakte Payload-Form

- **WebinarGeek:** Doku nennt als Beispiel-Payload das Event
  `webinar_subscribed`, aber das ist nicht 100% verifiziert. `server.js`
  akzeptiert deshalb per Default mehrere plausible Namen
  (`WG_REGISTRATION_EVENTS`) und **loggt jedes unbekannte Event mit vollem
  Payload**, statt es stillschweigend zu verwerfen. Nach der ersten echten
  Anmeldung im Log nachsehen, welcher Event-Name tatsächlich ankam, und ggf.
  einschränken (kein Code-Redeploy nötig, nur Server neu starten).
- **Easy2:** Die Form des `form_submitted`-Webhook-Payloads ist NICHT an
  einem echten Event verifiziert (nur die REST-API-Form von `GET
  /api/site/contacts` ist bekannt und wird angenommen). `server.js` loggt
  deshalb **jedes** Easy2-Event mit vollem Payload. Nach dem ersten echten
  Download/Formular-Submit im Log prüfen, ob `contact.subscriberLists`,
  `contact.properties`, `contact.name` wie erwartet ankommen — sonst
  `lib/leadMagnet.js` an die echte Form anpassen.
- **Easy2 List-Id-Mapping:** `lib/leadMagnet.js` kennt aktuell nur zwei
  verifizierte Listen (Ausbildungsbroschüre `178254506`, YogaReport
  `105659590` — **Achtung:** das alte Zapier-Wiki nennt für YogaReport
  fälschlich `110963178`, das ist live tatsächlich eine andere Liste). Die
  Warteliste-LM-Liste ist noch nicht identifiziert — Leads aus unbekannten
  Listen werden bewusst NICHT geschrieben, nur geloggt (`skipped: true` im
  Response/Log), bis die richtige List-Id bestätigt ist.

## Monitoring

- `GET /health` für Uptime-Checks.
- Fehlgeschlagene Verarbeitungen werden geloggt und (falls `SLACK_WEBHOOK_URL`
  gesetzt) an Slack gemeldet. Ohne Slack-Webhook: Server-Logs beobachten,
  besonders in den ersten Tagen nach dem Umschalten.

## Bekannte Grenzen / bewusst nicht nachgebaut

- **UTM-Attribution:** WebinarGeek liefert `extra_fields` bei den geprüften
  Registrierungen durchgehend leer — d.h. UTMs kommen schon im aktuellen Zap
  nicht durch, es wird auf `direct`/`none`/`direct-organic` zurückgefallen.
  Dieses Verhalten wird hier 1:1 repliziert, nicht "repariert" (das wäre eine
  separate Änderung an der Easy2→WebinarGeek-Strecke).
- **Attribution-Verknüpfung von Calls/Deals:** bleibt unverändert Aufgabe des
  separaten Attribution-Scripts in Airtable — dieser Service legt nur
  Lead/Webinar/Campaign an, fasst `lead`-Links an Calls nicht an.

## POST /register-quiz-lead (Yoga-Business-Quiz)

Header `X-Internal-Secret` = `QUIZ_SECRET` (ohne Secret 503). Zweiter Endpoint `POST /confirm-quiz-lead {token}` setzt `doi_status = bestaetigt` (idempotent, Felder `doi_status`, `doi_token`, `doi_confirmed_at`). Body siehe `yoga-business-quiz/README.md`.
Schreibt in `Leads`: `lead_id = quiz_{email}`, `funnel_type = quiz`, `lead_magnet = yoga_business_report_2027` (verlinkt auf `Lead-Magnete`), `quiz_typ_haupt`, `quiz_typ_neben`, `quiz_punkte`, `quiz_profil`, `quiz_antworten`, `consent_version`, UTMs. Zweites Quiz mit derselben E-Mail aktualisiert den Lead (kein Duplikat, `registered_at` bleibt). Modus `QUIZ_LEADS_MODE`: off | shadow | live (Default).

### Persoenlicher Ergebnislink

Die erste Bestaetigung schreibt `ergebnis_code` (48 Hex) an den Lead, ein vorhandener Code bleibt. Kommt `public_url` mit (`https://*.yogini-glow.de`), geht `<public_url>/ergebnis?c=<code>` als `ergebnis_url` an den Plunk-Kontakt und in die Antwort. `POST /quiz-result {code}` (Header wie oben) liefert nur `firstname`, `antworten`, `quiz_version`, `check`, unbekannt = 404. **Das Feld `ergebnis_code` muss in `Leads` existieren, sonst schlagen Bestaetigungen fehl.**

### Unbestaetigte Quiz-Eintraege loeschen

`QUIZ_CLEANUP_DAYS` (leer oder unter 7 = aus): taeglich werden Quiz-Leads mit `doi_status = offen` geloescht, deren `registered_at` aelter ist. Leads mit Termin, Webinar, Wiedervorlage oder Notiz bleiben. Den Plunk-Kontakt loescht der Lauf nur, wenn ihn allein die Bestaetigungsmail angelegt hat. Macht jemand das Quiz nochmal, beginnt die Frist neu. `POST /quiz-cleanup-preview` (Header wie oben, Body `{"tage": 30}` optional) zaehlt nur und loescht nie.

## POST /register-waitlist-lead (Wartelisten-Seite)

Header `X-Internal-Secret` = `WAITLIST_SECRET` (ohne Secret 503). Body: `first_name`, `email`, `consent: true`, `consent_version`, `consent_at` (ISO), `event_id`, `page_url`, `utm {source, medium, campaign, content, term, fbclid}`. `event_id`, `page_url` und `fbclid` werden nicht gespeichert.
Schreibt in `Leads` dieselbe Form wie der Easy2-Webhook für Liste 178254506 (`lead_id = easy2_{email}`, `funnel_type = easy2_direct`, `lead_magnet = ausbildungsbroschuere`), dazu `consent_version`. Bei bestehendem Lead bleiben `registered_at`, Vorname, Nachname und Telefon erhalten, `lead_magnet` wird ersetzt. UTMs werden nur ersetzt, wenn der neue Eintrag welche mitbringt (`direct`/`none`/`direct-organic` zählt nicht als Herkunft).

| Variable | Werte |
|---|---|
| `WAITLIST_LEADS_MODE` | `off` (Default, antwortet 503), `shadow` (schreibt nichts, antwortet `{shadow:true}`), `live` |
| `WAITLIST_MAIL_TARGET` | `none` (Default), `easy2` (braucht `EASY2_API_KEY`), `plunk` (braucht `PLUNK_API_URL`, `PLUNK_API_KEY`, `PLUNK_PUBLIC_KEY`) |
| `WAITLIST_CONSENT_AT_FIELD` | leer (Default) oder Name eines Felds in `Leads` für den Zeitpunkt der Einwilligung. Das Feld muss vorher existieren, sonst lehnt Airtable jeden Eintrag ab |

Ein Mailfehler lässt den Airtable-Lead stehen und löst `alertFailure` aus. Abgemeldete Kontakte werden nicht wieder angemeldet, das Team bekommt dafür eine Meldung mit der Record-ID. Bei Plunk braucht das einen Key mit Leserecht auf `GET /contacts/{id}`, bei Easy2 das Feld `subscribed` in der Antwort (nicht live geprüft).

## Buchungen und Käufe an Plunk

Der Service meldet Termin- und Kaufstand an Plunk, damit die Wartelisten-Serie nach Buchung oder Kauf aufhört. Code: `lib/plunk.js`, `lib/plunkDeps.js`.

| Auslöser | Event | Felder |
|---|---|---|
| `/bookings/call` | `termin_gebucht` | `termin_status`, `termin_typ`, `termin_at` |
| `/bookings/cancel` | `termin_abgesagt` | wie oben. Gibt es einen weiteren aktiven Termin (Umbuchung), bleibt `gebucht` |
| `/orders` und Easy2-Bestellungen | `gekauft` | `kaeuferin`, `kauf_<produkt>`, `letzter_kauf_at` |
| `/register-waitlist-lead` (Ziel `plunk`) | `warteliste_eingetragen` | zusätzlich die Vorgeschichte aus `Calls` und `Deals`. Ohne aktiven Termin `termin_status = keiner` |

`PLUNK_EVENTS_MODE`: `off` (Default), `shadow` (sucht nur den Kontakt), `live`. Braucht `PLUNK_API_URL`, `PLUNK_API_KEY` (sk_, zum Lesen) und `PLUNK_PUBLIC_KEY` (pk_, nur damit nimmt `/v1/track` Events an) und wirkt nur, wo der jeweilige Weg selbst `live` ist (`BOOKING_CALLS_MODE`, `CHECKOUT_ORDERS_MODE`, `EASY2_ORDERS_MODE`). Die Vorgeschichte beim Eintrag hängt nur an `WAITLIST_MAIL_TARGET=plunk`.

- Unbekannte Kontakte werden nicht angelegt, `/v1/track` würde sie ohne Einwilligung abonnieren.
- Aktiver Termin: nicht abgesagt und höchstens 30 Tage her. Easy2-Termine ohne `termin_status` und Wiedervorlagen in der Zukunft zählen mit.
- Plunk-Fehler lösen `alertFailure` aus, Buchung und Bestellung laufen weiter. Nachholen mit `node scripts/plunk-abgleich.js` (Probelauf) und `--schreiben`.
- Stornierte Käufe setzen nichts zurück, die Serie bleibt gestoppt.

## Webinar-Teilnahme an Plunk

Alle 15 Minuten: Live-Teilnehmerinnen des Shift-Webinars der letzten 72 Stunden bei WebinarGeek abfragen und je Termin einmal als Event `webinar_teilgenommen` melden (Feld `webinare_teilgenommen`). Abgemeldete bekommen kein Event.

| Variable | Werte |
|---|---|
| `PLUNK_ATTENDANCE_MODE` | `off` (Default), `shadow` (zählt nur), `live` |
| `PLUNK_ATTENDANCE_CREATE` | `true` legt unbekannte Adressen als abonnierte Kontakte an, sonst werden sie ausgelassen |
| `PLUNK_ATTENDANCE_WINDOW_HOURS` | nur im Shadow-Modus: größeres Lesefenster zum Prüfen |

## Shift-Anmeldung an Plunk

`PLUNK_SIGNUP_MODE=live`: `/register-lead` meldet Shift-Anmeldungen als Event `webinar_angemeldet` an Plunk, aber nur, wenn die Seite `consent_version` (`shift-…`) mitschickt. Shift bekommt dann keine Easy2-Tags mehr.
