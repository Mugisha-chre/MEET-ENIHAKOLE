import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { Meeting } from "../models/Meeting.js";
import { User } from "../models/User.js";
import { PrivateMessage } from "../models/PrivateMessage.js";
import { Recording } from "../models/Recording.js";
import { Attendance } from "../models/Attendance.js";
import { MeetingNote } from "../models/MeetingNote.js";
import { MeetingBible } from "../models/MeetingBible.js";
import { PlatformEvent } from "../models/PlatformEvent.js";
import { isAllowlistedSystemAdminEmail, optionalAuth, requireAuth, requireRegisteredAuth, signGuestAccessToken } from "../middleware/auth.js";
import { expireStaleMeetingsThrottled } from "../lib/expiry.js";
import { closeLiveKitRoom, createJoinToken, getLiveKitUrl, isLiveKitConfigured, listRoomPeople, moderateLiveKitParticipant } from "../lib/livekit.js";
import { createAuthorizedPlaybackUrl, isRecordingConfigured, startRoomRecording, stopRoomRecording, uploadCompletedRecording } from "../lib/recordings.js";

const router = Router();
router.use(optionalAuth);
// Every request first lets the server close meetings whose time is over (throttled), so lists and links are never stale.
router.use(async (_req, _res, next) => { await expireStaleMeetingsThrottled(); next(); });

const createMeetingSchema = z.object({
  title: z.string().trim().min(3, "Give your meeting a title of at least 3 characters.").max(120),
  description: z.string().trim().min(3, "Enter a short description of at least 3 characters.").max(1000),
  startsAt: z.string().datetime({ offset: true }),
  durationMinutes: z.coerce.number().int().min(15).max(240).default(60),
  timezone: z.string().trim().min(1).max(80).refine((value) => {
    try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; }
    catch { return false; }
  }, "Choose a valid IANA time zone.").default("Africa/Kigali"),
  meetingType: z.enum(["meeting", "prayer"]),
  thumbnailUrl: z.string().trim().max(2000).optional().default(""),
});
const joinSchema = z.object({ displayName: z.string().trim().min(2).max(80).optional() });
const guestSchema = z.object({ displayName: z.string().trim().min(3).max(80) });
const recordingConsentSchema = z.object({ recordingId: z.string().min(1).max(64), identity: z.string().trim().min(1).max(200), accepted: z.boolean() });
const moderationSchema = z.object({
  identity: z.string().trim().min(1).max(200),
  action: z.enum(["mute-mic", "disable-camera", "remove", "ban", "request-unmute", "request-camera"]),
});
const privateMessageSchema = z.object({
  recipientUserId: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(2000),
});
const bibleVerseSchema = z.object({ id: z.string().trim().max(64).optional(), reference: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(4000) });
const bibleUpdateSchema = z.object({ verses: z.array(bibleVerseSchema).max(60).optional(), songs: z.array(bibleVerseSchema).max(60).optional() }).refine((value) => value.verses !== undefined || value.songs !== undefined);
const biblePermissionSchema = z.object({ email: z.string().trim().email().max(254).optional(), userId: z.string().trim().min(1).max(100).optional(), allowed: z.boolean() }).refine((value) => Boolean(value.email || value.userId));
const bibleDisplaySchema = z.object({ verseId: z.string().trim().max(64).nullable().optional(), kind: z.enum(["bible", "song"]).optional(), custom: z.object({ id: z.string().trim().max(64).optional(), reference: z.string().trim().max(120).optional().default(""), text: z.string().trim().min(1).max(4000) }).optional() });
// The currently displayed scripture/song as the client sees it (the kind tells the room which stage to draw).
const activeBibleItem = (data: any) => {
  if (!data) return null;
  const kind = data.activeKind === "song" ? "song" : "bible";
  if (data.activeVerseId === "__custom" && data.activeCustom) return { id: "__custom", kind, reference: data.activeCustom.reference || "", text: data.activeCustom.text };
  const found = (kind === "song" ? data.songs : data.verses)?.find((item: any) => item.id === data.activeVerseId);
  return found ? { id: found.id, kind, reference: found.reference, text: found.text } : null;
};
const meetingNotesSchema = z.object({
  title: z.string().trim().min(1).max(120).default("Meeting notes"),
  contentHtml: z.string().max(50000),
  expectedRevision: z.coerce.number().int().min(0).default(0),
  force: z.boolean().optional().default(false),
});

// Notes allow a compact formatting subset only. Strip dangerous container elements
// (including their contents), remove every attribute, then retain semantic tags.
function sanitizeMeetingNoteHtml(value: string): string {
  const withoutActiveContent = value.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button|video|audio)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const allowed = new Set(["p", "div", "br", "strong", "b", "em", "i", "u", "h1", "h2", "h3", "ul", "ol", "li", "blockquote", "pre", "code"]);
  return withoutActiveContent.replace(/<\/?([a-z0-9]+)\b[^>]*>/gi, (tag, name: string) => {
    const key = name.toLowerCase();
    if (!allowed.has(key)) return "";
    // Browsers commonly create DIV blocks in contenteditable; normalize them
    // to paragraphs so line breaks survive saving and PDF export.
    const normalized = key === "div" ? "p" : key;
    return tag.startsWith("</") ? `</${normalized}>` : `<${normalized}>`;
  }).slice(0, 50000);
}

function slugFromTitle(title: string): string {
  const prefix = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "choir-meeting";
  return `${prefix}-${crypto.randomBytes(16).toString("hex")}`;
}

function isPublicPrayer(meeting: any): boolean {
  // Preserve explicitly public prayer listings created before meetingType was added.
  // Legacy unlisted meetings remain private because their visibility is "link".
  return meeting.meetingType === "prayer" || (!meeting.meetingType && meeting.visibility === "public");
}

const publicPrayerFilter = {
  $or: [
    { meetingType: "prayer" },
    { meetingType: { $exists: false }, visibility: "public" },
    { meetingType: null, visibility: "public" },
  ],
};

function publicMeeting(meeting: any, currentUserId?: string) {
  const prayer = isPublicPrayer(meeting);
  return {
    id: String(meeting._id),
    slug: meeting.slug,
    title: meeting.title,
    description: meeting.description || "",
    ownerName: meeting.ownerName,
    ownerId: String(meeting.owner),
    isOwner: Boolean(currentUserId && String(meeting.owner) === currentUserId),
    isParticipant: Boolean(currentUserId && (meeting.participantAccounts || []).some((person: any) => person.userId === currentUserId)),
    startsAt: new Date(meeting.startsAt).toISOString(),
    durationMinutes: meeting.durationMinutes,
    timezone: meeting.timezone,
    meetingType: prayer ? "prayer" : "meeting",
    visibility: prayer ? "public" : "link",
    thumbnailUrl: meeting.thumbnailUrl || "",
    status: meeting.status,
    startedAt: meeting.startedAt ? new Date(meeting.startedAt).toISOString() : null,
    endedAt: meeting.endedAt ? new Date(meeting.endedAt).toISOString() : null,
    createdAt: new Date(meeting.createdAt).toISOString(),
  };
}

