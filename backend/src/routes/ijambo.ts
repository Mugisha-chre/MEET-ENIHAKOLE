import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { optionalAuth, requireRegisteredAuth, isAllowlistedSystemAdminEmail } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { IjamboPost } from "../models/IjamboPost.js";
import { IjamboLike } from "../models/IjamboLike.js";
import { IjamboAudio } from "../models/IjamboAudio.js";
import { IJAMBO_BACKGROUNDS, DEFAULT_IJAMBO_BACKGROUND_ID } from "../../../frontend/shared/ijamboBackgrounds.js";

const router = Router();
router.use(optionalAuth);
const backgroundIds = new Set(IJAMBO_BACKGROUNDS.map((background) => background.id));
const MAX_AUDIO_CLIP_SECONDS = Math.max(5, Math.min(60, Math.floor(Number(process.env.IJAMBO_MAX_AUDIO_CLIP_SECONDS) || 30)));
// One-time, id-scoped migration removes the six examples inserted by the former empty-feed fallback.
// Their legacy background definitions remain in the shared registry and are not touched.
const retiredSeedPostIds = ["zaburi-23-1", "zaburi-119-105", "yohani-8-12", "zaburi-27-14", "matayo-11-28", "isaya-41-10"];
let retiredSeedCleanup: Promise<void> | null = null;
const cleanRetiredSeedPosts = () => {
  if (!retiredSeedCleanup) {
    retiredSeedCleanup = (async () => {
      await IjamboLike.deleteMany({ post: { $in: retiredSeedPostIds } });
      await IjamboPost.deleteMany({ _id: { $in: retiredSeedPostIds } });
    })().catch((error) => { retiredSeedCleanup = null; throw error; });
  }
  return retiredSeedCleanup;
};
router.use((_req, _res, next) => { void cleanRetiredSeedPosts().then(() => next()).catch(next); });
const isSafePostId = (value: string) => /^[a-zA-Z0-9_-]{2,100}$/.test(value);
function getSafePostId(req: Request): string | null {
  const value = req.params.id;
  return typeof value === "string" && isSafePostId(value) ? value : null;
}
const createLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
const likeLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false });
const postParams = z.object({
  backgroundId: z.string().max(40).optional(),
  text: z.string().trim().min(1).max(500),
  reference: z.string().trim().max(100).default(""),
  caption: z.string().trim().max(500).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).max(8).default([]),
  layers: z.array(z.object({
    id: z.string().min(1).max(80), type: z.enum(["text", "circle", "rectangle", "square"]).default("text"), source: z.enum(["reference", "caption", "tags"]).optional(), text: z.string().max(500),
    x: z.number().min(0).max(100), y: z.number().min(0).max(100), scale: z.number().min(.25).max(4).default(1),
    shapeWidth: z.number().min(4).max(90).optional(), shapeHeight: z.number().min(2).max(90).optional(), shapeOpacity: z.number().min(0).max(1).optional(),
    rotation: z.number().min(-180).max(180).default(0),
    style: z.object({
      fontFamily: z.enum(["Lora", "Manrope", "Arial", "Georgia"]).default("Lora"), fontSize: z.number().min(2).max(18).default(7),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#ffffff"), align: z.enum(["left", "center", "right"]).default("center"),
      weight: z.enum(["400", "500", "600", "700", "800"]).default("700"),
    }).default({}),
  })).max(24).default([]),
  audioId: z.string().regex(/^[a-f\d]{24}$/i).nullable().optional(),
  audioStart: z.number().min(0).max(3600).optional(),
  audioEnd: z.number().min(0).max(3600).optional(),
  audioDisplay: z.enum(["none", "chip", "sticker"]).optional(),
  audioChipX: z.number().min(0).max(100).nullable().optional(),
  audioChipY: z.number().min(0).max(100).nullable().optional(),
  audioChipScale: z.number().min(0.3).max(4).nullable().optional(),
  audioChipRotation: z.number().min(-360).max(360).nullable().optional(),
});

