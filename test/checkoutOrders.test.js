import test from "node:test";
import assert from "node:assert/strict";
import { parseCheckoutOrder, pickStub, processCheckoutOrder, processCheckoutPaid, processCheckoutInvoice } from "../lib/checkoutOrders.js";

const OID = "11111111-2222-3333-4444-555555555555";
const base = () => ({
  order_id: OID, method: "sepa_debit", product: "Feminine Balance Yoga Ausbildung", payment_model: "split_pay_1370x2", total: 2740, listenpreis: 2740, rabatt: 0, gutschein: null,
  training_start: "2027-02-01", contact: { vorname: "Anna", nachname: "Test", email: "Anna@Test.de", strasse: "Weg 1", plz: "90762", ort: "Fürth", land: "Deutschland" },
  raten: [{ nr: 1, betrag: 1370, faellig: "2026-12-30" }, { nr: 2, betrag: 1370, faellig: "2027-03-01" }],
});
const quiet = { log() {}, warn() {}, error() {} };

function fakeDeps({ deals = [], existing = null, kae = null, payments = {} } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    findDealByOrderId: async () => existing,
    findKaeuferin: async () => kae,
    createKaeuferin: async (f) => { calls.push(["createKaeuferin", f]); return { id: "recK" }; },
    updateKaeuferin: async (id, f) => { calls.push(["updateKaeuferin", id, f]); },
    findDealsByEmail: async () => deals,
    updateDeal: async (id, f) => { calls.push(["updateDeal", id, f]); },
    createDirectDeal: async (f, c) => { calls.push(["createDirectDeal", f, c]); return { dealRecordId: "recNew", dealId: 99 }; },
    createPayment: async (f) => { calls.push(["createPayment", f]); return { id: "recP" + ++n }; },
    findGutschein: async (code) => (code === "OK" ? { id: "recG" } : null),
    findPayment: async (id) => payments[id] || null,
    updatePayment: async (id, f) => { calls.push(["updatePayment", id, f]); },
    alert: async (t) => { calls.push(["alert", t]); },
  };
}

test("parse: gueltige Bestellung wird normalisiert, E-Mail klein", () => {
  const p = parseCheckoutOrder(base());
  assert.equal(p.email, "anna@test.de");
  assert.equal(p.orderDate, "2026-12-30");
  assert.equal(p.raten.length, 2);
});

test("parse: Summe, Modell, UUID und Pflichtfelder werden geprueft", () => {
  const b = base(); b.raten[1].betrag = 1300;
  assert.throws(() => parseCheckoutOrder(b), /Summe/);
  assert.throws(() => parseCheckoutOrder({ ...base(), order_id: "x" }), /UUID/);
  assert.throws(() => parseCheckoutOrder({ ...base(), payment_model: "bogus" }), /payment_model/);
  assert.throws(() => parseCheckoutOrder({ ...base(), total: 2000, raten: [{ nr: 1, betrag: 2000, faellig: "2026-12-30" }] }), /passt nicht/);
  assert.throws(() => parseCheckoutOrder({ ...base(), method: "paypal" }), /method/);
  const noStreet = base(); noStreet.contact.strasse = "";
  assert.throws(() => parseCheckoutOrder(noStreet), /strasse/);
});

test("parse: mit Gutschein darf das Total vom Modell abweichen", () => {
  const b = { ...base(), gutschein: "FREUNDIN", total: 2240, listenpreis: 2740, rabatt: 500, raten: [{ nr: 1, betrag: 870, faellig: "2026-12-30" }, { nr: 2, betrag: 1370, faellig: "2027-03-01" }] };
  assert.equal(parseCheckoutOrder(b).rabatt, 500);
});

test("pickStub: genau ein offener Stub, Hormon Yoga nie, tote und abgerechnete Deals nicht", () => {
  const p = parseCheckoutOrder(base());
  const open = { id: "d1", fields: { deal_id: 1 } };
  assert.equal(pickStub(p, [open]).stub.id, "d1");
  assert.equal(pickStub(p, [{ id: "d2", fields: { order_date: "2026-11-01" } }]).reason, "alle_abgerechnet");
  assert.equal(pickStub(p, [{ id: "d3", fields: { deal_stage: "storniert" } }]).stub, null);
  assert.equal(pickStub(p, []).reason, "kein_stub");
  assert.equal(pickStub(p, [open, { id: "d4", fields: {} }]).reason, "mehrdeutig");
  assert.equal(pickStub({ ...p, hormonYoga: true }, [open]).reason, "hormon_yoga");
});

