import { useState, useRef, useEffect } from 'react';
import type { SetTrack, DJPreferences, CurvePoint } from '../types';
import TrackRow from './TrackRow';
import { downloadM3U } from '../services/downloads';
import { downloadRekordboxXml } from '../services/downloads';
import { SpotifyIcon, RekordboxIcon, M3UIcon, CopyIcon } from './Icons';
import { parseCamelot, CAMELOT_TO_KEY } from '../lib/camelot';
import { chatComplete } from '../services/openAiApi';

export type FitLevel = 'good' | 'warn' | 'bad';

export interface FitInfo {
  level: FitLevel;
  reasons: string[];
}

// ─── Column definitions ────────────────────────────────────────────────────────

export type ColumnKey = 'time' | 'genre' | 'year' | 'comment' | 'dateAdded' | 'vibeTags' | 'moodTags' | 'vocalType' | 'waveform';

const OPTIONAL_COLUMNS: { key: ColumnKey; label: string }[] = [
  { key: 'time',      label: 'Time' },
  { key: 'genre',     label: 'Genre' },
  { key: 'year',      label: 'Year' },
  { key: 'dateAdded', label: 'Date Added' },
  { key: 'comment',   label: 'Comments' },
  { key: 'vibeTags',  label: 'Vibe Tags' },
  { key: 'moodTags',  label: 'Mood Tags' },
  { key: 'vocalType', label: 'Vocal Type' },
  { key: 'waveform',  label: 'Waveform' },
];

const LS_KEY = 'djfriend:visibleColumns';
const DEFAULT_VISIBLE: ColumnKey[] = ['time', 'genre'];

function loadVisibleColumns(): Set<ColumnKey> {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ColumnKey[];
      if (Array.isArray(parsed)) return new Set(parsed);
    }
  } catch { /* ignore */ }
  return new Set(DEFAULT_VISIBLE);
}

function saveVisibleColumns(cols: Set<ColumnKey>) {
  localStorage.setItem(LS_KEY, JSON.stringify(Array.from(cols)));
}

// ─── Transition hints ─────────────────────────────────────────────────────────

interface TransitionHint {
  icon: string;
  tip: string;
  color?: string;
}

export interface TransitionInfo {
  bpmDelta: number;
  bpmDir: string;
  bpmDeltaColor: string;
  hints: TransitionHint[];
}

function computeTransitionHints(prev: SetTrack, next: SetTrack): TransitionHint[] {
  const hints: TransitionHint[] = [];
  const eDelta = next.energy - prev.energy;

  if (eDelta > 0.2) {
    hints.push({ icon: '↑', color: '#22c55e', tip: 'Energy build — gradually open up the highs and layer in percussion before dropping the next track' });
  } else if (eDelta < -0.2) {
    hints.push({ icon: '↓', color: '#60a5fa', tip: 'Energy drop — sweep the highs with a filter and ease off the bass to soften the transition' });
  } else {
    hints.push({ icon: '→', color: '#9aa8ba', tip: 'Smooth blend — beatmatch and crossfade gradually for a seamless transition' });
  }

  const prevVocal = prev.semanticTags?.vocalType;
  const nextVocal = next.semanticTags?.vocalType;
  if (prevVocal && prevVocal !== 'instrumental') {
    hints.push({ icon: '🎤', tip: 'Outgoing vocal — start mixing out before vocals end for a clean exit' });
  } else if (nextVocal && nextVocal !== 'instrumental') {
    hints.push({ icon: '🎤', tip: 'Incoming vocal — let the intro play; avoid clashing with the first vocal phrase' });
  }

  return hints;
}

// ─── Fit scoring ───────────────────────────────────────────────────────────────

function computeFit(track: SetTrack, warnThreshold: number): FitInfo {
  const reasons: string[] = [];
  let worst: FitLevel = 'good';

  function flag(level: FitLevel, reason: string) {
    reasons.push(reason);
    if (level === 'bad') worst = 'bad';
    else if (worst !== 'bad') worst = 'warn';
  }

  const eDelta = Math.abs(track.energy - track.targetEnergy);
  if (eDelta > 0.35) flag('bad', `Energy ${(eDelta * 100).toFixed(0)}% off target`);
  else if (eDelta > warnThreshold) flag('warn', `Energy ${(eDelta * 100).toFixed(0)}% off target`);

  return { level: worst, reasons };
}

// ─── Props ─────────────────────────────────────────────────────────────────────

