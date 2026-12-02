// Shared between the browser and the /api/lead route. No runtime deps so the client bundle stays small.

export const LEAD_FORMS = {
  "leak-audit": "Leak Audit request",
  "law-firm-review": "Law firm readiness review",
  "texas-leak-checklist": "Texas Leak Checklist",
  "jobber-guide": "Jobber vs Housecall Pro vs ServiceTitan guide",
  "quickbooks-sync": "QuickBooks Sync Review",
  booking: "Booking request",
  other: "Website contact",
} as const;

export type LeadFormId = keyof typeof LEAD_FORMS;
export const LEAD_FORM_IDS = Object.keys(LEAD_FORMS) as [LeadFormId, ...LeadFormId[]];

/** Hidden anti-spam field names. The honeypot name is deliberately not something autofill recognizes. */
export const HONEYPOT_FIELD = "hp_extra";

export const LEAD_LIMITS = {
  name: 100,
  company: 150,
  email: 254,
  phone: 40,
  segment: 100,
  segmentLabel: 40,
  state: 60,
  request: 200,
  message: 2000,
  pageUrl: 500,
} as const;

/** Body the browser POSTs to /api/lead. */
export interface LeadPayload {
  form: LeadFormId;
  name: string;
  company: string;
  email: string;
  phone?: string;
  /** Trade (contractors) or firm size (law firms). */
  segment?: string;
  segmentLabel?: string;
  state?: string;
  /** Human label of what they asked for, e.g. the guide title. */
  request?: string;
  message?: string;
  pageUrl?: string;
  /** Milliseconds between the form mounting and submit (client clock only, so no skew issues). */
  elapsedMs: number;
  [HONEYPOT_FIELD]?: string;
}

export type LeadResponse =
  | { ok: true }
  | { ok: false; error: string; fields?: Partial<Record<keyof LeadPayload, string>> };
