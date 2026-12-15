import { useCallback, useEffect, useRef, useState } from "react";
import { useRoomContext } from "@livekit/components-react";
import { RoomEvent } from "livekit-client";
import { BookOpen, LoaderCircle, Music, Pencil, Plus, Send, X } from "lucide-react";
import { api } from "./api";
import type { Meeting } from "./types";
import { useBackClose } from "./backClose";

type Verse = { id: string; reference: string; text: string; kind?: "bible" | "song"; createdBy?: string; createdByName?: string; createdAt?: string };
type DisplayKind = "bible" | "song";
type Presenter = { userId: string; email: string; displayName: string };
type BibleState = { verses: Verse[]; songs: Verse[]; presenters: Presenter[]; activeVerse: Verse | null; isHost: boolean; isPresenter: boolean };
const emptyBible: BibleState = { verses: [], songs: [], presenters: [], activeVerse: null, isHost: false, isPresenter: false };

function broadcastVerse(room: ReturnType<typeof useRoomContext>, verse: Verse | null) {
  try {
    const payload = new TextEncoder().encode(JSON.stringify({ type: "meet:bible-verse", activeVerse: verse }));
    void room.localParticipant.publishData(payload, { reliable: true }).catch(() => undefined);
  } catch { /* The API remains the source of truth; clients refresh on resume. */ }
}

