// Sophias Knopf im Profil "E-Mail nach dem Gespraech senden" -> Mail ueber Plunk (/v1/send).
// Das Interface setzt nur Calls.followup_mail_angefordert. Der Dienst holt offene Auftraege ab, verschickt und schreibt
// followup_mail_status ("gesendet ..." oder "fehler: ..."). So liegt der Plunk-Schluessel nie im Browser.
// Modus (FOLLOWUP_MAIL_MODE): "off" (Default) | "live".
import { plunkKey } from "./plunk.js";
import { redact } from "./waitlistLead.js";
import { stamp } from "./plunkMails.js";

export const CALLS_TABLE = "Calls";
export const REQUEST_FIELD = "followup_mail_angefordert";
export const STATUS_FIELD = "followup_mail_status";
export const OPEN_FORMULA = `AND({${REQUEST_FIELD}}, {${STATUS_FIELD}}=BLANK())`;
export const OFFER_URL = "https://warteliste.yogini-glow.de/preis/";
export const FROM = { name: "Sophia von Yogini Glow®", email: "info@yogini-glow.de" }; // in Plunk freigegebene Domain
export const SUBJECT = "Schön, dass wir gesprochen haben 💜";
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
// Aelter wird nicht mehr verschickt: war der Dienst aus, passt "gerade besprochen" nicht mehr.
const MAX_AGE_MS = 24 * 3600e3;

const sel = (v) => (v && typeof v === "object" ? v.name : v);
// Der Vorname kommt aus Formularen: kein HTML, keine Plunk-Platzhalter, keine Links.
export const cleanName = (s) => {
  const n = String(s || "").trim().slice(0, 40);
  return /^[\p{L}][\p{L}\p{M} '’.-]*$/u.test(n) ? n : "";
};

// Gleiches Layout wie die Wartelisten-Mails (newsletter-plunk/warteliste-serie/mails.py), ohne Abmeldelink: Einzelmail nach einem Gespraech.
const SITE = "https://warteliste.yogini-glow.de";
const SERIF = "'DM Serif Display',Georgia,'Times New Roman',serif";
const SANS = "'Josefin Sans','Trebuchet MS',Arial,sans-serif";

export function mailHtml(firstName) {
  const name = cleanName(firstName);
  const row = (inner, pad = "0 40px") => `<tr><td class="rand" style="padding:${pad}">${inner}</td></tr>`;
  const p = (t) => row(`<p style="margin:0 0 18px;font-family:${SANS};font-size:18px;line-height:1.55;color:#292233">${t}</p>`);
  const button = `<table role="presentation" cellpadding="0" cellspacing="0" class="voll"><tr><td bgcolor="#292233" style="border-radius:99px;background:#292233"><a href="${OFFER_URL}" style="display:block;text-decoration:none;color:#ffffff"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center" style="padding:16px 10px 13px 28px;font-family:${SANS};font-size:18px;line-height:24px;font-weight:600;color:#ffffff">Alle Infos zur Ausbildung</td><td width="40" style="padding:7px 7px 7px 6px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" width="40" height="40" bgcolor="#FCBEFF" style="border-radius:50%;background:#FCBEFF;font-family:Arial,sans-serif;font-size:20px;line-height:40px;color:#292233">&rarr;</td></tr></table></td></tr></table></a></td></tr></table>`;
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><meta name="format-detection" content="telephone=no,date=no,address=no">
<style>
@font-face{font-family:"DM Serif Display";font-weight:400;src:url("${SITE}/assets/fonts/dm-serif-display-400.woff2") format("woff2")}
@font-face{font-family:"Josefin Sans";font-weight:100 700;src:url("${SITE}/assets/fonts/josefin-sans-var.woff2") format("woff2")}
body{margin:0;padding:0;-webkit-text-size-adjust:100%} img{border:0}
@media (max-width:620px){
.aussen{padding:0 !important} .blatt{border-radius:0 !important}
.rand{padding-left:22px !important;padding-right:22px !important}
.voll{width:100% !important}
h1{font-size:34px !important}
}
</style></head>
<body style="margin:0;padding:0;background:#F2EDFF">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F2EDFF">Wie besprochen: alle Infos zur Ausbildung.${"&#847;&zwnj;&nbsp;".repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F2EDFF" style="background:#F2EDFF"><tr><td class="aussen" align="center" style="padding:28px 12px">
<table role="presentation" class="blatt" width="600" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="width:100%;max-width:600px;background:#ffffff;border-radius:28px;overflow:hidden">
<tr><td align="center" bgcolor="#CEBDFF" style="background:#CEBDFF;background-image:linear-gradient(90deg,#FCBEFF,#CEBDFF,#B0DEF6);padding:16px 20px 13px"><a href="https://yogini-glow.de/"><img src="${SITE}/assets/mail/logo-black.png" width="100" height="40" alt="Yogini Glow®" style="display:block;width:100px;height:40px;font-family:${SERIF};font-size:20px;color:#292233"></a></td></tr>
${row(`<h1 style="margin:0;font-family:${SERIF};font-weight:400;font-size:40px;line-height:1.06;letter-spacing:-.01em;color:#292233">Schön, dass wir gesprochen haben!</h1>`, "34px 40px 20px")}
${p(name ? `Hey ${name},` : "Hey,")}
${p("danke für das schöne Gespräch!")}
${p("Wie gerade besprochen, findest du hier noch mal alle Infos zur Feminine Balance Yoga Ausbildung, mit Inhalten, Ablauf und Preisen:")}
${row(button, "4px 40px 26px")}
${p("Schau dir alles in Ruhe an. Wir hören uns ja sowieso wieder die Tage. Und wenn dir vorher eine Frage kommt, antworte einfach auf diese Mail.")}
${row(`<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="92" valign="middle"><img src="${SITE}/assets/mail/sophia.jpg" width="74" height="74" alt="Sophia" style="display:block;width:74px;height:74px;border-radius:50%"></td><td valign="middle" style="font-family:${SANS};font-size:17px;line-height:1.35;color:#292233">Liebe Grüße<br><span style="font-family:${SERIF};font-size:26px;line-height:1.2">Deine Sophia</span></td></tr></table>`, "14px 40px 32px")}
<tr><td class="rand" align="center" bgcolor="#292233" style="background:#292233;padding:30px 40px 28px;font-family:${SANS};font-size:15px;line-height:1.6;color:#ffffff">
<img src="${SITE}/assets/mail/logo-white.png" width="100" height="40" alt="Yogini Glow®" style="display:block;width:100px;height:40px;margin:0 auto 14px;color:#ffffff">
Rudolf-Breitscheid-Str. 3, 90762 Fürth<br><a href="mailto:info@yogini-glow.de" style="color:#ffffff">info@yogini-glow.de</a><br>
<a href="https://yogini-glow.de/impressum/" style="color:#ffffff">Impressum</a> &nbsp;·&nbsp; <a href="https://yogini-glow.de/datenschutz/" style="color:#ffffff">Datenschutz</a><br>
<span style="font-size:14px;color:#CEBDFF">Du bekommst diese Mail nach unserem Gespräch. Yoga ersetzt keine ärztliche Diagnose oder Behandlung.</span></td></tr>
</table></td></tr></table></body></html>`;
}

async function send(to, firstName, key, { env, fetchFn }) {
  const body = JSON.stringify({
    to, from: FROM, reply: env.FOLLOWUP_REPLY_TO || FROM.email, subject: SUBJECT, body: mailHtml(firstName),
    // Kein "subscribed": Abgemeldete bleiben abgemeldet.
  });
  const post = () => fetchFn(`${(env.PLUNK_API_URL || "").replace(/\/+$/, "")}/v1/send`, {
    method: "POST", body, redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${plunkKey("/v1/send", env)}`, "Content-Type": "application/json", "Idempotency-Key": key },
  });
  let res;
  try { res = await post(); }
  catch { res = await post(); } // Verbindung abgebrochen: 409 verraet, ob der erste Versuch ankam
  if (res.ok) return;
  if (res.status === 409) {
    const code = Number(/"originalStatusCode":\s*(\d+)/.exec(await res.text().catch(() => ""))?.[1] || 0);
    if (code >= 200 && code < 300) return;
  }
  throw new Error(`Plunk /v1/send -> HTTP ${res.status}`);
}

