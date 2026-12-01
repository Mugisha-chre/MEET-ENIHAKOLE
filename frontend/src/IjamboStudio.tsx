import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Copy, Music2, Pause, Play, Plus, Redo2, RotateCw, Save, Search, Trash2, Undo2, X } from "lucide-react";
import { api } from "./api";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import { IJAMBO_BACKGROUNDS, type IjamboBackgroundCategory, resolveIjamboBackground } from "../shared/ijamboBackgrounds";
import type { IjamboPost } from "./ijamboPosts";

type Layer = NonNullable<IjamboPost["layers"]>[number];
type AudioTrack = { id: string; title: string; artist: string; tags: string[]; coverUrl?: string; audioUrl: string; duration: number; waveform: number[]; usageCount?: number };
type EditorDraft = { backgroundId: string; layers: Layer[]; text: string; reference: string; caption: string; tags: string[]; audio: AudioTrack | null; audioStart: number; audioEnd: number };
const DRAFT_KEY = "ijambo-studio-draft-v1";
const categories: IjamboBackgroundCategory[] = ["Existing", "Burgundy & Gold", "Dark & Elegant", "Soft Light", "Sunrise & Sunset", "Nature & Olive", "Ocean & Sky", "Pastel", "Bold & Vibrant", "Minimal", "Texture/Pattern"];
const defaultDraft = (): EditorDraft => ({ backgroundId: "legacy-01", layers: [{ id: crypto.randomUUID(), text: "Ijambo ry’Imana", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Lora", fontSize: 8.2, color: "#ffffff", align: "center", weight: "700" } }], text: "Ijambo ry’Imana", reference: "", caption: "", tags: [], audio: null, audioStart: 0, audioEnd: 15 });
function draftFromPost(post: IjamboPost): EditorDraft {
  const background = resolveIjamboBackground(post.backgroundId);
  const fallbackLayer: Layer = { id: crypto.randomUUID(), text: post.text || "", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Lora", fontSize: 8, color: background.textTone === "light" ? "#ffffff" : "#35212a", align: "center", weight: "700" } };
  const audio = post.audio ? { ...post.audio, tags: post.audio.tags || [], coverUrl: post.audio.coverUrl || "" } : null;
  return { backgroundId: post.backgroundId || "legacy-01", layers: post.layers?.length ? clone(post.layers) : [fallbackLayer], text: post.text || "", reference: post.reference || "", caption: post.caption || "", tags: post.tags || [], audio, audioStart: post.audioStart || 0, audioEnd: post.audioEnd || (audio ? Math.min(audio.duration, 15) : 15) };
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function formatTime(seconds: number) { const value = Math.max(0, Math.floor(seconds || 0)); return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`; }
function likelyLowContrast(color: string, tone: "light" | "dark") {
  const match = color.match(/^#([0-9a-f]{6})$/i);
  if (!match) return true;
  const raw = match[1]!;
  const channel = (offset: number) => {
    const value = parseInt(raw.slice(offset, offset + 2), 16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  };
  const luminance = .2126 * channel(0) + .7152 * channel(2) + .0722 * channel(4);
  return tone === "light" ? luminance < .2 : luminance > .8;
}
function readDraft(): EditorDraft { try { const parsed = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null") as Partial<EditorDraft> | null; if (parsed && Array.isArray(parsed.layers) && typeof parsed.backgroundId === "string") return { ...defaultDraft(), ...parsed }; } catch { /* A damaged draft is safely ignored. */ } return defaultDraft(); }

export function IjamboStudio({ onClose, onPublished, initialPost }: { onClose: () => void; onPublished: (post: IjamboPost) => void; initialPost?: IjamboPost | null }) {
  const [draft, setDraft] = useState<EditorDraft>(() => initialPost ? draftFromPost(initialPost) : readDraft());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [step, setStep] = useState<"edit" | "preview">("edit");
  const [showBackgrounds, setShowBackgrounds] = useState(false);
  const [backgroundCategory, setBackgroundCategory] = useState<IjamboBackgroundCategory>("Existing");
  const [audioSheet, setAudioSheet] = useState(false);
  const [trimStep, setTrimStep] = useState(false);
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [popular, setPopular] = useState<AudioTrack[]>([]);
  const [recent, setRecent] = useState<AudioTrack[]>([]);
  const [audioSearch, setAudioSearch] = useState("");
  const [audioCategory, setAudioCategory] = useState("");
  const [audioPage, setAudioPage] = useState(1);
  const [audioTotalPages, setAudioTotalPages] = useState(1);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [previewTrack, setPreviewTrack] = useState<AudioTrack | null>(null);
  const [looping, setLooping] = useState(false);
  const [audioPlayhead, setAudioPlayhead] = useState(0);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [savedMessage, setSavedMessage] = useState("");
  const stageRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const historyRef = useRef<EditorDraft[]>([]);
  const futureRef = useRef<EditorDraft[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ id: string; mode: "move" | "scale" | "rotate"; startX: number; startY: number; layerX: number; layerY: number; pinchDistance?: number; pinchAngle?: number; pinchScale?: number; pinchRotation?: number; centerX?: number; centerY?: number; startDistance?: number; startAngle?: number; initialScale?: number; initialRotation?: number } | null>(null);
  const selectedLayer = draft.layers.find((layer) => layer.id === selectedId) || null;
  const background = resolveIjamboBackground(draft.backgroundId);
  const trimDuration = draft.audio ? Math.max(5, Math.min(30, draft.audioEnd - draft.audioStart || 15)) : 15;
  const visibleBackgrounds = useMemo(() => IJAMBO_BACKGROUNDS.filter((item) => item.category === backgroundCategory), [backgroundCategory]);
  const swipeBackgrounds = useMemo(() => IJAMBO_BACKGROUNDS.slice(0, 15), []);

  const commit = useCallback((next: EditorDraft) => {
    historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1); setDraft(next);
  }, [draft]);
  const updateSelected = useCallback((updater: (layer: Layer) => Layer) => {
    if (!selectedId) return;
    const target = draft.layers.find((layer) => layer.id === selectedId); if (!target) return;
    commit({ ...draft, layers: draft.layers.map((layer) => layer.id === selectedId ? updater(layer) : layer) });
  }, [commit, draft, selectedId]);
  const undo = () => { const previous = historyRef.current.pop(); if (!previous) return; futureRef.current = [...futureRef.current, clone(draft)]; setDraft(previous); setHistoryVersion((value) => value + 1); };
  const redo = () => { const next = futureRef.current.pop(); if (!next) return; historyRef.current = [...historyRef.current, clone(draft)]; setDraft(next); setHistoryVersion((value) => value + 1); };

  useEffect(() => { if (!selectedId && draft.layers[0]) setSelectedId(draft.layers[0].id); }, [draft.layers, selectedId]);
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* Draft storage can be unavailable in private mode. */ } }, [draft]);
  useEffect(() => { return () => { const audio = audioRef.current; if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); } }; }, []);
  useEffect(() => {
    if (!audioSheet) return;
    let active = true; setAudioBusy(true); setAudioError("");
    const timer = window.setTimeout(() => {
      void api.ijamboAudioLibrary(audioSearch, audioCategory, "popular", audioPage).then((result) => {
        if (!active) return; setTracks(result.tracks || []); setPopular(result.popular || []); setRecent(result.recent || []); setAudioTotalPages(result.pagination?.totalPages || 1);
      }).catch((cause) => { if (active) setAudioError(cause instanceof Error ? cause.message : "The music library could not load."); }).finally(() => { if (active) setAudioBusy(false); });
    }, audioSearch ? 280 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [audioSheet, audioSearch, audioCategory, audioPage]);

  const addLayer = () => {
    const layer: Layer = { id: crypto.randomUUID(), text: "Add your text", x: 50, y: 50, scale: 1, rotation: 0, style: { fontFamily: "Lora", fontSize: 7, color: background.textTone === "light" ? "#ffffff" : "#35212a", align: "center", weight: "700" } };
    commit({ ...draft, text: layer.text, layers: [...draft.layers, layer] }); setSelectedId(layer.id);
  };
  const duplicateLayer = () => { if (!selectedLayer) return; const copy = { ...clone(selectedLayer), id: crypto.randomUUID(), x: Math.min(92, selectedLayer.x + 4), y: Math.min(92, selectedLayer.y + 4) }; commit({ ...draft, layers: [...draft.layers, copy] }); setSelectedId(copy.id); };
  const deleteLayer = () => { if (!selectedId) return; const layers = draft.layers.filter((item) => item.id !== selectedId); commit({ ...draft, layers, text: layers[0]?.text || "" }); setSelectedId(layers[0]?.id || null); };
  const selectBackground = (id: string) => { const item = resolveIjamboBackground(id); commit({ ...draft, backgroundId: id, layers: draft.layers.map((layer) => ({ ...layer, style: { ...layer.style, color: background.textTone === item.textTone ? layer.style.color : item.textTone === "light" ? "#ffffff" : "#35212a" } })) }); };
  const coordsFor = (clientX: number, clientY: number) => { const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return { x: 50, y: 50 }; let x = ((clientX - rect.left) / rect.width) * 100; let y = ((clientY - rect.top) / rect.height) * 100; if (Math.abs(x - 50) < 2.5) x = 50; if (Math.abs(y - 50) < 2.5) y = 50; return { x: Math.max(3, Math.min(97, x)), y: Math.max(5, Math.min(95, y)) }; };
  const onLayerPointerDown = (event: React.PointerEvent, layer: Layer) => {
    event.preventDefault(); event.stopPropagation(); setSelectedId(layer.id); (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const active = dragRef.current;
    if (active && pointers.current.size >= 2) {
      const pair = [...pointers.current.values()].slice(0, 2); const dx = pair[1]!.x - pair[0]!.x; const dy = pair[1]!.y - pair[0]!.y;
      dragRef.current = { ...active, pinchDistance: Math.max(1, Math.hypot(dx, dy)), pinchAngle: Math.atan2(dy, dx), pinchScale: layer.scale, pinchRotation: layer.rotation };
      return;
    }
    historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1);
    dragRef.current = { id: layer.id, mode: "move", startX: event.clientX, startY: event.clientY, layerX: layer.x, layerY: layer.y };
  };
  const onTransformHandlePointerDown = (event: React.PointerEvent, layer: Layer, mode: "scale" | "rotate") => {
    event.preventDefault(); event.stopPropagation(); setSelectedId(layer.id); (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return;
    const centerX = rect.left + rect.width * layer.x / 100; const centerY = rect.top + rect.height * layer.y / 100;
    const dx = event.clientX - centerX; const dy = event.clientY - centerY;
    historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragRef.current = { id: layer.id, mode, startX: event.clientX, startY: event.clientY, layerX: layer.x, layerY: layer.y, centerX, centerY, startDistance: Math.max(1, Math.hypot(dx, dy)), startAngle: Math.atan2(dy, dx), initialScale: layer.scale, initialRotation: layer.rotation };
  };
  const onStagePointerMove = (event: React.PointerEvent) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const drag = dragRef.current; if (!drag) return;
    const layer = draft.layers.find((item) => item.id === drag.id); if (!layer) return;
    const entries = [...pointers.current.values()];
    if (drag.mode === "scale" && drag.centerX !== undefined && drag.centerY !== undefined) {
      const distance = Math.max(1, Math.hypot(event.clientX - drag.centerX, event.clientY - drag.centerY));
      setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, scale: Math.max(.25, Math.min(4, (drag.initialScale || 1) * distance / (drag.startDistance || distance))) } : item) }));
      return;
    }
    if (drag.mode === "rotate" && drag.centerX !== undefined && drag.centerY !== undefined) {
      const angle = Math.atan2(event.clientY - drag.centerY, event.clientX - drag.centerX);
      setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, rotation: Math.max(-180, Math.min(180, (drag.initialRotation || 0) + (angle - (drag.startAngle || 0)) * 180 / Math.PI)) } : item) }));
      return;
    }
    if (entries.length >= 2 && drag.pinchDistance) {
      const dx = entries[1]!.x - entries[0]!.x; const dy = entries[1]!.y - entries[0]!.y;
      const distance = Math.max(1, Math.hypot(dx, dy)); const angle = Math.atan2(dy, dx);
      setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, scale: Math.max(.25, Math.min(4, (drag.pinchScale || 1) * distance / drag.pinchDistance!)), rotation: Math.max(-180, Math.min(180, (drag.pinchRotation || 0) + (angle - (drag.pinchAngle || 0)) * 180 / Math.PI)) } : item) }));
      return;
    }
    const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return;
    const x = drag.layerX + ((event.clientX - drag.startX) / rect.width) * 100; const y = drag.layerY + ((event.clientY - drag.startY) / rect.height) * 100;
    setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, x: Math.max(3, Math.min(97, Math.abs(x - 50) < 2.5 ? 50 : x)), y: Math.max(5, Math.min(95, Math.abs(y - 50) < 2.5 ? 50 : y)) } : item) }));
  };
  const onStagePointerEnd = (event: React.PointerEvent) => { pointers.current.delete(event.pointerId); if (pointers.current.size < 2 && dragRef.current) { dragRef.current = null; setHistoryVersion((value) => value + 1); } };

  async function loadAudioPreview(track: AudioTrack, start: number, end: number) {
    const audio = audioRef.current; if (!audio) return;
    audio.pause(); audio.src = track.audioUrl; audio.loop = false; setAudioPlayhead(start);
    audio.onloadedmetadata = () => { audio.currentTime = Math.min(start, Math.max(0, audio.duration - .1)); void audio.play().then(() => setLooping(true)).catch(() => setAudioError("Playback was blocked. Tap play again.")); };
    audio.ontimeupdate = () => { setAudioPlayhead(audio.currentTime); if (audio.currentTime >= end - .05) { audio.currentTime = start; if (audio.paused) return; } };
    audio.onerror = () => setAudioError("This audio track could not be played.");
    audio.load();
  }
  const selectTrack = (track: AudioTrack) => { audioRef.current?.pause(); const clip = Math.min(15, track.duration); setAudioPlayhead(0); setDraft((current) => ({ ...current, audio: track, audioStart: 0, audioEnd: clip })); setPreviewTrack(null); setLooping(false); setTrimStep(true); };
  const closeAudioSheet = () => { audioRef.current?.pause(); setLooping(false); setPreviewTrack(null); setAudioSheet(false); setTrimStep(false); };
  const publish = async () => {
    const text = (draft.layers.find((layer) => layer.text.trim())?.text || draft.text).trim();
    if (!text) { setPublishError("Add at least one text layer before publishing."); return; }
    setPublishBusy(true); setPublishError("");
    try {
      const payload = { backgroundId: draft.backgroundId, layers: draft.layers, text, reference: draft.reference, caption: draft.caption, tags: draft.tags, audioId: draft.audio?.id || null, audioStart: draft.audioStart, audioEnd: draft.audioEnd };
      const result = initialPost ? await api.ijamboUpdatePost(initialPost.id, payload) : await api.ijamboCreatePost(payload);
      localStorage.removeItem(DRAFT_KEY); onPublished(result.post as IjamboPost);
    } catch (cause) { setPublishError(cause instanceof Error ? cause.message : "The post could not be published."); }
    finally { setPublishBusy(false); }
  };
  function saveDraft() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); setSavedMessage("Draft saved on this device"); window.setTimeout(() => setSavedMessage(""), 2200); } catch { setSavedMessage("Draft storage is unavailable"); } }

  return <div className="ij-studio" role="dialog" aria-modal="true" aria-label={initialPost ? "Edit Ijambo post" : "Create an Ijambo post"}>
    <header className="ij-studio-top"><button type="button" onClick={onClose} aria-label="Close editor"><X size={22}/></button><div><b>{step === "preview" ? "Preview your post" : initialPost ? "Edit Ijambo" : "Create Ijambo"}</b><small>{step === "preview" ? "This is how your audience will see it" : "Story-style editor"}</small></div><button type="button" className="ij-studio-save" onClick={saveDraft}><Save size={16}/> Save draft</button></header>
    <main className="ij-studio-main">
      <section className="ij-studio-canvas-column">
        <div className={`ij-studio-canvas-wrap ${step === "preview" ? "is-preview" : ""}`}>
          <div ref={stageRef} className={`ij-studio-canvas ij-theme-${background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, string>)[background.id] : "custom"}`} style={{ background: background.definition.background }} onPointerMove={onStagePointerMove} onPointerUp={onStagePointerEnd} onPointerCancel={onStagePointerEnd}>
            <IjamboBackgroundArt backgroundId={draft.backgroundId}/>
            {step === "edit" && <div className="ij-safe-area" aria-hidden="true"/>}
            {draft.layers.map((layer) => <div key={layer.id} className={`ij-studio-layer ${selectedId === layer.id && step === "edit" ? "is-selected" : ""}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, color: layer.style.color, fontWeight: layer.style.weight as any, textAlign: layer.style.align }} onPointerDown={(event) => step === "edit" && onLayerPointerDown(event, layer)}>{layer.text}{selectedId === layer.id && step === "edit" && <><button type="button" className="ij-layer-transform-handle ij-layer-rotate-handle" aria-label="Rotate text layer" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "rotate")}>↻</button><button type="button" className="ij-layer-transform-handle ij-layer-scale-handle" aria-label="Resize text layer" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "scale")}>↘</button></>}</div>)}
            {draft.reference && <div className="ij-studio-ref">{draft.reference}</div>}
            {step === "preview" && <div className="ij-studio-preview-caption"><p>{draft.caption}</p><small>{draft.tags.map((tag) => `#${tag}`).join("  ")}</small></div>}
            {step === "edit" && <><div className="ij-studio-guide-x"/><div className="ij-studio-guide-y"/></>}
          </div>
        </div>
        {savedMessage && <p className="ij-studio-saved" role="status">{savedMessage}</p>}
        {step === "edit" ? <div className="ij-studio-canvas-actions"><button type="button" onClick={() => setShowBackgrounds((value) => !value)}><span className="ij-studio-bg-swatch" style={{ background: background.definition.background }}/><span>Background</span><ChevronDown size={15}/></button><button type="button" onClick={addLayer}><Plus size={16}/> Add text</button><button type="button" onClick={() => setAudioSheet(true)}><Music2 size={16}/> {draft.audio ? "Change music" : "Add music"}</button></div> : <div className="ij-preview-audio"><span>{draft.audio ? `♪ ${draft.audio.title} · ${formatTime(draft.audioStart)}–${formatTime(draft.audioEnd)}` : "No music selected"}</span>{draft.audio && <button type="button" onClick={() => void loadAudioPreview(draft.audio!, draft.audioStart, draft.audioEnd)}><Play size={16}/> Play preview</button>}</div>}
      </section>
      <section className="ij-studio-controls">
        {step === "edit" ? <>
          <div className="ij-studio-control-head"><div><h2>Design your post</h2><p>Move text directly on the card. Use two fingers to scale and rotate.</p></div><div className="ij-undo-redo"><button type="button" disabled={!historyRef.current.length} onClick={undo} title="Undo"><Undo2 size={17}/></button><button type="button" disabled={!futureRef.current.length} onClick={redo} title="Redo"><Redo2 size={17}/></button></div></div>
          {showBackgrounds && <div className="ij-background-picker"><div className="ij-background-categories">{categories.map((category) => <button key={category} type="button" className={category === backgroundCategory ? "is-active" : ""} onClick={() => setBackgroundCategory(category)}>{category}</button>)}</div><div className="ij-background-grid">{visibleBackgrounds.map((item) => <button key={item.id} type="button" className={item.id === draft.backgroundId ? "is-selected" : ""} onClick={() => selectBackground(item.id)} title={item.name}><span style={{ background: item.definition.background }}/><small>{item.name}</small></button>)}</div></div>}
          <div className="ij-background-strip" aria-label="Quick background picker"><div className="ij-background-strip-head"><b>Backgrounds</b><button type="button" onClick={() => setShowBackgrounds((value) => !value)}>{showBackgrounds ? "Close library" : "View all"}</button></div><div className="ij-background-strip-items">{swipeBackgrounds.map((item) => <button type="button" key={item.id} className={item.id === draft.backgroundId ? "is-selected" : ""} onClick={() => selectBackground(item.id)} title={item.name} aria-label={item.name}><span style={{ background: item.definition.background }}/></button>)}</div></div>
          <div className="ij-studio-layer-list"><div className="ij-studio-section-title"><b>Text layers</b><button type="button" onClick={addLayer}><Plus size={15}/> Add</button></div>{draft.layers.map((layer, index) => <button type="button" key={layer.id} className={selectedId === layer.id ? "is-active" : ""} onClick={() => setSelectedId(layer.id)}><span>{index + 1}</span>{layer.text || "Empty text"}</button>)}</div>
          {selectedLayer && <div className="ij-studio-layer-tools"><div className="ij-studio-section-title"><b>Edit selected layer</b><div><button type="button" onClick={duplicateLayer} title="Duplicate"><Copy size={15}/></button><button type="button" onClick={deleteLayer} title="Delete"><Trash2 size={15}/></button></div></div><label>Text<textarea rows={3} value={selectedLayer.text} onChange={(event) => updateSelected((layer) => ({ ...layer, text: event.target.value }))}/></label><div className="ij-studio-tool-row"><label>Font<select value={selectedLayer.style.fontFamily} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontFamily: event.target.value as Layer["style"]["fontFamily"] } }))}><option>Lora</option><option>Manrope</option><option>Arial</option><option>Georgia</option></select></label><label>Size<input type="range" min="3" max="14" step=".2" value={selectedLayer.style.fontSize} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontSize: Number(event.target.value) } }))}/></label></div><div className="ij-studio-tool-row"><label>Text colour<input type="color" value={selectedLayer.style.color} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, color: event.target.value } }))}/>{likelyLowContrast(selectedLayer.style.color, background.textTone) && <small className="ij-contrast-warning">This colour may be hard to read on this background.</small>}</label><label>Weight<select value={selectedLayer.style.weight} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, weight: event.target.value } }))}><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semi-bold</option><option value="700">Bold</option><option value="800">Extra bold</option></select></label></div><div className="ij-studio-tool-row"><label>Alignment<select value={selectedLayer.style.align} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, align: event.target.value as Layer["style"]["align"] } }))}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label><label>Rotation<div className="ij-rotate-control"><input type="range" min="-45" max="45" value={selectedLayer.rotation} onChange={(event) => updateSelected((layer) => ({ ...layer, rotation: Number(event.target.value) }))}/><RotateCw size={15}/></div></label></div></div>}
          <div className="ij-studio-post-fields"><label>Scripture reference<input value={draft.reference} onChange={(event) => setDraft((current) => ({ ...current, reference: event.target.value }))} maxLength={100} placeholder="e.g. ZABURI 23:1"/></label><label>Caption<textarea rows={2} value={draft.caption} onChange={(event) => setDraft((current) => ({ ...current, caption: event.target.value }))} maxLength={500} placeholder="Add a short message"/></label><label>Tags<input value={draft.tags.join(", ")} onChange={(event) => setDraft((current) => ({ ...current, tags: event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 8) }))} placeholder="Amahoro, Kwizera"/></label></div>
          <button type="button" className="ij-studio-next" onClick={() => { setStep("preview"); if (draft.audio) void loadAudioPreview(draft.audio, draft.audioStart, draft.audioEnd); }}>Preview post <ArrowLeft size={16}/></button>
        </> : <><div className="ij-studio-control-head"><div><h2>Ready to publish?</h2><p>Review the exact layout before publishing to Ijambo.</p></div></div><div className="ij-preview-summary"><b>{draft.text || draft.layers[0]?.text || "New Ijambo post"}</b><span>{background.name} · {draft.layers.length} text layer(s)</span><span>{draft.audio ? `${draft.audio.title} · ${formatTime(draft.audioStart)}–${formatTime(draft.audioEnd)}` : "No music"}</span></div>{publishError && <div className="inline-error" role="alert">{publishError}</div>}<button type="button" className="ij-studio-next" disabled={publishBusy} onClick={() => void publish()}>{publishBusy ? "Saving…" : <><Check size={16}/> {initialPost ? "Save changes" : "Publish Ijambo"}</>}</button><button type="button" className="ij-studio-back" onClick={() => { audioRef.current?.pause(); setLooping(false); setStep("edit"); }}><ArrowLeft size={16}/> Back to editing</button></>}
      </section>
    </main>
    {audioSheet && <div className="ij-audio-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAudioSheet(); }}><section className="ij-audio-sheet" role="dialog" aria-modal="true" aria-label="Add music"><div className="ij-audio-sheet-handle"/><header><div><h2>{trimStep ? "Trim your audio" : "Add music"}</h2><p>{trimStep ? "Choose the part that will play on your post" : "Choose a track from the curated library"}</p></div><button type="button" onClick={closeAudioSheet} aria-label="Close music picker"><X size={20}/></button></header>
      {!trimStep ? <><div className="ij-audio-search"><Search size={17}/><input value={audioSearch} onChange={(event) => { setAudioSearch(event.target.value); setAudioPage(1); }} placeholder="Search songs, artists or moods"/></div><div className="ij-audio-chips">{["", "worship", "praise", "instrumental", "choir"].map((tag) => <button key={tag || "all"} type="button" className={audioCategory === tag ? "is-active" : ""} onClick={() => { setAudioCategory(tag); setAudioPage(1); }}>{tag || "All"}</button>)}</div>{audioError && <p className="ij-audio-error">{audioError}</p>}
        {!audioSearch && !audioCategory && audioPage === 1 && popular.length > 0 && <><h3>Popular</h3><div className="ij-audio-track-list">{popular.map((track) => <AudioTrackRow key={track.id} track={track} previewTrack={previewTrack} onPreview={(item) => { setPreviewTrack(item); void loadAudioPreview(item, 0, Math.min(15, item.duration)); }} onSelect={selectTrack}/>)}</div><h3>Recently added</h3><div className="ij-audio-track-list">{recent.map((track) => <AudioTrackRow key={track.id} track={track} previewTrack={previewTrack} onPreview={(item) => { setPreviewTrack(item); void loadAudioPreview(item, 0, Math.min(15, item.duration)); }} onSelect={selectTrack}/>)}</div></>}
        <h3>{audioSearch || audioCategory ? "Search results" : "All tracks"}</h3>{audioBusy ? <p className="ij-audio-empty">Loading music library…</p> : tracks.length === 0 ? <p className="ij-audio-empty">{audioSearch || audioCategory ? "No tracks match your search." : "No music has been added yet."}</p> : <div className="ij-audio-track-list">{tracks.map((track) => <AudioTrackRow key={track.id} track={track} previewTrack={previewTrack} onPreview={(item) => { setPreviewTrack(item); void loadAudioPreview(item, 0, Math.min(15, item.duration)); }} onSelect={selectTrack}/>)}</div>}
        {audioTotalPages > 1 && <div className="ij-audio-pagination"><button type="button" disabled={audioPage <= 1} onClick={() => setAudioPage((value) => value - 1)}>Previous</button><span>{audioPage} / {audioTotalPages}</span><button type="button" disabled={audioPage >= audioTotalPages} onClick={() => setAudioPage((value) => value + 1)}>Next</button></div>}
      </> : <div className="ij-audio-trim"><div className="ij-trim-track"><b>{draft.audio?.title}</b><span>{draft.audio?.artist}</span></div><div className="ij-waveform" aria-label="Audio waveform">{(draft.audio?.waveform?.length ? draft.audio.waveform : Array.from({ length: 90 }, () => .03)).map((value, index) => <i key={index} style={{ height: `${Math.max(8, value * 100)}%` }}/>)}<span className="ij-waveform-window" style={{ left: `${(draft.audioStart / Math.max(1, draft.audio?.duration || 1)) * 100}%`, width: `${((draft.audioEnd - draft.audioStart) / Math.max(1, draft.audio?.duration || 1)) * 100}%` }}/><span className="ij-waveform-playhead" style={{ left: `${(audioPlayhead / Math.max(1, draft.audio?.duration || 1)) * 100}%` }}/></div><label className="ij-trim-window">Clip starts at {formatTime(draft.audioStart)}<input type="range" min="0" max={Math.max(0, (draft.audio?.duration || 15) - trimDuration)} step=".1" value={Math.min(draft.audioStart, Math.max(0, (draft.audio?.duration || 15) - trimDuration))} onChange={(event) => { const start = Number(event.target.value); setDraft((current) => ({ ...current, audioStart: start, audioEnd: Math.min(current.audio?.duration || start + trimDuration, start + trimDuration) })); }}/></label><label className="ij-trim-window">Clip length · {formatTime(trimDuration)}<input type="range" min="5" max={Math.min(30, draft.audio?.duration || 30)} step=".5" value={trimDuration} onChange={(event) => { const length = Number(event.target.value); setDraft((current) => { const duration = current.audio?.duration || length; const start = Math.min(current.audioStart, Math.max(0, duration - length)); return { ...current, audioStart: start, audioEnd: Math.min(duration, start + length) }; }); }}/></label><div className="ij-trim-time"><span>Start <b>{formatTime(draft.audioStart)}</b></span><span>End <b>{formatTime(draft.audioEnd)}</b></span><span>Clip <b>{formatTime(draft.audioEnd - draft.audioStart)}</b></span></div><button type="button" className="ij-trim-play" onClick={() => draft.audio && (looping ? (audioRef.current?.pause(), setLooping(false)) : void loadAudioPreview(draft.audio, draft.audioStart, draft.audioEnd))}>{looping ? <><Pause size={16}/> Pause preview</> : <><Play size={16}/> Play selection</>}</button>{audioError && <p className="ij-audio-error">{audioError}</p>}<div className="ij-trim-actions"><button type="button" onClick={() => { audioRef.current?.pause(); setLooping(false); setTrimStep(false); }}>Choose another track</button><button type="button" onClick={() => { audioRef.current?.pause(); setLooping(false); setAudioSheet(false); setTrimStep(false); }}>Use this music</button><button type="button" onClick={() => { audioRef.current?.pause(); setLooping(false); setDraft((current) => ({ ...current, audio: null, audioStart: 0, audioEnd: 15 })); setAudioSheet(false); setTrimStep(false); }}>Remove music</button></div></div>}
      </section></div>}
    <audio ref={audioRef} preload="none" onPause={() => setLooping(false)} onTimeUpdate={(event) => setAudioPlayhead(event.currentTarget.currentTime)}/>
  </div>;
}

function AudioTrackRow({ track, previewTrack, onPreview, onSelect }: { track: AudioTrack; previewTrack: AudioTrack | null; onPreview: (track: AudioTrack) => void; onSelect: (track: AudioTrack) => void }) {
  return <article className="ij-audio-track-row">{track.coverUrl ? <img src={track.coverUrl} loading="lazy" alt=""/> : <span className="ij-audio-cover"><Music2 size={18}/></span>}<div><b>{track.title}</b><span>{track.artist || "ENIHAKOLE music library"} · {formatTime(track.duration)}</span><small>{track.tags.join(" · ")}</small></div><button type="button" className="ij-audio-preview" onClick={() => onPreview(track)} aria-label={`Preview ${track.title}`}>{previewTrack?.id === track.id ? <Pause size={16}/> : <Play size={16}/>}</button><button type="button" className="ij-audio-select" disabled={track.duration < 5} onClick={() => onSelect(track)} title={track.duration < 5 ? "Tracks must be at least 5 seconds long" : "Select track"}>Select</button></article>;
}