function shareUrl(slug: string): string {
  // Invitations must be opened on the frontend domain; never emit the Render API origin as a share URL.
  let base = process.env.NODE_ENV === "production" ? "https://meet-enihakole.vercel.app" : "http://localhost:5173";
  for (const candidate of [process.env.FRONTEND_APP_URL, process.env.APP_URL]) {
    if (!candidate?.trim()) continue;
    try {
      const url = new URL(candidate.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.hostname.endsWith(".onrender.com")) continue;
      if (["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname) && process.env.NODE_ENV === "production") continue;
      base = url.origin;
      break;
    } catch { /* Try the next configured frontend URL. */ }
  }
  return `${base}/share/${encodeURIComponent(slug)}`;
}

router.get("/mine", requireRegisteredAuth, requireAuth, async (req, res) => {
  try {
    const meetings = await Meeting.find({ owner: req.auth!.userId, ...publicPrayerFilter })
      .sort({ startsAt: -1 })
      .limit(200)
      .lean();
    return res.json({ meetings: meetings.map((meeting) => publicMeeting(meeting, req.auth!.userId)) });
  } catch (error) {
    console.error("[meetings/mine] failed", error);
    return res.status(500).json({ error: "Could not load your meetings." });
  }
});

router.get("/public", async (req, res) => {
  try {
    const meetings = await Meeting.find({ ...publicPrayerFilter, status: { $in: ["scheduled", "live", "ended"] } })
      .sort({ startsAt: -1 })
      .limit(200)
      .lean();
    return res.json({ meetings: meetings.map((meeting) => publicMeeting(meeting, req.auth?.userId)) });
  } catch (error) {
    console.error("[meetings/public] failed", error);
    return res.status(500).json({ error: "Could not load public meetings." });
  }
});

router.post("/thumbnail-upload", requireRegisteredAuth, requireAuth, async (req, res) => {
  // A thumbnail is part of the meeting-creation workflow; do not let accounts
  // without the Super Admin grant upload assets even if they call this endpoint directly.
  try {
    const creator = await User.findById(req.auth!.userId).select("email platformRole canCreateMeetings accountStatus").lean();
    const isCurrentSystemAdmin = Boolean(creator?.platformRole === "system_admin" && creator.email && isAllowlistedSystemAdminEmail(creator.email));
    if (!creator || creator.accountStatus === "suspended" || (!isCurrentSystemAdmin && creator.canCreateMeetings !== true)) {
      return res.status(403).json({ error: "Meeting creation is disabled for your account. Ask a system administrator for permission." });
    }
  } catch (error) {
    console.error("[meetings/thumbnail-upload] could not verify meeting permission", error instanceof Error ? error.message : error);
    return res.status(503).json({ error: "Meeting permissions could not be verified. Please try again." });
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  const uploadPreset = process.env.CLOUDINARY_UPLOAD_PRESET?.trim();
  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(503).json({ error: "Meeting image uploads are not configured. Add the Cloudinary cloud name, API key, and API secret to Render." });
  }

  const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
  const match = dataUrl.match(/^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return res.status(400).json({ error: "Choose a valid JPG, PNG, or WebP cover image." });
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) {
    return res.status(413).json({ error: "The optimized cover image must be 8 MB or smaller." });
  }

  try {
    // Signed uploads only need cloud name + API key/secret. The upload preset is optional:
    // if one is configured but does not exist in Cloudinary ("Upload preset not found"),
    // we transparently retry as a plain signed upload so uploads always work.
    const sendToCloudinary = async (preset?: string) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const signedParameters: Record<string, string> = { folder: "meet-enihakole/meeting-covers", timestamp: String(timestamp) };
      if (preset) signedParameters.upload_preset = preset;
      const stringToSign = Object.entries(signedParameters)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${value}`)
        .join("&") + apiSecret;
      const signature = crypto.createHash("sha1").update(stringToSign).digest("hex");
      const formData = new FormData();
      formData.append("file", dataUrl);
      formData.append("api_key", apiKey);
      formData.append("signature", signature);
      for (const [key, value] of Object.entries(signedParameters)) formData.append(key, value);
      const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
        method: "POST",
        body: formData,
        signal: AbortSignal.timeout(30_000),
      });
      const result = await response.json().catch(() => ({})) as { secure_url?: string; public_id?: string; error?: { message?: string } };
      return { response, result };
    };

    let { response, result } = await sendToCloudinary(uploadPreset || undefined);
    if (uploadPreset && !result.secure_url && /preset/i.test(result.error?.message || "")) {
      console.warn("[meetings/thumbnail-upload] Upload preset unavailable, retrying as plain signed upload:", result.error?.message);
      ({ response, result } = await sendToCloudinary());
    }
    if (!response.ok || !result.secure_url) {
      console.error("[meetings/thumbnail-upload] Cloudinary rejected upload", response.status, result.error?.message || "Unknown Cloudinary error");
      return res.status(502).json({
        error: result.error?.message || "Cloudinary could not accept this cover image. Check the Cloudinary cloud name, API key, and API secret on the server.",
      });
    }
    return res.status(201).json({ secureUrl: result.secure_url, publicId: result.public_id });
  } catch (error) {
    console.error("[meetings/thumbnail-upload] request failed", error instanceof Error ? error.message : "unknown error");
    return res.status(502).json({ error: "Could not reach Cloudinary from the API server. Check the Render outbound connection and Cloudinary configuration." });
  }
});


router.post("/", requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = createMeetingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check the meeting details." });

  // Read this permission from MongoDB for every create request. A cached JWT or
  // manipulated frontend control can never preserve access after an admin revokes it.
  let creator: { email?: string; platformRole?: string; canCreateMeetings?: boolean; accountStatus?: string } | null;
  try {
    creator = await User.findById(req.auth!.userId).select("email platformRole canCreateMeetings accountStatus").lean();
  } catch (error) {
    console.error("[meetings/create] could not verify meeting permission", error instanceof Error ? error.message : error);
    return res.status(503).json({ error: "Meeting permissions could not be verified. Please try again." });
  }
  const isCurrentSystemAdmin = Boolean(creator?.platformRole === "system_admin" && creator.email && isAllowlistedSystemAdminEmail(creator.email));
  if (!creator || creator.accountStatus === "suspended") return res.status(403).json({ error: "Your account cannot create meetings." });
  if (!isCurrentSystemAdmin && creator.canCreateMeetings !== true) {
    return res.status(403).json({ error: "Meeting creation is disabled for your account. Ask a system administrator for permission." });
  }

  const startsAt = new Date(parsed.data.startsAt);
  if (!Number.isFinite(startsAt.getTime())) return res.status(400).json({ error: "Choose a valid start date and time." });
  if (startsAt.getTime() <= Date.now() + 30_000) return res.status(400).json({ error: `Schedule the ${parsed.data.meetingType === "prayer" ? "prayer" : "meeting"} at least 30 seconds in the future.` });
  const maxDuration = Number(process.env.MEETING_MAX_DURATION_MINUTES || 240);
  if (parsed.data.durationMinutes > maxDuration) {
    return res.status(400).json({ error: `Meetings can be up to ${maxDuration} minutes long.` });
  }

  const rawThumbnail = parsed.data.thumbnailUrl.trim();
  let normalizedThumbnail = "";
  if (rawThumbnail) {
    try {
      const url = new URL(rawThumbnail);
      if (url.protocol !== "https:") return res.status(400).json({ error: "The thumbnail image URL must use HTTPS." });
      normalizedThumbnail = url.toString();
    } catch {
      return res.status(400).json({ error: "Enter a valid thumbnail image URL." });
    }
  }

  try {
    const meetingType = parsed.data.meetingType;
    const meeting = await Meeting.create({
      ...parsed.data,
      meetingType,
      visibility: meetingType === "prayer" ? "public" : "link",
      startsAt,
      thumbnailUrl: normalizedThumbnail,
      slug: slugFromTitle(parsed.data.title),
      owner: req.auth!.userId,
      ownerName: req.auth!.displayName,
      status: "scheduled",
    });
    void PlatformEvent.create({ category: "meeting", action: "meeting_created", actorId: req.auth!.userId, actorName: req.auth!.displayName, meetingSlug: meeting.slug, detail: { meetingType: meeting.meetingType, visibility: meeting.visibility, durationMinutes: meeting.durationMinutes } }).catch(() => undefined);
    return res.status(201).json({ meeting: publicMeeting(meeting, req.auth!.userId), shareUrl: shareUrl(meeting.slug) });
  } catch (error) {
    console.error("[meetings/create] failed", error);
    return res.status(500).json({ error: "Could not schedule this meeting." });
  }
});

const updateMeetingSchema = z.object({
  title: z.string().trim().min(3, "Give your meeting a title of at least 3 characters.").max(120),
  description: z.string().trim().min(3, "Enter a short description of at least 3 characters.").max(1000),
  startsAt: z.string().datetime({ offset: true }),
  durationMinutes: z.coerce.number().int().min(15).max(240),
  thumbnailUrl: z.string().trim().max(2000).optional().default(""),
});

// The host (or a current system admin) can edit a prayer or meeting at any time, even after it has ended.
router.patch("/:slug", requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = updateMeetingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check the details." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    let allowed = String(meeting.owner) === req.auth!.userId;
    if (!allowed) {
      const actor = await User.findById(req.auth!.userId).select("email platformRole accountStatus").lean();
      allowed = Boolean(actor && actor.accountStatus !== "suspended" && actor.platformRole === "system_admin" && actor.email && isAllowlistedSystemAdminEmail(actor.email));
    }
    if (!allowed) return res.status(403).json({ error: "Only the host can edit this." });
    if (meeting.status === "cancelled") return res.status(409).json({ error: "A cancelled session cannot be edited." });
    const startsAt = new Date(parsed.data.startsAt);
    if (!Number.isFinite(startsAt.getTime())) return res.status(400).json({ error: "Choose a valid start date and time." });
    const timeChanged = startsAt.getTime() !== new Date(meeting.startsAt).getTime();
    if (meeting.status === "scheduled" && timeChanged && startsAt.getTime() <= Date.now() + 30_000) {
      return res.status(400).json({ error: "Schedule it at least 30 seconds in the future." });
    }
    const maxDuration = Number(process.env.MEETING_MAX_DURATION_MINUTES || 240);
    if (parsed.data.durationMinutes > maxDuration) return res.status(400).json({ error: `Sessions can be up to ${maxDuration} minutes long.` });
    let normalizedThumbnail = "";
    const rawThumbnail = parsed.data.thumbnailUrl.trim();
    if (rawThumbnail) {
      try {
        const url = new URL(rawThumbnail);
        if (url.protocol !== "https:") return res.status(400).json({ error: "The thumbnail image URL must use HTTPS." });
        normalizedThumbnail = url.toString();
      } catch { return res.status(400).json({ error: "Enter a valid thumbnail image URL." }); }
    }
    meeting.title = parsed.data.title;
    meeting.description = parsed.data.description;
    meeting.startsAt = startsAt;
    meeting.durationMinutes = parsed.data.durationMinutes;
    meeting.thumbnailUrl = normalizedThumbnail;
    await meeting.save();
    void PlatformEvent.create({ category: "meeting", action: "meeting_updated", actorId: req.auth!.userId, actorName: req.auth!.displayName, meetingSlug: meeting.slug, detail: { meetingType: meeting.meetingType, status: meeting.status } }).catch(() => undefined);
    return res.json({ meeting: publicMeeting(meeting, req.auth!.userId) });
  } catch (error) {
    console.error("[meetings/update] failed", error);
    return res.status(500).json({ error: "Could not save your changes." });
  }
});

router.get("/:slug/notes", requireAuth, async (req, res) => {
  try {
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner participantAccounts").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const knownParticipant = String(meeting.owner) === req.auth!.userId
      || (meeting.participantAccounts || []).some((person: any) => person.userId === req.auth!.userId)
      || Boolean(await Attendance.exists({ meetingSlug: meeting.slug, participantId: req.auth!.userId }));
    if (!knownParticipant) return res.status(403).json({ error: "Join this meeting before accessing its notes." });
    const note = await MeetingNote.findOne({ meeting: meeting._id }).lean();
    return res.json({ note: note ? {
      title: note.title, contentHtml: note.contentHtml, revision: note.revision,
      updatedAt: note.updatedAt, updatedByName: note.updatedByName,
    } : { title: "Meeting notes", contentHtml: "", revision: 0, updatedAt: null, updatedByName: "" } });
  } catch (error) {
    console.error("[meetings/notes:get] failed", error);
    return res.status(500).json({ error: "Could not load meeting notes." });
  }
});

router.put("/:slug/notes", requireAuth, async (req, res) => {
  const parsed = meetingNotesSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the meeting note title and content." });
  try {
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner participantAccounts").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const knownParticipant = String(meeting.owner) === req.auth!.userId
      || (meeting.participantAccounts || []).some((person: any) => person.userId === req.auth!.userId)
      || Boolean(await Attendance.exists({ meetingSlug: meeting.slug, participantId: req.auth!.userId }));
    if (!knownParticipant) return res.status(403).json({ error: "Only meeting participants can edit these notes." });
    const update = {
      $set: {
        meetingSlug: meeting.slug,
        title: parsed.data.title,
        contentHtml: sanitizeMeetingNoteHtml(parsed.data.contentHtml),
        updatedBy: req.auth!.userId,
        updatedByName: req.auth!.displayName.slice(0, 80) || "Participant",
      },
      $inc: { revision: 1 },
      $setOnInsert: { meeting: meeting._id },
    };
    const filter: Record<string, unknown> = { meeting: meeting._id };
    if (!parsed.data.force) filter.revision = parsed.data.expectedRevision;
    const note = await MeetingNote.findOneAndUpdate(filter, update, {
      new: true,
      upsert: parsed.data.force || parsed.data.expectedRevision === 0,
      setDefaultsOnInsert: true,
      runValidators: true,
    }).lean();
    if (!note) {
      const latest = await MeetingNote.findOne({ meeting: meeting._id }).lean();
      return res.status(409).json({ error: "Another participant updated these notes. Load the latest version before saving again.", note: latest ? { title: latest.title, contentHtml: latest.contentHtml, revision: latest.revision, updatedAt: latest.updatedAt, updatedByName: latest.updatedByName } : null });
    }
    return res.json({ note: { title: note.title, contentHtml: note.contentHtml, revision: note.revision, updatedAt: note.updatedAt, updatedByName: note.updatedByName } });
  } catch (error) {
    // A stale first-save upsert can race with another participant's first save.
    if ((error as { code?: number })?.code === 11000) {
      const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id").lean();
      const latest = meeting ? await MeetingNote.findOne({ meeting: meeting._id }).lean() : null;
      return res.status(409).json({ error: "Another participant created the notes at the same time. Load the latest version before saving again.", note: latest ? { title: latest.title, contentHtml: latest.contentHtml, revision: latest.revision, updatedAt: latest.updatedAt, updatedByName: latest.updatedByName } : null });
    }
    console.error("[meetings/notes:save] failed", error);
    return res.status(500).json({ error: "Could not save meeting notes." });
  }
});

router.get("/:slug/recording", async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug meetingType visibility status title activeRecordingId recordingStatus").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (meeting.status !== "ended") return res.status(409).json({ error: `Audio recordings become available after the ${meeting.meetingType === "prayer" ? "prayer" : "meeting"} ends.` });
    const active = meeting.activeRecordingId
      ? await Recording.findById(meeting.activeRecordingId).select("status stagedAvailable lastError").lean()
      : null;
    if (active && ["consent_pending", "recording", "uploading"].includes(active.status)) {
      return res.json({ pending: true, status: active.status });
    }
    if (active?.status === "failed" && active.stagedAvailable) {
      return res.status(409).json({ error: "The audio is saved in temporary storage, but its cloud upload needs the host to retry it." });
    }
    const recording = await Recording.findOne({
      meeting: meeting._id,
      status: "ready",
      $or: [{ deletionStatus: "active" }, { deletionStatus: { $exists: false } }, { deletionStatus: null }],
    }).sort({ endedAt: -1, createdAt: -1 }).lean();
    if (!recording || !recording.cloudinaryPublicId) {
      return res.status(404).json({ error: `No completed audio recording is available for this ${meeting.meetingType === "prayer" ? "prayer" : "meeting"}.` });
    }
    const expiry = recording.expiresAt || new Date((recording.endedAt || recording.createdAt).getTime() + 30 * 24 * 60 * 60 * 1000);
    if (expiry.getTime() <= Date.now()) return res.status(410).json({ error: "This recording has reached the end of its 30-day retention period." });
    // The meeting slug is a high-entropy bearer invitation. Opening this exact
    // route is the existing share-link permission for private meeting playback.
    const playbackUrl = await createAuthorizedPlaybackUrl(recording.cloudinaryPublicId, expiry);
    return res.json({ recording: { id: String(recording._id), meetingTitle: recording.meetingTitle, meetingType: isPublicPrayer(meeting) ? "prayer" : "meeting", hostName: recording.hostName, startedAt: recording.startedAt, endedAt: recording.endedAt, durationSeconds: recording.durationSeconds }, playbackUrl, expiresAt: expiry.toISOString() });
  } catch (error) {
    console.error("[meetings/recording] failed", error);
    return res.status(500).json({ error: "Could not prepare the audio recording." });
  }
});

router.get("/:slug", async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).lean();
    if (!meeting) return res.status(404).json({ error: "We could not find this meeting. Check the shared link." });
    // Give the client a trusted time sample so the pre-start UI is not held
    // hostage by an inaccurate phone or desktop system clock. The join API
    // still validates against the server clock independently.
    return res.json({ meeting: { ...publicMeeting(meeting, req.auth?.userId), serverNow: new Date().toISOString() } });
  } catch (error) {
    console.error("[meetings/get] failed", error);
    return res.status(500).json({ error: "Could not load this meeting." });
  }
});

router.post("/:slug/guest-session", async (req, res) => {
  const parsed = guestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter your full name to continue as a guest." });
  const displayName = parsed.data.displayName.replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  if (displayName.split(" ").filter(Boolean).length < 2) return res.status(400).json({ error: "Please enter your full name." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("slug status bannedGuestIds").lean();
    if (!meeting) return res.status(404).json({ error: "We could not find this meeting." });
    if (["ended", "cancelled"].includes(meeting.status)) return res.status(410).json({ error: "This meeting has ended or was cancelled." });
    const guestId = req.auth?.isGuest && req.auth.meetingSlug === req.params.slug && req.auth.guestId ? req.auth.guestId : crypto.randomUUID();
    if ((meeting.bannedGuestIds || []).includes(guestId)) return res.status(403).json({ error: "This guest identity has been blocked from rejoining this meeting." });
    const token = signGuestAccessToken({ guestId, displayName, meetingSlug: req.params.slug });
    void PlatformEvent.create({ category: "auth", action: "guest_access_created", actorId: `guest:${guestId}`, actorName: displayName, meetingSlug: req.params.slug }).catch(() => undefined);
    return res.json({ token, guestId, displayName, isGuest: true });
  } catch (error) {
    console.error("[meetings/guest-session] failed", error);
    return res.status(500).json({ error: "Could not prepare your guest session." });
  }
});

router.post("/:slug/token", async (req, res) => {
  const parsed = joinSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Enter your name to join." });
  if (!isLiveKitConfigured()) {
    return res.status(503).json({ error: "Video calling is not configured yet. The administrator must add the LiveKit credentials to the API environment." });
  }

  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "We could not find this meeting." });
    if (meeting.status === "ended" || meeting.status === "cancelled") {
      return res.status(410).json({ error: "This meeting has ended or was cancelled." });
    }

    const isHost = Boolean(req.auth && String(meeting.owner) === req.auth.userId);
    if (!req.auth) return res.status(401).json({ error: "Continue with Google or choose Continue as Guest to join this meeting." });
    if (req.auth.isGuest && req.auth.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This temporary guest session belongs to a different meeting." });
    if (!isHost && req.auth.isGuest && (meeting.bannedGuestIds || []).includes(req.auth.guestId || "")) return res.status(403).json({ error: "This guest identity has been blocked from rejoining this meeting." });
    if (!isHost && !req.auth.isGuest && (meeting.bannedUserIds || []).includes(req.auth.userId)) {
      return res.status(403).json({ error: "The host has blocked your account from rejoining this meeting." });
    }
    if (meeting.activeRecordingId) {
      const activeRecording = await Recording.findById(meeting.activeRecordingId).select("status consents participants").lean();
      if (["consent_pending", "recording"].includes(activeRecording?.status || "")) {
        const consented = activeRecording?.consents?.some((entry: any) => entry.userId === req.auth!.userId && entry.decision === "accepted");
        if (!consented) return res.status(409).json({ error: "The host has requested recording consent. Ask the host to stop the request or wait until the active recording ends before joining." });
      }
    }
    const now = new Date();

    // Close stale meetings for hosts and guests alike. Do not rely on a browser timer
    // to enforce the meeting's lifetime because browsers and free hosts can sleep.
    if (
      meeting.status === "live" &&
      meeting.startedAt &&
      now.getTime() > meeting.startedAt.getTime() + meeting.durationMinutes * 60_000 + 30 * 60_000
    ) {
      meeting.status = "ended";
      meeting.endedAt = now;
      await meeting.save();
      await closeLiveKitRoom(`eni-${meeting.slug}`);
      return res.status(410).json({ error: "This meeting has reached its scheduled end time." });
    }

    // Both meeting types are closed until their scheduled start instant. The
    // server clock is authoritative even if a client enables the Join button.
    if (!isHost && meeting.status === "scheduled" && now.getTime() < meeting.startsAt.getTime()) {
      return res.status(409).json({ error: `Not Yet Open. This ${meeting.meetingType === "prayer" ? "prayer" : "meeting"} becomes available at its scheduled start time.`, code: "NOT_YET_OPEN", opensAt: meeting.startsAt.toISOString() });
    }
    // The host may start early; other people wait. Once the scheduled start arrives the room becomes joinable automatically.
    // The first attendee may initialize the room; only the owner receives host role.
    if (meeting.status === "scheduled") {
      meeting.status = "live";
      meeting.startedAt = now;
      await meeting.save();
      void PlatformEvent.create({ category: "meeting", action: "meeting_started", actorId: req.auth!.userId, actorName: req.auth!.displayName, meetingSlug: meeting.slug, detail: { startedByHost: isHost } }).catch(() => undefined);
    }

    const displayName = (req.auth.displayName || "Choir guest").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 80);
    if (displayName.length < 2) return res.status(400).json({ error: "Enter a name with at least 2 characters." });

    // Keep a minimal account directory for this meeting so private messages can
    // be queued for people who briefly disconnect and delivered on their return.
    const picture = !req.auth!.isGuest && typeof req.auth!.picture === "string" && req.auth!.picture.startsWith("https://") ? req.auth!.picture.slice(0, 2000) : "";
    const accountFilter = { _id: meeting._id, "participantAccounts.userId": req.auth!.userId };
    const updatedAccount = await Meeting.updateOne(accountFilter, {
      $set: { "participantAccounts.$.displayName": displayName, "participantAccounts.$.picture": picture },
    });
    if (!updatedAccount.matchedCount) {
      // The user-id predicate makes first-time inserts safe for simultaneous joins.
      await Meeting.updateOne(
        { _id: meeting._id, "participantAccounts.userId": { $ne: req.auth!.userId } },
        { $push: { participantAccounts: { userId: req.auth!.userId, displayName, picture, isGuest: Boolean(req.auth!.isGuest), guestId: req.auth!.guestId || "" } } },
      );
    }

    const token = await createJoinToken({
      roomName: `eni-${meeting.slug}`,
      displayName,
      userId: req.auth?.userId,
      picture,
      userAgent: String(req.headers["user-agent"] || "").slice(0, 400),
      role: isHost ? "host" : "participant",
      ttlSeconds: meeting.startedAt
        ? Math.max(60, Math.min(
            4 * 60 * 60,
            Math.ceil((meeting.startedAt.getTime() + meeting.durationMinutes * 60_000 + 30 * 60_000 - now.getTime()) / 1000),
          ))
        : 4 * 60 * 60,
    });
    const participants = await listRoomPeople(`eni-${meeting.slug}`);
    return res.json({
      token,
      participants,
      serverUrl: getLiveKitUrl(),
      role: isHost ? "host" : "participant",
      meeting: publicMeeting(meeting, req.auth?.userId),
    });
  } catch (error) {
    console.error("[meetings/token] failed", error);
    return res.status(500).json({ error: "Could not prepare the conference connection." });
  }
});


router.post("/:slug/participant-profile", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner status bannedUserIds bannedGuestIds");
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const isHost = String(meeting.owner) === req.auth!.userId;
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    if (!isHost && req.auth!.isGuest && (meeting.bannedGuestIds || []).includes(req.auth!.guestId || "")) return res.status(403).json({ error: "This guest identity has been blocked from this meeting." });
    if (!isHost && !req.auth!.isGuest && (meeting.bannedUserIds || []).includes(req.auth!.userId)) return res.status(403).json({ error: "The host has blocked your account from this meeting." });
    if (meeting.status !== "live") return res.status(409).json({ error: "This meeting is not live." });
    const identityFromClient = typeof req.body?.identity === "string" ? req.body.identity.trim().slice(0, 200) : "";
    const findSelf = (people: Awaited<ReturnType<typeof listRoomPeople>>) => people.find((person) => identityFromClient ? person.identity === identityFromClient && person.userId === req.auth!.userId : person.userId === req.auth!.userId);
    let participant = findSelf(await listRoomPeople(`eni-${meeting.slug}`));
    // A person who has only just connected may not be in the shared short-lived list yet: look once more, fresh.
    if (!participant) participant = findSelf(await listRoomPeople(`eni-${meeting.slug}`, { fresh: true }));
    if (!participant) return res.status(409).json({ error: "Your connection is still being registered. Please retry shortly." });
    const identity = participant.identity;
    const displayName = (req.auth!.displayName || participant.name || "Participant").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 80);
    const picture = !req.auth!.isGuest && typeof req.auth!.picture === "string" && req.auth!.picture.startsWith("https://") ? req.auth!.picture.slice(0, 2000) : "";
    const updated = await Meeting.updateOne({ _id: meeting._id, "participantAccounts.userId": req.auth!.userId }, {
      $set: { "participantAccounts.$.displayName": displayName, "participantAccounts.$.picture": picture },
    });
    if (!updated.matchedCount) {
      await Meeting.updateOne({ _id: meeting._id, "participantAccounts.userId": { $ne: req.auth!.userId } }, {
        $push: { participantAccounts: { userId: req.auth!.userId, displayName, picture, isGuest: Boolean(req.auth!.isGuest), guestId: req.auth!.guestId || "" } },
      });
    }
    await Attendance.updateOne({ meeting: meeting._id, identity }, {
      $set: { meetingSlug: meeting.slug, participantId: req.auth!.userId, identity, displayName, isGuest: Boolean(req.auth!.isGuest), userAgent: String(req.headers["user-agent"] || "").slice(0, 400), leftAt: null, durationSeconds: 0 },
      $setOnInsert: { joinedAt: new Date() },
    }, { upsert: true });
    return res.json({ success: true });
  } catch (error) {
    console.error("[meetings/participant-profile] failed", error);
    return res.status(500).json({ error: "Could not register your meeting profile." });
  }
});

router.post("/:slug/participant-leave", requireAuth, async (req, res) => {
  const identity = typeof req.body?.identity === "string" ? req.body.identity.trim().slice(0, 200) : "";
  if (!identity) return res.status(400).json({ error: "A meeting connection identity is required." });
  try {
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const attendance = await Attendance.findOne({ meetingSlug: req.params.slug, identity, participantId: req.auth!.userId });
    if (attendance && !attendance.leftAt) {
      attendance.leftAt = new Date();
      attendance.durationSeconds = Math.max(0, Math.round((attendance.leftAt.getTime() - attendance.joinedAt.getTime()) / 1000));
      await attendance.save();
    }
    return res.json({ success: true });
  } catch (error) {
    console.error("[meetings/participant-leave] failed", error);
    return res.status(500).json({ error: "Could not close this attendance session." });
  }
});

router.post("/:slug/moderation", requireAuth, async (req, res) => {
  const parsed = moderationSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid participant moderation action." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId) return res.status(403).json({ error: "Only the meeting host can manage participants." });
    const { identity, action } = parsed.data;
    const people = await listRoomPeople(`eni-${meeting.slug}`, { fresh: true });
    const target = people.find((person) => person.identity === identity);
    if (!target) return res.status(404).json({ error: "That participant is no longer connected." });
    if (target.role === "host" || target.userId === req.auth!.userId) return res.status(403).json({ error: "The host cannot moderate their own connection." });

    if (action === "ban") {
      if (!target.userId) return res.status(409).json({ error: "This participant's identity could not be verified, so re-entry cannot be blocked reliably." });
      if (target.userId.startsWith("guest:")) {
        const guestId = target.userId.slice(6);
        if (!(meeting.bannedGuestIds || []).includes(guestId)) meeting.bannedGuestIds.push(guestId);
      } else if (!(meeting.bannedUserIds || []).includes(target.userId)) meeting.bannedUserIds.push(target.userId);
      await meeting.save();
      const sameAccountSessions = people.filter((person) => person.userId === target.userId);
      const removals = await Promise.allSettled(sameAccountSessions.map((person) => moderateLiveKitParticipant(`eni-${meeting.slug}`, person.identity, "remove")));
      const removedSessions = removals.filter((result) => result.status === "fulfilled" && result.value.found).length;
      const removalIncomplete = removedSessions < sameAccountSessions.length;
      return res.json({
        success: true, action, removedSessions,
        message: removalIncomplete
          ? "The account is blocked from rejoining, but one or more active connections could not be removed automatically."
          : "Participant removed and blocked from rejoining.",
      });
    }

    if (action === "request-unmute" || action === "request-camera") {
      return res.json({ success: true, action, message: "Permission request is ready to send to the participant." });
    }
    const result = await moderateLiveKitParticipant(`eni-${meeting.slug}`, identity, action);
    if (!result.found) return res.status(404).json({ error: "That participant is no longer connected." });
    return res.json({ success: true, action, message: action === "remove" ? "Participant removed." : "Participant media updated." });
  } catch (error) {
    console.error("[meetings/moderation] failed", error);
    return res.status(500).json({ error: "Could not apply that moderation action." });
  }
});

router.get("/:slug/private-conversations", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id participantAccounts").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const participantAccounts = (meeting as unknown as { participantAccounts?: Array<{ userId: string; displayName: string; picture?: string }> }).participantAccounts || [];
    const meetingUsers = participantAccounts.map((person) => person.userId);
    if (!meetingUsers.includes(req.auth!.userId)) return res.status(403).json({ error: "Join this meeting before opening private conversations." });
    const accountById = new Map<string, { userId: string; displayName: string; picture?: string }>();
    participantAccounts.forEach((person) => accountById.set(person.userId, person));
    const messages = await PrivateMessage.find({
      meeting: meeting._id,
      $or: [{ senderUserId: req.auth!.userId }, { recipientUserId: req.auth!.userId }],
    }).sort({ createdAt: -1 }).limit(300).lean();
    const conversations = new Map<string, { userId: string; name: string; picture: string; lastMessage: string; createdAt: string }>();
    for (const item of messages) {
      const otherUserId = item.senderUserId === req.auth!.userId ? item.recipientUserId : item.senderUserId;
      if (conversations.has(otherUserId)) continue;
      const account = accountById.get(otherUserId);
      conversations.set(otherUserId, {
        userId: otherUserId,
        name: item.senderUserId === req.auth!.userId ? item.recipientName : item.senderName,
        picture: account?.picture || "",
        lastMessage: item.message,
        createdAt: new Date(item.createdAt).toISOString(),
      });
    }
    return res.json({ conversations: [...conversations.values()] });
  } catch (error) {
    console.error("[meetings/private-conversations] failed", error);
    return res.status(500).json({ error: "Could not load your private conversations." });
  }
});

router.get("/:slug/private-messages/:otherUserId", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug participantAccounts").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const otherUserId = String(req.params.otherUserId || "").trim();
    if (!otherUserId || otherUserId === req.auth!.userId) return res.status(400).json({ error: "Choose another participant." });
    const meetingUsers = (meeting.participantAccounts || []).map((person) => person.userId);
    if (!meetingUsers.includes(req.auth!.userId) || !meetingUsers.includes(otherUserId)) return res.status(403).json({ error: "Private conversations are available only between people who joined this meeting." });
    const messages = await PrivateMessage.find({
      meeting: meeting._id,
      $or: [
        { senderUserId: req.auth!.userId, recipientUserId: otherUserId },
        { senderUserId: otherUserId, recipientUserId: req.auth!.userId },
      ],
    }).sort({ createdAt: -1 }).limit(200).lean();
    return res.json({ messages: messages.reverse().map((item) => ({
      id: String(item._id), senderUserId: item.senderUserId, recipientUserId: item.recipientUserId,
      senderIdentity: item.senderIdentity, recipientIdentity: item.recipientIdentity || "",
      senderName: item.senderName, recipientName: item.recipientName,
      message: item.message, createdAt: new Date(item.createdAt).toISOString(),
    })) });
  } catch (error) {
    console.error("[meetings/private-messages:get] failed", error);
    return res.status(500).json({ error: "Could not load this private conversation." });
  }
});

router.post("/:slug/private-messages", requireAuth, async (req, res) => {
  const parsed = privateMessageSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Write a message of up to 2,000 characters." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug status participantAccounts bannedUserIds").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (meeting.status !== "live") return res.status(409).json({ error: "Private messages are available while the meeting is live." });
    if (parsed.data.recipientUserId === req.auth!.userId) return res.status(400).json({ error: "You cannot message yourself." });
    const people = await listRoomPeople(`eni-${meeting.slug}`);
    const sender = people.find((person) => person.userId === req.auth!.userId);
    const recipientSessions = people.filter((person) => person.userId === parsed.data.recipientUserId);
    const recipient = recipientSessions[0];
    const recipientAccount = (meeting.participantAccounts || []).find((person) => person.userId === parsed.data.recipientUserId);
    if (!sender) return res.status(403).json({ error: "Join the meeting before sending a private message." });
    if (!recipientAccount) return res.status(404).json({ error: "That person has not joined this meeting." });
    if ((meeting.bannedUserIds || []).includes(parsed.data.recipientUserId)) return res.status(403).json({ error: "This participant is no longer available in the meeting." });

    const created = await PrivateMessage.create({
      meeting: meeting._id,
      meetingSlug: meeting.slug,
      senderUserId: req.auth!.userId,
      recipientUserId: parsed.data.recipientUserId,
      senderIdentity: sender.identity,
      recipientIdentity: recipient?.identity || "",
      senderName: sender.name || "Participant",
      recipientName: recipient?.name || recipientAccount.displayName || "Participant",
      message: parsed.data.message,
    });
    return res.status(201).json({ message: {
      id: String(created._id), senderUserId: created.senderUserId, recipientUserId: created.recipientUserId,
      senderIdentity: created.senderIdentity, recipientIdentity: created.recipientIdentity,
      senderName: created.senderName, recipientName: created.recipientName,
      message: created.message, createdAt: new Date(created.createdAt).toISOString(),
      recipientOnline: recipientSessions.length > 0, recipientIdentities: recipientSessions.map((person) => person.identity),
    } });
  } catch (error) {
    console.error("[meetings/private-messages:post] failed", error);
    return res.status(500).json({ error: "Could not send that private message." });
  }
});

router.post("/:slug/end", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId) return res.status(403).json({ error: "Only the meeting host can end it for everyone." });
    if (meeting.activeRecordingId) {
      const recording = await Recording.findById(meeting.activeRecordingId);
      if (recording?.status === "recording") await stopRoomRecording(String(recording._id));
      else if (recording?.status === "consent_pending") {
        recording.status = "declined";
        recording.endedAt = new Date();
        recording.expiresAt = new Date(recording.endedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
        recording.lastError = "The meeting ended before recording consent was complete.";
        await recording.save();
        meeting.recordingStatus = "declined";
      }
    }
    if (meeting.status !== "ended" && meeting.status !== "cancelled") {
      meeting.status = "ended";
      meeting.endedAt = new Date();
      await meeting.save();
    }
    await closeLiveKitRoom(`eni-${meeting.slug}`);
    return res.json({ meeting: publicMeeting(meeting, req.auth!.userId) });
  } catch (error) {
    console.error("[meetings/end] failed", error);
    return res.status(500).json({ error: "Could not end the meeting cleanly." });
  }
});

router.post("/:slug/cancel", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId) return res.status(403).json({ error: "Only the meeting host can cancel it." });
    if (meeting.status !== "scheduled") return res.status(409).json({ error: "Only a scheduled meeting can be cancelled." });
    meeting.status = "cancelled";
    meeting.endedAt = new Date();
    await meeting.save();
    return res.json({ meeting: publicMeeting(meeting, req.auth!.userId) });
  } catch (error) {
    console.error("[meetings/cancel] failed", error);
    return res.status(500).json({ error: "Could not cancel this meeting." });
  }
});


router.get("/:slug/recording/status", requireAuth, async (req, res) => {
  try {
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner activeRecordingId recordingStatus").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const recording = meeting.activeRecordingId ? await Recording.findById(meeting.activeRecordingId).lean() : null;
    if (!recording) return res.json({ recording: null, meetingStatus: meeting.recordingStatus || "idle" });
    const isMember = String(meeting.owner) === req.auth!.userId || recording.participants.some((person: any) => person.userId === req.auth!.userId);
    if (!isMember) return res.status(403).json({ error: "You are not a participant in this meeting." });
    return res.json({ recording: {
      id: String(recording._id), status: recording.status, hostName: recording.hostName,
      consents: recording.consents.map((entry: any) => ({ displayName: entry.displayName, identity: entry.identity, decision: entry.decision })),
      myDecision: recording.consents.find((entry: any) => entry.userId === req.auth!.userId && entry.identity === String(req.query.identity || ""))?.decision || "none",
      startedAt: recording.startedAt, endedAt: recording.endedAt, uploadProgressPercent: recording.uploadProgressPercent || 0,
      lastError: recording.status === "failed" ? recording.lastError : "", canRetry: Boolean(recording.stagedAvailable),
    }, meetingStatus: meeting.recordingStatus || "idle" });
  } catch (error) {
    console.error("[recording/status] failed", error);
    return res.status(500).json({ error: "Could not load recording status." });
  }
});

router.post("/:slug/recording/start", requireAuth, async (req, res) => {
  if (!isRecordingConfigured()) return res.status(503).json({ error: "Room recording is not configured. The administrator must configure LiveKit Egress, a private S3-compatible staging bucket, Cloudinary, and the public webhook URL." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug });
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId || req.auth!.isGuest) return res.status(403).json({ error: "Only the registered meeting host can start recording." });
    if (meeting.status !== "live") return res.status(409).json({ error: "Start the meeting before recording it." });
    const current = meeting.activeRecordingId ? await Recording.findById(meeting.activeRecordingId) : null;
    if (current && ["consent_pending", "recording", "uploading"].includes(current.status)) return res.status(409).json({ error: "A recording is already active for this meeting." });
    const people = await listRoomPeople(`eni-${meeting.slug}`);
    if (!people.length || !people.some((person) => person.userId === req.auth!.userId)) return res.status(409).json({ error: "Connect to the meeting before starting its recording." });
    const participants = people.filter((person) => Boolean(person.userId)).map((person) => ({ userId: person.userId, displayName: person.name || "Participant", identity: person.identity, isGuest: person.userId.startsWith("guest:") }));
    if (participants.length !== people.length) return res.status(409).json({ error: "One or more participants have an unsupported older session. Ask them to reconnect before recording." });
    const consents = participants.map((person) => ({ ...person, decision: person.userId === req.auth!.userId ? "accepted" as const : "pending" as const, decidedAt: person.userId === req.auth!.userId ? new Date() : null }));
    const recording = await Recording.create({
      meeting: meeting._id, meetingSlug: meeting.slug, meetingTitle: meeting.title, hostUserId: req.auth!.userId,
      hostName: req.auth!.displayName, participants, consents, status: "consent_pending",
    });
    meeting.activeRecordingId = recording._id as any;
    meeting.recordingStatus = "consent_pending";
    await meeting.save();
    void PlatformEvent.create({ category: "recording", action: "recording_consent_requested", actorId: req.auth!.userId, actorName: req.auth!.displayName, meetingSlug: meeting.slug, detail: { participantCount: participants.length } }).catch(() => undefined);
    const claim = await Recording.findOneAndUpdate({ _id: recording._id, status: "consent_pending", startRequested: false, consents: { $not: { $elemMatch: { decision: { $ne: "accepted" } } } } }, { $set: { startRequested: true } }, { new: true });
    if (claim) await startRoomRecording(String(claim._id));
    const updated = await Recording.findById(recording._id).select("status consents startedAt lastError").lean();
    return res.status(201).json({ recording: { id: String(recording._id), status: updated?.status || "consent_pending", consents: updated?.consents || [] } });
  } catch (error) {
    console.error("[recording/start] failed", error);
    return res.status(500).json({ error: error instanceof Error ? error.message : "Could not start the room recording." });
  }
});

router.post("/:slug/recording/consent", requireAuth, async (req, res) => {
  const parsed = recordingConsentSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Choose whether to consent to recording." });
  try {
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id owner");
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const recording = await Recording.findOne({ _id: parsed.data.recordingId, meeting: meeting._id, status: "consent_pending" });
    if (!recording) return res.status(409).json({ error: "This recording consent request is no longer active." });
    const matchConsent = (people: Awaited<ReturnType<typeof listRoomPeople>>) => people.find((item) => item.identity === parsed.data.identity && item.userId === req.auth!.userId);
    const person = matchConsent(await listRoomPeople(`eni-${meeting.slug}`)) || matchConsent(await listRoomPeople(`eni-${meeting.slug}`, { fresh: true }));
    if (!person) return res.status(403).json({ error: "Your connected meeting identity could not be verified." });
    const consent = recording.consents.find((entry: any) => entry.identity === parsed.data.identity && entry.userId === req.auth!.userId) as any;
    if (!consent) return res.status(403).json({ error: "This recording request was not addressed to your participant identity." });
    consent.decision = parsed.data.accepted ? "accepted" : "declined";
    consent.decidedAt = new Date();
    if (!parsed.data.accepted) {
      recording.status = "declined";
      recording.endedAt = new Date();
      recording.expiresAt = new Date(recording.endedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
      recording.lastError = `${person.name || "A participant"} declined recording consent.`;
      await recording.save();
      await Meeting.updateOne({ _id: meeting._id }, { $set: { recordingStatus: "declined" } });
      return res.json({ success: true, status: "declined", message: "Recording was not started because a participant declined." });
    }
    await recording.save();
    const claim = await Recording.findOneAndUpdate({ _id: recording._id, status: "consent_pending", startRequested: false, consents: { $not: { $elemMatch: { decision: { $ne: "accepted" } } } } }, { $set: { startRequested: true } }, { new: true });
    if (claim) await startRoomRecording(String(claim._id));
    const latest = await Recording.findById(recording._id).select("status consents").lean();
    return res.json({ success: true, status: latest?.status || "consent_pending", consents: latest?.consents || [] });
  } catch (error) {
    console.error("[recording/consent] failed", error);
    return res.status(500).json({ error: error instanceof Error ? error.message : "Could not save your recording decision." });
  }
});

router.post("/:slug/recording/stop", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id owner activeRecordingId");
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId || req.auth!.isGuest) return res.status(403).json({ error: "Only the meeting host can stop recording." });
    if (!meeting.activeRecordingId) return res.status(409).json({ error: "There is no active recording." });
    await stopRoomRecording(String(meeting.activeRecordingId));
    void PlatformEvent.create({ category: "recording", action: "recording_stopped", actorId: req.auth!.userId, actorName: req.auth!.displayName, meetingSlug: req.params.slug }).catch(() => undefined);
    return res.json({ success: true, status: "uploading" });
  } catch (error) {
    console.error("[recording/stop] failed", error);
    return res.status(500).json({ error: "Could not stop the recording." });
  }
});

router.post("/:slug/recording/retry", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id owner activeRecordingId");
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (String(meeting.owner) !== req.auth!.userId || req.auth!.isGuest) return res.status(403).json({ error: "Only the meeting host can retry an upload." });
    const recording = meeting.activeRecordingId ? await Recording.findById(meeting.activeRecordingId) : null;
    if (!recording || recording.status !== "failed" || !recording.stagedKey || !recording.stagedAvailable) return res.status(409).json({ error: "There is no retryable staged recording." });
    await uploadCompletedRecording(String(recording._id));
    return res.json({ success: true, status: "ready" });
  } catch (error) {
    console.error("[recording/retry] failed", error);
    return res.status(500).json({ error: "The recording upload could not be retried. The staged source has been retained." });
  }
});


// Meeting Bible verses can be prepared before a scheduled prayer. Only the host
// can manage the presenter allow-list; an allowed presenter can publish/clear
// the currently displayed verse while the room is in progress.
router.get("/:slug/bible", requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner participantAccounts status").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const isHost = String(meeting.owner) === req.auth!.userId;
    if (req.auth!.isGuest && req.auth!.meetingSlug !== req.params.slug) return res.status(403).json({ error: "This guest session belongs to another meeting." });
    const manager = isHost || req.auth!.isGuest ? null : await User.findById(req.auth!.userId).select("canCreateMeetings platformRole email").lean();
    const canManage = isHost || Boolean(manager?.canCreateMeetings) || Boolean(manager?.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(manager.email || ""));
    const isKnownParticipant = (meeting.participantAccounts || []).some((person: any) => person.userId === req.auth!.userId)
      || Boolean(await Attendance.exists({ meetingSlug: meeting.slug, participantId: req.auth!.userId }));
    if (!canManage && !isKnownParticipant && !req.auth!.isGuest) return res.status(403).json({ error: "Only meeting participants or authorized meeting creators can view the prepared Bible verses." });
    const data = await MeetingBible.findOne({ meeting: meeting._id }).lean();
    const isPresenter = Boolean(data?.presenters?.some((person: any) => person.userId === req.auth!.userId));
    return res.json({ verses: data?.verses || [], songs: data?.songs || [], presenters: data?.presenters || [], activeVerse: activeBibleItem(data), isHost, isPresenter, canManage });
  } catch (error) {
    console.error("[meetings/bible/get] failed", error);
    return res.status(500).json({ error: "Could not load the prepared Bible verses." });
  }
});

router.put("/:slug/bible", requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = bibleUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the Bible verse references and text." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const creator = await User.findById(req.auth!.userId).select("canCreateMeetings platformRole email").lean();
    const admin = Boolean(creator?.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(creator.email || ""));
    if (String(meeting.owner) !== req.auth!.userId && !creator?.canCreateMeetings && !admin) return res.status(403).json({ error: "Only the host or an authorized meeting creator can prepare Bible verses." });
    const prepare = (list: Array<{ id?: string; reference: string; text: string }>) => list.map((verse) => ({ id: verse.id || crypto.randomUUID(), reference: verse.reference.trim(), text: verse.text.trim(), createdBy: req.auth!.userId, createdByName: req.auth!.displayName.slice(0, 80), createdAt: new Date() })).filter((verse) => verse.reference && verse.text);
    const current = await MeetingBible.findOne({ meeting: meeting._id }).select("activeVerseId activeKind").lean();
    const set: Record<string, unknown> = { meeting: meeting._id, meetingSlug: meeting.slug, updatedBy: req.auth!.userId };
    const verses = parsed.data.verses ? prepare(parsed.data.verses) : undefined;
    const songs = parsed.data.songs ? prepare(parsed.data.songs) : undefined;
    if (verses) set.verses = verses;
    if (songs) set.songs = songs;
    // A prepared item that is on screen stays on screen when the list is saved; one that was removed is cleared.
    const activeList = current?.activeKind === "song" ? songs : verses;
    if (activeList && current?.activeVerseId !== "__custom" && !activeList.some((verse) => verse.id === current?.activeVerseId)) set.activeVerseId = null;
    const saved = await MeetingBible.findOneAndUpdate({ meeting: meeting._id }, { $set: set }, { new: true, upsert: true, setDefaultsOnInsert: true }).lean();
    return res.json({ verses: saved?.verses || [], songs: (saved as any)?.songs || [], activeVerse: activeBibleItem(saved) });
  } catch (error) {
    console.error("[meetings/bible/put] failed", error);
    return res.status(500).json({ error: "Could not save the prepared Bible verses." });
  }
});

router.patch("/:slug/bible/permission", requireRegisteredAuth, requireAuth, async (req, res) => {
  const parsed = biblePermissionSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id owner slug").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    const isHost = String(meeting.owner) === req.auth!.userId;
    const manager = isHost ? null : await User.findById(req.auth!.userId).select("canCreateMeetings platformRole email").lean();
    const canManage = isHost || Boolean(manager?.canCreateMeetings) || Boolean(manager?.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(manager.email || ""));
    if (!canManage) return res.status(403).json({ error: "Only the host or an authorized meeting creator can grant Bible presentation permission." });
    const person = parsed.data.userId
      ? await User.findById(parsed.data.userId).select("_id email displayName accountStatus").lean()
      : await User.findOne({ email: parsed.data.email!.toLowerCase() }).select("_id email displayName accountStatus").lean();
    if (!person || person.accountStatus === "suspended") return res.status(404).json({ error: "No active account was found for that email." });
    const entry = { userId: String(person._id), email: person.email, displayName: person.displayName };
    if (parsed.data.allowed) {
      await MeetingBible.updateOne({ meeting: meeting._id }, { $setOnInsert: { meeting: meeting._id, meetingSlug: meeting.slug }, $addToSet: { presenters: entry } }, { upsert: true, setDefaultsOnInsert: true });
    } else {
      await MeetingBible.updateOne({ meeting: meeting._id }, { $pull: { presenters: { userId: String(person._id) } } });
    }
    const saved = await MeetingBible.findOne({ meeting: meeting._id }).select("presenters").lean();
    return res.json({ presenters: saved?.presenters || [] });
  } catch (error) {
    console.error("[meetings/bible/permission] failed", error);
    return res.status(500).json({ error: "Could not update Bible presentation permission." });
  }
});

router.post("/:slug/bible/display", requireAuth, async (req, res) => {
  const parsed = bibleDisplaySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Write the verse text or choose a prepared verse." });
  try {
    const meeting = await Meeting.findOne({ slug: req.params.slug }).select("_id slug owner status").lean();
    if (!meeting) return res.status(404).json({ error: "Meeting not found." });
    if (meeting.status !== "live") return res.status(409).json({ error: "Bible verses can only be displayed during a live meeting." });
    const isHost = String(meeting.owner) === req.auth!.userId;
    const person = isHost || req.auth!.isGuest ? null : await User.findById(req.auth!.userId).select("platformRole email").lean();
    const isSuperAdmin = Boolean(person?.platformRole === "system_admin" && person.email && isAllowlistedSystemAdminEmail(person.email));
    let doc = await MeetingBible.findOne({ meeting: meeting._id });
    const allowedPresenter = Boolean(doc?.presenters.some((entry: any) => entry.userId === req.auth!.userId));
    if (!isHost && !isSuperAdmin && !allowedPresenter) return res.status(403).json({ error: "The host has not granted you permission to display Bible verses." });
    if (!doc) doc = new MeetingBible({ meeting: meeting._id, meetingSlug: meeting.slug, verses: [], presenters: [] });
    const kind: "bible" | "song" = parsed.data.kind ?? ((doc as any).activeKind === "song" ? "song" : "bible");
    const list: any[] = kind === "song" ? ((doc as any).songs ??= []) : doc.verses;
    (doc as any).activeKind = kind;
    if (parsed.data.custom) {
      const custom = parsed.data.custom;
      const prepared = custom.id ? list.find((verse: any) => verse.id === custom.id) : null;
      if (prepared) {
        // Editing the item that is on screen: the prepared copy and the live display change together.
        if (custom.reference.trim()) prepared.reference = custom.reference.trim();
        prepared.text = custom.text.trim();
        (doc as any).markModified(kind === "song" ? "songs" : "verses");
        doc.activeVerseId = prepared.id;
      } else {
        (doc as any).activeCustom = { reference: custom.reference || "", text: custom.text };
        doc.activeVerseId = "__custom";
      }
    } else {
      const verseId = parsed.data.verseId ?? null;
      if (verseId && !list.some((verse: any) => verse.id === verseId)) return res.status(404).json({ error: "That prepared item no longer exists." });
      doc.activeVerseId = verseId;
    }
    const activeVerse = activeBibleItem(doc);
    doc.updatedBy = req.auth!.userId;
    await doc.save();
    return res.json({ activeVerse });
  } catch (error) {
    console.error("[meetings/bible/display] failed", error);
    return res.status(500).json({ error: "Could not update the displayed Bible verse." });
  }
});

export default router;
