import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Bookmark, Heart, Menu, Pencil, Share2, Trash2 } from "lucide-react";
import { IJAMBO_POSTS, type IjamboPost } from "./ijamboPosts";
import { api, getRegisteredAuthToken } from "./api";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import { IjamboStudio } from "./IjamboStudio";
import { LEGACY_BACKGROUND_BY_THEME, resolveIjamboBackground } from "../shared/ijamboBackgrounds";

const SAVES_KEY = "ijambo-saves";
const SOUND_KEY = "ijambo-sound";

// Phone status-bar colour for each card style (the colour at the very top of that card), so the bar blends into the card and changes as you swipe.
const BAR_COLORS: Record<string, string> = { burgundy: "#912647", cream: "#fbf7f3", sunrise: "#1c1933", midnight: "#1d1a4b", royal: "#17236b", end: "#280e1a" };

function readList(key: string): string[] {
  try { const raw = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(raw) ? raw.filter((v) => typeof v === "string") : []; } catch { return []; }
}
function writeList(key: string, value: string[]) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } }
function compact(n: number) { return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}K` : String(n); }
function toast(message: string) { window.dispatchEvent(new CustomEvent("meet-toast", { detail: { message } })); }
function normalizeIjamboPost(item: any): IjamboPost {
  const background = resolveIjamboBackground(item.backgroundId);
  const theme = background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, IjamboPost["theme"]>)[background.id] || "custom" : "custom";
  return { ...item, theme, mood: 0, likes: Math.max(0, Number(item.likes) || 0), likedByMe: Boolean(item.likedByMe), audio: item.audio || null } as IjamboPost;
}

/* ───────── Background sound: a soft ambient pad generated on the device (no audio files to download). Each post has a "mood" that glides the chord. ───────── */
const MOODS: number[][] = [
  [130.81, 196.0, 261.63, 329.63], // C
  [110.0, 164.81, 220.0, 261.63],  // Am
  [87.31, 130.81, 174.61, 220.0],  // F
  [98.0, 146.83, 196.0, 246.94],   // G
];

interface AmbientEngine { ctx: AudioContext; setMood: (mood: number) => void; start: () => Promise<boolean>; stop: () => void; close: () => void; }

function createAmbientEngine(): AmbientEngine | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  const ctx = new AC();
  const master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
  const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 820; filter.Q.value = 0.5; filter.connect(master);
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
  const lfoDepth = ctx.createGain(); lfoDepth.gain.value = 260; lfo.connect(lfoDepth); lfoDepth.connect(filter.frequency); lfo.start();
  const swell = ctx.createOscillator(); swell.frequency.value = 0.11;
  const swellDepth = ctx.createGain(); swellDepth.gain.value = 0.06; swell.connect(swellDepth); swellDepth.connect(master.gain); swell.start();
  const voices = MOODS[0].map((freq, i) => {
    const a = ctx.createOscillator(); a.type = "sine"; a.frequency.value = freq;
    const b = ctx.createOscillator(); b.type = "triangle"; b.frequency.value = freq; b.detune.value = i % 2 ? 7 : -7;
    const gain = ctx.createGain(); gain.gain.value = i === 0 ? 0.3 : 0.2;
    a.connect(gain); b.connect(gain); gain.connect(filter); a.start(); b.start();
    return { a, b };
  });
  let target = 0;
  return {
    ctx,
    setMood(mood) {
      const chord = MOODS[mood % MOODS.length];
      voices.forEach((voice, i) => { voice.a.frequency.setTargetAtTime(chord[i], ctx.currentTime, 1.4); voice.b.frequency.setTargetAtTime(chord[i], ctx.currentTime, 1.4); });
    },
    async start() {
      try { if (ctx.state !== "running") await ctx.resume(); } catch { /* needs a tap first */ }
      if (ctx.state !== "running") return false;
      target = 0.34; master.gain.setTargetAtTime(target, ctx.currentTime, 0.9); return true;
    },
    stop() { target = 0; master.gain.setTargetAtTime(0, ctx.currentTime, 0.35); },
    close() { master.gain.setTargetAtTime(0, ctx.currentTime, 0.2); window.setTimeout(() => { try { lfo.stop(); swell.stop(); voices.forEach((v) => { v.a.stop(); v.b.stop(); }); void ctx.close(); } catch { /* already closed */ } }, 500); },
  };
}

function useAmbientSound(mood: number, enabled = true) {
  const [wanted, setWanted] = useState(() => { try { return localStorage.getItem(SOUND_KEY) !== "off"; } catch { return true; } });
  const [playing, setPlaying] = useState(false);
  const engineRef = useRef<AmbientEngine | null>(null);
  const moodRef = useRef(mood); moodRef.current = mood;

  const ensureEngine = useCallback(() => {
    if (!engineRef.current) { engineRef.current = createAmbientEngine(); engineRef.current?.setMood(moodRef.current); }
    return engineRef.current;
  }, []);

  const tryStart = useCallback(async () => {
    const engine = ensureEngine();
    if (!engine) return false;
    engine.setMood(moodRef.current);
    const ok = await engine.start();
    setPlaying(ok);
    return ok;
  }, [ensureEngine]);

  useEffect(() => {
    if (!enabled || !wanted) { engineRef.current?.stop(); setPlaying(false); return; }
    let cancelled = false;
    let unlock: (() => void) | null = null;
    void tryStart().then((ok) => {
      if (ok || cancelled) return;
      // Browsers only allow sound after a touch/click; start on the very first one.
      unlock = () => { void tryStart(); cleanup(); };
      const cleanup = () => { ["pointerdown", "touchend", "keydown"].forEach((name) => document.removeEventListener(name, unlock!)); unlock = null; };
      ["pointerdown", "touchend", "keydown"].forEach((name) => document.addEventListener(name, unlock!, { passive: true }));
    });
    return () => { cancelled = true; if (unlock) ["pointerdown", "touchend", "keydown"].forEach((name) => document.removeEventListener(name, unlock!)); };
  }, [wanted, tryStart, enabled]);

  useEffect(() => { engineRef.current?.setMood(mood); }, [mood]);

  useEffect(() => {
    const onVisibility = () => {
      const engine = engineRef.current; if (!engine) return;
      if (document.hidden || !enabled) { engine.stop(); setPlaying(false); } else if (wanted) void tryStart();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [wanted, tryStart, enabled]);

  useEffect(() => () => { engineRef.current?.close(); engineRef.current = null; }, []);

  const toggle = useCallback(() => {
    setWanted((current) => { const next = !current; try { localStorage.setItem(SOUND_KEY, next ? "on" : "off"); } catch { /* ignore */ } return next; });
  }, []);
  return { wanted, playing, toggle };
}

const ijamboAudioBytes = new Map<string, Promise<ArrayBuffer>>();
function getIjamboAudioBytes(url: string): Promise<ArrayBuffer> {
  let pending = ijamboAudioBytes.get(url);
  if (!pending) {
    pending = fetch(url, { mode: "cors", credentials: "omit" }).then(async (response) => {
      if (!response.ok) throw new Error("Audio track unavailable");
      return response.arrayBuffer();
    }).catch((error) => { ijamboAudioBytes.delete(url); throw error; });
    ijamboAudioBytes.set(url, pending);
    while (ijamboAudioBytes.size > 2) ijamboAudioBytes.delete(ijamboAudioBytes.keys().next().value as string);
  }
  return pending.then((value) => value.slice(0));
}

function usePostClipAudio(track: IjamboPost["audio"], audioStart = 0, audioEnd = 0, wanted = true) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!wanted || !track?.audioUrl) { setPlaying(false); return; }
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) { setPlaying(false); return; }
    let context: AudioContext | null = null;
    let buffer: AudioBuffer | null = null;
    let source: AudioBufferSourceNode | null = null;
    let gain: GainNode | null = null;
    let disposed = false;
    let loading = false;
    let started = false;
    let shouldStartAfterLoad = false;
    let unlock: (() => void) | null = null;
    const start = async () => {
      if (disposed || started || loading) return;
      loading = true;
      try {
        context ||= new AudioContextClass();
        if (context.state !== "running") await context.resume();
        if (disposed) return;
        if (context.state !== "running") {
          if (!unlock) {
            unlock = () => { void start(); if (unlock) { ["pointerdown", "touchend", "keydown"].forEach((name) => document.removeEventListener(name, unlock!)); unlock = null; } };
            ["pointerdown", "touchend", "keydown"].forEach((name) => document.addEventListener(name, unlock!, { passive: true, once: true }));
          }
          return;
        }
        if (!buffer) buffer = await context.decodeAudioData(await getIjamboAudioBytes(track.audioUrl));
        if (disposed || !buffer || !context || context.state !== "running") return;
        const duration = buffer.duration;
        const startAt = Math.max(0, Math.min(duration - 0.1, Number(audioStart) || 0));
        const endAt = Math.max(startAt + 0.1, Math.min(duration, Number(audioEnd) > startAt ? Number(audioEnd) : duration));
        // Prepare a 45ms overlap from the clip tail into its head so the loop seam does not click.
        const sampleRate = buffer.sampleRate;
        const firstSample = Math.floor(startAt * sampleRate);
        const lastSample = Math.max(firstSample + 2, Math.floor(endAt * sampleRate));
        const sampleCount = lastSample - firstSample;
        const crossfadeSamples = Math.max(1, Math.min(Math.floor(sampleRate * 0.045), Math.floor(sampleCount / 4)));
        const loopBuffer = context.createBuffer(buffer.numberOfChannels, Math.max(2, sampleCount - crossfadeSamples), sampleRate);
        for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
          const sourceSamples = buffer.getChannelData(channel);
          const outputSamples = loopBuffer.getChannelData(channel);
          const middleStart = firstSample + crossfadeSamples;
          const middleEnd = lastSample - crossfadeSamples;
          const middle = sourceSamples.subarray(middleStart, middleEnd);
          outputSamples.set(middle.subarray(0, outputSamples.length - crossfadeSamples), 0);
          const mixStart = Math.max(0, outputSamples.length - crossfadeSamples);
          for (let sample = 0; sample < crossfadeSamples && mixStart + sample < outputSamples.length; sample += 1) {
            const blend = (sample + 1) / crossfadeSamples;
            const tail = sourceSamples[lastSample - crossfadeSamples + sample] || 0;
            const head = sourceSamples[firstSample + sample] || 0;
            outputSamples[mixStart + sample] = tail * (1 - blend) + head * blend;
          }
        }
        source = context.createBufferSource();
        source.buffer = loopBuffer;
        source.loop = true;
        source.loopStart = 0;
        source.loopEnd = loopBuffer.duration;
        gain = context.createGain();
        gain.gain.setValueAtTime(0.0001, context.currentTime);
        gain.gain.linearRampToValueAtTime(0.27, context.currentTime + 0.22);
        source.connect(gain);
        gain.connect(context.destination);
        source.start(0);
        started = true;
        setPlaying(true);
      } catch {
        // Audio URLs can be cross-origin or playback can be blocked until the next user gesture.
        if (!disposed && !unlock) {
          unlock = () => { void start(); if (unlock) { ["pointerdown", "touchend", "keydown"].forEach((name) => document.removeEventListener(name, unlock!)); unlock = null; } };
          ["pointerdown", "touchend", "keydown"].forEach((name) => document.addEventListener(name, unlock!, { passive: true, once: true }));
        }
      } finally {
        loading = false;
        if (shouldStartAfterLoad && !disposed && !document.hidden && !started) { shouldStartAfterLoad = false; void start(); }
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        try { gain?.gain.setTargetAtTime(0.0001, context?.currentTime ?? 0, 0.04); source?.stop(); } catch { /* already stopped */ }
        source?.disconnect(); gain?.disconnect(); source = null; gain = null; started = false; setPlaying(false);
        if (context && context.state !== "closed") void context.close().catch(() => undefined);
        context = null;
      } else if (loading) shouldStartAfterLoad = true;
      else void start();
    };
    void start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (unlock) ["pointerdown", "touchend", "keydown"].forEach((name) => document.removeEventListener(name, unlock!));
      try { gain?.gain.setTargetAtTime(0.0001, context?.currentTime ?? 0, 0.04); source?.stop(); } catch { /* already stopped */ }
      source?.disconnect(); gain?.disconnect();
      if (context && context.state !== "closed") void context.close().catch(() => undefined);
    };
  }, [track?.id, track?.audioUrl, audioStart, audioEnd, wanted]);
  return playing;
}

function SoundButton({ wanted, playing, onToggle }: { wanted: boolean; playing: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`ij-sound ${playing ? "ij-sound-on" : ""} ${!wanted ? "ij-sound-off" : ""}`} onClick={onToggle} aria-pressed={wanted} aria-label={wanted ? "Turn background sound off" : "Turn background sound on"} title={wanted ? "Background sound on" : "Background sound off"}>
      <span className="ij-eq" aria-hidden="true"><i/><i/><i/><i/></span>
      {!wanted && <span className="ij-sound-slash" aria-hidden="true"/>}
    </button>
  );
}

interface PostCardProps { post: IjamboPost; index: number; near: boolean; liked: boolean; saved: boolean; first: boolean; manageable: boolean; onLike: (id: string, force?: boolean) => void; onSave: (id: string) => void; onShare: (post: IjamboPost) => void; onEdit: (post: IjamboPost) => void; onDelete: (post: IjamboPost) => void; }

const PostCard = memo(function PostCard({ post, index, near, liked, saved, first, manageable, onLike, onSave, onShare, onEdit, onDelete }: PostCardProps) {
  const [burst, setBurst] = useState<{ n: number; x: number; y: number } | null>(null);
  const lastTap = useRef(0);
  const sizeClass = post.text.length <= 48 ? "ij-q-xl" : post.text.length <= 80 ? "ij-q-lg" : "ij-q-md";
  const handleTap = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const now = Date.now();
    if (now - lastTap.current < 320) {
      const rect = event.currentTarget.getBoundingClientRect();
      onLike(post.id, true); setBurst((b) => ({ n: (b?.n ?? 0) + 1, x: event.clientX - rect.left, y: event.clientY - rect.top })); lastTap.current = 0;
    } else lastTap.current = now;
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
      {post.layers?.length ? <div className="ij-published-layers">{post.layers.map((layer) => <div key={layer.id} className="ij-published-layer" style={{ left: `${layer.x}%`, top: `${layer.y}%`, transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, color: layer.style.color, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align }}>{layer.text}</div>)}{post.reference && <div className="ij-published-ref">{post.reference}</div>}</div> : <div className="ij-body">
        <p className={`ij-quote ${sizeClass}`}>{post.text}</p>
        <div className="ij-ref"><span>{post.reference}</span></div>
      </div>}
      {manageable && <div className="ij-owner-tools"><button type="button" onClick={(event) => { event.stopPropagation(); onEdit(post); }} aria-label="Edit this post"><Pencil size={15}/> Edit</button><button type="button" onClick={(event) => { event.stopPropagation(); onDelete(post); }} aria-label="Delete this post"><Trash2 size={15}/> Delete</button></div>}
      <div className="ij-rail">
        <button type="button" className={`ij-action ${liked ? "ij-action-on ij-action-like" : ""}`} onClick={() => onLike(post.id)} aria-pressed={liked} aria-label={liked ? "Remove like" : "Like"}><i><Heart size={24} fill={liked ? "currentColor" : "none"}/></i><b>{compact(post.likes || 0)}</b></button>
        <button type="button" className={`ij-action ${saved ? "ij-action-on" : ""}`} onClick={() => onSave(post.id)} aria-pressed={saved} aria-label={saved ? "Remove from saved" : "Save"}><i><Bookmark size={24} fill={saved ? "currentColor" : "none"}/></i><b>{saved ? "Saved" : "Save"}</b></button>
        <button type="button" className="ij-action ij-action-share" onClick={() => onShare(post)} aria-label="Share"><i><Share2 size={23}/></i><b>Share</b></button>
      </div>
      <div className="ij-caption">
        <p>{post.caption}</p>
        <div className="ij-tags">{post.tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>
      </div>
      {first && <div className="ij-swipe" aria-hidden="true"><span/>SWIPE UP</div>}
      {burst && <span key={burst.n} className="ij-burst" style={{ left: burst.x, top: burst.y }} aria-hidden="true"><Heart size={58} fill="currentColor"/></span>}
    </article>
  );
});

function IjamboPageInner() {
  const [posts, setPosts] = useState<IjamboPost[]>(IJAMBO_POSTS);
  const [saved, setSaved] = useState<string[]>(() => readList(SAVES_KEY));
  const [initialTargetId] = useState(() => {
    const safeDecode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
    const pathId = safeDecode(window.location.pathname.split("/").filter(Boolean)[1] || "");
    const hashId = safeDecode(window.location.hash.replace(/^#/, ""));
    const remembered = (() => { try { return localStorage.getItem("ijambo-last-viewed") || ""; } catch { return ""; } })();
    return pathId || hashId || remembered;
  });
  const [active, setActive] = useState(() => {
    const found = initialTargetId ? IJAMBO_POSTS.findIndex((post) => post.id === initialTargetId) : -1;
    return found >= 0 ? found : 0;
  });
  const [studioOpen, setStudioOpen] = useState(false);
  const [canCreate, setCanCreate] = useState(false);
  const [currentUserId, setCurrentUserId] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [editingPost, setEditingPost] = useState<IjamboPost | null>(null);
  const [feedError, setFeedError] = useState("");
  const [feedLoaded, setFeedLoaded] = useState(false);
  const [feedPage, setFeedPage] = useState(2);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const activePost = posts[active];
  const activePostTrack = activePost?.audio || null;
  const ambientSound = useAmbientSound(activePost?.mood ?? 0, !activePostTrack);
  const clipPlaying = usePostClipAudio(activePostTrack, activePost?.audioStart, activePost?.audioEnd, ambientSound.wanted);
  const sound = { ...ambientSound, playing: activePostTrack ? clipPlaying : ambientSound.playing };
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    const loadInitialFeed = async () => {
      try {
        const result = await api.ijamboFeed(1, 20);
        if (!alive) return;
        let normalized = (result.posts || []).map(normalizeIjamboPost);
        const targetIndex = initialTargetId ? normalized.findIndex((post) => post.id === initialTargetId) : -1;
        if (targetIndex >= 0) {
          setActive(targetIndex);
        } else if (initialTargetId) {
          try {
            const detail = await api.ijamboPost(initialTargetId);
            if (!alive) return;
            if (detail.post) { normalized = [normalizeIjamboPost(detail.post), ...normalized]; setActive(0); }
          } catch { /* A removed or invalid deep link falls back to the available feed. */ }
        }
        if (!alive) return;
        if (normalized.length) {
          setPosts(normalized);
          if (!initialTargetId) setActive(Math.floor(Date.now() / 86_400_000) % normalized.length);
        } else {
          const legacyIndex = initialTargetId ? IJAMBO_POSTS.findIndex((post) => post.id === initialTargetId) : -1;
          setPosts(IJAMBO_POSTS);
          setActive(legacyIndex >= 0 ? legacyIndex : Math.floor(Date.now() / 86_400_000) % IJAMBO_POSTS.length);
        }
        setFeedPage((result.pagination?.page || 1) + 1);
        setFeedHasMore((result.pagination?.page || 1) < (result.pagination?.totalPages || 1));
        setFeedError("");
      } catch (cause) {
        if (alive) {
          setFeedError(cause instanceof Error ? cause.message : "Ijambo could not load right now.");
          setPosts(IJAMBO_POSTS);
          const legacyIndex = initialTargetId ? IJAMBO_POSTS.findIndex((post) => post.id === initialTargetId) : -1;
          setActive(legacyIndex >= 0 ? legacyIndex : Math.floor(Date.now() / 86_400_000) % IJAMBO_POSTS.length);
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
      if (!getRegisteredAuthToken()) { setCanCreate(false); setCurrentUserId(""); setIsAdmin(false); return; }
      void api.me().then(({ user }) => { if (alive) { setCurrentUserId(user.id || ""); setIsAdmin(Boolean(user.isAdmin)); setCanCreate(Boolean(user.isAdmin || user.canCreateIjambo)); } }).catch(() => { if (alive) { setCanCreate(false); setCurrentUserId(""); setIsAdmin(false); } });
    };
    const onVisible = () => { if (document.visibilityState === "visible") refreshCreatorAccess(); };
    refreshCreatorAccess();
    window.addEventListener("meet-auth-changed", refreshCreatorAccess);
    window.addEventListener("focus", refreshCreatorAccess);
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; window.removeEventListener("meet-auth-changed", refreshCreatorAccess); window.removeEventListener("focus", refreshCreatorAccess); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  // Wait (briefly) for the verse font so text never visibly swaps after the page appears.
  useEffect(() => {
    let alive = true;
    const done = () => { if (alive) requestAnimationFrame(() => setReady(true)); };
    const timer = window.setTimeout(done, 1400);
    try { void Promise.all([document.fonts.load("600 32px Lora"), document.fonts.load("700 12px Manrope")]).then(() => { window.clearTimeout(timer); done(); }, done); } catch { done(); }
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  const activeBackgroundId = posts[active]?.backgroundId || LEGACY_BACKGROUND_BY_THEME[posts[active]?.theme || "burgundy"] || "legacy-01";
  const activeBackground = resolveIjamboBackground(activeBackgroundId);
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
    return () => root.classList.remove("ijambo-route");
  }, []);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !feedHasMore) return;
    loadingMoreRef.current = true;
    try {
      const result = await api.ijamboFeed(feedPage, 20);
      const batch = (result.posts || []).map(normalizeIjamboPost);
      setPosts((current) => [...current, ...batch.filter((post) => !current.some((item) => item.id === post.id))]);
      setFeedPage((result.pagination?.page || feedPage) + 1);
      setFeedHasMore((result.pagination?.page || feedPage) < (result.pagination?.totalPages || 1));
    } catch (cause) { toast(cause instanceof Error ? cause.message : "More Ijambo posts could not load."); setFeedHasMore(false); }
    finally { loadingMoreRef.current = false; }
  }, [feedHasMore, feedPage]);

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
  }, [posts.length, loadMore, feedHasMore]);


  useEffect(() => {
    const nextAudio = posts[active + 1]?.audio?.audioUrl;
    if (!nextAudio || typeof fetch !== "function") return;
    void getIjamboAudioBytes(nextAudio).catch(() => undefined);
  }, [active, posts]);

  useEffect(() => {
    if (!feedLoaded || !initialTargetId) return;
    const target = feedRef.current?.querySelector(`[data-post="${CSS.escape(initialTargetId)}"]`) as HTMLElement | null;
    if (target) { feedRef.current?.scrollTo({ top: target.offsetTop, behavior: "auto" }); setActive(Number(target.dataset.index) || 0); }
  }, [posts, feedLoaded, initialTargetId]);

  useEffect(() => {
    if (!feedLoaded) return;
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

  const toggleLike = useCallback((id: string, force?: boolean) => {
    const target = posts.find((post) => post.id === id);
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
    setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: nextLiked, likes: Math.max(0, previousCount + (nextLiked ? 1 : -1)) } : post));
    const request = nextLiked ? api.ijamboLike(id) : api.ijamboUnlike(id);
    void request.then((result) => {
      setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: result.likedByMe, likes: result.likeCount } : post));
    }).catch((cause) => {
      setPosts((current) => current.map((post) => post.id === id ? { ...post, likedByMe: currentlyLiked, likes: previousCount } : post));
      if ((cause as { status?: number })?.status === 401) window.dispatchEvent(new CustomEvent("meet-open-auth"));
      toast(cause instanceof Error ? cause.message : "Your like could not be saved.");
    });
  }, [posts]);
  const toggleSave = useCallback((id: string) => {
    setSaved((current) => { const has = current.includes(id); const next = has ? current.filter((v) => v !== id) : [...current, id]; writeList(SAVES_KEY, next); toast(has ? "Removed from saved" : "Saved to your collection"); return next; });
  }, []);
  const share = useCallback(async (post: IjamboPost) => {
    const url = `${window.location.origin}/ijambo/${encodeURIComponent(post.id)}`;
    const text = `“${post.text}” — ${post.reference}`;
    try {
      if (navigator.share) { await navigator.share({ title: "Ijambo · Ijambo ry’Imana", text, url }); return; }
      await navigator.clipboard.writeText(`${text}\n${url}`); toast("Verse link copied");
    } catch (error) { if ((error as Error)?.name !== "AbortError") { try { await navigator.clipboard.writeText(`${text}\n${url}`); toast("Verse link copied"); } catch { toast("Could not share right now"); } } }
  }, []);

  const editPost = useCallback((post: IjamboPost) => setEditingPost(post), []);
  const deletePost = useCallback(async (post: IjamboPost) => {
    if (!window.confirm("Delete this Ijambo post? This also removes its likes.")) return;
    try {
      await api.ijamboDeletePost(post.id);
      setPosts((current) => current.filter((item) => item.id !== post.id));
      toast("Ijambo post deleted.");
    } catch (cause) { toast(cause instanceof Error ? cause.message : "The post could not be deleted."); }
  }, []);

  const likedSet = useMemo(() => new Set(posts.filter((post) => post.likedByMe).map((post) => post.id)), [posts]);
  const savedSet = useMemo(() => new Set(saved), [saved]);
  const style = { "--ij-count": posts.length } as CSSProperties;

  return (
    <section className={`ij-page ${ready ? "ij-ready" : ""}`} aria-label="Ijambo — Word of God" style={style}>
      <div className="ij-stage">
        <div className="ij-feed" ref={feedRef} tabIndex={0} style={{ background: barColor }}>
          {posts.map((post, index) => (
            <PostCard key={post.id} post={post} index={index} near={Math.abs(index - active) <= 1} liked={likedSet.has(post.id)} saved={savedSet.has(post.id)} first={index === 0} manageable={Boolean(isAdmin || (currentUserId && post.creatorId === currentUserId))} onLike={toggleLike} onSave={toggleSave} onShare={share} onEdit={editPost} onDelete={deletePost}/>
          ))}
          <article className="ij-card ij-theme-end" data-index={posts.length} data-load-more="true">
            <div className="ij-body ij-end">
              <p className="ij-quote ij-q-lg">{feedHasMore ? "More words are waiting." : "Ijambo ry’Imana rirahari uyu munsi."}</p>
              <p className="ij-end-note">{feedHasMore ? "Loading more posts…" : "That is all for today. Come back tomorrow for a new word."}</p>
              <button type="button" className="ij-end-btn" onClick={() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>Back to the first word</button>
            </div>
          </article>
        </div>
        <button type="button" className="ij-menu" aria-label="Open menu" onClick={() => window.dispatchEvent(new CustomEvent("ijambo-menu"))}><Menu size={20}/></button>
        <SoundButton wanted={sound.wanted} playing={sound.playing} onToggle={sound.toggle}/>
        {canCreate && <button type="button" className="ij-create" onClick={() => setStudioOpen(true)} aria-label="Create an Ijambo post"><span>+</span></button>}
      </div>
      {feedError && <span className="ij-feed-notice" role="status">Showing saved Ijambo content while the live feed is unavailable.</span>}
      {(studioOpen || editingPost) && <IjamboStudio initialPost={editingPost} onClose={() => { setStudioOpen(false); setEditingPost(null); }} onPublished={(post) => { const background = resolveIjamboBackground(post.backgroundId); const theme = background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, IjamboPost["theme"]>)[background.id] || "custom" : "custom"; const normalized = { ...post, theme, mood: 0 } as IjamboPost; setPosts((current) => current.some((item) => item.id === normalized.id) ? current.map((item) => item.id === normalized.id ? normalized : item) : [normalized, ...current]); if (!editingPost) setActive(0); setStudioOpen(false); setEditingPost(null); if (!editingPost) requestAnimationFrame(() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })); toast(editingPost ? "Your changes were saved." : "Your Ijambo post is now published."); }}/>} 
    </section>
  );
}

export const IjamboPage = memo(IjamboPageInner);
