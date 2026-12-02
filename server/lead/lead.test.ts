import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { createLeadHandler, type LeadHandlerOptions } from "./handler";
import { buildLeadEmail, escapeHtml } from "./email";
import { createRateLimiter, rateKey } from "./rateLimit";
import { leadSchema, PHONE_RE } from "./schema";
import { createMailgunTransport, mailSetupFromEnv, type MailTransport, type OutgoingMail } from "./transport";
import { registerRoutes } from "../routes";
import { bodyParsers, errorHandler, parseTrustProxyHops, warnMissingLeadEnv } from "../http";

const SECRET = "key-SUPERSECRET-0123456789";
const TO = "leads@example.test";
const FULL_ENV = { MAILGUN_API_KEY: SECRET, MAILGUN_DOMAIN: "mg.x", LEAD_FROM_EMAIL: "w@mg.x", LEAD_TO_EMAIL: TO };

const validLead = () => ({
  form: "leak-audit",
  name: "Pat Owner",
  company: "Acme HVAC",
  email: "pat@acme-hvac.test",
  segment: "HVAC",
  segmentLabel: "Trade",
  state: "Texas",
  request: "Six-Figure Leak Audit request",
  pageUrl: "https://inet-technologies.com/six-figure-leak-audit",
  elapsedMs: 8000,
  hp_extra: "",
});

class FakeTransport implements MailTransport {
  readonly name = "fake";
  sent: OutgoingMail[] = [];
  async send(mail: OutgoingMail) {
    this.sent.push(mail);
  }
}

interface Harness {
  url: string;
  transport: FakeTransport;
  leadLogs: string[];
  errorLogs: string[];
  close(): Promise<void>;
}

