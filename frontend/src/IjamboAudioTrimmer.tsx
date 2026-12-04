import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Check, ChevronDown, Music2, Pause, Play, RectangleHorizontal, SquareSlash, StickyNote, Trash2 } from "lucide-react";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import type { IjamboEditorDraft } from "./ijamboStudioTypes";

function formatTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

type Props = {
  draft: IjamboEditorDraft;
  backgroundCss: string;
  maxClipSeconds: number;
  setDraft: Dispatch<SetStateAction<IjamboEditorDraft>>;
  audioPlayhead: number;
  isPlaying: boolean;
  audioError: string;
  onRemove: () => void;
  onDone: () => void;
  onTogglePlayback: () => void;
  onDurationChange: (value: number) => void;
  onSelectionChange: (start: number, commitSelection?: boolean) => void;
};

export default function IjamboAudioTrimmer({ draft, backgroundCss, maxClipSeconds, setDraft, audioPlayhead, isPlaying, audioError, onRemove, onDone, onTogglePlayback, onDurationChange, onSelectionChange }: Props) {
  const audio = draft.audio;
  const trimDuration = audio ? Math.max(5, Math.min(maxClipSeconds, draft.audioEnd - draft.audioStart || 15)) : 15;
  const songLength = Math.max(1, audio?.duration || 1);
  const clipStart = Math.max(0, draft.audioStart || 0);
  const clipEnd = Math.max(clipStart, draft.audioEnd || clipStart);
  const clampedPlayhead = Math.max(clipStart, Math.min(clipEnd || clipStart, audioPlayhead));
  const pct = (seconds: number) => `${Math.max(0, Math.min(100, (seconds / songLength) * 100))}%`;
  // Every whole second from 5 to the longest clip the platform allows (and never longer than the song itself).
  const longest = Math.max(5, Math.min(Math.floor(maxClipSeconds), Math.floor(audio?.duration || 0)));
  const durationOptions = Array.from({ length: Math.max(0, longest - 4) }, (_, index) => index + 5);
  const modes: Array<{ id: IjamboEditorDraft["audioDisplay"]; label: string; icon: React.ReactNode }> = [
    { id: "none", label: "Music only", icon: <SquareSlash size={20}/> },
    { id: "chip", label: "Music chip", icon: <RectangleHorizontal size={20}/> },
    { id: "sticker", label: "Title sticker", icon: <StickyNote size={20}/> },
  ];
  const [labelTick, setLabelTick] = useState(1);
  const activeMode = modes.find((mode) => mode.id === draft.audioDisplay) || modes[1]!;
  const chooseMode = (id: IjamboEditorDraft["audioDisplay"]) => { setDraft((current) => ({ ...current, audioDisplay: id })); setLabelTick((value) => value + 1); };
  return <div className="ij-audio-trim ij-trim-v2">
    <header className="ij-trim-header"><button type="button" onClick={onRemove} aria-label="Remove music"><Trash2 size={19}/></button><div>{audio?.coverUrl ? <img src={audio.coverUrl} alt=""/> : <span><Music2 size={18}/></span>}</div><button type="button" className="ij-trim-done" onClick={onDone}>Done</button></header>
    <div className="ij-trim-stage">
      <div className="ij-trim-preview-canvas" style={{ background: backgroundCss }}><IjamboBackgroundArt backgroundId={draft.backgroundId}/>{draft.layers.slice(0, 24).map((layer) => {
        const isShape = layer.type === "circle" || layer.type === "rectangle" || layer.type === "square";
        const shapeStyle: React.CSSProperties = isShape ? { width: `${layer.shapeWidth || (layer.type === "rectangle" ? 46 : 22)}%`, height: layer.type === "circle" || layer.type === "square" ? "auto" : `${layer.shapeHeight || 15}%`, aspectRatio: layer.type === "circle" || layer.type === "square" ? "1 / 1" : undefined, backgroundColor: layer.style.color, opacity: layer.shapeOpacity ?? .24, borderRadius: layer.type === "circle" ? "50%" : layer.type === "square" ? "8%" : "9px" } : {};
        return <span key={layer.id} className={isShape ? `ij-trim-shape is-${layer.type}` : ""} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.style.color, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align, transform: `translate(-50%,-50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, ...shapeStyle }}>{isShape ? null : layer.text}</span>;
      })}{draft.reference && !draft.layers.some((layer) => layer.source === "reference") && <i className="ij-trim-ref">{draft.reference}</i>}{audio && draft.audioDisplay !== "none" && <em className={`ij-trim-chip is-static ${draft.audioDisplay === "sticker" ? "is-sticker" : ""}`}><span className="ij-mini-eq"><i/><i/><i/></span><span>{audio.title}</span>{draft.audioDisplay === "sticker" ? <small>{audio.artist}</small> : null}</em>}
        <div className="ij-trim-dim" aria-hidden="true"/>
        <div className="ij-trim-mode-label" key={labelTick} aria-live="polite">{activeMode.label}</div>
        <div className="ij-trim-modes" role="radiogroup" aria-label="How the music shows on your card">{modes.map((mode) => <button key={mode.id} type="button" role="radio" aria-checked={draft.audioDisplay === mode.id} aria-label={mode.label} title={mode.label} className={draft.audioDisplay === mode.id ? "is-active" : ""} onClick={() => chooseMode(mode.id)}>{mode.icon}</button>)}</div>
        <div className="ij-trim-transport">
          <button type="button" className="ij-trim-play-btn" onClick={onTogglePlayback} aria-label={isPlaying ? "Pause preview" : "Play preview"}>{isPlaying ? <Pause size={26} fill="currentColor"/> : <Play size={26} fill="currentColor"/>}</button>
          <div className="ij-trim-bar" role="progressbar" aria-label="Song position" aria-valuemin={0} aria-valuemax={Math.round(songLength)} aria-valuenow={Math.round(clampedPlayhead)}>
            <span className="ij-trim-bar-fill" style={{ left: pct(clipStart), width: `${Math.max(0, Math.min(100, ((clampedPlayhead - clipStart) / songLength) * 100))}%` }}/>
            <i className="ij-trim-dot" style={{ left: pct(clipStart) }}/><i className="ij-trim-dot" style={{ left: pct(clampedPlayhead) }}/><i className="ij-trim-dot" style={{ left: pct(clipEnd) }}/>
          </div>
          <span className="ij-trim-time">{formatTime(audioPlayhead)}</span>
        </div>
      </div>
    </div>
    <DurationPicker value={Math.round(trimDuration)} options={durationOptions} onChange={onDurationChange}/>
    {audio && <WaveformStrip peaks={audio.waveform || []} duration={audio.duration} start={draft.audioStart} end={draft.audioEnd} playhead={audioPlayhead} onStartChange={onSelectionChange}/>}
    {audioError && <p className="ij-audio-error">{audioError}</p>}
  </div>;
}

/** App-styled replacement for the browser's <select>: a pill that opens a scrolling list with every single second. */
function DurationPicker({ value, options, onChange }: { value: number; options: number[]; onChange: (value: number) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const list = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
  useLayoutEffect(() => {
    if (!open) return;
    const holder = listRef.current; const active = holder?.querySelector<HTMLElement>("[aria-selected='true']");
    if (holder && active) holder.scrollTop = active.offsetTop - (holder.clientHeight - active.offsetHeight) / 2;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); return; }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const index = list.indexOf(value); const next = list[Math.max(0, Math.min(list.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next !== undefined && next !== value) onChange(next);
    };
    document.addEventListener("pointerdown", onDown, true); document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("keydown", onKey, true); };
  }, [open, list, value, onChange]);
  return <div className="ij-trim-duration" ref={rootRef}>
    {open && <div className="ij-trim-duration-menu" role="listbox" aria-label="Clip length in seconds" ref={listRef}>{list.map((seconds) => <button key={seconds} type="button" role="option" aria-selected={seconds === value} className={seconds === value ? "is-selected" : ""} onClick={() => { if (seconds !== value) onChange(seconds); setOpen(false); }}><span>{seconds}s</span>{seconds === value ? <Check size={15}/> : null}</button>)}</div>}
    <button type="button" className="ij-trim-duration-btn" aria-haspopup="listbox" aria-expanded={open} aria-label={`Clip length ${value} seconds`} onClick={() => setOpen((current) => !current)}>{value}s <ChevronDown size={16}/></button>
  </div>;
}

/** Scrolling waveform with a fixed selection frame in the middle. The scale is the same for every song (seconds always take the same width),
 *  so short and long songs look identical and only the section that is on screen is drawn - the whole song is never squeezed to fit. */
function WaveformStrip({ peaks, duration, start, end, playhead, onStartChange }: { peaks: number[]; duration: number; start: number; end: number; playhead: number; onStartChange: (start: number, commitSelection?: boolean) => void }) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; start: number; lastX: number; lastTime: number; velocity: number } | null>(null);
  const pendingRef = useRef<number | null>(null);
  const [width, setWidth] = useState(340);
  const [themeTick, setThemeTick] = useState(0);
  const HEIGHT = 84; const BAR_PITCH = 5; const BAR_WIDTH = 2;
  const pixelsPerSecond = Math.max(7, Math.min(14, width / 38));
  const clipLength = Math.max(.1, end - start);
  const clipWidth = Math.max(30, clipLength * pixelsPerSecond);
  const progress = Math.max(0, Math.min(1, (playhead - start) / clipLength));

  useLayoutEffect(() => {
    const holder = holderRef.current; if (!holder) return;
    const measure = () => setWidth(Math.max(200, Math.round(holder.clientWidth)));
    measure();
    if (typeof ResizeObserver === "undefined") { window.addEventListener("resize", measure); return () => window.removeEventListener("resize", measure); }
    const observer = new ResizeObserver(measure); observer.observe(holder);
    return () => observer.disconnect();
  }, []);
  // Light/dark switches change the bar colours (CSS variables), so redraw when the theme attribute changes.
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setThemeTick((value) => value + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current; const holder = holderRef.current;
    if (!canvas || !holder) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width * ratio); canvas.height = Math.ceil(HEIGHT * ratio);
    canvas.style.width = `${width}px`; canvas.style.height = `${HEIGHT}px`;
    const context = canvas.getContext("2d"); if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, HEIGHT);
    const styles = getComputedStyle(holder);
    const onColour = styles.getPropertyValue("--ij-wave-on").trim() || "#ffffff";
    const offColour = styles.getPropertyValue("--ij-wave-off").trim() || "rgba(255,255,255,.38)";
    const barSeconds = BAR_PITCH / pixelsPerSecond;
    const centreTime = (start + end) / 2;
    const firstTime = centreTime - width / 2 / pixelsPerSecond; const lastTime = centreTime + width / 2 / pixelsPerSecond;
    const total = Math.max(0, duration);
    const sample = (time: number) => {
      if (!peaks.length) return 0.04;
      const position = Math.max(0, Math.min(peaks.length - 1, (time / Math.max(.1, total)) * (peaks.length - 1)));
      const low = Math.floor(position); const high = Math.min(peaks.length - 1, low + 1);
      return Math.max(0, Math.min(1, (peaks[low] || 0) * (1 - (position - low)) + (peaks[high] || 0) * (position - low)));
    };
    for (let index = Math.floor(firstTime / barSeconds) - 1; index <= Math.ceil(lastTime / barSeconds) + 1; index += 1) {
      const time = index * barSeconds;
      if (time < 0 || time > total) continue;
      const x = Math.round((width / 2 + (time - centreTime) * pixelsPerSecond) * ratio) / ratio;
      const barHeight = Math.max(4, Math.min(HEIGHT - 20, sample(time) * (HEIGHT - 22)));
      context.fillStyle = time >= start - barSeconds / 2 && time <= end + barSeconds / 2 ? onColour : offColour;
      context.beginPath();
      context.roundRect(x - BAR_WIDTH / 2, (HEIGHT - barHeight) / 2, BAR_WIDTH, barHeight, BAR_WIDTH / 2);
      context.fill();
    }
  }, [peaks, duration, start, end, width, pixelsPerSecond, themeTick]);

  const onMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer) return;
    const now = performance.now();
    const deltaX = event.clientX - pointer.x;
    const deltaTime = Math.max(1, now - pointer.lastTime);
    pointer.velocity = (event.clientX - pointer.lastX) / deltaTime;
    pointer.lastX = event.clientX;
    pointer.lastTime = now;
    if (pendingRef.current !== null) cancelAnimationFrame(pendingRef.current);
    pendingRef.current = requestAnimationFrame(() => {
      onStartChange(pointer.start - deltaX / pixelsPerSecond, false);
      pendingRef.current = null;
    });
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer) return;
    if (pendingRef.current !== null) {
      cancelAnimationFrame(pendingRef.current);
      pendingRef.current = null;
    }
    const delta = event.clientX - pointer.x;
    const limit = Math.max(0, duration - clipLength);
    let currentStart = Math.max(0, Math.min(limit, pointer.start - delta / pixelsPerSecond));
    onStartChange(currentStart, false);
    const velocity = Math.max(-1.4, Math.min(1.4, pointer.velocity));
    pointerRef.current = null;
    let speed = -velocity * 16 / pixelsPerSecond;
    let frame = 0;
    let lastTick = Math.floor(currentStart);
    const coast = () => {
      frame += 1;
      speed *= .91;
      if (Math.abs(speed) < .002 || frame > 45) {
        onStartChange(currentStart, true);
        return;
      }
      const nextStart = Math.max(0, Math.min(limit, currentStart + speed));
      if (nextStart === currentStart) {
        onStartChange(currentStart, true);
        return;
      }
      currentStart = nextStart;
      const tick = Math.floor(currentStart);
      if (tick !== lastTick) {
        lastTick = tick;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(4);
      }
      onStartChange(currentStart, false);
      pendingRef.current = requestAnimationFrame(coast);
    };
    if (Math.abs(speed) > .05) pendingRef.current = requestAnimationFrame(coast);
    else onStartChange(currentStart, true);
  };

  useEffect(() => () => {
    if (pendingRef.current !== null) cancelAnimationFrame(pendingRef.current);
  }, []);

  return <div className="ij-wave-strip" ref={holderRef} onPointerDown={(event) => {
    if (pendingRef.current !== null) { cancelAnimationFrame(pendingRef.current); pendingRef.current = null; }
    pointerRef.current = { x: event.clientX, start, lastX: event.clientX, lastTime: performance.now(), velocity: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }} onPointerMove={onMove} onPointerUp={finishDrag} onPointerCancel={finishDrag} aria-label="Drag or flick the waveform to choose the clip start">
    <span className="ij-wave-frame" style={{ width: `${clipWidth}px` }}><i style={{ width: `${progress * 100}%` }}/></span>
    <canvas ref={canvasRef}/>
  </div>;
}
