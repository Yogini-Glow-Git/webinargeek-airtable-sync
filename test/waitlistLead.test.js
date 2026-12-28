import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planWaitlistLead, processWaitlistLead, sendToMailTarget, redact, PLUNK_DEFAULTS, WAITLIST_MAGNET_RECORD_ID } from "../lib/waitlistLead.js";

const body = (over = {}) => ({
  first_name: " Anna ", email: " Anna@Test.de ", consent: true, consent_version: "warteliste-2026-12",
  consent_at: "2026-12-20T10:00:00.000Z", utm: { source: "facebook", medium: "paid", campaign: "123456789012345678" }, ...over,
});
const quiet = { log() {}, warn() {} };
// Genau das, was app.js ohne UTM-Parameter schickt (frueherer und neuer Stand)
const NO_UTM = [
  { source: "direct", medium: "none", campaign: "direct-organic", content: "", term: "", fbclid: "" },
  { source: "", medium: "", campaign: "", content: "", term: "", fbclid: "abc" },
];
function fake({ existing = null, siblings = [], mailResult, mailError, dupError } = {}) {
  const calls = { create: [], update: [], mail: [], alert: [], dup: [] };
  return {
    calls,
    deps: {
      findLead: async () => existing,
      findLeadsByEmail: async () => { if (siblings instanceof Error) throw siblings; return siblings; },
      createLead: async (f) => { calls.create.push(f); return { id: "recNEW" }; },
      updateLead: async (id, f) => { calls.update.push([id, f]); },
      linkDuplicates: async (...a) => { calls.dup.push(a); if (dupError) throw dupError; return { linked: 1 }; },
      sendMail: async (target, plan) => { calls.mail.push([target, plan]); if (mailError) throw mailError; return { target, ...mailResult }; },
      alert: async (...a) => { calls.alert.push(a); },
    },
  };
}
const live = (b, f, mailTarget = "none") => processWaitlistLead(b, { mode: "live", mailTarget, deps: f.deps, log: quiet });

test("Plan: gleiche Form wie der Easy2-Webhook fuer Liste 178254506", async () => {
  const { fields } = planWaitlistLead(body({ utm: undefined }));
  assert.deepEqual(fields, {
    lead_id: "easy2_anna@test.de", email: "anna@test.de", first_name: "Anna", last_name: "", phone: "",
    funnel_type: "easy2_direct", lead_magnet: "ausbildungsbroschuere", lead_magnet_ref: [WAITLIST_MAGNET_RECORD_ID],
    utm_source: "direct", utm_medium: "none", utm_campaign: "direct-organic", utm_content: "", utm_term: "",
    consent_version: "warteliste-2026-12",
  });
  // Gegenprobe gegen den echten Webhook-Code, Airtable ist durch einen fetch-Ersatz abgefangen.
  const { processFormSubmitted } = await import("../lib/leadMagnet.js");
  const orig = globalThis.fetch;
  let created;
  globalThis.fetch = async (_url, o = {}) => {
    if (o.method === "POST") { created = JSON.parse(o.body).fields; return Response.json({ id: "recX" }); }
    return Response.json({ records: [] });
  };
  try { await processFormSubmitted({ email: "anna@test.de", name: "Anna", subscriberLists: [178254506] }); }
  finally { globalThis.fetch = orig; }
  delete created.registered_at;
  const { consent_version, ...rest } = fields;
  assert.deepEqual(rest, created);
});

test("Plan: ungueltige Eingaben sind 400, Laengen gekappt", () => {
  for (const b of [null, [], body({ email: "x" }), body({ email: `${"a".repeat(200)}@test.de` }), body({ email: ["a@b.de"] }),
    body({ email: "a@b..de" }), body({ email: "a@.b.de" }), body({ email: "a@b.de." }),
    body({ first_name: "  " }), body({ first_name: 5 }), body({ consent: "true" }), body({ consent: false })]) {
    assert.throws(() => planWaitlistLead(b), (e) => e.status === 400);
  }
  const { fields } = planWaitlistLead(body({ first_name: "A\n{{x}}<b>" + "n".repeat(200), utm: { source: "s".repeat(500), medium: {} } }));
  assert.ok(fields.first_name.length <= 60 && !/[<>{}\n]/.test(fields.first_name));
  assert.equal(fields.utm_source.length, 100);
  assert.equal(fields.utm_medium, "none");
});

