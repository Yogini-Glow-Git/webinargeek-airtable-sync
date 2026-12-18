import { findOneByField, createRecord, updateRecord, getRecord } from "./airtable.js";
import { findDealsByEmail, updateDeal } from "./orderDeps.js";
import { alertFailure } from "./alert.js";
import { linkDuplicateLeadsByEmail } from "./duplicates.js";
import { DEAL_TABLE, LEAD_TABLE, CALL_TABLE } from "./orders.js";
import { KAEUFERIN_TABLE, GUTSCHEIN_TABLE, PAYMENT_TABLE } from "./checkoutOrders.js";

/** Direktkauf ohne Closer-Stub: Lead + Platzhalter-Call + Deal (wie beim Hormon-Yoga-Downsell, aber ohne Raten-Automation). */
async function createDirectDeal(fields, contact) {
  const e = contact.email;
  let lead = await findOneByField(LEAD_TABLE, "email", e);
  if (!lead) {
    lead = await createRecord(LEAD_TABLE, { lead_id: `easy2_${e}`, email: e, first_name: contact.vorname, last_name: contact.nachname, registered_at: contact.orderDate, funnel_type: "easy2_direct" });
    await linkDuplicateLeadsByEmail(lead.id, e).catch(() => {});
  }
  const call = await createRecord(CALL_TABLE, {
    call_id: `Direktkauf - ${fields.full_name || e}`, lead: [lead.id], outcome: "Deal", termin_typ: "Downsell_ohne_Call",
    scheduled_at: contact.orderDate, held_at: contact.orderDate,
    notes: "Platzhalter-Call, KEIN echtes Sales-Gespraech. Direktkauf ueber die Checkout-App ohne Setter/Closer/Provision.",
  });
  const deal = await createRecord(DEAL_TABLE, { ...fields, Calls: [call.id] });
  return { leadRecordId: lead.id, callRecordId: call.id, dealRecordId: deal.id, dealId: deal.fields?.deal_id ?? null };
}

export const checkoutDeps = () => ({
  findDealByOrderId: (id) => findOneByField(DEAL_TABLE, "order_id", id),
  findKaeuferin: (email) => findOneByField(KAEUFERIN_TABLE, "email_lower", email),
  createKaeuferin: (f) => createRecord(KAEUFERIN_TABLE, f),
  updateKaeuferin: (id, f) => updateRecord(KAEUFERIN_TABLE, id, f),
  findDealsByEmail, updateDeal, createDirectDeal,
  getDeal: async (id) => { try { return await getRecord(DEAL_TABLE, id); } catch (e) { if (/HTTP (404|422)\b/.test(e.message) || /HTTP 403.*INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND/.test(e.message)) return null; throw e; } },
  createPayment: (f) => createRecord(PAYMENT_TABLE, f),
  findGutschein: (code) => findOneByField(GUTSCHEIN_TABLE, "code", code),
  findPayment: (paymentId) => findOneByField(PAYMENT_TABLE, "payment_id", paymentId),
  updatePayment: (id, f) => updateRecord(PAYMENT_TABLE, id, f),
  alert: alertFailure,
});
