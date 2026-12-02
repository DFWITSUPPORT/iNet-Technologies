import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { createLeadHandler, type LeadHandlerOptions } from "./handler";
import { buildLeadEmail, escapeHtml } from "./email";
import { createRateLimiter } from "./rateLimit";
import { createMailgunTransport, mailSetupFromEnv, type MailTransport, type OutgoingMail } from "./transport";
import { registerRoutes } from "../routes";

const SECRET = "key-SUPERSECRET-0123456789";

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

async function startApp(overrides: Partial<LeadHandlerOptions> = {}): Promise<Harness> {
  const transport = new FakeTransport();
  const leadLogs: string[] = [];
  const errorLogs: string[] = [];
  const app = express();
  app.use(express.json());
  app.post(
    "/api/lead",
    createLeadHandler({
      getMailSetup: () => ({ transport, from: "website@mg.example.test", to: "tim@dfwitexpert.com" }),
      rateLimiter: createRateLimiter(100, 60_000),
      logLead: (l) => leadLogs.push(l),
      logError: (l) => errorLogs.push(l),
      ...overrides,
    }),
  );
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
    assert.equal(mail.to, "tim@dfwitexpert.com");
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
  it("allows 5 per window per IP, then 429 with Retry-After", async () => {
    const h = await startApp({ rateLimiter: createRateLimiter(5, 10 * 60_000) });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await post(h, validLead())).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    const res = await post(h, validLead());
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.equal(h.transport.sent.length, 5);
    assert.ok(outcomes(h).includes("rate_limited"));
    await h.close();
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
    to: "tim@dfwitexpert.com",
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
    assert.equal(body.get("to"), "tim@dfwitexpert.com");
    assert.equal(body.get("html"), "<p>h</p>");
  });

  it("uses the EU endpoint when MAILGUN_REGION=eu", async () => {
    const { calls, f } = capture();
    await createMailgunTransport({ apiKey: SECRET, domain: "mg.example.test", region: "eu" }, f).send(mail);
    assert.equal(calls[0].url, "https://api.eu.mailgun.net/v3/mg.example.test/messages");
  });

  it("env defaults LEAD_TO_EMAIL to tim@dfwitexpert.com and validates region", () => {
    const ok = mailSetupFromEnv({ MAILGUN_API_KEY: SECRET, MAILGUN_DOMAIN: "mg.x", LEAD_FROM_EMAIL: "w@mg.x" });
    assert.equal(ok.to, "tim@dfwitexpert.com");
    assert.equal(ok.transport.name, "mailgun");
    assert.throws(
      () => mailSetupFromEnv({ MAILGUN_API_KEY: SECRET, MAILGUN_DOMAIN: "mg.x", LEAD_FROM_EMAIL: "w@mg.x", MAILGUN_REGION: "asia" }),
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
