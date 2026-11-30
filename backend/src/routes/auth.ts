import { Router } from "express";
import rateLimit from "express-rate-limit";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { User } from "../models/User.js";
import { isAllowlistedSystemAdminEmail, optionalAuth, requireAuth, requireRegisteredAuth, signAccessToken } from "../middleware/auth.js";
import { UserSession } from "../models/UserSession.js";
import { PlatformEvent } from "../models/PlatformEvent.js";
import { EmailVerification } from "../models/EmailVerification.js";
import crypto from "node:crypto";
import { appBaseUrl, sendEmail, signInLinkEmail, welcomeBackEmail, welcomeEmail } from "../lib/authEmail.js";

const router = Router();
// Email verification is independently rate-limited even when the optional
// global API limits are disabled for large choir gatherings.
const emailLinkPollLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: "Too many checks. Please try again shortly." }),
});
const emailCodeRequestLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 8,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: "Too many sign-in link requests. Please try again later." }),
});
const emailCodeVerifyLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: "Too many verification attempts. Please try again later." }),
});
const googleSchema = z.object({ credential: z.string().min(20).max(4096) });

const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(80).regex(/^[^<>\u0000-\u001f]+$/),
});
const profilePictureSchema = z.object({ dataUrl: z.string().max(12 * 1024 * 1024).regex(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/i) });
let googleClient: OAuth2Client | null = null;

const linkRequestSchema = z.object({
  email: z.string().trim().email().max(254),
  fullName: z.string().trim().min(2).max(80).regex(/^[^<>\u0000-\u001f]+$/).optional(),
  pollSecret: z.string().regex(/^[a-f0-9]{32,64}$/).optional(),
});
const linkVerifySchema = z.object({ token: z.string().trim().regex(/^[a-f0-9]{64}$/) });
const linkPollSchema = z.object({ email: z.string().trim().email().max(254), pollSecret: z.string().regex(/^[a-f0-9]{32,64}$/) });
function authSecret(): string {
  const secret = process.env.EMAIL_CODE_SECRET?.trim() || process.env.JWT_SECRET?.trim() || "";
  if (secret.length < 32) throw new Error("EMAIL_CODE_SECRET or a 32-character JWT_SECRET must be configured.");
  return secret;
}
// Sign-in link tokens and the originating device's poll secret are stored only as keyed hashes.
const linkDigest = (kind: "link" | "poll", value: string) => crypto.createHmac("sha256", authSecret()).update(`${kind}:${value}`).digest("hex");
const LINK_LIFETIME_MS = 15 * 60_000;
function signInLinkUrl(token: string): string {
  const base = appBaseUrl();
  if (!base) throw new Error("Email sign-in is not configured. Add FRONTEND_APP_URL to the backend environment.");
  return `${base}/auth/verify#token=${token}`;
}
const firstNameOf = (displayName: string) => String(displayName || "").trim().split(/\s+/)[0] || "";
// Welcome / welcome-back emails are a courtesy: they never block or fail a login.
function sendCourtesyEmail(email: string, message: { subject: string; html: string; text: string }) {
  void sendEmail(email, message).catch((error) => console.error("[auth/email] courtesy email failed", error instanceof Error ? error.message : error));
}
// Signed-in users stay signed in until they log out themselves: sessions and tokens last ten years.
const SESSION_LIFETIME_MS = 3650 * 24 * 60 * 60_000;
const ticketHash = (ticket: string) => crypto.createHash("sha256").update(ticket).digest("hex");
async function issueEmailSession(user: any, req: any) {
  const profile = publicUser(user);
  const sessionId = crypto.randomUUID();
  await UserSession.create({ sessionId, user: user._id, expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS), userAgent: String(req.headers["user-agent"] || "").slice(0, 300) });
  const token = signAccessToken({ userId: profile.id, email: profile.email, displayName: profile.displayName, picture: profile.picture, platformRole: user.platformRole === "system_admin" ? "system_admin" : "member", sessionId }, sessionId);
  return { token, user: profile };
}


