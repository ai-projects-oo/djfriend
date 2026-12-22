import { useState } from "react";
import { displayTitle } from "../lib/displayTitle";
import EmptyState from "./EmptyState";
import type { HistoryEntry, SetTrack, CurvePoint } from "../types";
import { camelotColor } from "../lib/camelotColors";
import { buildSvgPath } from "../lib/curveInterpolation";
import { downloadM3U } from "../services/downloads";
import { downloadRekordboxXml } from "../services/downloads";
import { computeSetScore, SCORE_THRESHOLDS } from "../lib/setScore";

import { SpotifyIcon, RekordboxIcon, M3UIcon } from "./Icons";
import { ARC_PRESETS } from "./EnergyCurveEditor";
import { palette } from '../lib/theme';

type SortOrder = 'newest' | 'best-rated';

interface HistoryTabProps {
  history: HistoryEntry[];
  setHistory: React.Dispatch<React.SetStateAction<HistoryEntry[]>>;
  setImportHistory: React.Dispatch<React.SetStateAction<import("../types").ImportEntry[]>>;
  expandedHistoryId: string | null;
  setExpandedHistoryId: React.Dispatch<React.SetStateAction<string | null>>;
  openHistoryExportId: string | null;
  setOpenHistoryExportId: React.Dispatch<React.SetStateAction<string | null>>;
  historyExportRef: React.RefObject<HTMLDivElement | null>;
  showRekordboxExport?: boolean;
  startSpotifyExport?: (tracks: SetTrack[], playlistName: string) => Promise<void>;
  handleRenameEntry: (id: string, newName: string) => void;
  handleRateEntry: (id: string, rating: 1 | 2 | 3 | 4 | 5 | null) => void;
  handleNoteEntry: (id: string, notes: string) => void;
  onLoadEntry: (entry: HistoryEntry) => void;
  /** Switches to the Set Generator (empty-state action) */
  onGoGenerate?: () => void;
  /** Plays tracks in DJFriend's player (files, start index) */
  onPlay?: (files: string[], start: number) => void;
}

function getCurvePresetName(curve: CurvePoint[]): string {
  const yValues = curve.map(p => p.y);
  for (const [name, presetY] of Object.entries(ARC_PRESETS)) {
    if (presetY.length === yValues.length && presetY.every((v, i) => Math.abs(v - yValues[i]) < 0.001)) {
      return name;
    }
  }
  return 'Custom curve';
}

