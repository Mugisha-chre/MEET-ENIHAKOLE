import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Circle, Copy, Image as ImageIcon, Music2, RectangleHorizontal, Redo2, Shapes, Square, Trash2, Type, Undo2, X } from "lucide-react";
import { api, getRegisteredAuthToken } from "./api";
import { IjamboBackgroundArt } from "./IjamboBackgroundArt";
import { IJAMBO_BACKGROUNDS, type IjamboBackgroundCategory, resolveIjamboBackground } from "../shared/ijamboBackgrounds";
import type { IjamboPost } from "./ijamboPosts";
import { ijamboAudioEngine } from "./ijamboAudioEngine";
import { askConfirm } from "./dialogs";
import type { IjamboAudioTrack as AudioTrack, IjamboEditorDraft as EditorDraft, IjamboLayer as Layer } from "./ijamboStudioTypes";

const IjamboAudioPicker = lazy(() => import("./IjamboAudioPicker"));
const IjamboAudioTrimmer = lazy(() => import("./IjamboAudioTrimmer"));
const DRAFT_KEY = "ijambo-studio-draft-v1";
let audioInitialLibraryCache: Awaited<ReturnType<typeof api.ijamboAudioLibrary>> | null = null;
const categories: IjamboBackgroundCategory[] = ["Existing", "Burgundy & Gold", "Dark & Elegant", "Soft Light", "Sunrise & Sunset", "Nature & Olive", "Ocean & Sky", "Pastel", "Bold & Vibrant", "Minimal", "Texture/Pattern"];
const backgroundThemeClass = (item: ReturnType<typeof resolveIjamboBackground>) => item.isLegacy
  ? ({ "legacy-01": "burgundy", "legacy-02": "cream", "legacy-03": "sunrise", "legacy-04": "midnight", "legacy-05": "royal" } as Record<string, string>)[item.id] || "custom"
  : "custom";
const defaultDraft = (): EditorDraft => ({ backgroundId: "legacy-01", layers: [{ id: crypto.randomUUID(), type: "text", text: "Ijambo ry’Imana", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: 8.2, color: "#ffffff", align: "center", weight: "700" } }], text: "Ijambo ry’Imana", reference: "", caption: "", tags: [], audio: null, audioStart: 0, audioEnd: 15, audioDisplay: "chip" });
function draftFromPost(post: IjamboPost): EditorDraft {
  const background = resolveIjamboBackground(post.backgroundId);
  const fallbackLayer: Layer = { id: crypto.randomUUID(), type: "text", text: post.text || "", x: 50, y: 48, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: 8, color: background.textTone === "light" ? "#ffffff" : "#35212a", align: "center", weight: "700" } };
  const layers = post.layers?.length ? clone(post.layers) : [fallbackLayer];
  const addDetail = (source: "reference" | "caption" | "tags", text: string, y: number, color: string, fontSize: number) => {
    if (text && !layers.some((layer) => layer.source === source)) layers.push({ id: crypto.randomUUID(), type: "text", source, text, x: 50, y, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize, color, align: "center", weight: "700" } });
  };
  addDetail("reference", post.reference || "", 76, "#ddbd83", 3.1);
  addDetail("caption", post.caption || "", 84, background.textTone === "light" ? "#ffffff" : "#35212a", 2.8);
  addDetail("tags", post.tags?.length ? post.tags.map((tag) => `#${tag}`).join("  ") : "", 90, "#ddbd83", 2.5);
  const audio = post.audio ? { ...post.audio, tags: post.audio.tags || [], coverUrl: post.audio.coverUrl || "" } : null;
  return { backgroundId: post.backgroundId || "legacy-01", layers, text: post.text || "", reference: post.reference || "", caption: post.caption || "", tags: post.tags || [], audio, audioStart: post.audioStart || 0, audioEnd: post.audioEnd || (audio ? Math.min(audio.duration, 15) : 15), audioDisplay: post.audioDisplay || "chip", audioChipX: post.audioChipX ?? null, audioChipY: post.audioChipY ?? null, audioChipScale: post.audioChipScale ?? null, audioChipRotation: post.audioChipRotation ?? null };
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }

