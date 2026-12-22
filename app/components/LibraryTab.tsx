import { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { formatTotalDuration } from "../lib/formatTotal";
import { displayTitle } from "../lib/displayTitle";
import { parseSavedColumns } from "../lib/columnPrefs";
import { energyColor } from "../lib/theme";
import type { PlaylistLibrary, Song } from "../types";
import { DRAG_TRACKS, type ContainingSource, type LibraryView } from "../lib/libraryView";
import TrackContextMenu, { type TrackMenuState } from "./TrackContextMenu";
import { exportTrackM3U, reanalyzeTrack, removeTracksFromLibrary } from "../services/trackActions";
import LibraryStatsBar from "./LibraryStatsBar";
import TrackInfoModal from "./TrackInfoModal";
import AudioQualityModal from "./AudioQualityModal";
import AutoTagModal from "./AutoTagModal";
import DuplicatesPanel from "./DuplicatesPanel";
import { findDuplicateGroups } from "../lib/duplicates";
import { camelotColor } from "../lib/camelotColors";
import WaveformBar from "./WaveformBar";
import { apiFetch } from "../services/apiFetch";
import { patchTrackMeta, type TrackMetaPatch } from "../services/trackMeta";
import { BEATPORT_UMBRELLAS } from "../lib/genreUtils";
import { buildAiGenreMessages, chunkTracks, mergeAiGenres, parseAiGenreReply, type AiGenreMode } from "../lib/aiGenres";
import { chatComplete } from "../services/openAiApi";
import { getAccessToken } from "../services/openAiAuth";
import { palette } from '../lib/theme';

// BPM ranges by genre category — used as re-analyze hints
const GENRE_BPM_PRESETS: Record<string, { min: number; max: number }> = {
  'Afro House':             { min: 118, max: 126 },
  'Amapiano':               { min: 110, max: 118 },
  'Ambient / Experimental': { min:  60, max: 100 },
  'Bass House':             { min: 124, max: 132 },
  'Breaks / Breakbeat':     { min: 120, max: 140 },
  'Deep House':             { min: 116, max: 126 },
  'Downtempo':              { min:  70, max: 110 },
  'Drum & Bass':            { min: 160, max: 180 },
  'Dubstep':                { min: 138, max: 145 },
  'Electro':                { min: 120, max: 135 },
  'Funky House':            { min: 120, max: 130 },
  'Hard Dance / Hardcore':  { min: 145, max: 170 },
  'Hard Techno':            { min: 140, max: 155 },
  'House':                  { min: 120, max: 132 },
  'Indie Dance':            { min: 118, max: 128 },
  'Jackin House':           { min: 122, max: 130 },
  'Melodic House & Techno': { min: 120, max: 132 },
  'Minimal / Deep Tech':    { min: 120, max: 132 },
  'Nu Disco / Disco':       { min: 100, max: 125 },
  'Organic House':          { min: 110, max: 122 },
  'Progressive House':      { min: 126, max: 134 },
  'Psy-Trance':             { min: 138, max: 150 },
  'Tech House':             { min: 124, max: 134 },
  'Techno':                 { min: 130, max: 148 },
  'Trance':                 { min: 128, max: 142 },
  'Trap / Future Bass':     { min:  60, max:  90 },
  'UK Garage / Bassline':   { min: 130, max: 140 },
  'Hip-Hop':                { min:  70, max: 110 },
  'R&B':                    { min:  60, max: 100 },
  'Latin':                  { min:  80, max: 110 },
  'Afrobeats':              { min:  90, max: 115 },
  'Pop':                    { min:  90, max: 130 },
  'Rock':                   { min:  90, max: 140 },
};

function detectGenrePreset(selectedSongs: Song[]): { min: number; max: number } | null {
  const counts: Record<string, number> = {};
  for (const song of selectedSongs) {
    for (const umbrella of BEATPORT_UMBRELLAS) {
      if (song.genres.some(g => umbrella.phrases.some(p => g.toLowerCase().includes(p)))) {
        counts[umbrella.label] = (counts[umbrella.label] ?? 0) + 1;
      }
    }
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  if (!top) return null;
  return GENRE_BPM_PRESETS[top[0]] ?? null;
}

function shuffleOrder(files: string[]): string[] {
  const out = [...files];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}


// ─── Types ────────────────────────────────────────────────────────────────────

type SortKey = "order" | "title" | "artist" | "bpm" | "key" | "energy" | "duration" | "year" | "dateAdded" | "genres" | "comment";
type OptionalCol = "waveform" | "duration" | "year" | "comment" | "dateAdded" | "vibeTags" | "moodTags" | "vocalType" | "playlists";

const OPTIONAL_COLS: { key: OptionalCol; label: string; ai?: boolean }[] = [
  { key: "waveform",  label: "Waveform" },
  { key: "duration",  label: "Duration" },
  { key: "year",      label: "Year" },
  { key: "comment",   label: "Comment (wide windows)" },
  { key: "dateAdded", label: "Date added" },
  { key: "vibeTags",  label: "Vibe (guessed)",  ai: true },
  { key: "moodTags",  label: "Mood (guessed)",  ai: true },
  { key: "vocalType", label: "Vocals (guessed)", ai: true },
  { key: "playlists", label: "Playlists" },
];

const LS_KEY = "djfriend:libraryColumns";
const LS_FILTERS_KEY = "djfriend:libraryFilters";

interface ColFilters {
  bpmMin: string; bpmMax: string; key: string;
  energyMin: number; energyMax: number; genre: string; missingOnly: boolean;
}
const DEFAULT_FILTERS: ColFilters = { bpmMin: "", bpmMax: "", key: "", energyMin: 0, energyMax: 100, genre: "", missingOnly: false };

function loadFilters(): ColFilters {
  try { const s = localStorage.getItem(LS_FILTERS_KEY); return s ? { ...DEFAULT_FILTERS, ...JSON.parse(s) as Partial<ColFilters> } : DEFAULT_FILTERS; }
  catch { return DEFAULT_FILTERS; }
}


interface Props {
  library: Song[];
  isInitializing?: boolean;
  onUpdateTrack: (file: string, patch: TrackMetaPatch) => void;
  onReanalyzed?: (file: string, update: { bpm: number; key: string; camelot: string; energy: number }) => void;
  onRemoveTracks?: (files: string[]) => void;
  /** Moves playlist entries from deleted duplicates to the copy that's kept. */
  onReplaceInPlaylists?: (replacements: Record<string, string>) => void;
  onSendToGenerator?: (files: string[]) => void;
  /** The view picked in the sidebar. Changing it resets sort and selection. */
  viewKey?: string;
  viewTitle?: string;
  /** Tracks of the current view, in view order; defaults to the whole library. */
  viewSongs?: Song[];
  /** The view has a meaningful order (playlist, set, imported playlist) — shows the # column. */
  ordered?: boolean;
  /** Tracks in the view that are no longer in the library. */
  missingCount?: number;
  /** Set for editable playlists: move `files` before `beforeFile` (null = end). */
  onReorder?: (files: string[], beforeFile: string | null) => void;
  onRemoveFromView?: (files: string[]) => void;
  playlistLibrary?: PlaylistLibrary;
  /** The playlist tracks were last added to — offered as "Add to Last Playlist". */
  lastPlaylist?: { id: string; name: string };
  onAddToPlaylist?: (playlistId: string, files: string[]) => void;
  onNewPlaylistFromSelection?: (files: string[]) => void;
  /** Other playlists (e.g. Apple Music imports) containing a track, for "Show in Playlist". */
  containingSources?: (song: Song) => ContainingSource[];
  onShowIn?: (view: LibraryView, file: string) => void;
  /** Names of the DJFriend playlists a track is in (for the Playlists column). */
  playlistNamesFor?: (file: string) => string[];
  onSelectionChange?: (files: string[]) => void;
  /** Editable playlists: make the current sorted order the playlist's order. */
  onSaveOrder?: (files: string[]) => void;
  /** Shown as "Generate Set" in the view header (playlist / imported playlist views). */
  onGenerateSet?: () => void;
  /** Shown as "Edit Rules" in the view header (smart playlists). */
  onEditRules?: () => void;
  /** App-wide player: play these tracks starting at `start` (double-click / Play). */
  onPlay?: (files: string[], start: number) => void;
  onPlayNext?: (files: string[]) => void;
  onPlayLater?: (files: string[]) => void;
  /** Track currently loaded in the player (highlighted). */
  nowPlayingFile?: string | null;
  /** Select and scroll to this track (nonce changes each time it's requested). */
  reveal?: { file: string; nonce: number };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function AiBadge() {
  return <span className="text-[8px] font-bold px-0.5 py-px rounded bg-signal/20 text-signal-soft border border-signal/30 leading-none">AI</span>;
}

function fmt(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function fmtDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function hasActiveFilters(f: ColFilters): boolean {
  return f.bpmMin !== "" || f.bpmMax !== "" || f.key !== "" || f.energyMin !== 0 || f.energyMax !== 100 || f.genre !== "" || f.missingOnly;
}

// ─── Album art ───────────────────────────────────────────────────────────────

function AlbumArt({ filePath }: { filePath?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!filePath || failed) return;
    let alive = true;
    fetch(`/api/album-art?path=${encodeURIComponent(filePath)}`)
      .then(r => { if (!alive || !r.ok) { setFailed(true); return; } return r.blob(); })
      .then(blob => { if (!alive || !blob) return; setSrc(URL.createObjectURL(blob)); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [filePath, failed]);

  if (!src || failed) {
    return <div className="w-8 h-8 rounded bg-line flex items-center justify-center flex-shrink-0"><span className="text-[10px] text-ink-5">♪</span></div>;
  }
  return <img src={src} alt="" className="w-8 h-8 rounded object-cover flex-shrink-0" />;
}

// ─── Sort header ─────────────────────────────────────────────────────────────

function SortHeader({ col, label, sortKey, sortAsc, onSort, className = "" }: { col: SortKey; label: string; sortKey: SortKey; sortAsc: boolean; onSort: (k: SortKey) => void; className?: string }) {
  return (
    <th className={`px-3 py-2 text-left text-[11px] font-semibold text-ink-4 cursor-pointer hover:text-ink-2 select-none transition-colors whitespace-nowrap ${className}`} onClick={() => onSort(col)}>
      {label}{sortKey === col ? (sortAsc ? " ↑" : " ↓") : ""}
    </th>
  );
}


// ─── Main component ───────────────────────────────────────────────────────────

export default function LibraryTab({
  library, isInitializing, onUpdateTrack, onReanalyzed, onRemoveTracks, onReplaceInPlaylists, onSendToGenerator,
  viewKey = "all", viewTitle, viewSongs, ordered = false, missingCount = 0,
  onReorder, onRemoveFromView, playlistLibrary, lastPlaylist, onAddToPlaylist, onNewPlaylistFromSelection,
  containingSources, onShowIn, reveal, playlistNamesFor, onSelectionChange, onGenerateSet, onEditRules, onSaveOrder,
  onPlay, onPlayNext, onPlayLater, nowPlayingFile,
}: Props) {
  const songs = viewSongs ?? library;
  const [sortKey, setSortKey]   = useState<SortKey>(ordered ? "order" : "artist");
  const [sortAsc, setSortAsc]   = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dropIndex, setDropIndex] = useState<number | null>(null);   // row the dragged tracks will land before
  const draggingRef = useRef(false);                                  // drag started in this table

  // AI genres: suggestions by file, shown for review before anything is written
  const [aiGenres, setAiGenres]         = useState<Map<string, string[]> | null>(null);
  // New view → reset sort and selection (adjusting state during render, per React docs)
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  if (viewKey !== prevViewKey) {
    setPrevViewKey(viewKey);
    setSortKey(ordered ? "order" : "artist");
    setSortAsc(true);
    setSelected(new Set());
    setDropIndex(null);
    setAiGenres(null);
  }
  const [search, setSearch]     = useState("");
  const [visibleCols, setVisibleCols] = useState<Set<OptionalCol>>(() => {
    const defaults: OptionalCol[] = ["waveform", "duration", "comment"];
    try {
      const migratedKey = `${LS_KEY}:guessedTagsHidden`;
      const migrated = localStorage.getItem(migratedKey) === "1";
      let cols = parseSavedColumns<OptionalCol>(localStorage.getItem(LS_KEY), defaults, migrated);
      // Sprint 63 moved the waveform out of the title cell into its own column — keep it on for everyone
      if (!migrated && !cols.includes("waveform")) cols = ["waveform", ...cols];
      if (!migrated) { localStorage.setItem(LS_KEY, JSON.stringify(cols)); localStorage.setItem(migratedKey, "1"); }
      return new Set(cols);
    } catch { return new Set(defaults); }
  });
  const [colMenuOpen, setColMenuOpen]   = useState(false);
  const [filtersOpen, setFiltersOpen]   = useState(false);
  const [filters, setFilters]           = useState<ColFilters>(loadFilters);
  const [handledReveal, setHandledReveal] = useState(reveal?.nonce);
  if (reveal && reveal.nonce !== handledReveal) {
    setHandledReveal(reveal.nonce);
    setSelected(new Set([reveal.file]));
    setSearch("");
    setFilters(DEFAULT_FILTERS);
  }
  const [reanalyzing, setReanalyzing]   = useState<Set<string>>(new Set());
  const [editMode, setEditMode]         = useState(false);
  const [inlineEdit, setInlineEdit]     = useState<{ file: string; field: 'title' | 'artist' | 'year' | 'comment' } | null>(null);
  const [bulkBpmOpen, setBulkBpmOpen]   = useState(false);
  const [bulkBpmMin, setBulkBpmMin]     = useState('');
  const [bulkBpmMax, setBulkBpmMax]     = useState('');
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [aiGenreMode, setAiGenreMode]   = useState<AiGenreMode>("add");
  const [aiGenreProgress, setAiGenreProgress] = useState<{ done: number; total: number } | null>(null);
  const [aiGenreError, setAiGenreError] = useState("");
  const [aiGenreApplying, setAiGenreApplying] = useState(false);
  const [infoSong, setInfoSong]         = useState<Song | null>(null);
  const [qualitySong, setQualitySong]   = useState<Song | null>(null);
  const [autoTagSongs, setAutoTagSongs] = useState<Song[] | null>(null);
  const [contextMenu, setContextMenu]   = useState<TrackMenuState | null>(null);
  const lastClickedIdx = useRef<number>(-1);

  const colMenuRef      = useRef<HTMLDivElement>(null);
  const missingRowRef   = useRef<HTMLTableRowElement | null>(null);
  const [rowH, setRowH] = useState(45);
  const measureRow = useCallback((el: HTMLTableRowElement | null) => {
    if (!el) return;
    const h = el.getBoundingClientRect().height;
    if (h > 20 && Math.abs(h - rowH) > 0.25) setRowH(h);
  }, [rowH]);
  const tableScrollRef  = useRef<HTMLDivElement | null>(null);
  // The scroll container can mount after this component (e.g. while the library loads), so the
  // size/scroll watchers attach whenever the element appears — not once on first render.
  const [tableScrollEl, setTableScrollEl] = useState<HTMLDivElement | null>(null);
  const tableScrollCallbackRef = useCallback((el: HTMLDivElement | null) => {
    tableScrollRef.current = el;
    setTableScrollEl(el);
  }, []);
  const [tableScrollTop, setTableScrollTop] = useState(0);
  const [tableViewH, setTableViewH]         = useState(600);
  const [tableViewW, setTableViewW]         = useState(1200);

  const uniqueKeys = useMemo(() => {
    const keys = new Set(library.map(s => s.camelot).filter(k => k && k !== "Unknown"));
    return [...keys].sort((a, b) => { const na = parseInt(a); const nb = parseInt(b); return na !== nb ? na - nb : a.localeCompare(b); });
  }, [library]);

  useEffect(() => { localStorage.setItem(LS_KEY, JSON.stringify([...visibleCols])); }, [visibleCols]);
  useEffect(() => { localStorage.setItem(LS_FILTERS_KEY, JSON.stringify(filters)); }, [filters]);

  useEffect(() => {
    const h = (e: MouseEvent) => { if (colMenuRef.current && !colMenuRef.current.contains(e.target as Node)) setColMenuOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  useEffect(() => {
    const el = tableScrollEl;
    if (!el) return;
    // ResizeObserver reports once on observe, so height and scroll position sync immediately
    const ro = new ResizeObserver(() => { setTableViewH(el.clientHeight); setTableViewW(el.clientWidth); setTableScrollTop(el.scrollTop); });
    ro.observe(el);
    const onScroll = () => setTableScrollTop(el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener('scroll', onScroll); };
  }, [tableScrollEl]);

  const toggleCol = (key: OptionalCol) => {
    setVisibleCols(prev => { const n = new Set(prev); if (n.has(key)) { n.delete(key); } else { n.add(key); } return n; });
  };

  const songsByFile = useMemo(() => new Map(library.map(s => [s.file, s])), [library]);
  // Every playlist / import / set a track is in — shown on hover in the duplicates panel
  const whereIs = useCallback((song: Song): { group: string; label: string }[] => [
    ...(playlistNamesFor?.(song.file) ?? []).map(label => ({ group: "Playlists", label })),
    ...(containingSources?.(song) ?? []).map(({ group, label }) => ({ group, label })),
  ], [playlistNamesFor, containingSources]);
  const dupGroups = useMemo(() => findDuplicateGroups(library), [library]);

  const orderIndex = useMemo(() => new Map(songs.map((s, i) => [s.file, i])), [songs]);

  const rows = useMemo(() => {
    const q = search.toLowerCase();
    const bpmMin = filters.bpmMin !== "" ? parseFloat(filters.bpmMin) : null;
    const bpmMax = filters.bpmMax !== "" ? parseFloat(filters.bpmMax) : null;
    const eMin = filters.energyMin / 100;
    const eMax = filters.energyMax / 100;
    const gq = filters.genre.toLowerCase();
    const filtered = songs.filter(s => {
      if (q && !s.title.toLowerCase().includes(q) && !s.artist.toLowerCase().includes(q)) return false;
      if (bpmMin !== null && s.bpm < bpmMin) return false;
      if (bpmMax !== null && s.bpm > bpmMax) return false;
      if (filters.key && s.camelot !== filters.key) return false;
      if (s.energy < eMin || s.energy > eMax) return false;
      if (gq && !s.genres.some(g => g.toLowerCase().includes(gq))) return false;
      if (filters.missingOnly && s.bpm > 0 && s.key && s.key !== "Unknown" && s.genres.length > 0) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "order":     cmp = (orderIndex.get(a.file) ?? 0) - (orderIndex.get(b.file) ?? 0); break;
        case "title":     cmp = displayTitle(a.title).localeCompare(displayTitle(b.title)); break;
        case "artist":    cmp = a.artist.localeCompare(b.artist); break;
        case "bpm":       cmp = a.bpm - b.bpm; break;
        case "key":       cmp = a.camelot.localeCompare(b.camelot); break;
        case "energy":    cmp = a.energy - b.energy; break;
        case "duration":  cmp = (a.duration ?? 0) - (b.duration ?? 0); break;
        case "year":      cmp = (a.year ?? 0) - (b.year ?? 0); break;
        case "dateAdded": cmp = (a.dateAdded ?? 0) - (b.dateAdded ?? 0); break;
        case "genres":    cmp = (a.genres[0] ?? "").localeCompare(b.genres[0] ?? ""); break;
        case "comment":   cmp = (a.comment ?? "").localeCompare(b.comment ?? ""); break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [songs, orderIndex, search, filters, sortKey, sortAsc]);

  // Reordering only makes sense when the table shows the playlist exactly in its own order
  const canReorder = !!onReorder && sortKey === "order" && sortAsc && !search && !hasActiveFilters(filters);

  const firstMissingIdx = useMemo(() => rows.findIndex(s => s.bpm === 0 || !s.key || s.key === "Unknown" || s.genres.length === 0), [rows]);
  const handleSort = (key: SortKey) => { if (sortKey === key) setSortAsc(a => !a); else { setSortKey(key); setSortAsc(true); } };

  // ── Virtual scrolling ─────────────────────────────────────────────────────
  // Real row height (art 32 + padding 12 + the 1px divider ≈ 45). Measured from a rendered row:
  // a fixed guess drifts by the error × row count, so deep in a big library the window
  // showed the wrong rows or blank space.
  const ROW_H = rowH;
  // Optional columns that only fit on wider tables (decided from the measured width, not CSS
  // breakpoints, so the spacer rows below can span exactly the columns that exist)
  const showCol = (c: OptionalCol): boolean => {
    if (!visibleCols.has(c)) return false;
    // Title keeps the room: the least useful columns step aside first as the table narrows
    if (c === "comment") return tableViewW >= 1600;
    if (c === "year" || c === "dateAdded") return tableViewW >= 1240;
    if (c === "waveform") return tableViewW >= 1060;
    if (c === "duration") return tableViewW >= 900;
    return true;
  };
  const colCount = (ordered ? 1 : 0) + 2 /* art, title */ + 5 /* artist, bpm, key, energy, genres */ + 1 /* actions */
    + (["waveform", "duration", "year", "comment", "dateAdded", "vibeTags", "moodTags", "vocalType", "playlists"] as OptionalCol[]).filter(showCol).length;
  const OVERSCAN = 8;
  const vStart  = Math.max(0, Math.floor(tableScrollTop / ROW_H) - OVERSCAN);
  const vEnd    = Math.min(rows.length, Math.ceil((tableScrollTop + tableViewH) / ROW_H) + OVERSCAN);
  const vTopPad = vStart * ROW_H;
  const vBotPad = Math.max(0, (rows.length - vEnd) * ROW_H);

  // ── Row selection (no checkboxes — macOS style) ────────────────────────────
  const handleRowClick = useCallback((e: React.MouseEvent, song: Song, idx: number) => {
    if (e.metaKey || e.ctrlKey) {
      // Toggle individual
      setSelected(prev => { const n = new Set(prev); if (n.has(song.file)) { n.delete(song.file); } else { n.add(song.file); } return n; });
      lastClickedIdx.current = idx;
    } else if (e.shiftKey && lastClickedIdx.current >= 0) {
      // Range select
      const from = Math.min(lastClickedIdx.current, idx);
      const to   = Math.max(lastClickedIdx.current, idx);
      setSelected(new Set(rows.slice(from, to + 1).map(r => r.file)));
    } else {
      // Single select (deselect all others)
      setSelected(new Set([song.file]));
      lastClickedIdx.current = idx;
    }
  }, [rows]);

  // ── Drag: rows → sidebar playlists, and reordering inside a playlist ─────
  const handleRowDragStart = (e: React.DragEvent, song: Song) => {
    const files = selected.has(song.file) ? rows.filter(r => selected.has(r.file)).map(r => r.file) : [song.file];
    if (!selected.has(song.file)) setSelected(new Set([song.file]));
    e.dataTransfer.setData(DRAG_TRACKS, JSON.stringify(files));
    e.dataTransfer.setData("text/plain", files.length > 1 ? `${files.length} tracks` : `${song.artist} – ${song.title}`);
    e.dataTransfer.effectAllowed = "copyMove";
    draggingRef.current = true;
  };
  const handleRowDragOver = (e: React.DragEvent, idx: number) => {
    if (!canReorder || !draggingRef.current || !e.dataTransfer.types.includes(DRAG_TRACKS)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const target = e.clientY < rect.top + rect.height / 2 ? idx : idx + 1;
    if (target !== dropIndex) setDropIndex(target);
  };
  const handleRowDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData(DRAG_TRACKS);
    const at = dropIndex;
    setDropIndex(null);
    if (!raw || at == null || !onReorder) return;
    try {
      const files = JSON.parse(raw) as string[];
      onReorder(files, rows[at]?.file ?? null);
    } catch { /* bad payload */ }
  };
  const handleDragEnd = () => { draggingRef.current = false; setDropIndex(null); };

  // ── Keyboard: ⌘A select all, Delete removes from the playlist, Esc clears ──
  const handleTableKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(rows.map(r => r.file)));
    } else if ((e.key === "Delete" || e.key === "Backspace") && onRemoveFromView && selected.size > 0) {
      e.preventDefault();
      onRemoveFromView([...selected]);
      setSelected(new Set());
    } else if (e.key === "Escape") {
      setSelected(new Set());
    }
  };

  useEffect(() => { tableScrollRef.current?.scrollTo({ top: 0 }); }, [viewKey]);
  useEffect(() => { onSelectionChange?.([...selected]); }, [selected, onSelectionChange]);

  // Scroll a revealed track into view (once per reveal request)
  const scrolledReveal = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!reveal || scrolledReveal.current === reveal.nonce) return;
    const idx = rows.findIndex(r => r.file === reveal.file);
    if (idx < 0) return;
    scrolledReveal.current = reveal.nonce;
    tableScrollRef.current?.scrollTo({ top: Math.max(0, idx * ROW_H - tableViewH / 2), behavior: "smooth" });
  }, [reveal, rows, tableViewH, ROW_H]);

  const handleSave = useCallback(async (file: string, patch: TrackMetaPatch) => {
    await patchTrackMeta(file, patch);
    onUpdateTrack(file, patch);
  }, [onUpdateTrack]);

  const runAiGenres = useCallback(async (files: string[]) => {
    const songs = files.map(f => songsByFile.get(f)).filter((s): s is Song => s != null);
    if (!songs.length) return;
    setAiGenreError("");
    setAiGenres(null);
    setAiGenreProgress({ done: 0, total: songs.length });
    const found = new Map<string, string[]>();
    let done = 0, failed = 0;
    for (const batch of chunkTracks(songs)) {
      try {
        const raw = await chatComplete(buildAiGenreMessages(batch), { maxTokens: 60 + batch.length * 30 });
        for (const [i, genres] of parseAiGenreReply(raw, batch.length)) found.set(batch[i].file, genres);
      } catch (err) {
        failed += batch.length;
        setAiGenreError(err instanceof Error ? err.message : String(err));
      }
      done += batch.length;
      setAiGenreProgress({ done, total: songs.length });
    }
    setAiGenreProgress(null);
    if (!found.size && !failed) setAiGenreError("The AI didn't recognise any of these tracks.");
    setAiGenres(found);
  }, [songsByFile]);

  const applyAiGenres = useCallback(async () => {
    if (!aiGenres) return;
    setAiGenreApplying(true);
    for (const [file, suggested] of aiGenres) {
      const song = songsByFile.get(file);
      const next = song ? mergeAiGenres(song.genres, suggested, aiGenreMode) : null;
      if (!next) continue;
      try { await handleSave(file, { genres: next }); } catch { /* keep going */ }
    }
    setAiGenreApplying(false);
    setAiGenres(null);
  }, [aiGenres, aiGenreMode, songsByFile, handleSave]);

  const startAutoTag = useCallback((files: string[]) => {
    const songs = files.map(f => songsByFile.get(f)).filter((s): s is Song => s != null);
    if (songs.length) setAutoTagSongs(songs);
  }, [songsByFile]);

  const handleReanalyze = useCallback(async (song: Song) => {
    setReanalyzing(prev => new Set(prev).add(song.file));
    const data = await reanalyzeTrack(song);
    if (data) onReanalyzed?.(song.file, data);
    setReanalyzing(prev => { const n = new Set(prev); n.delete(song.file); return n; });
  }, [onReanalyzed]);

  const handleDeleteSingle = useCallback(async (song: Song) => {
    if (await removeTracksFromLibrary([song.file], songsByFile)) onRemoveTracks?.([song.file]);
  }, [onRemoveTracks, songsByFile]);



  const handleDeleteDups = useCallback(async (files: string[], replacements: Record<string, string>) => {
    if (!files.length) return;
    if (await removeTracksFromLibrary(files, songsByFile)) {
      if (Object.keys(replacements).length) onReplaceInPlaylists?.(replacements);
      onRemoveTracks?.(files);
    }
  }, [onRemoveTracks, onReplaceInPlaylists, songsByFile]);

  const handleRowContextMenu = (e: React.MouseEvent, song: Song) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, song });
  };

  // Play from this row through the rest of the view (vinyl/streaming-only tracks are skipped by the player)
  const playFrom = (song: Song) => onPlay?.(rows.map(r => r.file), rows.findIndex(r => r.file === song.file));
  const sh = { sortKey, sortAsc, onSort: handleSort };
  const activeFilters = hasActiveFilters(filters);

  // ── Loading state ─────────────────────────────────────────────────────────
  if (isInitializing && library.length === 0) {
    return (
      <div className="h-full flex flex-col">
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <svg width="52" height="52" viewBox="0 0 52 52" fill="none">
            <circle cx="26" cy="26" r="22" stroke={palette['line']} strokeWidth="4" />
            <circle cx="26" cy="26" r="22" stroke={palette['signal']} strokeWidth="4" strokeLinecap="round"
              strokeDasharray="138.2" strokeDashoffset="103.7"
              style={{ transformOrigin: "26px 26px", animation: "spin 1.1s linear infinite" }} />
          </svg>
          <p className="text-sm text-ink-4">Loading library…</p>
        </div>
      </div>
    );
  }

  if (!isInitializing && library.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2">
        <span className="text-3xl">🎵</span>
        <p className="text-sm text-ink-4">No library loaded yet.</p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* ── Fixed top section ─────────────────────────────────────────────── */}
      <div className="flex-shrink-0 px-4 pt-3">
        <LibraryStatsBar songs={songs} onScrollToMissing={() => {
          if (firstMissingIdx >= 0) tableScrollRef.current?.scrollTo({ top: Math.max(0, firstMissingIdx * ROW_H - tableViewH / 2), behavior: 'smooth' });
        }} />
      </div>


      {/* Duplicates */}
      <DuplicatesPanel groups={dupGroups} whereIs={whereIs} onDelete={handleDeleteDups} />

      {/* Selection toolbar */}
      {selected.size > 0 && (editMode || selected.size > 1) && (
        <div className="flex-shrink-0 mx-4 mt-2 flex flex-col gap-2 px-3 py-2 rounded-xl bg-signal/10 border border-signal/30">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-signal-soft">{selected.size} track{selected.size > 1 ? "s" : ""} selected</span>
            {onSendToGenerator && (
              <button type="button" onClick={() => { onSendToGenerator([...selected]); setSelected(new Set()); }} className="text-xs px-2.5 py-1 rounded-md bg-signal text-on-signal hover:bg-signal-strong transition-colors cursor-pointer">
                Use in Set Generator
              </button>
            )}
            {onNewPlaylistFromSelection && (
              <button type="button" onClick={() => { onNewPlaylistFromSelection(rows.filter(r => selected.has(r.file)).map(r => r.file)); setSelected(new Set()); }}
                className="text-xs px-2.5 py-1 rounded-md border border-signal/50 text-signal-soft hover:bg-signal/10 transition-colors cursor-pointer">
                New playlist
              </button>
            )}
            {onRemoveFromView && (
              <button type="button" onClick={() => { onRemoveFromView([...selected]); setSelected(new Set()); }}
                className="text-xs px-2.5 py-1 rounded-md border border-line text-ink-3 hover:text-bad hover:border-bad/40 transition-colors cursor-pointer">
                Remove from playlist
              </button>
            )}
            <button
              type="button"
              disabled={!!bulkProgress}
              onClick={async () => {
                if (bulkBpmOpen) { setBulkBpmOpen(false); return; }
                // Re-analyze without BPM range
                const files = [...selected];
                setBulkProgress({ done: 0, total: files.length });
                for (let i = 0; i < files.length; i++) {
                  const song = library.find(s => s.file === files[i]);
                  if (!song) { setBulkProgress({ done: i + 1, total: files.length }); continue; }
                  try {
                    const res = await apiFetch('/api/reanalyze-track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: song.filePath ?? song.file }) });
                    if (res.ok) {
                      const d = await res.json() as { ok?: boolean; bpm?: number; key?: string; camelot?: string; energy?: number };
                      if (d.ok && d.bpm != null && d.key != null && d.camelot != null && d.energy != null) {
                        onReanalyzed?.(song.file, { bpm: d.bpm, key: d.key, camelot: d.camelot, energy: d.energy });
                      }
                    }
                  } catch { /* ignore */ }
                  setBulkProgress({ done: i + 1, total: files.length });
                }
                setBulkProgress(null);
              }}
              className="text-xs px-2.5 py-1 rounded-md border border-line text-ink-3 hover:text-ink-2 hover:border-line-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {bulkProgress ? `Re-analyzing ${bulkProgress.done}/${bulkProgress.total}…` : 'Re-analyze'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!bulkBpmOpen) {
                  // Auto-detect BPM range from selected tracks' genres
                  const selectedSongs = [...selected].map(f => library.find(s => s.file === f)).filter((s): s is Song => s != null);
                  const preset = detectGenrePreset(selectedSongs);
                  if (preset) { setBulkBpmMin(String(preset.min)); setBulkBpmMax(String(preset.max)); }
                }
                setBulkBpmOpen(o => !o);
              }}
              className={`text-xs px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${bulkBpmOpen ? 'border-signal/60 text-signal-soft bg-signal/10' : 'border-line text-ink-3 hover:text-ink-2 hover:border-line-2'}`}
            >
              Re-analyze BPM range…
            </button>
            <button type="button" onClick={() => startAutoTag([...selected])}
              title="Look up artist, title, album, label, catalog #, year, genre and ISRC online (MusicBrainz, Discogs) and from the files. You review before anything is saved."
              className="text-xs px-2.5 py-1 rounded-md border border-line text-ink-3 hover:text-signal-soft hover:border-signal/40 transition-colors cursor-pointer">
              Auto-tag
            </button>
            {getAccessToken() && (
              <button type="button" disabled={!!aiGenreProgress || aiGenreApplying}
                onClick={() => { void runAiGenres([...selected]); }}
                title="Suggest genres for the selected tracks with AI (your OpenAI key). You review before anything is saved."
                className="text-xs px-2.5 py-1 rounded-md border border-line text-ink-3 hover:text-signal-soft hover:border-signal/40 transition-colors cursor-pointer disabled:opacity-50">
                {aiGenreProgress ? `✦ Genres ${aiGenreProgress.done}/${aiGenreProgress.total}…` : '✦ AI genres'}
              </button>
            )}
            {([2, 0.5] as const).map(mult => (
              <button key={mult} type="button" disabled={!!bulkProgress}
                onClick={async () => {
                  const files = [...selected];
                  for (const f of files) {
                    const song = library.find(s => s.file === f);
                    if (!song || !(song.bpm > 0)) continue;
                    const newBpm = Math.round(song.bpm * mult * 10) / 10;
                    try {
                      await apiFetch('/api/track-meta', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: f, patch: { bpm: newBpm } }) });
                      onReanalyzed?.(f, { bpm: newBpm, key: song.key ?? '', camelot: song.camelot ?? '', energy: song.energy ?? 0 });
                    } catch { /* ignore */ }
                  }
                }}
                className="text-xs px-2.5 py-1 rounded-md border border-line text-ink-3 hover:text-signal-soft hover:border-signal/40 transition-colors cursor-pointer disabled:opacity-50 tabular-nums">
                {mult === 2 ? '×2 BPM' : '÷2 BPM'}
              </button>
            ))}
            <button type="button" onClick={() => { setSelected(new Set()); setBulkBpmOpen(false); setAiGenres(null); setAiGenreError(""); }} className="ml-auto text-[10px] text-ink-3 hover:text-ink-2 transition-colors cursor-pointer">Clear</button>
          </div>
          {bulkBpmOpen && (
            <div className="flex flex-col gap-2 pt-2 border-t border-signal/20">
              {/* Genre presets */}
              <div className="flex flex-wrap gap-1">
                {Object.entries(GENRE_BPM_PRESETS).map(([label, range]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => { setBulkBpmMin(String(range.min)); setBulkBpmMax(String(range.max)); }}
                    className={`text-[10px] px-2 py-0.5 rounded border transition-colors cursor-pointer
                      ${bulkBpmMin === String(range.min) && bulkBpmMax === String(range.max)
                        ? 'border-signal text-signal-soft bg-signal/15'
                        : 'border-line-2 text-ink-4 hover:text-ink-2 hover:border-line-2'}`}
                  >
                    {label} <span className="opacity-50">{range.min}–{range.max}</span>
                  </button>
                ))}
              </div>
              {/* Manual inputs + run */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] text-ink-3">BPM range</span>
                <input type="number" placeholder="Min" value={bulkBpmMin} onChange={e => setBulkBpmMin(e.target.value)}
                  className="w-16 rounded px-2 py-1 text-xs text-ink bg-raised border border-line-2 focus:outline-none focus:border-signal text-center" />
                <span className="text-ink-4 text-xs">–</span>
                <input type="number" placeholder="Max" value={bulkBpmMax} onChange={e => setBulkBpmMax(e.target.value)}
                  className="w-16 rounded px-2 py-1 text-xs text-ink bg-raised border border-line-2 focus:outline-none focus:border-signal text-center" />
                <button
                  type="button"
                  disabled={!!bulkProgress}
                  onClick={async () => {
                    const min = parseFloat(bulkBpmMin), max = parseFloat(bulkBpmMax);
                    if (isNaN(min) || isNaN(max) || min >= max) return;
                    const files = [...selected];
                    setBulkProgress({ done: 0, total: files.length });
                    for (let i = 0; i < files.length; i++) {
                      const song = library.find(s => s.file === files[i]);
                      if (!song) { setBulkProgress({ done: i + 1, total: files.length }); continue; }
                      try {
                        const res = await apiFetch('/api/reanalyze-track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: song.filePath ?? song.file, bpmMin: min, bpmMax: max }) });
                        if (res.ok) {
                          const d = await res.json() as { ok?: boolean; bpm?: number; key?: string; camelot?: string; energy?: number };
                          if (d.ok && d.bpm != null && d.key != null && d.camelot != null && d.energy != null) {
                            onReanalyzed?.(song.file, { bpm: d.bpm, key: d.key, camelot: d.camelot, energy: d.energy });
                          }
                        }
                      } catch { /* ignore */ }
                      setBulkProgress({ done: i + 1, total: files.length });
                    }
                    setBulkProgress(null);
                    setBulkBpmOpen(false);
                  }}
                  className="px-2.5 py-1 text-[10px] rounded border border-signal text-signal-soft hover:bg-signal/10 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {bulkProgress ? `${bulkProgress.done}/${bulkProgress.total}…` : 'Re-analyze'}
                </button>
              </div>
            </div>
          )}
          {aiGenreError && !aiGenreProgress && (
            <p className="text-[10px] text-warn pt-1">✦ {aiGenreError}</p>
          )}
          {aiGenres && aiGenres.size > 0 && (() => {
            const changes = [...aiGenres].flatMap(([file, suggested]) => {
              const song = songsByFile.get(file);
              const next = song ? mergeAiGenres(song.genres, suggested, aiGenreMode) : null;
              return song && next ? [{ song, next }] : [];
            });
            return (
              <div className="flex flex-col gap-2 pt-2 border-t border-signal/20">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold text-signal-soft">✦ AI genres</span>
                  <span className="text-[10px] text-ink-4">{aiGenres.size} of {selected.size} recognised · AI guesses — check before saving</span>
                  <div className="ml-auto flex rounded-md border border-line-2 overflow-hidden" role="group" aria-label="How to apply AI genres">
                    {(["add", "replace"] as const).map(m => (
                      <button key={m} type="button" onClick={() => setAiGenreMode(m)} aria-pressed={aiGenreMode === m}
                        className={`text-[10px] px-2 py-0.5 cursor-pointer ${aiGenreMode === m ? 'bg-signal/25 text-ink' : 'text-ink-4 hover:text-ink-2'}`}>
                        {m === "add" ? "Add to existing" : "Replace"}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="max-h-40 overflow-y-auto flex flex-col gap-0.5">
                  {changes.length === 0 && <span className="text-[10px] text-ink-4">No changes — the tracks already have these genres.</span>}
                  {changes.map(({ song, next }) => (
                    <div key={song.file} className="flex items-baseline gap-2 text-[11px] min-w-0">
                      <span className="text-ink-2 truncate max-w-[45%]">{song.artist} — {song.title}</span>
                      <span className="text-ink-4 truncate">{song.genres.join(", ") || "—"}</span>
                      <span className="text-ink-4">→</span>
                      <span className="text-signal-soft truncate">{next.join(", ")}</span>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={aiGenreApplying || changes.length === 0} onClick={() => { void applyAiGenres(); }}
                    className="px-2.5 py-1 text-[10px] rounded border border-signal text-signal-soft hover:bg-signal/10 transition-colors cursor-pointer disabled:opacity-50">
                    {aiGenreApplying ? "Saving…" : `Apply to ${changes.length} track${changes.length === 1 ? "" : "s"}`}
                  </button>
                  <button type="button" disabled={aiGenreApplying} onClick={() => setAiGenres(null)}
                    className="px-2.5 py-1 text-[10px] rounded border border-line text-ink-3 hover:text-ink-2 cursor-pointer">
                    Discard
                  </button>
                  <span className="text-[10px] text-ink-4">MP3 genre tags are updated too.</span>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {viewTitle && (
        <div className="flex-shrink-0 flex items-baseline gap-3 px-4 pt-3">
          <h2 className="text-lg font-semibold text-ink truncate">{viewTitle}</h2>
          <span className="text-xs text-ink-4 whitespace-nowrap">
            {songs.length} track{songs.length === 1 ? "" : "s"}
            {songs.length > 0 && ` · ${formatTotalDuration(songs.reduce((t, s) => t + (s.duration ?? 0), 0))}`}
          </span>
          {missingCount > 0 && (
            <span className="text-[10px] text-warn" title="These tracks are in the playlist but no longer in your library">
              {missingCount} missing
            </span>
          )}
          <span className="ml-auto flex items-center gap-2">
            {onSaveOrder && sortKey !== "order" && !search && !activeFilters && songs.length > 1 && (
              <button type="button" onClick={() => { onSaveOrder(rows.map(r => r.file)); setSortKey("order"); setSortAsc(true); }}
                title="Make this sorted order the playlist's order"
                className="px-2.5 py-1 text-xs rounded-md border border-signal/50 text-signal-soft hover:bg-signal/10 cursor-pointer">
                Save this order
              </button>
            )}
            {onReorder && !canReorder && songs.length > 1 && (
              <button type="button" onClick={() => { setSortKey("order"); setSortAsc(true); setSearch(""); setFilters(DEFAULT_FILTERS); }}
                className="text-[10px] text-ink-4 hover:text-signal-soft cursor-pointer">
                Sort by # to reorder
              </button>
            )}
            {onEditRules && (
              <button type="button" onClick={onEditRules}
                className="px-2.5 py-1 text-xs rounded-md border border-line-2 text-ink-2 hover:text-ink hover:border-signal cursor-pointer">
                Edit rules
              </button>
            )}
            {onPlay && songs.length > 0 && (
              <>
                <button type="button" onClick={() => onPlay(rows.map(r => r.file), 0)} aria-label={`Play ${viewTitle ?? "all"}`}
                  className="flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium rounded-md bg-signal text-on-signal hover:bg-signal-soft cursor-pointer"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1.2v7.6L8.6 5z" fill="currentColor" /></svg>Play</button>
                <button type="button" onClick={() => onPlay(shuffleOrder(rows.map(r => r.file)), 0)} aria-label={`Shuffle ${viewTitle ?? "all"}`}
                  className="flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium rounded-md border border-line-2 text-ink-2 hover:border-ink-6 hover:text-ink cursor-pointer"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 4h2.5c1.5 0 2.5.8 3.3 2l1.4 2.2c.8 1.2 1.8 1.8 3.3 1.8H14M2 12h2.5c1.5 0 2.5-.8 3.3-2M10.5 6c.7-1 1.6-2 2.5-2H14M12.5 2.5 14 4l-1.5 1.5M12.5 8.5 14 10l-1.5 1.5"/></svg>Shuffle</button>
              </>
            )}
            {onGenerateSet && songs.length > 0 && (
              <button type="button" onClick={onGenerateSet}
                className="px-2.5 py-1 text-xs rounded-md bg-signal text-on-signal hover:bg-signal-strong cursor-pointer">
                Generate set
              </button>
            )}
          </span>
        </div>
      )}

      {/* Search + filter + columns */}
      <div className="flex-shrink-0 flex items-center gap-2 px-4 py-2">
        <input type="text" placeholder="Search title or artist…" value={search} onChange={e => setSearch(e.target.value)}
          className="flex-1 bg-raised border border-line rounded-lg px-3 py-1.5 text-sm text-ink placeholder-ink-5 focus:outline-none focus:border-signal transition-colors" />
        {(search || activeFilters) && <span className="text-[10px] text-ink-4 whitespace-nowrap">{rows.length} / {songs.length}</span>}
        <button type="button" onClick={() => { setEditMode(o => { if (o) setSelected(new Set()); return !o; }); }}
          className={`px-3 py-1.5 text-xs border rounded-lg transition-colors cursor-pointer flex-shrink-0 ${editMode ? "border-signal/60 text-signal-soft bg-signal/10" : "border-line text-ink-3 hover:text-ink-2"}`}>
          Edit
        </button>
        <button type="button" onClick={() => setFiltersOpen(o => !o)}
          className={`px-3 py-1.5 text-xs border rounded-lg transition-colors cursor-pointer flex-shrink-0 ${activeFilters ? "border-signal/60 text-signal-soft bg-signal/10" : "border-line text-ink-3 hover:text-ink-2"}`}>
          Filter{activeFilters ? " ●" : ""}
        </button>
        {onNewPlaylistFromSelection && (
          <button type="button" disabled={selected.size === 0}
            onClick={() => { onNewPlaylistFromSelection(rows.filter(r => selected.has(r.file)).map(r => r.file)); setSelected(new Set()); }}
            title={selected.size === 0 ? "Select tracks first (click, ⌘-click or ⇧-click rows)" : `New playlist from ${selected.size} selected`}
            className="px-3 py-1.5 text-xs border border-line rounded-lg text-ink-3 hover:text-ink-2 transition-colors cursor-pointer flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed">
            New playlist
          </button>
        )}
        <div className="relative flex-shrink-0" ref={colMenuRef}>
          <button type="button" onClick={() => setColMenuOpen(o => !o)} className="px-3 py-1.5 text-xs border border-line rounded-lg text-ink-3 hover:text-ink-2 transition-colors cursor-pointer">Columns</button>
          {colMenuOpen && (
            <div className="absolute right-0 top-full mt-1 bg-raised border border-line-2 rounded-xl shadow-xl z-50 py-1 min-w-[150px]">
              {OPTIONAL_COLS.map(col => (
                <label key={col.key} className="flex items-center gap-2.5 px-3 py-1.5 hover:bg-raised-2 cursor-pointer">
                  <input type="checkbox" checked={visibleCols.has(col.key)} onChange={() => toggleCol(col.key)} className="w-3.5 h-3.5 accent-signal cursor-pointer" />
                  <span className="text-xs text-ink-2 flex items-center gap-1.5">{col.label}{col.ai && <AiBadge />}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filter panel */}
      {filtersOpen && (
        <div className="flex-shrink-0 mx-4 rounded-xl border border-line bg-raised px-4 py-3 flex flex-wrap gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-ink-4">BPM</span>
            <div className="flex items-center gap-1">
              <input type="number" placeholder="Min" value={filters.bpmMin} onChange={e => setFilters(f => ({ ...f, bpmMin: e.target.value }))} className="w-16 bg-raised border border-line rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal" />
              <span className="text-[10px] text-ink-5">–</span>
              <input type="number" placeholder="Max" value={filters.bpmMax} onChange={e => setFilters(f => ({ ...f, bpmMax: e.target.value }))} className="w-16 bg-raised border border-line rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal" />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-ink-4">Key</span>
            <select value={filters.key} onChange={e => setFilters(f => ({ ...f, key: e.target.value }))} className="bg-raised border border-line rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal cursor-pointer">
              <option value="">Any</option>
              {uniqueKeys.map(k => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-ink-4">Energy {filters.energyMin}–{filters.energyMax}</span>
            <div className="flex items-center gap-2">
              <input type="range" min={0} max={100} value={filters.energyMin} onChange={e => setFilters(f => ({ ...f, energyMin: Math.min(Number(e.target.value), f.energyMax) }))} className="w-20 accent-signal cursor-pointer" />
              <input type="range" min={0} max={100} value={filters.energyMax} onChange={e => setFilters(f => ({ ...f, energyMax: Math.max(Number(e.target.value), f.energyMin) }))} className="w-20 accent-signal cursor-pointer" />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-ink-4">Genre</span>
            <input type="text" placeholder="contains…" value={filters.genre} onChange={e => setFilters(f => ({ ...f, genre: e.target.value }))} className="w-28 bg-raised border border-line rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal" />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-ink-4">Show</span>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={filters.missingOnly} onChange={e => setFilters(f => ({ ...f, missingOnly: e.target.checked }))} className="w-3.5 h-3.5 accent-signal cursor-pointer" />
              <span className="text-xs text-ink-2">Missing data only</span>
            </label>
          </div>
          {activeFilters && (
            <div className="flex flex-col justify-end">
              <button type="button" onClick={() => setFilters(DEFAULT_FILTERS)} className="text-[10px] text-ink-3 hover:text-ink-2 transition-colors cursor-pointer">Clear filters</button>
            </div>
          )}
        </div>
      )}

      {/* ── Scrollable table ───────────────────────────────────────────────── */}
      <div ref={tableScrollCallbackRef} tabIndex={0} onKeyDown={handleTableKeyDown} aria-label={viewTitle ? `${viewTitle} tracks` : "Tracks"}
        className="flex-1 min-h-0 overflow-y-auto mt-2 focus:outline-none"
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropIndex(null); }}>
        {/* Fixed layout: widths come from the header, not from whichever rows are rendered —
            with virtual scrolling the rendered rows change, which made columns jump while scrolling */}
        <table className="w-full min-w-[760px] table-fixed border-collapse">
          <thead className="bg-panel sticky top-0 z-10">
            <tr className="border-b border-line">
              {ordered && <SortHeader col="order" label="#" {...sh} className="w-12" />}
              <th className="px-2 py-2 w-12" />
              <SortHeader col="title"     label="Title"    {...sh} />
              {showCol("waveform")  && <th className="px-2 py-2 text-left text-[11px] font-semibold text-ink-4 w-[120px]">Waveform</th>}
              <SortHeader col="artist"    label="Artist"   {...sh} className="w-[150px] xl:w-[170px]" />
              <SortHeader col="bpm"       label="BPM"      {...sh} className="w-[64px]" />
              <SortHeader col="key"       label="Key"      {...sh} className="w-[68px]" />
              <SortHeader col="energy"    label="Energy"   {...sh} className="w-[116px]" />
              <SortHeader col="genres"    label="Genres"   {...sh} className="w-[140px]" />
              {showCol("duration")  && <SortHeader col="duration"  label="Duration"   {...sh} className="w-[84px]" />}
              {showCol("year")      && <SortHeader col="year"      label="Year"       {...sh} className="w-[64px]" />}
              {showCol("comment")   && <SortHeader col="comment"   label="Comment"    {...sh} className="w-[200px]" />}
              {showCol("dateAdded") && <SortHeader col="dateAdded" label="Date added" {...sh} className="w-[104px]" />}
              {showCol("vibeTags")  && <th className="w-[150px] px-3 py-2 text-left text-[11px] font-semibold text-ink-4"><span className="flex items-center gap-1">Vibe <AiBadge /></span></th>}
              {showCol("moodTags")  && <th className="w-[150px] px-3 py-2 text-left text-[11px] font-semibold text-ink-4"><span className="flex items-center gap-1">Mood <AiBadge /></span></th>}
              {showCol("vocalType") && <th className="w-[96px] px-3 py-2 text-left text-[11px] font-semibold text-ink-4"><span className="flex items-center gap-1">Vocal <AiBadge /></span></th>}
              {showCol("playlists") && <th className="w-[180px] px-3 py-2 text-left text-[11px] font-semibold text-ink-4">Playlists</th>}
              <th className="px-3 py-2 w-10" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {vTopPad > 0 && <tr style={{ height: vTopPad }}><td colSpan={colCount} /></tr>}
            {rows.slice(vStart, vEnd).map((song, relIdx) => {
              const idx = vStart + relIdx;
              const missingFields = [...(song.bpm === 0 ? ["BPM"] : []), ...(!song.key || song.key === "Unknown" ? ["Key"] : []), ...(song.genres.length === 0 ? ["Genres"] : [])];
              const isMissing   = missingFields.length > 0;
              const isFirst     = idx === firstMissingIdx;
              const analyzing   = reanalyzing.has(song.file);
              const isSelected  = selected.has(song.file);
              const isPlaying   = nowPlayingFile === song.file;
              const cc = camelotColor(song.camelot);
              return (
                <tr
                  key={song.file}
                  ref={el => { if (isFirst) missingRowRef.current = el; if (relIdx === 0) measureRow(el); }}
                  className={`group transition-colors cursor-default select-none ${isSelected ? "bg-signal/10" : isPlaying ? "bg-signal/5" : "hover:bg-raised"}`}
                  style={dropIndex === idx ? { boxShadow: "inset 0 2px 0 var(--color-signal)" } : dropIndex === idx + 1 && idx === rows.length - 1 ? { boxShadow: "inset 0 -2px 0 var(--color-signal)" } : undefined}
                  draggable={!inlineEdit}
                  onDragStart={e => handleRowDragStart(e, song)}
                  onDragOver={e => handleRowDragOver(e, idx)}
                  onDrop={handleRowDrop}
                  onDragEnd={handleDragEnd}
                  aria-selected={isSelected}
                  onClick={e => { setInlineEdit(null); handleRowClick(e, song, idx); }}
                  onDoubleClick={() => playFrom(song)}
                  onContextMenu={e => handleRowContextMenu(e, song)}
                >
                  {ordered && (
                    <td className="px-2 py-1.5 w-10 text-right">
                      <span className={`text-xs tabular-nums ${canReorder ? "text-ink-4 cursor-grab" : "text-ink-5"}`} title={canReorder ? "Drag to reorder" : undefined}>
                        {(orderIndex.get(song.file) ?? 0) + 1}
                      </span>
                    </td>
                  )}
                  {/* Play indicator / album art */}
                  <td className="px-2 py-1.5 relative">
                    <AlbumArt filePath={song.filePath} />
                    {isPlaying && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded">
                        <span className="text-signal text-xs">▶</span>
                      </div>
                    )}
                  </td>
                  {/* Title + waveform + missing chips */}
                  <td className="px-3 py-1.5 min-w-[160px] max-w-[220px] xl:max-w-[300px]" onClick={e => e.stopPropagation()}>
                    {inlineEdit?.file === song.file && inlineEdit.field === 'title' ? (
                      <input autoFocus defaultValue={song.title} onBlur={e => { void handleSave(song.file, { title: e.target.value.trim() || song.title }); setInlineEdit(null); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setInlineEdit(null); }} className="w-full bg-transparent border-b border-signal text-sm text-ink outline-none pb-0.5" />
                    ) : (
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm text-ink truncate min-w-0 cursor-text hover:text-ink transition-colors" title={song.title} onClick={() => setInlineEdit({ file: song.file, field: 'title' })}>{displayTitle(song.title) || "—"}</span>
                        {isMissing && missingFields.map(f => <span key={f} className="flex-shrink-0 text-[10px] px-1 py-0.5 rounded bg-bad/15 text-bad border border-bad/30 leading-none font-medium whitespace-nowrap">No {f}</span>)}
                      </span>
                    )}
                  </td>
                  {showCol("waveform") && (
                    <td className="px-2 py-1.5">
                      {song.waveform && song.waveform.length > 0 && (
                        <WaveformBar waveform={song.waveform} frequencyWaveform={song.frequencyWaveform} vocalTimeline={song.vocalTimeline} height={20} className="opacity-70 group-hover:opacity-100 transition-opacity" />
                      )}
                    </td>
                  )}
                  <td className="px-3 py-1.5 max-w-[130px] xl:max-w-[160px]" onClick={e => e.stopPropagation()}>
                    {inlineEdit?.file === song.file && inlineEdit.field === 'artist' ? (
                      <input autoFocus defaultValue={song.artist} onBlur={e => { void handleSave(song.file, { artist: e.target.value.trim() || song.artist }); setInlineEdit(null); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setInlineEdit(null); }} className="w-full bg-transparent border-b border-signal text-sm text-ink-2 outline-none pb-0.5" />
                    ) : (
                      <span className="text-sm text-ink-2 block truncate cursor-text hover:text-ink transition-colors" onClick={() => setInlineEdit({ file: song.file, field: 'artist' })}>{song.artist || "—"}</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    <span className={`text-xs tabular-nums font-medium ${song.bpm === 0 ? "text-bad/70" : "text-ink-2"}`}>{song.bpm === 0 ? "—" : Math.round(song.bpm)}</span>
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {song.camelot && song.camelot !== "Unknown"
                      ? <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded" style={{ backgroundColor: cc + "26", color: cc, border: `1px solid ${cc}66` }} title={song.key}>{song.camelot}</span>
                      : <span className="text-[10px] text-bad/60">—</span>}
                  </td>
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <div className="w-12 h-1.5 bg-line rounded-full overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${Math.round(song.energy * 100)}%`, backgroundColor: energyColor(song.energy) }} />
                      </div>
                      <span className="text-[10px] text-ink-4 tabular-nums w-6">{Math.round(song.energy * 100)}</span>
                    </div>
                  </td>
                  <td className="px-3 py-1.5 max-w-[150px]"><span className="text-xs text-ink-3 block truncate">{song.genres.join(", ") || "—"}</span></td>
                  {showCol("duration")  && <td className="px-3 py-1.5 whitespace-nowrap"><span className="text-xs text-ink-4 tabular-nums">{song.duration != null ? fmt(song.duration) : "—"}</span></td>}
                  {showCol("year") && (
                    <td className="px-3 py-1.5 whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      {inlineEdit?.file === song.file && inlineEdit.field === 'year' ? (
                        <input autoFocus type="number" defaultValue={song.year ?? ''} onBlur={e => { const y = parseInt(e.target.value); void handleSave(song.file, { year: y > 0 ? y : undefined }); setInlineEdit(null); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setInlineEdit(null); }} className="w-16 bg-transparent border-b border-signal text-xs text-ink-4 outline-none tabular-nums pb-0.5" />
                      ) : (
                        <span className="text-xs text-ink-4 tabular-nums cursor-text hover:text-ink-2 transition-colors" onClick={() => setInlineEdit({ file: song.file, field: 'year' })}>{song.year ?? "—"}</span>
                      )}
                    </td>
                  )}
                  {showCol("comment") && (
                    <td className="px-3 py-1.5" onClick={e => e.stopPropagation()}>
                      {inlineEdit?.file === song.file && inlineEdit.field === 'comment' ? (
                        <input autoFocus defaultValue={song.comment ?? ''} onBlur={e => { void handleSave(song.file, { comment: e.target.value.trim() || undefined }); setInlineEdit(null); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setInlineEdit(null); }} className="w-full bg-transparent border-b border-signal text-xs text-ink-4 outline-none pb-0.5" />
                      ) : (
                        <span className="text-xs text-ink-4 block truncate cursor-text hover:text-ink-2 transition-colors" title={song.comment} onClick={() => setInlineEdit({ file: song.file, field: 'comment' })}>{song.comment || "—"}</span>
                      )}
                    </td>
                  )}
                  {showCol("dateAdded") && <td className="px-3 py-1.5 whitespace-nowrap"><span className="text-xs text-ink-4 tabular-nums">{song.dateAdded != null ? fmtDate(song.dateAdded) : "—"}</span></td>}
                  {showCol("vibeTags")  && <td className="px-3 py-1.5 max-w-[140px]"><span className="text-[10px] text-ink-3 block truncate">{song.semanticTags?.vibeTags.join(", ") || "—"}</span></td>}
                  {showCol("moodTags")  && <td className="px-3 py-1.5 max-w-[140px]"><span className="text-[10px] text-ink-3 block truncate">{song.semanticTags?.moodTags.join(", ") || "—"}</span></td>}
                  {showCol("vocalType") && <td className="px-3 py-1.5 whitespace-nowrap"><span className="text-[10px] text-ink-3">{song.semanticTags?.vocalType ?? "—"}</span></td>}
                  {showCol("playlists") && (() => {
                    const names = playlistNamesFor?.(song.file) ?? [];
                    return (
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        <span className={`text-xs tabular-nums ${names.length ? "text-signal-soft" : "text-ink-5"}`} title={names.length ? names.join("\n") : "Not in any playlist"}>
                          {names.length || "—"}
                        </span>
                      </td>
                    );
                  })()}
                  {/* Re-analyze */}
                  <td className="px-2 py-1.5">
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={e => { e.stopPropagation(); handleReanalyze(song); }}
                      className={`transition-opacity text-ink-4 hover:text-ink-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${isMissing || analyzing ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
                      title={isMissing ? `Re-analyze to fix: ${missingFields.join(", ")}` : "Re-analyze audio"}
                    >
                      <span
                        className="text-sm inline-block"
                        style={analyzing ? { animation: "spin 1s linear infinite", animationDirection: "reverse" } : undefined}
                      >↺</span>
                    </button>
                  </td>
                </tr>
              );
            })}
            {vBotPad > 0 && <tr style={{ height: vBotPad }}><td colSpan={colCount} /></tr>}
            {rows.length === 0 && (
              <tr><td colSpan={colCount} className="px-4 py-12 text-center text-sm text-ink-4">
                {songs.length === 0
                  ? (onReorder ? "This playlist is empty — drag tracks onto it in the sidebar, or right-click tracks → Add to playlist." : "No tracks here.")
                  : "No tracks match your search or filters."}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Get Info modal */}
      {infoSong && (
        <TrackInfoModal key={infoSong.file} song={infoSong} library={library} onClose={() => setInfoSong(null)} onSave={handleSave} onNavigate={setInfoSong} />
      )}

      {autoTagSongs && <AutoTagModal songs={autoTagSongs} onClose={() => setAutoTagSongs(null)} onSaved={onUpdateTrack} />}
      {qualitySong && <AudioQualityModal key={qualitySong.file} song={qualitySong} onClose={() => setQualitySong(null)} />}

      {/* Context menu */}
      {contextMenu && (
        <TrackContextMenu
          menu={contextMenu}
          selection={selected}
          onGetInfo={s => setInfoSong(s)}
          onPlay={playFrom}
          onPlayNext={onPlayNext}
          onPlayLater={onPlayLater}
          onReanalyze={handleReanalyze}
          onCheckQuality={setQualitySong}
          onAutoTag={startAutoTag}
          onSendToGenerator={onSendToGenerator}
          onDelete={handleDeleteSingle}
          onExportM3U={exportTrackM3U}
          onClose={() => setContextMenu(null)}
          playlistLibrary={playlistLibrary}
          lastPlaylist={lastPlaylist}
          containingSources={containingSources}
          onShowIn={onShowIn}
          onAddToPlaylist={onAddToPlaylist}
          onNewPlaylist={onNewPlaylistFromSelection}
          onRemoveFromView={onRemoveFromView ? (files => { onRemoveFromView(files); setSelected(new Set()); }) : undefined}
        />
      )}
    </div>
  );
}
