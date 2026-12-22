import { useState, useEffect, useCallback, useRef } from "react";
import { energyColor } from "../lib/theme";
import type { AutoTagLookup, Song } from "../types";
import { lookupAutoTags, type TrackMetaPatch } from "../services/trackMeta";
import { suggestFieldValue, type TrackFormValues } from "../lib/autoTag";
import { camelotColor } from "../lib/camelotColors";

interface Props {
  song: Song;
  library: Song[];
  onClose: () => void;
  onSave: (file: string, patch: TrackMetaPatch) => Promise<void>;
  onNavigate: (song: Song) => void;
}

function AlbumArtLarge({ filePath }: { filePath?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!filePath) return;
    const url = `/api/album-art?path=${encodeURIComponent(filePath)}`;
    let alive = true;
    fetch(url).then(r => {
      if (!alive || !r.ok) { setFailed(true); return; }
      return r.blob();
    }).then(blob => {
      if (!alive || !blob) return;
      setSrc(URL.createObjectURL(blob));
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [filePath]);

  if (!src || failed) {
    return (
      <div className="w-20 h-20 rounded-lg bg-line flex items-center justify-center flex-shrink-0">
        <span className="text-3xl text-ink-5">♪</span>
      </div>
    );
  }
  return <img src={src} alt="" className="w-20 h-20 rounded-lg object-cover flex-shrink-0 shadow-lg" />;
}

const inputCls = "w-full bg-raised border border-line-2 rounded-lg px-3 py-2 text-sm text-ink focus:outline-none focus:border-signal transition-colors";

type LookupField = keyof TrackFormValues;
const LOOKUP_FIELD: Record<LookupField, "title" | "artist" | "genres" | "album" | "label" | "catalogNumber" | "year"> = {
  title: "title", artist: "artist", genres: "genres", album: "album", label: "label", catalogNumber: "catalogNumber", year: "year",
};

/** Text field with a "Look up" button that appears only while the field is empty. */
function LookupInput({ value, onChange, onLookup, state, className = "", ...rest }: {
  value: string;
  onChange: (v: string) => void;
  onLookup: () => void;
  state: "idle" | "loading" | "none";
  className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "className">) {
  const empty = value.trim() === "";
  return (
    <div className={`relative ${className}`}>
      <input {...rest} className={`${inputCls} ${empty ? "pr-24" : ""}`} value={value} onChange={e => onChange(e.target.value)} />
      {empty && (
        <button
          type="button"
          onClick={onLookup}
          disabled={state === "loading"}
          title="Look up online — your file's tags, MusicBrainz and Discogs"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 h-6 px-2 flex items-center gap-1 rounded-md text-[11px] font-medium border border-line-2 text-ink-3 bg-panel hover:text-ink hover:border-signal transition-colors cursor-pointer disabled:cursor-wait"
        >
          {state === "loading" ? (
            <span className="w-3 h-3 rounded-full border-2 border-signal/30 border-t-signal animate-spin" aria-hidden="true" />
          ) : (
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
          )}
          {state === "none" ? "Not found" : state === "loading" ? "Looking…" : "Look up"}
        </button>
      )}
    </div>
  );
}
const labelCls = "text-right text-xs text-ink-4 self-center whitespace-nowrap";

export default function TrackInfoModal({ song, library, onClose, onSave, onNavigate }: Props) {
  const [title, setTitle]     = useState(song.title);
  const [artist, setArtist]   = useState(song.artist);
  const [genres, setGenres]   = useState(song.genres.join(", "));
  const [year, setYear]       = useState(song.year != null ? String(song.year) : "");
  const [comment, setComment] = useState(song.comment ?? "");
  const [album, setAlbum]     = useState(song.album ?? "");
  const [label, setLabel]     = useState(song.label ?? "");
  const [catNo, setCatNo]     = useState(song.catalogNumber ?? "");
  const [saving, setSaving]   = useState(false);
  // One online lookup per track, shared by every field's "Look up" button
  const lookupRef = useRef<{ file: string; result: Promise<AutoTagLookup> } | null>(null);
  const [lookupState, setLookupState] = useState<Partial<Record<LookupField, "loading" | "none">>>({});
  const lookUp = useCallback(async (field: LookupField, set: (v: string) => void) => {
    if (lookupRef.current?.file !== song.file) lookupRef.current = { file: song.file, result: lookupAutoTags(song) };
    setLookupState(st => ({ ...st, [field]: "loading" }));
    try {
      const lookup = await lookupRef.current.result;
      const form: TrackFormValues = { title, artist, genres, album, label, catalogNumber: catNo, year };
      const found = suggestFieldValue(song, form, lookup, LOOKUP_FIELD[field]);
      if (found) set(found);
      setLookupState(st => ({ ...st, [field]: found ? undefined : "none" }));
    } catch {
      lookupRef.current = null; // let the next click retry
      setLookupState(st => ({ ...st, [field]: "none" }));
    }
  }, [song, title, artist, genres, album, label, catNo, year]);
  const lookupProps = (field: LookupField, set: (v: string) => void) => ({
    onLookup: () => void lookUp(field, set),
    state: lookupState[field] ?? "idle" as const,
  });
  const overlayRef = useRef<HTMLDivElement>(null);


  const isDirty = title !== song.title || artist !== song.artist || genres !== song.genres.join(", ")
    || year !== (song.year != null ? String(song.year) : "") || comment !== (song.comment ?? "")
    || album !== (song.album ?? "") || label !== (song.label ?? "") || catNo !== (song.catalogNumber ?? "");

  const currentIdx = library.findIndex(s => s.file === song.file);

  const handleSave = useCallback(async () => {
    if (!isDirty) { onClose(); return; }
    setSaving(true);
    const patch: TrackMetaPatch = {};
    if (title !== song.title)   patch.title  = title;
    if (artist !== song.artist) patch.artist = artist;
    if (genres !== song.genres.join(", ")) patch.genres = genres.split(",").map(g => g.trim()).filter(Boolean);
    if (year !== (song.year != null ? String(song.year) : "")) {
      const y = parseInt(year);
      if (!isNaN(y)) patch.year = y;
    }
    if (comment !== (song.comment ?? "")) patch.comment = comment;
    if (album !== (song.album ?? "")) patch.album = album;
    if (label !== (song.label ?? "")) patch.label = label;
    if (catNo !== (song.catalogNumber ?? "")) patch.catalogNumber = catNo;
    await onSave(song.file, patch);
    setSaving(false);
    onClose();
  }, [isDirty, title, artist, genres, year, comment, album, label, catNo, song, onSave, onClose]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    if (e.key === "ArrowLeft" && currentIdx > 0) onNavigate(library[currentIdx - 1]);
    if (e.key === "ArrowRight" && currentIdx < library.length - 1) onNavigate(library[currentIdx + 1]);
  }, [onClose, onNavigate, library, currentIdx]);

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  const cc = camelotColor(song.camelot);

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={e => { if (e.target === overlayRef.current) onClose(); }}
    >
      <div className="bg-raised border border-line-2 rounded-2xl shadow-2xl w-full max-w-lg mx-4 overflow-hidden">
        {/* Header with album art */}
        <div className="bg-raised px-6 py-5 flex items-center gap-4 border-b border-line">
          <AlbumArtLarge filePath={song.filePath} />
          <div className="flex-1 min-w-0">
            <p className="text-base font-semibold text-ink truncate">{song.title || "Unknown Title"}</p>
            <p className="text-sm text-ink-3 truncate mt-0.5">{song.artist || "Unknown Artist"}</p>
            {/* Read-only audio stats */}
            <div className="flex items-center gap-3 mt-2 flex-wrap">
              {song.camelot && song.camelot !== "Unknown" && (
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded" style={{ backgroundColor: cc + "26", color: cc, border: `1px solid ${cc}66` }}>{song.camelot}</span>
              )}
              {song.bpm > 0 && (
                <span className="text-[10px] text-ink-3 tabular-nums">{Math.round(song.bpm)} BPM</span>
              )}
              <div className="flex items-center gap-1.5">
                <div className="w-10 h-1 bg-line rounded-full overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${Math.round(song.energy * 100)}%`, backgroundColor: energyColor(song.energy) }} />
                </div>
                <span className="text-[10px] text-ink-3">{Math.round(song.energy * 100)}</span>
              </div>
              {song.key && song.key !== "Unknown" && (
                <span className="text-[10px] text-ink-3">{song.key}</span>
              )}
            </div>
          </div>
        </div>

        {/* Editable fields */}
        <div className="px-6 py-5 grid grid-cols-[80px_1fr] gap-x-4 gap-y-3">
          <label className={labelCls}>Title</label>
          <LookupInput value={title} onChange={setTitle} {...lookupProps("title", setTitle)} autoFocus aria-label="Title" />

          <label className={labelCls}>Artist</label>
          <LookupInput value={artist} onChange={setArtist} {...lookupProps("artist", setArtist)} aria-label="Artist" />

          <label className={labelCls}>Genre</label>
          <LookupInput value={genres} onChange={setGenres} {...lookupProps("genres", setGenres)} placeholder="e.g. Techno, Tech House" aria-label="Genre" />

          <label className={labelCls}>Album</label>
          <LookupInput value={album} onChange={setAlbum} {...lookupProps("album", setAlbum)} aria-label="Album" />

          <label className={labelCls}>Label</label>
          <div className="flex gap-2">
            <LookupInput className="flex-1 min-w-0" value={label} onChange={setLabel} {...lookupProps("label", setLabel)} placeholder="e.g. Drumcode" aria-label="Label" />
            <LookupInput className="w-[170px] flex-shrink-0" value={catNo} onChange={setCatNo} {...lookupProps("catalogNumber", setCatNo)} placeholder="Catalog #" aria-label="Catalog number" />
          </div>

          <label className={labelCls}>Year</label>
          <LookupInput value={year} onChange={setYear} {...lookupProps("year", setYear)} placeholder="e.g. 2024" inputMode="numeric" aria-label="Year" />

          <label className={labelCls}>Comments</label>
          <textarea className={`${inputCls} resize-none`} value={comment} onChange={e => setComment(e.target.value)} rows={2} />
        </div>

        {/* Footer: nav + actions */}
        <div className="px-6 py-4 border-t border-line flex items-center justify-between bg-raised">
          {/* Prev / Next */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={currentIdx <= 0}
              onClick={() => onNavigate(library[currentIdx - 1])}
              className="w-7 h-7 flex items-center justify-center rounded text-ink-4 hover:text-ink-2 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer text-sm"
              title="Previous track (←)"
            >‹</button>
            <span className="text-[10px] text-ink-5 tabular-nums w-16 text-center">{currentIdx + 1} / {library.length}</span>
            <button
              type="button"
              disabled={currentIdx >= library.length - 1}
              onClick={() => onNavigate(library[currentIdx + 1])}
              className="w-7 h-7 flex items-center justify-center rounded text-ink-4 hover:text-ink-2 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer text-sm"
              title="Next track (→)"
            >›</button>
          </div>
          {/* Buttons */}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="px-4 py-1.5 text-xs border border-line-2 rounded-lg text-ink-3 hover:text-ink-2 hover:border-line-2 transition-colors cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !isDirty}
              onClick={handleSave}
              className="px-4 py-1.5 text-xs rounded-lg bg-signal text-on-signal hover:bg-signal-strong disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer font-medium"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

