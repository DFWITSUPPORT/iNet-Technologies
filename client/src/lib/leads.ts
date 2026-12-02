import { SITE } from "./site";
import { HONEYPOT_FIELD, type LeadFormId, type LeadPayload, type LeadResponse } from "@shared/leads";

export interface LeadRequest {
  form: LeadFormId;
  name: string;
  company: string;
  email: string;
  phone?: string;
  trade: string;
  /** Label for the segment field ("Trade" for contractors, "Firm size" for law firms). */
  tradeLabel?: string;
  state: string;
  /** What they asked for, e.g. the lead magnet title or "Leak Audit request". */
  request: string;
  /** Reply keyword (checklist / compare / sync / audit). Used in the mailto fallback subject. */
  keyword: string;
  message?: string;
}

/** Fallback when the API is down: open the visitor's mail app with the request prefilled. */
export function buildLeadMailto(lead: LeadRequest): string {
  const subject = `${lead.keyword}: ${lead.request} (${lead.company})`;
  const body = [
    `Request: ${lead.request}`,
    "",
    `Name: ${lead.name}`,
    `Company: ${lead.company}`,
    `Email: ${lead.email}`,
    ...(lead.phone ? [`Phone: ${lead.phone}`] : []),
    `${lead.tradeLabel ?? "Trade"}: ${lead.trade}`,
    `State: ${lead.state}`,
    ...(lead.message ? ["", lead.message] : []),
  ].join("\r\n"); // RFC 6068: mailto bodies use CRLF line breaks
  return `mailto:${SITE.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export type SubmitResult = LeadResponse;

/** POSTs to the same-origin /api/lead endpoint. Never throws; network errors come back as ok:false. */
export async function submitLead(
  lead: LeadRequest,
  antiSpam: { elapsedMs: number; honeypot: string },
): Promise<SubmitResult> {
  const payload: LeadPayload = {
    form: lead.form,
    name: lead.name,
    company: lead.company,
    email: lead.email,
    phone: lead.phone || undefined,
    segment: lead.trade,
    segmentLabel: lead.tradeLabel,
    state: lead.state,
    request: lead.request,
    message: lead.message || undefined,
    pageUrl: window.location.href.slice(0, 500),
    elapsedMs: Math.round(antiSpam.elapsedMs),
    [HONEYPOT_FIELD]: antiSpam.honeypot,
  };

  try {
    const res = await fetch("/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => null)) as LeadResponse | null;
    if (res.ok && data?.ok) return { ok: true };
    if (data && !data.ok && data.error) return data;
    return { ok: false, error: "We couldn't send your request right now." };
  } catch {
    return { ok: false, error: "We couldn't reach the server." };
  }
}
