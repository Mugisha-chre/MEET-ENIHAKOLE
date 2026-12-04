import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { Bookmark, Heart, Menu, Pencil, Share2, Trash2, Volume2, VolumeX } from "lucide-react";
import type { IjamboPost } from "./ijamboPosts";
import { ijamboAudioEngine, type IjamboAudioStatus } from "./ijamboAudioEngine";
import { api, getRegisteredAuthToken } from "./api";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import { askConfirm } from "./dialogs";
import { IjamboSkeleton } from "./IjamboSkeleton";
const IjamboStudio = lazy(() => import("./IjamboStudio").then((module) => ({ default: module.IjamboStudio })));
import { LEGACY_BACKGROUND_BY_THEME, resolveIjamboBackground } from "../shared/ijamboBackgrounds";

const SAVES_KEY = "ijambo-saves";
const MUTED_KEY = "ijambo-audio-muted";
const DOUBLE_TAP_MS = 300;

// Phone status-bar colour for each card style (the colour at the very top of that card), so the bar blends into the card and changes as you swipe.
const BAR_COLORS: Record<string, string> = { burgundy: "#912647", cream: "#fbf7f3", sunrise: "#1c1933", midnight: "#1d1a4b", royal: "#17236b", end: "#280e1a" };

// Every visit gets a fresh random order. A shared link (/ijambo/<id>) only counts the first time the app is opened, never when coming back from another page.
let ijamboVisitedThisSession = false;
let ijamboKnownTotalPages = 1;
function shuffled<T>(items: T[]): T[] {
  const list = items.slice();
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
  return list;
}

