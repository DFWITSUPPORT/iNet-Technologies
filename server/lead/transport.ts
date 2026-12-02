/**
 * Pluggable mail transport. Mailgun's HTTP API via fetch is the only built-in one; nodemailer isn't
 * a dependency, so SMTP would be a new MailTransport implementation plus that package.
 */
export interface OutgoingMail {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  readonly name: string;
  send(mail: OutgoingMail): Promise<void>;
}

/** Missing configuration. The message lists env var NAMES only, never values. */
export class MailConfigError extends Error {
  constructor(public readonly missing: string[]) {
    super(`Mail transport not configured; missing env: ${missing.join(", ")}`);
    this.name = "MailConfigError";
  }
}

/** Send failure. Carries the HTTP status and a trimmed provider response, never credentials. */
export class MailSendError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "MailSendError";
  }
}

export interface MailgunConfig {
  apiKey: string;
  domain: string;
  region: "us" | "eu";
  timeoutMs?: number;
}

export function createMailgunTransport(cfg: MailgunConfig, fetchImpl: typeof fetch = fetch): MailTransport {
  const host = cfg.region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net";
  const url = `${host}/v3/${encodeURIComponent(cfg.domain)}/messages`;
  const auth = `Basic ${Buffer.from(`api:${cfg.apiKey}`).toString("base64")}`;

  return {
    name: "mailgun",
    async send(mail) {
      const body = new URLSearchParams({
        from: mail.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        "h:Reply-To": mail.replyTo,
      });
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { Authorization: auth },
          body,
          signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000),
        });
      } catch (err) {
        throw new MailSendError(`Mailgun request failed: ${(err as Error).name}: ${(err as Error).message}`);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new MailSendError(`Mailgun responded ${res.status}: ${detail}`, res.status);
      }
    },
  };
}

/** Reads MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_REGION, LEAD_FROM_EMAIL, LEAD_TO_EMAIL. */
export type LeadMailEnv = Record<string, string | undefined>;

const REQUIRED_ENV = ["MAILGUN_API_KEY", "MAILGUN_DOMAIN", "LEAD_FROM_EMAIL", "LEAD_TO_EMAIL"] as const;

/** Names (never values) of missing or invalid lead-mail env vars. */
export function missingLeadEnv(env: LeadMailEnv): string[] {
  const missing: string[] = REQUIRED_ENV.filter((k) => !env[k]?.trim());
  const region = (env.MAILGUN_REGION?.trim() || "us").toLowerCase();
  if (region !== "us" && region !== "eu") missing.push("MAILGUN_REGION (must be us or eu)");
  return missing;
}

/** Resolve transport + addresses from env. Throws MailConfigError (names only) if incomplete. */
export function mailSetupFromEnv(env: LeadMailEnv): { transport: MailTransport; from: string; to: string } {
  const missing = missingLeadEnv(env);
  if (missing.length) throw new MailConfigError(missing);

  return {
    transport: createMailgunTransport({
      apiKey: env.MAILGUN_API_KEY!.trim(),
      domain: env.MAILGUN_DOMAIN!.trim(),
      region: (env.MAILGUN_REGION?.trim() || "us").toLowerCase() as "us" | "eu",
    }),
    from: env.LEAD_FROM_EMAIL!.trim(),
    to: env.LEAD_TO_EMAIL!.trim(),
  };
}
