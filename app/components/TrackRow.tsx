import { useState, useEffect, useRef } from 'react';
import { RefreshCcw, Trash2, Pencil, Check, X, MoreVertical, RotateCcw, FolderOpen, Play, Pause, ExternalLink } from 'lucide-react';
import type { SetTrack } from '../types';
import { parseCamelot } from '../lib/camelot';
import { camelotColor } from '../lib/camelotColors';
import type { FitInfo, ColumnKey, TransitionInfo } from './SetTracklist';
import WaveformBar from './WaveformBar';

interface Props {
  track: SetTrack;
  index: number;
  fitInfo?: FitInfo;
  transition?: TransitionInfo;
  visibleColumns: Set<ColumnKey>;
  totalCols: number;
  totalTracks?: number;
  onSwap: () => void;
  onToggleLock: () => void;
  onRemove: () => void;
  onUpdateTrack: (tags: { title?: string; artist?: string; genre?: string; bpm?: number; camelot?: string; key?: string; energy?: number }) => void;
  tipConfig?: import('../types').TipConfig;
  isPreviewPlaying?: boolean;
  onPreview?: (filePath: string, seekTo?: number) => void;
  // drag-to-reorder
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  isDragOver?: boolean;
  isSelected?: boolean;
  onSelect?: () => void;
  isElectron?: boolean;
  isMacOS?: boolean;
}

import { CAMELOT_TO_KEY } from '../lib/camelot';
import { energyColor, theme } from '../lib/theme';