function colorHue(hex: string): number {
  const value = /^#([\da-f]{6})$/i.exec(hex)?.[1];
  if (!value) return 0;
  const r = parseInt(value.slice(0, 2), 16) / 255; const g = parseInt(value.slice(2, 4), 16) / 255; const b = parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const delta = max - min;
  if (!delta) return 0;
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return Math.round((hue * 60 + 360) % 360);
}
function hueToHex(hue: number): string {
  const h = ((hue % 360) + 360) % 360; const c = 0.88; const x = c * (1 - Math.abs((h / 60) % 2 - 1)); const m = 0.12;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map((value) => Math.round((value + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function readDraft(): EditorDraft {
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null") as Partial<EditorDraft> | null;
    if (parsed && Array.isArray(parsed.layers) && typeof parsed.backgroundId === "string") {
      const draft = { ...defaultDraft(), ...parsed } as EditorDraft;
      const background = resolveIjamboBackground(draft.backgroundId);
      const details: Array<{ source: "reference" | "caption" | "tags"; text: string; y: number; color: string; fontSize: number }> = [
        { source: "reference", text: draft.reference || "", y: 76, color: "#ddbd83", fontSize: 3.1 },
        { source: "caption", text: draft.caption || "", y: 84, color: background.textTone === "light" ? "#ffffff" : "#35212a", fontSize: 2.8 },
        { source: "tags", text: (draft.tags || []).map((tag) => `#${tag}`).join("  "), y: 90, color: "#ddbd83", fontSize: 2.5 },
      ];
      const layers = [...draft.layers];
      details.forEach((detail) => {
        if (detail.text.trim() && !layers.some((layer) => layer.source === detail.source)) {
          layers.push({ id: crypto.randomUUID(), type: "text", source: detail.source, text: detail.text, x: 50, y: detail.y, scale: 1, rotation: 0, style: { fontFamily: "Manrope", fontSize: detail.fontSize, color: detail.color, align: "center", weight: "700" } });
        }
      });
      return { ...draft, layers };
    }
  } catch { /* A damaged draft is safely ignored. */ }
  return defaultDraft();
}

export function IjamboStudio({ onClose, onPublished, initialPost, embedded = false }: { onClose: () => void; onPublished: (post: IjamboPost) => void; initialPost?: IjamboPost | null; embedded?: boolean }) {
  const [draft, setDraft] = useState<EditorDraft>(() => initialPost ? draftFromPost(initialPost) : readDraft());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [centerGuides, setCenterGuides] = useState({ vertical: false, horizontal: false });
  const [step] = useState<"edit" | "preview">("edit");
  const [showBackgrounds, setShowBackgrounds] = useState(false);
  const [toolSheet, setToolSheet] = useState<"shapes" | "textStyle" | null>(null);
  const [showTextTypes, setShowTextTypes] = useState(false);
  const [backgroundCategory, setBackgroundCategory] = useState<IjamboBackgroundCategory>(() => resolveIjamboBackground(draft.backgroundId).category);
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
  const sheetPointerStart = useRef<number | null>(null);
  const backgroundCategoryStripRef = useRef<HTMLDivElement>(null);
  const backgroundSwipeStart = useRef<{ x: number; y: number } | null>(null);
  const audioOpenSequence = useRef(0);
  const [audioPage, setAudioPage] = useState(1);
  const [audioTotalPages, setAudioTotalPages] = useState(1);
  const [audioMaxClipSeconds, setAudioMaxClipSeconds] = useState(30);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [previewTrack, setPreviewTrack] = useState<AudioTrack | null>(null);
  const [looping, setLooping] = useState(false);
  const [audioPlayhead, setAudioPlayhead] = useState(0);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState("");
  const stageRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<EditorDraft[]>([]);
  const futureRef = useRef<EditorDraft[]>([]);
  const [, setHistoryVersion] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const latestPointer = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const moveFrame = useRef<number | null>(null);
  const layerMoved = useRef(false);
  const dragRef = useRef<{ id: string; mode: "move" | "scale" | "rotate"; startX: number; startY: number; layerX: number; layerY: number; pinchDistance?: number; pinchAngle?: number; pinchScale?: number; pinchRotation?: number; centerX?: number; centerY?: number; startDistance?: number; startAngle?: number; initialScale?: number; initialRotation?: number } | null>(null);
  const selectedLayer = draft.layers.find((layer) => layer.id === selectedId) || null;
  const background = resolveIjamboBackground(draft.backgroundId);
  const visibleBackgrounds = useMemo(() => IJAMBO_BACKGROUNDS.filter((item) => item.category === backgroundCategory), [backgroundCategory]);

  const commit = useCallback((next: EditorDraft) => {
    historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1); setDraft(next);
  }, [draft]);
  const updateSelected = useCallback((updater: (layer: Layer) => Layer) => {
    if (!selectedId) return;
    const target = draft.layers.find((layer) => layer.id === selectedId); if (!target) return;
    const changed = updater(target);
    const next: EditorDraft = { ...draft, layers: draft.layers.map((layer) => layer.id === selectedId ? changed : layer) };
    const primaryTextLayer = draft.layers.find((layer) => (layer.type || "text") === "text" && !layer.source);
    if (!changed.source && (changed.type || "text") === "text" && primaryTextLayer?.id === target.id) next.text = changed.text;
    if (changed.source === "reference") next.reference = changed.text;
    if (changed.source === "caption") next.caption = changed.text;
    if (changed.source === "tags") next.tags = changed.text.split(/[,;\n]+|\s+(?=#)/).map((tag) => tag.replace(/^#+/, "").trim()).filter(Boolean).slice(0, 8);
    commit(next);
  }, [commit, draft, selectedId]);
  const undo = () => { const previous = historyRef.current.pop(); if (!previous) return; futureRef.current = [...futureRef.current, clone(draft)]; setDraft(previous); setHistoryVersion((value) => value + 1); };
  const redo = () => { const next = futureRef.current.pop(); if (!next) return; historyRef.current = [...historyRef.current, clone(draft)]; setDraft(next); setHistoryVersion((value) => value + 1); };

  useEffect(() => { if (!selectedId && draft.layers[0]) setSelectedId(draft.layers[0].id); }, [draft.layers, selectedId]);
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* Draft storage can be unavailable in private mode. */ } }, [draft]);
  useEffect(() => { return () => { if (moveFrame.current !== null) cancelAnimationFrame(moveFrame.current); ijamboAudioEngine.stop(true); }; }, []);
  useEffect(() => ijamboAudioEngine.subscribe((status) => { setAudioPlayhead(status.currentTime); setLooping(status.playing); }), []);
  useEffect(() => {
    if (!audioSheet) return;
    let active = true;
    const isInitialQuery = !audioSearch && !audioGenre && !audioMood && !audioFavoritesOnly && audioPage === 1;
    const applyLibrary = (result: Awaited<ReturnType<typeof api.ijamboAudioLibrary>>) => {
      setTracks(result.tracks || []); setPopular(result.popular || []); setRecent(result.recent || []); setFeatured(result.featured || []);
      setAudioGenres(result.genres || []); setAudioMoods(result.moods || []); setAudioTotalPages(result.pagination?.totalPages || 1);
      setAudioMaxClipSeconds(Math.max(5, Math.min(60, Number(result.limits?.maxClipSeconds) || 30)));
    };
    if (isInitialQuery && audioInitialLibraryCache) {
      applyLibrary(audioInitialLibraryCache); setAudioBusy(false); setAudioError("");
      return () => { active = false; };
    }
    setAudioBusy(true); setAudioError("");
    const timer = window.setTimeout(() => {
      void api.ijamboAudioLibrary(audioSearch, "", "popular", audioPage, { genre: audioGenre, mood: audioMood, favorites: audioFavoritesOnly }).then((result) => {
        if (!active) return;
        applyLibrary(result);
        if (isInitialQuery) audioInitialLibraryCache = result;
      }).catch((cause) => { if (active) setAudioError(cause instanceof Error ? cause.message : "The music library could not load."); }).finally(() => { if (active) setAudioBusy(false); });
    }, audioSearch ? 280 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [audioSheet, audioSearch, audioGenre, audioMood, audioFavoritesOnly, audioPage]);

  const focusTextLayer = (id: string) => {
    window.requestAnimationFrame(() => {
      const editor = stageRef.current?.querySelector<HTMLElement>(`[data-layer-input="${id}"]`);
      if (!editor) return;
      editor.focus();
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    });
  };
  const addLayer = (kind: "ijambo" | "tag" | "description" | "chapter") => {
    const source: Layer["source"] = kind === "tag" ? "tags" : kind === "description" ? "caption" : kind === "chapter" ? "reference" : undefined;
    const existing = draft.layers.find((layer) => (source ? layer.source === source : (layer.type || "text") === "text" && !layer.source));
    if (existing) {
      setSelectedId(existing.id);
      setShowTextTypes(false);
      focusTextLayer(existing.id);
      return;
    }
    const config = kind === "chapter"
      ? { y: 76, fontSize: 3.1, color: "#ddbd83" }
      : kind === "description"
        ? { y: 82, fontSize: 3.3, color: background.textTone === "light" ? "#ffffff" : "#35212a" }
        : kind === "tag"
          ? { y: 90, fontSize: 2.8, color: "#ddbd83" }
          : { y: 48, fontSize: 8.2, color: background.textTone === "light" ? "#ffffff" : "#35212a" };
    const layer: Layer = {
      id: crypto.randomUUID(), type: "text", ...(source ? { source } : {}), text: "", x: 50, y: config.y,
      scale: 1, rotation: 0,
      style: { fontFamily: "Manrope", fontSize: config.fontSize, color: config.color, align: "center", weight: "700" },
    };
    const next: EditorDraft = {
      ...draft,
      layers: [...draft.layers, layer],
      ...(kind === "ijambo" ? { text: "" } : {}),
      ...(kind === "tag" ? { tags: [] } : {}),
      ...(kind === "description" ? { caption: "" } : {}),
      ...(kind === "chapter" ? { reference: "" } : {}),
    };
    commit(next);
    setSelectedId(layer.id);
    setShowTextTypes(false);
    focusTextLayer(layer.id);
  };
  const flushInlineText = (layerId: string, value: string) => {
    const normalized = value.replace(/\u00a0/g, " ").replace(/\r/g, "");
    const target = draft.layers.find((layer) => layer.id === layerId);
    if (!target || target.text === normalized) return;
    const layers = draft.layers.map((layer) => layer.id === layerId ? { ...layer, text: normalized } : layer);
    const next: EditorDraft = { ...draft, layers };
    if (!target.source) next.text = normalized;
    if (target.source === "reference") next.reference = normalized;
    if (target.source === "caption") next.caption = normalized;
    if (target.source === "tags") next.tags = normalized.split(/[,;\n]+|\s+(?=#)/).map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean).slice(0, 8);
    commit(next);
  };
  const addShape = (type: "circle" | "rectangle" | "square") => {
    const squareSize = type === "rectangle" ? 46 : 22;
    const layer: Layer = { id: crypto.randomUUID(), type, text: "", x: 50, y: 50, scale: 1, rotation: 0, shapeWidth: squareSize, shapeHeight: type === "rectangle" ? 15 : 12.4, shapeOpacity: .24, style: { fontFamily: "Manrope", fontSize: 7, color: "#9d294f", align: "center", weight: "700" } };
    commit({ ...draft, layers: [...draft.layers, layer] }); setSelectedId(layer.id); setToolSheet("shapes");
  };
  const duplicateLayer = () => { if (!selectedLayer) return; const copy = { ...clone(selectedLayer), id: crypto.randomUUID(), source: undefined, x: Math.min(92, selectedLayer.x + 4), y: Math.min(92, selectedLayer.y + 4) }; commit({ ...draft, layers: [...draft.layers, copy] }); setSelectedId(copy.id); };
  const deleteLayer = () => {
    if (!selectedId) return;
    const removed = draft.layers.find((item) => item.id === selectedId);
    const layers = draft.layers.filter((item) => item.id !== selectedId);
    const next: EditorDraft = { ...draft, layers, text: layers.find((item) => (item.type || "text") === "text" && !item.source)?.text || "" };
    if (removed?.source === "reference") next.reference = "";
    if (removed?.source === "caption") next.caption = "";
    if (removed?.source === "tags") next.tags = [];
    commit(next); setSelectedId(layers[0]?.id || null); setToolSheet(null);
  };
  const selectBackground = (id: string) => { const item = resolveIjamboBackground(id); commit({ ...draft, backgroundId: id, layers: draft.layers.map((layer) => ({ ...layer, style: { ...layer.style, color: background.textTone === item.textTone ? layer.style.color : item.textTone === "light" ? "#ffffff" : "#35212a" } })) }); };
  // Two fingers anywhere on the card pinch (scale) and twist (rotate) the layer being moved or the selected one.
  const beginPinch = () => {
    const drag = dragRef.current; const pair = [...pointers.current.values()].slice(0, 2);
    if (!drag || pair.length < 2) return;
    const target = draft.layers.find((item) => item.id === drag.id); if (!target) return;
    const dx = pair[1]!.x - pair[0]!.x; const dy = pair[1]!.y - pair[0]!.y;
    layerMoved.current = true;
    dragRef.current = { ...drag, mode: "move", pinchDistance: Math.max(1, Math.hypot(dx, dy)), pinchAngle: Math.atan2(dy, dx), pinchScale: target.scale, pinchRotation: target.rotation };
  };
  const onStagePointerDown = (event: React.PointerEvent) => {
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already released */ }
    if (pointers.current.size < 2) return;
    if (chipDrag.current) { startChipPinch(); return; }
    if (dragRef.current) { beginPinch(); return; }
    if (!selectedLayer) return;
    const pair = [...pointers.current.values()].slice(0, 2); const dx = pair[1]!.x - pair[0]!.x; const dy = pair[1]!.y - pair[0]!.y;
    historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1);
    layerMoved.current = true;
    dragRef.current = { id: selectedLayer.id, mode: "move", startX: pair[0]!.x, startY: pair[0]!.y, layerX: selectedLayer.x, layerY: selectedLayer.y, pinchDistance: Math.max(1, Math.hypot(dx, dy)), pinchAngle: Math.atan2(dy, dx), pinchScale: selectedLayer.scale, pinchRotation: selectedLayer.rotation };
  };
  const onLayerPointerDown = (event: React.PointerEvent, layer: Layer) => {
    const editable = (event.target as HTMLElement).closest("[data-layer-input]");
    // A text box that is already being edited keeps native caret/selection; otherwise a touch drags, pinches or (on a tap) starts editing.
    if (editable && document.activeElement === editable) { setSelectedId(layer.id); return; }
    event.preventDefault(); event.stopPropagation(); setSelectedId(layer.id); (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (dragRef.current && pointers.current.size >= 2) { beginPinch(); return; }
    layerMoved.current = false;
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
    if (dragRef.current && Math.hypot(event.clientX - dragRef.current.startX, event.clientY - dragRef.current.startY) > 6) layerMoved.current = true;
    if (moveFrame.current !== null) return;
    moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = null;
      if (chipPinch.current) { applyChipPinch(); return; }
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
      const vertical = Math.abs(x - 50) < 2.5; const horizontal = Math.abs(y - 50) < 2.5;
      setCenterGuides((current) => current.vertical === vertical && current.horizontal === horizontal ? current : { vertical, horizontal });
      setDraft((current) => ({ ...current, layers: current.layers.map((item) => item.id === drag.id ? { ...item, x: Math.max(3, Math.min(97, vertical ? 50 : x)), y: Math.max(5, Math.min(95, horizontal ? 50 : y)) } : item) }));
    });
  };
  const onStagePointerEnd = (event: React.PointerEvent) => { pointers.current.delete(event.pointerId); if (pointers.current.size < 2 && chipPinch.current) { chipPinch.current = null; chipDrag.current = null; } setCenterGuides({ vertical: false, horizontal: false }); if (pointers.current.size < 2 && dragRef.current) { dragRef.current = null; latestPointer.current = null; if (moveFrame.current !== null) { cancelAnimationFrame(moveFrame.current); moveFrame.current = null; } setHistoryVersion((value) => value + 1); } };

  // The music chip can be dragged anywhere on the card; a tap (no movement) still opens the trim screen.
  const chipDrag = useRef<{ startX: number; startY: number; originX: number; originY: number; halfW: number; halfH: number; moved: boolean } | null>(null);
  const chipPinch = useRef<{ distance: number; angle: number; scale: number; rotation: number; originX: number; originY: number } | null>(null);
  const startChipPinch = () => {
    const drag = chipDrag.current; const pair = [...pointers.current.values()].slice(0, 2);
    if (!drag || pair.length < 2) return;
    if (!drag.moved) { historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1); }
    drag.moved = true;
    const dx = pair[1]!.x - pair[0]!.x; const dy = pair[1]!.y - pair[0]!.y;
    chipPinch.current = { distance: Math.max(1, Math.hypot(dx, dy)), angle: Math.atan2(dy, dx), scale: draft.audioChipScale ?? 1, rotation: draft.audioChipRotation ?? 0, originX: drag.originX, originY: drag.originY };
  };
  const applyChipPinch = () => {
    const gesture = chipPinch.current; const pair = [...pointers.current.values()].slice(0, 2);
    if (!gesture || pair.length < 2) return;
    const dx = pair[1]!.x - pair[0]!.x; const dy = pair[1]!.y - pair[0]!.y;
    const scale = Math.max(.5, Math.min(3.5, gesture.scale * Math.max(1, Math.hypot(dx, dy)) / gesture.distance));
    const rotation = ((((gesture.rotation + (Math.atan2(dy, dx) - gesture.angle) * 180 / Math.PI) % 360) + 540) % 360) - 180;
    setDraft((current) => ({ ...current, audioChipX: current.audioChipX ?? Math.round(gesture.originX * 100) / 100, audioChipY: current.audioChipY ?? Math.round(gesture.originY * 100) / 100, audioChipScale: Math.round(scale * 100) / 100, audioChipRotation: Math.round(rotation * 10) / 10 }));
  };
  const onChipPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (step !== "edit") return;
    const stage = stageRef.current?.getBoundingClientRect(); if (!stage || !stage.width || !stage.height) return;
    event.stopPropagation();
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (chipDrag.current) { event.currentTarget.setPointerCapture(event.pointerId); startChipPinch(); return; }
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    chipDrag.current = { startX: event.clientX, startY: event.clientY, originX: ((box.left + box.width / 2 - stage.left) / stage.width) * 100, originY: ((box.top + box.height / 2 - stage.top) / stage.height) * 100, halfW: (box.width / 2 / stage.width) * 100, halfH: (box.height / 2 / stage.height) * 100, moved: false };
  };
  const onChipPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = chipDrag.current; const stage = stageRef.current?.getBoundingClientRect(); if (!drag || !stage) return;
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (chipPinch.current) { applyChipPinch(); return; }
    const dx = event.clientX - drag.startX; const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.moved = true; historyRef.current = [...historyRef.current.slice(-29), clone(draft)]; futureRef.current = []; setHistoryVersion((value) => value + 1);
    }
    let x = drag.originX + (dx / stage.width) * 100; let y = drag.originY + (dy / stage.height) * 100;
    const vertical = Math.abs(x - 50) < 2.5; const horizontal = Math.abs(y - 50) < 2.5;
    if (vertical) x = 50; if (horizontal) y = 50;
    x = Math.max(drag.halfW, Math.min(100 - drag.halfW, x)); y = Math.max(drag.halfH, Math.min(100 - drag.halfH, y));
    setCenterGuides((current) => current.vertical === vertical && current.horizontal === horizontal ? current : { vertical, horizontal });
    setDraft((current) => ({ ...current, audioChipX: Math.round(x * 100) / 100, audioChipY: Math.round(y * 100) / 100 }));
  };
  const onChipPointerEnd = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = chipDrag.current; chipDrag.current = null;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    setCenterGuides({ vertical: false, horizontal: false });
    if (!drag) return;
    if (drag.moved) setHistoryVersion((value) => value + 1);
    else if (event.type === "pointerup" && draft.audio) void openTrimForTrack(draft.audio, draft.audioStart, draft.audioEnd);
  };

  async function loadAudioPreview(track: AudioTrack, start: number, end: number) {
    setAudioPlayhead(start);
    const ok = await ijamboAudioEngine.play(track.audioUrl, start, end, { loop: true });
    if (!ok) setAudioError("Playback is blocked or this music track could not be loaded. Tap play again to enable it.");
    else setAudioError("");
  }
  const selectTrack = (track: AudioTrack) => {
    ijamboAudioEngine.pause();
    const start = Math.min(track.duration, Math.max(0, Number(track.suggestedStart) || 0));
    const clip = Math.min(15, audioMaxClipSeconds, track.duration - start);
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
  const closeAudioSheet = () => { audioOpenSequence.current += 1; ijamboAudioEngine.stop(true); setPreviewTrack(null); setAudioSheet(false); setTrimStep(false); };
  const openTrimForTrack = async (track: AudioTrack, start?: number, end?: number) => {
    const sequence = ++audioOpenSequence.current;
    setAudioSheet(true); setTrimStep(true); setPreviewTrack(track); setAudioError("");
    let selectedTrack = track;
    let maxClipSeconds = audioMaxClipSeconds;
    if (!track.waveform?.length) {
      try {
        const result = await api.ijamboAudioTrack(track.id);
        if (sequence !== audioOpenSequence.current) return;
        maxClipSeconds = Math.max(5, Math.min(60, Number(result.limits?.maxClipSeconds) || 30));
        setAudioMaxClipSeconds(maxClipSeconds);
        selectedTrack = result.track as AudioTrack;
        setDraft((current) => ({ ...current, audio: selectedTrack }));
      } catch (cause) {
        if (sequence === audioOpenSequence.current) setAudioError(cause instanceof Error ? cause.message : "The track waveform could not be loaded.");
      }
    }
    if (sequence !== audioOpenSequence.current) return;
    const requestedStart = start ?? selectedTrack.suggestedStart ?? 0;
    const clipStart = Math.max(0, Math.min(selectedTrack.duration - 5, requestedStart));
    const clipEnd = Math.min(selectedTrack.duration, clipStart + maxClipSeconds, end !== undefined && end > clipStart ? end : clipStart + Math.min(15, selectedTrack.duration - clipStart));
    setDraft((current) => ({ ...current, audio: selectedTrack, audioStart: clipStart, audioEnd: clipEnd }));
    void loadAudioPreview(selectedTrack, clipStart, clipEnd);
  };
  const toggleFavorite = async (track: AudioTrack) => {
    if (!getRegisteredAuthToken()) { window.dispatchEvent(new CustomEvent("meet-open-auth")); return; }
    const next = !track.isStarred;
    const update = (items: AudioTrack[]) => items.map((item) => item.id === track.id ? { ...item, isStarred: next } : item);
    setTracks(update); setPopular(update); setRecent(update); setFeatured(update);
    try { if (next) await api.ijamboAudioFavorite(track.id); else await api.ijamboAudioUnfavorite(track.id); }
    catch (cause) { const rollback = (items: AudioTrack[]) => items.map((item) => item.id === track.id ? { ...item, isStarred: !next } : item); setTracks(rollback); setPopular(rollback); setRecent(rollback); setFeatured(rollback); setAudioError(cause instanceof Error ? cause.message : "Could not update your starred tracks."); }
  };
  const publish = async () => {
    const layers = draft.layers.map((layer) => {
      const editor = stageRef.current?.querySelector<HTMLElement>(`[data-layer-input="${layer.id}"]`);
      return editor ? { ...layer, text: editor.innerText.replace(/\u00a0/g, " ").replace(/\r/g, "") } : layer;
    });
    const text = (layers.find((layer) => (layer.type || "text") === "text" && !layer.source && layer.text.trim())?.text || draft.text).trim();
    if (!text) { setPublishError("Add your Ijambo text on the canvas before publishing."); return; }
    const reference = layers.find((layer) => layer.source === "reference")?.text ?? draft.reference;
    const caption = layers.find((layer) => layer.source === "caption")?.text ?? draft.caption;
    const tagLayer = layers.find((layer) => layer.source === "tags")?.text;
    const tags = tagLayer === undefined ? draft.tags : tagLayer.split(/[,;\n]+|\s+(?=#)/).map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean).slice(0, 8);
    setPublishBusy(true); setPublishError("");
    try {
      const payload = { backgroundId: draft.backgroundId, layers, text, reference, caption, tags, audioId: draft.audio?.id || null, audioStart: draft.audioStart, audioEnd: draft.audioEnd, audioDisplay: draft.audioDisplay, audioChipX: draft.audioChipX ?? null, audioChipY: draft.audioChipY ?? null, audioChipScale: draft.audioChipScale ?? null, audioChipRotation: draft.audioChipRotation ?? null };
      const result = initialPost ? await api.ijamboUpdatePost(initialPost.id, payload) : await api.ijamboCreatePost(payload);
      localStorage.removeItem(DRAFT_KEY); onPublished(result.post as IjamboPost);
    } catch (cause) { setPublishError(cause instanceof Error ? cause.message : "The post could not be published."); }
    finally { setPublishBusy(false); }
  };

  const discardAsking = useRef(false);
  // Hide the app's bottom navigation for as long as the creator/editor is open.
  // (The embedded /create page keeps the bottom navigation and Install app button visible instead.)
  useEffect(() => {
    if (embedded) return;
    document.documentElement.classList.add("ijambo-studio-open");
    return () => document.documentElement.classList.remove("ijambo-studio-open");
  }, [embedded]);
  const closeStudio = async (fromBackButton = false) => {
    if (discardAsking.current) return;
    discardAsking.current = true;
    const accepted = await askConfirm("Discard your unsaved Ijambo changes?", { title: "Discard your changes?", confirmLabel: "Yes, discard", cancelLabel: "Keep editing", tone: "danger" });
    discardAsking.current = false;
    if (!accepted) { if (fromBackButton) window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
    ijamboAudioEngine.stop(true);
    localStorage.removeItem(DRAFT_KEY);
    onClose();
  };

  useEffect(() => {
    const onPopState = () => {
      if (audioSheet) { closeAudioSheet(); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      if (showBackgrounds) { setShowBackgrounds(false); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      if (toolSheet) { setToolSheet(null); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      if (showTextTypes) { setShowTextTypes(false); window.history.pushState({ ijamboStudio: true }, "", window.location.href); return; }
      void closeStudio(true);
    };
    window.history.pushState({ ijamboStudio: true }, "", window.location.href);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [audioSheet, showBackgrounds, toolSheet, showTextTypes]);

  // While any sheet is open the persistent bottom navigation (and Install button) is hidden so the sheet content is fully visible.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("ij-overlay-open", Boolean(audioSheet || showBackgrounds || toolSheet || showTextTypes));
    return () => root.classList.remove("ij-overlay-open");
  }, [audioSheet, showBackgrounds, toolSheet, showTextTypes]);
  // The on-screen keyboard may resize or pan the page so the field stays visible; the bottom navigation must stay put (behind the keyboard).
  useEffect(() => {
    const viewport = window.visualViewport; if (!viewport) return;
    const root = document.documentElement;
    let baseline = Math.max(window.innerHeight, viewport.height + viewport.offsetTop);
    const measure = () => {
      if (window.innerWidth > 720) { root.classList.remove("ij-kb-open"); return; }
      const editing = document.activeElement instanceof HTMLElement && document.activeElement.hasAttribute("data-layer-input");
      if (!editing) baseline = Math.max(window.innerHeight, viewport.height + viewport.offsetTop);
      const shift = Math.max(0, baseline - window.innerHeight) + Math.max(0, viewport.offsetTop);
      if (editing && shift > 40) { root.style.setProperty("--ij-kb-shift", `${Math.round(shift)}px`); root.classList.add("ij-kb-open"); }
      else { root.classList.remove("ij-kb-open"); root.style.removeProperty("--ij-kb-shift"); }
    };
    viewport.addEventListener("resize", measure); viewport.addEventListener("scroll", measure);
    window.addEventListener("resize", measure); document.addEventListener("focusin", measure); document.addEventListener("focusout", measure);
    return () => {
      viewport.removeEventListener("resize", measure); viewport.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure); document.removeEventListener("focusin", measure); document.removeEventListener("focusout", measure);
      root.classList.remove("ij-kb-open"); root.style.removeProperty("--ij-kb-shift");
    };
  }, []);

  const changeTrimDuration = (value: number): [number, number] | null => {
    if (!draft.audio) return null;
    const length = Math.min(value, audioMaxClipSeconds, draft.audio.duration);
    const centre = (draft.audioStart + draft.audioEnd) / 2;
    const start = Math.max(0, Math.min(draft.audio.duration - length, centre - length / 2));
    const end = start + length;
    setDraft((current) => ({ ...current, audioStart: start, audioEnd: end }));
    return [start, end];
  };
  const openMusic = () => { setToolSheet(null); setShowBackgrounds(false); setShowTextTypes(false); setTrimStep(false); setAudioSheet(true); };
  const onBackgroundGridTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (touch) backgroundSwipeStart.current = { x: touch.clientX, y: touch.clientY };
  };
  const onBackgroundGridTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = backgroundSwipeStart.current;
    backgroundSwipeStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const deltaX = start.x - touch.clientX;
    const deltaY = Math.abs(start.y - touch.clientY);
    if (Math.abs(deltaX) < 48 || deltaY > 58) return;
    const currentIndex = categories.indexOf(backgroundCategory);
    const nextIndex = Math.max(0, Math.min(categories.length - 1, currentIndex + (deltaX > 0 ? 1 : -1)));
    if (nextIndex !== currentIndex) setBackgroundCategory(categories[nextIndex]!);
  };
  const onSheetHandlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    sheetPointerStart.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onSheetHandlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = sheetPointerStart.current;
    sheetPointerStart.current = null;
    if (start === null || event.clientY - start < 60) return;
    if (audioSheet) closeAudioSheet();
    else if (showBackgrounds) setShowBackgrounds(false);
    else if (showTextTypes) setShowTextTypes(false);
    else setToolSheet(null);
  };
  useEffect(() => {
    if (!showBackgrounds) return;
    const frame = window.requestAnimationFrame(() => {
      const strip = backgroundCategoryStripRef.current;
      const active = strip?.querySelector<HTMLElement>("button.is-active");
      if (!strip || !active) return;
      const left = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
      strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showBackgrounds, backgroundCategory]);

  return <div className={`ij-studio ij-studio-immersive ${embedded ? "ij-studio-embedded" : ""} ${audioSheet || showBackgrounds || toolSheet || showTextTypes ? "is-overlay-open" : ""} ${step === "preview" ? "is-preview" : "is-editing"}`} role="dialog" aria-modal="true" aria-label={initialPost ? "Edit Ijambo post" : "Create an Ijambo post"}>
    <header className="ij-studio-top ij-studio-toolbar">
      <button type="button" onClick={() => void closeStudio()} aria-label="Close editor"><X size={21}/></button>
      <button type="button" disabled={!historyRef.current.length} onClick={undo} aria-label="Undo"><Undo2 size={19}/></button>
      <button type="button" disabled={!futureRef.current.length} onClick={redo} aria-label="Redo"><Redo2 size={19}/></button>
      <div className="ij-studio-brand" aria-hidden="true" />
      <button type="button" className="ij-studio-toolbar-publish" disabled={publishBusy} onClick={() => void publish()} aria-label={initialPost ? "Save changes" : "Publish Ijambo"}>{publishBusy ? "Publishing…" : initialPost ? "Update" : "Publish"}<ArrowRight size={16}/></button>
    </header>
    {publishError && <div className="ij-studio-publish-error" role="alert">{publishError}</div>}

    <main className="ij-studio-main ij-studio-immersive-main">
      <section className="ij-studio-canvas-column">
        <div className="ij-studio-canvas-wrap">
          <div ref={stageRef} className={`ij-studio-canvas no-swipe ij-theme-${backgroundThemeClass(background)} ${step === "preview" ? "is-preview" : ""}`} style={{ background: background.definition.background }} onPointerDown={step === "edit" ? onStagePointerDown : undefined} onPointerMove={step === "edit" ? onStagePointerMove : undefined} onPointerUp={step === "edit" ? onStagePointerEnd : undefined} onPointerCancel={step === "edit" ? onStagePointerEnd : undefined}>
            <IjamboBackgroundArt backgroundId={draft.backgroundId}/>
            {step === "edit" && centerGuides.vertical && <span className="ij-studio-snap-guide is-vertical" aria-hidden="true"/>}{step === "edit" && centerGuides.horizontal && <span className="ij-studio-snap-guide is-horizontal" aria-hidden="true"/>}
            {draft.layers.map((layer) => {
              const isShape = layer.type === "circle" || layer.type === "rectangle" || layer.type === "square";
              const shapeStyle: React.CSSProperties = isShape ? { width: `${layer.shapeWidth || (layer.type === "rectangle" ? 46 : 22)}%`, height: layer.type === "circle" || layer.type === "square" ? "auto" : `${layer.shapeHeight || 15}%`, aspectRatio: layer.type === "circle" || layer.type === "square" ? "1 / 1" : undefined, backgroundColor: layer.style.color, opacity: layer.shapeOpacity ?? .24, borderRadius: layer.type === "circle" ? "50%" : layer.type === "square" ? "8%" : "9px" } : {};
              return <div key={layer.id} className={`ij-studio-layer ${isShape ? `is-shape is-${layer.type}` : ""} ${selectedId === layer.id ? "is-selected" : ""}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, transform: `translate(-50%, -50%) scale(${layer.scale}) rotate(${layer.rotation}deg)`, fontFamily: layer.style.fontFamily, fontSize: `${layer.style.fontSize}cqw`, color: layer.style.color, fontWeight: layer.style.weight as React.CSSProperties["fontWeight"], textAlign: layer.style.align, ...shapeStyle }} onPointerDown={step === "edit" ? (event) => onLayerPointerDown(event, layer) : undefined} onClick={step === "edit" ? (event) => { const editable = (event.target as HTMLElement).closest("[data-layer-input]"); if (editable) { setSelectedId(layer.id); if (!layerMoved.current && document.activeElement !== editable) focusTextLayer(layer.id); return; } setSelectedId(layer.id); if (isShape) setToolSheet("shapes"); } : undefined} onDoubleClick={step === "edit" && isShape ? () => { setSelectedId(layer.id); setToolSheet("shapes"); } : undefined} role={step === "edit" && isShape ? "button" : undefined} tabIndex={step === "edit" && isShape ? 0 : undefined} aria-label={isShape ? `Edit ${layer.type} shape` : `Edit text: ${layer.text}`}>
                {!isShape && <span className="ij-layer-editable" data-layer-input={layer.id} data-placeholder="Add your text" contentEditable={step === "edit" ? "plaintext-only" : false} suppressContentEditableWarning onFocus={() => setSelectedId(layer.id)} onBlur={(event) => flushInlineText(layer.id, event.currentTarget.innerText)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.currentTarget.blur(); } }}>{layer.text}</span>}
                {step === "edit" && selectedId === layer.id && <><span className="ij-layer-anchor ij-layer-scale" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "scale")}/><span className="ij-layer-anchor ij-layer-rotate" onPointerDown={(event) => onTransformHandlePointerDown(event, layer, "rotate")}/><span className="ij-layer-delete" role="button" tabIndex={0} aria-label="Delete selected layer" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); deleteLayer(); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); deleteLayer(); } }}><Trash2 size={14}/></span></>}
              </div>;
            })}
            {draft.reference && !draft.layers.some((layer) => layer.source === "reference") && <span className="ij-studio-reference">{draft.reference}</span>}
            {draft.audio && draft.audioDisplay !== "none" && <button type="button" className={`ij-studio-music-chip ${draft.audioDisplay === "sticker" ? "is-sticker" : ""} ${draft.audioChipX != null && draft.audioChipY != null ? "is-placed" : ""}`} style={draft.audioChipX != null && draft.audioChipY != null ? { left: `${draft.audioChipX}%`, top: `${draft.audioChipY}%`, bottom: "auto", transform: `translate(-50%, -50%) scale(${draft.audioChipScale ?? 1}) rotate(${draft.audioChipRotation ?? 0}deg)` } : undefined} onPointerDown={onChipPointerDown} onPointerMove={onChipPointerMove} onPointerUp={onChipPointerEnd} onPointerCancel={onChipPointerEnd} onKeyDown={step === "edit" ? (event) => { if ((event.key === "Enter" || event.key === " ") && draft.audio) { event.preventDefault(); void openTrimForTrack(draft.audio, draft.audioStart, draft.audioEnd); } } : undefined} tabIndex={step === "preview" ? -1 : 0}><span className="ij-mini-eq"><i/><i/><i/></span><span>{draft.audio.title}</span><small>{draft.audio.artist}</small></button>}
          </div>
        </div>
      </section>
    </main>

    <nav className="ij-studio-toptools" aria-label="Post tools">
      <button type="button" onClick={openMusic} aria-label="Add music"><Music2 size={19}/><span>{draft.audio ? "Music" : "Add music"}</span></button>
      <button type="button" onClick={() => { setShowBackgrounds(true); setShowTextTypes(false); setToolSheet(null); }} aria-label="Choose background"><ImageIcon size={19}/><span>Backgrounds</span></button>
      <div className="ij-studio-text-tool">
        <button type="button" onClick={() => setShowTextTypes((value) => !value)} aria-label="Add text" aria-expanded={showTextTypes}><Type size={19}/><span>Add text</span></button>
      </div>
      <button type="button" onClick={() => { setShowTextTypes(false); setToolSheet("shapes"); }} aria-label="Add shapes"><Shapes size={19}/><span>Shapes</span></button>
    </nav>

    {step === "edit" && selectedLayer && !audioSheet && !showBackgrounds && !toolSheet && !showTextTypes && <aside className="ij-studio-color-rail no-swipe" aria-label="Selected layer colour"><input aria-label="Selected layer colour" type="range" min="0" max="361" step="1" value={selectedLayer.style.color.toLowerCase() === "#000000" ? 0 : selectedLayer.style.color.toLowerCase() === "#ffffff" ? 361 : colorHue(selectedLayer.style.color) + 1} onChange={(event) => { const value = Number(event.target.value); const color = value === 0 ? "#000000" : value === 361 ? "#ffffff" : hueToHex(value - 1); updateSelected((layer) => ({ ...layer, style: { ...layer.style, color } })); }}/></aside>}

    {showBackgrounds && <div className="ij-tool-backdrop no-swipe" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowBackgrounds(false); }}><section className="ij-tool-sheet" role="dialog" aria-modal="true" aria-label="Choose a background"><div className="ij-audio-sheet-handle" onPointerDown={onSheetHandlePointerDown} onPointerUp={onSheetHandlePointerUp} onPointerCancel={() => { sheetPointerStart.current = null; }}/><header><div><h2>Backgrounds</h2><p>Choose a canvas style</p></div><button type="button" onClick={() => setShowBackgrounds(false)} aria-label="Close backgrounds"><X size={18}/></button></header><div className="ij-background-categories" ref={backgroundCategoryStripRef}>{categories.map((category) => <button key={category} type="button" className={backgroundCategory === category ? "is-active" : ""} onClick={() => setBackgroundCategory(category)}>{category}</button>)}</div><div className="ij-background-grid" onTouchStart={onBackgroundGridTouchStart} onTouchEnd={onBackgroundGridTouchEnd} onTouchCancel={() => { backgroundSwipeStart.current = null; }}>{visibleBackgrounds.map((item) => <button key={item.id} type="button" className={item.id === draft.backgroundId ? "is-selected" : ""} onClick={() => { selectBackground(item.id); setShowBackgrounds(false); }} title={item.name}><span className={`ij-background-preview ij-theme-${backgroundThemeClass(item)}`} style={{ background: item.definition.background }}><IjamboBackgroundArt backgroundId={item.id}/></span><small>{item.name}</small></button>)}</div></section></div>}

    {showTextTypes && <div className="ij-tool-backdrop no-swipe" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowTextTypes(false); }}><section className="ij-tool-sheet ij-text-sheet" role="dialog" aria-modal="true" aria-label="Choose text type"><div className="ij-audio-sheet-handle" onPointerDown={onSheetHandlePointerDown} onPointerUp={onSheetHandlePointerUp} onPointerCancel={() => { sheetPointerStart.current = null; }}/><header><div><h2>Add text</h2><p>Choose what you want to add to your card</p></div><button type="button" onClick={() => setShowTextTypes(false)} aria-label="Close text options"><X size={18}/></button></header>
      <div className="ij-text-type-options">
        <button type="button" onClick={() => addLayer("ijambo")}>Ijambo<small>The main verse or message</small></button>
        <button type="button" onClick={() => addLayer("tag")}>Tag<small>Hashtags such as #faith</small></button>
        <button type="button" onClick={() => addLayer("description")}>Description<small>A short caption on your card</small></button>
        <button type="button" onClick={() => addLayer("chapter")}>Chapter<small>Bible book, chapter and verse</small></button>
        {selectedLayer && (selectedLayer.type || "text") === "text" && <button type="button" onClick={() => { setShowTextTypes(false); setToolSheet("textStyle"); }}>Text style<small>Font, size, colour and alignment</small></button>}
      </div></section></div>}
    {toolSheet && <div className="ij-tool-backdrop no-swipe" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setToolSheet(null); }}><section className="ij-tool-sheet ij-text-sheet" role="dialog" aria-modal="true" aria-label={toolSheet === "shapes" ? "Shape tools" : "Text style"}><div className="ij-audio-sheet-handle" onPointerDown={onSheetHandlePointerDown} onPointerUp={onSheetHandlePointerUp} onPointerCancel={() => { sheetPointerStart.current = null; }}/><header><div><h2>{toolSheet === "shapes" ? "Shape tools" : "Text style"}</h2><p>{toolSheet === "shapes" ? "Add a circle, rectangle or square" : "Style the selected text on your canvas"}</p></div><button type="button" onClick={() => setToolSheet(null)} aria-label="Close tools"><X size={18}/></button></header>
      {toolSheet === "shapes" ? <><div className="ij-shape-options"><button type="button" onClick={() => addShape("circle")}><Circle size={20}/> Circle</button><button type="button" onClick={() => addShape("rectangle")}><RectangleHorizontal size={20}/> Rectangle</button><button type="button" onClick={() => addShape("square")}><Square size={20}/> Square</button></div>{selectedLayer && (selectedLayer.type === "circle" || selectedLayer.type === "rectangle" || selectedLayer.type === "square") && <><div className="ij-editor-controls"><label>Width<input type="range" min="8" max="80" value={selectedLayer.shapeWidth || 22} onChange={(event) => updateSelected((layer) => ({ ...layer, shapeWidth: Number(event.target.value) }))}/></label>{selectedLayer.type === "rectangle" && <label>Height<input type="range" min="5" max="42" value={selectedLayer.shapeHeight || 15} onChange={(event) => updateSelected((layer) => ({ ...layer, shapeHeight: Number(event.target.value) }))}/></label>}<label>Opacity<input type="range" min="5" max="100" value={Math.round((selectedLayer.shapeOpacity ?? .24) * 100)} onChange={(event) => updateSelected((layer) => ({ ...layer, shapeOpacity: Number(event.target.value) / 100 }))}/></label></div><div className="ij-text-layer-actions"><button type="button" onClick={duplicateLayer}><Copy size={15}/> Duplicate</button><button type="button" onClick={deleteLayer}><Trash2 size={15}/> Delete shape</button></div></>}</> : selectedLayer && (selectedLayer.type || "text") === "text" ? <><div className="ij-editor-controls"><label>Font<select value={selectedLayer.style.fontFamily} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontFamily: event.target.value as Layer["style"]["fontFamily"] } }))}><option>Manrope</option><option>Lora</option><option>Arial</option><option>Georgia</option></select></label><label>Size<input type="range" min="2" max="14" step=".2" value={selectedLayer.style.fontSize} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, fontSize: Number(event.target.value) } }))}/></label><label>Colour<input type="color" value={selectedLayer.style.color} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, color: event.target.value } }))}/></label><label>Align<select value={selectedLayer.style.align} onChange={(event) => updateSelected((layer) => ({ ...layer, style: { ...layer.style, align: event.target.value as Layer["style"]["align"] } }))}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label></div><div className="ij-text-layer-actions"><button type="button" onClick={duplicateLayer}><Copy size={15}/> Duplicate</button><button type="button" onClick={deleteLayer}><Trash2 size={15}/> Delete text</button></div></> : <p className="ij-audio-empty">Select a text layer on your canvas first.</p>}</section></div>}

    {audioSheet && <div className="ij-audio-backdrop no-swipe" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAudioSheet(); }}><section className={`ij-audio-sheet ${trimStep ? "is-trim" : "is-picker"}`} role="dialog" aria-modal="true" aria-label={trimStep ? "Trim music" : "Music library"}><div className="ij-audio-sheet-handle" onPointerDown={onSheetHandlePointerDown} onPointerUp={onSheetHandlePointerUp} onPointerCancel={() => { sheetPointerStart.current = null; }}/>
      {trimStep ? <Suspense fallback={<div className="ij-studio-loading">Opening music trimmer…</div>}><IjamboAudioTrimmer draft={draft} backgroundCss={background.definition.background} maxClipSeconds={audioMaxClipSeconds} setDraft={setDraft} audioPlayhead={audioPlayhead} isPlaying={looping} audioError={audioError} onRemove={() => { audioOpenSequence.current += 1; ijamboAudioEngine.stop(true); setDraft((current) => ({ ...current, audio: null, audioStart: 0, audioEnd: 15 })); setAudioSheet(false); setTrimStep(false); }} onDone={() => { audioOpenSequence.current += 1; ijamboAudioEngine.stop(true); setPreviewTrack(null); setAudioSheet(false); setTrimStep(false); }} onTogglePlayback={() => draft.audio && (looping ? ijamboAudioEngine.pause() : void loadAudioPreview(draft.audio, draft.audioStart, draft.audioEnd))} onDurationChange={(value) => { const range = changeTrimDuration(value); if (draft.audio && range) void loadAudioPreview(draft.audio, range[0], range[1]); }} onSelectionChange={(start, commitSelection) => { if (!draft.audio) return; const length = draft.audioEnd - draft.audioStart; const safeStart = Math.max(0, Math.min(draft.audio.duration - length, start)); setDraft((current) => ({ ...current, audioStart: safeStart, audioEnd: safeStart + length })); if (commitSelection) void loadAudioPreview(draft.audio, safeStart, safeStart + length); }}/></Suspense> : <Suspense fallback={<div className="ij-audio-empty">Loading music library…</div>}><IjamboAudioPicker tracks={tracks} popular={popular} recent={recent} featured={featured} audioSearch={audioSearch} setAudioSearch={setAudioSearch} setAudioPage={setAudioPage} audioTab={audioTab} setAudioTab={(tab) => { if (tab === "starred" && !getRegisteredAuthToken()) { window.dispatchEvent(new CustomEvent("meet-open-auth")); return; } setAudioTab(tab); setAudioFavoritesOnly(tab === "starred"); setAudioMood(""); setAudioGenre(""); setAudioPage(1); }} audioMood={audioMood} setAudioMood={setAudioMood} audioGenre={audioGenre} setAudioGenre={setAudioGenre} audioFavoritesOnly={audioFavoritesOnly} audioMoods={audioMoods} audioGenres={audioGenres} audioBusy={audioBusy} audioError={audioError} audioTotalPages={audioTotalPages} audioPage={audioPage} playingTrackId={looping ? previewTrack?.id || null : null} onPreview={toggleTrackPreview} onSelect={selectTrack} onFavorite={(track) => { void toggleFavorite(track); }} onClose={closeAudioSheet}/></Suspense>}
    </section></div>}
  </div>;

}