test("Plan: consent_at nie in der Zukunft oder unlesbar", () => {
  const now = new Date("2026-12-22T12:00:00.000Z");
  assert.equal(planWaitlistLead(body(), now).consentAt, "2026-12-20T10:00:00.000Z");
  for (const v of ["2030-01-01T00:00:00.000Z", "gestern", "2026-99-99T00:00:00Z", undefined]) {
    assert.equal(planWaitlistLead(body({ consent_at: v }), now).consentAt, now.toISOString());
  }
});

test("off und shadow fassen nichts an, Protokoll ohne PII", async () => {
  const deps = new Proxy({}, { get: () => () => assert.fail("kein Zugriff") });
  assert.equal((await processWaitlistLead(body(), { mode: "off", deps })).ignored, true);
  assert.equal((await processWaitlistLead(body(), { mode: "tippfehler", deps })).ignored, true);
  const lines = [];
  const r = await processWaitlistLead(body(), { mode: "shadow", deps, log: { log: (l) => lines.push(l) } });
  assert.deepEqual(r, { shadow: true });
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines.join(), /anna|test\.de/i);
});

test("live: neuer Lead mit registered_at, Duplikate verlinkt, Mail danach", async () => {
  const f = fake();
  const r = await live(body(), f, "easy2");
  assert.equal(r.action, "created");
  assert.equal(r.duplicateLeadsLinked, 1);
  assert.ok(f.calls.create[0].registered_at);
  assert.deepEqual(f.calls.dup[0], ["recNEW", "anna@test.de"]);
  assert.equal(f.calls.mail[0][0], "easy2");
});

test("live: bestehender Lead behaelt Nachname, Telefon, registered_at und ohne neue UTMs die Herkunft", async () => {
  const f = fake({ existing: { id: "recOLD", fields: { last_name: "Muster" } } });
  await live(body({ utm: { source: "", fbclid: "abc" } }), f);
  const [id, fields] = f.calls.update[0];
  assert.equal(id, "recOLD");
  assert.deepEqual(Object.keys(fields).sort(), ["consent_version", "email", "first_name", "funnel_type", "lead_id", "lead_magnet", "lead_magnet_ref"]);
  assert.equal(f.calls.mail[0][1].lastName, "Muster");
  f.calls.update.length = 0;
  for (const utm of NO_UTM) await live(body({ utm }), f);
  for (const [, u] of f.calls.update) assert.equal(Object.keys(u).some((k) => k.startsWith("utm_")), false);
  f.calls.update.length = 1;
  await live(body({ utm: { source: "ig" } }), f);
  assert.equal(f.calls.update[1][1].utm_source, "ig");
  assert.equal(f.calls.update[1][1].utm_campaign, "direct-organic");
});

test("live: vorhandener Vorname bleibt, auch in der Mail-Nutzlast, leerer wird gefuellt", async () => {
  const f = fake({ existing: { id: "recOLD", fields: { first_name: "Anna Maria", last_name: "Muster" } } });
  await live(body(), f, "easy2");
  assert.equal("first_name" in f.calls.update[0][1], false);
  assert.equal(f.calls.mail[0][1].fields.first_name, "Anna Maria");
  const g = fake({ existing: { id: "recOLD", fields: {} } });
  await live(body(), g);
  assert.equal(g.calls.update[0][1].first_name, "Anna");
});

test("live: Nachname fuer Easy2 kommt notfalls aus einem anderen Lead derselben E-Mail", async () => {
  const siblings = [{ id: "recQ", fields: {} }, { id: "recW", fields: { last_name: "Muster" } }];
  for (const existing of [null, { id: "recOLD", fields: { last_name: "" } }]) {
    const f = fake({ existing, siblings });
    await live(body(), f, "easy2");
    assert.equal(f.calls.mail[0][1].lastName, "Muster");
  }
  const g = fake({ siblings: new Error("Airtable down") });
  assert.equal((await live(body(), g, "easy2")).ok, true);
  assert.equal(g.calls.mail[0][1].lastName, "");
});

test("live: Abgemeldete werden dem Team gemeldet, ohne PII", async () => {
  const f = fake({ mailResult: { unsubscribed: true } });
  assert.equal((await live(body(), f, "plunk")).ok, true);
  assert.equal(f.calls.alert.length, 1);
  assert.equal(f.calls.alert[0][1].recordId, "recNEW");
  assert.doesNotMatch(JSON.stringify(f.calls.alert), /anna/i);
  const g = fake({ mailResult: { unsubscribed: null } });
  await live(body(), g, "plunk");
  assert.equal(g.calls.alert.length, 0);
});

