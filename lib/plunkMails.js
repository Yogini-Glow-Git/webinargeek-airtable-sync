// Verschickte Plunk-Mails -> Airtable-Tabelle Personen, Feld "Mails". Das Profil im Dashboard zeigt sie im Verlauf.
// Modus (PLUNK_MAILS_MODE): "off" (Default) | "shadow" (liest und zaehlt, schreibt NICHTS) | "live".
// Quelle ist die Ereignisliste (/events), nicht /activity: dort blaettert der Zeiger nach Versandzeit, gefiltert wird
// aber nach Anlagezeit. Bei einem Newsletter an viele Personen kaemen Seiten doppelt oder gar nicht.
// Jeder Lauf sucht nur, WER neue Mail-Ereignisse hat, und baut fuer diese Personen den Text neu auf. Wiederholungen schaden nie.
import { plunkSend } from "./plunk.js";
import { redact } from "./waitlistLead.js";
import { escapeFormulaValue, listByFormula, writeMany } from "./airtable.js";

export const PERSONEN_TABLE = "Personen";
export const MAIL_FIELD = "Mails";
export const MAIL_MODES = ["off", "shadow", "live"];
const EVENTS = ["email.sent", "email.open", "email.click", "email.bounce", "email.complaint"];
const DAY = 864e5;
const START_DAYS = 14; // nach einem Neustart so weit zurueckschauen
const OVERLAP_MS = 10 * 60_000;
const MAX_EVENTS = 64_000;
const MAX_MAILS = 300; // je Person, die aeltesten fallen weg (Airtable-Textfeld fasst 100.000 Zeichen)
const CHUNK = 40;

const lower = (s) => String(s || "").trim().toLowerCase();
const fmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "29.12.2026 10:16", dieselbe Schreibweise wie im Feld "Das Wichtige". */
export const stamp = (iso) => fmt.format(new Date(iso)).replace(", ", " ");

/** Ereignisse einer Person -> [{ head, detail, templateId }], neueste zuerst. Ohne "email.sent" zaehlt eine Mail nicht. */
export function mailsFromEvents(events) {
  const mails = new Map();
  const sorted = [...events].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const e of sorted) {
    if (e.name !== "email.sent" || !e.emailId) continue;
    const at = e.data?.sentAt || e.createdAt;
    const subject = String(e.data?.subject || "").replace(/\s+/g, " ").trim() || "(ohne Betreff)";
    if (!mails.has(e.emailId)) mails.set(e.emailId, { at: Date.parse(at), head: `${stamp(at)}  Mail: ${subject}`, templateId: e.data?.templateId || "" });
  }
  for (const e of sorted) {
    const m = mails.get(e.emailId);
    if (!m) continue;
    if (e.name === "email.open") m.open ||= stamp(e.data?.openedAt || e.createdAt);
    if (e.name === "email.click") m.click ||= stamp(e.data?.clickedAt || e.createdAt);
    if (e.name === "email.bounce") m.bounce = true;
    if (e.name === "email.complaint") m.spam = true;
  }
  return [...mails.values()].sort((a, b) => b.at - a.at).map((m) => ({
    head: m.head,
    templateId: m.templateId,
    detail: [m.bounce && "Nicht zugestellt", m.open && `Geöffnet ${m.open}`, m.click && `Geklickt ${m.click}`, m.spam && "Als Spam gemeldet"].filter(Boolean).join(" · "),
  }));
}

const HEAD = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2}) {2}/;
const order = (head) => { const m = HEAD.exec(head); return m ? `${m[3]}${m[2]}${m[1]}${m[4]}` : ""; };

/** Neuer Stand plus alles, was nur noch in Airtable steht (falls Plunk alte Ereignisse aufraeumt). */
export function mergeText(oldText, mails) {
  const all = new Map();
  let cur = null;
  for (const line of String(oldText || "").split("\n")) {
    if (HEAD.test(line)) all.set((cur = line.trimEnd()), "");
    else if (cur && line.trim()) all.set(cur, line.trim());
  }
  for (const m of mails) all.set(m.head, m.detail || all.get(m.head) || "");
  return [...all].sort((a, b) => order(b[0]).localeCompare(order(a[0]))).slice(0, MAX_MAILS)
    .map(([head, detail]) => (detail ? `${head}\n  ${detail}` : head)).join("\n");
}

