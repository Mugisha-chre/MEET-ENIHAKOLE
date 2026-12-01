import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Bookmark, Heart, Menu, Share2 } from "lucide-react";
import { IJAMBO_POSTS, type IjamboPost } from "./ijamboPosts";

const LIKES_KEY = "ijambo-likes";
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

function useAmbientSound(mood: number) {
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
    if (!wanted) { engineRef.current?.stop(); setPlaying(false); return; }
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
  }, [wanted, tryStart]);

  useEffect(() => { engineRef.current?.setMood(mood); }, [mood]);

  useEffect(() => {
    const onVisibility = () => {
      const engine = engineRef.current; if (!engine) return;
      if (document.hidden) { engine.stop(); setPlaying(false); } else if (wanted) void tryStart();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [wanted, tryStart]);

  useEffect(() => () => { engineRef.current?.close(); engineRef.current = null; }, []);

  const toggle = useCallback(() => {
    setWanted((current) => { const next = !current; try { localStorage.setItem(SOUND_KEY, next ? "on" : "off"); } catch { /* ignore */ } return next; });
  }, []);
  return { wanted, playing, toggle };
}

function SoundButton({ wanted, playing, onToggle }: { wanted: boolean; playing: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`ij-sound ${playing ? "ij-sound-on" : ""} ${!wanted ? "ij-sound-off" : ""}`} onClick={onToggle} aria-pressed={wanted} aria-label={wanted ? "Turn background sound off" : "Turn background sound on"} title={wanted ? "Background sound on" : "Background sound off"}>
      <span className="ij-eq" aria-hidden="true"><i/><i/><i/><i/></span>
      {!wanted && <span className="ij-sound-slash" aria-hidden="true"/>}
    </button>
  );
}

/* ───────── Card art (pure CSS / SVG, no images to load) ───────── */
function CardArt({ theme }: { theme: IjamboPost["theme"] }) {
  if (theme === "sunrise") return (
    <svg className="ij-art ij-art-scene" viewBox="0 0 390 800" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <circle cx="195" cy="470" r="150" fill="#ffe3a6" opacity=".18"/><circle cx="195" cy="470" r="104" fill="#ffe3a6" opacity=".22"/><circle cx="195" cy="470" r="66" fill="#fff3cf" opacity=".96"/>
      <path d="M0 505 Q90 445 190 495 T390 475 V800 H0z" fill="#6b2a45"/><path d="M0 545 Q110 495 220 540 T390 515 V800 H0z" fill="#4a1e2c"/><path d="M0 595 Q130 555 250 590 T390 575 V800 H0z" fill="#2a0f1b"/>
    </svg>
  );
  if (theme === "midnight") return <div className="ij-art ij-art-stars" aria-hidden="true"><span className="ij-moon"/></div>;
  if (theme === "royal") return <div className="ij-art ij-art-rays" aria-hidden="true"><span className="ij-art-cross"/></div>;
  if (theme === "cream") return <div className="ij-art ij-art-frame" aria-hidden="true"><svg viewBox="0 0 26 36" className="ij-frame-cross"><path d="M10 0h6v10h10v6H16v20h-6V16H0v-6h10z" fill="currentColor"/></svg></div>;
  return <div className="ij-art ij-art-glow" aria-hidden="true"><i className="ij-ring ij-ring-a"/><i className="ij-ring ij-ring-b"/><span className="ij-bigquote">“</span></div>;
}

interface PostCardProps { post: IjamboPost; index: number; near: boolean; liked: boolean; saved: boolean; first: boolean; onLike: (id: string, force?: boolean) => void; onSave: (id: string) => void; onShare: (post: IjamboPost) => void; }

