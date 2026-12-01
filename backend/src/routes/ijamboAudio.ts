import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { optionalAuth, requireAuth, requireRegisteredAuth, requireSystemAdmin } from "../middleware/auth.js";
import { IjamboAudio } from "../models/IjamboAudio.js";

const router = Router();
router.use(optionalAuth);
const searchLimiter = rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: "draft-7", legacyHeaders: false });
const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false });
const safeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const audioMetaSchema = z.object({
  title: z.string().trim().min(1).max(120), artist: z.string().trim().max(120).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  coverUrl: z.string().trim().max(1000).refine((value) => !value || /^https:\/\//i.test(value), "Cover art must use HTTPS.").default(""),
  active: z.boolean().default(true),
});
const MAX_AUDIO_BYTES = 7 * 1024 * 1024;

function detectAudioSignature(bytes: Buffer, extension: string): boolean {
  if (extension === "mp3") return bytes.subarray(0, 3).toString("ascii") === "ID3" || (bytes.length > 1 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
  if (extension === "m4a") return bytes.subarray(4, 8).toString("ascii") === "ftyp";
  if (extension === "wav") return bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE";
  if (extension === "ogg") return bytes.subarray(0, 4).toString("ascii") === "OggS";
  return false;
}
function safeTrack(track: any) {
  return { id: String(track._id), title: track.title, artist: track.artist || "", tags: track.tags || [], coverUrl: track.coverUrl || "", audioUrl: track.audioUrl, duration: track.duration, waveform: track.waveform || [], usageCount: track.usageCount || 0, createdAt: track.createdAt };
}

router.get("/", searchLimiter, async (req, res) => {
  try {
    const page = Math.max(1, Math.min(100_000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(30, Number(req.query.limit) || 20));
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 80) : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim().slice(0, 32) : "";
    const sort: Record<string, 1 | -1> = req.query.sort === "popular"
      ? { usageCount: -1, createdAt: -1 }
      : { createdAt: -1, _id: -1 };
    const filter: Record<string, any> = { active: true, deletedAt: null };
    if (search) {
      const escaped = safeRegex(search);
      filter.$or = [{ title: { $regex: escaped, $options: "i" } }, { artist: { $regex: escaped, $options: "i" } }, { tags: { $regex: escaped, $options: "i" } }];
    }
    if (category) filter.tags = { $regex: `^${safeRegex(category)}$`, $options: "i" };
    const [tracks, total, popular, recent] = await Promise.all([
      IjamboAudio.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).select("title artist tags coverUrl audioUrl duration waveform usageCount createdAt").lean(),
      IjamboAudio.countDocuments(filter),
      page === 1 && !search && !category ? IjamboAudio.find({ active: true, deletedAt: null }).sort({ usageCount: -1, createdAt: -1 }).limit(6).select("title artist tags coverUrl audioUrl duration waveform usageCount createdAt").lean() : Promise.resolve([]),
      page === 1 && !search && !category ? IjamboAudio.find({ active: true, deletedAt: null }).sort({ createdAt: -1 }).limit(6).select("title artist tags coverUrl audioUrl duration waveform usageCount createdAt").lean() : Promise.resolve([]),
    ]);
    return res.json({ tracks: tracks.map(safeTrack), popular: popular.map(safeTrack), recent: recent.map(safeTrack), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (error) {
    console.error("[ijambo-audio/search] failed", error instanceof Error ? error.message : "unknown");
    return res.status(503).json({ error: "The audio library could not be loaded." });
  }
});

router.get("/manage", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (_req, res) => {
  try {
    const tracks = await IjamboAudio.find({}).sort({ createdAt: -1 }).limit(100).select("title artist tags coverUrl audioUrl duration waveform usageCount active deletedAt createdAt").lean();
    return res.json({ tracks: tracks.map((track: any) => ({ ...safeTrack(track), active: Boolean(track.active), deleted: Boolean(track.deletedAt) })) });
  } catch { return res.status(503).json({ error: "The audio library could not be loaded." }); }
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
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) return res.status(413).json({ error: "Audio files must be 7 MB or smaller." });
  if (!detectAudioSignature(bytes, extension)) return res.status(400).json({ error: "The file content does not match its audio extension." });
  const waveform = Array.isArray(req.body?.waveform) ? req.body.waveform.slice(0, 600).map(Number) : [];
  if (waveform.length < 16 || waveform.some((value: number) => !Number.isFinite(value) || value < 0 || value > 1)) return res.status(400).json({ error: "Waveform peaks could not be generated for this audio file." });

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: "Audio uploads need Cloudinary credentials on the server." });
  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = "meet-enihakole/ijambo-audio";
    const signature = crypto.createHash("sha1").update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`).digest("hex");
    const form = new FormData();
    form.append("file", dataUrl);
    form.append("api_key", apiKey);
    form.append("timestamp", String(timestamp));
    form.append("folder", folder);
    form.append("signature", signature);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/video/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(45_000) });
    const result = await response.json().catch(() => ({})) as { secure_url?: string; public_id?: string; duration?: number; error?: { message?: string } };
    if (!response.ok || !result.secure_url || !result.public_id || !Number.isFinite(result.duration) || Number(result.duration) <= 0) {
      return res.status(502).json({ error: result.error?.message || "Cloudinary could not store or read the uploaded audio duration." });
    }
    // Cloudinary stores the source in durable media storage and generates a compressed MP3 derivative on delivery.
    const playableUrl = result.secure_url.replace("/video/upload/", "/video/upload/ac_mp3,br_128k/").replace(/\.(mp3|m4a|wav|ogg)(?=($|\?))/i, ".mp3");
    const track = await IjamboAudio.create({ ...parsed.data, audioUrl: playableUrl, cloudinaryPublicId: result.public_id, mimeType: "audio/mpeg", duration: Math.round(Number(result.duration) * 100) / 100, waveform });
    return res.status(201).json({ track: safeTrack(track.toObject()) });
  } catch (error) {
    console.error("[ijambo-audio/upload] failed", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: "The audio upload did not complete." });
  }
});

router.patch("/:id", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  const parsed = audioMetaSchema.partial().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the track details." });
  try {
    const track = await IjamboAudio.findByIdAndUpdate(req.params.id, { $set: parsed.data }, { new: true, runValidators: true });
    if (!track || track.deletedAt) return res.status(404).json({ error: "Audio track not found." });
    return res.json({ track: safeTrack(track.toObject()) });
  } catch { return res.status(500).json({ error: "The track could not be updated." }); }
});

router.delete("/:id", requireAuth, requireRegisteredAuth, requireSystemAdmin, async (req, res) => {
  try {
    // Soft deletion intentionally retains the playable URL: existing published posts continue to work.
    const track = await IjamboAudio.findByIdAndUpdate(req.params.id, { $set: { active: false, deletedAt: new Date() } }, { new: true });
    if (!track) return res.status(404).json({ error: "Audio track not found." });
    return res.json({ success: true, existingPostsKeepAudio: true });
  } catch { return res.status(500).json({ error: "The track could not be removed." }); }
});

export default router;
