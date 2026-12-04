import "dotenv/config";
import { serve } from "@hono/node-server";
import { auth, pool, record } from "./auth.js";
import { internalRoutes } from "./internal.js";
import { Hono } from "hono";
import { cors } from "hono/cors";

const app = new Hono();
app.use("/api/auth/*", cors({
  origin: process.env.WEB_BASE_URL ?? "http://localhost:5173",
  allowHeaders: ["Content-Type", "Authorization"],
  allowMethods: ["GET", "POST", "OPTIONS"],
  exposeHeaders: ["Content-Length", "Set-Cookie"],
  credentials: true,
}));
app.on(["GET", "POST"], "/api/auth/*", (context) => auth.handler(context.req.raw));
app.route("/internal", internalRoutes(auth, record, pool));
app.get("/health/live", (context) => context.json({ status: "ok" }));

// Say at start what would otherwise only show up as a missing e-mail later.
if ((process.env.AUTH_INTERNAL_TOKEN ?? "").length < 32) console.warn("[auth] AUTH_INTERNAL_TOKEN is missing or shorter than 32 characters: the ERP cannot create users, send invitations or suspend sign-ins.");
if (!process.env.RESEND_SMTP_PASSWORD) console.warn("[auth] RESEND_SMTP_PASSWORD is not set: no e-mail (invitations, password resets, verification) can be sent.");

const port = Number(process.env.PORT ?? 3001);
serve({ fetch: app.fetch, port }, () => console.info(`heyyERP auth listening on ${port} (build ${(process.env.RAILWAY_GIT_COMMIT_SHA ?? "local").slice(0, 7)}, mail ${process.env.RESEND_SMTP_PASSWORD ? "set" : "NOT set"}, internal token ${(process.env.AUTH_INTERNAL_TOKEN ?? "").length >= 32 ? "set" : "NOT set"})`));