test("live mit Stub: Deal befuellt, Payments angelegt, order_date ZULETZT", async () => {
  const deps = fakeDeps({ deals: [{ id: "recStub", fields: { deal_id: 7 } }] });
  const r = await processCheckoutOrder(base(), { mode: "live", deps, log: quiet });
  const names = deps.calls.map((c) => c[0]);
  assert.deepEqual(names, ["createKaeuferin", "updateDeal", "createPayment", "createPayment", "updateDeal"]);
  assert.deepEqual(deps.calls.at(-1), ["updateDeal", "recStub", { order_date: "2026-12-30" }]);
  const first = deps.calls[1][2];
  assert.equal(first.order_id, OID);
  assert.equal(first.order_date, undefined);
  assert.deepEqual(first.kaeuferin, ["recK"]);
  assert.equal(first.bestellquelle, "checkout_app");
  assert.equal(deps.calls[2][1].payment_id, `${OID}-R1`);
  assert.equal(deps.calls[2][1].status, "due");
  assert.equal(deps.calls[3][1].status, "scheduled");
  assert.equal(deps.calls[3][1].method, "stripe_sepa");
  assert.equal(r.dealId, 7);
});

test("live ohne Stub: Direktkauf, Kaeuferin wird aktualisiert statt doppelt angelegt", async () => {
  const deps = fakeDeps({ kae: { id: "recOld" } });
  const r = await processCheckoutOrder(base(), { mode: "live", deps, log: quiet });
  assert.equal(deps.calls[0][0], "updateKaeuferin");
  assert.equal(deps.calls[1][0], "createDirectDeal");
  assert.equal(r.action, "create_direct");
  assert.equal(deps.calls.at(-1)[1], "recNew");
});

test("Gutschein wird verknuepft, unbekannter Code erzeugt Hinweis und Alarm", async () => {
  const mk = (code) => ({ ...base(), gutschein: code, total: 2240, listenpreis: 2740, rabatt: 500, raten: [{ nr: 1, betrag: 870, faellig: "2026-12-30" }, { nr: 2, betrag: 1370, faellig: "2027-03-01" }] });
  const d1 = fakeDeps();
  await processCheckoutOrder(mk("OK"), { mode: "live", deps: d1, log: quiet });
  assert.deepEqual(d1.calls.find((c) => c[0] === "createDirectDeal")[1].gutschein, ["recG"]);
  const d2 = fakeDeps();
  const r = await processCheckoutOrder(mk("NOPE"), { mode: "live", deps: d2, log: quiet });
  assert.ok(r.warnings.some((w) => /nicht in Airtable/.test(w)));
  assert.ok(d2.calls.some((c) => c[0] === "alert"));
});

test("Idempotenz: bekannte order_id schreibt nichts", async () => {
  const deps = fakeDeps({ existing: { id: "recDone", fields: { deal_id: 5 } } });
  const r = await processCheckoutOrder(base(), { mode: "live", deps, log: quiet });
  assert.equal(r.action, "already_applied");
  assert.equal(deps.calls.length, 0);
});

test("shadow schreibt nichts, off tut nichts", async () => {
  const deps = fakeDeps({ deals: [{ id: "recStub", fields: {} }] });
  const r = await processCheckoutOrder(base(), { mode: "shadow", deps, log: quiet });
  assert.equal(r.action, "update_stub");
  assert.equal(deps.calls.length, 0);
  assert.equal((await processCheckoutOrder(base(), { mode: "off", deps, log: quiet })).skipped, true);
});

test("paid: Rate verbuchen, doppelt = nichts, unbekannt = ok:false", async () => {
  const deps = fakeDeps({ payments: { [`${OID}-R1`]: { id: "recP1", fields: { status: "due", amount: 1370 } }, [`${OID}-R2`]: { id: "recP2", fields: { status: "paid", amount: 1370 } } } });
  const r = await processCheckoutPaid({ order_id: OID, rate: 1 }, { mode: "live", deps, log: quiet, today: "2026-12-30" });
  assert.equal(r.action, "paid");
  assert.deepEqual(deps.calls[0], ["updatePayment", "recP1", { status: "paid", paid_at: "2026-12-30", paid_amount: 1370, "Eingang bestätigt": true }]);
  assert.equal((await processCheckoutPaid({ order_id: OID, rate: 2 }, { mode: "live", deps, log: quiet, today: "x" })).action, "already_paid");
  assert.equal((await processCheckoutPaid({ order_id: OID, rate: 3 }, { mode: "live", deps, log: quiet, today: "x" })).ok, false);
});

