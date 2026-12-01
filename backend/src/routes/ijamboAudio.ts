import crypto from "node:crypto";
import { v2 as cloudinary } from "cloudinary";
import { Router } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { isAllowlistedSystemAdminEmail, optionalAuth, requireAuth, requireRegisteredAuth, requireSystemAdmin } from "../middleware/auth.js";
import { IjamboAudio } from "../models/IjamboAudio.js";
import { IjamboAudioFavorite } from "../models/IjamboAudioFavorite.js";
import { User } from "../models/User.js";
import { createAudioWaveformPeaks, probeAudioDurationSeconds } from "../lib/audioWaveform.js";

const router = Router();
router.use(optionalAuth);
const searchLimiter = rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: "draft-7", legacyHeaders: false });
const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false });
const favoriteLimiter = rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: "draft-7", legacyHeaders: false });
const safeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const getRouteId = (value: string | string[] | undefined): string =>
  typeof value === "string" ? value : Array.isArray(value) ? value[0] ?? "" : "";
const audioMetaSchema = z.object({
  title: z.string().trim().min(1).max(120), artist: z.string().trim().max(120).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  genre: z.string().trim().max(40).default(""),
  moods: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  isFeatured: z.boolean().default(false),
  featuredOrder: z.number().int().min(0).max(10000).default(0),
  suggestedStart: z.number().min(0).max(3600).default(0),
  coverUrl: z.string().trim().max(1000).refine((value) => !value || /^https:\/\//i.test(value), "Cover art must use HTTPS.").default(""),
  active: z.boolean().default(true),
});
// The legacy JSON upload is capped by the 16 MB request body. Real uploads go straight to Cloudinary (see /upload-signature + /finalize), which has no size limit of its own here.
const MAX_AUDIO_BYTES = 11 * 1024 * 1024;
const AUDIO_FOLDER = "meet-enihakole/ijambo-audio";
const MAX_AUDIO_SECONDS = 3600;
const MAX_COVER_BYTES = 2 * 1024 * 1024;

function detectAudioSignature(bytes: Buffer, extension: string): boolean {
  if (extension === "mp3") return bytes.subarray(0, 3).toString("ascii") === "ID3" || (bytes.length > 1 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
  if (extension === "m4a") return bytes.subarray(4, 8).toString("ascii") === "ftyp";
  if (extension === "wav") return bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE";
  if (extension === "ogg") return bytes.subarray(0, 4).toString("ascii") === "OggS";
  return false;
}
function detectImageSignature(bytes: Buffer, mime: string): boolean {
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "image/webp") return bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}
function signedCloudinaryUpload(dataUrl: string, resourceType: "image" | "video", folder: string, transformations = "") {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) throw new Error("Cloudinary credentials are not configured.");
  const timestamp = Math.floor(Date.now() / 1000);
  const signedParams = `${transformations ? `eager=${transformations}&` : ""}folder=${folder}&timestamp=${timestamp}`;
  const signature = crypto.createHash("sha1").update(`${signedParams}${apiSecret}`).digest("hex");
  const form = new FormData();
  form.append("file", dataUrl); form.append("api_key", apiKey); form.append("timestamp", String(timestamp));
  form.append("folder", folder); form.append("signature", signature);
  if (transformations) form.append("eager", transformations);
  return fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(45_000) });
}
async function removeCloudinaryAsset(publicId: string, resourceType: "image" | "video") {
  try {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() || "";
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim() || "";
    const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() || "";
    if (!cloudName || !apiKey || !apiSecret || !publicId) return;
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    await cloudinary.uploader.destroy(publicId, { resource_type: resourceType, type: "upload", invalidate: true });
  } catch (error) { console.warn("[ijambo-audio/cleanup] Cloudinary cleanup failed", error instanceof Error ? error.message : "unknown"); }
}
/**
 * Playback URL that keeps the ORIGINAL audio untouched (no bitrate cap, no re-encoding), so nothing is lost after upload.
 * Only OGG is converted, because iPhones cannot play it; that conversion uses a 320 kbps ceiling.
 */