/** Ein Lauf. deps: listOpen(), getLead(id), updateCall(id, fields), alert(). */
export async function runFollowupMails({ deps, env = process.env, fetchFn = fetch, now = Date.now() }) {
  const out = { sent: 0, failed: 0 };
  for (const { id, fields: f } of await deps.listOpen()) {
    let status;
    try {
      const asked = Date.parse(f[REQUEST_FIELD]);
      if (!(now - asked < MAX_AGE_MS)) throw new Error("Auftrag aelter als 24 Stunden, bitte neu klicken");
      if (sel(f.termin_typ) !== "Warteliste") throw new Error("nur fuer Wartelisten-Gespraeche");
      const lead = f.lead?.[0] ? await deps.getLead(f.lead[0]) : null;
      const to = String(lead?.fields?.email || f.booking_email || "").trim().toLowerCase();
      if (!EMAIL.test(to)) throw new Error("keine gueltige E-Mail-Adresse");
      await send(to, lead?.fields?.first_name, `followup-${id}-${asked}`, { env, fetchFn });
      status = `gesendet ${stamp(new Date(now).toISOString())}`;
      out.sent++;
    } catch (err) {
      status = `fehler: ${redact(err?.message)}`;
      out.failed++;
      await Promise.resolve(deps.alert?.("Follow-up-Mail nach dem Gespraech nicht verschickt", { recordId: id, error: redact(err?.message) })).catch(() => {});
    }
    // Scheitert das Schreiben, kommt der Auftrag beim naechsten Lauf wieder; derselbe Schluessel verhindert eine zweite Mail.
    await deps.updateCall(id, { [STATUS_FIELD]: status });
  }
  return out;
}

/** Alle 2 Minuten, nie zwei Laeufe gleichzeitig. */
export function scheduleFollowupMails(run, { alert, everyMs = 2 * 60_000 } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await run(); }
    catch (err) { await Promise.resolve(alert?.("Follow-up-Mails: Lauf fehlgeschlagen", { error: redact(err?.message) })).catch(() => {}); }
    finally { busy = false; }
  };
  setInterval(tick, everyMs);
  setTimeout(tick, 30_000);
}