function isAdmin(req: Request): boolean {
  return Boolean(req.auth && !req.auth.isGuest && req.auth.platformRole === "system_admin" && isAllowlistedSystemAdminEmail(req.auth.email));
}
function warmIjamboShareImage(postId: string, updatedAt: Date | string | undefined) {
  const configuredSite = (process.env.PUBLIC_SITE_URL || process.env.FRONTEND_APP_URL || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(configuredSite)) return;
  const timestamp = updatedAt ? new Date(String(updatedAt)).getTime() : Date.now();
  const version = Number.isFinite(timestamp) ? timestamp : Date.now();
  const url = `${configuredSite}/api/ijambo-image/${encodeURIComponent(postId)}?v=${version}`;
  // Warm the versioned Vercel CDN image after commit; publishing is never held open by OG rendering.
  void fetch(url, { headers: { accept: "image/png" }, signal: AbortSignal.timeout(8000) })
    .then(async (response) => { if (!response.ok) console.warn(`[ijambo/share-warm] image cache warm returned ${response.status}`); await response.body?.cancel().catch(() => undefined); })
    .catch((error) => console.warn("[ijambo/share-warm] deferred image warm failed", error instanceof Error ? error.message : "unknown"));
}
async function requireCreator(req: Request, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.isGuest) return res.status(401).json({ error: "Sign in to create Ijambo posts." });
  try {
    const user = await User.findById(req.auth.userId).select("email platformRole accountStatus canCreateIjambo").lean();
    // Every active signed-in account may create Ijambo posts (no per-user permission any more).
    if (!user || user.accountStatus !== "active") {
      return res.status(403).json({ error: "Your account is not active, so it cannot create Ijambo posts." });
    }
    next();
  } catch { return res.status(503).json({ error: "Could not verify Ijambo creator permission. Please try again." }); }
}
function postJson(post: any, likeCount: number, likedByMe: boolean, audio: any = null) {
  return {
    id: String(post._id), creatorId: String(post.creator), creatorName: post.creatorName,
    backgroundId: backgroundIds.has(post.backgroundId) ? post.backgroundId : DEFAULT_IJAMBO_BACKGROUND_ID,
    layers: post.layers || [], text: post.text, reference: post.reference || "", caption: post.caption || "", tags: post.tags || [],
    audio: audio ? { id: String(audio._id), title: audio.title, artist: audio.artist, tags: audio.tags || [], genre: audio.genre || "", moods: audio.moods || [], suggestedStart: audio.suggestedStart || 0, coverUrl: audio.coverUrl || "", audioUrl: audio.audioUrl, duration: audio.duration } : null,
    audioId: post.audioId ? String(post.audioId) : null, audioStart: post.audioStart || 0, audioEnd: post.audioEnd || 0, audioDisplay: post.audioDisplay || "chip", audioChipX: post.audioChipX ?? null, audioChipY: post.audioChipY ?? null, audioChipScale: post.audioChipScale ?? null, audioChipRotation: post.audioChipRotation ?? null,
    likes: likeCount, likedByMe, publishedAt: post.publishedAt || post.createdAt, updatedAt: post.updatedAt || post.publishedAt || post.createdAt,
  };
}
async function countsFor(posts: any[], userId?: string) {
  const ids = posts.map((post) => post._id);
  if (!ids.length) return { counts: new Map<string, number>(), liked: new Set<string>() };
  const rows = await IjamboLike.aggregate([{ $match: { post: { $in: ids } } }, { $group: { _id: "$post", count: { $sum: 1 } } }]);
  const counts = new Map<string, number>(rows.map((row: any) => [String(row._id), Number(row.count)]));
  const likedRows = userId ? await IjamboLike.find({ post: { $in: ids }, user: userId }).select("post").lean() : [];
  return { counts, liked: new Set(likedRows.map((row: any) => String(row.post))) };
}

