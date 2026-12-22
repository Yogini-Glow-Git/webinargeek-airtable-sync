// Gleicht Termine (ab 30 Tage zurueck) und Kaeufe aus Airtable mit Plunk ab. Fuer den Livegang und nach Ausfaellen.
// Standard: Probelauf, schreibt NICHTS. Mit --schreiben wird geschrieben. Beliebig oft wiederholbar.
//   AIRTABLE_TOKEN, AIRTABLE_BASE_ID, PLUNK_API_URL, PLUNK_API_KEY, PLUNK_PUBLIC_KEY muessen gesetzt sein.
//   node scripts/plunk-abgleich.js [--schreiben]
import { pathToFileURL } from "node:url";
import { listByFormula } from "../lib/airtable.js";
import { activeCall, terminFields, kaufFieldsFromDeals, knownContacts, plunkPost } from "../lib/plunk.js";

const mails = (...v) => [...new Set(v.flat(3).flatMap((x) => String(x || "").toLowerCase().split(/[,;\s]+/)).filter((x) => x.includes("@")))];

/** E-Mail -> Felder. Nur setzen, nie loeschen: wer keinen aktiven Termin hat, bleibt unveraendert. */
export function planAbgleich(calls, deals, now = Date.now()) {
  const by = new Map();
  const add = (key, emails, rec) => emails.forEach((e) => { if (!by.has(e)) by.set(e, { calls: [], deals: [] }); by.get(e)[key].push(rec); });
  for (const c of calls) add("calls", mails(c.fields.booking_email, c.fields.lead_email || []), c);
  for (const d of deals) add("deals", mails(d.fields.lead_email_text), d);
  const out = new Map();
  for (const [email, r] of by) {
    const call = activeCall(r.calls, now);
    const data = { ...(call ? terminFields("gebucht", call.fields) : {}), ...kaufFieldsFromDeals(r.deals) };
    if (Object.keys(data).length) out.set(email, data);
  }
  return out;
}

async function main() {
  const write = process.argv.includes("--schreiben");
  for (const k of ["AIRTABLE_TOKEN", "AIRTABLE_BASE_ID", "PLUNK_API_URL", "PLUNK_API_KEY", "PLUNK_PUBLIC_KEY"]) if (!process.env[k]) throw new Error(`${k} fehlt`);
  const [calls, deals] = await Promise.all([
    listByFormula("Calls", "IS_AFTER({scheduled_at}, DATEADD(NOW(), -31, 'days'))"),
    listByFormula("Deals", "NOT({order_date} = BLANK())"),
  ]);
  const plan = planAbgleich(calls, deals);
  const emails = [...plan.keys()], known = [];
  for (let i = 0; i < emails.length; i += 500) known.push(...(await knownContacts(emails.slice(i, i + 500), { timeoutMs: 30000 })));
  const n = (k) => known.filter((e) => plan.get(e)[k]).length;
  console.log(`Airtable: ${calls.length} Termine, ${deals.length} Deals, ${emails.length} Personen. In Plunk bekannt: ${known.length} (Termin ${n("termin_status")}, Feminine Balance ${n("kauf_feminine_balance")}, Hormon Yoga ${n("kauf_hormon_yoga")}).`);
  if (!write) return console.log("Probelauf, nichts geschrieben. Mit --schreiben ausfuehren.");
  let failed = 0;
  // Eigenes Event statt termin_gebucht/gekauft, damit der Nachtrag keine Ablaeufe ausloest.
  for (const email of known) {
    try { await plunkPost("/v1/track", { event: "stand_abgeglichen", email, data: plan.get(email) }, { timeoutMs: 30000 }); }
    catch (err) { failed++; console.error(`Fehler: ${err.message}`); }
  }
  console.log(`Geschrieben: ${known.length - failed}, Fehler: ${failed}`);
  if (failed) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(String(e.message).replace(/https?:\/\/\S+/g, "<url>")); process.exitCode = 1; });
