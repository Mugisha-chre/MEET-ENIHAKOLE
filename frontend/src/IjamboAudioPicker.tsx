import { useEffect, useRef, useState } from "react";
import { ArrowRight, Music2, Pause, Play, Search, Star, X } from "lucide-react";
import type { IjamboAudioTrack } from "./ijamboStudioTypes";

function formatTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

type Props = {
  tracks: IjamboAudioTrack[];
  popular: IjamboAudioTrack[];
  recent: IjamboAudioTrack[];
  featured: IjamboAudioTrack[];
  audioSearch: string;
  setAudioSearch: (value: string) => void;
  setAudioPage: (value: number | ((current: number) => number)) => void;
  audioTab: "suggested" | "mood" | "genre" | "starred";
  setAudioTab: (value: "suggested" | "mood" | "genre" | "starred") => void;
  audioMood: string;
  setAudioMood: (value: string) => void;
  audioGenre: string;
  setAudioGenre: (value: string) => void;
  audioFavoritesOnly: boolean;
  audioMoods: string[];
  audioGenres: string[];
  audioBusy: boolean;
  audioError: string;
  audioTotalPages: number;
  audioPage: number;
  playingTrackId: string | null;
  onPreview: (track: IjamboAudioTrack) => void;
  onSelect: (track: IjamboAudioTrack) => void;
  onFavorite: (track: IjamboAudioTrack) => void;
  onClose: () => void;
};

function TrackRow({ track, isPlaying, onPreview, onSelect, onFavorite }: {
  track: IjamboAudioTrack;
  isPlaying: boolean;
  onPreview: (track: IjamboAudioTrack) => void;
  onSelect: (track: IjamboAudioTrack) => void;
  onFavorite: (track: IjamboAudioTrack) => void;
}) {
  return <article className="ij-audio-track-row" onClick={() => onPreview(track)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPreview(track); } }}>
    {track.coverUrl ? <img src={track.coverUrl} loading="lazy" decoding="async" alt=""/> : <span className="ij-audio-cover"><Music2 size={18}/></span>}
    <div><b>{track.title}</b><span>{track.artist || "ENIHAKOLE music library"} · {formatTime(track.duration)}</span><small>{[track.genre, ...(track.moods || track.tags || [])].filter(Boolean).join(" · ")}</small></div>
    <button type="button" className="ij-audio-preview" onClick={(event) => { event.stopPropagation(); onPreview(track); }} aria-label={`${isPlaying ? "Pause" : "Play"} ${track.title}`}>{isPlaying ? <Pause size={16}/> : <Play size={16}/>}</button>
    <button type="button" className="ij-audio-star" onClick={(event) => { event.stopPropagation(); onFavorite(track); }} aria-label={`${track.isStarred ? "Unstar" : "Star"} ${track.title}`}><Star size={17} fill={track.isStarred ? "currentColor" : "none"}/></button>
    <button type="button" className="ij-audio-select" disabled={track.duration < 5} onClick={(event) => { event.stopPropagation(); onSelect(track); }} title={track.duration < 5 ? "Tracks must be at least 5 seconds long" : "Select track"}><ArrowRight size={17}/></button>
  </article>;
}

