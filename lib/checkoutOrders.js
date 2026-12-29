// Bestellungen aus der eigenen Kasse (checkout.yogini-glow.de) -> Airtable.
// Der Service ist der einzige Schreiber. Ablauf, damit die Airtable-Automation
// "order_date aktualisiert + Payments leer" (payment-script-v3.5) NICHT doppelt Raten anlegt:
//   Kaeuferin -> Deal OHNE order_date -> Payments -> zuletzt order_date setzen.
//   Dann sind Payments vorhanden und der Dedup-Guard des Skripts bricht ab.
// Modus (CHECKOUT_ORDERS_MODE): "off" | "shadow" (Default: prueft, loggt, schreibt NICHTS) | "live".
import { notifyPlunk, kaufFields } from "./plunk.js";
import { EXPECTED_TOTAL, HORMON_YOGA_ITEM_NAME } from "./orders.js";

export const KAEUFERIN_TABLE = "Kaeuferinnen";
export const GUTSCHEIN_TABLE = "Gutscheine";
export const PAYMENT_TABLE = "Payments";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const METHOD_LABEL = { transfer: "bank_transfer", sepa_debit: "stripe_sepa", card: "stripe_card", klarna: "klarna" };
const cents = (n) => Math.round(Number(n) * 100);
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const clip = (v, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const sel = (v) => (v && typeof v === "object" ? v.name : v);
const isDead = (f) => f.deal_stage === "storniert" || sel(f.status) === "refunded" || sel(f.status) === "cancelled" || f.deal_valid_flag === "dead";
const REC_ID = /^rec[A-Za-z0-9]{14}$/;
export const INDIVIDUAL = "individual";

/** Zustand eines Deals fuer den Einzugs-Stopp der Kasse: active | cancelled. Reine Funktion. */
export function dealState(fields) {
  const f = fields || {};
  if (isDead(f)) {
    const why = f.deal_stage === "storniert" ? "deal_stage=storniert" : f.deal_valid_flag === "dead" ? "deal_valid_flag=dead" : `status=${sel(f.status)}`;
    return { state: "cancelled", reason: why };
  }
  return { state: "active", reason: null };
}

/** Zustand einer Rate fuer den Einzugs-Stopp: open | paid | partial | blocked | missing. Nur "open" darf eingezogen werden. Reine Funktion.
 *  Ein gesetzter Haken "Eingang bestätigt" zaehlt sofort, auch wenn die Airtable-Automation den Status noch nicht gesetzt hat. */
export function rateState(fields) {
  if (!fields) return { state: "missing" };
  const status = sel(fields.status) || "", soll = cents(fields.amount || 0), ist = cents(fields.paid_amount || 0);
  if (status === "paid") return { state: "paid" };
  if (ist > 0 && ist < soll) return { state: "partial", paid_amount: ist / 100, amount: soll / 100 };
  if (ist > 0 || fields["Eingang bestätigt"]) return { state: "paid" };
  return ["scheduled", "due", "overdue", "failed", ""].includes(status) ? { state: "open" } : { state: "blocked", status };
}

/** Lesend: Zustand des Deals zu einer Kasse-Bestellung, mit ?rate=N auch der Rate. Nie schreibend. */
export async function getCheckoutOrderState(orderId, { deps, query = {} }) {
  if (!UUID.test(orderId || "")) throw bad("order_id muss eine UUID sein");
  const nr = query.rate === undefined ? null : Number(query.rate);
  if (nr !== null && (!Number.isInteger(nr) || nr < 1 || nr > 12)) throw bad("rate ungueltig");
  const deal = await deps.findDealByOrderId(orderId);
  if (!deal) return { order_id: orderId, found: false, state: "unknown", reason: "deal_not_found" };
  const st = dealState(deal.fields);
  const rate = nr === null ? undefined : { nr, ...rateState((await deps.findPayment(`${orderId}-R${nr}`))?.fields) };
  return { order_id: orderId, found: true, state: st.state, reason: st.reason, deal_stage: sel(deal.fields.deal_stage) ?? null, status: sel(deal.fields.status) ?? null, deal_valid_flag: deal.fields.deal_valid_flag ?? null, ...(rate ? { rate } : {}) };
}

/** "790,400,400" -> [790,400,400] (Euro, Punkt als Dezimaltrenner). null, wenn ungueltig. */
export function parseIndividualRaten(text) {
  const parts = String(text ?? "").split(",").map((t) => t.trim()).filter((t) => t !== "");
  if (!parts.length || parts.length > 12) return null;
  const nums = parts.map((t) => (/^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN));
  return nums.every((n) => n > 0) ? nums : null;
}

const noPlan = (status, error) => Object.assign(new Error(error), { status, code: error });

/** Lesend: individueller Ratenplan eines offenen Deal-Stubs fuer die Kasse. Wirft 404 mit klarem Code. */
export async function getIndividualPlan(recordId, { deps }) {
  if (!REC_ID.test(recordId || "")) throw noPlan(404, "deal_ref_invalid");
  const deal = await deps.getDeal(recordId);
  if (!deal) throw noPlan(404, "deal_not_found");
  const f = deal.fields || {};
  if (isDead(f)) throw noPlan(404, "deal_not_open");
  if (f.order_date || (f.Payments && f.Payments.length)) throw noPlan(404, "deal_not_open");
  if (sel(f.payment_model) !== INDIVIDUAL) throw noPlan(404, "not_individual");
  const raten = parseIndividualRaten(f.individual_raten);
  if (!raten) throw noPlan(404, "individual_raten_invalid");
  const total = raten.reduce((s, n) => s + cents(n), 0) / 100;
  return { deal_ref: recordId, raten, total };
}

/** Stub ueber deal_ref: nur wenn offen, kein Hormon Yoga, nicht tot. Keine I/O. */
export function stubFromRef(p, deal) {
  if (!deal || p.hormonYoga) return null;
  const f = deal.fields || {};
  if (f.order_date || (f.Payments && f.Payments.length) || isDead(f)) return null;
  return deal;
}

/** Rechnung aus Invoice Ninja (optional, kann nachgeliefert werden). */
function parseRechnung(r) {
  if (!r || typeof r !== "object") return null;
  const id = clip(r.id, 40), nummer = clip(r.nummer ?? r.rechnungsnr, 40);
  if (!id || !nummer) return null;
  return { id, nummer, url: clip(r.url ?? r.rechnung_url, 300), clientId: clip(r.client_id ?? r.ninja_client_id, 40) };
}

/** Prueft und normalisiert den Request. Wirft 400. Keine I/O. */
export function parseCheckoutOrder(body) {
  if (!UUID.test(body?.order_id || "")) throw bad("order_id muss eine UUID sein");
  const c = body.contact || {};
  const email = clip(c.email, 200).toLowerCase();
  if (!EMAIL.test(email)) throw bad("contact.email ungueltig");
  for (const k of ["vorname", "nachname", "strasse", "plz", "ort", "land"]) if (!clip(c[k])) throw bad(`contact.${k} fehlt`);
  if (!METHOD_LABEL[body.method]) throw bad("method unbekannt");
  const raten = Array.isArray(body.raten) ? body.raten : [];
  if (!raten.length || raten.length > 12) throw bad("raten ungueltig");
  const total = Number(body.total);
  if (!(total > 0)) throw bad("total ungueltig");
  const norm = raten.map((r, i) => {
    if (r.nr !== i + 1 || !(Number(r.betrag) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(r.faellig || "")) throw bad(`rate ${i + 1} ungueltig`);
    return { nr: r.nr, betrag: Number(r.betrag), faellig: r.faellig };
  });
  if (norm.reduce((s, r) => s + cents(r.betrag), 0) !== cents(total)) throw bad("Summe der Raten passt nicht zum Total");
  const model = clip(body.payment_model, 60);
  const gutschein = clip(body.gutschein, 60) || null;
  if (model !== INDIVIDUAL && !EXPECTED_TOTAL[model]) throw bad("payment_model unbekannt");
  // individual: Summe der Raten (oben gegen total geprueft) ist der Preis, es gibt keine Tabelle.
  if (model !== INDIVIDUAL && !gutschein && cents(EXPECTED_TOTAL[model]) !== cents(total)) throw bad(`total ${total} passt nicht zu ${model}`);
  const product = clip(body.product, 120);
  if (!product) throw bad("product fehlt");
  const first = new Date(`${norm[0].faellig}T12:00:00Z`);
  if (Number.isNaN(first.getTime())) throw bad("faellig ungueltig");
  // Bestelldatum getrennt von der Faelligkeit der Rate 1 (bei Ueberweisung Bestelltag + Versatz).
  const orderDate = /^\d{4}-\d{2}-\d{2}$/.test(body.order_date || "") && !Number.isNaN(new Date(`${body.order_date}T12:00:00Z`).getTime()) ? body.order_date : norm[0].faellig;
  const dealRef = REC_ID.test(body.deal_ref || "") ? body.deal_ref : null;
  return {
    orderId: body.order_id, email, method: body.method, product, paymentModel: model, total, raten: norm,
    listenpreis: Number(body.listenpreis) || total, rabatt: Number(body.rabatt) || 0, gutschein,
    trainingStart: /^\d{4}-\d{2}-\d{2}$/.test(body.training_start || "") ? body.training_start : null,
    orderDate, dealRef, hormonYoga: product.toLowerCase().includes(HORMON_YOGA_ITEM_NAME.toLowerCase()),
    contact: { vorname: clip(c.vorname, 80), nachname: clip(c.nachname, 80), telefon: clip(c.telefon, 40), strasse: clip(c.strasse), plz: clip(c.plz, 20), ort: clip(c.ort, 80), land: clip(c.land, 60), firma: clip(c.firma), ustId: clip(c.ustId, 40) },
    tracking: body.tracking && typeof body.tracking === "object" ? body.tracking : {},
    rechnung: parseRechnung(body.rechnung),
    lieferadresse: clip(body.lieferadresse, 400) || null,
    glowUp: body.glow_up_tage === true,
  };
}

/** Welcher bestehende Deal-Stub (Closer hat ihn vor der Bestellung angelegt) passt? Keine I/O. */
export function pickStub(p, deals) {
  if (p.hormonYoga) return { stub: null, reason: "hormon_yoga" };
  const eligible = deals.filter((d) => !d.fields.order_date && !(d.fields.Payments && d.fields.Payments.length) && !isDead(d.fields));
  if (eligible.length === 0) return { stub: null, reason: deals.length ? "alle_abgerechnet" : "kein_stub" };
  if (eligible.length === 1) return { stub: eligible[0], reason: null };
  const same = eligible.filter((d) => (d.fields.payment_model?.name ?? d.fields.payment_model) === p.paymentModel);
  if (same.length === 1) return { stub: same[0], reason: null };
  return { stub: null, reason: "mehrdeutig" };
}

export function dealFields(p) {
  const c = p.contact;
  const f = {
    deal_stage: "bestätigt", total_amount: p.total, product: p.product, payment_model: p.paymentModel,
    payment_method: METHOD_LABEL[p.method], billing_street: c.strasse, billing_zip: c.plz, billing_city: c.ort, billing_country: c.land,
    company_name: c.firma, full_name: `${c.vorname} ${c.nachname}`.trim(), order_id: p.orderId, listenpreis: p.listenpreis,
    rabatt_betrag: p.rabatt || 0, bestellquelle: "checkout_app", training_start_date: p.trainingStart,
    ...(p.lieferadresse ? { lieferadresse: p.lieferadresse } : {}),
    ...(p.glowUp ? { glow_up_tage: true } : {}),
    ...(p.rechnung ? { ninja_invoice_id: p.rechnung.id, rechnungsnr: p.rechnung.nummer, rechnung_url: p.rechnung.url } : {}),
  };
  for (const [k, v] of Object.entries(f)) if (v === "" || v == null) delete f[k];
  return f;
}

export function paymentFields(p, dealRecordId) {
  return p.raten.map((r) => ({
    payment_id: `${p.orderId}-R${r.nr}`, deal: [dealRecordId], installment_no: r.nr, total_installments: p.raten.length,
    amount: r.betrag, due_date: r.faellig, method: METHOD_LABEL[p.method], status: r.nr === 1 ? "due" : "scheduled",
    notes: `Checkout-App, Bestellung ${p.orderId}`,
  }));
}

/**
 * deps: findDealByOrderId, findKaeuferin(emailLower), createKaeuferin(f), updateKaeuferin(id,f), findDealsByEmail,
 *       createDirectDeal(fields, contact) -> {dealRecordId, dealId, leadRecordId, callRecordId}, updateDeal(id,f),
 *       createPayment(f), findGutschein(code), alert?
 */
export async function processCheckoutOrder(body, { mode = "shadow", deps, log = console }) {
  if (mode === "off") return { skipped: true, reason: "CHECKOUT_ORDERS_MODE=off" };
  const p = parseCheckoutOrder(body);
  const existing = await deps.findDealByOrderId(p.orderId);
  const tellPlunk = (id) => notifyPlunk(deps, id, () => deps.sendEvent("gekauft", p.email, kaufFields(p.product, p.orderDate)));
  if (existing) {
    if (mode === "live" && !isDead(existing.fields)) await tellPlunk(existing.id); // Wiederholung holt eine verpasste Meldung nach
    return { mode, action: "already_applied", dealRecordId: existing.id, dealId: existing.fields.deal_id ?? null };
  }

  let refStub = null;
  if (p.dealRef && deps.getDeal) {
    try { refStub = stubFromRef(p, await deps.getDeal(p.dealRef)); } catch (e) { log.warn?.(`[checkout-order] deal_ref ${p.dealRef} nicht lesbar: ${e.message}`); }
    if (!refStub) log.warn?.(`[checkout-order] deal_ref ${p.dealRef} unbrauchbar, Fallback auf E-Mail`);
  }
  const deals = refStub ? [] : await deps.findDealsByEmail(p.email);
  const { stub, reason } = refStub ? { stub: refStub, reason: null } : pickStub(p, deals);
  const plan = {
    mode, orderId: p.orderId, email: p.email, action: stub ? "update_stub" : "create_direct", stubReason: reason,
    stubDealRecordId: stub?.id || null, viaDealRef: !!refStub, deal: dealFields(p), payments: paymentFields(p, "<deal>").length, gutschein: p.gutschein,
  };
  const warnings = [];
  if (reason === "mehrdeutig") warnings.push(`Mehrere offene Deals fuer ${p.email}, keiner eindeutig - neuer Deal angelegt, bitte Stub von Hand bereinigen.`);
  if (reason === "alle_abgerechnet") warnings.push(`Alle bestehenden Deals von ${p.email} sind schon abgerechnet - Zweitbestellung, neuer Deal ohne Closer.`);
  log[warnings.length ? "warn" : "log"](`[checkout-order-${mode}] ${JSON.stringify({ ...plan, warnings })}`);
  if (mode !== "live") return { ...plan, warnings };

  // --- live ---
  let kae = await deps.findKaeuferin(p.email);
  const c = p.contact;
  const kFields = { name: `${c.vorname} ${c.nachname}`.trim(), email: p.email, telefon: c.telefon, strasse: c.strasse, plz: c.plz, ort: c.ort, land: c.land, firma: c.firma, ust_id: c.ustId, ninja_client_id: p.rechnung?.clientId };
  for (const [k, v] of Object.entries(kFields)) if (!v) delete kFields[k];
  if (!kae) kae = await deps.createKaeuferin({ ...kFields, erster_kauf: p.orderDate, memberspot_status: "offen" });
  else await deps.updateKaeuferin(kae.id, kFields);

  const fields = { ...plan.deal, kaeuferin: [kae.id] };
  if (p.gutschein) { const g = await deps.findGutschein(p.gutschein); if (g) fields.gutschein = [g.id]; else warnings.push(`Gutschein ${p.gutschein} nicht in Airtable gefunden`); }
  if (warnings.length) fields.payment_note = warnings.join(" | ");

  let dealRecordId, dealId = null, created = null;
  if (stub) { await deps.updateDeal(stub.id, fields); dealRecordId = stub.id; dealId = stub.fields.deal_id ?? null; }
  else { created = await deps.createDirectDeal(fields, { ...c, email: p.email, orderDate: p.orderDate }); dealRecordId = created.dealRecordId; dealId = created.dealId ?? null; }

  const made = [];
  for (const pay of paymentFields(p, dealRecordId)) made.push((await deps.createPayment(pay)).id);
  await deps.updateDeal(dealRecordId, { order_date: p.orderDate }); // ZULETZT, siehe Kopfkommentar

  await tellPlunk(dealRecordId);
  if (warnings.length) await deps.alert?.(`Checkout-Bestellung ${p.orderId}: Hinweis`, { ...plan, warnings });
  return { ...plan, warnings, dealRecordId, dealId, kaeuferinRecordId: kae.id, paymentRecordIds: made };
}

/** Zahlung einer Rate (Stripe) in Airtable verbuchen. Idempotent. */
export async function processCheckoutPaid(body, { mode = "shadow", deps, log = console, today }) {
  if (mode === "off") return { skipped: true };
  if (!UUID.test(body?.order_id || "")) throw bad("order_id muss eine UUID sein");
  const rate = Number(body.rate);
  if (!Number.isInteger(rate) || rate < 1 || rate > 12) throw bad("rate ungueltig");
  const pay = await deps.findPayment(`${body.order_id}-R${rate}`);
  if (!pay) { log.warn(`[checkout-paid] Payment ${body.order_id}-R${rate} nicht gefunden`); return { ok: false, reason: "payment_not_found" }; }
  if (pay.fields.status === "paid") return { ok: true, action: "already_paid", paymentRecordId: pay.id };
  const update = { status: "paid", paid_at: today, paid_amount: pay.fields.amount, "Eingang bestätigt": true };
  log.log(`[checkout-paid-${mode}] ${JSON.stringify({ payment: pay.id, ...update })}`);
  if (mode !== "live") return { ok: true, action: "would_update", paymentRecordId: pay.id, update };
  await deps.updatePayment(pay.id, update);
  return { ok: true, action: "paid", paymentRecordId: pay.id };
}

/** Rechnung nachtraeglich am Deal (und Kaeuferin) verbuchen, wenn Ninja bei der Bestellung nicht erreichbar war. Idempotent. */
export async function processCheckoutInvoice(body, { mode = "shadow", deps, log = console }) {
  if (mode === "off") return { skipped: true };
  if (!UUID.test(body?.order_id || "")) throw bad("order_id muss eine UUID sein");
  const r = parseRechnung({ id: body.ninja_invoice_id, nummer: body.rechnungsnr, url: body.rechnung_url, client_id: body.ninja_client_id });
  if (!r) throw bad("Rechnung unvollstaendig");
  const deal = await deps.findDealByOrderId(body.order_id);
  if (!deal) { log.warn(`[checkout-invoice] Deal zu ${body.order_id} nicht gefunden`); return { ok: false, reason: "deal_not_found" }; }
  if (deal.fields.rechnungsnr === r.nummer) return { ok: true, action: "already_applied", dealRecordId: deal.id };
  const update = { ninja_invoice_id: r.id, rechnungsnr: r.nummer, ...(r.url ? { rechnung_url: r.url } : {}) };
  log.log(`[checkout-invoice-${mode}] ${JSON.stringify({ deal: deal.id, ...update })}`);
  if (mode !== "live") return { ok: true, action: "would_update", dealRecordId: deal.id, update };
  await deps.updateDeal(deal.id, update);
  const kaeId = deal.fields.kaeuferin?.[0];
  if (kaeId && r.clientId) await deps.updateKaeuferin(kaeId, { ninja_client_id: r.clientId });
  return { ok: true, action: "invoice_set", dealRecordId: deal.id };
}
