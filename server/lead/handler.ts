import type { Request, RequestHandler, Response } from "express";
import { HONEYPOT_FIELD, type LeadResponse } from "../../shared/leads";
import { buildLeadEmail } from "./email";
import { createRateLimiter, rateKey, type RateLimiter } from "./rateLimit";
import { fieldErrors, leadSchema } from "./schema";
import { mailSetupFromEnv, type MailTransport } from "./transport";

export interface MailSetup {
  transport: MailTransport;
  from: string;
  to: string;
}

export interface LeadHandlerOptions {
  /** Resolved per request so Replit Secrets changes apply on restart and tests can swap it. */
  getMailSetup?: () => MailSetup;
  /** Loose cap on every POST, before any parsing work (default 30 per 10 min per IP or IPv6 /64). */
  floodLimiter?: RateLimiter;
  /** Cap on submissions that would actually send email (default 5 per 10 min). */
  sendLimiter?: RateLimiter;
  /** Submissions faster than this after the form mounted are treated as bots. */
  minElapsedMs?: number;
  /** Extra origins allowed besides the request's own host. */
  allowedOrigins?: string[];
  now?: () => Date;
  /** stdout sink for the JSON lead record (one line per submission). */
  logLead?: (line: string) => void;
  logError?: (line: string) => void;
}

const GENERIC_FAIL = "We couldn't send your request right now. Please email us instead.";

type Outcome =
  | "sent"
  | "send_failed"
  | "config_missing"
  | "invalid"
  | "spam_honeypot"
  | "spam_too_fast"
  | "rate_limited";

export function createLeadHandler(opts: LeadHandlerOptions = {}): RequestHandler {
  const getMailSetup = opts.getMailSetup ?? (() => mailSetupFromEnv(process.env));
  const floodLimiter = opts.floodLimiter ?? createRateLimiter(30, 10 * 60_000);
  const sendLimiter = opts.sendLimiter ?? createRateLimiter(5, 10 * 60_000);
  const minElapsed = opts.minElapsedMs ?? 2500;
  const now = opts.now ?? (() => new Date());
  const logLead = opts.logLead ?? ((l) => console.log(l));
  const logError = opts.logError ?? ((l) => console.error(l));
  const allowedOrigins = new Set(
    (opts.allowedOrigins ?? ["https://inet-technologies.com", "https://www.inet-technologies.com"]).map((o) =>
      o.toLowerCase(),
    ),
  );

  const reply = (res: Response, status: number, body: LeadResponse) => res.status(status).json(body);

  return async (req: Request, res: Response) => {
    const receivedAt = now();
    const ip = (req.ip ?? req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
    const userAgent = String(req.get("user-agent") ?? "").slice(0, 300);

    // The lead is always written to stdout so it survives a mail outage or a misfiring spam rule.
    const record = (outcome: Outcome, extra: Record<string, unknown> = {}) =>
      logLead(JSON.stringify({ event: "lead", outcome, at: receivedAt.toISOString(), ip, userAgent, ...extra }));

    // Same-origin only. Browsers send Origin on POST; non-browser clients may omit it.
    const origin = req.get("origin")?.toLowerCase();
    if (origin && !isSameOrigin(origin, req) && !allowedOrigins.has(origin)) {
      return reply(res, 403, { ok: false, error: "Forbidden." });
    }
    // Requiring JSON also forces a CORS preflight for cross-site browsers, which we never answer.
    if (!req.is("application/json")) {
      return reply(res, 415, { ok: false, error: "Expected application/json." });
    }

    const key = rateKey(ip);
    const tooMany = (retryAfter: number, extra: Record<string, unknown>) => {
      record("rate_limited", extra);
      res.set("Retry-After", String(retryAfter));
      return reply(res, 429, { ok: false, error: "Too many requests. Please try again in a few minutes." });
    };

    const floodWait = floodLimiter.hit(key);
    if (floodWait) return tooMany(floodWait, { limit: "flood", body: truncateBody(req.body) });

    const raw = (req.body ?? {}) as Record<string, unknown>;
    if (typeof raw[HONEYPOT_FIELD] === "string" && raw[HONEYPOT_FIELD].trim() !== "") {
      // Pretend success so bots don't learn; still logged in case autofill caught a real person.
      record("spam_honeypot", { body: truncateBody(raw) });
      return reply(res, 200, { ok: true });
    }

    const parsed = leadSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = fieldErrors(parsed.error);
      record("invalid", { fields, body: truncateBody(raw) });
      return reply(res, 400, { ok: false, error: "Please check the highlighted fields.", fields });
    }
    const lead = parsed.data;
    const { [HONEYPOT_FIELD]: _hp, ...leadForLog } = lead;

    if (lead.elapsedMs < minElapsed) {
      record("spam_too_fast", { lead: leadForLog });
      return reply(res, 400, { ok: false, error: "That was quick. Please wait a moment and submit again." });
    }

    const sendWait = sendLimiter.hit(key);
    if (sendWait) return tooMany(sendWait, { limit: "send", lead: leadForLog });

    let setup: MailSetup;
    try {
      setup = getMailSetup();
    } catch (err) {
      logError(`[lead] ${safeErrorText(err)}`);
      record("config_missing", { lead: leadForLog });
      return reply(res, 500, { ok: false, error: GENERIC_FAIL });
    }

    const email = buildLeadEmail(lead, { receivedAt, ip, userAgent });
    try {
      await setup.transport.send({ from: setup.from, to: setup.to, ...email });
    } catch (err) {
      logError(`[lead] send via ${setup.transport.name} failed: ${safeErrorText(err)}`);
      record("send_failed", { lead: leadForLog });
      return reply(res, 500, { ok: false, error: GENERIC_FAIL });
    }

    record("sent", { lead: leadForLog });
    return reply(res, 200, { ok: true });
  };
}

function isSameOrigin(origin: string, req: Request): boolean {
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const candidates = [req.get("host"), req.get("x-forwarded-host")?.split(",")[0]?.trim()];
  return candidates.some((h) => h && h.toLowerCase() === host);
}

/** Name + message only: our error classes never embed credentials, and we never log request config. */
function safeErrorText(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return "unknown error";
}

function truncateBody(body: unknown): string {
  try {
    return JSON.stringify(body ?? null).slice(0, 4000);
  } catch {
    return "[unserializable]";
  }
}
