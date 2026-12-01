import crypto from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { connectDB } from "./config/db.js";
import authRoutes from "./routes/auth.js";
import meetingRoutes from "./routes/meetings.js";
import recordingRoutes from "./routes/recordings.js";
import adminRoutes from "./routes/admin.js";
import analyticsRoutes from "./routes/analytics.js";
import webhookRoutes from "./routes/webhooks.js";
import ijamboRoutes from "./routes/ijambo.js";
import ijamboAudioRoutes from "./routes/ijamboAudio.js";
import { PlatformEvent } from "./models/PlatformEvent.js";
import { runRecordingRetentionSweep } from "./lib/recordingRetention.js";

const defaultAppUrl = process.env.NODE_ENV === "production" ? "https://meet-enihakole.vercel.app" : "http://localhost:5173";
function getFrontendBaseUrl(): string {
  for (const candidate of [process.env.FRONTEND_APP_URL, process.env.APP_URL]) {
    if (!candidate?.trim()) continue;
    try {
      const url = new URL(candidate.trim());
      if (!["http:", "https:"].includes(url.protocol)) continue;
      if (["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname) && process.env.NODE_ENV === "production") continue;
      if (url.hostname.endsWith(".onrender.com")) continue;
      return url.origin;
    } catch { /* Ignore invalid values and use the next configured frontend URL. */ }
  }
  return defaultAppUrl;
}
function absoluteAppUrl(path: string): string {
  const base = getFrontendBaseUrl();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}


// Traffic metadata is written in small batches instead of one database write per request, so a crowd joining at once
// does not use up the database connections that the real requests (join, chat, presence) need.
const trafficBuffer: Array<Record<string, unknown>> = [];
let trafficTimer: NodeJS.Timeout | null = null;
function flushTrafficEvents(): void {
  trafficTimer = null;
  if (!trafficBuffer.length) return;
  const batch = trafficBuffer.splice(0, 500);
  void PlatformEvent.insertMany(batch, { ordered: false }).catch(() => undefined);
  if (trafficBuffer.length) trafficTimer = setTimeout(flushTrafficEvents, 1000);
  trafficTimer?.unref?.();
}
function queueTrafficEvent(event: Record<string, unknown>): void {
  if (trafficBuffer.length >= 5000) return; // Shed analytics, never real traffic, under extreme load.
  trafficBuffer.push(event);
  if (!trafficTimer) { trafficTimer = setTimeout(flushTrafficEvents, 3000); trafficTimer.unref?.(); }
}

export function createApp(): Express {
  const app = express();
  app.set("trust proxy", process.env.NODE_ENV === "production" ? 1 : false);

  app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", "https:", "data:"],
        imgSrc: ["'self'", "https:", "data:"],
        styleSrc: ["'self'", "'unsafe-inline'", "https:"],
        scriptSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  }));

  const origins = (process.env.FRONTEND_ORIGINS || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origins.includes(origin.replace(/\/$/, ""))) return callback(null, true);
      return callback(new Error("Origin is not allowed by CORS."));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }));
  // LiveKit webhook signatures cover the raw body, so parse this content type before JSON.
  app.use(express.raw({ type: "application/webhook+json", limit: "2mb" }));
  app.use(express.json({ limit: "16mb" }));

  // Supports both a long-running Node process and serverless Express deployments.
  // MongoDB connections are cached per warm process to avoid reconnecting on every request.
  app.use(async (req, _res, next) => {
    if (req.path === "/health") return next();
    try {
      await connectDB();
      next();
    } catch (error) {
      next(error);
    }
  });

  // Limits are counted per signed-in person (or per guest token), not per network address, so a whole congregation
  // sharing one Wi-Fi / mobile-carrier address can join together without blocking each other. Room-critical calls
  // (joining, presence, chat history, notes) are never throttled by the general limiter.
  const roomCriticalPath = /^\/meetings\/[^/]+\/(token|guest-session|participant-profile|participant-leave|notes|private-messages|private-conversations|recording\/status|recording\/consent)/;
  const clientKey = (req: Request): string => {
    const header = req.get("Authorization") || "";
    if (/^Bearer\s+\S+/i.test(header)) return `t:${crypto.createHash("sha256").update(header).digest("hex").slice(0, 32)}`;
    return `ip:${req.ip || "unknown"}`;
  };
  const API_LIMIT_PER_MINUTE = Math.max(1000, Number(process.env.API_LIMIT_PER_MINUTE) || 60000);
  const AUTH_LIMIT_PER_MINUTE = Math.max(300, Number(process.env.AUTH_LIMIT_PER_MINUTE) || 6000);
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: (req) => (/^Bearer\s+\S+/i.test(req.get("Authorization") || "") ? API_LIMIT_PER_MINUTE : API_LIMIT_PER_MINUTE * 5), // Effectively unlimited for real crowds, even from one shared Wi-Fi / carrier address; only a runaway script would ever reach it
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: clientKey,
    validate: false,
    // LiveKit webhooks are independently authenticated by their signed JWT;
    // a busy room must not exhaust the browser API quota and drop lifecycle events.
    // Reads (GET/HEAD/OPTIONS) are never throttled: many people loading the same pages at once must never see "Too many requests".
    skip: (req) => ["GET", "HEAD", "OPTIONS"].includes(req.method) || req.path.startsWith("/webhooks/") || roomCriticalPath.test(req.path) || req.path === "/auth/session-heartbeat",
    handler: (_req, res) => {
      res.setHeader("Retry-After", "2");
      res.status(429).json({ error: "The server is busy for a moment. Please try again." });
    },
  });
  const authLimiter = rateLimit({
    // Many people sign in at the same moment, often from one shared Wi-Fi / carrier address, so this is a very high
    // safety ceiling per address rather than a small cap. Google verifies every credential, so abuse is not a risk here.
    windowMs: 60 * 1000,
    limit: AUTH_LIMIT_PER_MINUTE,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: false,
    handler: (_req, res) => {
      res.setHeader("Retry-After", "1");
      res.status(429).json({ error: "The server is busy for a moment. Please try again." });
    },
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", service: "MEET ENIHAKOLE API", timestamp: new Date().toISOString() });
  });

  // Backward compatibility for old Render share links: send visitors to the SPA on Vercel.
  app.get("/share/:slug", (req, res) => {
    res.redirect(302, absoluteAppUrl(`/share/${encodeURIComponent(req.params.slug)}`));
  });

  // Persist actual API traffic metadata. Do not store query strings, payloads, cookies, IPs, or credentials.
  app.use("/api", (req, res, next) => {
    const started = Date.now();
    res.on("finish", () => {
      if (req.path === "/webhooks/livekit") return;
      const requestPath = (req.path || "/").split("?")[0] ?? "/";
      queueTrafficEvent({ category: "traffic", action: "api_request", path: requestPath.slice(0, 300), method: req.method, statusCode: res.statusCode, durationMs: Date.now() - started });
    });
    next();
  });

  // Request limits are off by default so crowds are never refused. Set RATE_LIMITS_ENABLED=true to switch the (very high) safety ceilings back on.
  if (process.env.RATE_LIMITS_ENABLED === "true") {
    app.use("/api", apiLimiter);
    app.use("/api/auth", authLimiter);
  }

  // Optional external scheduler endpoint. Use a long random secret in Render
  // and send it as a Bearer token; never put it in the URL/query string.
  app.post("/api/maintenance/recording-retention", async (req: Request, res: Response) => {
    const expected = process.env.RECORDING_RETENTION_CRON_SECRET?.trim() || "";
    const supplied = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(supplied);
    if (!expected || expectedBytes.length !== suppliedBytes.length || !crypto.timingSafeEqual(expectedBytes, suppliedBytes)) {
      return res.status(401).json({ error: "Unauthorized maintenance request." });
    }
    try {
      await runRecordingRetentionSweep();
      return res.json({ success: true, completedAt: new Date().toISOString() });
    } catch (error) {
      console.error("[recording-retention] external sweep failed", error instanceof Error ? error.message : error);
      return res.status(503).json({ error: "Recording retention cleanup did not complete." });
    }
  });
  app.use("/api/webhooks", webhookRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/analytics", analyticsRoutes);
  app.use("/api/recordings", recordingRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/meetings", meetingRoutes);
  app.use("/api/ijambo-audio", ijamboAudioRoutes);
  app.use("/api/ijambo", ijamboRoutes);

  app.use((_req, res) => res.status(404).json({ error: "Route not found." }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (error.message.includes("CORS")) {
      res.status(403).json({ error: "This website is not allowed to access the API." });
      return;
    }
    console.error("[api] unhandled error", error);
    res.status(500).json({ error: "An unexpected server error occurred." });
  });
  return app;
}