test("live: consent_at nur mit konfiguriertem Feld, bei neu und bestehend", async () => {
  for (const existing of [null, { id: "recOLD", fields: {} }]) {
    const f = fake({ existing });
    await processWaitlistLead(body(), { mode: "live", consentAtField: "consent_at", deps: f.deps, log: quiet });
    await live(body(), f);
    const [mit, ohne] = existing ? f.calls.update.map((u) => u[1]) : f.calls.create;
    assert.equal(mit.consent_at, "2026-12-20T10:00:00.000Z");
    assert.equal("consent_at" in ohne, false);
  }
});

test("live: Mail- und Duplikatfehler kippen den Lead nicht, Alarm ohne PII", async () => {
  const f = fake({ mailError: new Error("kaputt bei anna@test.de"), dupError: new Error("boom") });
  const r = await live(body(), f, "plunk");
  assert.equal(r.ok, true);
  assert.equal(r.mail.failed, true);
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.alert.length, 1);
  assert.doesNotMatch(JSON.stringify(f.calls.alert), /anna@/);
});

test("live: Airtable-Fehler wird geworfen, es geht keine Mail raus", async () => {
  const f = fake();
  f.deps.createLead = async () => { throw new Error("Airtable down"); };
  await assert.rejects(live(body(), f, "easy2"));
  assert.equal(f.calls.mail.length, 0);
});

test("live: Doppelklick legt nur einen Lead an und loest nur eine Mail aus", async () => {
  const f = fake();
  await Promise.all([live(body(), f), live(body(), f)]);
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.mail.length, 1);
});

function capture(status = 200, json = { id: 1 }) {
  const reqs = [];
  return { reqs, fetchFn: async (url, o) => { reqs.push({ url, ...o, body: o.body && JSON.parse(o.body) }); return Response.json(json, { status }); } };
}

test("easy2: Tag, Liste, voller Name, UTM-Properties, subscribed nur bei neuen", async () => {
  const c = capture();
  await sendToMailTarget("easy2", { ...planWaitlistLead(body()), lastName: "Muster" }, { env: { EASY2_API_KEY: "k" }, fetchFn: c.fetchFn });
  assert.equal(c.reqs[0].url, "https://yogini-glow.easy2.de/api/site/contacts");
  assert.deepEqual(c.reqs[0].body, {
    email: "anna@test.de", name: "Anna Muster", subscriberLists: [178254506],
    properties: [
      { name: "utm_source", value: "facebook", type: "string" },
      { name: "utm_medium", value: "paid", type: "string" },
      { name: "utm_campaign", value: "123456789012345678", type: "string" },
    ],
  });
  // Kennzeichen erst im zweiten Aufruf, sonst startet die Serie bei neuen Kontakten nicht
  assert.deepEqual(c.reqs[1].body, { email: "anna@test.de", tags: ["Warteliste-2026-Lead", "Warteliste-2026-nurture-aktiv"] });
  assert.equal(c.reqs.length, 2);
  // Nur gerade erst angelegte Kontakte werden abonniert, egal ob Sekunden oder Millisekunden
  for (const [createdOn, soll] of [[Date.now(), true], [Math.floor(Date.now() / 1000), true], [Date.now() - 864e5, undefined], [undefined, undefined]]) {
    const n = capture(200, { id: 1, createdOn });
    await sendToMailTarget("easy2", planWaitlistLead(body()), { env: { EASY2_API_KEY: "k" }, fetchFn: n.fetchFn });
    assert.equal(n.reqs[0].body.subscribed, undefined);
    assert.equal(n.reqs[1].body.subscribed, soll);
  }
  for (const utm of NO_UTM) {
    await sendToMailTarget("easy2", planWaitlistLead(body({ utm })), { env: { EASY2_API_KEY: "k" }, fetchFn: c.fetchFn });
    assert.equal("properties" in c.reqs.at(-2).body, false);
  }
  const off = capture(200, { id: 1, subscribed: false });
  assert.equal((await sendToMailTarget("easy2", planWaitlistLead(body()), { env: { EASY2_API_KEY: "k" }, fetchFn: off.fetchFn })).unsubscribed, true);
});

