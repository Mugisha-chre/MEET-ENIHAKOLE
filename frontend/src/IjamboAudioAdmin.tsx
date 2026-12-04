import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AudioLines, LoaderCircle, Pause, Play, UploadCloud, X } from "lucide-react";
import { api } from "./api";
import { ijamboAudioEngine, type IjamboAudioStatus } from "./ijamboAudioEngine";
import { askConfirm } from "./dialogs";
import { useBackClose } from "./backClose";

type Track = { id: string; title: string; artist: string; tags: string[]; genre?: string; moods?: string[]; isFeatured?: boolean; featuredOrder?: number; suggestedStart?: number; coverUrl: string; audioUrl: string; duration: number; usageCount: number; active: boolean; deleted: boolean };
function formatDuration(seconds: number) { const value = Math.max(0, Math.floor(seconds || 0)); return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`; }
function fileAsDataUrl(file: File): Promise<string> { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read audio file.")); reader.onerror = () => reject(new Error("Could not read audio file.")); reader.readAsDataURL(file); }); }


const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
type UploadSignature = Awaited<ReturnType<typeof api.adminIjamboUploadSignature>>;
/** Sends one slice of the file to Cloudinary. Retries a few times so a flaky phone connection never restarts the whole file. */
function sendChunk(signature: UploadSignature, file: File, start: number, end: number, uniqueId: string, onProgress: (loaded: number) => void): Promise<{ public_id?: string; error?: { message?: string } }> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const run = () => {
      attempt += 1;
      const form = new FormData();
      form.append("file", file.slice(start, end), file.name);
      form.append("api_key", signature.apiKey); form.append("timestamp", String(signature.timestamp)); form.append("folder", signature.folder); form.append("signature", signature.signature);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", signature.uploadUrl);
      xhr.setRequestHeader("X-Unique-Upload-Id", uniqueId);
      xhr.setRequestHeader("Content-Range", `bytes ${start}-${end - 1}/${file.size}`);
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded); };
      xhr.onload = () => {
        let body: { public_id?: string; error?: { message?: string } } = {};
        try { body = JSON.parse(xhr.responseText || "{}"); } catch { /* handled by status */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else if (xhr.status >= 500 && attempt < 4) window.setTimeout(run, 800 * attempt);
        else reject(new Error(body.error?.message || `Upload failed (${xhr.status}).`));
      };
      xhr.onerror = () => { if (attempt < 4) window.setTimeout(run, 800 * attempt); else reject(new Error("The connection dropped during the upload. Please try again.")); };
      xhr.send(form);
    };
    run();
  });
}
/** Uploads the untouched original file straight to Cloudinary (no size limit, no compression) and returns its stored id. */
async function uploadOriginalAudio(file: File, onProgress: (fraction: number) => void): Promise<string> {
  const signature = await api.adminIjamboUploadSignature();
  const uniqueId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  let sent = 0; let last: { public_id?: string } = {};
  const chunk = file.size > UPLOAD_CHUNK_BYTES ? UPLOAD_CHUNK_BYTES : file.size;
  for (let start = 0; start < file.size; start += chunk) {
    const end = Math.min(file.size, start + chunk);
    last = await sendChunk(signature, file, start, end, uniqueId, (loaded) => onProgress(Math.min(1, (sent + loaded) / file.size)));
    sent += end - start; onProgress(Math.min(1, sent / file.size));
  }
  if (!last.public_id) throw new Error("The upload finished but the audio could not be located. Please try again.");
  return last.public_id;
}

export function IjamboAudioAdmin() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [title, setTitle] = useState(""); const [artist, setArtist] = useState(""); const [tags, setTags] = useState("worship, instrumental"); const [genre, setGenre] = useState("Worship"); const [moods, setMoods] = useState("worship, calm"); const [coverUrl, setCoverUrl] = useState("");
  const [isFeatured, setIsFeatured] = useState(false); const [featuredOrder, setFeaturedOrder] = useState("0"); const [suggestedStart, setSuggestedStart] = useState("0");
  const [files, setFiles] = useState<File[]>([]); const [coverFile, setCoverFile] = useState<File | null>(null); const [busy, setBusy] = useState(""); const [progress, setProgress] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{ track: Track; title: string; artist: string; tags: string; coverUrl: string; genre: string; moods: string; start: string; featured: boolean; order: string } | null>(null);
  useBackClose(Boolean(editing), () => { if (!busy || busy !== editing?.track.id) setEditing(null); });
  const [previewId, setPreviewId] = useState(""); const [audioStatus, setAudioStatus] = useState<IjamboAudioStatus>({ playing: false, blocked: false, currentTime: 0, url: "" });
  const load = useCallback(async () => { try { const result = await api.adminIjamboAudio(); setTracks(result.tracks || []); setError(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the audio library."); } }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => ijamboAudioEngine.subscribe(setAudioStatus), []);
  useEffect(() => () => ijamboAudioEngine.stop(true), []);

  async function upload(event: React.FormEvent) {
    event.preventDefault(); if (!files.length) { setError("Choose one or more audio files first."); return; }
    if (files.length > 5) { setError("Upload up to five tracks at a time."); return; }
    if (coverFile && coverFile.size > 2 * 1024 * 1024) { setError("Cover art must be 2 MB or smaller."); return; }
    setBusy("upload"); setError(""); setNotice("");
    try {
      const uploaded: Track[] = [];
      let sharedCoverUrl = coverUrl;
      const coverDataUrl = coverFile ? await fileAsDataUrl(coverFile) : undefined;
      for (const [fileIndex, file] of files.entries()) {
        const label = files.length > 1 ? `File ${fileIndex + 1} of ${files.length}: ` : "";
        setProgress(`${label}0%`);
        const publicId = await uploadOriginalAudio(file, (fraction) => setProgress(`${label}${Math.round(fraction * 100)}%`));
        setProgress(`${label}Finishing…`);
        const filenameTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 120);
        const result = await api.adminFinalizeIjamboAudio({ filename: file.name, publicId, ...(coverDataUrl && !sharedCoverUrl ? { coverDataUrl } : {}), metadata: { title: files.length > 1 ? filenameTitle : title, artist, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean), genre, moods: moods.split(",").map((tag) => tag.trim()).filter(Boolean), isFeatured, featuredOrder: Number(featuredOrder) || 0, suggestedStart: Number(suggestedStart) || 0, coverUrl: sharedCoverUrl, active: true } });
        uploaded.push(result.track);
        if (!sharedCoverUrl && result.track.coverUrl) sharedCoverUrl = result.track.coverUrl;
      }
      setTracks((current) => [...uploaded, ...current]); setTitle(""); setArtist(""); setCoverUrl(""); setCoverFile(null); setFiles([]); setNotice(`${uploaded.length} track${uploaded.length === 1 ? "" : "s"} added to the library.`);
      const input = document.getElementById("ij-audio-file") as HTMLInputElement | null; if (input) input.value = "";
      const coverInput = document.getElementById("ij-audio-cover-file") as HTMLInputElement | null; if (coverInput) coverInput.value = "";
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Audio upload failed."); }
    finally { setBusy(""); setProgress(""); }
  }
  function togglePreview(track: Track) {
    if (previewId === track.id && audioStatus.playing) { ijamboAudioEngine.pause(); return; }
    setPreviewId(track.id);
    const start = Math.max(0, Math.min(track.suggestedStart || 0, Math.max(0, track.duration - 5)));
    void ijamboAudioEngine.play(track.audioUrl, start, Math.min(track.duration, start + 30), { loop: true });
  }

  async function toggleActive(track: Track) {
    setBusy(track.id); setError("");
    try { const result = await api.adminUpdateIjamboAudio(track.id, { active: !track.active }); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, ...result.track } : item)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update track."); }
    finally { setBusy(""); }
  }
  function edit(track: Track) {
    setEditing({ track, title: track.title, artist: track.artist || "", tags: track.tags.join(", "), coverUrl: track.coverUrl || "", genre: track.genre || "", moods: (track.moods || []).join(", "), start: String(track.suggestedStart || 0), featured: Boolean(track.isFeatured), order: String(track.featuredOrder || 0) });
  }
  async function saveEdit() {
    if (!editing) return;
    const { track } = editing;
    if (!editing.title.trim()) { setError("Track title is required."); return; }
    setBusy(track.id); setError("");
    try { const result = await api.adminUpdateIjamboAudio(track.id, { title: editing.title.trim(), artist: editing.artist.trim(), tags: editing.tags.split(",").map((item) => item.trim()).filter(Boolean), genre: editing.genre.trim(), moods: editing.moods.split(",").map((item) => item.trim()).filter(Boolean), suggestedStart: Math.max(0, Number(editing.start) || 0), isFeatured: editing.featured, featuredOrder: Math.max(0, Number(editing.order) || 0), coverUrl: editing.coverUrl.trim() }); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, ...result.track } : item)); setEditing(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update track."); }
    finally { setBusy(""); }
  }
  async function remove(track: Track) {
    if (!(await askConfirm(`Hide and remove “${track.title}” from the library? Existing published posts will keep their audio.`, { title: "Remove this track?", confirmLabel: "Yes, remove", cancelLabel: "Cancel", tone: "danger" }))) return;
    setBusy(track.id); setError("");
    try { await api.adminDeleteIjamboAudio(track.id); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, active: false, deleted: true } : item)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not remove track."); }
    finally { setBusy(""); }
  }

  return <section className="ij-admin-audio">
    {editing && createPortal(<div className="modal-backdrop confirm-prompt-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && busy !== editing.track.id) setEditing(null); }}><section className="modal-panel modal-panel-wide ij-edit-track-sheet" role="dialog" aria-modal="true" aria-label="Edit music track">
      <header className="ij-edit-track-head"><h3>Edit track</h3><button type="button" className="icon-button" onClick={() => setEditing(null)} aria-label="Close"><X size={18}/></button></header>
      <div className="ij-admin-fields"><label>Track title<input value={editing.title} maxLength={120} onChange={(event) => setEditing({ ...editing, title: event.target.value })}/></label><label>Artist or source<input value={editing.artist} maxLength={120} onChange={(event) => setEditing({ ...editing, artist: event.target.value })}/></label><label>Genre<input value={editing.genre} maxLength={40} onChange={(event) => setEditing({ ...editing, genre: event.target.value })}/></label><label>Mood tags (comma separated)<input value={editing.moods} onChange={(event) => setEditing({ ...editing, moods: event.target.value })}/></label><label>Tags (comma separated)<input value={editing.tags} onChange={(event) => setEditing({ ...editing, tags: event.target.value })}/></label><label>Suggested start (seconds)<input type="number" min="0" step="1" value={editing.start} onChange={(event) => setEditing({ ...editing, start: event.target.value })}/></label><label>Featured order<input type="number" min="0" step="1" value={editing.order} onChange={(event) => setEditing({ ...editing, order: event.target.value })}/></label><label>Cover art URL (HTTPS, optional)<input type="url" value={editing.coverUrl} onChange={(event) => setEditing({ ...editing, coverUrl: event.target.value })} placeholder="https://…"/></label></div>
      <label className="ij-admin-featured"><input type="checkbox" checked={editing.featured} onChange={(event) => setEditing({ ...editing, featured: event.target.checked })}/> Show in the featured carousel</label>
      <div className="confirm-end-actions"><button type="button" className="button button-soft" onClick={() => setEditing(null)}>Cancel</button><button type="button" className="button button-primary" disabled={busy === editing.track.id} onClick={() => void saveEdit()}>{busy === editing.track.id ? <><LoaderCircle size={16} className="spin"/> Saving…</> : "Save changes"}</button></div>
    </section></div>, document.body)}
    <div className="admin-panel-heading"><div><h2>Ijambo music library</h2><p>Only the Super Admin can upload and curate music. Hidden and removed tracks remain playable on existing posts.</p></div></div>
    {error && <div className="inline-error" role="alert">{error}</div>}{notice && <div className="admin-inline-empty" role="status">{notice}</div>}
    <form className="ij-admin-upload" onSubmit={(event) => void upload(event)}>
      <h3>Add a new track</h3>
      <div className="ij-admin-fields"><label>Track title<input value={title} onChange={(event) => setTitle(event.target.value)} required={files.length <= 1} maxLength={120} placeholder="Track title (used for one file)"/></label><label>Artist or source<input value={artist} onChange={(event) => setArtist(event.target.value)} maxLength={120} placeholder="Choir / artist / source"/></label><label>Genre<input value={genre} onChange={(event) => setGenre(event.target.value)} maxLength={40} placeholder="Worship, gospel, instrumental"/></label><label>Mood tags<input value={moods} onChange={(event) => setMoods(event.target.value)} placeholder="worship, praise, joyful, calm"/></label><label>Additional tags<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="choir, prayer, instrumental"/></label><label>Suggested start (seconds)<input type="number" min="0" step="1" value={suggestedStart} onChange={(event) => setSuggestedStart(event.target.value)}/></label><label>Featured order<input type="number" min="0" step="1" value={featuredOrder} onChange={(event) => setFeaturedOrder(event.target.value)}/></label><label>Cover art URL (optional)<input type="url" value={coverUrl} onChange={(event) => { setCoverUrl(event.target.value); if (event.target.value) setCoverFile(null); }} placeholder="https://…"/></label><label>Or upload cover art (JPEG, PNG, WebP · max 2 MB)<input id="ij-audio-cover-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { setCoverFile(event.target.files?.[0] || null); if (event.target.files?.[0]) setCoverUrl(""); }}/></label></div>
      <label className="ij-admin-featured"><input type="checkbox" checked={isFeatured} onChange={(event) => setIsFeatured(event.target.checked)}/> Add tracks to the featured carousel</label>
      <label className="ij-admin-file" htmlFor="ij-audio-file"><UploadCloud size={18}/><span>{files.length ? `${files.length} file(s): ${files.map((item) => item.name).join(", ")}` : "Choose up to five MP3, M4A, WAV or OGG files (any size, original quality kept)"}</span><input id="ij-audio-file" type="file" multiple accept=".mp3,.m4a,.wav,.ogg,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/ogg" onChange={(event) => setFiles(Array.from(event.target.files || []).slice(0, 5))}/></label>
      <button className="button button-primary" type="submit" disabled={busy === "upload" || !files.length || (files.length === 1 && !title.trim())}>{busy === "upload" ? <><LoaderCircle size={16} className="spin"/> Uploading{progress ? ` ${progress}` : "…"}</> : <><UploadCloud size={16}/> {files.length > 1 ? `Upload ${files.length} tracks` : "Upload track"}</>}</button>
    </form>
    <div className="ij-admin-track-list"><div className="admin-panel-heading"><div><h3>Library tracks</h3><p>Usage counts reflect currently published posts using each track.</p></div><button type="button" className="admin-action-button" onClick={() => void load()}>Refresh</button></div>
      {tracks.length === 0 ? <div className="admin-inline-empty">No audio tracks have been added yet.</div> : tracks.map((track) => <article className="ij-admin-track" key={track.id}><button className="ij-admin-track-play" type="button" aria-label={previewId === track.id ? "Pause preview" : "Preview track"} onClick={() => togglePreview(track)}>{previewId === track.id && audioStatus.playing ? <Pause size={16}/> : <Play size={16}/>}</button>{track.coverUrl ? <img src={track.coverUrl} alt=""/> : <span className="ij-admin-cover"><AudioLines size={18}/></span>}<div className="ij-admin-track-main"><b>{track.title}</b><span>{track.artist || "Unknown artist"} · {formatDuration(track.duration)} · {track.usageCount} uses</span><small>{[track.genre, ...(track.moods || []), ...track.tags].filter(Boolean).join(" · ") || "No tags"} {track.isFeatured ? "· Featured" : ""} {track.deleted ? "· Removed" : track.active ? "· Active" : "· Hidden"}</small></div><div className="ij-admin-track-actions"><button type="button" disabled={busy === track.id || track.deleted} onClick={() => edit(track)}>Edit</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void toggleActive(track)}>{track.active ? "Hide" : "Show"}</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void remove(track)}>Delete</button></div></article>)}
    </div>
  </section>;
}