function publicUser(user: { _id: unknown; displayName: string; email: string; picture?: string | null; platformRole?: string; canCreateMeetings?: boolean }) {
  const isAdmin = user.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(user.email);
  return { id: String(user._id), displayName: user.displayName, email: user.email, picture: user.picture || "", isAdmin, canCreateMeetings: Boolean(user.canCreateMeetings || isAdmin) };
}

function systemAdminEmails(): Set<string> { return new Set((process.env.SYSTEM_ADMIN_EMAILS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)); }

function safePicture(value: unknown): string {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || value.length > 600) return "";
    // Google serves avatars at the size in the URL suffix (=s96-c by default); request a large copy so photos look sharp on big screens.
    if (/^lh\d*\.googleusercontent\.com$/i.test(url.hostname)) {
      const sized = url.toString().replace(/=[sw]\d+(-[a-z0-9-]+)?$/i, "=s400-c");
      return sized.length <= 600 ? sized : url.toString();
    }
    return url.toString();
  } catch { return ""; }
}


router.post("/register/request-link", emailCodeRequestLimiter, async (req, res) => {
  const parsed = linkRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });
  const email = parsed.data.email.toLowerCase();
  try {
    const existing = await User.findOne({ email }).select("accountStatus displayName").lean();
    if (existing?.accountStatus === "suspended") return res.status(403).json({ error: "This account has been suspended. Contact the platform administrator." });
    const fullName = String(existing?.displayName || parsed.data.fullName || "").replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!existing && fullName.length < 2) return res.status(400).json({ error: "Enter your full name to create your account." });
    const greetingName = firstNameOf(fullName) || "there";
    const recent = await EmailVerification.findOne({ email }).select("sentAt").lean();
    if (recent?.sentAt && Date.now() - new Date(recent.sentAt).getTime() < 30_000) return res.status(429).json({ error: "A link was sent recently. Check your inbox before requesting another." });
    const token = crypto.randomBytes(32).toString("hex");
    const url = signInLinkUrl(token);
    const $set: Record<string, unknown> = { email, codeHash: linkDigest("link", token), displayName: fullName, expiresAt: new Date(Date.now() + LINK_LIFETIME_MS), attempts: 0, sentAt: new Date() };
    const $unset: Record<string, ""> = { ticketHash: "", verifiedAt: "", approvedAt: "", linkUsedAt: "" };
    if (parsed.data.pollSecret) $set.pollHash = linkDigest("poll", parsed.data.pollSecret); else $unset.pollHash = "";
    await EmailVerification.findOneAndUpdate({ email }, { $set, $unset }, { upsert: true, new: true, setDefaultsOnInsert: true });
    await sendEmail(email, signInLinkEmail({ firstName: greetingName, url, existingAccount: Boolean(existing) }));
    return res.json({ success: true, isNewUser: !existing, expiresInSeconds: LINK_LIFETIME_MS / 1000, message: "A sign-in link has been sent to your email." });
  } catch (error) {
    console.error("[auth/register/request-link] failed", error instanceof Error ? error.message : error);
    return res.status(503).json({ error: error instanceof Error ? error.message : "Could not send your sign-in link. Please try again." });
  }
});