test("plunk: Event und Felder laut Wiki, kein subscribed, Ziffern-IDs als Text", async () => {
  const c = capture(200, { found: ["anna@test.de"] }); // bekannter Kontakt, also keine Startwerte
  const env = { PLUNK_API_URL: "https://plunk.example/", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
  await sendToMailTarget("plunk", planWaitlistLead(body({ utm: { source: "fb", campaign: "123456789012345678", term: "{{ad.name}}" } })), { env, fetchFn: c.fetchFn });
  assert.equal(c.reqs[0].url, "https://plunk.example/contacts/lookup");
  assert.equal(c.reqs[2].url, "https://plunk.example/v1/track");
  assert.deepEqual(c.reqs[2].body, {
    event: "warteliste_eingetragen", email: "anna@test.de",
    data: {
      firstname: "Anna", warteliste_jahrgang: "2026", einwilligung_at: "2026-12-20T10:00:00.000Z",
      einwilligung_quelle: "warteliste-2026-12", utm_source: "fb", utm_medium: "none", utm_campaign: "id-123456789012345678",
    },
  });
});

test("plunk: ohne Herkunft keine utm-Felder, Status wird nur gelesen", async () => {
  const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
  const send = async (contact) => {
    const reqs = [];
    const fetchFn = async (url, o) => {
      if (url.endsWith("/contacts/lookup")) return Response.json({ found: [] });
      reqs.push({ url, ...o });
      return url.endsWith("/v1/track") ? Response.json({ success: true, data: { contact: "c1" } }) : contact();
    };
    return { reqs, r: await sendToMailTarget("plunk", planWaitlistLead(body({ utm: NO_UTM[0] })), { env, fetchFn }) };
  };
  const { reqs, r } = await send(() => Response.json({ id: "c1", subscribed: false }));
  assert.equal(r.unsubscribed, true);
  assert.equal(reqs[1].url, "https://plunk.example/contacts/c1");
  assert.equal(reqs[1].method, undefined);
  assert.doesNotMatch(reqs[0].body, /utm_|subscribed/);
  assert.equal((await send(() => Response.json({ subscribed: true }))).r.unsubscribed, false);
  assert.equal((await send(() => Response.json({}, { status: 401 }))).r.unsubscribed, null);
  assert.equal((await send(() => { throw new Error("Timeout"); })).r.unsubscribed, null);
});

test("Mail-Ziel: none sendet nichts, fehlender Key, HTTP-Fehler und Tippfehler werfen ohne PII", async () => {
  const plan = planWaitlistLead(body());
  const noFetch = { env: {}, fetchFn: async () => assert.fail("kein Request") };
  assert.deepEqual(await sendToMailTarget("none", plan, noFetch), { target: "none" });
  for (const t of ["easy2", "plunk", "brevo"]) await assert.rejects(sendToMailTarget(t, plan, noFetch));
  const c = capture(500, { email: "anna@test.de" });
  await assert.rejects(sendToMailTarget("easy2", plan, { env: { EASY2_API_KEY: "k" }, fetchFn: c.fetchFn }), (e) => /500/.test(e.message) && !/anna/.test(e.message));
});

test("redact entfernt URLs und Adressen", () => {
  assert.equal(redact("GET https://api.x/?f=anna%40test.de -> anna@test.de"), "GET <url> -> <email>");
});

test("Route: ohne Secret 503, falsches Secret 401, off 503, shadow 200, ungueltig 400", { timeout: 30000 }, async () => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  async function withServer(port, env, fn) {
    const child = spawn(process.execPath, ["server.js"], {
      cwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: String(port), AIRTABLE_TOKEN: "test", AIRTABLE_BASE_ID: "test", ...env },
    });
    try {
      await new Promise((ok, fail) => { child.stdout.on("data", (d) => /laeuft auf Port/.test(d) && ok()); child.on("exit", () => fail(new Error("Server beendet"))); });
      const post = (b, secret = "s3") => fetch(`http://127.0.0.1:${port}/register-waitlist-lead`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Internal-Secret": secret }, body: JSON.stringify(b),
      });
      await fn(post);
    } finally { child.kill(); }
  }
  const port = 39000 + (process.pid % 900) * 3;
  await Promise.all([
    withServer(port, { WAITLIST_LEADS_MODE: "shadow" }, async (post) => assert.equal((await post(body())).status, 503)),
    withServer(port + 1, { WAITLIST_SECRET: "s3" }, async (post) => {
      assert.equal((await post(body(), "falsch")).status, 401);
      assert.equal((await post(body())).status, 503);
    }),
    withServer(port + 2, { WAITLIST_SECRET: "s3", WAITLIST_LEADS_MODE: "shadow" }, async (post) => {
      const r = await post(body());
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { shadow: true });
      assert.equal((await post(body({ consent: false }))).status, 400);
    }),
  ]);
});

