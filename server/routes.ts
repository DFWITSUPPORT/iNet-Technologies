import type { Express } from "express";
import { type Server } from "http";
import { createLeadHandler } from "./lead/handler";

// Registered before the static/Vite handlers in index.ts, so /api/* never falls through to 404.html.
export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  app.post("/api/lead", createLeadHandler());
  app.all("/api/lead", (_req, res) => {
    res.set("Allow", "POST").status(405).json({ ok: false, error: "Method not allowed." });
  });
  app.all("/api/{*path}", (_req, res) => {
    res.status(404).json({ ok: false, error: "Not found." });
  });

  return httpServer;
}
