import { listByFormula, escapeFormulaValue } from "./airtable.js";
import { findDealsByEmail } from "./orderDeps.js";
import { sendEvent, historyFields } from "./plunk.js";

/** Calls zu einer E-Mail, ohne Ruecksicht auf Gross-/Kleinschreibung (Easy2 lieferte teils Grossbuchstaben).
 *  Sucht in booking_email und in der E-Mail des verknuepften Leads. Grob per Formel, danach exakt. */
export async function findCallsByEmail(email) {
  const e = email.trim().toLowerCase(), safe = escapeFormulaValue(e);
  const rows = await listByFormula("Calls", `OR(FIND('${safe}', LOWER({booking_email} & '')), FIND('${safe}', LOWER(ARRAYJOIN({lead_email}))))`);
  return rows.filter((r) => [r.fields.booking_email, ...[r.fields.lead_email].flat()].some((v) => String(v || "").trim().toLowerCase() === e));
}

export const plunkSender = (mode) =>
  ["shadow", "live"].includes(mode) ? { sendEvent: (event, email, data) => sendEvent(event, email, data, { mode }) } : {};

export async function findHistory(email) {
  const [calls, deals] = await Promise.all([findCallsByEmail(email), findDealsByEmail(email)]);
  return historyFields(calls, deals);
}