function energyBarColor(energy: number): string {
  return energyColor(energy);
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function fmtDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function camelotStep(num: number, delta: number): number {
  return ((num - 1 + delta + 120) % 12) + 1;
}

function getCompatibleKeys(camelot: string): {
  standard: string[];   // ±1 same letter + relative major/minor
  boost: string[];      // diagonal: ±1 with letter switch
  relax: string[];      // Major→Minor diagonal
  surge: string[];      // +2 clockwise: energy surge
  powerShift: string[]; // −5 (≡ +7 clockwise): dramatic lift
} {
  const parsed = parseCamelot(camelot);
  if (!parsed) return { standard: [], boost: [], relax: [], surge: [], powerShift: [] };
  const { num, letter } = parsed;
  const other = letter === 'A' ? 'B' : 'A';
  const prev = camelotStep(num, -1);
  const next = camelotStep(num,  1);
  const plus2 = camelotStep(num,  2);
  const minus5 = camelotStep(num, 7); // −5 CCW = +7 CW on 12-position wheel
  const diagonals = [`${next}${other}`, `${prev}${other}`];
  return {
    standard:   [`${prev}${letter}`, `${next}${letter}`, `${num}${other}`],
    boost:      letter === 'A' ? diagonals : [],
    relax:      letter === 'B' ? diagonals : [],
    surge:      [`${plus2}${letter}`],   // same mode, +2 positions — intentional energy jump
    powerShift: [`${minus5}${letter}`],  // same mode, −5 positions — dramatic but musical
  };
}

const TAG_COLORS = theme.tag;

function TagPill({ label, type }: { label: string; type: keyof typeof TAG_COLORS }) {
  const c = TAG_COLORS[type];
  return (
    <span
      className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      {label}
    </span>
  );
}

export default function TrackRow({ track, index, fitInfo, transition, visibleColumns, totalCols, totalTracks = 20, tipConfig, isPreviewPlaying = false, onPreview, onSwap, onToggleLock, onRemove, onUpdateTrack, onDragStart, onDragEnd, onDragOver, onDrop, isDragOver, isSelected, onSelect, isElectron = false, isMacOS = false }: Props) {
  const tc = tipConfig ?? { help: true, info: true, ai: true };
  // Open popups downward for top-half rows, upward for bottom-half rows
  const openDown = index < totalTracks / 2;
  const [showKeyTooltip, setShowKeyTooltip] = useState(false);
  const [showFitTooltip, setShowFitTooltip] = useState(false);
  const [showEnergyTooltip, setShowEnergyTooltip] = useState(false);
  const [showReasonTooltip, setShowReasonTooltip] = useState(false);
  const [hoverHintIdx, setHoverHintIdx] = useState<number | null>(null);
  const [showTags, setShowTags] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [swapFlash, setSwapFlash] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reanalyzeError, setReanalyzeError] = useState<string | null>(null);
  const [reanalyzing, setReanalyzing] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const bpmInputRef = useRef<HTMLInputElement>(null);

  const prevFileRef = useRef(track.file);
  useEffect(() => {
    if (prevFileRef.current !== track.file) {
      prevFileRef.current = track.file;
      setSwapFlash(true);
      const timer = setTimeout(() => setSwapFlash(false), 600);
      return () => clearTimeout(timer);
    }
  }, [track.file]);

  useEffect(() => {
    if (!menuOpen) return;
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [menuOpen]);

  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editGenre, setEditGenre] = useState('');
  const [editBpm, setEditBpm] = useState('');
  const [editCamelot, setEditCamelot] = useState('');
  const [inlineGenreEdit, setInlineGenreEdit] = useState(false);

  const barColor = energyBarColor(track.energy);
  const isLocal = Boolean(track.filePath);
  const isMp3 = track.filePath?.toLowerCase().endsWith('.mp3') ?? false;


  const { standard: compatibleKeys, boost: boostKeys, relax: relaxKeys, surge: surgeKeys, powerShift: powerShiftKeys } = getCompatibleKeys(track.camelot);

  function openEdit() {
    setEditTitle(track.title);
    setEditArtist(track.artist);
    setEditGenre(track.genres.join(', '));
    setEditBpm(track.bpm > 0 ? String(Math.round(track.bpm)) : '');
    setEditCamelot(track.camelot ?? '');
    setSaveError(null);
    setEditing(true);
  }

  function cancelEdit() {
    setEditing(false);
    setSaveError(null);
  }

  function handleRemove() {
    setRemoving(true);
    setTimeout(onRemove, 150);
  }

async function handleReanalyze() {
    if (!track.filePath || reanalyzing) return;
    setMenuOpen(false);
    setReanalyzing(true);
    try {
      const res = await fetch('/api/reanalyze-track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: track.filePath }),
      });
      const data = await res.json() as { ok?: boolean; bpm?: number; key?: string; camelot?: string; energy?: number; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'Reanalysis failed');
      onUpdateTrack({ bpm: data.bpm, key: data.key, camelot: data.camelot, energy: data.energy });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reanalysis failed';
      setReanalyzeError(msg);
      setTimeout(() => setReanalyzeError(null), 4000);
    } finally { setReanalyzing(false); }
  }

  async function saveEdit() {
    setSaving(true);
    setSaveError(null);
    try {
      const tags: { title?: string; artist?: string; genre?: string; bpm?: number; camelot?: string; key?: string } = {};
      if (editTitle.trim() !== track.title) tags.title = editTitle.trim();
      if (editArtist.trim() !== track.artist) tags.artist = editArtist.trim();
      const currentGenre = track.genres.join(', ');
      if (editGenre.trim() !== currentGenre) tags.genre = editGenre.trim();
      const newBpm = parseFloat(editBpm);
      if (!isNaN(newBpm) && newBpm !== track.bpm) tags.bpm = newBpm;
      const normalizedCamelot = editCamelot.trim().toUpperCase();
      if (normalizedCamelot !== (track.camelot ?? '').toUpperCase()) {
        const parsed = parseCamelot(normalizedCamelot);
        if (parsed || normalizedCamelot === '') {
          tags.camelot = parsed ? normalizedCamelot : '';
          tags.key = parsed ? (CAMELOT_TO_KEY[normalizedCamelot.toLowerCase()] ?? '') : '';
        }
      }

      if (Object.keys(tags).length > 0) {
        // Only persist to file for local MP3s — for web imports just update in-memory state
        if (isLocal && isMp3) {
          const fileTags = { title: tags.title, artist: tags.artist, genre: tags.genre, bpm: tags.bpm }
          const res = await fetch('/api/update-tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filePath: track.filePath, tags: fileTags }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({})) as { error?: string };
            throw new Error(err.error ?? 'Save failed');
          }
        }
        onUpdateTrack(tags);
      }
      setEditing(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function saveInlineGenre(value: string) {
    setInlineGenreEdit(false);
    const trimmed = value.trim();
    if (trimmed === track.genres.join(', ')) return;
    try {
      if (isLocal && isMp3) {
        const res = await fetch('/api/update-tags', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: track.filePath, tags: { genre: trimmed } }),
        });
        if (!res.ok) throw new Error('Save failed');
      }
      onUpdateTrack({ genre: trimmed });
    } catch { /* silently ignore */ }
  }

  const rowStyle: React.CSSProperties = {
    opacity: removing ? 0 : 1,
    transition: 'opacity 150ms, background-color 600ms',
  };

  return (
    <>
      <tr
        className={`border-b border-line group ${isSelected ? 'bg-signal/10' : swapFlash ? 'bg-green-900/20' : track.locked ? 'bg-warn/3' : 'hover:bg-raised'} ${isDragOver ? 'border-t-2 border-t-signal' : ''}`}
        style={rowStyle}
        data-fit={fitInfo && fitInfo.level !== 'good' ? fitInfo.level : undefined}
        draggable={!editing}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        {onSelect && (
          <td className="pl-3 pr-1 w-6" onClick={e => { e.stopPropagation(); onSelect(); }}>
            <input type="checkbox" checked={!!isSelected} onChange={onSelect} onClick={e => e.stopPropagation()}
              className="w-3.5 h-3.5 accent-signal cursor-pointer" />
          </td>
        )}
        {/* # */}
        <td className="py-3 pl-4 pr-2 w-10">
          <div className="relative flex items-center justify-start min-w-[20px]">
            <span
              className="group-hover:hidden text-ink-3 text-sm tabular-nums cursor-grab active:cursor-grabbing select-none"
              title="Drag to reorder"
            >
              {index + 1}
            </span>
            <div className="hidden group-hover:flex items-center gap-0.5">
              {track.filePath && onPreview ? (
                <button
                  onClick={() => onPreview(track.filePath!)}
                  className={`p-1 rounded flex items-center justify-center cursor-pointer transition-colors ${isPreviewPlaying ? 'text-ink bg-signal/13' : 'text-signal hover:text-ink hover:bg-signal/13'}`}
                  title={isPreviewPlaying ? 'Pause' : 'Play'}
                >
                  {isPreviewPlaying
                    ? <Pause size={12} fill="currentColor" />
                    : <Play size={12} fill="currentColor" />}
                </button>
              ) : isElectron && isMacOS ? (
                <button
                  onClick={() => void fetch('/api/play-in-music', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: track.filePath, artist: track.artist, title: track.title }) })}
                  className="p-1 rounded flex items-center justify-center text-signal hover:text-ink hover:bg-signal/13 cursor-pointer transition-colors"
                  title="Play in Apple Music"
                >
                  <Play size={12} fill="currentColor" />
                </button>
              ) : null}
            </div>
          </div>
        </td>

        {/* Title / Artist */}
        <td className="py-3 px-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {fitInfo && fitInfo.level !== 'good' && (
              <div className="relative flex-shrink-0">
                <span
                  className="cursor-default text-[10px] leading-none select-none block"
                  style={{ color: fitInfo.level === 'bad' ? 'var(--color-bad)' : 'var(--color-warn)' }}
                  onMouseEnter={() => setShowFitTooltip(true)}
                  onMouseLeave={() => setShowFitTooltip(false)}
                >
                  ●
                </span>
                {tc.ai && showFitTooltip && (
                  <div className={`absolute ${openDown ? 'top-full mt-1' : 'bottom-full mb-1'} left-0 z-50 w-56 rounded-md bg-line border border-line-2 px-3 py-2 shadow-lg pointer-events-none`}
                    style={{ borderColor: fitInfo.level === 'bad' ? 'color-mix(in srgb, var(--color-bad) 40%, transparent)' : 'color-mix(in srgb, var(--color-warn) 40%, transparent)' }}
                  >
                    <p className="text-[10px] font-semibold mb-1.5"
                      style={{ color: fitInfo.level === 'bad' ? 'var(--color-bad-soft)' : 'var(--color-warn-soft)' }}
                    >
                      {fitInfo.level === 'bad' ? 'Needs replacing' : 'Fit issues'}
                    </p>
                    <ul className="flex flex-col gap-1">
                      {fitInfo.reasons.map((r, i) => (
                        <li key={i} className="text-[11px] text-ink-2 flex items-start gap-1.5">
                          <span className="flex-shrink-0 mt-0.5"
                            style={{ color: fitInfo.level === 'bad' ? 'var(--color-bad)' : 'var(--color-warn)' }}
                          >·</span>
                          {r}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            <div
              className="min-w-0 relative"
              onMouseEnter={() => setShowReasonTooltip(true)}
              onMouseLeave={() => setShowReasonTooltip(false)}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="text-sm font-medium text-ink truncate">{track.title}</div>
                {track.spotifyOnly && (
                  <span className="shrink-0 text-[9px] px-1 py-0 rounded leading-4 font-medium" style={{ backgroundColor: 'color-mix(in srgb, var(--color-spotify) 13%, transparent)', color: 'var(--color-spotify)' }} title="Streaming via Spotify">
                    ▶ Spotify
                  </span>
                )}
                {track.vinylOnly && (
                  <span className="shrink-0 text-[9px] px-1 py-0 rounded leading-4 font-medium" style={{ backgroundColor: 'color-mix(in srgb, var(--color-warn) 13%, transparent)', color: 'var(--color-warn)' }} title="Vinyl only — BPM/key from AI, energy estimated">
                    ● Vinyl
                  </span>
                )}
              </div>
              <div className="text-xs text-ink-3 truncate">{track.artist}</div>
              {tc.ai && track.selectionReason && track.selectionReason.length > 0 && (() => {
                const qualityOrder = { good: 0, bonus: 1, ok: 2, info: 3, bad: 4 };
                const top2 = [...track.selectionReason]
                  .sort((a, b) => (qualityOrder[a.quality] ?? 5) - (qualityOrder[b.quality] ?? 5))
                  .slice(0, 2);
                return (
                  <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                    {top2.map((r, i) => {
                      const bg = r.quality === 'good' ? 'color-mix(in srgb, var(--color-good-deep) 25%, transparent)' : r.quality === 'bonus' ? 'color-mix(in srgb, var(--color-signal-strong) 25%, transparent)' : r.quality === 'ok' ? 'color-mix(in srgb, var(--color-warn-deep) 25%, transparent)' : r.quality === 'bad' ? 'color-mix(in srgb, var(--color-bad-deep) 25%, transparent)' : 'var(--color-raised-2)';
                      const color = r.quality === 'good' ? 'var(--color-good-soft)' : r.quality === 'bonus' ? 'var(--color-signal-soft)' : r.quality === 'ok' ? 'var(--color-warn-soft)' : r.quality === 'bad' ? 'var(--color-bad-soft)' : 'var(--color-ink-3)';
                      return (
                        <span key={i} className="text-[10px] px-1.5 py-0 rounded-full leading-4 whitespace-nowrap" style={{ backgroundColor: bg, color }}>
                          {r.text}
                        </span>
                      );
                    })}
                  </div>
                );
              })()}
              {tc.ai && showReasonTooltip && track.selectionReason && track.selectionReason.length > 0 && (
                <div className={`absolute left-0 ${openDown ? 'top-full mt-1' : 'bottom-full mb-1'} z-50 min-w-[220px] max-w-[300px] rounded-lg bg-line border border-line-2 px-3 py-2.5 shadow-xl pointer-events-none`}>
                  <div className="text-[9px] uppercase tracking-widest text-ink-3 mb-2">Why this track</div>
                  <ul className="flex flex-col gap-1.5">
                    {track.selectionReason.map((r, i) => {
                      const dot = r.quality === 'good' ? 'var(--color-good)' : r.quality === 'ok' ? 'var(--color-warn)' : r.quality === 'bad' ? 'var(--color-bad)' : r.quality === 'bonus' ? 'var(--color-signal-soft)' : 'var(--color-ink-5)';
                      const text = r.quality === 'good' ? 'var(--color-good-soft)' : r.quality === 'ok' ? 'var(--color-warn-soft)' : r.quality === 'bad' ? 'var(--color-bad-soft)' : r.quality === 'bonus' ? 'var(--color-signal-soft)' : 'var(--color-ink-3)';
                      return (
                        <li key={i} className="flex items-center gap-2 text-[11px]">
                          <span className="flex-shrink-0 w-1.5 h-1.5 rounded-full" style={{ backgroundColor: dot }} />
                          <span style={{ color: text }}>{r.text}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </td>

        {/* Duration — optional */}
        {visibleColumns.has('time') && (
          <td className="py-3 px-2 text-ink-2 text-xs tabular-nums whitespace-nowrap text-right">
            {track.duration != null ? formatDuration(track.duration) : '—'}
          </td>
        )}

        {/* BPM — click to edit */}
        <td className="py-3 px-2 text-xs tabular-nums whitespace-nowrap text-right">
          <span
            className="text-ink-2 hover:text-signal-soft hover:underline cursor-pointer transition-colors"
            title="Click to edit BPM"
            onClick={() => { if (!editing) openEdit(); setTimeout(() => bpmInputRef.current?.focus(), 50); }}
          >
            {track.bpm > 0 ? track.bpm.toFixed(0) : '—'}
          </span>
          {transition && transition.bpmDelta > 0 && (
            <span className="ml-1 text-[9px] font-mono tabular-nums" style={{ color: transition.bpmDeltaColor }}>
              {transition.bpmDir}{Math.round(transition.bpmDelta)}
            </span>
          )}
        </td>

        {/* Camelot key */}
        <td className="py-3 px-2 whitespace-nowrap">
          <div className="relative inline-block">
            {track.camelot ? (
              <span
                className="inline-block px-2 py-0.5 rounded text-xs font-mono font-semibold cursor-default"
                style={{ backgroundColor: camelotColor(track.camelot) + '26', color: camelotColor(track.camelot), border: `1px solid ${camelotColor(track.camelot)}66` }}
                onMouseEnter={() => setShowKeyTooltip(true)}
                onMouseLeave={() => setShowKeyTooltip(false)}
              >
                {track.camelot}
              </span>
            ) : (
              <button
                onClick={openEdit}
                className="inline-block px-2 py-0.5 rounded text-xs font-mono font-semibold border border-dashed border-line-2 text-ink-3 hover:border-signal hover:text-signal transition-colors cursor-pointer"
                title="Key unknown — click to edit"
              >
                ?
              </button>
            )}
            {tc.info && showKeyTooltip && track.camelot && (
              <div className={`absolute left-full ${openDown ? 'top-0' : 'bottom-0'} ml-2 z-50 rounded-md bg-line border border-line-2 px-3 py-2.5 text-xs text-ink shadow-lg pointer-events-none whitespace-nowrap flex flex-col gap-1.5 min-w-[160px]`}>
                <div className="text-[9px] uppercase tracking-widest text-ink-3 mb-0.5">Next key options</div>
                {compatibleKeys.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-ink-3">Compatible</span>
                    <span className="font-mono text-ink-2">{compatibleKeys.join('  ')}</span>
                  </div>
                )}
                {boostKeys.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-warn">Energy boost ↑</span>
                    <span className="font-mono text-warn-soft">{boostKeys.join('  ')}</span>
                  </div>
                )}
                {relaxKeys.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-info">Relax ↓</span>
                    <span className="font-mono text-info-soft">{relaxKeys.join('  ')}</span>
                  </div>
                )}
                {surgeKeys.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-signal-soft">Energy surge +2</span>
                    <span className="font-mono text-signal-soft">{surgeKeys.join('  ')}</span>
                  </div>
                )}
                {powerShiftKeys.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[#f472b6]">Power shift −5</span>
                    <span className="font-mono text-[#f9a8d4]">{powerShiftKeys.join('  ')}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </td>

        {/* Energy bar */}
        <td className="py-3 px-2 pr-4">
          <div
            className="relative"
            onMouseEnter={() => setShowEnergyTooltip(true)}
            onMouseLeave={() => setShowEnergyTooltip(false)}
          >
            <div
              className="relative rounded-full bg-line"
              style={{ width: 72, height: 5 }}
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.min(track.energy * 100, 100).toFixed(1)}%`,
                  backgroundColor: barColor,
                }}
              />
              <div
                className="absolute top-1/2 -translate-y-1/2 pointer-events-none"
                style={{
                  left: `${Math.min(Math.max(track.targetEnergy * 100, 0), 100).toFixed(1)}%`,
                  width: 1,
                  height: 6,
                  backgroundColor: 'rgba(255,255,255,0.7)',
                  transform: 'translate(-50%, -50%)',
                }}
              />
            </div>
            {tc.info && showEnergyTooltip && (
              <div className={`absolute ${openDown ? 'top-full mt-1' : 'bottom-full mb-2'} left-1/2 -translate-x-1/2 z-50 rounded bg-line border border-line-2 px-2 py-1 text-[11px] text-ink shadow-lg pointer-events-none whitespace-nowrap flex flex-col gap-0.5`}>
                <span>Energy <span style={{ color: barColor }}>{Math.round(track.energy * 100)}</span></span>
                <span className="text-ink-3">Target {Math.round(track.targetEnergy * 100)}</span>
              </div>
            )}
          </div>
        </td>

        {/* Genre — optional, inline editable */}
        {visibleColumns.has('genre') && (
          <td className="py-3 px-2" onClick={e => e.stopPropagation()}>
            {inlineGenreEdit ? (
              <input
                autoFocus
                defaultValue={track.genres.join(', ')}
                onBlur={e => { void saveInlineGenre(e.target.value); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setInlineGenreEdit(false);
                }}
                className="w-full min-w-[100px] bg-transparent border-b border-signal text-[10px] text-ink outline-none pb-0.5"
              />
            ) : (
              <span
                className={`text-[10px] truncate max-w-[140px] block cursor-text hover:text-ink-2 ${track.genresFromSpotify ? 'text-line-2 italic' : 'text-ink-3'}`}
                title={(track.genres.length > 0 ? track.genres.join(', ') : '—') + (track.genresFromSpotify ? ' (from Spotify, may be inaccurate)' : '') + ' · click to edit'}
                onClick={() => { setEditGenre(track.genres.join(', ')); setInlineGenreEdit(true); }}
              >
                {track.genres.length > 0
                  ? <>{track.genres.slice(0, 2).join(' · ')}{track.genresFromSpotify && <span className="ml-0.5 opacity-50">~</span>}</>
                  : <span className="text-ink-3">—</span>}
              </span>
            )}
          </td>
        )}

        {/* Year — optional */}
        {visibleColumns.has('year') && (
          <td className="py-3 px-2 text-ink-3 text-xs tabular-nums">
            {track.year ?? <span className="text-ink-3">—</span>}
          </td>
        )}

        {/* Comments — optional */}
        {visibleColumns.has('comment') && (
          <td className="py-3 px-2 max-w-[180px]">
            {track.comment ? (
              <span className="text-[10px] text-ink-3 truncate block" title={track.comment}>
                {track.comment}
              </span>
            ) : (
              <span className="text-[10px] text-ink-3">—</span>
            )}
          </td>
        )}

        {/* Date Added — optional */}
        {visibleColumns.has('dateAdded') && (
          <td className="py-3 px-2 whitespace-nowrap">
            <span className="text-[10px] text-ink-3 tabular-nums">
              {track.dateAdded != null ? fmtDate(track.dateAdded) : <span className="text-ink-3">—</span>}
            </span>
          </td>
        )}

        {/* Vibe Tags — optional */}
        {visibleColumns.has('vibeTags') && (
          <td className="py-3 px-2 max-w-[140px]">
            <span className="text-[10px] text-ink-3 truncate block">
              {track.semanticTags?.vibeTags.join(', ') || <span className="text-ink-3">—</span>}
            </span>
          </td>
        )}

        {/* Mood Tags — optional */}
        {visibleColumns.has('moodTags') && (
          <td className="py-3 px-2 max-w-[140px]">
            <span className="text-[10px] text-ink-3 truncate block">
              {track.semanticTags?.moodTags.join(', ') || <span className="text-ink-3">—</span>}
            </span>
          </td>
        )}

        {/* Vocal Type — optional */}
        {visibleColumns.has('vocalType') && (
          <td className="py-3 px-2 whitespace-nowrap">
            <span className="text-[10px] text-ink-3">
              {track.semanticTags?.vocalType ?? <span className="text-ink-3">—</span>}
            </span>
          </td>
        )}

        {/* Waveform — optional */}
        {visibleColumns.has('waveform') && (
          <td className="py-3 px-2" style={{ minWidth: 120 }}>
            {track.waveform && track.waveform.length > 0 ? (
              <WaveformBar waveform={track.waveform} frequencyWaveform={track.frequencyWaveform} vocalTimeline={track.vocalTimeline} height={20} className="opacity-70 group-hover:opacity-100 transition-opacity" />
            ) : (
              <span className="text-[10px] text-ink-3">—</span>
            )}
          </td>
        )}

        {/* Transition → next track */}
        <td className="py-3 px-2 whitespace-nowrap">
          {transition ? (
            <div className="flex items-center gap-1.5">
              {transition.bpmDelta > 0 && (
                <span
                  style={{
                    fontSize: '10px',
                    color: transition.bpmDeltaColor,
                    fontVariantNumeric: 'tabular-nums',
                    letterSpacing: '0.02em',
                  }}
                >
                  {transition.bpmDir}{Math.round(transition.bpmDelta)}
                </span>
              )}
              {transition.hints.map((hint, hi) => (
                <span
                  key={hi}
                  className="relative inline-block"
                  onMouseEnter={() => setHoverHintIdx(hi)}
                  onMouseLeave={() => setHoverHintIdx(null)}
                  style={{
                    fontSize: '11px',
                    color: hint.color ?? 'var(--color-ink-5)',
                    cursor: 'default',
                    opacity: 0.7,
                    lineHeight: 1,
                    userSelect: 'none',
                  }}
                >
                  {hint.icon}
                  {tc.ai && hoverHintIdx === hi && hint.tip && (
                    <div className={`absolute ${openDown ? 'top-full mt-1' : 'bottom-full mb-2'} right-0 z-50 rounded bg-line border border-line-2 px-2 py-1 text-[11px] text-ink shadow-lg pointer-events-none w-max max-w-[220px] leading-snug`}>
                      {hint.tip}
                    </div>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-[10px] text-ink-3">—</span>
          )}
        </td>

        {/* Actions — kebab menu */}
        <td className="py-3 pl-2 pr-4 text-right">
          <div className="relative flex items-center justify-end gap-1" ref={menuRef}>
            {/* Active state indicators (small dots) */}
            {track.locked && <span className="w-1.5 h-1.5 rounded-full bg-warn flex-shrink-0" title="Locked" />}
            {(showTags || editing) && <span className="w-1.5 h-1.5 rounded-full bg-signal flex-shrink-0" title="Panel open" />}
            {reanalyzing && <span className="text-[10px] text-ink-3 animate-pulse">…</span>}
            {reanalyzeError && <span className="text-[10px] text-bad max-w-[120px] truncate" title={reanalyzeError}>⚠ {reanalyzeError}</span>}

            <button
              onClick={() => setMenuOpen(o => !o)}
              title="Track actions"
              aria-label="Track actions"
              className={`px-2 py-1 rounded-md border transition-colors cursor-pointer ${menuOpen ? 'border-signal bg-signal/13 text-signal-soft' : 'border-line-2 bg-raised text-ink-3 hover:border-signal hover:text-ink'}`}
            >
              <MoreVertical size={14} />
            </button>

            {menuOpen && (
              <div className={`absolute right-0 ${openDown ? 'top-full mt-1' : 'bottom-full mb-1'} z-30 min-w-[175px] rounded-md border border-line-2 bg-raised shadow-xl overflow-hidden py-1`}>

                {/* ── Lock ── */}
                <button
                  onClick={() => { onToggleLock(); setMenuOpen(false); }}
                  className={`w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs transition-colors cursor-pointer ${track.locked ? 'text-warn-soft hover:bg-warn/5' : 'text-ink-2 hover:bg-raised-2 hover:text-ink'}`}
                >
                  <span className="w-3.5 text-center">{track.locked ? '🔒' : '🔓'}</span>
                  {track.locked ? 'Unlock track' : 'Lock track'}
                </button>

                <div className="h-px bg-line my-1" />

                {/* ── Play / Open ── */}
                {isElectron && isMacOS && (
                  <button
                    onClick={() => { setMenuOpen(false); void fetch('/api/play-in-music', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: track.filePath, artist: track.artist, title: track.title }) }); }}
                    className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer"
                  >
                    <Play size={13} className="w-3.5 flex-shrink-0" />
                    Play in Apple Music
                  </button>
                )}

                {track.spotifyId && (
                  <a
                    href={`https://open.spotify.com/track/${track.spotifyId}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setMenuOpen(false)}
                    className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-raised-2 hover:text-spotify transition-colors cursor-pointer"
                  >
                    <ExternalLink size={13} className="w-3.5 flex-shrink-0" />
                    Open in Spotify
                  </a>
                )}

                <div className="h-px bg-line my-1" />

                {/* ── Edit / Swap / File ops ── */}
                <button
                  onClick={() => { if (editing) cancelEdit(); else openEdit(); setMenuOpen(false); }}
                  className={`w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs transition-colors cursor-pointer ${editing ? 'text-signal-soft bg-signal/5' : 'text-ink-2 hover:bg-raised-2 hover:text-ink'}`}
                >
                  <Pencil size={13} className="w-3.5 flex-shrink-0" />
                  {editing ? 'Close editor' : 'Edit tags'}
                </button>

                <button
                  onClick={() => { onSwap(); setMenuOpen(false); }}
                  className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer"
                >
                  <RefreshCcw size={13} className="w-3.5 flex-shrink-0" />
                  Swap track
                </button>

{track.filePath && (
                  <button
                    onClick={() => void handleReanalyze()}
                    disabled={reanalyzing}
                    className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <RotateCcw size={13} className="w-3.5 flex-shrink-0" />
                    {reanalyzing ? 'Reanalyzing…' : 'Re-analyze'}
                  </button>
                )}

                {track.filePath && (
                  <button
                    onClick={() => { setMenuOpen(false); void fetch('/api/reveal-in-finder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: track.filePath }) }); }}
                    className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer"
                  >
                    <FolderOpen size={13} className="w-3.5 flex-shrink-0" />
                    Reveal in Finder
                  </button>
                )}

                {/* ── Info panels ── */}
                {track.semanticTags && (
                  <div className="h-px bg-line my-1" />
                )}

                {track.semanticTags && (
                  <button
                    onClick={() => { setShowTags(s => !s); setMenuOpen(false); }}
                    className={`w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs transition-colors cursor-pointer ${showTags ? 'text-signal-soft bg-signal/5' : 'text-ink-2 hover:bg-raised-2 hover:text-ink'}`}
                  >
                    <span className="w-3.5 text-center text-[11px]">✦</span>
                    {showTags ? 'Hide AI tags' : 'Show AI tags'}
                  </button>
                )}

                <div className="h-px bg-line my-1" />

                {/* ── Remove ── */}
                <button
                  onClick={() => { setMenuOpen(false); handleRemove(); }}
                  className="w-full text-left flex items-center gap-2.5 px-3 py-2 text-xs text-bad/60 hover:bg-bad/8 hover:text-bad transition-colors cursor-pointer"
                >
                  <Trash2 size={13} className="w-3.5 flex-shrink-0" />
                  Remove
                </button>
              </div>
            )}
          </div>
        </td>
      </tr>

      {/* AI tags row */}
      {showTags && track.semanticTags && (
        <tr className="border-b border-line bg-well">
          <td colSpan={totalCols} className="px-4 py-2.5">
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {track.semanticTags.vibeTags.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] uppercase tracking-widest text-ink-3">Vibe</span>
                  <div className="flex gap-1 flex-wrap">{track.semanticTags.vibeTags.map(t => <TagPill key={t} label={t} type="vibe" />)}</div>
                </div>
              )}
              {track.semanticTags.moodTags.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] uppercase tracking-widest text-ink-3">Mood</span>
                  <div className="flex gap-1 flex-wrap">{track.semanticTags.moodTags.map(t => <TagPill key={t} label={t} type="mood" />)}</div>
                </div>
              )}
              {track.semanticTags.venueTags.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] uppercase tracking-widest text-ink-3">Venue</span>
                  <div className="flex gap-1 flex-wrap">{track.semanticTags.venueTags.map(t => <TagPill key={t} label={t} type="venue" />)}</div>
                </div>
              )}
              {track.semanticTags.timeOfNightTags.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] uppercase tracking-widest text-ink-3">Time</span>
                  <div className="flex gap-1 flex-wrap">{track.semanticTags.timeOfNightTags.map(t => <TagPill key={t} label={t} type="time" />)}</div>
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <span className="text-[9px] uppercase tracking-widest text-ink-3">Vocal</span>
                <TagPill label={track.semanticTags.vocalType} type="vocal" />
              </div>
            </div>
          </td>
        </tr>
      )}

      {/* Inline edit row */}
      {editing && (
        <tr className="border-b border-line bg-raised">
          <td colSpan={totalCols} className="px-4 py-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1 min-w-[160px]">
                <label className="text-[10px] text-ink-3 uppercase tracking-wider">Title</label>
                <input
                  value={editTitle}
                  onChange={e => setEditTitle(e.target.value)}
                  className="bg-raised-2 border border-line-2 rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal w-full"
                />
              </div>
              <div className="flex flex-col gap-1 min-w-[140px]">
                <label className="text-[10px] text-ink-3 uppercase tracking-wider">Artist</label>
                <input
                  value={editArtist}
                  onChange={e => setEditArtist(e.target.value)}
                  className="bg-raised-2 border border-line-2 rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal w-full"
                />
              </div>
              <div className="flex flex-col gap-1 min-w-[160px]">
                <label className="text-[10px] text-ink-3 uppercase tracking-wider">Genre <span className="normal-case text-ink-3">(comma-separated)</span></label>
                <input
                  value={editGenre}
                  onChange={e => setEditGenre(e.target.value)}
                  placeholder="e.g. house, deep house"
                  className="bg-raised-2 border border-line-2 rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal w-full"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] text-ink-3 uppercase tracking-wider">BPM</label>
                <div className="flex items-center gap-1">
                  <input
                    ref={bpmInputRef}
                    type="number"
                    value={editBpm}
                    onChange={e => setEditBpm(e.target.value)}
                    className="bg-raised-2 border border-line-2 rounded px-2 py-1 text-xs text-ink focus:outline-none focus:border-signal w-16"
                  />
                  <button type="button" onClick={() => { const v = parseFloat(editBpm); if (!isNaN(v) && v > 0) setEditBpm(String(Math.round(v * 2))); }}
                    className="px-1.5 py-1 text-[10px] rounded border border-line-2 text-ink-2 hover:text-ink hover:border-signal transition-colors cursor-pointer tabular-nums">
                    ×2
                  </button>
                  <button type="button" onClick={() => { const v = parseFloat(editBpm); if (!isNaN(v) && v > 0) setEditBpm(String(Math.round(v / 2))); }}
                    className="px-1.5 py-1 text-[10px] rounded border border-line-2 text-ink-2 hover:text-ink hover:border-signal transition-colors cursor-pointer tabular-nums">
                    ÷2
                  </button>
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] text-ink-3 uppercase tracking-wider">Key {editCamelot && <span className="font-mono normal-case text-signal-soft">{editCamelot.toUpperCase()}</span>}</label>
                <div className="flex flex-col gap-0.5">
                  {(['B', 'A'] as const).map(letter => (
                    <div key={letter} className="flex gap-0.5">
                      {Array.from({ length: 12 }, (_, i) => {
                        const num = i + 1;
                        const key = `${num}${letter}`;
                        const active = editCamelot.toUpperCase() === key;
                        const cc = camelotColor(key);
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setEditCamelot(key)}
                            className="w-6 h-5 rounded text-[9px] font-mono font-semibold transition-all cursor-pointer"
                            style={{
                              backgroundColor: active ? cc : cc + '18',
                              color: active ? '#fff' : cc,
                              border: `1px solid ${active ? cc : cc + '44'}`,
                            }}
                            title={CAMELOT_TO_KEY[key.toLowerCase()] ?? key}
                          >
                            {num}
                          </button>
                        );
                      })}
                      <span className="text-[9px] text-ink-3 ml-0.5 self-center">{letter}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex items-end gap-2 pb-0.5">
                <button
                  onClick={() => void saveEdit()}
                  disabled={saving}
                  className="flex items-center gap-1 px-3 py-1 rounded-md bg-signal text-on-signal text-xs font-medium hover:bg-signal-strong disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Check size={12} />
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  onClick={cancelEdit}
                  disabled={saving}
                  className="flex items-center gap-1 px-3 py-1 rounded-md border border-line-2 text-ink-2 text-xs hover:text-ink hover:border-ink-5 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <X size={12} />
                  Cancel
                </button>
                {saveError && <span className="text-xs text-bad">{saveError}</span>}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