function readList(key: string): string[] {
  try { const raw = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(raw) ? raw.filter((v) => typeof v === "string") : []; } catch { return []; }
}
function writeList(key: string, value: string[]) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } }
function compact(n: number) { return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}K` : String(n); }
function toast(message: string) { window.dispatchEvent(new CustomEvent("meet-toast", { detail: { message } })); }
function normalizeIjamboPost(item: any): IjamboPost {
  const background = resolveIjamboBackground(item.backgroundId);
  const theme = background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, IjamboPost["theme"]>)[background.id] || "custom" : "custom";
  return { ...item, theme, likes: Math.max(0, Number(item.likes) || 0), likedByMe: Boolean(item.likedByMe), audio: item.audio || null } as IjamboPost;
}

function usePostClipAudio(track: IjamboPost["audio"], audioStart = 0, audioEnd = 0, enabled = true) {
  const [status, setStatus] = useState<IjamboAudioStatus>({ playing: false, blocked: false, currentTime: 0, url: "" });
  useEffect(() => ijamboAudioEngine.subscribe(setStatus), []);
  useEffect(() => {
    if (!track?.audioUrl) { ijamboAudioEngine.stop(true); return; }
    if (!enabled) { ijamboAudioEngine.pause(); return; }
    // The post card has already rendered by the time this effect attaches media.
    void ijamboAudioEngine.play(track.audioUrl, audioStart, audioEnd, { loop: true });
    return () => ijamboAudioEngine.pause();
  }, [track?.id, track?.audioUrl, audioStart, audioEnd, enabled]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) ijamboAudioEngine.pause();
      else if (enabled && track?.audioUrl) void ijamboAudioEngine.play(track.audioUrl, audioStart, audioEnd, { loop: true });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [track?.id, track?.audioUrl, audioStart, audioEnd, enabled]);
  return status;
}

interface PostCardProps { post: IjamboPost; index: number; near: boolean; liked: boolean; saved: boolean; first: boolean; manageable: boolean; soundWanted: boolean; soundBlocked: boolean; onToggleSound: () => void; onLike: (id: string, force?: boolean) => void; onSave: (id: string) => void; onShare: (post: IjamboPost) => void; onEdit: (post: IjamboPost) => void; onDelete: (post: IjamboPost) => void; }

const PostCard = memo(function PostCard({ post, index, near, liked, saved, first, manageable, soundWanted, soundBlocked, onToggleSound, onLike, onSave, onShare, onEdit, onDelete }: PostCardProps) {
  const [burst, setBurst] = useState<{ n: number; x: number; y: number } | null>(null);
  const lastTap = useRef(0);
  const tapTimer = useRef<number | undefined>(undefined);
  const flashTimer = useRef<number | undefined>(undefined);
  const [soundFlash, setSoundFlash] = useState<{ n: number; on: boolean } | null>(null);
  useEffect(() => () => { window.clearTimeout(tapTimer.current); window.clearTimeout(flashTimer.current); }, []);
  const sizeClass = post.text.length <= 48 ? "ij-q-xl" : post.text.length <= 80 ? "ij-q-lg" : "ij-q-md";
  // Latest sound state / toggle kept in refs so a delayed single-tap never acts on stale values.
  const soundRef = useRef({ soundWanted, soundBlocked, onToggleSound });
  soundRef.current = { soundWanted, soundBlocked, onToggleSound };
  const handleTap = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const now = Date.now();
    const isDouble = lastTap.current > 0 && now - lastTap.current < DOUBLE_TAP_MS;
    if (isDouble) {
      // Double tap: like. The heart appears 15px above the finger so it is never hidden by it.
      window.clearTimeout(tapTimer.current); tapTimer.current = undefined;
      lastTap.current = 0;
      const rect = event.currentTarget.getBoundingClientRect();
      onLike(post.id, true); setBurst((b) => ({ n: (b?.n ?? 0) + 1, x: event.clientX - rect.left, y: event.clientY - rect.top - 15 }));
      return;
    }
    lastTap.current = now;
    // Single tap: only fires once the double-tap window has fully passed, then the tap history is cleared
    // so taps made at different moments are never mistaken for a double tap.
    window.clearTimeout(tapTimer.current);
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = undefined;
      lastTap.current = 0;
      if (!post.audio) return;
      const { soundWanted: wanted, soundBlocked: blocked, onToggleSound: toggle } = soundRef.current;
      const nowOn = wanted && blocked ? true : !wanted;
      toggle();
      setSoundFlash((f) => ({ n: (f?.n ?? 0) + 1, on: nowOn }));
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setSoundFlash(null), 2500);
    }, DOUBLE_TAP_MS + 20);
  };
  const backgroundId = post.backgroundId || LEGACY_BACKGROUND_BY_THEME[post.theme] || "legacy-01";
  const background = resolveIjamboBackground(backgroundId);
  const themeClass = background.isLegacy ? `ij-theme-${post.theme}` : "ij-theme-custom";
  const backgroundStyle = { background: background.definition.background } as React.CSSProperties;
  // Keep neighbour cards lightweight; their gradient still comes from the shared registry.
  if (!near) return <article className={`ij-card ${themeClass}`} style={backgroundStyle} data-index={index} data-post={post.id} aria-hidden="true"/>;
  return (
    <article className={`ij-card ij-near ${themeClass}`} style={backgroundStyle} data-index={index} data-post={post.id} onClick={handleTap} aria-label={`${post.reference}: ${post.text}`}>
      <IjamboBackgroundArt backgroundId={backgroundId}/>
      {post.layers?.length ? <div className="ij-published-stage"><div className="ij-published-layers">{post.layers.map((layer) => {
        const isShape = layer.type === "circle" || layer.type === "rectangle" || layer.type === "square";
        const shapeStyle: React.CSSProperties = isShape ? { width: `${layer.shapeWidth || (layer.type === "rectangle" ? 46 : 22)}%`, height: layer.type === "circle" || layer.type === "square" ? "auto" : `${layer.shapeHeight || 15}%`, aspectRatio: layer.type === "circle" || layer.type === "square" ? "1 / 1" : undefined, backgroundColor: layer.style.color, opacity: layer.shapeOpacity ?? .24, borderRadius: layer.type === "circle" ? "50%" : layer.type === "square" ? "8%" : "9px" } : {};
        return <div key={layer.id} className={`ij-published-layer ${isShape ? `is-shape is-${layer.type}` : ""}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, color: layer.style.color, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align, ...shapeStyle }}>{isShape ? null : layer.text}</div>;
      })}{post.reference && !post.layers.some((layer) => layer.source === "reference") && <div className="ij-published-ref">{post.reference}</div>}</div></div> : <div className="ij-body">
        <p className={`ij-quote ${sizeClass}`}>{post.text}</p>
        <div className="ij-ref"><span>{post.reference}</span></div>
      </div>}
      {post.audio && <div className="ij-music-row">{post.audioDisplay !== "none" && <div className={`ij-published-music ${post.audioDisplay === "sticker" ? "is-sticker" : ""}`}>{post.audioDisplay === "sticker" && post.audio.coverUrl ? <img className="ij-chip-cover" src={post.audio.coverUrl} alt="" loading="lazy" decoding="async" draggable={false}/> : null}<span className="ij-published-eq"><i/><i/><i/></span><span><b>{post.audio.title}</b>{post.audioDisplay === "sticker" && post.audio.artist ? <small>{post.audio.artist}</small> : null}</span></div>}<button type="button" className={`ij-speaker ${!soundWanted || soundBlocked ? "is-muted" : ""}`} onClick={(event) => { event.stopPropagation(); onToggleSound(); }} aria-pressed={soundWanted && !soundBlocked} aria-label={soundBlocked ? "Tap to start Ijambo music" : soundWanted ? "Mute Ijambo music" : "Unmute Ijambo music"} title={soundBlocked ? "Tap to enable music" : soundWanted ? "Mute music" : "Unmute music"}>{!soundWanted || soundBlocked ? <VolumeX size={18}/> : <Volume2 size={18}/>}</button></div>}
      {manageable && <div className="ij-owner-tools"><button type="button" onClick={(event) => { event.stopPropagation(); onEdit(post); }} aria-label="Edit this post" title="Edit"><Pencil size={17}/></button><button type="button" onClick={(event) => { event.stopPropagation(); onDelete(post); }} aria-label="Delete this post" title="Delete"><Trash2 size={17}/></button></div>}
      <div className="ij-rail">
        <button type="button" className={`ij-action ${liked ? "ij-action-on ij-action-like" : ""}`} onClick={() => onLike(post.id)} aria-pressed={liked} aria-label={liked ? "Remove like" : "Like"}><i><Heart size={24} fill={liked ? "currentColor" : "none"}/></i><b>{compact(post.likes || 0)}</b></button>
        <button type="button" className={`ij-action ${saved ? "ij-action-on" : ""}`} onClick={() => onSave(post.id)} aria-pressed={saved} aria-label={saved ? "Remove from saved" : "Save"}><i><Bookmark size={24} fill={saved ? "currentColor" : "none"}/></i><b>{saved ? "Saved" : "Save"}</b></button>
        <button type="button" className="ij-action ij-action-share" onClick={() => onShare(post)} aria-label="Share"><i><Share2 size={23}/></i><b>Share</b></button>
      </div>
      <div className="ij-caption">
        {!post.layers?.some((layer) => layer.source === "caption") && <p>{post.caption}</p>}
        {!post.layers?.some((layer) => layer.source === "tags") && <div className="ij-tags">{post.tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
      </div>
      {first && <div className="ij-swipe" aria-hidden="true"><span/>SWIPE UP</div>}
      {soundFlash && <span key={soundFlash.n} className="ij-sound-flash" role="status" aria-label={soundFlash.on ? "Music on" : "Music muted"}>{soundFlash.on ? <Volume2 size={44}/> : <VolumeX size={44}/>}</span>}
      {burst && <span key={burst.n} className="ij-burst" style={{ left: burst.x, top: burst.y }} aria-hidden="true"><Heart size={58} fill="currentColor"/></span>}
    </article>
  );
});