async function startApp(
  overrides: Partial<LeadHandlerOptions> = {},
  setup: (app: express.Express) => void = () => {},
): Promise<Harness> {
  const transport = new FakeTransport();
  const leadLogs: string[] = [];
  const errorLogs: string[] = [];
  const app = express();
  setup(app);
  app.use(...bodyParsers());
  app.post(
    "/api/lead",
    createLeadHandler({
      getMailSetup: () => ({ transport, from: "website@mg.example.test", to: TO }),
      floodLimiter: createRateLimiter(1000, 60_000),
      sendLimiter: createRateLimiter(1000, 60_000),
      logLead: (l) => leadLogs.push(l),
      logError: (l) => errorLogs.push(l),
      ...overrides,
    }),
  );
  app.use(errorHandler);
  const server: Server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    transport,
    leadLogs,
    errorLogs,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

const post = (h: Harness, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${h.url}/api/lead`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const outcomes = (h: Harness) => h.leadLogs.map((l) => JSON.parse(l).outcome);

describe("POST /api/lead", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startApp();
  });
  afterEach(() => h.close());

  it("sends a valid lead to Tim with Reply-To set to the submitter", async () => {
    const res = await post(h, validLead());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(h.transport.sent.length, 1);
    const mail = h.transport.sent[0];
    assert.equal(mail.to, TO);
    assert.equal(mail.replyTo, "pat@acme-hvac.test");
    assert.equal(mail.subject, "New website lead: Leak Audit request – Acme HVAC");
    for (const v of ["Pat Owner", "Acme HVAC", "HVAC", "Texas", "/six-figure-leak-audit"]) {
      assert.ok(mail.text.includes(v), `text has ${v}`);
      assert.ok(mail.html.includes(v), `html has ${v}`);
    }
    assert.match(mail.text, /Received: .*C[SD]T/); // America/Chicago
    assert.deepEqual(outcomes(h), ["sent"]);
  });

  it("silently drops honeypot submissions (200, nothing sent, still logged)", async () => {
    const res = await post(h, { ...validLead(), hp_extra: "http://spam.example" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(h.transport.sent.length, 0);
    assert.deepEqual(outcomes(h), ["spam_honeypot"]);
  });

  it("rejects submissions faster than the minimum time-to-submit", async () => {
    const res = await post(h, { ...validLead(), elapsedMs: 400 });
    assert.equal(res.status, 400);
    assert.equal(h.transport.sent.length, 0);
    assert.deepEqual(outcomes(h), ["spam_too_fast"]);
  });

  it("returns field errors for invalid input", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ email: "not-an-email" }, "email"],
      [{ name: "" }, "name"],
      [{ name: "Buy now https://spam.example" }, "name"],
      [{ name: "cheap-pills.ru" }, "name"],
      [{ company: "x".repeat(151) }, "company"],
      [{ company: "Acme\r\nBcc: victim@example.test" }, "company"],
      [{ form: "nope" }, "form"],
      [{ message: "m".repeat(2001) }, "message"],
      [{ phone: "call me maybe" }, "phone"],
      [{ elapsedMs: "soon" }, "elapsedMs"],
    ];
    for (const [patch, field] of cases) {
      const res = await post(h, { ...validLead(), ...patch });
      assert.equal(res.status, 400, `status for ${JSON.stringify(patch).slice(0, 60)}`);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.ok(body.fields?.[field], `expected error on ${field}, got ${JSON.stringify(body.fields)}`);
    }
    assert.equal(h.transport.sent.length, 0);
  });

  it("accepts optional phone and message", async () => {
    const res = await post(h, { ...validLead(), phone: "(817) 555-0100 x12", message: "Line one\nLine two" });
    assert.equal(res.status, 200);
    assert.ok(h.transport.sent[0].text.includes("(817) 555-0100 x12"));
  });

  it("rejects non-JSON bodies and cross-site origins", async () => {
    const form = await fetch(`${h.url}/api/lead`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "name=x",
    });
    assert.equal(form.status, 415);
    const evil = await post(h, validLead(), { Origin: "https://evil.example" });
    assert.equal(evil.status, 403);
    const prod = await post(h, validLead(), { Origin: "https://inet-technologies.com" });
    assert.equal(prod.status, 200);
    const self = await post(h, validLead(), { Origin: h.url });
    assert.equal(self.status, 200);
  });

  it("escapes user input in the HTML body", async () => {
    const res = await post(h, {
      ...validLead(),
      company: `<img src=x onerror=alert(1)> & "Co"`,
      message: "<script>alert('x')</script>",
    });
    assert.equal(res.status, 200);
    const { html, text } = h.transport.sent[0];
    assert.ok(!html.includes("<img src=x"), "raw img tag must not appear");
    assert.ok(!html.includes("<script>"), "raw script tag must not appear");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;"));
    assert.ok(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
    assert.ok(text.includes("<script>alert('x')</script>"), "plain text keeps the original");
  });
});

describe("rate limiting", () => {
  it("send limit: 5 emails per window per IP, then 429 with Retry-After", async () => {
    const h = await startApp({ sendLimiter: createRateLimiter(5, 10 * 60_000) });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) statuses.push((await post(h, validLead())).status);
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
      const res = await post(h, validLead());
      assert.ok(Number(res.headers.get("retry-after")) > 0);
      assert.equal(h.transport.sent.length, 5);
      assert.ok(outcomes(h).includes("rate_limited"));
    } finally {
      await h.close();
    }
  });

  it("invalid and honeypot submissions don't use up the send budget", async () => {
    const h = await startApp({ sendLimiter: createRateLimiter(5, 10 * 60_000) });
    try {
      for (let i = 0; i < 6; i++) await post(h, { ...validLead(), email: "bad" });
      for (let i = 0; i < 6; i++) await post(h, { ...validLead(), hp_extra: "x" });
      assert.equal((await post(h, validLead())).status, 200);
      assert.equal(h.transport.sent.length, 1);
    } finally {
      await h.close();
    }
  });

  it("flood limit caps every POST before validation", async () => {
    const h = await startApp({ floodLimiter: createRateLimiter(30, 10 * 60_000) });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) statuses.push((await post(h, { junk: i })).status);
      assert.equal(statuses.filter((x) => x === 400).length, 30);
      assert.equal(statuses[30], 429);
      assert.equal((await post(h, validLead())).status, 429, "valid lead also blocked while flooding");
    } finally {
      await h.close();
    }
  });

  it("frees the slot once the window passes", () => {
    let t = 0;
    const rl = createRateLimiter(2, 1000, () => t);
    assert.equal(rl.hit("a"), 0);
    assert.equal(rl.hit("a"), 0);
    assert.ok(rl.hit("a") > 0);
    assert.equal(rl.hit("b"), 0, "other IPs unaffected");
    t = 1001;
    assert.equal(rl.hit("a"), 0);
  });

  it("keys IPv4 as-is and IPv6 by /64", () => {
    assert.equal(rateKey("203.0.113.9"), "203.0.113.9");
    assert.equal(rateKey("::ffff:203.0.113.9"), "203.0.113.9");
    const a = rateKey("2001:db8:abcd:12:1111:2222:3333:4444");
    assert.equal(a, "2001:db8:abcd:12::/64");
    assert.equal(rateKey("2001:db8:abcd:12::1"), a);
    assert.equal(rateKey("2001:0db8:abcd:0012:ffff::"), a, "leading zeros normalized");
    assert.notEqual(rateKey("2001:db8:abcd:13::1"), a);
    assert.equal(rateKey("::1"), "0:0:0:0::/64");
    assert.equal(rateKey("fe80::1%eth0"), "fe80:0:0:0::/64");
    assert.equal(rateKey("64:ff9b::192.0.2.1"), "64:ff9b:0:0::/64");
  });

  it("with one trusted proxy, a spoofed X-Forwarded-For entry is ignored", async () => {
    const h = await startApp({}, (app) => app.set("trust proxy", 1));
    try {
      // The proxy appends the real client; a client-supplied 1.2.3.4 sits to its left.
      await post(h, validLead(), { "X-Forwarded-For": "1.2.3.4, 203.0.113.7" });
      assert.equal(JSON.parse(h.leadLogs[0]).ip, "203.0.113.7");
    } finally {
      await h.close();
    }
  });
});

describe("ReDoS and oversized input", () => {
  const hostile = [
    " ".repeat(16_000) + "!",
    "1 ".repeat(8_000) + "x",
    "x" + " ".repeat(16_000) + "!",
    "ext." + "\t".repeat(16_000) + "a",
  ];

  it("PHONE_RE runs in linear time on ~16 KB hostile strings", () => {
    for (const str of hostile) {
      const t0 = performance.now();
      PHONE_RE.test(str);
      const ms = performance.now() - t0;
      assert.ok(ms < 50, `PHONE_RE took ${ms.toFixed(1)}ms on a ${str.length}-char payload`);
    }
  });

  it("schema rejects ~16 KB hostile fields in under 50 ms (length checked before regexes)", () => {
    const evil = "a-".repeat(8_000) + "!";
    for (const patch of [{ phone: hostile[0] }, { name: evil }, { company: evil }, { email: evil }]) {
      const t0 = performance.now();
      const r = leadSchema.safeParse({ ...validLead(), ...patch });
      const ms = performance.now() - t0;
      assert.equal(r.success, false);
      assert.ok(ms < 50, `parse took ${ms.toFixed(1)}ms for ${Object.keys(patch)[0]}`);
    }
  });

  it("server stays responsive: hostile phone over HTTP answers fast", async () => {
    const h = await startApp();
    try {
      const t0 = performance.now();
      const res = await post(h, { ...validLead(), phone: " ".repeat(15_000) + "!" });
      const ms = performance.now() - t0;
      assert.equal(res.status, 400);
      assert.ok((await res.json()).fields.phone);
      assert.ok(ms < 200, `request took ${ms.toFixed(1)}ms`);
    } finally {
      await h.close();
    }
  });

  it("bodies over 16 KB get 413 with a generic error, not the parser message", async () => {
    const h = await startApp();
    try {
      const res = await post(h, { ...validLead(), message: "m".repeat(20_000) });
      assert.equal(res.status, 413);
      assert.deepEqual(await res.json(), { ok: false, error: "Bad request." });
    } finally {
      await h.close();
    }
  });

  it("malformed JSON gets a generic 400", async () => {
    const h = await startApp();
    try {
      const res = await post(h, '{"name": "x", oops');
      assert.equal(res.status, 400);
      const body = await res.text();
      assert.deepEqual(JSON.parse(body), { ok: false, error: "Bad request." });
      assert.ok(!/JSON|token|position/i.test(body));
    } finally {
      await h.close();
    }
  });
});

describe("boot config", () => {
  it("parseTrustProxyHops falls back to 1 on anything odd", () => {
    assert.equal(parseTrustProxyHops(undefined), 1);
    assert.equal(parseTrustProxyHops("2"), 2);
    assert.equal(parseTrustProxyHops(" 0 "), 0);
    for (const bad of ["", "abc", "true", "-1", "1.5", "999", "NaN"]) assert.equal(parseTrustProxyHops(bad), 1, bad);
  });

  it("warns with missing env NAMES only", () => {
    const warnings: string[] = [];
    warnMissingLeadEnv({ MAILGUN_API_KEY: SECRET }, (m) => warnings.push(m));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /MAILGUN_DOMAIN, LEAD_FROM_EMAIL, LEAD_TO_EMAIL/);
    assert.ok(!warnings[0].includes(SECRET));
    const none: string[] = [];
    warnMissingLeadEnv(FULL_ENV, (m) => none.push(m));
    assert.equal(none.length, 0);
  });
});

describe("mail failures never leak secrets", () => {
  it("missing env -> 500 generic message, lead logged, key not in output", async () => {
    const h = await startApp({ getMailSetup: () => mailSetupFromEnv({ MAILGUN_API_KEY: SECRET }) });
    const res = await post(h, validLead());
    assert.equal(res.status, 500);
    const raw = await res.text();
    assert.ok(!raw.includes(SECRET));
    assert.ok(!/MAILGUN/.test(raw), "config details stay server-side");
    assert.deepEqual(JSON.parse(raw).ok, false);
    const logs = [...h.leadLogs, ...h.errorLogs].join("\n");
    assert.ok(!logs.includes(SECRET), "key never logged");
    assert.match(h.errorLogs.join("\n"), /MAILGUN_DOMAIN/);
    assert.match(h.errorLogs.join("\n"), /LEAD_FROM_EMAIL/);
    assert.match(h.errorLogs.join("\n"), /LEAD_TO_EMAIL/);
    const record = JSON.parse(h.leadLogs[0]);
    assert.equal(record.outcome, "config_missing");
    assert.equal(record.lead.email, "pat@acme-hvac.test", "lead preserved in stdout");
    await h.close();
  });

  it("provider error -> 500, lead logged, key not in output", async () => {
    const failingFetch = (async () => new Response("Forbidden", { status: 401 })) as typeof fetch;
    const transport = createMailgunTransport({ apiKey: SECRET, domain: "mg.example.test", region: "us" }, failingFetch);
    const h = await startApp({ getMailSetup: () => ({ transport, from: "a@mg.example.test", to: "t@example.test" }) });
    const res = await post(h, validLead());
    assert.equal(res.status, 500);
    const raw = await res.text();
    assert.ok(!raw.includes(SECRET));
    const logs = [...h.leadLogs, ...h.errorLogs].join("\n");
    assert.ok(!logs.includes(SECRET));
    assert.ok(!logs.includes(Buffer.from(`api:${SECRET}`).toString("base64")), "auth header never logged");
    assert.match(h.errorLogs[0], /Mailgun responded 401/);
    assert.equal(JSON.parse(h.leadLogs[0]).outcome, "send_failed");
    await h.close();
  });
});

describe("Mailgun transport", () => {
  const capture = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return new Response('{"id":"<x@mg>","message":"Queued. Thank you."}', { status: 200 });
    }) as typeof fetch;
    return { calls, f };
  };
  const mail: OutgoingMail = {
    from: "website@mg.example.test",
    to: TO,
    replyTo: "pat@acme-hvac.test",
    subject: "s",
    text: "t",
    html: "<p>h</p>",
  };

  it("posts form fields with basic auth and Reply-To to the US endpoint", async () => {
    const { calls, f } = capture();
    await createMailgunTransport({ apiKey: SECRET, domain: "mg.example.test", region: "us" }, f).send(mail);
    assert.equal(calls[0].url, "https://api.mailgun.net/v3/mg.example.test/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Basic ${Buffer.from(`api:${SECRET}`).toString("base64")}`);
    const body = calls[0].init.body as URLSearchParams;
    assert.equal(body.get("h:Reply-To"), "pat@acme-hvac.test");
    assert.equal(body.get("to"), TO);
    assert.equal(body.get("html"), "<p>h</p>");
  });

  it("uses the EU endpoint when MAILGUN_REGION=eu", async () => {
    const { calls, f } = capture();
    await createMailgunTransport({ apiKey: SECRET, domain: "mg.example.test", region: "eu" }, f).send(mail);
    assert.equal(calls[0].url, "https://api.eu.mailgun.net/v3/mg.example.test/messages");
  });

  it("requires LEAD_TO_EMAIL (no hardcoded recipient) and validates region", () => {
    const ok = mailSetupFromEnv(FULL_ENV);
    assert.equal(ok.to, TO);
    assert.equal(ok.transport.name, "mailgun");
    assert.throws(
      () => mailSetupFromEnv({ ...FULL_ENV, LEAD_TO_EMAIL: "" }),
      (e: Error) => /LEAD_TO_EMAIL/.test(e.message) && !e.message.includes(SECRET),
    );
    assert.throws(
      () => mailSetupFromEnv({ ...FULL_ENV, MAILGUN_REGION: "asia" }),
      (e: Error) => /MAILGUN_REGION/.test(e.message) && !e.message.includes(SECRET),
    );
  });
});

