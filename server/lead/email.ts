import { LEAD_FORMS } from "../../shared/leads";
import type { Lead } from "./schema";

export interface LeadMeta {
  receivedAt: Date;
  ip: string;
  userAgent: string;
}

export interface LeadEmail {
  subject: string;
  text: string;
  html: string;
  replyTo: string;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

export function formatChicago(d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    dateStyle: "medium",
    timeStyle: "long",
  }).format(d);
}

export function buildLeadEmail(lead: Lead, meta: LeadMeta): LeadEmail {
  const formLabel = LEAD_FORMS[lead.form];
  const rows: [string, string][] = [
    ["Form", `${formLabel} (${lead.form})`],
    ["Request", lead.request ?? ""],
    ["Name", lead.name],
    ["Company", lead.company],
    ["Email", lead.email],
    ["Phone", lead.phone ?? ""],
    [lead.segmentLabel || "Trade / firm size", lead.segment ?? ""],
    ["State", lead.state ?? ""],
    ["Message", lead.message ?? ""],
    ["Page", lead.pageUrl ?? ""],
    ["Received", formatChicago(meta.receivedAt)],
    ["IP", meta.ip],
    ["User agent", meta.userAgent],
  ];

  const text = [
    `New website lead: ${formLabel}`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v || "-"}`),
    "",
    "Reply to this email to answer the lead directly.",
  ].join("\n");

  const cell = "padding:6px 12px;border-bottom:1px solid #e5e7eb;vertical-align:top;text-align:left";
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#111827">
<h2 style="margin:0 0 12px">New website lead: ${escapeHtml(formLabel)}</h2>
<table style="border-collapse:collapse">
${rows
  .map(
    ([k, v]) =>
      `<tr><th style="${cell};color:#6b7280;font-weight:600;white-space:nowrap">${escapeHtml(k)}</th><td style="${cell};white-space:pre-wrap">${v ? escapeHtml(v) : "&ndash;"}</td></tr>`,
  )
  .join("\n")}
</table>
<p style="color:#6b7280;margin-top:16px">Reply to this email to answer the lead directly.</p>
</body></html>`;

  return {
    subject: `New website lead: ${formLabel} – ${lead.company}`,
    text,
    html,
    replyTo: lead.email,
  };
}
