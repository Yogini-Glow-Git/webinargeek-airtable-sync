import { findAllByField, findOneByField, createRecord, updateRecord } from "./airtable.js";
import { alertFailure } from "./alert.js";
import { linkDuplicateLeadsByEmail } from "./duplicates.js";
import { DEAL_TABLE, LEAD_TABLE, CALL_TABLE, HORMON_YOGA_ITEM_NAME } from "./orders.js";

const EASY2_API = "https://yogini-glow.easy2.de/api/site";

/**
 * Deals zu einer E-Mail. lead_email_text ist ein ARRAYJOIN-Lookup (kann Gross-/
 * Kleinschreibung und mehrere Mails enthalten) -> grob per FIND filtern, dann in
 * JS exakt pruefen, damit "a@x.de" nicht "ba@x.de" trifft.
 */
export async function findDealsByEmail(email) {
  const e = email.toLowerCase();
  const url = `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/${encodeURIComponent(DEAL_TABLE)}`;
  const safe = e.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const formula = `FIND('${safe}', LOWER({lead_email_text}))`;
  const res = await fetch(`${url}?filterByFormula=${encodeURIComponent(formula)}&maxRecords=25`, {
    headers: { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Airtable GET Deals -> HTTP ${res.status}: ${JSON.stringify(data)}`);
  return (data.records || []).filter((r) =>
    String(r.fields.lead_email_text || "")
      .toLowerCase()
      .split(/[,;\s]+/)
      .includes(e)
  );
}

export async function updateDeal(recordId, fields) {
  return updateRecord(DEAL_TABLE, recordId, fields);
}

export async function fetchOrder(id) {
  if (!process.env.EASY2_API_KEY) throw new Error("EASY2_API_KEY fehlt - kann Order nicht nachladen");
  const res = await fetch(`${EASY2_API}/orders/${id}`, {
    headers: { Authorization: `Bearer ${process.env.EASY2_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Easy2 GET orders/${id} -> HTTP ${res.status}`);
  return res.json();
}

/** "Carina Rosen" -> {first: "Carina", last: "Rosen"}; "Kirch" -> {first: "Kirch", last: ""}. */
function splitName(fullName) {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] || "", last: parts.slice(1).join(" ") };
}

/**
 * Hormon-Yoga-Downsell (490 EUR): legt Lead+Call(Platzhalter)+Deal komplett neu an,
 * weil es fuer dieses Produkt nie einen Closer-Stub gibt (Direktkauf ohne Call,
 * siehe Kommentar in orders.js). `writes` = Deal-Felder aus planOrder (inkl.
 * payment_model), bereits ohne leere Werte.
 */
export async function createHormonYogaDeal(writes, email) {
  const e = email.toLowerCase();

  let lead = await findOneByField(LEAD_TABLE, "email", e);
  if (!lead) {
    const { first, last } = splitName(writes.full_name);
    lead = await createRecord(LEAD_TABLE, {
      lead_id: `easy2_${e}`,
      email: e,
      first_name: first,
      last_name: last,
      registered_at: writes.order_date,
      funnel_type: "easy2_direct",
    });
    await linkDuplicateLeadsByEmail(lead.id, e).catch(() => {});
  }

  const call = await createRecord(CALL_TABLE, {
    call_id: `Downsell 490 - ${writes.full_name || e}`,
    lead: [lead.id],
    outcome: "Deal",
    termin_typ: "Downsell_ohne_Call",
    scheduled_at: writes.order_date,
    held_at: writes.order_date,
    notes:
      "Platzhalter-Call, KEIN echtes Sales-Gespraech. Automatischer Direktverkauf " +
      "Hormon Yoga Ausbildung (490 EUR) ohne Setter/Closer/Provision. Automatisch " +
      "angelegt vom Easy2-Orders-Handler (createHormonYogaDeal).",
  });

  const deal = await createRecord(DEAL_TABLE, {
    ...writes,
    product: `${HORMON_YOGA_ITEM_NAME} (Downsell 490)`,
    Calls: [call.id],
    "Raten neu erzeugen": true,
  });

  return {
    leadRecordId: lead.id,
    callRecordId: call.id,
    dealRecordId: deal.id,
    dealId: deal.fields?.deal_id ?? null,
  };
}

export const orderDeps = { findDealsByEmail, updateDeal, fetchOrder, createHormonYogaDeal, alert: alertFailure };
