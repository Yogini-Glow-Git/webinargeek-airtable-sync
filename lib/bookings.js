// Terminbuchung (termin.yogini-glow.de) -> Calls. Der Service ist der einzige Schreiber nach Airtable.
// Modus (BOOKING_CALLS_MODE): "off" | "shadow" (Default: prueft und loggt, schreibt NICHTS) | "live".
import { QUIZ_FEHLT, isCheckLead, quizText } from "./quizText.js";
import { notifyPlunk, activeCall, terminFields } from "./plunk.js";

export const CALL_TABLE = "Calls";
export const LEAD_TABLE = "Leads";
export const BOOKING_TYPES = ["Orientierungsgespräch", "Webinar-Orientierungsgespräch", "Erstgespräch", "Warteliste", "Quiz-Orientierungsgespräch"];
export const QUIZ_TYPE = "Quiz-Orientierungsgespräch"; // aus dein-test.yogini-glow.de
export const CLOSER_IDS = { Sophia: "rec8jzIgPRJ1PbCyw", Catrin: "rec2EN2lD4ldQVknZ" };

const ALLOWED = [
  "call_id", "scheduled_at", "booking_email", "phone", "termin_typ",
  "desired_start", "qualifier_motivation", "qualifier_open_questions", "qualifier_focus",
];

function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}

export function planBookingCall(body) {
  const f = body?.fields;
  if (!f || typeof f !== "object") throw bad("fields fehlt");
  const fields = {};
  for (const k of ALLOWED) if (f[k] !== undefined && f[k] !== null && String(f[k]).trim() !== "") fields[k] = String(f[k]).trim();
  if (!/^book_[0-9a-f-]{36}$/.test(fields.call_id || "")) throw bad("call_id muss book_<uuid> sein");
  if (Number.isNaN(Date.parse(fields.scheduled_at || ""))) throw bad("scheduled_at ungueltig");
  fields.scheduled_at = new Date(fields.scheduled_at).toISOString();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.booking_email || "")) throw bad("booking_email ungueltig");
  fields.booking_email = fields.booking_email.toLowerCase();
  if (!BOOKING_TYPES.includes(fields.termin_typ)) throw bad("termin_typ unbekannt");
  const closerId = body.closerName ? CLOSER_IDS[body.closerName] : undefined;
  if (closerId) fields.closer = [closerId];
  return { fields, lead: cleanLead(body.lead), check: cleanCheck(body.lead?.check) };
}

/** Kennung aus dem Sichtbarkeits-Check, steht am Lead als Zeile "check: ..." in quiz_profil. */
export const cleanCheck = (v) => (typeof v === "string" && /^[\w-]{8,60}$/.test(v) ? v : "");
const clip = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
function cleanLead(l) {
  if (!l || typeof l !== "object") return null;
  const t = l.tracking && typeof l.tracking === "object" ? l.tracking : {};
  const parts = clip(l.name, 100).split(/\s+/).filter(Boolean);
  return {
    first_name: parts[0] || "",
    last_name: parts.slice(1).join(" "),
    phone: clip(l.phone, 40),
    utm_source: clip(t.utm_source, 100) || "direct",
    utm_medium: clip(t.utm_medium, 100) || "none",
    utm_campaign: clip(t.utm_campaign, 100) || "direct-organic",
    utm_content: clip(t.utm_content, 100),
    utm_term: clip(t.utm_term, 100),
  };
}

/** Quiz-Lead zur Buchung: zuerst per Kennung aus dem Terminknopf, dann per E-Mail, sonst per Telefon (WhatsApp-Nummer aus dem Quiz, gespeichert als +<Ziffern>). */
async function findQuizLead({ booking_email, phone }, check, deps) {
  const byCheck = check ? await deps.findLeadByCheck(check) : null;
  if (isCheckLead(byCheck?.fields)) return byCheck;
  const byMail = await deps.findLeadByLeadId(`quiz_${booking_email}`);
  if (isCheckLead(byMail?.fields)) return byMail;
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 9) return null;
  return (await deps.findLeadsByPhone(`+${digits}`)).find((l) => isCheckLead(l.fields)) || null;
}