router.get("/", async (req, res) => {
  try {
    const page = Math.max(1, Math.min(100_000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 10));
    const total = await IjamboPost.countDocuments();
    const posts = await IjamboPost.find({}).sort({ publishedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean();
    const userId = req.auth && !req.auth.isGuest ? req.auth.userId : undefined;
    const [{ counts, liked }] = await Promise.all([countsFor(posts, userId)]);
    const audioIds = posts.map((post: any) => post.audioId).filter(Boolean);
    const audioRows = audioIds.length ? await IjamboAudio.find({ _id: { $in: audioIds } }).select("title artist tags genre moods suggestedStart coverUrl audioUrl duration").lean() : [];
    const audioMap = new Map(audioRows.map((audio: any) => [String(audio._id), audio]));
    return res.json({ posts: posts.map((post: any) => postJson(post, counts.get(String(post._id)) || 0, liked.has(String(post._id)), post.audioId ? audioMap.get(String(post.audioId)) : null)), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (error) {
    console.error("[ijambo/feed] failed", error instanceof Error ? error.message : "unknown");
    return res.status(503).json({ error: "Ijambo posts could not be loaded." });
  }
});

// Public, compact payload used by the Vercel social-preview renderer; private user data is never returned.
router.get("/:id/share-data", async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  try {
    const post = await IjamboPost.findById(postId).lean();
    if (!post) return res.status(404).json({ error: "Post not found." });
    const [likeCount, audio] = await Promise.all([
      IjamboLike.countDocuments({ post: post._id }),
      post.audioId ? IjamboAudio.findOne({ _id: post.audioId }).select("title artist tags genre moods suggestedStart coverUrl audioUrl duration").lean() : null,
    ]);
    res.setHeader("Cache-Control", "public, max-age=30");
    return res.json({ post: postJson(post, likeCount, false, audio) });
  } catch { return res.status(503).json({ error: "Preview data unavailable." }); }
});

router.get("/:id", async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  try {
    const post = await IjamboPost.findById(postId).lean();
    if (!post) return res.status(404).json({ error: "Post not found." });
    const userId = req.auth && !req.auth.isGuest ? req.auth.userId : undefined;
    const [likeCount, liked, audio] = await Promise.all([
      IjamboLike.countDocuments({ post: post._id }),
      userId ? IjamboLike.exists({ post: post._id, user: userId }) : null,
      post.audioId ? IjamboAudio.findOne({ _id: post.audioId }).select("title artist tags genre moods suggestedStart coverUrl audioUrl duration").lean() : null,
    ]);
    return res.json({ post: postJson(post, likeCount, Boolean(liked), audio) });
  } catch { return res.status(503).json({ error: "This post could not be loaded." }); }
});

router.post("/", createLimiter, requireRegisteredAuth, requireCreator, async (req, res) => {
  const parsed = postParams.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the post text, background, layers, and audio selection." });
  const input = parsed.data;
  const backgroundId = input.backgroundId || DEFAULT_IJAMBO_BACKGROUND_ID;
  if (!backgroundIds.has(backgroundId)) return res.status(400).json({ error: "This background is not available." });
  try {
    const user = await User.findById(req.auth!.userId).select("displayName accountStatus").lean();
    if (!user || user.accountStatus !== "active") return res.status(403).json({ error: "Your account cannot publish Ijambo posts." });
    let audio: any = null;
    if (input.audioId) {
      audio = await IjamboAudio.findOne({ _id: input.audioId, active: true, deletedAt: null });
      if (!audio) return res.status(400).json({ error: "The selected audio track is no longer available." });
      const start = input.audioStart ?? Math.min(audio.duration, audio.suggestedStart || 0);
      const end = input.audioEnd ?? Math.min(audio.duration, start + 15);
      if (end <= start || end - start < 5 || end - start > MAX_AUDIO_CLIP_SECONDS || end > audio.duration) return res.status(400).json({ error: `Choose a valid audio clip between 5 and ${MAX_AUDIO_CLIP_SECONDS} seconds.` });
    }
    const defaultAudioStart = audio ? Math.min(Math.max(0, audio.duration - 5), audio.suggestedStart || 0) : 0;
    const defaultAudioEnd = audio ? Math.min(audio.duration, defaultAudioStart + Math.min(15, MAX_AUDIO_CLIP_SECONDS)) : 0;
    const [post] = await IjamboPost.create([{
      _id: new mongoose.Types.ObjectId().toString(), creator: req.auth!.userId, creatorName: user.displayName, backgroundId, layers: input.layers,
      text: input.text, reference: input.reference, caption: input.caption, tags: input.tags,
      audioId: audio?._id || null, audioStart: input.audioStart ?? defaultAudioStart, audioEnd: input.audioEnd ?? defaultAudioEnd, audioDisplay: input.audioDisplay || "chip", audioChipX: input.audioChipX ?? null, audioChipY: input.audioChipY ?? null, audioChipScale: input.audioChipScale ?? null, audioChipRotation: input.audioChipRotation ?? null,
    }]);
    if (!post) return res.status(500).json({ error: "The post could not be published." });
    if (audio) await IjamboAudio.updateOne({ _id: audio._id }, { $inc: { usageCount: 1 } });
    warmIjamboShareImage(String(post._id), post.updatedAt);
    return res.status(201).json({ post: postJson(post.toObject(), 0, false, audio) });
  } catch (error) {
    console.error("[ijambo/create] failed", error instanceof Error ? error.message : "unknown");
    return res.status(500).json({ error: "The post could not be published." });
  }
});

router.patch("/:id", requireRegisteredAuth, requireCreator, async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  const parsed = postParams.partial().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Check the post content and selected background." });
  try {
    const post = await IjamboPost.findById(postId);
    if (!post) return res.status(404).json({ error: "Post not found." });
    if (String(post.creator) !== req.auth!.userId && !isAdmin(req)) return res.status(403).json({ error: "You can only edit your own posts." });
    const input = parsed.data;
    const previousAudioId = post.audioId ? String(post.audioId) : "";
    if (input.backgroundId && !backgroundIds.has(input.backgroundId)) return res.status(400).json({ error: "This background is not available." });
    if (input.audioId !== undefined) {
      if (input.audioId) {
        const sameTrack = previousAudioId === input.audioId;
        const audio = await IjamboAudio.findOne({
          _id: input.audioId,
          $or: [{ active: true, deletedAt: null }, { _id: previousAudioId }],
        });
        if (!audio) return res.status(400).json({ error: "The selected audio track is no longer available." });
        const start = input.audioStart ?? (sameTrack ? post.audioStart : 0);
        const end = input.audioEnd ?? (sameTrack ? post.audioEnd : Math.min(audio.duration, Math.min(15, MAX_AUDIO_CLIP_SECONDS)));
        if (end <= start || end - start < 5 || end - start > MAX_AUDIO_CLIP_SECONDS || end > audio.duration) return res.status(400).json({ error: `Choose a valid audio clip between 5 and ${MAX_AUDIO_CLIP_SECONDS} seconds.` });
        post.audioStart = start;
        post.audioEnd = end;
      } else {
        post.audioStart = 0;
        post.audioEnd = 0;
      }
      post.audioId = input.audioId ? new mongoose.Types.ObjectId(input.audioId) : null;
    } else if (post.audioId && (input.audioStart !== undefined || input.audioEnd !== undefined)) {
      const audio = await IjamboAudio.findById(post.audioId).select("duration").lean();
      if (!audio) return res.status(400).json({ error: "The selected audio track is no longer available." });
      const start = input.audioStart ?? post.audioStart; const end = input.audioEnd ?? post.audioEnd;
      if (end <= start || end - start < 5 || end - start > MAX_AUDIO_CLIP_SECONDS || end > audio.duration) return res.status(400).json({ error: `Choose a valid audio clip between 5 and ${MAX_AUDIO_CLIP_SECONDS} seconds.` });
    }
    for (const field of ["backgroundId", "layers", "text", "reference", "caption", "tags", "audioStart", "audioEnd", "audioDisplay", "audioChipX", "audioChipY", "audioChipScale", "audioChipRotation"] as const) {
      if (input[field] !== undefined) (post as any)[field] = input[field];
    }
    post.updatedAt = new Date();
    await post.save();
    warmIjamboShareImage(String(post._id), post.updatedAt);
    const nextAudioId = post.audioId ? String(post.audioId) : "";
    if (previousAudioId !== nextAudioId) {
      if (previousAudioId) await IjamboAudio.updateOne({ _id: previousAudioId, usageCount: { $gt: 0 } }, { $inc: { usageCount: -1 } });
      if (nextAudioId) await IjamboAudio.updateOne({ _id: nextAudioId }, { $inc: { usageCount: 1 } });
    }
    const [likeCount, liked, audio] = await Promise.all([IjamboLike.countDocuments({ post: post._id }), IjamboLike.exists({ post: post._id, user: req.auth!.userId }), post.audioId ? IjamboAudio.findById(post.audioId).select("title artist tags genre moods suggestedStart coverUrl audioUrl duration").lean() : null]);
    return res.json({ post: postJson(post.toObject(), likeCount, Boolean(liked), audio) });
  } catch (error) {
    console.error("[ijambo/update] failed", error instanceof Error ? error.message : "unknown");
    return res.status(500).json({ error: "The post could not be updated." });
  }
});

router.delete("/:id", requireRegisteredAuth, requireCreator, async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  try {
    const post = await IjamboPost.findById(postId);
    if (!post) return res.status(404).json({ error: "Post not found." });
    if (String(post.creator) !== req.auth!.userId && !isAdmin(req)) return res.status(403).json({ error: "You can only delete your own posts." });
    // Explicit cascade keeps like counts consistent and prevents orphaned (post,user) pairs.
    await IjamboLike.deleteMany({ post: post._id });
    await IjamboPost.deleteOne({ _id: post._id });
    if (post.audioId) await IjamboAudio.updateOne({ _id: post.audioId, usageCount: { $gt: 0 } }, { $inc: { usageCount: -1 } });
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: "The post could not be deleted." }); }
});