export function BibleVersePreparation({ meeting, canManage }: { meeting: Meeting; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  useBackClose(open, () => setOpen(false));
  const [state, setState] = useState<BibleState>(emptyBible);
  const [reference, setReference] = useState("");
  const [text, setText] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<DisplayKind>("bible");
  const isSong = mode === "song";
  const items = isSong ? state.songs : state.verses;

  const load = useCallback(async () => {
    const result = await api.bibleVerses(meeting.slug);
    setState({ ...emptyBible, ...result, songs: result.songs || [] });
  }, [meeting.slug]);
  useEffect(() => { if (canManage) void load().catch(() => undefined); }, [canManage, load]);

  async function saveVerses(next: Verse[]) {
    setBusy(true); setError("");
    try {
      const payload = next.map(({ reference: ref, text: verseText }) => ({ reference: ref, text: verseText }));
      const result = await (isSong ? api.saveBibleVerses(meeting.slug, [], payload) : api.saveBibleVerses(meeting.slug, payload));
      setState((current) => ({ ...current, verses: result.verses || [], songs: result.songs || [], activeVerse: result.activeVerse || null }));
      setReference(""); setText("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the prepared verses."); }
    finally { setBusy(false); }
  }
  async function setPermission(allowed: boolean, targetEmail = email) {
    setBusy(true); setError("");
    try {
      const result = await api.setBiblePresenter(meeting.slug, targetEmail, allowed);
      setState((current) => ({ ...current, presenters: result.presenters || [] }));
      setEmail("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update presenter permission."); }
    finally { setBusy(false); }
  }

  if (!canManage) return null;
  return <section className="bible-preparation-card">
    <div className="bible-preparation-heading"><span className="bible-icon"><BookOpen size={19}/></span><div><b>Prepare Bible verses</b><small>Add scripture before the prayer begins and authorize a preacher to display it.</small></div><button type="button" className="button button-soft button-small" onClick={() => setOpen(true)}>Manage</button></div>
    {state.verses.length + state.songs.length > 0 ? <p className="bible-preparation-count">{state.verses.length} prepared verse{state.verses.length === 1 ? "" : "s"} · {state.songs.length} song{state.songs.length === 1 ? "" : "s"} · {state.presenters.length} authorized presenter{state.presenters.length === 1 ? "" : "s"}</p> : <p className="bible-preparation-count">No verses prepared yet.</p>}
    {open && <div className="messages-modal-backdrop bible-tools-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}><section className="messages-modal bible-tools-modal" role="dialog" aria-modal="true" aria-label="Prepare Bible verses">
      <header className="messages-modal-header"><div className="meeting-panel-heading"><b>Prepare Bible verses</b><small>{meeting.title}</small></div><button type="button" className="room-icon-button" onClick={() => setOpen(false)} aria-label="Close Bible verse preparation"><X size={18}/></button></header>
      <div className="bible-tools-body">
        <div className="bible-mode-toggle" role="tablist" aria-label="Choose what to prepare"><button type="button" role="tab" aria-selected={!isSong} className={!isSong ? "is-active" : ""} onClick={() => setMode("bible")}><BookOpen size={14}/> Bible verses</button><button type="button" role="tab" aria-selected={isSong} className={isSong ? "is-active is-song" : ""} onClick={() => setMode("song")}><Music size={14}/> Gospel songs</button></div>
        <div className="bible-prepared-list">{items.map((verse) => <article className="bible-prepared-item" key={verse.id}><b>{verse.reference}</b><p>{verse.text}</p><button type="button" className="text-action" disabled={busy} onClick={() => void saveVerses(items.filter((item) => item.id !== verse.id))}>Remove</button></article>)}{items.length === 0 && <p className="bible-empty">{isSong ? "Prepare gospel songs here before the prayer starts." : "Prepare scriptures here before the prayer starts."}</p>}</div>
        <form className="bible-add-form" onSubmit={(event) => { event.preventDefault(); if (!reference.trim() || !text.trim()) return; void saveVerses([...items, { id: crypto.randomUUID(), reference: reference.trim(), text: text.trim() }]); }}>
          <label>{isSong ? "Song title" : "Scripture reference"}<input value={reference} onChange={(event) => setReference(event.target.value)} placeholder={isSong ? "e.g. Amazing Grace" : "e.g. Psalm 23:1–4"} maxLength={120}/></label>
          <label>{isSong ? "Song lyrics" : "Verse text"}<textarea value={text} onChange={(event) => setText(event.target.value)} placeholder={isSong ? "Enter the song lyrics…" : "Enter the scripture text…"} rows={isSong ? 5 : 3} maxLength={4000}/></label>
          <button type="submit" className="button button-primary button-full" disabled={busy || !reference.trim() || !text.trim()}>{busy ? <LoaderCircle size={16} className="spin"/> : <Plus size={16}/>} {isSong ? "Add prepared song" : "Add prepared verse"}</button>
        </form>
        <div className="bible-presenters"><b>Authorize a preacher</b><p>Enter the email address of a registered account. That person can choose when to display a prepared verse or song during the live prayer.</p><form onSubmit={(event) => { event.preventDefault(); if (email.trim()) void setPermission(true); }}><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="preacher@example.com"/><button type="submit" className="button button-soft" disabled={busy || !email.trim()}>Allow</button></form>{state.presenters.map((person) => <div className="bible-presenter-row" key={person.userId}><span><b>{person.displayName}</b><small>{person.email}</small></span><button type="button" className="text-action" disabled={busy} onClick={() => void setPermission(false, person.email)}>Remove</button></div>)}</div>
        {error && <div className="inline-error" role="alert">{error}</div>}
      </div>
    </section></div>}
  </section>;
}

export function BibleVerseLiveTools({ slug, role, canAdmin = false, onActive, onCanPresent }: { slug: string; role: "host" | "participant"; canAdmin?: boolean; onActive?: (verse: Verse | null) => void; onCanPresent?: (allowed: boolean) => void }) {
  const room = useRoomContext();
  const [state, setState] = useState<BibleState>(emptyBible);
  const [open, setOpen] = useState(false);
  useBackClose(open, () => setOpen(false));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [instantRef, setInstantRef] = useState("");
  const [instantText, setInstantText] = useState("");
  const [mode, setMode] = useState<DisplayKind>("bible");
  // The id of the prepared (or instant) item the editor is bound to. While it is the one on screen, every change is pushed live.
  const [boundId, setBoundId] = useState<string | null>(null);
  const lastPushed = useRef("");
  const isSong = mode === "song";
  const items = isSong ? state.songs : state.verses;
  const canPresent = role === "host" || canAdmin || state.isPresenter;

  const load = useCallback(async () => {
    const result = await api.bibleVerses(slug);
    setState((current) => ({ ...current, ...result, songs: result.songs || [], presenters: result.presenters || current.presenters }));
    return result;
  }, [slug]);

  useEffect(() => { onCanPresent?.(canPresent); }, [canPresent, onCanPresent]);
  useEffect(() => { onActive?.(state.activeVerse); }, [state.activeVerse, onActive]);

  useEffect(() => {
    let alive = true;
    const refresh = () => { if (alive && document.visibilityState === "visible") void load().catch(() => undefined); };
    void load().catch(() => undefined);
    const onData = (payload: Uint8Array) => {
      try {
        const message = JSON.parse(new TextDecoder().decode(payload)) as { type?: string; activeVerse?: Verse | null };
        if (message.type === "meet:bible-verse") setState((current) => ({ ...current, activeVerse: message.activeVerse || null }));
      } catch { /* Ignore unrelated LiveKit data packets. */ }
    };
    room.on(RoomEvent.DataReceived, onData);
    document.addEventListener("visibilitychange", refresh);
    const safety = window.setInterval(refresh, 30_000);
    return () => { alive = false; room.off(RoomEvent.DataReceived, onData); document.removeEventListener("visibilitychange", refresh); window.clearInterval(safety); };
  }, [load, room]);

  async function display(verseId: string | null, custom?: { id?: string; reference: string; text: string }, kind: DisplayKind = mode, keepOpen = false) {
    setBusy(true); setError("");
    try {
      const result = await api.displayBibleVerse(slug, verseId, custom, kind);
      const shown = result.activeVerse ? { ...result.activeVerse, kind } : null;
      setState((current) => ({ ...current, activeVerse: shown, ...(custom?.id ? { [kind === "song" ? "songs" : "verses"]: (kind === "song" ? current.songs : current.verses).map((item) => item.id === custom.id ? { ...item, reference: shown?.reference || item.reference, text: shown?.text || item.text } : item) } : {}) }));
      broadcastVerse(room, shown);
      if (shown) { setBoundId(shown.id); lastPushed.current = `${custom?.reference ?? shown.reference}|${custom?.text ?? shown.text}`; } else setBoundId(null);
      if (!keepOpen) setOpen(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : kind === "song" ? "Could not display the song." : "Could not display the Bible verse."); }
    finally { setBusy(false); }
  }

  // Put what is on screen into the editor so the presenter can change it and see the change appear for everyone.
  function bindActive(verse: Verse | null) {
    if (!verse) { setBoundId(null); setInstantRef(""); setInstantText(""); lastPushed.current = ""; return; }
    const kind: DisplayKind = verse.kind === "song" ? "song" : "bible";
    setMode(kind); setBoundId(verse.id); setInstantRef(verse.reference || ""); setInstantText(verse.text || "");
    lastPushed.current = `${verse.reference || ""}|${verse.text || ""}`;
  }
  function switchMode(next: DisplayKind) {
    if (next === mode) return;
    setMode(next); setError("");
    if (state.activeVerse && (state.activeVerse.kind === "song" ? "song" : "bible") === next) bindActive(state.activeVerse);
    else { setBoundId(null); setInstantRef(""); setInstantText(""); lastPushed.current = ""; }
  }
  function editItem(item: Verse) {
    setBoundId(item.id); setInstantRef(item.reference); setInstantText(item.text); setError("");
    lastPushed.current = state.activeVerse?.id === item.id ? `${item.reference}|${item.text}` : "";
  }

  // Live editing: while the item on screen is the one being edited, changes reach everyone's display a moment after typing stops.
  const liveEditing = open && Boolean(state.activeVerse) && boundId === state.activeVerse?.id && (state.activeVerse?.kind === "song" ? "song" : "bible") === mode;
  useEffect(() => {
    if (!liveEditing || !instantText.trim()) return;
    const key = `${instantRef.trim()}|${instantText.trim()}`;
    if (key === lastPushed.current.trim()) return;
    const timer = window.setTimeout(() => {
      lastPushed.current = key;
      void displayRef.current(null, { id: state.activeVerse && state.activeVerse.id !== "__custom" ? state.activeVerse.id : undefined, reference: instantRef.trim(), text: instantText.trim() }, mode, true);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [instantRef, instantText, liveEditing, mode, state.activeVerse]);

  const displayRef = useRef(display);
  displayRef.current = display;
  const bindRef = useRef(bindActive);
  bindRef.current = bindActive;
  const activeKindRef = useRef<DisplayKind>("bible");
  activeKindRef.current = state.activeVerse?.kind === "song" ? "song" : "bible";
  useEffect(() => {
    const openTools = () => { setError(""); setOpen(true); void load().then((result) => bindRef.current(result.activeVerse || null)).catch(() => undefined); };
    const hide = () => { void displayRef.current(null, undefined, activeKindRef.current); };
    window.addEventListener("meet:bible-open", openTools);
    window.addEventListener("meet:bible-hide", hide);
    return () => { window.removeEventListener("meet:bible-open", openTools); window.removeEventListener("meet:bible-hide", hide); };
  }, [load]);

  if (!canPresent || !open) return null;
  const activeIsMode = Boolean(state.activeVerse) && (state.activeVerse?.kind === "song" ? "song" : "bible") === mode;
  return <div className="messages-modal-backdrop bible-tools-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}><section className={`messages-modal bible-tools-modal ${isSong ? "is-song" : ""}`} role="dialog" aria-modal="true" aria-label={isSong ? "Display a gospel song" : "Display a Bible verse"}><header className="messages-modal-header"><div className="meeting-panel-heading"><b>{isSong ? "Gospel song" : "Bible verse"}</b><small>{isSong ? "Display lyrics to everyone" : "Display scripture to everyone"}</small></div><button type="button" className="room-icon-button" onClick={() => setOpen(false)} aria-label="Close"><X size={18}/></button></header><div className="bible-tools-body">
    <div className="bible-mode-toggle" role="tablist" aria-label="Choose what to display"><button type="button" role="tab" aria-selected={!isSong} className={!isSong ? "is-active" : ""} onClick={() => switchMode("bible")}><BookOpen size={14}/> Bible verse</button><button type="button" role="tab" aria-selected={isSong} className={isSong ? "is-active is-song" : ""} onClick={() => switchMode("song")}><Music size={14}/> Gospel song</button></div>
    <form className="bible-add-form" onSubmit={(event) => { event.preventDefault(); if (!instantText.trim()) return; void display(null, { id: boundId && boundId !== "__custom" ? boundId : undefined, reference: instantRef.trim(), text: instantText.trim() }, mode); }}>
      {liveEditing && <p className="bible-live-note"><span className="bible-live-dot" aria-hidden="true"/> Live: changes you make here update the display for everyone.</p>}
      <label>{isSong ? "Song title" : "Scripture reference"}<input value={instantRef} onChange={(event) => setInstantRef(event.target.value)} placeholder={isSong ? "e.g. Amazing Grace" : "e.g. John 3:16"} maxLength={120}/></label>
      <label>{isSong ? "Song lyrics" : "Verse text"}<textarea value={instantText} onChange={(event) => setInstantText(event.target.value)} placeholder={isSong ? "Write the lyrics to display now…" : "Write the verse to display now…"} rows={isSong ? 6 : 3} maxLength={4000}/></label>
      <button type="submit" className="button button-primary button-full" disabled={busy || !instantText.trim()}>{busy ? <LoaderCircle size={16} className="spin"/> : <Send size={15}/>} {liveEditing ? "Update display now" : "Display to everyone now"}</button>
    </form>
    {items.length > 0 && <div className="bible-prepared-list"><b>{isSong ? "Prepared songs" : "Prepared verses"}</b>{items.map((verse) => <article className={`bible-prepared-item ${state.activeVerse?.id === verse.id && activeIsMode ? "is-live" : ""}`} key={verse.id}><b>{verse.reference}</b><p>{verse.text}</p><div className="bible-prepared-actions"><button type="button" className="button button-soft button-small" disabled={busy} onClick={() => void display(verse.id, undefined, mode)}><Send size={14}/> Display to everyone</button><button type="button" className="button button-soft button-small" disabled={busy} onClick={() => editItem(verse)}><Pencil size={13}/> Edit</button></div></article>)}</div>}
    {state.activeVerse && <button type="button" className="button button-soft button-full" disabled={busy} onClick={() => void display(null, undefined, state.activeVerse?.kind === "song" ? "song" : "bible")}>{state.activeVerse.kind === "song" ? "Hide displayed song" : "Hide displayed verse"}</button>}
    {error && <div className="inline-error" role="alert">{error}</div>}
  </div></section></div>;
}

export function BibleVerseStage({ verse, canClose }: { verse: Verse; canClose: boolean }) {
  const song = verse.kind === "song";
  const long = verse.text.length > (song ? 320 : 220);
  // Keyed by the item (not its text) so live edits update in place without replaying the entrance animation.
  return <section className={`bible-stage ${song ? "bible-stage-song" : ""}`} key={`${verse.kind || "bible"}-${verse.id}`} role="status" aria-live="polite">
    <div className="bible-stage-glow" aria-hidden="true"/>
    <div className="bible-stage-inner">
      <span className="bible-stage-kicker">{song ? <Music size={16}/> : <BookOpen size={16}/>} {song ? "Gospel song" : "Scripture"}</span>
      {verse.reference && <h2 className="bible-stage-ref">{verse.reference}</h2>}
      <span className="bible-stage-rule" aria-hidden="true"/>
      <p className={`bible-stage-text ${long ? "bible-stage-text-long" : ""}`}>{verse.text}</p>
    </div>
    {canClose && <button type="button" className="bible-stage-close" onClick={() => window.dispatchEvent(new Event("meet:bible-hide"))} aria-label={song ? "Close gospel song" : "Close Bible verse"}><X size={13}/><span>Close</span></button>}
  </section>;
}