test("plunk: Event mit Public Key, Status lesen mit Secret Key, fehlender Key wird benannt", async () => {
  const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
  const keys = [];
  const fetchFn = async (url, init) => { keys.push([new URL(url).pathname, init.headers.Authorization]); return { ok: true, json: async () => ({ data: { contact: "c1" }, subscribed: true, found: [] }) }; };
  const plan = { fields: { email: "a@test.de", first_name: "Anna" }, hasUtm: false, consentAt: "2026-12-22T10:00:00.000Z" };
  await sendToMailTarget("plunk", plan, { env, fetchFn });
  assert.deepEqual(keys, [["/contacts/lookup", "Bearer sk"], ["/v1/track", "Bearer pk"], ["/contacts/c1", "Bearer sk"]]);
  await assert.rejects(sendToMailTarget("plunk", plan, { env: { ...env, PLUNK_PUBLIC_KEY: "" }, fetchFn }), /PLUNK_PUBLIC_KEY fehlt/);
});

test("plunk: Startwerte nur bei neuen Kontakten, echte Kaeufe gewinnen, Fehler der Pruefung stoppt nichts", async () => {
  const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
  const send = async (lookup, history = {}) => {
    let data;
    const fetchFn = async (url, o) => {
      if (url.endsWith("/contacts/lookup")) return lookup();
      if (url.endsWith("/v1/track")) { data = JSON.parse(o.body).data; return Response.json({ data: { contact: "c1" } }); }
      return Response.json({ subscribed: true });
    };
    return { r: await sendToMailTarget("plunk", { ...planWaitlistLead(body()), history }, { env, fetchFn }), data: () => data };
  };
  const neu = () => Response.json({ found: [] });
  const ohne = (await send(neu)).data();
  for (const [k, v] of Object.entries(PLUNK_DEFAULTS)) assert.equal(ohne[k], v, k);
  const mit = (await send(neu, { kaeuferin: true, kauf_feminine_balance: true })).data();
  assert.equal(mit.kaeuferin, true);
  assert.equal(mit.kauf_feminine_balance, true);
  assert.equal(mit.kauf_hormon_yoga, false);
  const bekannt = await send(() => Response.json({ found: ["anna@test.de"] }));
  const kaputt = await send(() => Response.json({}, { status: 500 }));
  for (const x of [bekannt, kaputt]) for (const k of Object.keys(PLUNK_DEFAULTS)) assert.equal(k in x.data(), false, k);
  assert.equal(bekannt.r.defaultsUnchecked, undefined);
  assert.equal(kaputt.r.defaultsUnchecked, true);
  // Die Meldung ans Team nennt die Record-ID, der Eintrag bleibt erfolgreich
  const f = fake({ mailResult: { defaultsUnchecked: true } });
  assert.equal((await live(body(), f, "plunk")).ok, true);
  assert.match(JSON.stringify(f.calls.alert), /ohne Startwerte/);
});

test("plunk: gesperrte LinkedIn-Kontakte werden mit dem Eintrag abonniert, Abgemeldete nicht", async () => {
  const env = { PLUNK_API_URL: "https://plunk.example", PLUNK_API_KEY: "sk", PLUNK_PUBLIC_KEY: "pk" };
  const send = async (contact) => {
    let sent;
    const fetchFn = async (url, o) => {
      if (url.endsWith("/contacts/lookup")) return Response.json({ found: ["anna@test.de"] });
      if (url.endsWith("/v1/track")) { sent = JSON.parse(o.body); return Response.json({ data: { contact: "c1" } }); }
      if (url.includes("/contacts?")) return contact();
      return Response.json({ subscribed: true });
    };
    await sendToMailTarget("plunk", planWaitlistLead(body()), { env, fetchFn });
    return sent;
  };
  const row = (over) => () => Response.json({ data: [{ email: "xanna@test.de", subscribed: false, data: { kontaktart: "meetalfred" } }, { email: "anna@test.de", ...over }] });
  const li = await send(row({ subscribed: false, data: { kontaktart: "meetalfred" } }));
  assert.equal(li.subscribed, true);
  assert.equal(li.data.kontaktart, "newsletter");
  for (const c of [row({ subscribed: false, data: {} }), row({ subscribed: false, data: { kontaktart: "newsletter" } }), row({ subscribed: true, data: { kontaktart: "meetalfred" } }), () => Response.json({}, { status: 500 })]) {
    const s = await send(c);
    assert.equal("subscribed" in s, false);
    assert.equal("kontaktart" in s.data, false);
  }
});