test("Rechnung in der Bestellung landet am Deal und beim Kunden", async () => {
  const deps = fakeDeps();
  await processCheckoutOrder({ ...base(), rechnung: { id: "inv1", nummer: "RE-BB-0094", url: "https://n/inv1", client_id: "cl1" } }, { mode: "live", deps, log: quiet });
  const deal = deps.calls.find((c) => c[0] === "createDirectDeal")[1];
  assert.equal(deal.rechnungsnr, "RE-BB-0094");
  assert.equal(deal.ninja_invoice_id, "inv1");
  assert.equal(deps.calls.find((c) => c[0] === "createKaeuferin")[1].ninja_client_id, "cl1");
});

test("Rechnung nachtraeglich: setzt Deal und Kaeuferin, zweiter Aufruf aendert nichts", async () => {
  const deal = { id: "recD", fields: { kaeuferin: ["recK"] } };
  const deps = { ...fakeDeps(), findDealByOrderId: async () => deal };
  const body = { order_id: OID, ninja_invoice_id: "inv1", rechnungsnr: "RE-BB-0094", rechnung_url: "https://n/inv1", ninja_client_id: "cl1" };
  assert.equal((await processCheckoutInvoice(body, { mode: "live", deps, log: quiet })).action, "invoice_set");
  assert.deepEqual(deps.calls.map((c) => c[0]), ["updateDeal", "updateKaeuferin"]);
  deal.fields.rechnungsnr = "RE-BB-0094";
  assert.equal((await processCheckoutInvoice(body, { mode: "live", deps, log: quiet })).action, "already_applied");
  assert.equal(deps.calls.length, 2);
  await assert.rejects(() => processCheckoutInvoice({ order_id: OID }, { mode: "live", deps, log: quiet }), /unvollstaendig/);
  assert.equal((await processCheckoutInvoice(body, { mode: "shadow", deps: { ...deps, findDealByOrderId: async () => ({ id: "recX", fields: {} }) }, log: quiet })).action, "would_update");
});

test("Lieferadresse landet am Deal", async () => {
  const deps = fakeDeps();
  await processCheckoutOrder({ ...base(), lieferadresse: "Anna Test, Weg 1, 90762 Fürth, Deutschland" }, { mode: "live", deps, log: quiet });
  assert.equal(deps.calls.find((c) => c[0] === "createDirectDeal")[1].lieferadresse, "Anna Test, Weg 1, 90762 Fürth, Deutschland");
});

import { dealState, rateState, getCheckoutOrderState, getIndividualPlan, parseIndividualRaten, stubFromRef } from "../lib/checkoutOrders.js";
const REC = "recAAAAAAAAAAAAAA";

test("dealState: storniert, refunded, cancelled, dead -> cancelled; sonst active", () => {
  assert.equal(dealState({ deal_stage: "bestätigt" }).state, "active");
  assert.equal(dealState({ deal_stage: "storniert" }).state, "cancelled");
  assert.equal(dealState({ status: "refunded" }).state, "cancelled");
  assert.equal(dealState({ status: { name: "cancelled" } }).state, "cancelled");
  assert.equal(dealState({ deal_valid_flag: "dead" }).state, "cancelled");
  assert.equal(dealState({ deal_valid_flag: "ok", status: "open" }).state, "active");
});

test("State-Endpunkt: unbekannter Deal -> unknown (kein Raten), ungueltige ID -> 400", async () => {
  const deps = { findDealByOrderId: async () => null };
  assert.equal((await getCheckoutOrderState(OID, { deps })).state, "unknown");
  await assert.rejects(() => getCheckoutOrderState("x", { deps }), (e) => e.status === 400);
  const act = { findDealByOrderId: async () => ({ id: "recD", fields: { deal_stage: "storniert" } }) };
  const r = await getCheckoutOrderState(OID, { deps: act });
  assert.equal(r.state, "cancelled"); assert.equal(r.found, true);
});

