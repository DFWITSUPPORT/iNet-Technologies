import { z } from "zod";
import { HONEYPOT_FIELD, LEAD_FORM_IDS, LEAD_LIMITS as L } from "../../shared/leads";

// Single-line fields: no control characters (blocks header-injection tricks in the subject line).
const CONTROL = /[\u0000-\u001f\u007f]/;
// Spam bots love putting links in the name field.
const LINKISH = /(https?:|www\.|:\/\/|\b[a-z0-9-]+\.(com|net|org|io|ru|cn|xyz|info|biz|top|site|online|club|link)\b)/i;

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${max} characters.`)
    .refine((v) => !CONTROL.test(v), "Contains invalid characters.");

const optionalLine = (max: number) => line(max).optional();

export const leadSchema = z.object({
  form: z.enum(LEAD_FORM_IDS),
  name: line(L.name)
    .pipe(z.string().min(1, "Name is required."))
    .refine((v) => !LINKISH.test(v), "Links aren't allowed in the name."),
  company: line(L.company).pipe(z.string().min(1, "Company is required.")),
  email: line(L.email).pipe(z.string().email("Enter a valid email address.")),
  phone: optionalLine(L.phone).refine(
    (v) => !v || /^[0-9+().\-\s]*(\s*(x|ext\.?)\s*\d+)?$/i.test(v),
    "Enter a valid phone number.",
  ),
  segment: optionalLine(L.segment),
  segmentLabel: optionalLine(L.segmentLabel),
  state: optionalLine(L.state),
  request: optionalLine(L.request),
  message: z.string().trim().max(L.message, `Keep this under ${L.message} characters.`).optional(),
  pageUrl: optionalLine(L.pageUrl),
  elapsedMs: z.number().finite().nonnegative(),
  [HONEYPOT_FIELD]: z.string().max(500).optional(),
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