/** contactId -> E-Mail aller Personen mit Mail-Ereignissen seit `since`. */
export async function changedContacts(since, listEvents) {
  const out = new Map();
  for (const name of EVENTS) {
    for (let limit = 500; ; limit *= 4) {
      const events = await listEvents(name, Math.min(limit, MAX_EVENTS));
      const oldest = events.length ? Date.parse(events[events.length - 1].createdAt) : 0;
      if (events.length >= limit && oldest >= since) {
        if (limit < MAX_EVENTS) continue;
        throw new Error(`mehr als ${MAX_EVENTS} Ereignisse ${name} im Zeitraum`);
      }
      for (const e of events) if (Date.parse(e.createdAt) >= since && e.contactId && e.contact?.email) out.set(e.contactId, lower(e.contact.email));
      break;
    }
  }
  return out;
}

async function inParallel(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

export async function runMails({ since, mode, deps, log = console }) {
  const contacts = [...await changedContacts(since, deps.listEvents)];
  const sum = { personen: contacts.length, geaendert: 0, neu: 0, unbestaetigt: 0 };
  for (let i = 0; i < contacts.length; i += CHUNK) {
    const part = contacts.slice(i, i + CHUNK);
    const mails = await inParallel(part, 5, async ([id]) => mailsFromEvents(await deps.contactEvents(id)));
    const rows = new Map((await deps.findPersons(part.map(([, email]) => email))).map((r) => [lower(r.fields["E-Mail"]), r]));
    const update = [], create = [];
    for (const [k, [id, email]] of part.entries()) {
      if (!mails[k].length) continue;
      const row = rows.get(email);
      if (row) {
        const next = mergeText(row.fields[MAIL_FIELD], mails[k]);
        if (next !== String(row.fields[MAIL_FIELD] || "").trimEnd()) update.push({ id: row.id, fields: { [MAIL_FIELD]: next } });
      } else if (mails[k].every((m) => m.templateId && m.templateId === deps.doiTemplate)) {
        // Nur die Bestaetigungsmail vom Quiz: keine neue Zeile, sonst bliebe die Adresse nach der 30-Tage-Loeschung hier stehen.
        sum.unbestaetigt++;
      } else {
        const name = await deps.contactName(id);
        create.push({ fields: { Name: name || email, "E-Mail": email, [MAIL_FIELD]: mergeText("", mails[k]) } });
      }
    }
    if (mode === "live") {
      if (update.length) await deps.write("PATCH", update);
      if (create.length) await deps.write("POST", create);
    }
    sum.geaendert += update.length;
    sum.neu += create.length;
  }
  if (contacts.length) log.log(`[mail-verlauf] ${mode}: ${JSON.stringify(sum)}`);
  return sum;
}

export function mailDeps({ doiTemplate = "", ...opts } = {}) {
  const o = { timeoutMs: 30_000, ...opts };
  const events = (d) => { if (!Array.isArray(d?.events)) throw new Error("Plunk GET /events -> unerwartete Antwort"); return d.events; };
  return {
    doiTemplate,
    listEvents: async (name, limit) => events(await plunkSend("GET", `/events?eventName=${name}&limit=${limit}`, undefined, o)),
    contactEvents: async (id) => events(await plunkSend("GET", `/events/contact/${encodeURIComponent(id)}?limit=2000`, undefined, o)),
    contactName: async (id) => {
      const { data } = await plunkSend("GET", `/contacts/${encodeURIComponent(id)}`, undefined, o);
      return [data?.firstname, data?.lastname].filter(Boolean).join(" ").trim();
    },
    findPersons: (emails) => listByFormula(PERSONEN_TABLE, `OR(${emails.map((e) => `LOWER(TRIM({E-Mail}))='${escapeFormulaValue(e)}'`).join(",")})`),
    write: (method, records) => writeMany(PERSONEN_TABLE, method, records),
  };
}

/** Erster Lauf 90 Sekunden nach dem Start, danach alle 15 Minuten, nie zwei gleichzeitig. Meldet erst den 4. Fehler in Folge, und den nur einmal. */
export function scheduleMails({ mode, deps, alert, firstMs = 90_000, everyMs = 15 * 60_000, log = console }) {
  let since = Date.now() - START_DAYS * DAY, fails = 0;
  const tick = async () => {
    const started = Date.now();
    try {
      await runMails({ since, mode, deps, log });
      since = started - OVERLAP_MS; // erst nach Erfolg, sonst holt der naechste Lauf alles nach
      fails = 0;
    } catch (err) {
      const error = redact(err?.message);
      log.error("[mail-verlauf] Lauf fehlgeschlagen:", error);
      if (++fails === 4) await Promise.resolve(alert?.("Mail-Verlauf aus Plunk kommt seit einer Stunde nicht in Airtable an, Versuche laufen weiter", { error })).catch(() => {});
    }
    setTimeout(tick, everyMs).unref();
  };
  setTimeout(tick, firstMs).unref();
}