test("rateState: nur offen darf eingezogen werden", () => {
  const s = (f) => rateState({ amount: 490, ...f }).state;
  for (const status of ["scheduled", "due", "overdue", "failed", undefined, { name: "scheduled" }]) assert.equal(s({ status }), "open");
  assert.equal(s({ status: "paid" }), "paid"); assert.equal(s({ status: { name: "paid" } }), "paid");
  assert.equal(s({ status: "scheduled", "Eingang bestätigt": true }), "paid"); // Haken gesetzt, Automation noch nicht gelaufen
  assert.equal(s({ status: "scheduled", paid_amount: 490 }), "paid"); assert.equal(s({ status: "overdue", paid_amount: 500 }), "paid");
  assert.deepEqual(rateState({ amount: 490, status: "overdue", paid_amount: 200.5 }), { state: "partial", paid_amount: 200.5, amount: 490 });
  assert.equal(s({ status: "scheduled", paid_amount: 0 }), "open");
  assert.equal(s({ status: "cancelled" }), "blocked"); assert.equal(s({ status: "refunded" }), "blocked");
  assert.equal(rateState(undefined).state, "missing");
});

test("State-Endpunkt mit rate: fragt genau diese Rate ab, ohne rate wie bisher", async () => {
  const gefragt = [];
  const deps = { findDealByOrderId: async () => ({ id: "recD", fields: { deal_stage: "bestätigt" } }), findPayment: async (id) => { gefragt.push(id); return id.endsWith("-R3") ? { id: "recP", fields: { status: "paid", amount: 490 } } : null; } };
  const r = await getCheckoutOrderState(OID, { deps, query: { rate: "3" } });
  assert.equal(r.state, "active"); assert.deepEqual(r.rate, { nr: 3, state: "paid" }); assert.deepEqual(gefragt, [`${OID}-R3`]);
  assert.deepEqual((await getCheckoutOrderState(OID, { deps, query: { rate: "4" } })).rate, { nr: 4, state: "missing" });
  assert.equal("rate" in (await getCheckoutOrderState(OID, { deps })), false); assert.equal(gefragt.length, 2);
  for (const rate of ["x", "0", "13", "1.5"]) await assert.rejects(() => getCheckoutOrderState(OID, { deps, query: { rate } }), (e) => e.status === 400);
});

test("deal_ref: gueltiger offener Stub wird genommen, kein E-Mail-Lookup; ungueltig/belegt -> Fallback", async () => {
  const stub = { id: REC, fields: { deal_id: 5 } };
  let emailLookups = 0;
  const mk = (getDeal) => { const d = fakeDeps({ deals: [{ id: "recOther", fields: { deal_id: 9 } }] }); const f = d.findDealsByEmail; d.findDealsByEmail = async (e) => { emailLookups++; return f(e); }; d.getDeal = getDeal; return d; };
  let deps = mk(async () => stub);
  let r = await processCheckoutOrder({ ...base(), deal_ref: REC }, { mode: "live", deps, log: quiet });
  assert.equal(r.stubDealRecordId, REC); assert.equal(r.viaDealRef, true); assert.equal(emailLookups, 0);
  deps = mk(async () => ({ id: REC, fields: { order_date: "2026-11-01" } }));
  r = await processCheckoutOrder({ ...base(), deal_ref: REC }, { mode: "shadow", deps, log: quiet });
  assert.equal(r.stubDealRecordId, "recOther"); assert.equal(emailLookups, 1);
  deps = mk(async () => { throw new Error("boom"); });
  r = await processCheckoutOrder({ ...base(), deal_ref: REC }, { mode: "shadow", deps, log: quiet });
  assert.equal(r.stubDealRecordId, "recOther");
  assert.equal(parseCheckoutOrder({ ...base(), deal_ref: "../../x" }).dealRef, null);
  assert.equal(stubFromRef({ hormonYoga: true }, stub), null);
  assert.equal(stubFromRef({}, { fields: { Payments: ["recP"] } }), null);
  assert.equal(stubFromRef({}, { fields: { deal_valid_flag: "dead" } }), null);
});