// Called by the page the email link opens. Existing accounts are signed in at once; new emails get a one-time ticket to finish their profile.
router.post("/register/verify-link", emailCodeVerifyLimiter, async (req, res) => {
  const parsed = linkVerifySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "This sign-in link is not valid. Request a new one." });
  try {
    const challenge = await EmailVerification.findOne({ codeHash: linkDigest("link", parsed.data.token), expiresAt: { $gt: new Date() } });
    if (!challenge || challenge.linkUsedAt) return res.status(400).json({ error: "This sign-in link expired or was already used. Request a new one." });
    const email = challenge.email.toLowerCase();
    let user = await User.findOne({ email });
    if (user?.accountStatus === "suspended") return res.status(403).json({ error: "This account has been suspended. Contact the platform administrator." });
    let isNewUser = false;
    challenge.linkUsedAt = new Date();
    if (!user) {
      const displayName = String(challenge.displayName || "").replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      if (displayName.length >= 2) {
        // Create the account as part of link activation, so the user can go straight to the workspace.
        user = await User.findOneAndUpdate(
          { email },
          { $setOnInsert: { email, displayName, picture: "", platformRole: systemAdminEmails().has(email) ? "system_admin" : "member" } },
          { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true },
        );
        isNewUser = true;
      } else {
        const ticket = crypto.randomBytes(32).toString("hex");
        challenge.ticketHash = ticketHash(ticket);
        challenge.verifiedAt = new Date();
        challenge.expiresAt = new Date(Date.now() + 20 * 60_000);
        await challenge.save();
        return res.json({ needsProfile: true, ticket, email });
      }
    }
    if (!user) return res.status(500).json({ error: "Could not finish creating your account. Please try again." });
    await finishChallenge(challenge);
    const result = await issueEmailSession(user, req);
    void PlatformEvent.create({ category: "auth", action: isNewUser ? "email_account_created" : "email_link_login", actorId: result.user.id, actorName: result.user.displayName, path: "/api/auth/register/verify-link" }).catch(() => undefined);
    sendCourtesyEmail(email, isNewUser ? welcomeEmail({ firstName: firstNameOf(result.user.displayName) }) : welcomeBackEmail({ firstName: firstNameOf(result.user.displayName) }));
    return res.json({ ...result, isNewUser, email });
  } catch (error) {
    console.error("[auth/register/verify-link] failed", error instanceof Error ? error.message : error);
    return res.status(500).json({ error: "Could not verify your sign-in link. Please try again." });
  }
});

// The device that asked for the link polls here: once the link has been opened (maybe in another browser), it is signed in too.
router.post("/register/link-status", emailLinkPollLimiter, async (req, res) => {
  const parsed = linkPollSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid request." });
  const email = parsed.data.email.toLowerCase();
  try {
    const challenge = await EmailVerification.findOne({ email, expiresAt: { $gt: new Date() } });
    const stored = challenge?.pollHash ? Buffer.from(challenge.pollHash, "hex") : null;
    const supplied = Buffer.from(linkDigest("poll", parsed.data.pollSecret), "hex");
    if (!challenge || !stored || stored.length !== supplied.length || !crypto.timingSafeEqual(stored, supplied)) return res.json({ status: "waiting" });
    if (!challenge.approvedAt) return res.json({ status: "waiting" });
    const user = await User.findOne({ email });
    if (!user || user.accountStatus === "suspended") return res.json({ status: "waiting" });
    await EmailVerification.deleteOne({ _id: challenge._id });
    const result = await issueEmailSession(user, req);
    return res.json({ status: "approved", ...result });
  } catch (error) {
    console.error("[auth/register/link-status] failed", error instanceof Error ? error.message : error);
    return res.json({ status: "waiting" });
  }
});