interface Props {
  tracks: SetTrack[];
  prefs: DJPreferences;
  curve?: CurvePoint[];
  libraryLoaded: boolean;
  energyCheckThreshold?: number;
  showRekordboxExport?: boolean;
  tipConfig?: import('../types').TipConfig;
  previewFile?: string | null;
  previewPlaying?: boolean;
  onPreview?: (filePath: string, seekTo?: number) => void;
  onSwapTrack: (index: number) => void;
  onToggleLock: (index: number) => void;
  onSetAllLocked?: (locked: boolean) => void;
  onRemoveTrack: (index: number) => void;
  onReorderTrack: (fromIdx: number, toIdx: number) => void;
  onUpdateTrack: (index: number, tags: { title?: string; artist?: string; genre?: string; bpm?: number; camelot?: string; key?: string; energy?: number }) => void;
  onExport?: () => void;
  onSendToRekordbox?: () => Promise<{ isFirstTime: boolean } | null>;
  onExportSpotify?: () => void;
  onSaveAsPlaylist?: () => void;
  onBulkReanalyze?: (indices: number[], bpmHint?: { min: number; max: number }) => Promise<void>;
  onBulkPatchBpm?: (indices: number[], multiplier: 2 | 0.5) => Promise<void>;
  isElectron?: boolean;
  isMacOS?: boolean;
  hasAttemptedGenerate?: boolean;
  hasAi?: boolean;
}

