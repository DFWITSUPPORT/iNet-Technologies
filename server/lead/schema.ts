import { z } from "zod";
import { HONEYPOT_FIELD, LEAD_FORM_IDS, LEAD_LIMITS as L } from "../../shared/leads";

// Single-line fields: no control characters (blocks header-injection tricks in the subject line).
const CONTROL = /[\u0000-\u001f\u007f]/;
// Spam bots love putting links in the name field.
const LINKISH = /(https?:|www\.|:\/\/|\b[a-z0-9-]+\.(com|net|org|io|ru|cn|xyz|info|biz|top|site|online|club|link)\b)/i;
// Linear: the extension group must start with x/ext, which the leading class can't consume.
export const PHONE_RE = /^[0-9+().\-\s]*(?:(?:x|ext\.?)\s*\d+)?$/i;

const tooLong = (max: number) => `Keep this under ${max} characters.`;

/**
 * Length is checked on the raw string FIRST; zod's pipe stops when that stage fails, so the
 * regex refinements below never see oversized input.
 */
const capped = (max: number) => z.string().max(max, tooLong(max));

const line = (max: number) =>
  capped(max).pipe(
    z
      .string()
      .trim()
      .refine((v) => !CONTROL.test(v), "Contains invalid characters."),
  );

const required = (max: number, msg: string) => line(max).pipe(z.string().min(1, msg));

export const leadSchema = z.object({
  form: z.enum(LEAD_FORM_IDS),
  name: required(L.name, "Name is required.").pipe(
    z.string().refine((v) => !LINKISH.test(v), "Links aren't allowed in the name."),
  ),
  company: required(L.company, "Company is required."),
  email: line(L.email).pipe(z.string().email("Enter a valid email address.")),
  phone: line(L.phone)
    .pipe(z.string().refine((v) => !v || PHONE_RE.test(v), "Enter a valid phone number."))
    .optional(),
  segment: line(L.segment).optional(),
  segmentLabel: line(L.segmentLabel).optional(),
  state: line(L.state).optional(),
  request: line(L.request).optional(),
  message: capped(L.message).pipe(z.string().trim()).optional(),
  pageUrl: line(L.pageUrl).optional(),
  elapsedMs: z.number().finite().nonnegative(),
  [HONEYPOT_FIELD]: capped(500).optional(),
});

export type Lead = z.infer<typeof leadSchema>;

/** Flatten zod issues to { field: firstMessage } for the client. */
export function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}
