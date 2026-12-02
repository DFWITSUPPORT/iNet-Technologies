import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { missingLeadEnv } from "./lead/transport";

/** Small bodies only: the largest legit lead is a few KB. */
export const BODY_LIMIT = "16kb";

export function bodyParsers(): RequestHandler[] {
  return [express.json({ limit: BODY_LIMIT }), express.urlencoded({ extended: false, limit: BODY_LIMIT })];
}

/**
 * Number of reverse-proxy hops to trust for req.ip. Anything that isn't a small non-negative
 * integer falls back to 1 (Replit's single front proxy). Never `true`: that trusts spoofed XFF.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  if (raw === undefined || !/^\d{1,2}$/.test(raw.trim())) return 1;
  return Number(raw.trim());
}

/** Never echoes err.message to clients (body-parser messages include parser internals). */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  const status = Number(err?.status || err?.statusCode) || 500;
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  console.error(
    `[error] ${req.method} ${req.path} -> ${safeStatus}: ${err?.type ?? err?.name ?? "Error"}: ${String(err?.message ?? "").slice(0, 200)}`,
  );
  if (res.headersSent) return next(err);
  const error = safeStatus < 500 ? "Bad request." : "Something went wrong.";
  if (req.path.startsWith("/api")) return res.status(safeStatus).json({ ok: false, error });
  return res.status(safeStatus).json({ message: error });
};

/** Boot-time warning naming (never printing) any missing lead-mail env vars. */
export function warnMissingLeadEnv(env: Record<string, string | undefined>, warn = console.warn): void {
  const missing = missingLeadEnv(env);
  if (missing.length) {
    warn(`[lead] /api/lead cannot send email until these env vars are set: ${missing.join(", ")}`);
  }
}