test("order_date getrennt von Faelligkeit Rate 1 (Ueberweisung +14 Tage)", () => {
  const p = parseCheckoutOrder({ ...base(), method: "transfer", order_date: "2026-12-16", raten: [{ nr: 1, betrag: 1370, faellig: "2026-12-30" }, { nr: 2, betrag: 1370, faellig: "2027-03-01" }] });
  assert.equal(p.orderDate, "2026-12-16");
  assert.equal(p.raten[0].faellig, "2026-12-30");
  assert.equal(parseCheckoutOrder(base()).orderDate, "2026-12-30");
});

test("individual: Raten-Summe ersetzt die Tabelle, Total muss zur Summe passen", () => {
  const b = { ...base(), payment_model: "individual", total: 1590, listenpreis: 1590, raten: [{ nr: 1, betrag: 790, faellig: "2026-12-30" }, { nr: 2, betrag: 400, faellig: "2027-03-01" }, { nr: 3, betrag: 400, faellig: "2027-04-01" }] };
  assert.equal(parseCheckoutOrder(b).paymentModel, "individual");
  assert.throws(() => parseCheckoutOrder({ ...b, total: 1600 }), /Summe/);
});

test("Individualplan: Parser und Endpunkt-Logik", async () => {
  assert.deepEqual(parseIndividualRaten("790,400, 400"), [790, 400, 400]);
  assert.deepEqual(parseIndividualRaten("790.50,400"), [790.5, 400]);
  for (const bad of ["", "790;400", "0,400", "abc", "-5,10", "1,2,3,4,5,6,7,8,9,10,11,12,13"]) assert.equal(parseIndividualRaten(bad), null, bad);
  const open = { id: REC, fields: { payment_model: { name: "individual" }, individual_raten: "790,400,400" } };
  const mk = (rec) => ({ deps: { getDeal: async () => rec } });
  assert.deepEqual(await getIndividualPlan(REC, mk(open)), { deal_ref: REC, raten: [790, 400, 400], total: 1590 });
  const code = async (rec, id = REC) => getIndividualPlan(id, mk(rec)).then(() => "ok", (e) => `${e.status}:${e.message}`);
  assert.equal(await code(null), "404:deal_not_found");
  assert.equal(await code(open, "nope"), "404:deal_ref_invalid");
  assert.equal(await code({ fields: { ...open.fields, order_date: "2026-12-01" } }), "404:deal_not_open");
  assert.equal(await code({ fields: { ...open.fields, Payments: ["recP"] } }), "404:deal_not_open");
  assert.equal(await code({ fields: { ...open.fields, deal_stage: "storniert" } }), "404:deal_not_open");
  assert.equal(await code({ fields: { ...open.fields, payment_model: "split_pay_1370x2" } }), "404:not_individual");
  assert.equal(await code({ fields: { ...open.fields, individual_raten: "x" } }), "404:individual_raten_invalid");
});

test("Glow Up Tage: Checkbox-Feld nur bei true", async () => {
  const a = fakeDeps();
  await processCheckoutOrder({ ...base(), glow_up_tage: true }, { mode: "live", deps: a, log: quiet });
  assert.equal(a.calls.find((c) => c[0] === "createDirectDeal")[1].glow_up_tage, true);
  const b = fakeDeps();
  await processCheckoutOrder({ ...base(), glow_up_tage: "ja" }, { mode: "live", deps: b, log: quiet });
  assert.equal(b.calls.find((c) => c[0] === "createDirectDeal")[1].glow_up_tage, undefined);
});

test("Klarna: volle Summe als eine Zahlung, Zahlart heisst wie bisher klarna", async () => {
  const deps = fakeDeps();
  const b = { ...base(), method: "klarna", payment_model: "einmalzahlung_2690", total: 2690, listenpreis: 2690, raten: [{ nr: 1, betrag: 2690, faellig: "2026-12-30" }] };
  const p = parseCheckoutOrder(b);
  assert.equal(p.method, "klarna"); assert.equal(p.raten.length, 1);
  await processCheckoutOrder(b, { mode: "live", deps, log: quiet });
  const methods = deps.calls.flatMap((c) => c.slice(1)).filter((x) => x && typeof x === "object").flatMap((x) => [x.method, x.payment_method]).filter(Boolean);
  assert.ok(methods.length >= 2); assert.ok(methods.every((m) => m === "klarna"));
});