export default function HistoryTab({
  history,
  setHistory,
  setImportHistory,
  expandedHistoryId,
  setExpandedHistoryId,
  openHistoryExportId,
  setOpenHistoryExportId,
  historyExportRef,
  showRekordboxExport,
  startSpotifyExport,
  handleRenameEntry,
  handleRateEntry,
  handleNoteEntry,
  onLoadEntry, onPlay, onGoGenerate,
}: HistoryTabProps) {
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');

  if (history.length === 0) {
    return (
      <EmptyState
        icon="history"
        title="No sets saved yet"
        body="Every set you export (M3U, rekordbox or Spotify) is kept here, so you can replay, rate and reuse it."
        action={onGoGenerate ? { label: "Generate a set", onClick: onGoGenerate } : undefined}
      />
    );
  }

  const sortedHistory = sortOrder === 'best-rated'
    ? [...history].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    : history;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between mb-2">
        <div className="flex gap-1 rounded-md border border-line overflow-hidden">
          {([['newest', 'Newest first'], ['best-rated', 'Best rated']] as [SortOrder, string][]).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setSortOrder(val)}
              className="px-3 py-1.5 text-[11px] font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: sortOrder === val ? 'var(--color-signal)' : 'transparent',
                color: sortOrder === val ? 'var(--color-on-signal)' : 'var(--color-ink-5)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            if (confirm("Clear all history? This cannot be undone.")) {
              setHistory([]);
              setImportHistory([]);
              localStorage.removeItem("djfriend-history");
              localStorage.removeItem("djfriend-imports");
            }
          }}
          className="text-xs text-ink-3 hover:text-bad transition-colors cursor-pointer"
        >
          Clear all
        </button>
      </div>
      {sortedHistory.map((entry) => {
        const isExpanded = expandedHistoryId === entry.id;
        const date = new Date(entry.timestamp);
        const label =
          date.toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
          }) +
          " · " +
          date.toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
          });

        // Mini curve: 300×56 viewBox, no padding
        const miniW = 300;
        const miniH = 56;
        const miniPath = buildSvgPath(entry.curve, miniW, miniH, 120);
        const miniFill = miniPath
          ? `${miniPath} L ${miniW} ${miniH} L 0 ${miniH} Z`
          : "";
        const curveTitle = getCurvePresetName(entry.curve);
        const score = computeSetScore(entry.tracks);
        const scoreColor = score === null ? '' : score.total >= SCORE_THRESHOLDS.good ? 'text-good border-good/30' : score.total >= SCORE_THRESHOLDS.fair ? 'text-warn border-warn/30' : 'text-bad border-bad/30';
        const scoreTooltip = score ? `Harmonic: ${Math.round((1 - score.harmonicRate) * 100)}% · Energy fit: ${Math.round((1 - score.avgEnergyError) * 100)}% · BPM flow: ${Math.round(score.bpmSmoothness * 100)}%` : '';

        const prefTags = [
          `${entry.prefs.setDuration} min`,
          entry.prefs.venueType,
          entry.prefs.setPhase,
          ...(entry.prefs.genres ?? []),
        ];

        return (
          <div
            key={entry.id}
            className="rounded-xl border border-line bg-raised overflow-hidden"
          >
            {/* Editable name + star rating */}
            <div className="px-5 pt-4 pb-2 flex items-center gap-3">
              <input
                value={entry.name}
                onChange={(e) =>
                  handleRenameEntry(entry.id, e.target.value)
                }
                className="flex-1 min-w-0 bg-transparent text-sm font-semibold text-ink border-b border-transparent hover:border-line-2 focus:border-signal focus:outline-none pb-0.5 transition-colors"
              />
              <div className="flex items-center gap-0.5 shrink-0 group/stars">
                {([1, 2, 3, 4, 5] as const).map((star) => {
                  const filled = entry.rating != null && star <= entry.rating;
                  return (
                    <button
                      key={star}
                      type="button"
                      onClick={() => handleRateEntry(entry.id, star)}
                      className="cursor-pointer transition-all hover:scale-125 focus:outline-none"
                      aria-label={`Rate ${star} star${star > 1 ? 's' : ''}`}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24"
                        fill={filled ? 'var(--color-signal-soft)' : 'none'}
                        stroke={filled ? 'var(--color-signal)' : 'var(--color-line-2)'}
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                        className="transition-colors group-hover/stars:[&]:stroke-signal-strong"
                      >
                        <polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/>
                      </svg>
                    </button>
                  );
                })}
                {entry.rating != null && (
                  <button
                    type="button"
                    onClick={() => handleRateEntry(entry.id, null)}
                    className="ml-0.5 text-ink-3 hover:text-bad transition-colors cursor-pointer opacity-0 group-hover/stars:opacity-100 focus:outline-none"
                    title="Clear rating"
                    aria-label="Clear rating"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                )}
              </div>
            </div>
            {/* Gig notes */}
            <div className="px-5 pb-2">
              <textarea
                rows={1}
                placeholder="Add gig notes…"
                defaultValue={entry.notes ?? ''}
                onBlur={e => handleNoteEntry(entry.id, e.target.value)}
                className="w-full bg-transparent resize-none text-xs text-ink-2 placeholder-line-2 focus:outline-none focus:placeholder-ink-3 transition-colors py-1 border-b border-transparent focus:border-line-2"
                style={{ minHeight: 24, lineHeight: '1.5' }}
                onInput={e => { const el = e.currentTarget; el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; }}
              />
            </div>
            {/* Tags + mini curve (always visible) */}
            <div className="px-5 pt-1 pb-3 flex items-stretch gap-4">
              <div className="flex flex-wrap gap-1.5 flex-1 self-start pt-1">
                {prefTags.map((tag) => (
                  <span
                    key={tag}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-raised-2 border border-line-2 text-ink-2"
                  >
                    {tag}
                  </span>
                ))}
              </div>
              <div className="w-44 shrink-0 self-stretch rounded-md overflow-hidden border border-line bg-raised" title={curveTitle}>
                <svg
                  viewBox={`0 0 ${miniW} ${miniH}`}
                  width="100%"
                  height="100%"
                  preserveAspectRatio="none"
                  style={{ display: "block" }}
                >
                  {miniFill && (
                    <path
                      d={miniFill}
                      fill={palette['signal']}
                      fillOpacity="0.15"
                    />
                  )}
                  {miniPath && (
                    <path
                      d={miniPath}
                      fill="none"
                      stroke={palette['signal']}
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {entry.curve.map((pt, i) => (
                    <circle
                      key={i}
                      cx={pt.x * miniW}
                      cy={(1 - pt.y) * miniH}
                      r="3"
                      fill={palette['signal']}
                    />
                  ))}
                </svg>
              </div>
              {score !== null && (
                <div
                  className="shrink-0 self-center flex items-center gap-3 px-3 py-2 rounded-lg border border-line bg-raised"
                  role="status"
                  aria-label={`Set quality score ${score.total} out of 100. ${scoreTooltip}`}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[10px] text-ink-3">Harmonic</span>
                      <span className="text-[10px] font-semibold text-ink">{Math.round((1 - score.harmonicRate) * 100)}%</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[10px] text-ink-3">Energy</span>
                      <span className="text-[10px] font-semibold text-ink">{Math.round((1 - score.avgEnergyError) * 100)}%</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[10px] text-ink-3">BPM flow</span>
                      <span className="text-[10px] font-semibold text-ink">{Math.round(score.bpmSmoothness * 100)}%</span>
                    </div>
                  </div>
                  <div className="w-px h-9 bg-line" />
                  <div className="flex flex-col items-center gap-0.5">
                    <span className="text-[10px] font-bold text-ink-3">Score</span>
                    <span className={`text-lg font-bold tabular-nums leading-none ${scoreColor.split(' ')[0]}`}>{score.total}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center border-t border-line">
              <button
                onClick={() =>
                  setExpandedHistoryId(isExpanded ? null : entry.id)
                }
                className="flex-1 flex items-center gap-3 px-5 py-3 text-left hover:bg-raised transition-colors cursor-pointer"
              >
                <span className="text-signal text-sm font-medium">
                  {entry.tracks.length} tracks
                </span>
                <span className="text-xs text-ink-3">{label}</span>
                <span className="text-ink-3 text-xs ml-auto">
                  {isExpanded ? "▲" : "▼"}
                </span>
              </button>
              {/* Load into generator — primary action */}
              <button
                onClick={() => onLoadEntry(entry)}
                title="Load into Set Generator"
                className="border-l border-line shrink-0 flex items-center gap-1.5 px-4 py-3 text-xs font-semibold text-signal-soft hover:text-on-signal hover:bg-signal transition-colors cursor-pointer"
              >
                ↩ Load
              </button>
              <div
                ref={
                  openHistoryExportId === entry.id
                    ? historyExportRef
                    : null
                }
                className="relative border-l border-line shrink-0"
              >
                <button
                  onClick={() =>
                    setOpenHistoryExportId(
                      openHistoryExportId === entry.id
                        ? null
                        : entry.id,
                    )
                  }
                  disabled={entry.tracks.length === 0}
                  className="flex items-center gap-1.5 px-4 py-3 text-xs text-ink-2 hover:text-ink hover:bg-raised transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Export <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                {openHistoryExportId === entry.id && (
                  <div className="absolute right-0 bottom-full mb-1 z-10 min-w-[175px] rounded-md border border-line-2 bg-raised shadow-lg overflow-hidden">
                    <button
                      onClick={() => { downloadM3U(entry.tracks, `${entry.name}.m3u`); setOpenHistoryExportId(null); }}
                      className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer"
                    >
                      <M3UIcon size={13} className="shrink-0 opacity-60" />
                      Export as M3U
                    </button>
                    {showRekordboxExport && (
                    <button
                      onClick={() => {
                        void downloadRekordboxXml(entry.tracks, entry.name, `${entry.name}.xml`);
                        setOpenHistoryExportId(null);
                      }}
                      className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer border-t border-line"
                    >
                      <RekordboxIcon size={13} className="shrink-0 opacity-60" />
                      Export to Rekordbox
                    </button>
                    )}
                    {startSpotifyExport && (
                      <button
                        onClick={() => {
                          void startSpotifyExport(entry.tracks, entry.name);
                          setOpenHistoryExportId(null);
                        }}
                        className="w-full text-left flex items-center gap-2 px-3 py-2.5 text-xs text-ink-2 hover:bg-raised-2 hover:text-ink transition-colors cursor-pointer border-t border-line"
                      >
                        <SpotifyIcon size={13} className="shrink-0 text-spotify" />
                        Export to Spotify
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {isExpanded && (
              <div className="border-t border-line">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="bg-raised">
                      <th className="py-2 pl-5 pr-2 text-left text-[11px] font-semibold text-ink-3 w-10">
                        #
                      </th>
                      <th className="py-2 px-2 text-left text-[11px] font-semibold text-ink-3">
                        Track
                      </th>
                      <th className="py-2 px-2 text-left text-[11px] font-semibold text-ink-3">
                        BPM
                      </th>
                      <th className="py-2 px-2 text-left text-[11px] font-semibold text-ink-3">
                        Key
                      </th>
                      <th className="py-2 px-2 text-left text-[11px] font-semibold text-ink-3">
                        Energy
                      </th>
                      <th className="py-2 px-2 pr-5 text-left text-[11px] font-semibold text-ink-3 hidden xl:table-cell">
                        Genre
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {entry.tracks.map((track, idx) => (
                      <tr
                        key={track.file}
                        className="group border-t border-line hover:bg-raised"
                      >
                        <td className="py-2.5 pl-5 pr-2 w-10">
                          <span className="group-hover:hidden text-xs text-ink-3 tabular-nums">
                            {idx + 1}
                          </span>
                          <button
                            onClick={() =>
                              onPlay?.(entry.tracks.map(t => t.file), idx)
                            }
                            className="hidden group-hover:flex items-center justify-center text-signal hover:text-ink cursor-pointer transition-colors"
                            title="Play"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                            >
                              <polygon points="5 3 19 12 5 21 5 3" />
                            </svg>
                          </button>
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="text-sm text-ink truncate max-w-xs">
                            {displayTitle(track.title)}
                          </div>
                          <div className="text-[11px] text-ink-3 truncate">
                            {track.artist}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-sm text-ink-2 tabular-nums">
                          {Math.round(track.bpm)}
                        </td>
                        <td className="py-2.5 px-2">
                          {track.camelot ? (
                            <span
                              className="inline-block px-2 py-0.5 rounded text-xs font-mono font-semibold"
                              style={{ backgroundColor: camelotColor(track.camelot) + '26', color: camelotColor(track.camelot), border: `1px solid ${camelotColor(track.camelot)}66` }}
                            >
                              {track.camelot}
                            </span>
                          ) : (
                            <span className="text-ink-3 text-sm">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-sm text-ink-2 tabular-nums">
                          {Math.round(track.energy * 100)}%
                        </td>
                        <td className="py-2.5 px-2 pr-5 hidden xl:table-cell">
                          {track.genres && track.genres.length > 0 ? (
                            <span
                              className={`text-[10px] truncate max-w-[140px] block ${track.genresFromSpotify ? 'text-line-2 italic' : 'text-ink-3'}`}
                              title={track.genres.join(', ') + (track.genresFromSpotify ? ' (from Spotify, may be inaccurate)' : '')}
                            >
                              {track.genres.slice(0, 2).join(' · ')}
                              {track.genresFromSpotify && <span className="ml-0.5 opacity-50">~</span>}
                            </span>
                          ) : (
                            <span className="text-[10px] text-ink-3">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
