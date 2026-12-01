import { useCallback, useEffect, useState } from "react";
import { AudioLines, LoaderCircle, Pause, Play, UploadCloud } from "lucide-react";
import { api } from "./api";
import { ijamboAudioEngine, type IjamboAudioStatus } from "./ijamboAudioEngine";

type Track = { id: string; title: string; artist: string; tags: string[]; genre?: string; moods?: string[]; isFeatured?: boolean; featuredOrder?: number; suggestedStart?: number; coverUrl: string; audioUrl: string; duration: number; usageCount: number; active: boolean; deleted: boolean };
function formatDuration(seconds: number) { const value = Math.max(0, Math.floor(seconds || 0)); return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`; }
function fileAsDataUrl(file: File): Promise<string> { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read audio file.")); reader.onerror = () => reject(new Error("Could not read audio file.")); reader.readAsDataURL(file); }); }


export function IjamboAudioAdmin() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [title, setTitle] = useState(""); const [artist, setArtist] = useState(""); const [tags, setTags] = useState("worship, instrumental"); const [genre, setGenre] = useState("Worship"); const [moods, setMoods] = useState("worship, calm"); const [coverUrl, setCoverUrl] = useState("");
  const [isFeatured, setIsFeatured] = useState(false); const [featuredOrder, setFeaturedOrder] = useState("0"); const [suggestedStart, setSuggestedStart] = useState("0");
  const [files, setFiles] = useState<File[]>([]); const [coverFile, setCoverFile] = useState<File | null>(null); const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [previewId, setPreviewId] = useState(""); const [audioStatus, setAudioStatus] = useState<IjamboAudioStatus>({ playing: false, blocked: false, currentTime: 0, url: "" });
  const load = useCallback(async () => { try { const result = await api.adminIjamboAudio(); setTracks(result.tracks || []); setError(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the audio library."); } }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => ijamboAudioEngine.subscribe(setAudioStatus), []);
  useEffect(() => () => ijamboAudioEngine.stop(true), []);

  async function upload(event: React.FormEvent) {
    event.preventDefault(); if (!files.length) { setError("Choose one or more audio files first."); return; }
    if (files.length > 5) { setError("Upload up to five tracks at a time."); return; }
    const oversized = files.find((item) => item.size > 7 * 1024 * 1024);
    if (oversized) { setError(`${oversized.name} is larger than 7 MB.`); return; }
    if (coverFile && coverFile.size > 2 * 1024 * 1024) { setError("Cover art must be 2 MB or smaller."); return; }
    setBusy("upload"); setError(""); setNotice("");
    try {
      const uploaded: Track[] = [];
      let sharedCoverUrl = coverUrl;
      const coverDataUrl = coverFile ? await fileAsDataUrl(coverFile) : undefined;
      for (const file of files) {
        const dataUrl = await fileAsDataUrl(file);
        const filenameTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 120);
        const result = await api.adminUploadIjamboAudio({ filename: file.name, dataUrl, ...(coverDataUrl && !sharedCoverUrl ? { coverDataUrl } : {}), metadata: { title: files.length > 1 ? filenameTitle : title, artist, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean), genre, moods: moods.split(",").map((tag) => tag.trim()).filter(Boolean), isFeatured, featuredOrder: Number(featuredOrder) || 0, suggestedStart: Number(suggestedStart) || 0, coverUrl: sharedCoverUrl, active: true } });
        uploaded.push(result.track);
        if (!sharedCoverUrl && result.track.coverUrl) sharedCoverUrl = result.track.coverUrl;
      }
      setTracks((current) => [...uploaded, ...current]); setTitle(""); setArtist(""); setCoverUrl(""); setCoverFile(null); setFiles([]); setNotice(`${uploaded.length} track${uploaded.length === 1 ? "" : "s"} added to the library.`);
      const input = document.getElementById("ij-audio-file") as HTMLInputElement | null; if (input) input.value = "";
      const coverInput = document.getElementById("ij-audio-cover-file") as HTMLInputElement | null; if (coverInput) coverInput.value = "";
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Audio upload failed."); }
    finally { setBusy(""); }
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
  async function edit(track: Track) {
    const nextTitle = window.prompt("Track title", track.title); if (nextTitle === null) return;
    const nextArtist = window.prompt("Artist or source", track.artist); if (nextArtist === null) return;
    const nextTags = window.prompt("Tags, separated by commas", track.tags.join(", ")); if (nextTags === null) return;
    const nextCover = window.prompt("Cover art URL (HTTPS, optional)", track.coverUrl || ""); if (nextCover === null) return;
    const nextGenre = window.prompt("Genre", track.genre || ""); if (nextGenre === null) return;
    const nextMoods = window.prompt("Mood tags, separated by commas", (track.moods || []).join(", ")); if (nextMoods === null) return;
    const nextStart = window.prompt("Suggested start time in seconds", String(track.suggestedStart || 0)); if (nextStart === null) return;
    const nextFeatured = window.confirm("Show this track in the featured carousel?");
    const nextOrder = window.prompt("Featured order (lower appears first)", String(track.featuredOrder || 0)); if (nextOrder === null) return;
    setBusy(track.id); setError("");
    try { const result = await api.adminUpdateIjamboAudio(track.id, { title: nextTitle.trim(), artist: nextArtist.trim(), tags: nextTags.split(",").map((item) => item.trim()).filter(Boolean), genre: nextGenre.trim(), moods: nextMoods.split(",").map((item) => item.trim()).filter(Boolean), suggestedStart: Math.max(0, Number(nextStart) || 0), isFeatured: nextFeatured, featuredOrder: Math.max(0, Number(nextOrder) || 0), coverUrl: nextCover.trim() }); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, ...result.track } : item)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update track."); }
    finally { setBusy(""); }
  }
  async function remove(track: Track) {
    if (!window.confirm(`Hide and remove “${track.title}” from the library? Existing published posts will keep their audio.`)) return;
    setBusy(track.id); setError("");
    try { await api.adminDeleteIjamboAudio(track.id); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, active: false, deleted: true } : item)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not remove track."); }
    finally { setBusy(""); }
  }

  return <section className="ij-admin-audio">
    <div className="admin-panel-heading"><div><h2>Ijambo music library</h2><p>Only the Super Admin can upload and curate music. Hidden and removed tracks remain playable on existing posts.</p></div></div>
    {error && <div className="inline-error" role="alert">{error}</div>}{notice && <div className="admin-inline-empty" role="status">{notice}</div>}
    <form className="ij-admin-upload" onSubmit={(event) => void upload(event)}>
      <h3>Add a new track</h3>
      <div className="ij-admin-fields"><label>Track title<input value={title} onChange={(event) => setTitle(event.target.value)} required={files.length <= 1} maxLength={120} placeholder="Track title (used for one file)"/></label><label>Artist or source<input value={artist} onChange={(event) => setArtist(event.target.value)} maxLength={120} placeholder="Choir / artist / source"/></label><label>Genre<input value={genre} onChange={(event) => setGenre(event.target.value)} maxLength={40} placeholder="Worship, gospel, instrumental"/></label><label>Mood tags<input value={moods} onChange={(event) => setMoods(event.target.value)} placeholder="worship, praise, joyful, calm"/></label><label>Additional tags<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="choir, prayer, instrumental"/></label><label>Suggested start (seconds)<input type="number" min="0" step="1" value={suggestedStart} onChange={(event) => setSuggestedStart(event.target.value)}/></label><label>Featured order<input type="number" min="0" step="1" value={featuredOrder} onChange={(event) => setFeaturedOrder(event.target.value)}/></label><label>Cover art URL (optional)<input type="url" value={coverUrl} onChange={(event) => { setCoverUrl(event.target.value); if (event.target.value) setCoverFile(null); }} placeholder="https://…"/></label><label>Or upload cover art (JPEG, PNG, WebP · max 2 MB)<input id="ij-audio-cover-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { setCoverFile(event.target.files?.[0] || null); if (event.target.files?.[0]) setCoverUrl(""); }}/></label></div>
      <label className="ij-admin-featured"><input type="checkbox" checked={isFeatured} onChange={(event) => setIsFeatured(event.target.checked)}/> Add tracks to the featured carousel</label>
      <label className="ij-admin-file" htmlFor="ij-audio-file"><UploadCloud size={18}/><span>{files.length ? `${files.length} file(s): ${files.map((item) => item.name).join(", ")}` : "Choose up to five MP3, M4A, WAV or OGG files (max 7 MB each)"}</span><input id="ij-audio-file" type="file" multiple accept=".mp3,.m4a,.wav,.ogg,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/ogg" onChange={(event) => setFiles(Array.from(event.target.files || []).slice(0, 5))}/></label>
      <button className="button button-primary" type="submit" disabled={busy === "upload" || !files.length || (files.length === 1 && !title.trim())}>{busy === "upload" ? <><LoaderCircle size={16} className="spin"/> Uploading…</> : <><UploadCloud size={16}/> {files.length > 1 ? `Upload ${files.length} tracks` : "Upload track"}</>}</button>
    </form>
    <div className="ij-admin-track-list"><div className="admin-panel-heading"><div><h3>Library tracks</h3><p>Usage counts reflect currently published posts using each track.</p></div><button type="button" className="admin-action-button" onClick={() => void load()}>Refresh</button></div>
      {tracks.length === 0 ? <div className="admin-inline-empty">No audio tracks have been added yet.</div> : tracks.map((track) => <article className="ij-admin-track" key={track.id}><button className="ij-admin-track-play" type="button" aria-label={previewId === track.id ? "Pause preview" : "Preview track"} onClick={() => togglePreview(track)}>{previewId === track.id && audioStatus.playing ? <Pause size={16}/> : <Play size={16}/>}</button>{track.coverUrl ? <img src={track.coverUrl} alt=""/> : <span className="ij-admin-cover"><AudioLines size={18}/></span>}<div className="ij-admin-track-main"><b>{track.title}</b><span>{track.artist || "Unknown artist"} · {formatDuration(track.duration)} · {track.usageCount} uses</span><small>{[track.genre, ...(track.moods || []), ...track.tags].filter(Boolean).join(" · ") || "No tags"} {track.isFeatured ? "· Featured" : ""} {track.deleted ? "· Removed" : track.active ? "· Active" : "· Hidden"}</small></div><div className="ij-admin-track-actions"><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void edit(track)}>Edit</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void toggleActive(track)}>{track.active ? "Hide" : "Show"}</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void remove(track)}>Delete</button></div></article>)}
    </div>
  </section>;
}
