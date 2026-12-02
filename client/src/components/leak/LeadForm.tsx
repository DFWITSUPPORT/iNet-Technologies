import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, CheckCircle2, Copy, Loader2, Mail } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SITE, STATES, TRADES } from "@/lib/site";
import { buildLeadMailto, submitLead, type LeadRequest } from "@/lib/leads";
import { HONEYPOT_FIELD, type LeadFormId } from "@shared/leads";

interface LeadFormProps {
  /** Which form this is, for the lead email and inbox filtering. */
  form: LeadFormId;
  /** Shown on the button and used in the email subject. */
  request: string;
  keyword: string;
  buttonLabel: string;
  /** Segment dropdown; defaults to contractor trades. */
  segment?: { label: string; options: readonly string[] };
}

const DEFAULT_SEGMENT = { label: "Trade", options: [...TRADES, "Other"] } as const;

const selectClass =
  "flex h-11 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function CopyEmail({ keyword }: { keyword: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(SITE.email);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked (non-HTTPS or permissions): the address is still selectable text.
    }
  }, []);

  return (
    <div className="rounded-xl border border-white/10 bg-background/60 p-4 text-sm">
      <p className="text-muted-foreground mb-2">
        Prefer plain email? Send the word{" "}
        <strong className="text-foreground">"{keyword}"</strong> to:
      </p>
      <div className="flex items-center gap-2">
        <code className="select-all font-mono text-foreground bg-card px-2 py-1 rounded break-all">
          {SITE.email}
        </code>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-md border border-white/10 hover:bg-white/5 text-xs font-medium cursor-pointer"
          aria-label={`Copy ${SITE.email}`}
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

type Status =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success" }
  | { kind: "error"; message: string; fields?: Record<string, string>; mailto: string };

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  company: "Company",
  email: "Work email",
  segment: "Trade",
  state: "State",
  phone: "Phone",
  message: "Message",
};

export default function LeadForm({ form, request, keyword, buttonLabel, segment = DEFAULT_SEGMENT }: LeadFormProps) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  // Set on mount, not at render: the HTML is prerendered at build time. Until then the submit
  // button stays disabled, so a pre-hydration submit can't send the fields anywhere.
  const mountedAt = useRef(0);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    mountedAt.current = Date.now();
    setReady(true);
  }, []);

  const onSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const get = (k: string) => String(f.get(k) ?? "").trim();
      const lead: LeadRequest = {
        form,
        name: get("name"),
        company: get("company"),
        email: get("email"),
        trade: get("trade"),
        tradeLabel: segment.label,
        state: get("state"),
        request,
        keyword,
      };
      setStatus({ kind: "submitting" });
      const result = await submitLead(lead, {
        elapsedMs: Date.now() - mountedAt.current,
        honeypot: String(f.get(HONEYPOT_FIELD) ?? ""),
      });
      if (result.ok) {
        setStatus({ kind: "success" });
      } else {
        setStatus({
          kind: "error",
          message: result.error,
          fields: result.fields as Record<string, string> | undefined,
          mailto: buildLeadMailto(lead),
        });
      }
    },
    [form, request, keyword, segment.label],
  );

  if (status.kind === "success") {
    return (
      <div className="space-y-4">
        <div role="status" className="rounded-xl border border-accent/30 bg-accent/10 p-6 text-center">
          <CheckCircle2 className="w-8 h-8 text-accent mx-auto mb-3" aria-hidden />
          <p className="font-semibold text-foreground mb-1">Got it. Your request is in.</p>
          <p className="text-sm text-muted-foreground">
            A person will reply to the email address you gave us.
          </p>
        </div>
      </div>
    );
  }

  const submitting = status.kind === "submitting";
  const fieldLabel = (k: string) => (k === "segment" ? segment.label : FIELD_LABELS[k] ?? k);
  const errors = status.kind === "error" ? status.fields ?? {} : {};
  const errorId = (k: string) => `lf-err-${k}`;
  // Wires a field to its server error message for screen readers.
  const a11y = (k: string) =>
    errors[k] ? { "aria-invalid": true as const, "aria-describedby": errorId(k) } : {};

  return (
    <div className="space-y-4">
      <form
        method="post"
        onSubmit={onSubmit}
        className="grid gap-4 sm:grid-cols-2"
        aria-label={request}
        aria-busy={submitting}
      >
        {/* Anti-spam: invisible to people and screen readers, skipped by keyboard. Not display:none, which some bots detect. */}
        <div aria-hidden="true" className="absolute -left-[10000px] top-auto w-px h-px overflow-hidden">
          <label htmlFor={`lf-${HONEYPOT_FIELD}`}>Leave this field empty</label>
          <input id={`lf-${HONEYPOT_FIELD}`} name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lf-name">Name</Label>
          <Input id="lf-name" name="name" required autoComplete="name" className="h-11" {...a11y("name")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lf-company">Company</Label>
          <Input id="lf-company" name="company" required autoComplete="organization" className="h-11" {...a11y("company")} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="lf-email">Work email</Label>
          <Input id="lf-email" name="email" type="email" required autoComplete="email" className="h-11" {...a11y("email")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lf-trade">{segment.label}</Label>
          <select id="lf-trade" name="trade" required defaultValue="" className={selectClass} {...a11y("segment")}>
            <option value="" disabled>
              Select…
            </option>
            {segment.options.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lf-state">State</Label>
          <select id="lf-state" name="state" required defaultValue="" className={selectClass} {...a11y("state")}>
            <option value="" disabled>
              Select…
            </option>
            {STATES.map((s) => (
              <option key={s.code} value={s.name}>
                {s.name}
              </option>
            ))}
            <option>Other</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={!ready || submitting}
          className="sm:col-span-2 h-12 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 disabled:cursor-wait"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Mail className="w-4 h-4" aria-hidden />}
          {submitting ? "Sending…" : buttonLabel}
        </button>
        <p className="sm:col-span-2 text-xs text-muted-foreground">
          A person replies, not a drip sequence. No list, no spam.
        </p>
      </form>
      {status.kind === "error" && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm space-y-2">
          <p className="font-semibold text-foreground">{status.message}</p>
          {status.fields && Object.keys(status.fields).length > 0 && (
            <ul className="list-disc pl-5 text-muted-foreground">
              {Object.entries(status.fields).map(([k, msg]) => (
                <li key={k} id={errorId(k)}>
                  {fieldLabel(k)}: {msg}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">
            You can also{" "}
            <a href={status.mailto} className="text-foreground underline underline-offset-2">
              send it from your email app
            </a>{" "}
            with everything filled in, or use the address below.
          </p>
        </div>
      )}
      <CopyEmail keyword={keyword} />
    </div>
  );
}