function playbackUrlFor(secureUrl: string, extension: string) {
  if (extension === "ogg") return secureUrl.replace("/video/upload/", "/video/upload/ac_mp3,br_320k/").replace(/\.(mp3|m4a|wav|ogg)(?=($|\?))/i, ".mp3");
  return secureUrl;
}
function mimeTypeFor(extension: string) {
  return extension === "m4a" ? "audio/mp4" : extension === "wav" ? "audio/wav" : "audio/mpeg";
}
function safeTrack(track: any) {
  return { id: String(track._id), title: track.title, artist: track.artist || "", tags: track.tags || [], genre: track.genre || "", moods: track.moods || [], isFeatured: Boolean(track.isFeatured), featuredOrder: track.featuredOrder || 0, suggestedStart: track.suggestedStart || 0, coverUrl: track.coverUrl || "", audioUrl: track.audioUrl, duration: track.duration, waveform: track.waveform || [], usageCount: track.usageCount || 0, createdAt: track.createdAt };
}

router.get("/", searchLimiter, async (req, res) => {
  try {
    const page = Math.max(1, Math.min(100_000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(30, Number(req.query.limit) || 20));
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 80) : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim().slice(0, 32) : "";
    const genre = typeof req.query.genre === "string" ? req.query.genre.trim().slice(0, 40) : "";
    const mood = typeof req.query.mood === "string" ? req.query.mood.trim().slice(0, 32) : "";
    const favoritesOnly = req.query.favorites === "true";
    if (favoritesOnly && (!req.auth || req.auth.isGuest)) return res.status(401).json({ error: "Sign in to view your starred tracks." });
    const filter: Record<string, any> = { active: true, deletedAt: null };
    if (search) {
      const escaped = safeRegex(search);
      filter.$or = [{ title: { $regex: escaped, $options: "i" } }, { artist: { $regex: escaped, $options: "i" } }, { genre: { $regex: escaped, $options: "i" } }, { moods: { $regex: escaped, $options: "i" } }, { tags: { $regex: escaped, $options: "i" } }];
    }
    if (category) filter.tags = { $regex: `^${safeRegex(category)}$`, $options: "i" };
    if (genre) filter.genre = { $regex: `^${safeRegex(genre)}$`, $options: "i" };
    if (mood) filter.moods = { $regex: `^${safeRegex(mood)}$`, $options: "i" };
    if (favoritesOnly) {
      const favorites = await IjamboAudioFavorite.find({ user: req.auth!.userId }).select("audio").lean();
      filter._id = { $in: favorites.map((favorite: any) => favorite.audio) };
    }
    const sort: Record<string, 1 | -1> = req.query.sort === "popular"
      ? { usageCount: -1, createdAt: -1 }
      : { createdAt: -1, _id: -1 };
    const [tracks, total, popular, recent, featured] = await Promise.all([
      IjamboAudio.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount createdAt").lean(),
      IjamboAudio.countDocuments(filter),
      page === 1 && !search && !category && !genre && !mood && !favoritesOnly ? IjamboAudio.find({ active: true, deletedAt: null }).sort({ usageCount: -1, createdAt: -1 }).limit(6).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount createdAt").lean() : Promise.resolve([]),
      page === 1 && !search && !category && !genre && !mood && !favoritesOnly ? IjamboAudio.find({ active: true, deletedAt: null }).sort({ createdAt: -1 }).limit(6).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount createdAt").lean() : Promise.resolve([]),
      page === 1 && !search && !category && !genre && !mood && !favoritesOnly ? IjamboAudio.find({ active: true, deletedAt: null, isFeatured: true }).sort({ featuredOrder: 1, createdAt: -1 }).limit(8).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount createdAt").lean() : Promise.resolve([]),
    ]);
    const ids = [...tracks, ...popular, ...recent, ...featured].map((track: any) => track._id);
    const starred = req.auth && !req.auth.isGuest && ids.length ? await IjamboAudioFavorite.find({ user: req.auth.userId, audio: { $in: ids } }).select("audio").lean() : [];
    const starredIds = new Set(starred.map((item: any) => String(item.audio)));
    const withFavorite = (items: any[]) => items.map((track: any) => ({ ...safeTrack(track), isStarred: starredIds.has(String(track._id)) }));
    const [genres, moods] = page === 1 && !search && !favoritesOnly ? await Promise.all([
      IjamboAudio.distinct("genre", { active: true, deletedAt: null, genre: { $ne: "" } }),
      IjamboAudio.distinct("moods", { active: true, deletedAt: null }),
    ]) : [[], []];
    return res.json({ tracks: withFavorite(tracks), popular: withFavorite(popular), recent: withFavorite(recent), featured: withFavorite(featured), genres, moods, limits: { minClipSeconds: 5, maxClipSeconds: Math.max(5, Math.min(60, Math.floor(Number(process.env.IJAMBO_MAX_AUDIO_CLIP_SECONDS) || 30))) }, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (error) {
    console.error("[ijambo-audio/search] failed", error instanceof Error ? error.message : "unknown");
    return res.status(503).json({ error: "The audio library could not be loaded." });
  }
});

router.get("/manage", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (_req, res) => {
  try {
    const tracks = await IjamboAudio.find({}).sort({ createdAt: -1 }).limit(100).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount active deletedAt createdAt").lean();
    return res.json({ tracks: tracks.map((track: any) => ({ ...safeTrack(track), active: Boolean(track.active), deleted: Boolean(track.deletedAt) })) });
  } catch { return res.status(503).json({ error: "The audio library could not be loaded." }); }
});

router.get("/:id", requireRegisteredAuth, async (req, res) => {
  const id = getRouteId(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return res.status(404).json({ error: "Audio track not found." });
  try {
    // Retained hidden tracks remain readable to authorized creators so old posts can be edited without losing their waveform.
    const track = await IjamboAudio.findById(id).select("title artist tags genre moods isFeatured featuredOrder suggestedStart coverUrl audioUrl duration waveform usageCount createdAt active deletedAt").lean();
    if (!track) return res.status(404).json({ error: "Audio track not found." });
    if (!track.active || track.deletedAt) {
      const user = await User.findById(req.auth!.userId).select("email platformRole accountStatus canCreateIjambo").lean();
      const isAdmin = Boolean(user && user.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(user.email));
      if (!user || user.accountStatus !== "active" || (!isAdmin && user.canCreateIjambo !== true)) return res.status(404).json({ error: "Audio track not found." });
    }
    const isStarred = req.auth && !req.auth.isGuest
      ? Boolean(await IjamboAudioFavorite.exists({ user: req.auth.userId, audio: track._id }))
      : false;
    return res.json({ track: { ...safeTrack(track), active: Boolean(track.active), deleted: Boolean(track.deletedAt), isStarred }, limits: { minClipSeconds: 5, maxClipSeconds: Math.max(5, Math.min(60, Math.floor(Number(process.env.IJAMBO_MAX_AUDIO_CLIP_SECONDS) || 30))) } });
  } catch {
    return res.status(503).json({ error: "The audio track could not be loaded." });
  }
});

router.post("/", uploadLimiter, requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  const parsed = audioMetaSchema.safeParse(req.body?.metadata ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter a track title and valid audio details." });
  const filename = typeof req.body?.filename === "string" ? req.body.filename.trim().slice(0, 180) : "";
  const extension = filename.split(".").pop()?.toLowerCase() || "";
  if (!["mp3", "m4a", "wav", "ogg"].includes(extension)) return res.status(400).json({ error: "Only MP3, M4A, WAV, and OGG files are supported." });
  const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
  const match = dataUrl.match(/^data:audio\/(?:mpeg|mp4|m4a|x-m4a|wav|x-wav|vnd\.wave|ogg|aac|x-aac);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return res.status(400).json({ error: "The uploaded audio file has an invalid media type." });
  const bytes = Buffer.from(match[1], "base64");
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) return res.status(413).json({ error: "This upload path accepts files up to 11 MB. Larger files are sent directly and have no size limit." });
  if (!detectAudioSignature(bytes, extension)) return res.status(400).json({ error: "The file content does not match its audio extension." });
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: "Audio uploads need Cloudinary credentials on the server." });

  let audioPublicId = "";
  let coverPublicId = "";
  try {
    const uploadResponse = await signedCloudinaryUpload(dataUrl, "video", "meet-enihakole/ijambo-audio");
    const uploaded = await uploadResponse.json().catch(() => ({})) as { secure_url?: string; public_id?: string; duration?: number; error?: { message?: string } };
    audioPublicId = typeof uploaded.public_id === "string" ? uploaded.public_id : "";
    if (!uploadResponse.ok || !uploaded.secure_url || !audioPublicId) {
      if (audioPublicId) await removeCloudinaryAsset(audioPublicId, "video");
      return res.status(502).json({ error: uploaded.error?.message || "Cloudinary could not store the audio." });
    }
    let verifiedDuration = Number(uploaded.duration);
    if (!Number.isFinite(verifiedDuration) || verifiedDuration < 5 || verifiedDuration > MAX_AUDIO_SECONDS) {
      try { verifiedDuration = await probeAudioDurationSeconds(bytes); }
      catch (probeError) {
        await removeCloudinaryAsset(audioPublicId, "video");
        console.warn("[ijambo-audio/upload] duration probe failed", probeError instanceof Error ? probeError.message : "unknown");
        return res.status(502).json({ error: "The uploaded audio duration could not be verified. Please try the upload again." });
      }
    }
    if (!Number.isFinite(verifiedDuration) || verifiedDuration < 5 || verifiedDuration > MAX_AUDIO_SECONDS) {
      await removeCloudinaryAsset(audioPublicId, "video");
      return res.status(400).json({ error: "The audio must be between 5 seconds and 60 minutes long." });
    }
    const duration = Math.round(verifiedDuration * 100) / 100;
    // Waveform peaks are generated on the server from decoded mono PCM. No browser AudioContext is used.
    const waveform = await createAudioWaveformPeaks(uploaded.secure_url, duration);
    const playableUrl = playbackUrlFor(uploaded.secure_url, extension);

    let coverUrl = parsed.data.coverUrl || "";
    const coverDataUrl = typeof req.body?.coverDataUrl === "string" ? req.body.coverDataUrl : "";
    if (coverDataUrl) {
      const coverMatch = coverDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
      if (!coverMatch) { await removeCloudinaryAsset(audioPublicId, "video"); return res.status(400).json({ error: "Cover art must be a JPEG, PNG, or WebP image." }); }
      const coverBytes = Buffer.from(coverMatch[2], "base64");
      if (!coverBytes.length || coverBytes.length > MAX_COVER_BYTES || !detectImageSignature(coverBytes, coverMatch[1].toLowerCase())) {
        await removeCloudinaryAsset(audioPublicId, "video");
        return res.status(400).json({ error: "Cover art must be a valid image no larger than 2 MB." });
      }
      const coverResponse = await signedCloudinaryUpload(coverDataUrl, "image", "meet-enihakole/ijambo-covers", "c_fill,g_auto,w_320,h_320,q_auto,f_auto");
      const coverResult = await coverResponse.json().catch(() => ({})) as { secure_url?: string; public_id?: string; error?: { message?: string } };
      if (!coverResponse.ok || !coverResult.secure_url || !coverResult.public_id) {
        await removeCloudinaryAsset(audioPublicId, "video");
        return res.status(502).json({ error: coverResult.error?.message || "Cover art could not be stored." });
      }
      coverPublicId = coverResult.public_id;
      coverUrl = coverResult.secure_url.replace("/image/upload/", "/image/upload/c_fill,g_auto,w_320,h_320,q_auto,f_auto/");
    }

    const track = await IjamboAudio.create({
      ...parsed.data, coverUrl, suggestedStart: Math.min(parsed.data.suggestedStart, Math.max(0, duration - 5)),
      audioUrl: playableUrl, cloudinaryPublicId: audioPublicId, mimeType: mimeTypeFor(extension), duration, waveform,
    });
    return res.status(201).json({ track: safeTrack(track.toObject()) });
  } catch (error) {
    if (audioPublicId) await removeCloudinaryAsset(audioPublicId, "video");
    if (coverPublicId) await removeCloudinaryAsset(coverPublicId, "image");
    console.error("[ijambo-audio/upload] failed", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: error instanceof Error && error.message.includes("FFmpeg") ? "Server audio waveform processing is unavailable. Configure FFMPEG_PATH or install FFmpeg on the API service." : "The audio upload did not complete." });
  }
});

/** Step 1 of a direct upload: the browser receives a short-lived signature and sends the file straight to Cloudinary (any size, in chunks). */
router.post("/upload-signature", uploadLimiter, requireAuth, requireRegisteredAuth, requireSystemAdmin, (_req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: "Audio uploads need Cloudinary credentials on the server." });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash("sha1").update(`folder=${AUDIO_FOLDER}&timestamp=${timestamp}${apiSecret}`).digest("hex");
  return res.json({ cloudName, apiKey, timestamp, folder: AUDIO_FOLDER, signature, uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/video/upload` });
});

/** Step 2: the file is already on Cloudinary. Verify it there (never trust the browser), build the waveform and save the track. */
router.post("/finalize", uploadLimiter, requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  const parsed = audioMetaSchema.safeParse(req.body?.metadata ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Enter a track title and valid audio details." });
  const publicId = typeof req.body?.publicId === "string" ? req.body.publicId.trim() : "";
  const filename = typeof req.body?.filename === "string" ? req.body.filename.trim().slice(0, 180) : "";
  const extension = filename.split(".").pop()?.toLowerCase() || "";
  if (!["mp3", "m4a", "wav", "ogg"].includes(extension)) return res.status(400).json({ error: "Only MP3, M4A, WAV, and OGG files are supported." });
  if (!publicId.startsWith(`${AUDIO_FOLDER}/`) || publicId.length > 300 || /[^A-Za-z0-9_\-/.]/.test(publicId)) return res.status(400).json({ error: "The uploaded audio reference is invalid." });
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: "Audio uploads need Cloudinary credentials on the server." });

  let coverPublicId = "";
  try {
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    const asset = await cloudinary.api.resource(publicId, { resource_type: "video", type: "upload" }) as { secure_url?: string; duration?: number | string };
    let verifiedDuration = Number(asset.duration);
    const secureUrl = typeof asset.secure_url === "string" ? asset.secure_url : "";
    let hostname = "";
    try { hostname = new URL(secureUrl).hostname; } catch { /* handled below */ }
    if (!secureUrl || hostname !== "res.cloudinary.com") { await removeCloudinaryAsset(publicId, "video"); return res.status(502).json({ error: "The uploaded audio could not be verified." }); }
    if (!Number.isFinite(verifiedDuration) || verifiedDuration < 5 || verifiedDuration > MAX_AUDIO_SECONDS) {
      try { verifiedDuration = await probeAudioDurationSeconds(secureUrl); }
      catch (probeError) {
        await removeCloudinaryAsset(publicId, "video");
        console.warn("[ijambo-audio/finalize] duration probe failed", probeError instanceof Error ? probeError.message : "unknown");
        return res.status(502).json({ error: "The uploaded audio duration could not be verified. Please try the upload again." });
      }
    }
    if (!Number.isFinite(verifiedDuration) || verifiedDuration < 5 || verifiedDuration > MAX_AUDIO_SECONDS) {
      await removeCloudinaryAsset(publicId, "video");
      return res.status(400).json({ error: "The audio must be between 5 seconds and 60 minutes long." });
    }
    const duration = Math.round(verifiedDuration * 100) / 100;
    // Waveform peaks come from the server (ffmpeg reads the stored file by URL), so the browser never decodes a whole track.
    const waveform = await createAudioWaveformPeaks(secureUrl, duration);

    let coverUrl = parsed.data.coverUrl || "";
    const coverDataUrl = typeof req.body?.coverDataUrl === "string" ? req.body.coverDataUrl : "";
    if (coverDataUrl) {
      const coverMatch = coverDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
      if (!coverMatch) { await removeCloudinaryAsset(publicId, "video"); return res.status(400).json({ error: "Cover art must be a JPEG, PNG, or WebP image." }); }
      const coverBytes = Buffer.from(coverMatch[2], "base64");
      if (!coverBytes.length || coverBytes.length > MAX_COVER_BYTES || !detectImageSignature(coverBytes, coverMatch[1].toLowerCase())) {
        await removeCloudinaryAsset(publicId, "video");
        return res.status(400).json({ error: "Cover art must be a valid image no larger than 2 MB." });
      }
      const coverResponse = await signedCloudinaryUpload(coverDataUrl, "image", "meet-enihakole/ijambo-covers", "c_fill,g_auto,w_320,h_320,q_auto,f_auto");
      const coverResult = await coverResponse.json().catch(() => ({})) as { secure_url?: string; public_id?: string; error?: { message?: string } };
      if (!coverResponse.ok || !coverResult.secure_url || !coverResult.public_id) {
        await removeCloudinaryAsset(publicId, "video");
        return res.status(502).json({ error: coverResult.error?.message || "Cover art could not be stored." });
      }
      coverPublicId = coverResult.public_id;
      coverUrl = coverResult.secure_url.replace("/image/upload/", "/image/upload/c_fill,g_auto,w_320,h_320,q_auto,f_auto/");
    }

    const track = await IjamboAudio.create({
      ...parsed.data, coverUrl, suggestedStart: Math.min(parsed.data.suggestedStart, Math.max(0, duration - 5)),
      audioUrl: playbackUrlFor(secureUrl, extension), cloudinaryPublicId: publicId, mimeType: mimeTypeFor(extension), duration, waveform,
    });
    return res.status(201).json({ track: safeTrack(track.toObject()) });
  } catch (error) {
    await removeCloudinaryAsset(publicId, "video");
    if (coverPublicId) await removeCloudinaryAsset(coverPublicId, "image");
    console.error("[ijambo-audio/finalize] failed", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: error instanceof Error && error.message.includes("FFmpeg") ? "Server audio waveform processing is unavailable. Configure FFMPEG_PATH or install FFmpeg on the API service." : "The audio could not be finished. Please try the upload again." });
  }
});

router.post("/:id/favorite", favoriteLimiter, requireAuth, requireRegisteredAuth, async (req, res) => {
  const id = getRouteId(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return res.status(404).json({ error: "Audio track not found." });
  try {
    const track = await IjamboAudio.findOne({ _id: id, active: true, deletedAt: null }).select("_id").lean();
    if (!track) return res.status(404).json({ error: "Audio track not found." });
    try { await IjamboAudioFavorite.updateOne({ audio: track._id, user: req.auth!.userId }, { $setOnInsert: { audio: track._id, user: req.auth!.userId } }, { upsert: true }); }
    catch (error) { if ((error as { code?: number }).code !== 11000) throw error; }
    return res.json({ isStarred: true });
  } catch { return res.status(500).json({ error: "Could not star this track." }); }
});

router.delete("/:id/favorite", favoriteLimiter, requireAuth, requireRegisteredAuth, async (req, res) => {
  const id = getRouteId(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return res.status(404).json({ error: "Audio track not found." });
  try {
    await IjamboAudioFavorite.deleteOne({ audio: id, user: req.auth!.userId });
    return res.json({ isStarred: false });
  } catch { return res.status(500).json({ error: "Could not unstar this track." }); }
});

router.patch("/:id", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  const id = getRouteId(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return res.status(404).json({ error: "Audio track not found." });
  const parsed = audioMetaSchema.partial().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the track details." });
  try {
    const track = await IjamboAudio.findByIdAndUpdate(id, { $set: parsed.data }, { new: true, runValidators: true });
    if (!track || track.deletedAt) return res.status(404).json({ error: "Audio track not found." });
    return res.json({ track: safeTrack(track.toObject()) });
  } catch { return res.status(500).json({ error: "The track could not be updated." }); }
});

router.delete("/:id", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  const id = getRouteId(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return res.status(404).json({ error: "Audio track not found." });
  try {
    // Soft deletion intentionally retains the playable URL: existing published posts continue to work.
    const track = await IjamboAudio.findByIdAndUpdate(id, { $set: { active: false, deletedAt: new Date() } }, { new: true });
    if (!track) return res.status(404).json({ error: "Audio track not found." });
    return res.json({ success: true, existingPostsKeepAudio: true });
  } catch { return res.status(500).json({ error: "The track could not be removed." }); }
});

export default router;