function IjamboPageInner() {
  const [posts, setPosts] = useState<IjamboPost[]>([]);
  const [saved, setSaved] = useState<string[]>(() => readList(SAVES_KEY));
  const [initialTargetId] = useState(() => {
    const safeDecode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
    const pathId = safeDecode(window.location.pathname.split("/").filter(Boolean)[1] || "");
    const hashId = safeDecode(window.location.hash.replace(/^#/, ""));
    return ijamboVisitedThisSession ? "" : pathId || hashId;
  });
  useEffect(() => { ijamboVisitedThisSession = true; }, []);
  const [active, setActive] = useState(0);
  // Where the feed is scrolled to right now (updated while swiping, not only after a card settles), so the cards ahead are always ready.
  const [liveIndex, setLiveIndex] = useState(0);
  const lastScrollAtRef = useRef(0);
  const initialScrollDoneRef = useRef(false);
  const [feedHeight, setFeedHeight] = useState(() => typeof window !== "undefined" ? window.innerHeight : 720);
  const audioGestureUnlocked = useRef(false);
  const navigate = useNavigate();
  const [studioOpen, setStudioOpen] = useState(false);
  const [canCreate, setCanCreate] = useState(false);
  const [meetingCreator, setMeetingCreator] = useState(false);
  const [creatorLoading, setCreatorLoading] = useState(false);
  const creatorTimer = useRef(0);
  const [currentUserId, setCurrentUserId] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [editingPost, setEditingPost] = useState<IjamboPost | null>(null);
  const [feedError, setFeedError] = useState("");
  const [feedLoaded, setFeedLoaded] = useState(false);
  const [fontsReady, setFontsReady] = useState(false);
  const [audioGate, setAudioGate] = useState(false);
  const ready = fontsReady && feedLoaded && audioGate;
  const pageQueueRef = useRef<number[]>([]);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const feedRef = useRef<HTMLDivElement | null>(null);
  // Gap-free window: every card inside it is already in the DOM (cheap gradient shell, full content when close), so a quick swipe never shows an empty space.
  // Until the person scrolls, the opening card (active) and the top (live) are both kept; afterwards the window simply follows the scroll position.
  const followScroll = lastScrollAtRef.current > 0;
  const renderStart = Math.max(0, (followScroll ? liveIndex : Math.min(active, liveIndex)) - 3);
  const renderEnd = Math.min(posts.length, (followScroll ? liveIndex : Math.max(active, liveIndex)) + 5);
  const activePost = posts[active];
  const activePostTrack = activePost?.audio || null;
  const [soundWanted, setSoundWanted] = useState(() => { try { return localStorage.getItem(MUTED_KEY) !== "on"; } catch { return true; } });
  const soundStatus = usePostClipAudio(activePostTrack, activePost?.audioStart, activePost?.audioEnd, ready && !studioOpen && !editingPost);
  const unlockAudioFromGesture = useCallback(() => {
    if (!soundWanted || audioGestureUnlocked.current || !activePostTrack?.audioUrl) return;
    audioGestureUnlocked.current = true;
    void ijamboAudioEngine.unlock().then((ok) => {
      if (ok && soundWanted && activePostTrack?.audioUrl) {
        void ijamboAudioEngine.play(activePostTrack.audioUrl, activePost?.audioStart, activePost?.audioEnd, { loop: true });
      } else if (!ok) audioGestureUnlocked.current = false;
    });
  }, [soundWanted, activePostTrack?.audioUrl, activePost?.audioStart, activePost?.audioEnd]);
  const toggleSound = useCallback(() => {
    const play = () => { if (activePostTrack?.audioUrl) void ijamboAudioEngine.play(activePostTrack.audioUrl, activePost?.audioStart, activePost?.audioEnd, { loop: true, muted: false }); };
    // Autoplay was blocked by the browser: this tap is the gesture that starts the music.
    if (soundWanted && soundStatus.blocked) { void ijamboAudioEngine.unlock().then(play); return; }
    const next = !soundWanted;
    setSoundWanted(next);
    ijamboAudioEngine.setMuted(!next);
    // Muting keeps the clip running silently, so unmuting is instant and never restarts the track.
    if (next && !soundStatus.playing) void ijamboAudioEngine.unlock().then(play);
    try { localStorage.setItem(MUTED_KEY, next ? "off" : "on"); } catch { /* storage unavailable */ }
  }, [soundWanted, soundStatus.blocked, soundStatus.playing, activePostTrack?.audioUrl, activePost?.audioStart, activePost?.audioEnd]);
  useEffect(() => { ijamboAudioEngine.setMuted(!soundWanted); }, [soundWanted]);
  useEffect(() => () => ijamboAudioEngine.stop(true), []);
  useEffect(() => {
    let alive = true;
    const loadInitialFeed = async () => {
      try {
        // Opening without a link starts on a random page of the library, so the first cards differ every visit.
        const firstPage = !initialTargetId && ijamboKnownTotalPages > 1 ? 1 + Math.floor(Math.random() * ijamboKnownTotalPages) : 1;
        const result = await api.ijamboFeed(firstPage, 20);
        if (!alive) return;
        const totalPages = Math.max(1, result.pagination?.totalPages || 1);
        ijamboKnownTotalPages = totalPages;
        let normalized = shuffled((result.posts || []).map(normalizeIjamboPost));
        if (initialTargetId) {
          const targetIndex = normalized.findIndex((post) => post.id === initialTargetId);
          if (targetIndex > 0) normalized.unshift(...normalized.splice(targetIndex, 1));
          else if (targetIndex < 0) {
            try {
              const detail = await api.ijamboPost(initialTargetId);
              if (!alive) return;
              if (detail.post) normalized = [normalizeIjamboPost(detail.post), ...normalized];
            } catch { /* A removed or invalid deep link falls back to the available feed. */ }
          }
        }
        if (!alive) return;
        const firstPost = normalized[0];
        if (firstPost?.audio?.audioUrl) ijamboAudioEngine.warm(firstPost.audio.audioUrl, firstPost.audioStart || 0);
        setPosts(normalized);
        setActive(0);
        pageQueueRef.current = shuffled(Array.from({ length: totalPages }, (_, i) => i + 1).filter((page) => page !== (result.pagination?.page || firstPage)));
        setFeedHasMore(pageQueueRef.current.length > 0);
        setFeedError("");
      } catch (cause) {
        if (alive) {
          setFeedError(cause instanceof Error ? cause.message : "Ijambo could not load right now.");
          setPosts([]);
          setActive(0);
          setFeedHasMore(false);
        }
      } finally { if (alive) setFeedLoaded(true); }
    };
    void loadInitialFeed();
    return () => { alive = false; };
  }, [initialTargetId]);
  useEffect(() => {
    let alive = true;
    const refreshCreatorAccess = () => {
      if (!getRegisteredAuthToken()) { setCanCreate(false); setMeetingCreator(false); setCurrentUserId(""); setIsAdmin(false); return; }
      void api.me().then(({ user }) => { if (alive) { setCurrentUserId(user.id || ""); setIsAdmin(Boolean(user.isAdmin)); setCanCreate(true); setMeetingCreator(Boolean(user.isAdmin || user.canCreateMeetings)); } }).catch(() => { if (alive) { setCanCreate(false); setCurrentUserId(""); setIsAdmin(false); } });
    };
    const onVisible = () => { if (document.visibilityState === "visible") refreshCreatorAccess(); };
    refreshCreatorAccess();
    window.addEventListener("meet-auth-changed", refreshCreatorAccess);
    window.addEventListener("focus", refreshCreatorAccess);
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; window.removeEventListener("meet-auth-changed", refreshCreatorAccess); window.removeEventListener("focus", refreshCreatorAccess); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  // The + tab stays active while the creator is loading and open; once it is discarded, closed or published, Ijambo is the active tab again.
  const creatorWasOpen = useRef(false);
  useEffect(() => {
    const open = studioOpen && !editingPost;
    if (open) { creatorWasOpen.current = true; return; }
    if (creatorWasOpen.current) { creatorWasOpen.current = false; window.dispatchEvent(new CustomEvent("ijambo-create-release")); }
  }, [studioOpen, editingPost]);

  // The bottom "+" (for people who cannot create meetings) opens the post creator, also when it was tapped on another page first.
  useEffect(() => {
    const flags = window as unknown as { __ijamboCreatePending?: boolean };
    // A short loading cover (about 1.5s) while the creator is prepared; the creator code is fetched in the background meanwhile.
    // The request stays pending until it fires, so it survives the page being re-mounted by a route change.
    const open = () => {
      if (!getRegisteredAuthToken()) { flags.__ijamboCreatePending = false; window.dispatchEvent(new CustomEvent("ijambo-create-release")); return; }
      if (creatorTimer.current) return;
      void import("./IjamboStudio");
      setCreatorLoading(true);
      creatorTimer.current = window.setTimeout(() => { creatorTimer.current = 0; flags.__ijamboCreatePending = false; setCreatorLoading(false); setStudioOpen(true); }, 1500);
    };
    if (flags.__ijamboCreatePending) open();
    window.addEventListener("ijambo-create-post", open);
    return () => { window.removeEventListener("ijambo-create-post", open); window.clearTimeout(creatorTimer.current); creatorTimer.current = 0; window.dispatchEvent(new CustomEvent("ijambo-create-release")); };
  }, []);

  // Wait (briefly) for the verse font so text never visibly swaps after the page appears.
  useEffect(() => {
    let alive = true;
    const done = () => { if (alive) requestAnimationFrame(() => setFontsReady(true)); };
    const timer = window.setTimeout(done, 700);
    try { void Promise.all([document.fonts.load("600 32px Lora"), document.fonts.load("700 12px Manrope")]).then(() => { window.clearTimeout(timer); done(); }, done); } catch { done(); }
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  // Nothing is shown until the feed, the verse font and the first track are ready (capped, so a slow track never blocks the page).
  const firstAudioUrl = activePostTrack?.audioUrl || "";
  useEffect(() => {
    if (audioGate || !feedLoaded) return;
    if (!firstAudioUrl) { setAudioGate(true); return; }
    let alive = true;
    void ijamboAudioEngine.whenReady(firstAudioUrl, 1800).then(() => { if (alive) setAudioGate(true); });
    return () => { alive = false; };
  }, [audioGate, feedLoaded, firstAudioUrl]);

  const activeBackgroundId = posts[active]?.backgroundId || LEGACY_BACKGROUND_BY_THEME[posts[active]?.theme || "burgundy"] || "legacy-01";
  const activeBackground = resolveIjamboBackground(activeBackgroundId);
  // Keep the hydrated browser document aligned with the post-specific crawler HTML.
  useEffect(() => {
    const post = activePost;
    if (!post) return;
    const title = String(post.reference || post.caption || post.text || "Ijambo").replace(/\s+/g, " ").trim().slice(0, 120);
    const pageTitle = `${title} · MEET ENIHAKOLE`;
    const descriptionParts = [post.text, post.reference ? `— ${post.reference}` : "", post.caption && post.caption !== post.text ? post.caption : "", post.audio ? `Music: ${post.audio.title}${post.audio.artist ? ` by ${post.audio.artist}` : ""}` : ""].filter(Boolean);
    const description = descriptionParts.join(" · ").replace(/\s+/g, " ").trim().slice(0, 160);
    const url = `${window.location.origin}/ijambo/${encodeURIComponent(post.id)}`;
    const updated = post.updatedAt ? new Date(post.updatedAt).getTime() : 1;
    const image = `${window.location.origin}/api/ijambo-image/${encodeURIComponent(post.id)}?v=${Number.isFinite(updated) && updated > 0 ? updated : 1}`;
    const ensureMeta = (selector: string, attribute: "name" | "property", key: string) => {
      let item = document.head.querySelector<HTMLMetaElement>(selector);
      if (!item) { item = document.createElement("meta"); item.setAttribute(attribute, key); document.head.appendChild(item); }
      return item;
    };
    const entries: Array<[string, "name" | "property", string, string]> = [
      ['meta[name="description"]', "name", "description", description],
      ['meta[property="og:type"]', "property", "og:type", "article"],
      ['meta[property="og:site_name"]', "property", "og:site_name", "MEET ENIHAKOLE"],
      ['meta[property="og:title"]', "property", "og:title", title],
      ['meta[property="og:description"]', "property", "og:description", description],
      ['meta[property="og:url"]', "property", "og:url", url],
      ['meta[property="og:image"]', "property", "og:image", image],
      ['meta[property="og:image:secure_url"]', "property", "og:image:secure_url", image],
      ['meta[property="og:image:type"]', "property", "og:image:type", "image/png"],
      ['meta[property="og:image:width"]', "property", "og:image:width", "480"],
      ['meta[property="og:image:height"]', "property", "og:image:height", "853"],
      ['meta[property="og:image:alt"]', "property", "og:image:alt", title],
      ['meta[name="twitter:card"]', "name", "twitter:card", "summary_large_image"],
      ['meta[name="twitter:title"]', "name", "twitter:title", title],
      ['meta[name="twitter:description"]', "name", "twitter:description", description],
      ['meta[name="twitter:image"]', "name", "twitter:image", image],
      ['meta[name="twitter:url"]', "name", "twitter:url", url],
    ];
    const priorTitle = document.title;
    const prior = entries.map(([selector]) => [selector, document.head.querySelector<HTMLMetaElement>(selector)?.content ?? null] as const);
    const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const priorCanonical = canonical?.href ?? null;
    document.title = pageTitle;
    entries.forEach(([selector, attribute, key, value]) => { ensureMeta(selector, attribute, key).content = value; });
    const canonicalLink = canonical || document.createElement("link");
    canonicalLink.rel = "canonical"; canonicalLink.href = url;
    if (!canonical) document.head.appendChild(canonicalLink);
    return () => {
      document.title = priorTitle;
      prior.forEach(([selector, value]) => { const item = document.head.querySelector<HTMLMetaElement>(selector); if (item && value === null) item.remove(); else if (item && value !== null) item.content = value; });
      if (priorCanonical === null) canonicalLink.remove(); else canonicalLink.href = priorCanonical;
    };
  }, [activePost]);
  const barColor = BAR_COLORS[posts[active]?.theme ?? "end"] ?? (activeBackground.textTone === "dark" ? "#fbf7f3" : BAR_COLORS.burgundy);
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;
    meta.content = barColor;
    // The very first launch shows a splash that owns the bar colour for a few seconds; set ours again right after it.
    const late = [5600, 7600].map((ms) => window.setTimeout(() => { meta.content = barColor; }, ms));
    return () => late.forEach((t) => window.clearTimeout(t));
  }, [barColor]);
  useEffect(() => () => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = document.documentElement.dataset.theme === "dark" ? "#130d10" : "#fbf7f2";
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("ijambo-route");
    return () => { if (!root.classList.contains("ijambo-create-route")) root.classList.remove("ijambo-route"); };
  }, []);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const measure = () => setFeedHeight(Math.max(1, feed.getBoundingClientRect().height));
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(feed);
    window.addEventListener("resize", measure, { passive: true });
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      lastScrollAtRef.current = Date.now();
      const next = Math.max(0, Math.round(feed.scrollTop / Math.max(1, feedHeight)));
      setLiveIndex((current) => (current === next ? current : next));
    };
    const onScroll = () => { lastScrollAtRef.current = Date.now(); if (!frame) frame = window.requestAnimationFrame(update); };
    feed.addEventListener("scroll", onScroll, { passive: true });
    return () => { feed.removeEventListener("scroll", onScroll); if (frame) window.cancelAnimationFrame(frame); };
  }, [feedHeight]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !feedHasMore) return;
    loadingMoreRef.current = true;
    try {
      const nextPage = pageQueueRef.current.shift();
      if (!nextPage) { setFeedHasMore(false); return; }
      const result = await api.ijamboFeed(nextPage, 20);
      const batch = shuffled((result.posts || []).map(normalizeIjamboPost));
      setPosts((current) => [...current, ...batch.filter((post) => !current.some((item) => item.id === post.id))]);
      setFeedHasMore(pageQueueRef.current.length > 0);
    } catch (cause) { toast(cause instanceof Error ? cause.message : "More Ijambo posts could not load."); setFeedHasMore(false); }
    finally { loadingMoreRef.current = false; }
  }, [feedHasMore]);

  useEffect(() => {
    const feed = feedRef.current; if (!feed) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const target = entry.target as HTMLElement;
        if (target.dataset.loadMore === "true") { void loadMore(); return; }
        if (entry.intersectionRatio >= 0.6 && target.dataset.post) setActive(Number(target.dataset.index) || 0);
      });
    }, { root: feed, threshold: [0.2, 0.6] });
    feed.querySelectorAll("[data-index]").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [posts.length, loadMore, feedHasMore, renderStart, renderEnd]);


  useEffect(() => {
    const nextAudio = posts[active + 1]?.audio?.audioUrl;
    if (!nextAudio || typeof fetch !== "function") return;
    void ijamboAudioEngine.prefetch(nextAudio);
    // Warm the cover art of the next cards too, so the music chip never pops in late.
    posts.slice(active + 1, active + 4).forEach((post) => { const cover = post.audio?.coverUrl; if (cover) { const image = new Image(); image.decoding = "async"; image.src = cover; } });
  }, [active, posts]);

  useEffect(() => {
    if (!feedLoaded || !initialTargetId) return;
    if (initialScrollDoneRef.current) return;
    const target = feedRef.current?.querySelector(`[data-post="${CSS.escape(initialTargetId)}"]`) as HTMLElement | null;
    if (target) { initialScrollDoneRef.current = true; feedRef.current?.scrollTo({ top: target.offsetTop, behavior: "auto" }); setActive(Number(target.dataset.index) || 0); }
  }, [posts, feedLoaded, initialTargetId]);

  useEffect(() => {
    if (!feedLoaded || initialTargetId || !posts.length) return;
    // Re-aligning mid-swipe would cancel the browser's own snap animation and make the scroll stutter.
    if (Date.now() - lastScrollAtRef.current < 600) return;
    const target = feedRef.current?.querySelector(`[data-index="${active}"]`) as HTMLElement | null;
    if (target && Math.abs((feedRef.current?.scrollTop || 0) - target.offsetTop) > 2) {
      feedRef.current?.scrollTo({ top: target.offsetTop, behavior: "auto" });
    }
  }, [feedLoaded, posts.length, active, initialTargetId]);

  useEffect(() => {
    if (!feedLoaded || posts.length === 0) return;
    const post = posts[active]; if (!post) return;
    try { localStorage.setItem("ijambo-last-viewed", post.id); } catch { /* ignore */ }
    const nextUrl = `/ijambo/${encodeURIComponent(post.id)}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) window.history.replaceState(window.history.state, "", nextUrl);
  }, [active, posts, feedLoaded]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && el.matches("input, textarea, select, [contenteditable='true']")) return;
      const feed = feedRef.current; if (!feed) return;
      if (event.key === "ArrowDown" || event.key === "PageDown") { event.preventDefault(); feed.scrollBy({ top: feed.clientHeight, behavior: "smooth" }); }
      if (event.key === "ArrowUp" || event.key === "PageUp") { event.preventDefault(); feed.scrollBy({ top: -feed.clientHeight, behavior: "smooth" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Desktop: scrolling with the mouse anywhere on the page (even beside the card) moves to the next / previous card.
  const pageRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const page = pageRef.current; if (!page) return;
    let lockedUntil = 0;
    const onWheel = (event: WheelEvent) => {
      const feed = feedRef.current; if (!feed || studioOpen || editingPost) return;
      if (feed.contains(event.target as Node) || Math.abs(event.deltaY) < 4 || event.ctrlKey) return;
      event.preventDefault();
      const now = Date.now(); if (now < lockedUntil) return;
      lockedUntil = now + 650;
      feed.scrollBy({ top: event.deltaY > 0 ? feed.clientHeight : -feed.clientHeight, behavior: "smooth" });
    };
    page.addEventListener("wheel", onWheel, { passive: false });
    return () => page.removeEventListener("wheel", onWheel);
  }, [studioOpen, editingPost]);

  // Likes update the screen instantly (heart and count) and never wait for the server. Each post keeps its own request counter so a
  // late answer to an older tap can't overwrite a newer tap, and a failed request returns to the last state the server confirmed.
  const postsRef = useRef(posts);
  postsRef.current = posts;
  const likeSeq = useRef<Record<string, number>>({});
  const likeConfirmed = useRef<Record<string, { liked: boolean; count: number }>>({});
  const toggleLike = useCallback((id: string, force?: boolean) => {
    const target = postsRef.current.find((post) => post.id === id);
    if (!target) return;
    const currentlyLiked = Boolean(target.likedByMe);
    if (force && currentlyLiked) return;
    if (!getRegisteredAuthToken()) {
      toast("Sign in to like this Ijambo post.");
      window.dispatchEvent(new CustomEvent("meet-open-auth"));
      return;
    }
    const nextLiked = force ? true : !currentlyLiked;
    const previousCount = target.likes || 0;
    if (!likeConfirmed.current[id]) likeConfirmed.current[id] = { liked: currentlyLiked, count: previousCount };
    const seq = (likeSeq.current[id] = (likeSeq.current[id] || 0) + 1);
    const nextCount = Math.max(0, previousCount + (nextLiked ? 1 : -1));
    postsRef.current = postsRef.current.map((post) => post.id === id ? { ...post, likedByMe: nextLiked, likes: nextCount } : post);
    setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: nextLiked, likes: nextCount } : post));
    const request = nextLiked ? api.ijamboLike(id) : api.ijamboUnlike(id);
    void request.then((result) => {
      likeConfirmed.current[id] = { liked: result.likedByMe, count: result.likeCount };
      if (likeSeq.current[id] !== seq) return;
      setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: result.likedByMe, likes: result.likeCount } : post));
    }).catch((cause) => {
      if (likeSeq.current[id] !== seq) return;
      const back = likeConfirmed.current[id] || { liked: currentlyLiked, count: previousCount };
      setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: back.liked, likes: back.count } : post));
      if ((cause as { status?: number })?.status === 401) window.dispatchEvent(new CustomEvent("meet-open-auth"));
      toast(cause instanceof Error ? cause.message : "Your like could not be saved.");
    });
  }, []);
  // The profile button on the Ijambo feed only appears once everything has loaded (feed, font, first track, creator).
  const profileReady = ready && !creatorLoading;
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("ij-feed-ready", profileReady);
    return () => root.classList.remove("ij-feed-ready");
  }, [profileReady]);
  const toggleSave = useCallback((id: string) => {
    setSaved((current) => { const has = current.includes(id); const next = has ? current.filter((v) => v !== id) : [...current, id]; writeList(SAVES_KEY, next); toast(has ? "Removed from saved" : "Saved to your collection"); return next; });
  }, []);
  const share = useCallback(async (post: IjamboPost) => {
    // Keep a stable per-post path, and change only the version query when the post is edited so messaging apps can fetch a fresh preview.
    const stamp = post.updatedAt ? new Date(post.updatedAt).getTime() : 1;
    const version = Number.isFinite(stamp) && stamp > 0 ? stamp : 1;
    // Target the deployed Vercel Function directly. This avoids relying on a /share rewrite
    // that can be missed when the project root or routing config differs between deployments.
    const url = `${window.location.origin}/api/ijambo/${encodeURIComponent(post.id)}?via=share&v=${version}`;
    // Render/cache this exact post card before the operating-system share sheet opens.
    try {
      void fetch(`/api/ijambo-image/${encodeURIComponent(post.id)}?v=${version}`, { cache: "no-store", keepalive: true }).catch(() => undefined);
    } catch { /* preview warm-up is best effort */ }
    try {
      if (navigator.share) { await navigator.share({ url }); return; }
      await navigator.clipboard.writeText(url); toast("Ijambo link copied");
    } catch (error) { if ((error as Error)?.name !== "AbortError") { try { await navigator.clipboard.writeText(url); toast("Ijambo link copied"); } catch { toast("Could not share right now"); } } }
  }, []);

  const editPost = useCallback((post: IjamboPost) => setEditingPost(post), []);
  const deletePost = useCallback(async (post: IjamboPost) => {
    if (!(await askConfirm("Delete this Ijambo post? This also removes its likes.", { title: "Delete this Ijambo post?", confirmLabel: "Yes, delete", cancelLabel: "Cancel", tone: "danger" }))) return;
    // The "Deleting…" toast (with a spinner) stays on screen until the post is really gone; then "Ijambo post deleted." replaces it.
    window.dispatchEvent(new CustomEvent("meet-toast", { detail: { message: "Deleting Ijambo post…", loading: true } }));
    try {
      await api.ijamboDeletePost(post.id);
      setPosts((current) => current.filter((item) => item.id !== post.id));
      toast("Ijambo post deleted.");
    } catch (cause) { toast(cause instanceof Error ? cause.message : "The post could not be deleted."); }
  }, []);

  const likedSet = useMemo(() => new Set(posts.filter((post) => post.likedByMe).map((post) => post.id)), [posts]);
  const savedSet = useMemo(() => new Set(saved), [saved]);
  const topSpacerHeight = renderStart * feedHeight;
  const bottomSpacerHeight = Math.max(0, posts.length - renderEnd) * feedHeight;
  const style = { "--ij-count": posts.length } as CSSProperties;

  return (
    <section ref={pageRef} className={`ij-page ${ready ? "ij-ready" : ""} ${meetingCreator || !getRegisteredAuthToken() ? "" : "ij-profile-mode"}`} aria-label="Ijambo — Word of God" style={style}>
      <div className="ij-stage">
        {!ready && <IjamboSkeleton/>}
        {ready && creatorLoading && <div className="ij-creator-loading"><IjamboSkeleton/></div>}
        <div className="ij-feed" ref={feedRef} tabIndex={0} style={{ background: barColor }} onPointerDownCapture={unlockAudioFromGesture}>
          {topSpacerHeight > 0 && <div className="ij-feed-spacer" aria-hidden="true" style={{ height: topSpacerHeight }}/>}
          {posts.slice(renderStart, renderEnd).map((post, localIndex) => {
            const index = renderStart + localIndex;
            return <PostCard key={post.id} post={post} index={index} near={Math.abs(index - liveIndex) <= 2 || Math.abs(index - active) <= 1} liked={likedSet.has(post.id)} saved={savedSet.has(post.id)} first={index === 0} manageable={Boolean(isAdmin || (currentUserId && post.creatorId === currentUserId))} soundWanted={soundWanted} soundBlocked={soundStatus.blocked} onToggleSound={toggleSound} onLike={toggleLike} onSave={toggleSave} onShare={share} onEdit={editPost} onDelete={deletePost}/>;
          })}
          {bottomSpacerHeight > 0 && <div className="ij-feed-spacer" aria-hidden="true" style={{ height: bottomSpacerHeight }}/>}
          {posts.length > 0 && <article className="ij-card ij-theme-end" data-index={posts.length} data-load-more="true">
            <div className="ij-body ij-end">
              <p className="ij-quote ij-q-lg">{feedHasMore ? "More words are waiting." : "You have reached the end."}</p>
              <p className="ij-end-note">{feedHasMore ? "Loading more posts…" : "Come back when a new word is shared."}</p>
              <button type="button" className="ij-end-btn" onClick={() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>Back to the first word</button>
            </div>
          </article>}
          {feedLoaded && posts.length === 0 && <div className="ij-empty-state"><div className="ij-empty-mark">I</div><h2>{feedError ? "Ijambo is unavailable" : "No Ijambo posts yet"}</h2><p>{feedError ? "Check your connection and try again." : "The first word shared here will appear in this space."}</p>{canCreate && <button type="button" onClick={() => setStudioOpen(true)}>Create the first Ijambo</button>}</div>}
        </div>
        <button type="button" className="ij-menu" aria-label="Open menu" onClick={() => window.dispatchEvent(new CustomEvent("ijambo-menu"))}><Menu size={20}/></button>
        {canCreate && <button type="button" className={`ij-create ${meetingCreator ? "" : "ij-create-desktop"}`} onClick={() => { if (meetingCreator && window.innerWidth <= 720) startTransition(() => navigate("/create")); else setStudioOpen(true); }} aria-label="Create an Ijambo post"><span>+</span></button>}
      </div>
      {feedError && <span className="ij-feed-notice" role="status">{feedError}</span>}
      {(studioOpen || editingPost) && <Suspense fallback={<div className="ij-studio-loading">Opening the Ijambo creator…</div>}><IjamboStudio initialPost={editingPost} onClose={() => { setStudioOpen(false); setEditingPost(null); }} onPublished={(post) => { const background = resolveIjamboBackground(post.backgroundId); const theme = background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, IjamboPost["theme"]>)[background.id] || "custom" : "custom"; const normalized = { ...post, theme } as IjamboPost; setPosts((current) => current.some((item) => item.id === normalized.id) ? current.map((item) => item.id === normalized.id ? normalized : item) : [normalized, ...current]); if (!editingPost) setActive(0); setStudioOpen(false); setEditingPost(null); if (!editingPost) requestAnimationFrame(() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })); toast(editingPost ? "Your changes were saved." : "Your Ijambo post is now published."); }}/></Suspense>}
    </section>
  );
}

export const IjamboPage = memo(IjamboPageInner);