export async function processBookingCall(body, { mode = "shadow", deps, log = console }) {
  if (mode === "off") return { ignored: true, reason: "off" };
  const plan = planBookingCall(body);
  const id = plan.fields.call_id;
  if (mode !== "live") {
    log.log(`[booking-shadow] wuerde Call schreiben: ${JSON.stringify(plan.fields)}${plan.lead && plan.fields.termin_typ === "Erstgespräch" ? " (+ Lead falls noch keiner existiert)" : ""}`);
    return { shadow: true, fields: plan.fields };
  }
  // Vor dem Schreiben: schlaegt die Suche fehl, wiederholt die Terminbuchung den ganzen Aufruf.
  const isQuiz = plan.fields.termin_typ === QUIZ_TYPE;
  if (isQuiz) plan.fields.quiz_ergebnis = quizText((await findQuizLead(plan.fields, plan.check, deps))?.fields, { thema: plan.fields.qualifier_focus, frage: plan.fields.qualifier_open_questions }) || QUIZ_FEHLT;
  const quiz = isQuiz ? { quizErgebnis: plan.fields.quiz_ergebnis } : {};
  const existing = await deps.findCall(id);
  if (existing) {
    const { closer, ...rest } = plan.fields;
    await deps.updateCall(existing.id, rest);
    // Ein nachgeholter Aufruf darf einen inzwischen abgesagten oder erledigten Termin nicht wieder als gebucht melden.
    const open = ["gebucht", undefined, ""].includes(existing.fields?.termin_status);
    const plunk = open ? await notifyPlunk(deps, existing.id, () => deps.sendEvent("termin_gebucht", plan.fields.booking_email, terminFields("gebucht", plan.fields))) : undefined;
    return { ok: true, action: "updated", recordId: existing.id, ...(plunk ? { plunk } : {}), ...quiz };
  }
  // Dasselbe gilt fuer das Quiz-Gespraech mit einer Adresse, die im Quiz nicht vorkam: Herkunft bleibt "quiz".
  // Erstgespraech ohne vorherige Anmeldung: gibt es noch keinen Lead zur E-Mail, legt der Service
  // einen easy2_direct-Lead an (wie das fruehere Easy2-Formular), sonst schlaegt die Attribution fehl.
  let leadId = null, leadCreated = false;
  if ((plan.fields.termin_typ === "Erstgespräch" || isQuiz) && plan.lead) {
    const email = plan.fields.booking_email;
    const found = await deps.findLeadByEmail(email);
    if (found) leadId = found.id;
    else {
      const lead = await deps.createLead({
        lead_id: `easy2_${email}`, email, ...plan.lead, funnel_type: isQuiz ? "quiz" : "easy2_direct",
        registered_at: new Date().toISOString(),
      });
      leadId = lead.id; leadCreated = true;
    }
  }
  const created = await deps.createCall({ ...plan.fields, ...(leadCreated ? { lead: [leadId] } : {}), termin_status: "gebucht" });
  const plunk = await notifyPlunk(deps, created.id, () => deps.sendEvent("termin_gebucht", plan.fields.booking_email, terminFields("gebucht", plan.fields)));
  return { ok: true, action: "created", recordId: created.id, ...(plunk ? { plunk } : {}), ...(leadCreated ? { leadCreated: true, leadRecordId: leadId } : {}), ...quiz };
}

// Storno: setzt nur termin_status auf "abgesagt". Unbekannte Calls (z.B. vor dem Livegang gebucht) sind kein Fehler.
export async function processBookingCancel(body, { mode = "shadow", deps, log = console }) {
  if (mode === "off") return { ignored: true, reason: "off" };
  const id = String(body?.call_id || "");
  if (!/^book_[0-9a-f-]{36}$/.test(id)) throw bad("call_id muss book_<uuid> sein");
  if (mode !== "live") {
    log.log(`[booking-shadow] wuerde Call ${id} als abgesagt markieren`);
    return { shadow: true };
  }
  const existing = await deps.findCall(id);
  if (!existing) return { ok: true, action: "not_found" };
  await deps.updateCall(existing.id, { termin_status: "abgesagt" });
  const plunk = await notifyPlunk(deps, existing.id, () => reportCancel(existing, deps));
  return { ok: true, action: "cancelled", recordId: existing.id, ...(plunk ? { plunk } : {}) };
}

// Umbuchung = neuer Termin plus Storno des alten. Gibt es noch einen anderen aktiven Termin, bleibt sie "gebucht".
async function reportCancel(cancelled, deps) {
  const email = String(cancelled.fields?.booking_email || "").trim().toLowerCase();
  if (!email) return { skipped: "no_email" };
  const other = activeCall((await deps.findCallsByEmail(email)).filter((c) => c.id !== cancelled.id));
  return deps.sendEvent("termin_abgesagt", email, other ? terminFields("gebucht", other.fields) : terminFields("abgesagt", cancelled.fields));
}