async function apiFetch(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

function totalDurationMinutes(tracks: SetTrack[]): number {
  const totalSecs = tracks.reduce((s, t) => s + (t.duration ?? 0), 0);
  return Math.round(totalSecs / 60);
}


// ─── Component ────────────────────────────────────────────────────────────────

export default function SetTracklist({ tracks, prefs, libraryLoaded, energyCheckThreshold = 0.12, showRekordboxExport, tipConfig, previewFile, previewPlaying, onPreview, onSwapTrack, onToggleLock, onSetAllLocked, onRemoveTrack, onReorderTrack, onUpdateTrack, onExport, onSendToRekordbox, onExportSpotify, onSaveAsPlaylist, isElectron = false, isMacOS = false, hasAttemptedGenerate = false, hasAi = false }: Props) {
  const [exportOpen, setExportOpen] = useState(false);
  const [rekordboxStatus, setRekordboxStatus] = useState<'idle' | 'sending' | 'done' | 'first-time'>('idle');
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [setStartTime, setSetStartTime] = useState<string>(''); // HH:MM
  const [actionsOpen, setActionsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Set<ColumnKey>>(loadVisibleColumns);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  // Global edit mode
  const [globalEditMode, setGlobalEditMode] = useState(false);
  const [editArtist, setEditArtist] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editGenre, setEditGenre] = useState('');
  const [editBpm, setEditBpm] = useState('');
  const [editCamelot, setEditCamelot] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editComment, setEditComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [aiTransitions, setAiTransitions] = useState<Map<number, string>>(new Map()); // slot index → explanation
  const [aiNarrative, setAiNarrative] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<'transitions' | 'narrative' | null>(null);
  const [globalEditError, setGlobalEditError] = useState<string | null>(null);

  async function generateAiTransitions() {
    if (tracks.length < 2) return;
    setAiLoading('transitions');
    try {
      const pairs = tracks.slice(0, -1).map((t, i) => {
        const n = tracks[i + 1];
        return `${i + 1}. "${t.title}" (${Math.round(t.bpm ?? 0)}BPM, ${t.camelot ?? '?'}, energy ${((t.energy ?? 0) * 100).toFixed(0)}%) → "${n.title}" (${Math.round(n.bpm ?? 0)}BPM, ${n.camelot ?? '?'}, energy ${((n.energy ?? 0) * 100).toFixed(0)}%)`;
      }).join('\n');
      const raw = await chatComplete([
        { role: 'system', content: 'You are a DJ transition analyst. For each track pair write exactly one sentence (10–18 words) explaining why the mix works or what to watch for. Return only a JSON array of strings.' },
        { role: 'user', content: `Explain these DJ transitions:\n${pairs}\n\nReturn JSON array with exactly ${tracks.length - 1} strings.` },
      ], { maxTokens: 60 * (tracks.length - 1) });
      const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim()) as string[];
      const map = new Map<number, string>();
      parsed.forEach((text, i) => map.set(i, text));
      setAiTransitions(map);
    } catch { /* silent */ }
    finally { setAiLoading(null); }
  }

  async function generateAiNarrative() {
    if (tracks.length < 2) return;
    setAiLoading('narrative');
    try {
      const tracklist = tracks.map((t, i) =>
        `${i + 1}. ${t.artist} — ${t.title} (${Math.round(t.bpm ?? 0)}BPM, ${t.camelot ?? '?'}, energy ${((t.energy ?? 0) * 100).toFixed(0)}%)`
      ).join('\n');
      const narrative = await chatComplete([
        { role: 'system', content: 'You write concise, evocative DJ set descriptions for booking emails and social posts. One paragraph, 60–80 words.' },
        { role: 'user', content: `Write a DJ set description for this tracklist:\n${tracklist}` },
      ], { maxTokens: 150 });
      setAiNarrative(narrative);
    } catch { /* silent */ }
    finally { setAiLoading(null); }
  }

  // Snapshots original BPMs so ×2/÷2 can be previewed live and Cancel can revert
  const originalBpmsRef = useRef<Map<number, number>>(new Map());
  const exportDropdownRef = useRef<HTMLDivElement>(null);
  const columnsDropdownRef = useRef<HTMLDivElement>(null);
  const actionsDropdownRef = useRef<HTMLDivElement>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);

  function openGlobalEdit() {
    originalBpmsRef.current = new Map(tracks.map((t, i) => [i, t.bpm]));
    setSelectedIndices(new Set(tracks.map((_, i) => i)));
    setEditArtist(''); setEditTitle(''); setEditGenre('');
    setEditBpm(''); setEditCamelot(''); setEditYear(''); setEditComment('');
    setGlobalEditMode(true);
    setActionsOpen(false);
  }

  function closeGlobalEdit() {
    // Revert any live BPM changes made by ×2/÷2 without saving
    for (const [idx, origBpm] of originalBpmsRef.current) {
      if (tracks[idx] && tracks[idx].bpm !== origBpm) {
        onUpdateTrack(idx, { bpm: origBpm });
      }
    }
    originalBpmsRef.current = new Map();
    setGlobalEditMode(false);
    setSelectedIndices(new Set());
  }

  function applyBpmMultiplier(multiplier: 2 | 0.5) {
    if (editBpm) {
      // Field has a value — just halve/double the field
      const v = parseFloat(editBpm);
      if (!isNaN(v) && v > 0) setEditBpm(String(Math.round(v * multiplier * 10) / 10));
    } else {
      // Apply to each selected track in real time
      for (const idx of selectedIndices) {
        const t = tracks[idx];
        if (!t || !(t.bpm > 0)) continue;
        onUpdateTrack(idx, { bpm: Math.round(t.bpm * multiplier * 10) / 10 });
      }
    }
  }

  async function saveGlobalEdit() {
    if (selectedIndices.size === 0) { originalBpmsRef.current = new Map(); setGlobalEditMode(false); setSelectedIndices(new Set()); return; }
    setSaving(true);
    setGlobalEditError(null);
    let failCount = 0;
    const fieldBpm = parseFloat(editBpm);
    const yearVal = parseInt(editYear, 10);
    const normalizedCamelot = editCamelot.trim().toUpperCase();
    const parsedCamelot = normalizedCamelot ? parseCamelot(normalizedCamelot) : null;

    for (const idx of selectedIndices) {
      const track = tracks[idx];
      if (!track) continue;
      const patch: Record<string, unknown> = {};
      if (editTitle.trim()) patch.title = editTitle.trim();
      if (editArtist.trim()) patch.artist = editArtist.trim();
      if (editGenre.trim()) patch.genres = editGenre.split(',').map(g => g.trim()).filter(Boolean);
      // BPM: field value overrides; otherwise persist any live ×2/÷2 change
      if (!isNaN(fieldBpm) && fieldBpm > 0) {
        patch.bpm = fieldBpm;
      } else {
        const origBpm = originalBpmsRef.current.get(idx);
        if (origBpm !== undefined && track.bpm !== origBpm) patch.bpm = track.bpm;
      }
      if (normalizedCamelot && parsedCamelot) { patch.camelot = normalizedCamelot; patch.key = CAMELOT_TO_KEY[normalizedCamelot.toLowerCase()] ?? ''; }
      if (!isNaN(yearVal) && yearVal > 0) patch.year = yearVal;
      if (editComment.trim()) patch.comment = editComment.trim();
      if (Object.keys(patch).length === 0) continue;
      try {
        await apiFetch('/api/track-meta', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: track.file, patch }) });
        onUpdateTrack(idx, {
          ...(patch.title ? { title: patch.title as string } : {}),
          ...(patch.artist ? { artist: patch.artist as string } : {}),
          ...(patch.genres ? { genre: (patch.genres as string[]).join(', ') } : {}),
          ...(patch.bpm != null ? { bpm: patch.bpm as number } : {}),
          ...(patch.camelot ? { camelot: patch.camelot as string, key: patch.key as string } : {}),
        });
      } catch { failCount++; }
    }
    setSaving(false);
    originalBpmsRef.current = new Map();
    setGlobalEditMode(false);
    setSelectedIndices(new Set());
    if (failCount > 0) {
      setGlobalEditError(`${failCount} track${failCount === 1 ? '' : 's'} failed to save`);
      setTimeout(() => setGlobalEditError(null), 5000);
    }
  }

  function toggleColumn(key: ColumnKey) {
    setVisibleColumns(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      saveVisibleColumns(next);
      return next;
    });
  }

  // Close export dropdown on outside click
  useEffect(() => {
    if (!exportOpen) return;
    function handleClick(e: MouseEvent) {
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [exportOpen]);

  // Close columns dropdown on outside click
  useEffect(() => {
    if (!columnsOpen) return;
    function handleClick(e: MouseEvent) {
      if (columnsDropdownRef.current && !columnsDropdownRef.current.contains(e.target as Node)) {
        setColumnsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [columnsOpen]);

  // Close actions dropdown on outside click
  useEffect(() => {
    if (!actionsOpen) return;
    function handleClick(e: MouseEvent) {
      if (actionsDropdownRef.current && !actionsDropdownRef.current.contains(e.target as Node)) {
        setActionsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [actionsOpen]);

  if (tracks.length === 0) {
    const isFilterBlocked = libraryLoaded && hasAttemptedGenerate;
    return (
      <div className="flex flex-col items-center justify-center py-16 text-[#9aa8ba] gap-3 text-center px-8">
        <span className="text-4xl">{isFilterBlocked ? '🔍' : '🎵'}</span>
        {!libraryLoaded ? (
          <p className="text-sm">Load a library above to get started.</p>
        ) : isFilterBlocked ? (
          <>
            <p className="text-sm text-[#9aa8ba]">No tracks matched your current settings.</p>
            <p className="text-[11px] text-[#a3b0c2] max-w-xs leading-relaxed">
              Try widening your BPM range, reducing genre filters, or switching source to Full Library.
            </p>
          </>
        ) : (
          <p className="text-sm">Hit ▶ to generate your set.</p>
        )}
      </div>
    );
  }

  const duration = totalDurationMinutes(tracks);
  const badFitCount = tracks.filter((t) =>
    computeFit(t, energyCheckThreshold).level === 'bad'
  ).length;
  const warnFitCount = tracks.filter((t) =>
    computeFit(t, energyCheckThreshold).level === 'warn'
  ).length;

  // Total column count for colSpan calculations
  const totalCols = 7 + visibleColumns.size + (globalEditMode ? 1 : 0);

  function scrollToFirstBadFit() {
    const el = tableContainerRef.current?.querySelector('[data-fit="bad"]');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return (
    <>
    {rekordboxStatus !== 'idle' && (
      <div className={`mx-1 mb-2 px-4 py-3 rounded-xl text-sm flex items-start gap-3 ${rekordboxStatus === 'first-time' ? 'bg-[#7c3aed]/15 border border-[#7c3aed]/40' : 'bg-[#26263c] border border-[#363650]'}`}>
        {rekordboxStatus === 'sending' && <span className="w-4 h-4 rounded-full border-2 border-[#7c3aed]/30 border-t-[#7c3aed] animate-spin shrink-0 mt-0.5" />}
        {rekordboxStatus === 'done'    && <span className="text-[#00e040] shrink-0">✓</span>}
        {rekordboxStatus === 'first-time' && <span className="text-[#a78bfa] shrink-0">↗</span>}
        <div>
          {rekordboxStatus === 'sending' && <span className="text-[#ccd6e2]">Sending to Rekordbox…</span>}
          {rekordboxStatus === 'done'    && <span className="text-[#ccd6e2]">Sent. Open Rekordbox and import from <code className="text-[#e2e8f0]">~/Music/rekordbox/rekordbox.xml</code></span>}
          {rekordboxStatus === 'first-time' && (
            <span className="text-[#e2e8f0]">
              File written to <code className="text-[#a78bfa]">~/Music/rekordbox/rekordbox.xml</code>
              <br /><span className="text-[#ccd6e2] text-xs">First time? In Rekordbox → Preferences → Advanced → set the rekordbox xml path to that file, then click the XML icon in the sidebar to import.</span>
            </span>
          )}
        </div>
      </div>
    )}
    <div className="flex flex-col gap-4">
      {/* Stats bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex flex-wrap gap-4 text-sm text-[#ccd6e2]">
          <span>
            <span className="text-[#e2e8f0] font-semibold">{tracks.length}</span> tracks
          </span>
          <span>
            <span className="text-[#e2e8f0] font-semibold">~{duration}</span>
            {prefs.setDuration != null && (
              <>
                <span className="text-[#9aa8ba]"> / </span>
                <span className="text-[#e2e8f0] font-semibold">{prefs.setDuration}</span>
              </>
            )}
            {' min'}
            {prefs.setDuration != null && Math.abs(duration - prefs.setDuration) >= 1 && (
              <span className={`ml-1.5 text-xs font-semibold ${duration > prefs.setDuration ? 'text-[#f59e0b]' : 'text-[#22c55e]'}`}>
                {duration > prefs.setDuration ? `+${duration - prefs.setDuration}` : `${duration - prefs.setDuration}`}
              </span>
            )}
          </span>
          {badFitCount > 0 && (
            <button
              onClick={scrollToFirstBadFit}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer border"
              style={{ color: '#ef4444', borderColor: '#ef444433', backgroundColor: '#ef444410' }}
              title="Jump to first track needing replacement"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#ef4444] flex-shrink-0" />
              {badFitCount} {badFitCount === 1 ? 'needs replacing' : 'need replacing'}
            </button>
          )}
          {warnFitCount > 0 && (
            <button
              onClick={() => {
                const el = tableContainerRef.current?.querySelector('[data-fit="warn"]');
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer border"
              style={{ color: '#f59e0b', borderColor: '#f59e0b33', backgroundColor: '#f59e0b10' }}
              title="Jump to first track with fit warnings"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#f59e0b] flex-shrink-0" />
              {warnFitCount} {warnFitCount === 1 ? 'fit issue' : 'fit issues'}
            </button>
          )}
          {hasAi && tracks.length >= 2 && (
            <>
              <button
                onClick={() => void generateAiTransitions()}
                disabled={aiLoading === 'transitions'}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50"
                style={{ color: '#a78bfa', borderColor: '#7c3aed44', backgroundColor: aiTransitions.size > 0 ? '#7c3aed22' : 'transparent' }}
                title="Generate AI transition explanations"
              >
                {aiLoading === 'transitions'
                  ? <span className="w-2 h-2 rounded-full border border-[#a78bfa]/40 border-t-[#a78bfa] animate-spin" />
                  : <span>✦</span>}
                {aiTransitions.size > 0 ? 'Refresh transitions' : 'AI transitions'}
              </button>
              <button
                onClick={() => void generateAiNarrative()}
                disabled={aiLoading === 'narrative'}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50"
                style={{ color: '#a78bfa', borderColor: '#7c3aed44', backgroundColor: aiNarrative ? '#7c3aed22' : 'transparent' }}
                title="Generate set narrative for booking emails"
              >
                {aiLoading === 'narrative'
                  ? <span className="w-2 h-2 rounded-full border border-[#a78bfa]/40 border-t-[#a78bfa] animate-spin" />
                  : <span>✦</span>}
                {aiNarrative ? 'Refresh narrative' : 'Set narrative'}
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Lock all / unlock all */}
          {onSetAllLocked && tracks.length > 0 && (() => {
            const anyUnlocked = tracks.some(t => !t.locked);
            return (
              <button
                onClick={() => onSetAllLocked(anyUnlocked)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#20202e] border border-[#363650] text-xs transition-colors cursor-pointer"
                style={{ color: anyUnlocked ? '#a6b5c8' : '#fbbf24', borderColor: anyUnlocked ? undefined : '#f59e0b44' }}
                title={anyUnlocked ? 'Lock all tracks' : 'Unlock all tracks'}
                aria-label={anyUnlocked ? 'Lock all' : 'Unlock all'}
              >
                {anyUnlocked
                  ? <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  : <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>}
                {anyUnlocked ? 'Lock all' : 'Unlock all'}
              </button>
            );
          })()}
          {/* Set start time clock */}
          <div className="flex items-center gap-1.5">
            <label className="text-[10px] text-[#9aa8ba] whitespace-nowrap" htmlFor="set-start-time">Starts at</label>
            <input
              id="set-start-time"
              type="time"
              value={setStartTime}
              onChange={e => setSetStartTime(e.target.value)}
              className="bg-[#20202e] border border-[#363650] rounded px-2 py-1 text-xs text-[#ccd6e2] focus:outline-none focus:border-[#7c3aed] cursor-pointer"
              aria-label="Set start time"
            />
          </div>
          {/* Column chooser */}
          <div className="relative" ref={columnsDropdownRef}>
            <button
              onClick={() => setColumnsOpen((o) => !o)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#20202e] border border-[#363650] text-xs text-[#ccd6e2] hover:border-[#7c3aed] hover:text-[#e2e8f0] transition-colors cursor-pointer"
              title="Show/hide columns"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
              </svg>
              Columns
            </button>
            {columnsOpen && (
              <div className="absolute right-0 top-full mt-1 z-20 min-w-[140px] rounded-md border border-[#363650] bg-[#20202e] shadow-lg overflow-hidden py-1">
                {OPTIONAL_COLUMNS.map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => toggleColumn(key)}
                    className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                  >
                    <span
                      className="w-3.5 h-3.5 rounded-sm border flex items-center justify-center flex-shrink-0 text-[9px]"
                      style={{
                        borderColor: visibleColumns.has(key) ? '#7c3aed' : '#363650',
                        backgroundColor: visibleColumns.has(key) ? '#7c3aed' : 'transparent',
                        color: '#fff',
                      }}
                    >
                      {visibleColumns.has(key) ? '✓' : ''}
                    </span>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Export */}
          <div className="relative" ref={exportDropdownRef}>
            <button
              onClick={() => setExportOpen((o) => !o)}
              disabled={tracks.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-md bg-[#20202e] border border-[#363650] text-sm text-[#ccd6e2] hover:border-[#7c3aed] hover:text-[#e2e8f0] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-[#363650] disabled:hover:text-[#ccd6e2]"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              Export
            </button>
            {exportOpen && (
              <div className="absolute right-0 top-full mt-1 z-10 min-w-[175px] rounded-md border border-[#363650] bg-[#20202e] shadow-lg overflow-hidden">
                <button
                  onClick={() => {
                    const text = tracks.map((t, i) =>
                      `${i + 1}. ${t.artist} — ${t.title}${t.bpm > 0 ? `  ${Math.round(t.bpm)} BPM` : ''}${t.camelot ? `  ${t.camelot}` : ''}`
                    ).join('\n');
                    void navigator.clipboard.writeText(text);
                    setExportOpen(false);
                  }}
                  className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                >
                  <CopyIcon size={14} className="shrink-0 opacity-60" />
                  Copy as text
                </button>
                <button
                  onClick={() => {
                    const OVERLAP = 120;
                    let cursorSec = 0;
                    const [startH, startM] = setStartTime
                      ? setStartTime.split(':').map(Number)
                      : [0, 0];
                    const startTotalMin = startH * 60 + startM;
                    const lines = tracks.map((t) => {
                      const elapsedMin = startTotalMin + Math.floor(cursorSec / 60);
                      const clockH = Math.floor(elapsedMin / 60) % 24;
                      const clockM = elapsedMin % 60;
                      const elapsedS = cursorSec % 60;
                      const ts = setStartTime
                        ? `${String(clockH).padStart(2, '0')}:${String(clockM).padStart(2, '0')}`
                        : (() => {
                            const h = Math.floor(cursorSec / 3600);
                            const m = Math.floor((cursorSec % 3600) / 60);
                            const s = cursorSec % 60;
                            return h > 0
                              ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
                              : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
                          })();
                      void elapsedS; // used only when no start time
                      const line = `${ts}  ${t.artist} — ${t.title}`;
                      cursorSec += Math.max(0, Math.round(t.duration ?? 210) - OVERLAP);
                      return line;
                    });
                    void navigator.clipboard.writeText(lines.join('\n'));
                    setExportOpen(false);
                  }}
                  className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                >
                  <CopyIcon size={14} className="shrink-0 opacity-60" />
                  {setStartTime ? 'Copy clock times' : 'Copy timestamps'}
                </button>
                {onSaveAsPlaylist && (
                  <button
                    onClick={() => { onSaveAsPlaylist(); setExportOpen(false); }}
                    className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                  >
                    <span className="w-3.5 shrink-0 text-center text-[#7c3aed]" aria-hidden>♫</span>
                    Save as Playlist
                  </button>
                )}
                <button
                  onClick={() => { downloadM3U(tracks); onExport?.(); setExportOpen(false); }}
                  className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                >
                  <M3UIcon size={14} className="shrink-0 opacity-60" />
                  Export as M3U
                </button>
                {showRekordboxExport && onSendToRekordbox && (
                  <button
                    onClick={async () => {
                      setRekordboxStatus('sending');
                      setExportOpen(false);
                      const result = await onSendToRekordbox();
                      if (result) setRekordboxStatus(result.isFirstTime ? 'first-time' : 'done');
                      else setRekordboxStatus('idle');
                      setTimeout(() => setRekordboxStatus('idle'), result?.isFirstTime ? 12000 : 3000);
                    }}
                    className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                  >
                    <RekordboxIcon size={14} className="shrink-0 opacity-60" />
                    Send to Rekordbox
                  </button>
                )}
                {showRekordboxExport && (
                  <button
                    onClick={() => { void downloadRekordboxXml(tracks); onExport?.(); setExportOpen(false); }}
                    className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                  >
                    <RekordboxIcon size={14} className="shrink-0 opacity-60 opacity-40" />
                    Download Rekordbox XML
                  </button>
                )}
                {onExportSpotify && (
                  <button
                    onClick={() => { onExportSpotify(); setExportOpen(false); }}
                    className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer border-t border-[#2c2c42]"
                  >
                    <SpotifyIcon size={14} className="shrink-0 text-[#1db954]" />
                    Export to Spotify
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Three-dots actions menu */}
          <div className="relative" ref={actionsDropdownRef}>
            <button
              onClick={() => setActionsOpen((o) => !o)}
              className={`flex items-center justify-center w-8 h-8 rounded-md border transition-colors cursor-pointer ${actionsOpen || globalEditMode ? 'border-[#7c3aed] bg-[#7c3aed22] text-[#a78bfa]' : 'bg-[#20202e] border-[#363650] text-[#ccd6e2] hover:border-[#7c3aed] hover:text-[#e2e8f0]'}`}
              title="More actions"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
            </button>
            {actionsOpen && (
              <div className="absolute right-0 top-full mt-1 z-20 min-w-[160px] rounded-md border border-[#363650] bg-[#20202e] shadow-lg overflow-hidden py-1">
                <button
                  onClick={openGlobalEdit}
                  className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-sm text-[#ccd6e2] hover:bg-[#26263c] hover:text-[#e2e8f0] transition-colors cursor-pointer"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  Edit
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Global edit form */}
      {globalEditMode && (
        <div className="rounded-xl bg-[#1c1c2e] border border-[#7c3aed]/40 px-4 py-3 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[#a78bfa]">Edit selected tracks</span>
              <span className="text-[10px] text-[#9aa8ba]">— leave fields empty to keep current values</span>
            </div>
            <div className="flex items-center gap-2">
              <input type="checkbox" className="w-3.5 h-3.5 accent-[#7c3aed] cursor-pointer"
                checked={selectedIndices.size === tracks.length && tracks.length > 0}
                onChange={e => setSelectedIndices(e.target.checked ? new Set(tracks.map((_, i) => i)) : new Set())}
                title="Select all" />
              <span className="text-[10px] text-[#9aa8ba]">{selectedIndices.size}/{tracks.length}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1 min-w-[140px]">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Artist</label>
              <input value={editArtist} onChange={e => setEditArtist(e.target.value)} placeholder="Keep current"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex flex-col gap-1 min-w-[140px]">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Title</label>
              <input value={editTitle} onChange={e => setEditTitle(e.target.value)} placeholder="Keep current"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex flex-col gap-1 min-w-[160px]">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Genre <span className="normal-case text-[#a3b0c2]">(comma-sep)</span></label>
              <input value={editGenre} onChange={e => setEditGenre(e.target.value)} placeholder="e.g. house, deep house"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">BPM</label>
              <div className="flex items-center gap-1">
                <input type="number" value={editBpm} onChange={e => setEditBpm(e.target.value)} placeholder="Keep"
                  className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-16 placeholder:text-[#a3b0c2]" />
                <button type="button" onClick={() => applyBpmMultiplier(2)}
                  className="px-1.5 py-1 text-[10px] rounded border border-[#363650] text-[#ccd6e2] hover:text-[#e2e8f0] hover:border-[#7c3aed] transition-colors cursor-pointer tabular-nums">×2</button>
                <button type="button" onClick={() => applyBpmMultiplier(0.5)}
                  className="px-1.5 py-1 text-[10px] rounded border border-[#363650] text-[#ccd6e2] hover:text-[#e2e8f0] hover:border-[#7c3aed] transition-colors cursor-pointer tabular-nums">÷2</button>
              </div>
            </div>
            <div className="flex flex-col gap-1 w-16">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Key</label>
              <input value={editCamelot} onChange={e => setEditCamelot(e.target.value)} placeholder="e.g. 7A"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs font-mono text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex flex-col gap-1 w-16">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Year</label>
              <input type="number" value={editYear} onChange={e => setEditYear(e.target.value)} placeholder="Keep"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex flex-col gap-1 min-w-[160px]">
              <label className="text-[10px] text-[#9aa8ba] uppercase tracking-wider">Comment</label>
              <input value={editComment} onChange={e => setEditComment(e.target.value)} placeholder="Keep current"
                className="bg-[#26263c] border border-[#363650] rounded px-2 py-1 text-xs text-[#e2e8f0] focus:outline-none focus:border-[#7c3aed] w-full placeholder:text-[#a3b0c2]" />
            </div>
            <div className="flex items-end gap-2 pb-0.5">
              <button onClick={() => void saveGlobalEdit()} disabled={saving || selectedIndices.size === 0}
                className="flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#7c3aed] text-white text-xs font-medium hover:bg-[#6d28d9] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer">
                {saving ? 'Saving…' : `Save ${selectedIndices.size > 0 ? `(${selectedIndices.size})` : ''}`}
              </button>
              <button onClick={closeGlobalEdit} disabled={saving}
                className="flex items-center gap-1 px-3 py-1.5 rounded-md border border-[#363650] text-[#ccd6e2] text-xs hover:text-[#e2e8f0] hover:border-[#64748b] disabled:opacity-50 transition-colors cursor-pointer">
                Cancel
              </button>
              {globalEditError && (
                <span className="text-xs text-[#ef4444] flex items-center gap-1">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                  {globalEditError}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="rounded-lg border border-[#2c2c42] overflow-hidden" ref={tableContainerRef}>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-[#1c1c2e] border-b border-[#2c2c42]">
                {globalEditMode && (
                  <th className="py-2 pl-3 pr-1 w-6">
                    <input type="checkbox" className="w-3.5 h-3.5 accent-[#7c3aed] cursor-pointer"
                      checked={selectedIndices.size === tracks.length && tracks.length > 0}
                      onChange={e => setSelectedIndices(e.target.checked ? new Set(tracks.map((_, i) => i)) : new Set())} />
                  </th>
                )}
                <th className="py-2 pl-4 pr-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider w-10">#</th>
                <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Track</th>
                {visibleColumns.has('time') && (
                  <th className="py-2 px-2 text-right text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider whitespace-nowrap">Time</th>
                )}
                <th className="py-2 px-2 text-right text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">BPM</th>
                <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Key</th>
                <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Energy</th>
                {visibleColumns.has('genre') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Genre</th>
                )}
                {visibleColumns.has('year') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Year</th>
                )}
                {visibleColumns.has('dateAdded') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider whitespace-nowrap">Added</th>
                )}
                {visibleColumns.has('comment') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Comments</th>
                )}
                {visibleColumns.has('vibeTags') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Vibe</th>
                )}
                {visibleColumns.has('moodTags') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Mood</th>
                )}
                {visibleColumns.has('vocalType') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Vocal</th>
                )}
                {visibleColumns.has('waveform') && (
                  <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Waveform</th>
                )}
                <th className="py-2 px-2 text-left text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider whitespace-nowrap">→ Transition</th>
                <th className="py-2 pl-2 pr-4 text-right text-[10px] font-semibold text-[#9aa8ba] uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody>
              {tracks.map((track, idx) => {
                const nextTrack = idx < tracks.length - 1 ? tracks[idx + 1] : null;

                // Transition row renders AFTER the current track (attached to the source)
                const bpmDelta = nextTrack && track.bpm > 0 && nextTrack.bpm > 0
                  ? Math.abs(nextTrack.bpm - track.bpm)
                  : 0;
                const bpmDir = nextTrack && track.bpm > 0 && nextTrack.bpm > 0
                  ? (track.bpm >= nextTrack.bpm ? '▲' : '▼')
                  : '';
                const bpmDeltaColor = bpmDelta <= 8 ? '#64748b' : bpmDelta <= 15 ? '#f59e0b' : '#ef4444';

                const transitionHints = nextTrack ? computeTransitionHints(track, nextTrack) : [];

                const transition: TransitionInfo | undefined = nextTrack
                  ? { bpmDelta, bpmDir, bpmDeltaColor, hints: transitionHints }
                  : undefined;

                const aiExplanation = aiTransitions.get(idx);
                return (
                  <>
                  <TrackRow
                    key={track.file}
                    track={track}
                    index={idx}
                    isSelected={selectedIndices.has(idx)}
                    onSelect={globalEditMode ? () => setSelectedIndices(prev => { const n = new Set(prev); if (n.has(idx)) n.delete(idx); else n.add(idx); return n; }) : undefined}
                    fitInfo={computeFit(track, energyCheckThreshold)}
                    transition={transition}
                    visibleColumns={visibleColumns}
                    totalCols={totalCols}
                    totalTracks={tracks.length}
                    tipConfig={tipConfig}
                    isPreviewPlaying={previewFile === track.filePath && (previewPlaying ?? false)}
                    onPreview={onPreview}
                    onSwap={() => onSwapTrack(idx)}
                    onToggleLock={() => onToggleLock(idx)}
                    onRemove={() => onRemoveTrack(idx)}
                    onUpdateTrack={(tags) => onUpdateTrack(idx, tags)}
                    onDragStart={() => setDraggingIdx(idx)}
                    onDragEnd={() => { setDraggingIdx(null); setDragOverIdx(null); }}
                    onDragOver={(e) => { e.preventDefault(); if (draggingIdx !== null && draggingIdx !== idx) setDragOverIdx(idx); }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggingIdx !== null && draggingIdx !== idx) {
                        onReorderTrack(draggingIdx, idx);
                      }
                      setDraggingIdx(null);
                      setDragOverIdx(null);
                    }}
                    isDragOver={dragOverIdx === idx}
                    isElectron={isElectron}
                    isMacOS={isMacOS}
                  />
                  {aiExplanation && nextTrack && (
                    <tr key={`ai-transition-${idx}`} className="border-b border-[#1e1e2e]">
                      <td colSpan={totalCols} className="px-4 py-1.5">
                        <div className="flex items-center gap-2 text-[11px] text-[#a78bfa]">
                          <span className="opacity-60">✦</span>
                          <span>{aiExplanation}</span>
                        </div>
                      </td>
                    </tr>
                  )}
                  </>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* AI narrative panel */}
      {aiNarrative && (
        <div className="rounded-xl border border-[#7c3aed]/30 bg-[#1c1c2e] px-4 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#a78bfa] flex items-center gap-1.5">
              <span>✦</span> Set narrative
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void navigator.clipboard.writeText(aiNarrative)}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] text-[#ccd6e2] hover:text-[#e2e8f0] border border-[#363650] hover:border-[#64748b] transition-colors cursor-pointer"
                title="Copy narrative"
              >
                <CopyIcon size={10} /> Copy
              </button>
              <button
                onClick={() => setAiNarrative(null)}
                className="text-[#9aa8ba] hover:text-[#ccd6e2] transition-colors cursor-pointer text-xs"
                title="Dismiss"
                aria-label="Dismiss narrative"
              >✕</button>
            </div>
          </div>
          <p className="text-sm text-[#e2e8f0] leading-relaxed">{aiNarrative}</p>
        </div>
      )}
    </div>

    </>
  );
}