const PostCard = memo(function PostCard({ post, index, near, liked, saved, first, onLike, onSave, onShare }: PostCardProps) {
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
  // Cards far from the screen stay as a plain themed background (same colours, nothing heavy to paint); the neighbours of the current card are fully built before you reach them.
  if (!near) return <article className={`ij-card ij-theme-${post.theme}`} data-index={index} data-post={post.id} aria-hidden="true"/>;
  return (
    <article className={`ij-card ij-near ij-theme-${post.theme}`} data-index={index} data-post={post.id} onClick={handleTap} aria-label={`${post.reference}: ${post.text}`}>
      <CardArt theme={post.theme}/>
      <div className="ij-body">
        <p className={`ij-quote ${sizeClass}`}>{post.text}</p>
        <div className="ij-ref"><span>{post.reference}</span></div>
      </div>
      <div className="ij-rail">
        <button type="button" className={`ij-action ${liked ? "ij-action-on ij-action-like" : ""}`} onClick={() => onLike(post.id)} aria-pressed={liked} aria-label={liked ? "Remove like" : "Like"}><i><Heart size={24} fill={liked ? "currentColor" : "none"}/></i><b>{compact(post.likes + (liked ? 1 : 0))}</b></button>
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
  const posts = IJAMBO_POSTS;
  const [liked, setLiked] = useState<string[]>(() => readList(LIKES_KEY));
  const [saved, setSaved] = useState<string[]>(() => readList(SAVES_KEY));
  const [active, setActive] = useState(() => {
    const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    const found = id ? IJAMBO_POSTS.findIndex((post) => post.id === id) : -1;
    return found >= 0 ? found : 0;
  });
  const feedRef = useRef<HTMLDivElement | null>(null);
  const sound = useAmbientSound(posts[active]?.mood ?? 0);
  const [ready, setReady] = useState(false);

  // Wait (briefly) for the verse font so text never visibly swaps after the page appears.
  useEffect(() => {
    let alive = true;
    const done = () => { if (alive) requestAnimationFrame(() => setReady(true)); };
    const timer = window.setTimeout(done, 1400);
    try { void Promise.all([document.fonts.load("600 32px Lora"), document.fonts.load("700 12px Manrope")]).then(() => { window.clearTimeout(timer); done(); }, done); } catch { done(); }
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  const barColor = BAR_COLORS[posts[active]?.theme ?? "end"] ?? BAR_COLORS.burgundy;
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

  useEffect(() => {
    const feed = feedRef.current; if (!feed) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => { if (entry.isIntersecting && entry.intersectionRatio >= 0.6) setActive(Number((entry.target as HTMLElement).dataset.index) || 0); });
    }, { root: feed, threshold: [0.6] });
    feed.querySelectorAll("[data-index]").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [posts.length]);

  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    if (!id) return;
    const target = feedRef.current?.querySelector(`[data-post="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (target) feedRef.current?.scrollTo({ top: target.offsetTop, behavior: "auto" });
  }, []);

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
    setLiked((current) => { const has = current.includes(id); if (force && has) return current; const next = has ? current.filter((v) => v !== id) : [...current, id]; writeList(LIKES_KEY, next); return next; });
  }, []);
  const toggleSave = useCallback((id: string) => {
    setSaved((current) => { const has = current.includes(id); const next = has ? current.filter((v) => v !== id) : [...current, id]; writeList(SAVES_KEY, next); toast(has ? "Removed from saved" : "Saved to your collection"); return next; });
  }, []);
  const share = useCallback(async (post: IjamboPost) => {
    const url = `${window.location.origin}/ijambo#${post.id}`;
    const text = `“${post.text}” — ${post.reference}`;
    try {
      if (navigator.share) { await navigator.share({ title: "Ijambo · Ijambo ry’Imana", text, url }); return; }
      await navigator.clipboard.writeText(`${text}\n${url}`); toast("Verse link copied");
    } catch (error) { if ((error as Error)?.name !== "AbortError") { try { await navigator.clipboard.writeText(`${text}\n${url}`); toast("Verse link copied"); } catch { toast("Could not share right now"); } } }
  }, []);

  const likedSet = useMemo(() => new Set(liked), [liked]);
  const savedSet = useMemo(() => new Set(saved), [saved]);
  const style = { "--ij-count": posts.length } as CSSProperties;

  return (
    <section className={`ij-page ${ready ? "ij-ready" : ""}`} aria-label="Ijambo — Word of God" style={style}>
      <div className="ij-stage">
        <div className="ij-feed" ref={feedRef} tabIndex={0} style={{ background: barColor }}>
          {posts.map((post, index) => (
            <PostCard key={post.id} post={post} index={index} near={Math.abs(index - active) <= 1} liked={likedSet.has(post.id)} saved={savedSet.has(post.id)} first={index === 0} onLike={toggleLike} onSave={toggleSave} onShare={share}/>
          ))}
          <article className="ij-card ij-theme-end" data-index={posts.length}>
            <div className="ij-body ij-end">
              <p className="ij-quote ij-q-lg">Ijambo ry’Imana rirahari uyu munsi.</p>
              <p className="ij-end-note">That is all for today. Come back tomorrow for a new word.</p>
              <button type="button" className="ij-end-btn" onClick={() => feedRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>Back to the first word</button>
            </div>
          </article>
        </div>
        <button type="button" className="ij-menu" aria-label="Open menu" onClick={() => window.dispatchEvent(new CustomEvent("ijambo-menu"))}><Menu size={20}/></button>
        <SoundButton wanted={sound.wanted} playing={sound.playing} onToggle={sound.toggle}/>
      </div>
    </section>
  );
}

export const IjamboPage = memo(IjamboPageInner);
