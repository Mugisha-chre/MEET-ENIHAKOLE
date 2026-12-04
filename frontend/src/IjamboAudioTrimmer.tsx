import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { Music2, Pause, Play, Trash2 } from "lucide-react";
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
  const durationOptions = [5, 10, 15, 20, 30, 45, 60].filter((value) => value <= maxClipSeconds && value <= (audio?.duration || 0));
  if (audio && trimDuration <= maxClipSeconds && trimDuration <= audio.duration && !durationOptions.includes(Math.round(trimDuration))) durationOptions.push(Math.round(trimDuration));
  durationOptions.sort((a, b) => a - b);
  return <div className="ij-audio-trim">
    <header className="ij-trim-header"><button type="button" onClick={onRemove} aria-label="Remove music"><Trash2 size={19}/></button><div>{audio?.coverUrl ? <img src={audio.coverUrl} alt=""/> : <span><Music2 size={18}/></span>}</div><button type="button" className="ij-trim-done" onClick={onDone}>Done</button></header>
    <div className="ij-trim-preview-canvas" style={{ background: backgroundCss }}><IjamboBackgroundArt backgroundId={draft.backgroundId}/>{draft.layers.slice(0, 24).map((layer) => {
      const isShape = layer.type === "circle" || layer.type === "rectangle" || layer.type === "square";
      const shapeStyle: React.CSSProperties = isShape ? { width: `${layer.shapeWidth || (layer.type === "rectangle" ? 46 : 22)}%`, height: layer.type === "circle" || layer.type === "square" ? "auto" : `${layer.shapeHeight || 15}%`, aspectRatio: layer.type === "circle" || layer.type === "square" ? "1 / 1" : undefined, backgroundColor: layer.style.color, opacity: layer.shapeOpacity ?? .24, borderRadius: layer.type === "circle" ? "50%" : layer.type === "square" ? "8%" : "9px" } : {};
      return <span key={layer.id} className={isShape ? `ij-trim-shape is-${layer.type}` : ""} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.style.color, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align, transform: `translate(-50%,-50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, ...shapeStyle }}>{isShape ? null : layer.text}</span>;
    })}{draft.reference && !draft.layers.some((layer) => layer.source === "reference") && <i className="ij-trim-ref">{draft.reference}</i>}{audio && draft.audioDisplay !== "none" && <em className={`ij-trim-chip ${draft.audioDisplay === "sticker" ? "is-sticker" : ""} ${draft.audioChipX != null && draft.audioChipY != null ? "is-placed" : ""}`} style={draft.audioChipX != null && draft.audioChipY != null ? { left: `${draft.audioChipX}%`, top: `${draft.audioChipY}%`, bottom: "auto", transform: `translate(-50%, -50%) scale(${draft.audioChipScale ?? 1}) rotate(${draft.audioChipRotation ?? 0}deg)` } : undefined}><span className="ij-mini-eq"><i/><i/><i/></span><span>{audio.title}</span>{draft.audioDisplay === "sticker" ? <small>{audio.artist}</small> : null}</em>}</div>
    <div className="ij-trim-style-row"><button type="button" className={draft.audioDisplay === "none" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "none" }))}>Music only</button><button type="button" className={draft.audioDisplay === "chip" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "chip" }))}>Music chip</button><button type="button" className={draft.audioDisplay === "sticker" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "sticker" }))}>Title sticker</button></div>
    <div className="ij-trim-track"><b>{audio?.title}</b><span>{audio?.artist} · {formatTime(audio?.duration || 0)}</span></div>
    <div className="ij-trim-progress"><span style={{ left: `${((draft.audioStart || 0) / Math.max(1, audio?.duration || 1)) * 100}%`, width: `${((draft.audioEnd - draft.audioStart) / Math.max(1, audio?.duration || 1)) * 100}%` }}/><i style={{ left: `${(audioPlayhead / Math.max(1, audio?.duration || 1)) * 100}%` }}/></div>
    <div className="ij-trim-playrow"><button type="button" onClick={onTogglePlayback}>{isPlaying ? <Pause size={18}/> : <Play size={18}/>}</button><span>{formatTime(audioPlayhead)}</span><label><select value={Math.round(trimDuration)} onChange={(event) => onDurationChange(Number(event.target.value))}>{durationOptions.map((value) => <option key={value} value={value}>{value}s</option>)}</select></label><span>{formatTime(audio?.duration || 0)}</span></div>
    {audio && <WaveformStrip peaks={audio.waveform || []} duration={audio.duration} start={draft.audioStart} end={draft.audioEnd} playhead={audioPlayhead} onStartChange={onSelectionChange}/>}
    {audioError && <p className="ij-audio-error">{audioError}</p>}
  </div>;
}

function WaveformStrip({ peaks, duration, start, end, playhead, onStartChange }: { peaks: number[]; duration: number; start: number; end: number; playhead: number; onStartChange: (start: number, commitSelection?: boolean) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; start: number; lastX: number; lastTime: number; velocity: number } | null>(null);
  const pendingRef = useRef<number | null>(null);
  const pixelsPerSecond = Math.max(120, duration * 4) / Math.max(.1, duration);
  const clipLength = Math.max(.1, end - start);
  const clipWidth = Math.max(30, clipLength * pixelsPerSecond);
  const left = -(start * pixelsPerSecond) - clipWidth / 2;
  const progress = Math.max(0, Math.min(1, (playhead - start) / clipLength));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.max(120, duration * 4);
    const height = 76;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width * ratio);
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);
    context.clearRect(0, 0, width, height);
    const values = peaks.length ? peaks : Array.from({ length: 180 }, () => 0);
    const step = width / values.length;
    values.forEach((peak, index) => {
      const barHeight = Math.max(4, Math.min(height - 8, Math.max(0, peak) * 64));
      context.fillStyle = "rgba(224,216,220,.48)";
      context.beginPath();
      context.roundRect(index * step + .5, (height - barHeight) / 2, Math.max(1, step - 2), barHeight, 2);
      context.fill();
    });
  }, [peaks, duration]);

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
    let currentStart = Math.max(0, Math.min(Math.max(0, duration - clipLength), pointer.start - delta / pixelsPerSecond));
    onStartChange(currentStart, false);
    const velocity = Math.max(-1.4, Math.min(1.4, pointer.velocity));
    pointerRef.current = null;
    let speed = -velocity * 16 / pixelsPerSecond;
    let frame = 0;
    let lastTick = Math.floor(currentStart / 5);
    const coast = () => {
      frame += 1;
      speed *= .91;
      if (Math.abs(speed) < .002 || frame > 45) {
        onStartChange(currentStart, true);
        return;
      }
      const nextStart = Math.max(0, Math.min(Math.max(0, duration - clipLength), currentStart + speed));
      if (nextStart === currentStart) {
        onStartChange(currentStart, true);
        return;
      }
      currentStart = nextStart;
      const tick = Math.floor(currentStart / 5);
      if (tick !== lastTick) {
        lastTick = tick;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(5);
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

  return <div className="ij-waveform-scroll" onPointerDown={(event) => {
    pointerRef.current = { x: event.clientX, start, lastX: event.clientX, lastTime: performance.now(), velocity: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }} onPointerMove={onMove} onPointerUp={finishDrag} onPointerCancel={finishDrag} aria-label="Drag or flick the waveform to choose the clip start">
    <canvas ref={canvasRef} style={{ transform: `translateX(${left}px)` }}/>
    <span className="ij-waveform-selection" style={{ width: `${clipWidth}px` }}><i style={{ width: `${progress * 100}%` }}/></span>
  </div>;
}