describe("email rendering", () => {
  it("escapes every HTML metacharacter", () => {
    assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("includes UA and IP and escapes the user agent too", () => {
    const e = buildLeadEmail(
      { ...validLead(), form: "texas-leak-checklist" } as never,
      { receivedAt: new Date("2026-12-02T18:00:00Z"), ip: "203.0.113.9", userAgent: "<b>bot</b>" },
    );
    assert.ok(e.html.includes("&lt;b&gt;bot&lt;/b&gt;"));
    assert.ok(e.text.includes("203.0.113.9"));
    assert.ok(e.text.includes("Dec 2, 2026, 12:00:00 PM CST"));
    assert.equal(e.subject, "New website lead: Texas Leak Checklist – Acme HVAC");
  });
});

describe("route wiring", () => {
  let server: Server;
  let url: string;
  before(async () => {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    await registerRoutes(server, app);
    app.use((_req, res) => res.status(404).send("static 404"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  it("GET /api/lead is 405 JSON, unknown /api paths are JSON 404s (never the static 404 page)", async () => {
    const get = await fetch(`${url}/api/lead`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get("allow"), "POST");
    const nope = await fetch(`${url}/api/nope`);
    assert.equal(nope.status, 404);
    assert.deepEqual(await nope.json(), { ok: false, error: "Not found." });
  });
});
