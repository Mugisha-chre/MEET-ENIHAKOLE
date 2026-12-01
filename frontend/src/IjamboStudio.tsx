import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Copy, Image as ImageIcon, Music2, Pause, Play, Redo2, Save, Search, Star, Trash2, Type, Undo2, X } from "lucide-react";
import { api, getRegisteredAuthToken } from "./api";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import { IJAMBO_BACKGROUNDS, type IjamboBackgroundCategory, resolveIjamboBackground } from "../shared/ijamboBackgrounds";
import type { IjamboPost } from "./ijamboPosts";
import { ijamboAudioEngine } from "./ijamboAudioEngine";

type Layer = NonNullable<IjamboPost["layers"]>[number];
type AudioTrack = { id: string; title: string; artist: string; tags: string[]; genre?: string; moods?: string[]; suggestedStart?: number; isFeatured?: boolean; isStarred?: boolean; coverUrl?: string; audioUrl: string; duration: number; waveform: number[]; usageCount?: number };
type EditorDraft = { backgroundId: string; layers: Layer[]; text: string; reference: string; caption: string; tags: string[]; audio: AudioTrack | null; audioStart: number; audioEnd: number; audioDisplay: "none" | "chip" | "sticker" };
const DRAFT_KEY = "ijambo-studio-draft-v1";
const categories: IjamboBackgroundCategory[] = ["Existing", "Burgundy & Gold", "Dark & Elegant", "Soft Light", "Sunrise & Sunset", "Nature & Olive", "Ocean & Sky", "Pastel", "Bold & Vibrant", "Minimal", "Texture/Pattern"];
const defaultDraft = (): EditorDraft => ({ backgroundId: "legacy-01", layers: [{ id: crypto.randomUUID(), text: "Ijambo ry’Imana", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: 8.2, color: "#ffffff", align: "center", weight: "700" } }], text: "Ijambo ry’Imana", reference: "", caption: "", tags: [], audio: null, audioStart: 0, audioEnd: 15, audioDisplay: "chip" });
function draftFromPost(post: IjamboPost): EditorDraft {
  const background = resolveIjamboBackground(post.backgroundId);
  const fallbackLayer: Layer = { id: crypto.randomUUID(), text: post.text || "", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: 8, color: background.textTone === "light" ? "#ffffff" : "#35212a", align: "center", weight: "700" } };
  const audio = post.audio ? { ...post.audio, tags: post.audio.tags || [], coverUrl: post.audio.coverUrl || "" } : null;
  return { backgroundId: post.backgroundId || "legacy-01", layers: post.layers?.length ? clone(post.layers) : [fallbackLayer], text: post.text || "", reference: post.reference || "", caption: post.caption || "", tags: post.tags || [], audio, audioStart: post.audioStart || 0, audioEnd: post.audioEnd || (audio ? Math.min(audio.duration, 15) : 15), audioDisplay: post.audioDisplay || "chip" };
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
  const [toolSheet, setToolSheet] = useState<"text" | "details" | null>(null);
  const [backgroundCategory, setBackgroundCategory] = useState<IjamboBackgroundCategory>("Existing");
  const [audioSheet, setAudioSheet] = useState(false);
  const [trimStep, setTrimStep] = useState(false);
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [popular, setPopular] = useState<AudioTrack[]>([]);
  const [recent, setRecent] = useState<AudioTrack[]>([]);
  const [audioSearch, setAudioSearch] = useState("");
  const [audioTab, setAudioTab] = useState<"suggested" | "mood" | "genre" | "starred">("suggested");
  const [audioGenre, setAudioGenre] = useState("");
  const [audioMood, setAudioMood] = useState("");
  const [audioFavoritesOnly, setAudioFavoritesOnly] = useState(false);
  const [audioGenres, setAudioGenres] = useState<string[]>([]);
  const [audioMoods, setAudioMoods] = useState<string[]>([]);
  const [featured, setFeatured] = useState<AudioTrack[]>([]);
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
  const historyRef = useRef<EditorDraft[]>([]);
  const futureRef = useRef<EditorDraft[]>([]);
  const [, setHistoryVersion] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const latestPointer = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const moveFrame = useRef<number | null>(null);
  const dragRef = useRef<{ id: string; mode: "move" | "scale" | "rotate"; startX: number; startY: number; layerX: number; layerY: number; pinchDistance?: number; pinchAngle?: number; pinchScale?: number; pinchRotation?: number; centerX?: number; centerY?: number; startDistance?: number; startAngle?: number; initialScale?: number; initialRotation?: number } | null>(null);
  const selectedLayer = draft.layers.find((layer) => layer.id === selectedId) || null;
  const background = resolveIjamboBackground(draft.backgroundId);
  const trimDuration = draft.audio ? Math.max(5, Math.min(30, draft.audioEnd - draft.audioStart || 15)) : 15;
  const visibleBackgrounds = useMemo(() => IJAMBO_BACKGROUNDS.filter((item) => item.category === backgroundCategory), [backgroundCategory]);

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
  useEffect(() => { return () => { if (moveFrame.current !== null) cancelAnimationFrame(moveFrame.current); ijamboAudioEngine.stop(true); }; }, []);
  useEffect(() => ijamboAudioEngine.subscribe((status) => { setAudioPlayhead(status.currentTime); setLooping(status.playing); }), []);
  useEffect(() => {
    if (!audioSheet) return;
    let active = true; setAudioBusy(true); setAudioError("");
    const timer = window.setTimeout(() => {
      void api.ijamboAudioLibrary(audioSearch, "", "popular", audioPage, { genre: audioGenre, mood: audioMood, favorites: audioFavoritesOnly }).then((result) => {
        if (!active) return; setTracks(result.tracks || []); setPopular(result.popular || []); setRecent(result.recent || []); setFeatured(result.featured || []); setAudioGenres(result.genres || []); setAudioMoods(result.moods || []); setAudioTotalPages(result.pagination?.totalPages || 1);
      }).catch((cause) => { if (active) setAudioError(cause instanceof Error ? cause.message : "The music library could not load."); }).finally(() => { if (active) setAudioBusy(false); });
    }, audioSearch ? 280 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [audioSheet, audioSearch, audioGenre, audioMood, audioFavoritesOnly, audioPage]);

  const addLayer = () => {
    const layer: Layer = { id: crypto.randomUUID(), text: "Add your text", x: 50, y: 50, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: 7, color: background.textTone === "light" ? "#ffffff" : "#35212a", align: "center", weight: "700" } };
    commit({ ...draft, text: layer.text, layers: [...draft.layers, layer] }); setSelectedId(layer.id); setToolSheet("text");
  };
  const duplicateLayer = () => { if (!selectedLayer) return; const copy = { ...clone(selectedLayer), id: crypto.randomUUID(), x: Math.min(92, selectedLayer.x + 4), y: Math.min(92, selectedLayer.y + 4) }; commit({ ...draft, layers: [...draft.layers, copy] }); setSelectedId(copy.id); };
  const deleteLayer = () => { if (!selectedId) return; const layers = draft.layers.filter((item) => item.id !== selectedId); commit({ ...draft, layers, text: layers[0]?.text || "" }); setSelectedId(layers[0]?.id || null); };
  const selectBackground = (id: string) => { const item = resolveIjamboBackground(id); commit({ ...draft, backgroundId: id, layers: draft.layers.map((layer) => ({ ...layer, style: { ...layer.style, color: background.textTone === item.textTone ? layer.style.color : item.textTone === "light" ? "#ffffff" : "#35212a" } })) }); };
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
    latestPointer.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    if (moveFrame.current !== null) return;
    moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = null;
      const point = latestPointer.current;
      const drag = dragRef.current;
      if (!point || !drag) return;
      const layer = draft.layers.find((item) => item.id === drag.id); if (!layer) return;
      const entries = [...pointers.current.values()];
      if (drag.mode === "scale" && drag.centerX !== undefined && drag.centerY !== undefined) {
        const distance = Math.max(1, Math.hypot(point.x - drag.centerX, point.y - drag.centerY));
        setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, scale: Math.max(.25, Math.min(4, (drag.initialScale || 1) * distance / (drag.startDistance || distance))) } : item) }));
        return;
      }
      if (drag.mode === "rotate" && drag.centerX !== undefined && drag.centerY !== undefined) {
        const angle = Math.atan2(point.y - drag.centerY, point.x - drag.centerX);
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
      const x = drag.layerX + ((point.x - drag.startX) / rect.width) * 100; const y = drag.layerY + ((point.y - drag.startY) / rect.height) * 100;
      setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, x: Math.max(3, Math.min(97, Math.abs(x - 50) < 2.5 ? 50 : x)), y: Math.max(5, Math.min(95, Math.abs(y - 50) < 2.5 ? 50 : y)) } : item) }));
    });
  };
  const onStagePointerEnd = (event: React.PointerEvent) => { pointers.current.delete(event.pointerId); if (pointers.current.size < 2 && dragRef.current) { dragRef.current = null; latestPointer.current = null; if (moveFrame.current !== null) { cancelAnimationFrame(moveFrame.current); moveFrame.current = null; } setHistoryVersion((value) => value + 1); } };

  async function loadAudioPreview(track: AudioTrack, start: number, end: number) {
    setAudioPlayhead(start);
    const ok = await ijamboAudioEngine.play(track.audioUrl, start, end, { loop: true });
    if (!ok) setAudioError("Playback is blocked or this music track could not be loaded. Tap play again to enable it.");
    else setAudioError("");
  }
  const selectTrack = (track: AudioTrack) => {
    ijamboAudioEngine.pause();
    const start = Math.min(track.duration, Math.max(0, Number(track.suggestedStart) || 0));
    const clip = Math.min(15, track.duration - start);
    setAudioPlayhead(start);
    setDraft((current) => ({ ...current, audio: track, audioStart: start, audioEnd: start + clip }));
    setPreviewTrack(track); setTrimStep(true);
    void loadAudioPreview(track, start, start + clip);
  };
  const toggleTrackPreview = (track: AudioTrack) => {
    if (previewTrack?.id === track.id && looping) { ijamboAudioEngine.pause(); return; }
    setPreviewTrack(track);
    const start = track.suggestedStart || 0;
    void loadAudioPreview(track, start, Math.min(track.duration, start + 15));
  };
  const closeAudioSheet = () => { ijamboAudioEngine.stop(true); setPreviewTrack(null); setAudioSheet(false); setTrimStep(false); };
  const toggleFavorite = async (track: AudioTrack) => {
    if (!getRegisteredAuthToken()) { window.dispatchEvent(new CustomEvent("meet-open-auth")); return; }
    const next = !track.isStarred;
    const update = (items: AudioTrack[]) => items.map((item) => item.id === track.id ? { ...item, isStarred: next } : item);
    setTracks(update); setPopular(update); setRecent(update); setFeatured(update);
    try { if (next) await api.ijamboAudioFavorite(track.id); else await api.ijamboAudioUnfavorite(track.id); }
    catch (cause) { const rollback = (items: AudioTrack[]) => items.map((item) => item.id === track.id ? { ...item, isStarred: !next } : item); setTracks(rollback); setPopular(rollback); setRecent(rollback); setFeatured(rollback); setAudioError(cause instanceof Error ? cause.message : "Could not update your starred tracks."); }
  };
  const publish = async () => {
    const text = (draft.layers.find((layer) => layer.text.trim())?.text || draft.text).trim();
    if (!text) { setPublishError("Add at least one text layer before publishing."); return; }
    setPublishBusy(true); setPublishError("");
    try {
      const payload = { backgroundId: draft.backgroundId, layers: draft.layers, text, reference: draft.reference, caption: draft.caption, tags: draft.tags, audioId: draft.audio?.id || null, audioStart: draft.audioStart, audioEnd: draft.audioEnd, audioDisplay: draft.audioDisplay };
      const result = initialPost ? await api.ijamboUpdatePost(initialPost.id, payload) : await api.ijamboCreatePost(payload);
      localStorage.removeItem(DRAFT_KEY); onPublished(result.post as IjamboPost);
    } catch (cause) { setPublishError(cause instanceof Error ? cause.message : "The post could not be published."); }
    finally { setPublishBusy(false); }
  };
  function saveDraft() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); setSavedMessage("Draft saved on this device"); window.setTimeout(() => setSavedMessage(""), 2200); } catch { setSavedMessage("Draft storage is unavailable"); } }

  const closeStudio = () => {
    if (!window.confirm("Discard your unsaved Ijambo changes?")) return;
    ijamboAudioEngine.stop(true);
    localStorage.removeItem(DRAFT_KEY);
    onClose();
  };

  useEffect(() => {
    const onPopState = () => {
      if (audioSheet) { closeAudioSheet(); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      if (showBackgrounds) { setShowBackgrounds(false); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      if (toolSheet) { setToolSheet(null); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      closeStudio();
    };
    window.history.pushState({ ijamboStudio: true }, "", window.location.href);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [audioSheet, showBackgrounds, toolSheet]);

  const changeTrimDuration = (value: number) => {
    if (!draft.audio) return;
    const length = Math.min(value, draft.audio.duration);
    const start = Math.max(0, Math.min(draft.audioStart, draft.audio.duration - length));
    setDraft((current) => ({ ...current, audioStart: start, audioEnd: start + length }));
  };
  const openMusic = () => { setToolSheet(null); setShowBackgrounds(false); setTrimStep(false); setAudioSheet(true); };

  return <div className="ij-studio ij-studio-immersive" role="dialog" aria-modal="true" aria-label={initialPost ? "Edit Ijambo post" : "Create an Ijambo post"}>
    <header className="ij-studio-top ij-studio-toolbar">
      <button type="button" onClick={closeStudio} aria-label="Close editor"><X size={21}/></button>
      <button type="button" disabled={!historyRef.current.length} onClick={undo} aria-label="Undo"><Undo2 size={19}/></button>
      <button type="button" disabled={!futureRef.current.length} onClick={redo} aria-label="Redo"><Redo2 size={19}/></button>
      <div className="ij-studio-brand"><b>{initialPost ? "Edit Ijambo" : "Create Ijambo"}</b><small>Build a word worth sharing</small></div>
      <button type="button" onClick={saveDraft} aria-label="Save draft"><Save size={18}/></button>
    </header>

    <main className="ij-studio-main ij-studio-immersive-main">
      <section className="ij-studio-canvas-column">
        <div className="ij-studio-canvas-wrap">
          <div ref={stageRef} className={`ij-studio-canvas ij-theme-${background.isLegacy ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, string>)[background.id] : "custom"}`} style={{ background: background.definition.background }} onPointerMove={onStagePointerMove} onPointerUp={onStagePointerEnd} onPointerCancel={onStagePointerEnd}>
            <IjamboBackgroundArt backgroundId={draft.backgroundId}/>
            {draft.layers.map((layer) => <div key={layer.id} className={`ij-studio-layer ${selectedId === layer.id ? "is-selected" : ""}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, color: layer.style.color, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align }} onPointerDown={(event) => onLayerPointerDown(event, layer)} onClick={() => { setSelectedId(layer.id); setToolSheet("text"); }} onDoubleClick={() => { setSelectedId(layer.id); setToolSheet("text"); }} role="button" tabIndex={0} aria-label={`Edit text: ${layer.text}`}>
              {layer.text || "Tap Aa to add text"}
              {selectedId === layer.id && <><span className="ij-layer-anchor ij-layer-scale" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "scale")}/><span className="ij-layer-anchor ij-layer-rotate" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "rotate")}/></>}
            </div>)}
            {draft.reference && <span className="ij-studio-reference">{draft.reference}</span>}
            {draft.audio && draft.audioDisplay !== "none" && <button type="button" className={`ij-studio-music-chip ${draft.audioDisplay === "sticker" ? "is-sticker" : ""}`} onClick={() => { setAudioSheet(true); setTrimStep(true); setPreviewTrack(draft.audio); void loadAudioPreview(draft.audio!, draft.audioStart, draft.audioEnd); }}><span className="ij-mini-eq"><i/><i/><i/></span><span>{draft.audio.title}</span><small>{draft.audio.artist}</small></button>}
            {step === "preview" && <div className="ij-studio-preview-overlay"><b>Preview</b><span>This is how your post will appear in Ijambo.</span></div>}
          </div>
        </div>
        {savedMessage && <span className="ij-studio-saved">{savedMessage}</span>}
      </section>
    </main>

    <nav className="ij-studio-toptools" aria-label="Post tools">
      <button type="button" onClick={openMusic} aria-label="Add music"><Music2 size={20}/><span>{draft.audio ? "Music" : "Add music"}</span></button>
      <button type="button" onClick={() => { setShowBackgrounds(true); setToolSheet(null); }} aria-label="Choose background"><ImageIcon size={20}/><span>Backgrounds</span></button>
      <button type="button" onClick={addLayer} aria-label="Add text"><Type size={20}/><span>Add text</span></button>
      <button type="button" onClick={() => setToolSheet("details")} aria-label="Post details"><ChevronDown size={20}/><span>Details</span></button>
    </nav>

    <footer className="ij-studio-bottom">
      <button type="button" className="ij-studio-preview-btn" onClick={() => { setStep((value) => value === "preview" ? "edit" : "preview"); setToolSheet(null); setShowBackgrounds(false); }}>{step === "preview" ? "Back to edit" : "Preview"}</button>
      <button type="button" className="ij-studio-publish-btn" disabled={publishBusy} onClick={() => void publish()}>{publishBusy ? "Publishing…" : <><span>{initialPost ? "Save changes" : "Publish"}</span><ArrowRight size={19}/></>}</button>
    </footer>

    {showBackgrounds && <div className="ij-tool-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowBackgrounds(false); }}><section className="ij-tool-sheet" role="dialog" aria-modal="true" aria-label="Choose a background"><div className="ij-audio-sheet-handle"/><header><div><h2>Backgrounds</h2><p>Choose a canvas style</p></div><button type="button" onClick={() => setShowBackgrounds(false)} aria-label="Close backgrounds"><X size={19}/></button></header><div className="ij-background-categories">{categories.map((category) => <button key={category} type="button" className={backgroundCategory === category ? "is-active" : ""} onClick={() => setBackgroundCategory(category)}>{category}</button>)}</div><div className="ij-background-grid">{visibleBackgrounds.map((item) => <button key={item.id} type="button" className={item.id === draft.backgroundId ? "is-selected" : ""} onClick={() => { selectBackground(item.id); setShowBackgrounds(false); }} title={item.name}><span style={{ background: item.definition.background }}/><small>{item.name}</small></button>)}</div></section></div>}

    {toolSheet && <div className="ij-tool-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setToolSheet(null); }}><section className="ij-tool-sheet ij-text-sheet" role="dialog" aria-modal="true" aria-label={toolSheet === "text" ? "Edit text" : "Post details"}><div className="ij-audio-sheet-handle"/><header><div><h2>{toolSheet === "text" ? "Text layer" : "Post details"}</h2><p>{toolSheet === "text" ? "Edit, style and position your words" : "Add a reference and optional context"}</p></div><button type="button" onClick={() => setToolSheet(null)} aria-label="Close tool"><X size={19}/></button></header>
      {toolSheet === "text" && <>{selectedLayer ? <><label className="ij-editor-label">Your text<textarea rows={3} autoFocus value={selectedLayer.text} onChange={(event) => updateSelected((layer) => ({ ...layer, text: event.target.value }))} maxLength={500}/></label><div className="ij-editor-controls"><label>Font<select value={selectedLayer.style.fontFamily} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontFamily: event.target.value as Layer["style"]["fontFamily"] } }))}><option>Manrope</option><option>Lora</option><option>Arial</option><option>Georgia</option></select></label><label>Size<input type="range" min="3" max="14" step=".2" value={selectedLayer.style.fontSize} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontSize: Number(event.target.value) } }))}/></label><label>Colour<input type="color" value={selectedLayer.style.color} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, color: event.target.value } }))}/></label><label>Align<select value={selectedLayer.style.align} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, align: event.target.value as Layer["style"]["align"] } }))}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label></div><div className="ij-text-layer-actions"><button type="button" onClick={duplicateLayer}><Copy size={16}/> Duplicate</button><button type="button" onClick={deleteLayer}><Trash2 size={16}/> Delete layer</button></div></> : <p className="ij-audio-empty">Select a text layer on the canvas, or add a new one.</p>}</>}
      {toolSheet === "details" && <div className="ij-details-fields"><label>Scripture reference<input value={draft.reference} onChange={(event) => setDraft((current) => ({ ...current, reference: event.target.value }))} maxLength={100} placeholder="e.g. 2 ABAKORINTO 5:14–15"/></label><label>Caption (optional)<textarea rows={2} value={draft.caption} onChange={(event) => setDraft((current) => ({ ...current, caption: event.target.value }))} maxLength={500} placeholder="Add a short caption"/></label><label>Tags<input value={draft.tags.join(", ")} onChange={(event) => setDraft((current) => ({ ...current, tags: event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 8) }))} placeholder="Amahoro, Kwizera"/></label></div>}
    </section></div>}

    {audioSheet && <div className="ij-audio-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAudioSheet(); }}><section className={`ij-audio-sheet ${trimStep ? "is-trim" : "is-picker"}`} role="dialog" aria-modal="true" aria-label={trimStep ? "Trim music" : "Music library"}><div className="ij-audio-sheet-handle"/>
      {!trimStep ? <><header><div><h2>Add music</h2><p>Choose a track from the curated library</p></div><button type="button" onClick={closeAudioSheet} aria-label="Close music picker"><X size={19}/></button></header>
        <div className="ij-audio-search"><Search size={18}/><input value={audioSearch} onChange={(event) => { setAudioSearch(event.target.value); setAudioPage(1); }} placeholder="Search songs, artists, moods"/><button type="button" onClick={() => setAudioSearch("")} aria-label="Clear search">×</button></div>
        <div className="ij-audio-filter-tabs">{(["suggested", "mood", "genre", "starred"] as const).map((tab) => <button key={tab} type="button" className={audioTab === tab ? "is-active" : ""} onClick={() => { setAudioTab(tab); setAudioFavoritesOnly(tab === "starred"); setAudioMood(""); setAudioGenre(""); setAudioPage(1); }}>{tab[0]!.toUpperCase() + tab.slice(1)}</button>)}</div>
        {audioTab === "mood" && <div className="ij-audio-chips">{audioMoods.map((item) => <button key={item} type="button" className={audioMood === item ? "is-active" : ""} onClick={() => { setAudioMood(audioMood === item ? "" : item); setAudioPage(1); }}>{item}</button>)}</div>}
        {audioTab === "genre" && <div className="ij-audio-chips">{audioGenres.map((item) => <button key={item} type="button" className={audioGenre === item ? "is-active" : ""} onClick={() => { setAudioGenre(audioGenre === item ? "" : item); setAudioPage(1); }}>{item}</button>)}</div>}
        {audioError && <p className="ij-audio-error">{audioError}</p>}
        {!audioSearch && audioTab === "suggested" && featured.length > 0 && <><h3>Featured</h3><div className="ij-audio-featured">{featured.map((track) => <article key={track.id} className="ij-audio-featured-card" onClick={() => toggleTrackPreview(track)}><div className="ij-audio-featured-cover">{track.coverUrl ? <img src={track.coverUrl} loading="lazy" alt=""/> : <Music2 size={22}/>}<span>{looping && previewTrack?.id === track.id ? <Pause size={16}/> : <Play size={16}/>}</span></div><div><b>{track.title}</b><span>{track.artist}</span></div><button type="button" aria-label={`Star ${track.title}`} onClick={(event) => { event.stopPropagation(); void toggleFavorite(track); }}><Star size={17} fill={track.isStarred ? "currentColor" : "none"}/></button><button type="button" aria-label={`Select ${track.title}`} onClick={(event) => { event.stopPropagation(); selectTrack(track); }}><ArrowRight size={18}/></button></article>)}</div></>}
        {!audioSearch && audioTab === "suggested" && popular.length > 0 && <><h3>Suggested for you</h3><div className="ij-audio-track-list">{popular.map((track) => <AudioTrackRow key={track.id} track={track} isPlaying={looping && previewTrack?.id === track.id} onPreview={toggleTrackPreview} onSelect={selectTrack} onFavorite={toggleFavorite}/>)}</div><h3>Recently added</h3><div className="ij-audio-track-list">{recent.map((track) => <AudioTrackRow key={track.id} track={track} isPlaying={looping && previewTrack?.id === track.id} onPreview={toggleTrackPreview} onSelect={selectTrack} onFavorite={toggleFavorite}/>)}</div></>}
        <h3>{audioTab === "starred" ? "Your starred tracks" : audioSearch || audioMood || audioGenre ? "Matches" : "All tracks"}</h3>
        {audioBusy ? <p className="ij-audio-empty">Loading music library…</p> : tracks.length === 0 ? <p className="ij-audio-empty">{audioSearch || audioMood || audioGenre || audioFavoritesOnly ? "No tracks match your selection." : "No music has been added yet."}</p> : <div className="ij-audio-track-list">{tracks.map((track) => <AudioTrackRow key={track.id} track={track} isPlaying={looping && previewTrack?.id === track.id} onPreview={toggleTrackPreview} onSelect={selectTrack} onFavorite={toggleFavorite}/>)}</div>}
        {audioTotalPages > 1 && <div className="ij-audio-pagination"><button type="button" disabled={audioPage <= 1} onClick={() => setAudioPage((value) => value - 1)}>Previous</button><span>{audioPage} / {audioTotalPages}</span><button type="button" disabled={audioPage >= audioTotalPages} onClick={() => setAudioPage((value) => value + 1)}>Next</button></div>}
      </> : <div className="ij-audio-trim">
        <header className="ij-trim-header"><button type="button" onClick={() => { ijamboAudioEngine.stop(true); setDraft((current) => ({ ...current, audio: null, audioStart: 0, audioEnd: 15 })); setAudioSheet(false); setTrimStep(false); }} aria-label="Remove music"><Trash2 size={19}/></button><div>{draft.audio?.coverUrl ? <img src={draft.audio.coverUrl} alt=""/> : <span><Music2 size={18}/></span>}</div><button type="button" className="ij-trim-done" onClick={() => { ijamboAudioEngine.stop(true); setPreviewTrack(null); setAudioSheet(false); setTrimStep(false); }}>Done</button></header>
        <div className="ij-trim-preview-canvas" style={{ background: background.definition.background }}><IjamboBackgroundArt backgroundId={draft.backgroundId}/>{draft.layers.slice(0, 4).map((layer) => <span key={layer.id} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.style.color, fontFamily: layer.style.fontFamily, fontSize: `${Math.min(8, layer.style.fontSize)}cqw`, transform: `translate(-50%,-50%) scale(${layer.scale}) rotate(${layer.rotation}deg)` }}>{layer.text}</span>)}<b>Music only</b></div>
        <div className="ij-trim-style-row"><button type="button" className={draft.audioDisplay === "none" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "none" }))}>Music only</button><button type="button" className={draft.audioDisplay === "chip" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "chip" }))}>Music chip</button><button type="button" className={draft.audioDisplay === "sticker" ? "is-active" : ""} onClick={() => setDraft((current) => ({ ...current, audioDisplay: "sticker" }))}>Title sticker</button></div>
        <div className="ij-trim-track"><b>{draft.audio?.title}</b><span>{draft.audio?.artist} · {formatTime(draft.audio?.duration || 0)}</span></div>
        <div className="ij-trim-progress"><span style={{ left: `${((draft.audioStart || 0) / Math.max(1, draft.audio?.duration || 1)) * 100}%`, width: `${((draft.audioEnd - draft.audioStart) / Math.max(1, draft.audio?.duration || 1)) * 100}%` }}/><i style={{ left: `${(audioPlayhead / Math.max(1, draft.audio?.duration || 1)) * 100}%` }}/></div>
        <div className="ij-trim-playrow"><button type="button" onClick={() => draft.audio && (looping ? ijamboAudioEngine.pause() : void loadAudioPreview(draft.audio, draft.audioStart, draft.audioEnd))}>{looping ? <Pause size={18}/> : <Play size={18}/>}</button><span>{formatTime(audioPlayhead)}</span><label><select value={Math.round(trimDuration)} onChange={(event) => { changeTrimDuration(Number(event.target.value)); if (draft.audio) void loadAudioPreview(draft.audio, draft.audioStart, draft.audioStart + Number(event.target.value)); }}><option value={10}>10s</option><option value={15}>15s</option><option value={20}>20s</option><option value={30} disabled={(draft.audio?.duration || 0) < 30}>30s</option></select></label><span>{formatTime(draft.audio?.duration || 0)}</span></div>
        {draft.audio && <WaveformStrip peaks={draft.audio.waveform || []} duration={draft.audio.duration} start={draft.audioStart} end={draft.audioEnd} playhead={audioPlayhead} onStartChange={(start, commitSelection) => { const length = draft.audioEnd - draft.audioStart; const safeStart = Math.max(0, Math.min(draft.audio!.duration - length, start)); setDraft((current) => ({ ...current, audioStart: safeStart, audioEnd: safeStart + length })); if (commitSelection) void loadAudioPreview(draft.audio!, safeStart, safeStart + length); }}/>} 
        {audioError && <p className="ij-audio-error">{audioError}</p>}
      </div>}
    </section></div>}
    {step === "preview" && <div className="ij-preview-publish-panel"><div><b>Ready to publish?</b><span>{background.name} · {draft.layers.length} text layer(s) · {draft.audio ? draft.audio.title : "No music"}</span></div>{publishError && <p className="ij-audio-error">{publishError}</p>}<button type="button" onClick={() => void publish()} disabled={publishBusy}>{publishBusy ? "Publishing…" : initialPost ? "Save changes" : "Publish Ijambo"}</button><button type="button" onClick={() => setStep("edit")}>Back to editor</button></div>}
  </div>;

}

function AudioTrackRow({ track, isPlaying, onPreview, onSelect, onFavorite }: { track: AudioTrack; isPlaying: boolean; onPreview: (track: AudioTrack) => void; onSelect: (track: AudioTrack) => void; onFavorite: (track: AudioTrack) => void }) {
  return <article className="ij-audio-track-row" onClick={() => onPreview(track)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onPreview(track); }}>
    {track.coverUrl ? <img src={track.coverUrl} loading="lazy" alt=""/> : <span className="ij-audio-cover"><Music2 size={18}/></span>}
    <div><b>{track.title}</b><span>{track.artist || "ENIHAKOLE music library"} · {formatTime(track.duration)}</span><small>{[track.genre, ...(track.moods || track.tags || [])].filter(Boolean).join(" · ")}</small></div>
    <button type="button" className="ij-audio-preview" onClick={(event) => { event.stopPropagation(); onPreview(track); }} aria-label={`${isPlaying ? "Pause" : "Play"} ${track.title}`}>{isPlaying ? <Pause size={16}/> : <Play size={16}/>}</button>
    <button type="button" className="ij-audio-star" onClick={(event) => { event.stopPropagation(); onFavorite(track); }} aria-label={`${track.isStarred ? "Unstar" : "Star"} ${track.title}`}><Star size={17} fill={track.isStarred ? "currentColor" : "none"}/></button>
    <button type="button" className="ij-audio-select" disabled={track.duration < 5} onClick={(event) => { event.stopPropagation(); onSelect(track); }} title={track.duration < 5 ? "Tracks must be at least 5 seconds long" : "Select track"}><ArrowRight size={17}/></button>
  </article>;
}

function WaveformStrip({ peaks, duration, start, end, playhead, onStartChange }: { peaks: number[]; duration: number; start: number; end: number; playhead: number; onStartChange: (start: number, commitSelection?: boolean) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; start: number } | null>(null);
  const pendingRef = useRef<number | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const width = Math.max(120, duration * 4); const height = 76; const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width * ratio); canvas.height = height * ratio; canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d"); if (!context) return;
    context.scale(ratio, ratio); context.clearRect(0, 0, width, height);
    const values = peaks.length ? peaks : Array.from({ length: 180 }, () => 0);
    const step = width / values.length;
    values.forEach((peak, index) => {
      const barHeight = Math.max(4, Math.min(height - 8, Math.max(0, peak) * 64));
      context.fillStyle = "rgba(224,216,220,.48)";
      context.beginPath(); context.roundRect(index * step + .5, (height - barHeight) / 2, Math.max(1, step - 2), barHeight, 2); context.fill();
    });
  }, [peaks, duration]);
  const pixelsPerSecond = Math.max(120, duration * 4) / Math.max(.1, duration);
  const clipWidth = Math.max(30, (end - start) * pixelsPerSecond);
  const left = -(start * pixelsPerSecond) - clipWidth / 2;
  const progress = Math.max(0, Math.min(1, (playhead - start) / Math.max(.1, end - start)));
  const onMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerRef.current) return;
    const delta = event.clientX - pointerRef.current.x;
    const initialStart = pointerRef.current.start;
    if (pendingRef.current !== null) cancelAnimationFrame(pendingRef.current);
    pendingRef.current = requestAnimationFrame(() => { onStartChange(initialStart - delta / pixelsPerSecond, false); pendingRef.current = null; });
  };
  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerRef.current) return;
    const delta = event.clientX - pointerRef.current.x;
    const initialStart = pointerRef.current.start;
    if (pendingRef.current !== null) { cancelAnimationFrame(pendingRef.current); pendingRef.current = null; }
    onStartChange(initialStart - delta / pixelsPerSecond, true);
    pointerRef.current = null;
  };
  useEffect(() => () => { if (pendingRef.current !== null) cancelAnimationFrame(pendingRef.current); }, []);
  return <div className="ij-waveform-scroll" onPointerDown={(event) => { pointerRef.current = { x: event.clientX, start }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={onMove} onPointerUp={finishDrag} onPointerCancel={finishDrag} aria-label="Drag the waveform to choose the clip start">
    <canvas ref={canvasRef} style={{ transform: `translateX(${left}px)` }}/><span className="ij-waveform-selection" style={{ width: `${clipWidth}px` }}><i style={{ width: `${progress * 100}%` }}/></span>
  </div>;
}