router.post("/:id/like", likeLimiter, requireRegisteredAuth, async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  try {
    const post = await IjamboPost.findById(postId).select("_id").lean();
    if (!post) return res.status(404).json({ error: "Post not found." });
    try { await IjamboLike.updateOne({ post: post._id, user: req.auth!.userId }, { $setOnInsert: { post: post._id, user: req.auth!.userId } }, { upsert: true }); }
    catch (error) { if ((error as { code?: number }).code !== 11000) throw error; }
    const [likeCount, liked] = await Promise.all([IjamboLike.countDocuments({ post: post._id }), IjamboLike.exists({ post: post._id, user: req.auth!.userId })]);
    return res.json({ likeCount, likedByMe: Boolean(liked) });
  } catch { return res.status(500).json({ error: "Could not like this post." }); }
});

router.delete("/:id/like", likeLimiter, requireRegisteredAuth, async (req, res) => {
  const postId = getSafePostId(req);
  if (!postId) return res.status(404).json({ error: "Post not found." });
  try {
    const post = await IjamboPost.findById(postId).select("_id").lean();
    if (!post) return res.status(404).json({ error: "Post not found." });
    await IjamboLike.deleteOne({ post: post._id, user: req.auth!.userId });
    const likeCount = await IjamboLike.countDocuments({ post: post._id });
    return res.json({ likeCount, likedByMe: false });
  } catch { return res.status(500).json({ error: "Could not remove this like." }); }
});

export default router;
