import { useCallback, useEffect, useState } from "react";
import { AudioLines, LoaderCircle, Pause, Play, UploadCloud } from "lucide-react";
import { api } from "./api";

type Track = { id: string; title: string; artist: string; tags: string[]; coverUrl: string; audioUrl: string; duration: number; usageCount: number; active: boolean; deleted: boolean };
function formatDuration(seconds: number) { const value = Math.max(0, Math.floor(seconds || 0)); return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`; }
function fileAsDataUrl(file: File): Promise<string> { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read audio file.")); reader.onerror = () => reject(new Error("Could not read audio file.")); reader.readAsDataURL(file); }); }
async function waveformFor(file: File): Promise<number[]> {
  const Context = window.AudioContext || (window as any).webkitAudioContext;
  if (!Context) return [];
  const context: AudioContext = new Context();
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const channel = buffer.getChannelData(0);
    const bins = 180; const step = Math.max(1, Math.floor(channel.length / bins));
    const peaks: number[] = [];
    for (let index = 0; index < bins; index += 1) {
      let peak = 0; const start = index * step; const end = Math.min(channel.length, start + step);
      for (let cursor = start; cursor < end; cursor += 1) peak = Math.max(peak, Math.abs(channel[cursor] || 0));
      peaks.push(Math.round(peak * 1000) / 1000);
    }
    return peaks;
  } catch { return []; }
  finally { await context.close().catch(() => undefined); }
}

export function IjamboAudioAdmin() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [title, setTitle] = useState(""); const [artist, setArtist] = useState(""); const [tags, setTags] = useState("worship, instrumental"); const [coverUrl, setCoverUrl] = useState("");
  const [file, setFile] = useState<File | null>(null); const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [previewId, setPreviewId] = useState("");
  const load = useCallback(async () => { try { const result = await api.adminIjamboAudio(); setTracks(result.tracks || []); setError(""); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the audio library."); } }, []);
  useEffect(() => { void load(); }, [load]);

  async function upload(event: React.FormEvent) {
    event.preventDefault(); if (!file) { setError("Choose an audio file first."); return; }
    if (file.size > 7 * 1024 * 1024) { setError("Audio files must be 7 MB or smaller."); return; }
    setBusy("upload"); setError(""); setNotice("");
    try {
      const [dataUrl, waveform] = await Promise.all([fileAsDataUrl(file), waveformFor(file)]);
      if (waveform.length < 16) throw new Error("Could not decode this file to calculate its waveform. Try an MP3, M4A, WAV or OGG file supported by this browser.");
      const result = await api.adminUploadIjamboAudio({ filename: file.name, dataUrl, waveform, metadata: { title, artist, tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean), coverUrl, active: true } });
      setTracks((current) => [result.track, ...current]); setTitle(""); setArtist(""); setCoverUrl(""); setFile(null); setNotice("Audio track added to the library.");
      const input = document.getElementById("ij-audio-file") as HTMLInputElement | null; if (input) input.value = "";
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Audio upload failed."); }
    finally { setBusy(""); }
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
    setBusy(track.id); setError("");
    try { const result = await api.adminUpdateIjamboAudio(track.id, { title: nextTitle.trim(), artist: nextArtist.trim(), tags: nextTags.split(",").map((item) => item.trim()).filter(Boolean), coverUrl: nextCover.trim() }); setTracks((current) => current.map((item) => item.id === track.id ? { ...item, ...result.track } : item)); }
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
      <div className="ij-admin-fields"><label>Track title<input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={120} placeholder="Track title"/></label><label>Artist or source<input value={artist} onChange={(event) => setArtist(event.target.value)} maxLength={120} placeholder="Choir / artist / source"/></label><label>Mood tags<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="worship, praise, choir"/></label><label>Cover art URL (optional)<input type="url" value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} placeholder="https://…"/></label></div>
      <label className="ij-admin-file" htmlFor="ij-audio-file"><UploadCloud size={18}/><span>{file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB` : "Choose MP3, M4A, WAV or OGG (max 7 MB)"}</span><input id="ij-audio-file" type="file" accept=".mp3,.m4a,.wav,.ogg,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/ogg" onChange={(event) => setFile(event.target.files?.[0] || null)}/></label>
      <button className="button button-primary" type="submit" disabled={busy === "upload" || !title.trim() || !file}>{busy === "upload" ? <><LoaderCircle size={16} className="spin"/> Uploading…</> : <><UploadCloud size={16}/> Upload track</>}</button>
    </form>
    <div className="ij-admin-track-list"><div className="admin-panel-heading"><div><h3>Library tracks</h3><p>Usage counts reflect currently published posts using each track.</p></div><button type="button" className="admin-action-button" onClick={() => void load()}>Refresh</button></div>
      {tracks.length === 0 ? <div className="admin-inline-empty">No audio tracks have been added yet.</div> : tracks.map((track) => <article className="ij-admin-track" key={track.id}><button className="ij-admin-track-play" type="button" aria-label={previewId === track.id ? "Pause preview" : "Preview track"} onClick={() => setPreviewId(previewId === track.id ? "" : track.id)}>{previewId === track.id ? <Pause size={16}/> : <Play size={16}/>}</button>{track.coverUrl ? <img src={track.coverUrl} alt=""/> : <span className="ij-admin-cover"><AudioLines size={18}/></span>}<div className="ij-admin-track-main"><b>{track.title}</b><span>{track.artist || "Unknown artist"} · {formatDuration(track.duration)} · {track.usageCount} uses</span><small>{track.tags.join(" · ") || "No tags"} {track.deleted ? "· Removed" : track.active ? "· Active" : "· Hidden"}</small></div><div className="ij-admin-track-actions"><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void edit(track)}>Edit</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void toggleActive(track)}>{track.active ? "Hide" : "Show"}</button><button type="button" disabled={busy === track.id || track.deleted} onClick={() => void remove(track)}>Delete</button></div>{previewId === track.id && <audio key={track.id} controls autoPlay src={track.audioUrl} onEnded={() => setPreviewId("")} onError={() => setPreviewId("")}/>}</article>)}
    </div>
  </section>;
}