// Keep a verified challenge briefly when another device is waiting for it; otherwise remove it.
async function finishChallenge(challenge: any) {
  if (challenge.pollHash) {
    challenge.approvedAt = new Date();
    challenge.ticketHash = undefined;
    challenge.expiresAt = new Date(Date.now() + 10 * 60_000);
    await challenge.save();
  } else await EmailVerification.deleteOne({ _id: challenge._id });
}
const completeSchema = z.object({
  email: z.string().trim().email().max(254),
  ticket: z.string().trim().regex(/^[a-f0-9]{64}$/),
  fullName: z.string().trim().min(2).max(80).regex(/^[^<>\u0000-\u001f]+$/),
});
router.post("/register/complete", emailCodeVerifyLimiter, async (req, res) => {
  const parsed = completeSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter your full name." });
  const email = parsed.data.email.toLowerCase();
  try {
    const challenge = await EmailVerification.findOne({ email, expiresAt: { $gt: new Date() } });
    const stored = challenge?.ticketHash ? Buffer.from(challenge.ticketHash, "hex") : null;
    const supplied = Buffer.from(ticketHash(parsed.data.ticket), "hex");
    if (!challenge || !stored || stored.length !== supplied.length || !crypto.timingSafeEqual(stored, supplied)) {
      return res.status(400).json({ error: "Your sign-in link expired. Please request a new one." });
    }
    let user = await User.findOne({ email });
    if (user?.accountStatus === "suspended") return res.status(403).json({ error: "This account has been suspended. Contact the platform administrator." });
    let isNewUser = false;
    if (!user) {
      const displayName = parsed.data.fullName.replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      user = await User.create({ email, displayName, picture: "", platformRole: systemAdminEmails().has(email) ? "system_admin" : "member" });
      isNewUser = true;
    }
    await finishChallenge(challenge);
    const result = await issueEmailSession(user, req);
    void PlatformEvent.create({ category: "auth", action: isNewUser ? "email_account_created" : "email_verified_login", actorId: result.user.id, actorName: result.user.displayName, path: "/api/auth/register/complete" }).catch(() => undefined);
    sendCourtesyEmail(email, isNewUser ? welcomeEmail({ firstName: firstNameOf(result.user.displayName) }) : welcomeBackEmail({ firstName: firstNameOf(result.user.displayName) }));
    return res.json({ ...result, isNewUser });
  } catch (error) {
    console.error("[auth/register/complete] failed", error instanceof Error ? error.message : error);
    return res.status(500).json({ error: "Could not finish creating your account. Please try again." });
  }
});

router.post("/google", async (req, res) => {
  const parsed = googleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Google login did not return a valid credential." });
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) return res.status(503).json({ error: "Google login is not configured. Add GOOGLE_CLIENT_ID to the API environment." });

  try {
    googleClient ??= new OAuth2Client(clientId);
    const ticket = await googleClient.verifyIdToken({ idToken: parsed.data.credential, audience: clientId });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email || payload.email_verified !== true) {
      return res.status(401).json({ error: "Your Google account email could not be verified." });
    }
    const email = payload.email.trim().toLowerCase();
    const name = (payload.name || payload.given_name || email.split("@")[0] || "Choir guest").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 80);
    const displayName = name.length >= 2 ? name : (email.split("@")[0] ?? "guest").padEnd(2, "_").slice(0, 80);
    const picture = safePicture(payload.picture);

    // Match by Google id first, then by email so accounts created before Google login keep their meetings.
    let user = await User.findOne({ googleId: payload.sub });
    if (!user) user = await User.findOne({ email });
    if (user) {
      user.googleId = payload.sub;
      user.displayName = displayName;
      user.picture = picture;
      user.platformRole = systemAdminEmails().has(email) ? "system_admin" : "member";
      if (user.accountStatus === "suspended") return res.status(403).json({ error: "This account has been suspended. Contact the platform administrator." });
      await user.save();
    } else {
      user = await User.create({ googleId: payload.sub, email, displayName, picture, platformRole: systemAdminEmails().has(email) ? "system_admin" : "member" });
      sendCourtesyEmail(email, welcomeEmail({ firstName: firstNameOf(displayName) }));
    }
    const profile = publicUser(user);
    const sessionId = crypto.randomUUID();
    await UserSession.create({ sessionId, user: user._id, expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS), userAgent: String(req.headers["user-agent"] || "").slice(0, 300) });
    const token = signAccessToken({ userId: profile.id, email: profile.email, displayName: profile.displayName, picture: profile.picture, platformRole: user.platformRole === "system_admin" ? "system_admin" : "member", sessionId }, sessionId);
    void PlatformEvent.create({ category: "auth", action: "google_login", actorId: profile.id, actorName: profile.displayName, path: "/api/auth/google" }).catch(() => undefined);
    return res.json({ token, user: profile });
  } catch (error) {
    console.error("[auth/google] failed", error instanceof Error ? error.message : error);
    return res.status(401).json({ error: "Google login could not be verified. Please try again." });
  }
});

