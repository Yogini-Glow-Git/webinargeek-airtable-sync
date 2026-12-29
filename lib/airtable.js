const AIRTABLE_API = "https://api.airtable.com/v0";

function baseUrl(table) {
  return `${AIRTABLE_API}/${process.env.AIRTABLE_BASE_ID}/${encodeURIComponent(table)}`;
}

function headers() {
  return {
    Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}`,
    "Content-Type": "application/json",
  };
}

async function airtableFetch(url, options = {}) {
  const res = await fetch(url, { ...options, headers: headers() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Airtable ${options.method || "GET"} ${url} -> HTTP ${res.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

// Airtable-Formel-Strings: einfache Anfuehrungszeichen und Backslashes escapen.
export function escapeFormulaValue(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export async function findOneByField(table, field, value) {
  const formula = `{${field}} = '${escapeFormulaValue(value)}'`;
  const url = `${baseUrl(table)}?filterByFormula=${encodeURIComponent(formula)}&maxRecords=1`;
  const data = await airtableFetch(url);
  return data.records?.[0] || null;
}

/** Wie findOneByField, aber gibt alle Treffer zurueck (z.B. fuer Duplikat-Checks). */
export async function findAllByField(table, field, value, maxRecords = 25) {
  const formula = `{${field}} = '${escapeFormulaValue(value)}'`;
  const url = `${baseUrl(table)}?filterByFormula=${encodeURIComponent(formula)}&maxRecords=${maxRecords}`;
  const data = await airtableFetch(url);
  return data.records || [];
}

/** Alle Treffer einer Formel, ueber alle Seiten. */
export async function listByFormula(table, formula) {
  const out = [];
  let offset = "";
  do {
    const data = await airtableFetch(`${baseUrl(table)}?filterByFormula=${encodeURIComponent(formula)}${offset ? `&offset=${encodeURIComponent(offset)}` : ""}`);
    out.push(...(data.records || []));
    offset = data.offset || "";
  } while (offset);
  return out;
}

export async function getRecord(table, recordId) {
  return airtableFetch(`${baseUrl(table)}/${recordId}`);
}

export async function createRecord(table, fields) {
  return airtableFetch(baseUrl(table), {
    method: "POST",
    body: JSON.stringify({ fields, typecast: true }),
  });
}

export async function updateRecord(table, recordId, fields) {
  return airtableFetch(`${baseUrl(table)}/${recordId}`, {
    method: "PATCH",
    body: JSON.stringify({ fields, typecast: true }),
  });
}

/** Viele Datensaetze in Zehnerpaketen schreiben (method "PATCH" oder "POST"), mit Pause wegen des Airtable-Limits von 5 Aufrufen je Sekunde. */
export async function writeMany(table, method, records, pauseMs = 250) {
  for (let i = 0; i < records.length; i += 10) {
    await airtableFetch(baseUrl(table), { method, body: JSON.stringify({ records: records.slice(i, i + 10) }) });
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}

export async function deleteRecord(table, recordId) {
  return airtableFetch(`${baseUrl(table)}/${recordId}`, { method: "DELETE" });
}

// Laufende Find-or-Create-Aufrufe je Tabelle+Feld+Wert. Zwei fast gleichzeitige
// Anmeldungen (z.B. ein Lead je Termin) teilen sich so dasselbe Ergebnis, statt
// beide "nicht gefunden" zu sehen und den Datensatz doppelt anzulegen.
const inflight = new Map();

/**
 * Findet einen Datensatz per Feld+Wert, legt ihn sonst mit defaultFields an.
 * Race-sicher: (1) Single-Flight im Prozess, (2) nach dem Anlegen Re-Check -
 * gibt es dann mehrere Treffer (anderer Prozess war schneller), gewinnt der
 * aelteste, der selbst angelegte wird wieder geloescht.
 */
export function findOrCreate(table, field, value, defaultFields = {}) {
  const key = `${table}\u0000${field}\u0000${value}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const existing = await findOneByField(table, field, value);
    if (existing) return existing;
    const created = await createRecord(table, { [field]: value, ...defaultFields });
    try {
      const all = await findAllByField(table, field, value, 10);
      if (all.length > 1) {
        const oldest = [...all].sort((a, b) =>
          a.createdTime === b.createdTime ? a.id.localeCompare(b.id) : a.createdTime.localeCompare(b.createdTime)
        )[0];
        if (oldest.id !== created.id) {
          await deleteRecord(table, created.id).catch(() => {});
          return oldest;
        }
      }
    } catch (err) {
      console.warn(`findOrCreate re-check fehlgeschlagen (${table}/${field}):`, err.message);
    }
    return created;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