export default function IjamboAudioPicker(props: Props) {
  const featuredRef = useRef<HTMLDivElement>(null);
  const [featuredIndex, setFeaturedIndex] = useState(0);
  const featuredIdxRef = useRef(0);
  const featuredDirRef = useRef(1);
  const featuredTouchedAt = useRef(0);
  // While the strip is being scrolled by code (autoplay or a dot tap) its scroll events must not rewrite the active dot, otherwise the dot flips back and forth.
  const featuredBusyUntil = useRef(0);
  const featuredFrame = useRef(0);
  const goFeatured = (index: number) => {
    const strip = featuredRef.current; const card = strip?.children[index] as HTMLElement | undefined; if (!strip || !card) return;
    featuredBusyUntil.current = Date.now() + 1000;
    featuredIdxRef.current = index; setFeaturedIndex(index);
    strip.scrollTo({ left: card.offsetLeft - strip.offsetLeft, behavior: "smooth" });
  };
  const syncFeaturedFromScroll = (strip: HTMLElement) => {
    if (featuredBusyUntil.current > Date.now()) { featuredBusyUntil.current = Date.now() + 140; return; }
    if (featuredFrame.current) return;
    featuredFrame.current = window.requestAnimationFrame(() => {
      featuredFrame.current = 0;
      let best = 0; let bestDistance = Infinity;
      for (let i = 0; i < strip.children.length; i += 1) { const distance = Math.abs((strip.children[i] as HTMLElement).offsetLeft - strip.offsetLeft - strip.scrollLeft); if (distance < bestDistance) { bestDistance = distance; best = i; } }
      featuredIdxRef.current = best; setFeaturedIndex(best);
    });
  };
  const featuredCount = props.featured.length;
  const featuredVisible = !props.audioSearch && props.audioTab === "suggested";
  useEffect(() => {
    featuredIdxRef.current = 0; featuredDirRef.current = 1; setFeaturedIndex(0);
    if (!featuredVisible || featuredCount < 2) return;
    const timer = window.setInterval(() => {
      const strip = featuredRef.current; if (!strip || Date.now() - featuredTouchedAt.current < 5000) return;
      let next = featuredIdxRef.current + featuredDirRef.current;
      if (next >= featuredCount) { featuredDirRef.current = -1; next = featuredCount - 2; }
      else if (next < 0) { featuredDirRef.current = 1; next = 1; }
      goFeatured(next);
    }, 3200);
    return () => { window.clearInterval(timer); window.cancelAnimationFrame(featuredFrame.current); featuredFrame.current = 0; };
  }, [featuredVisible, featuredCount]);
  const { tracks, popular, recent, featured, audioSearch, setAudioSearch, setAudioPage, audioTab, setAudioTab, audioMood, setAudioMood, audioGenre, setAudioGenre, audioFavoritesOnly, audioMoods, audioGenres, audioBusy, audioError, audioTotalPages, audioPage, playingTrackId, onPreview, onSelect, onFavorite, onClose } = props;
  return <>
    <header><div><h2>Add music</h2><p>Choose a track from the curated library</p></div><button type="button" onClick={onClose} aria-label="Close music picker"><X size={18}/></button></header>
    <div className="ij-audio-search" data-inline-text-entry="true"><Search size={17}/><input type="search" name="ij-music-search" enterKeyHint="search" inputMode="search" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-lpignore="true" data-form-type="other" value={audioSearch} onChange={(event) => { setAudioSearch(event.target.value); setAudioPage(1); }} placeholder="Search songs, artists, moods"/>{audioSearch.length > 0 && <button type="button" onClick={() => { setAudioSearch(""); setAudioPage(1); }} aria-label="Clear search"><X size={15}/></button>}</div>
    <div className="ij-audio-picker-content">
    <div className="ij-audio-filter-tabs">{(["suggested", "mood", "genre", "starred"] as const).map((tab) => <button key={tab} type="button" className={audioTab === tab ? "is-active" : ""} onClick={() => { setAudioTab(tab); setAudioMood(""); setAudioGenre(""); setAudioPage(1); }}>{tab[0]!.toUpperCase() + tab.slice(1)}</button>)}</div>
    {audioTab === "mood" && <div className="ij-audio-chips">{audioMoods.map((item) => <button key={item} type="button" className={audioMood === item ? "is-active" : ""} onClick={() => { setAudioMood(audioMood === item ? "" : item); setAudioPage(1); }}>{item}</button>)}</div>}
    {audioTab === "genre" && <div className="ij-audio-chips">{audioGenres.map((item) => <button key={item} type="button" className={audioGenre === item ? "is-active" : ""} onClick={() => { setAudioGenre(audioGenre === item ? "" : item); setAudioPage(1); }}>{item}</button>)}</div>}
    {audioError && <p className="ij-audio-error">{audioError}</p>}
    {!audioSearch && audioTab === "suggested" && featured.length > 0 && <><h3>Featured</h3><div className="ij-audio-featured" ref={featuredRef} onPointerDown={() => { featuredTouchedAt.current = Date.now(); featuredBusyUntil.current = 0; }} onTouchStart={() => { featuredTouchedAt.current = Date.now(); featuredBusyUntil.current = 0; }} onWheel={() => { featuredTouchedAt.current = Date.now(); featuredBusyUntil.current = 0; }} onScroll={(event) => syncFeaturedFromScroll(event.currentTarget)}>{featured.map((track) => <article key={track.id} className="ij-audio-featured-card" onClick={() => onPreview(track)}><div className="ij-audio-featured-cover">{track.coverUrl ? <img src={track.coverUrl} loading="lazy" decoding="async" alt=""/> : <Music2 size={22}/>}<span>{playingTrackId === track.id ? <Pause size={16}/> : <Play size={16}/>}</span></div><div><b>{track.title}</b><span>{track.artist}</span></div><button type="button" aria-label={`Star ${track.title}`} onClick={(event) => { event.stopPropagation(); onFavorite(track); }}><Star size={17} fill={track.isStarred ? "currentColor" : "none"}/></button><button type="button" aria-label={`Select ${track.title}`} onClick={(event) => { event.stopPropagation(); onSelect(track); }}><ArrowRight size={18}/></button></article>)}</div>{featured.length > 1 && <div className="ij-audio-featured-dots" aria-label="Featured tracks">{featured.map((track, index) => <button key={track.id} type="button" className={featuredIndex === index ? "is-active" : ""} aria-label={`Show featured track ${index + 1}`} onClick={() => { featuredTouchedAt.current = Date.now(); goFeatured(index); }}/>)}</div>}</>}
    {!audioSearch && audioTab === "suggested" && popular.length > 0 && <><h3>Suggested for you</h3><div className="ij-audio-track-list">{popular.map((track) => <TrackRow key={track.id} track={track} isPlaying={playingTrackId === track.id} onPreview={onPreview} onSelect={onSelect} onFavorite={onFavorite}/>)}</div><h3>Recently added</h3><div className="ij-audio-track-list">{recent.map((track) => <TrackRow key={track.id} track={track} isPlaying={playingTrackId === track.id} onPreview={onPreview} onSelect={onSelect} onFavorite={onFavorite}/>)}</div></>}
    <h3>{audioTab === "starred" ? "Your starred tracks" : audioSearch || audioMood || audioGenre ? "Matches" : "All tracks"}</h3>
    {audioBusy ? <div className="ij-audio-skeleton-list" aria-label="Loading music library" aria-busy="true">{Array.from({ length: 5 }, (_, index) => <div className="ij-audio-skeleton-row" key={index}><span/><div><i/><i/></div></div>)}</div> : tracks.length === 0 ? <p className="ij-audio-empty">{audioSearch || audioMood || audioGenre || audioFavoritesOnly ? "No tracks match your selection." : "No music has been added yet."}</p> : <div className="ij-audio-track-list">{tracks.map((track) => <TrackRow key={track.id} track={track} isPlaying={playingTrackId === track.id} onPreview={onPreview} onSelect={onSelect} onFavorite={onFavorite}/>)}</div>}
    {audioTotalPages > 1 && <div className="ij-audio-pagination"><button type="button" disabled={audioPage <= 1} onClick={() => setAudioPage((value) => value - 1)}>Previous</button><span>{audioPage} / {audioTotalPages}</span><button type="button" disabled={audioPage >= audioTotalPages} onClick={() => setAudioPage((value) => value + 1)}>Next</button></div>}
    </div>
  </>;
}