router.get("/me", optionalAuth, requireRegisteredAuth, requireAuth, async (req, res) => {
  const user = await User.findById(req.auth!.userId).select("displayName email picture platformRole canCreateMeetings").lean();
  if (!user) return res.status(401).json({ error: "Your account is no longer available." });
  const isAdmin = user.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(user.email);
  const profile = { id: String(user._id), displayName: user.displayName, email: user.email, picture: user.picture || "", isAdmin, canCreateMeetings: Boolean(user.canCreateMeetings || isAdmin) };
  // Keep people signed in until they log out: every app start extends the session and hands back a fresh long-lived token.
  let token: string | undefined;
  const sessionId = req.auth!.sessionId;
  if (sessionId) {
    try {
      await UserSession.updateOne({ sessionId, user: req.auth!.userId, revokedAt: null }, { $set: { expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS), lastSeenAt: new Date() } });
      token = signAccessToken({ userId: profile.id, email: profile.email, displayName: profile.displayName, picture: profile.picture, platformRole: user.platformRole === "system_admin" ? "system_admin" : "member", sessionId }, sessionId);
    } catch { /* The existing token keeps working. */ }
  }
  return res.json({ user: profile, token });
});


router.patch("/profile", optionalAuth, requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = profileSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter your full name." });
  const displayName = parsed.data.fullName.replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  try {
    const user = await User.findByIdAndUpdate(req.auth!.userId, { $set: { displayName } }, { new: true, runValidators: true }).select("displayName email picture platformRole canCreateMeetings");
    if (!user) return res.status(404).json({ error: "Your account is no longer available." });
    return res.json({ user: publicUser(user) });
  } catch (error) {
    console.error("[auth/profile] failed", error instanceof Error ? error.message : error);
    return res.status(500).json({ error: "Could not update your profile." });
  }
});

router.post("/profile-picture", optionalAuth, requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = profilePictureSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid JPG, PNG, or WebP profile photo." });
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: "Profile photo uploads are not configured on the server." });
  const dataUrl = parsed.data.dataUrl;
  const bytes = Buffer.from(dataUrl.split(",", 2)[1] || "", "base64");
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return res.status(413).json({ error: "The profile photo must be 8 MB or smaller." });
  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const signed = { folder: "meet-enihakole/profile-photos", timestamp: String(timestamp), transformation: "c_thumb,g_face,w_512,h_512,q_auto,f_auto" };
    const signature = crypto.createHash("sha1").update(Object.entries(signed).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("&") + apiSecret).digest("hex");
    const form = new FormData();
    form.append("file", dataUrl); form.append("api_key", apiKey); form.append("signature", signature);
    for (const [key, value] of Object.entries(signed)) form.append(key, value);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(30_000) });
    const result = await response.json().catch(() => ({})) as { secure_url?: string; error?: { message?: string } };
    if (!response.ok || !result.secure_url) return res.status(502).json({ error: result.error?.message || "Cloudinary could not upload this profile photo." });
    const user = await User.findByIdAndUpdate(req.auth!.userId, { $set: { picture: result.secure_url } }, { new: true }).select("displayName email picture platformRole canCreateMeetings");
    if (!user) return res.status(404).json({ error: "Your account is no longer available." });
    return res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    console.error("[auth/profile-picture] failed", error instanceof Error ? error.message : error);
    return res.status(502).json({ error: "Could not reach Cloudinary. Please try again." });
  }
});

router.post("/session-heartbeat", optionalAuth, requireRegisteredAuth, requireAuth, async (req, res) => {
  if (req.auth!.sessionId) await UserSession.updateOne({ sessionId: req.auth!.sessionId, user: req.auth!.userId, revokedAt: null }, { $set: { lastSeenAt: new Date() } });
  return res.json({ success: true });
});

router.post("/logout", optionalAuth, async (req, res) => {
  if (req.auth?.sessionId) await UserSession.updateOne({ sessionId: req.auth.sessionId }, { $set: { revokedAt: new Date() } });
  return res.json({ success: true });
});

export default router;
