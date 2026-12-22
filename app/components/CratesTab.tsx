import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import type { DiscogsCollectionEntry, DiscogsRelease, Song, VinylTrackEntry, VinylReleaseData, ManualData, VinylStore } from '../types';
import { SpotifyIcon, DiscogsIcon, BeatportIcon, TraxsourceIcon } from './Icons';
import { saveManualData, saveRejected } from '../services/discogsManualData';
import { nextPosition, mergeAiTracks, clearAiFields, applyVinylDetection, mergeLookedUpTracks, vinylValueSource, editVinylTrack, type LookedUpTrack } from '../lib/vinylTracks';
import { pickGetSongBpmHit, stripMixName, isVariousArtist } from '../lib/getSongBpm';
import { apiFetch } from '../services/apiFetch';
import { CAMELOT_TO_KEY } from '../lib/camelot';
import { DISCOGS_NOTICE, DISCOGS_URL } from '../lib/discogsCollection';
import VinylKeyDetect from './VinylKeyDetect';
import { theme } from '../lib/theme';
import { chatComplete } from '../services/openAiApi';
import { getAccessToken, hasApiKey } from '../services/openAiAuth';
import { palette } from '../lib/theme';

// Where a vinyl BPM/key came from: measured (mic) > looked up (GetSongBPM / MusicBrainz) > AI estimate > typed
const SOURCE_BORDER: Record<'detected' | 'lookedUp' | 'ai' | 'manual', string> = {
  detected: '!border-good/60',
  lookedUp: '!border-info/50',
  ai:       '!border-warn/50 !border-dashed',
  manual:   '',
};
const SOURCE_TITLE: Record<'detected' | 'lookedUp' | 'ai' | 'manual', string | undefined> = {
  detected: 'Measured from the record',
  lookedUp: 'From GetSongBPM / MusicBrainz',
  ai:       'AI estimate — play the record and use Detect to measure it',
  manual:   undefined,
};


interface PrintSettings { stickerW: number; stickerH: number }
const DEFAULT_PRINT_SETTINGS: PrintSettings = { stickerW: 50, stickerH: 100 };
const PRINT_PRESETS: Array<{ label: string; w: number; h: number }> = [
  { label: '50×100', w: 50,  h: 100 },
  { label: '74×105', w: 74,  h: 105 },
  { label: '100×100', w: 100, h: 100 },
  { label: '100×148', w: 100, h: 148 },
];

function buildStickerHtml(opts: {
  artist: string; title: string; year?: number;
  genres: string[]; styles: string[];
  comment?: string;
  tracks?: VinylTrackEntry[];
  w?: number; h?: number;
}): string {
  const { artist, title, year, genres, styles, comment, tracks = [], w = 50, h = 100 } = opts;
  const genre = [...genres.slice(0, 2), ...styles.slice(0, 1)].join(' · ');
  const s = w / 50; // scale factor relative to 50mm baseline
  const inner = w - 6; // usable width (3mm margin each side)

  const sides = new Map<string, VinylTrackEntry[]>();
  for (const t of tracks) {
    const side = t.position.match(/^([A-Za-z]+)/)?.[1].toUpperCase() ?? '?';
    if (!sides.has(side)) sides.set(side, []);
    sides.get(side)!.push(t);
  }

  const tracksHtml = [...sides.entries()].map(([side, sideTracks]) => `
    <div class="side-header">Side ${side}</div>
    ${sideTracks.map(t => `
      <div class="track">
        <div class="track-main">
          <span class="pos">${t.position}</span>
          <span class="tname">${t.title ?? '—'}</span>
          <span class="tmeta">${[t.bpm ? `${t.bpm} BPM` : '', t.camelot ?? ''].filter(Boolean).join(' · ')}</span>
        </div>
        ${t.comment ? `<div class="track-comment">${t.comment}</div>` : ''}
      </div>`).join('')}
  `).join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sticker</title><style>
    @page { size: ${w}mm ${h}mm; margin: 3mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: ${inner}mm; font-family: 'Helvetica Neue', Arial, sans-serif; background: #fff; color: #111; font-size: ${(6*s).toFixed(1)}pt; }
    .header { padding-bottom: 1.5mm; border-bottom: 0.5px solid #ddd; margin-bottom: 1.5mm; }
    .artist { font-size: ${(7.5*s).toFixed(1)}pt; font-weight: 700; line-height: 1.2; }
    .release-title { font-size: ${(6.5*s).toFixed(1)}pt; color: #333; line-height: 1.2; }
    .sub { font-size: ${(5.5*s).toFixed(1)}pt; color: #666; margin-top: 1mm; }
    .release-comment { font-size: ${(5*s).toFixed(1)}pt; color: #555; font-style: italic; margin-top: 1mm; }
    .side-header { font-size: ${(5*s).toFixed(1)}pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #999; margin: 1.5mm 0 0.8mm; }
    .track { margin-bottom: 1mm; }
    .track-main { display: flex; align-items: baseline; gap: 1mm; }
    .pos { font-size: ${(5.5*s).toFixed(1)}pt; font-weight: 700; min-width: 5mm; color: #555; }
    .tname { flex: 1; font-size: ${(6*s).toFixed(1)}pt; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tmeta { font-size: ${(5.5*s).toFixed(1)}pt; color: #777; white-space: nowrap; }
    .track-comment { font-size: ${(5*s).toFixed(1)}pt; color: #888; font-style: italic; padding-left: 6mm; margin-top: 0.5mm; }
    .logo { font-size: ${(4.5*s).toFixed(1)}pt; color: #ccc; text-align: right; margin-top: auto; padding-top: 1.5mm; border-top: 0.5px solid #eee; letter-spacing: 0.04em; }
  </style></head><body>
    <div class="header">
      <div class="artist">${artist}</div>
      <div class="release-title">${title}</div>
      <div class="sub">${[genre, year].filter(Boolean).join(' · ')}</div>
      ${comment ? `<div class="release-comment">${comment}</div>` : ''}
    </div>
    ${tracksHtml || `<div style="color:#aaa;font-size:${(6.5*s).toFixed(1)}pt;font-style:italic">No track data</div>`}
    <div class="logo">DJFriend</div>
  </body></html>`;
}

function printHtml(html: string) {
  const existing = document.getElementById('djfriend-print-frame');
  if (existing) existing.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'djfriend-print-frame';
  iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:0;height:0;border:none;';
  document.body.appendChild(iframe);
  const win = iframe.contentWindow;
  if (!win) return;
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => { win.focus(); win.print(); }, 300);
}

function buildA4Html(stickers: string[], w = 50, h = 100): string {
  const cols = Math.max(1, Math.floor(190 / (w + 5)));
  const cells = stickers.map(inner => `<div class="cell">${inner}</div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Stickers</title><style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background: #fff; }
    .grid { display: grid; grid-template-columns: repeat(${cols}, ${w}mm); grid-auto-rows: ${h}mm; gap: 5mm; }
    .cell { width: ${w}mm; height: ${h}mm; overflow: hidden; border: 0.5px dashed #ccc; padding: 3mm; break-inside: avoid; page-break-inside: avoid; }
  </style></head><body><div class="grid">${cells}</div></body></html>`;
}

// Extracts just the <body> inner HTML from a full sticker HTML string
function extractStickerBody(html: string): string {
  const m = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return m ? m[1].trim() : html;
}

// Extracts <style> block from a sticker so we can inline it per cell
function extractStickerStyle(html: string): string {
  const m = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  return m ? `<style>${m[1]}</style>` : '';
}

type Filter  = 'all' | 'in-library' | 'not-in-library';
type SortKey = 'artist' | 'title' | 'year';

interface Props {
  collection:          DiscogsCollectionEntry | null;
  onSync:              () => void;
  syncPhase:           'idle' | 'syncing' | 'done' | 'error';
  syncMessage?:        string;
  hasOAuth:            boolean;
  hasSpotify?:         boolean;
  library:             Song[];
  manualData:          Map<number, ManualData>;
  onManualDataChange:  (m: Map<number, ManualData>) => void;
  vinylStore:          VinylStore;
  setVinylStore:       React.Dispatch<React.SetStateAction<VinylStore>>;
  rejectedMatches:     Set<number>;
  onRejectedChange:    (s: Set<number>) => void;
  /** Opens Settings at the GetSongBPM / OpenAI keys */
  onSetupVinylData?:   () => void;
}

function VinylPlaceholder() {
  return (
    <div className="w-full h-full bg-raised flex items-center justify-center">
      <svg viewBox="0 0 80 80" className="w-3/5 h-3/5" fill="currentColor">
        <circle cx="40" cy="40" r="38" fill={palette['line-2']} />
        <circle cx="40" cy="40" r="28" fill={palette['raised']} />
        <circle cx="40" cy="40" r="24" fill={palette['line']} />
        <circle cx="40" cy="40" r="16" fill={palette['raised']} />
        <circle cx="40" cy="40" r="12" fill={palette['line-2']} />
        <circle cx="40" cy="40" r="4"  fill={palette['raised']} />
      </svg>
    </div>
  );
}

function proxyThumb(url?: string): string | undefined {
  if (!url) return undefined;
  return `/api/discogs/image-proxy?url=${encodeURIComponent(url)}`;
}

function AlbumArt({ release, imageSrc, isManualLink, effectivelyMatched }: {
  release: DiscogsRelease;
  imageSrc?: string;
  isManualLink?: boolean;
  effectivelyMatched?: boolean;
}) {
  const [errored, setErrored]       = useState(false);
  const [hiRes, setHiRes]           = useState<string | null>(null);
  const [hiResFailed, setHiResFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Lazy-fetch full-res image when card enters viewport
  useEffect(() => {
    if (hiRes || hiResFailed || !imageSrc) return;
    const el = containerRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(entries => {
      if (!entries[0].isIntersecting) return;
      obs.disconnect();
      fetch(`/api/discogs/release-image?id=${release.releaseId}`)
        .then(r => r.ok ? r.json() : Promise.reject())
        .then((d: { uri?: string }) => {
          if (d.uri && !d.uri.includes('spacer.gif')) setHiRes(`/api/discogs/image-proxy?url=${encodeURIComponent(d.uri)}`);
          else setHiResFailed(true);
        })
        .catch(() => setHiResFailed(true));
    }, { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [release.releaseId, imageSrc, hiRes, hiResFailed]);

  const displaySrc = hiRes ?? imageSrc;

  return (
    <div ref={containerRef} className="relative w-full aspect-square bg-raised overflow-hidden">
      {displaySrc && !errored
        ? <img src={displaySrc} alt={release.title} className="w-full h-full object-cover" onError={() => { if (hiRes) { setHiRes(null); setHiResFailed(true); } else setErrored(true); }} />
        : <VinylPlaceholder />
      }
      {effectivelyMatched && (
        <div className={`absolute top-2 right-2 w-2.5 h-2.5 rounded-full shadow-lg ring-2 ring-black/40 ${
          isManualLink                        ? 'bg-signal' :
          release.matchConfidence === 'exact' ? 'bg-good' :
                                                'bg-warn'
        }`} />
      )}
    </div>
  );
}

/** Inline search picker for linking a digital file to a crate release */
function FilePicker({ library, onPick, onClose }: {
  library: Song[];
  onPick: (song: Song) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const results = useMemo(() => {
    if (!q.trim()) return library.slice(0, 8);
    const lo = q.toLowerCase();
    return library.filter(s =>
      s.artist.toLowerCase().includes(lo) ||
      s.title.toLowerCase().includes(lo) ||
      s.file.toLowerCase().includes(lo)
    ).slice(0, 8);
  }, [q, library]);

  return (
    <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-raised border border-signal rounded-lg shadow-xl overflow-hidden">
      <div className="flex items-center gap-2 px-2.5 py-2 border-b border-line-2">
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 text-ink-3 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="6.5" cy="6.5" r="4"/><line x1="10" y1="10" x2="14" y2="14"/>
        </svg>
        <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)}
          placeholder="Search artist or title…"
          className="flex-1 bg-transparent text-[11px] text-ink placeholder-ink-5 focus:outline-none"
          onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
        />
        <button type="button" onClick={onClose} className="text-ink-3 hover:text-ink-2 cursor-pointer">
          <svg viewBox="0 0 16 16" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <line x1="12" y1="4" x2="4" y2="12"/><line x1="4" y1="4" x2="12" y2="12"/>
          </svg>
        </button>
      </div>
      <div className="max-h-48 overflow-y-auto">
        {results.length === 0 && (
          <p className="text-center text-ink-3 text-[10px] py-4">No tracks found</p>
        )}
        {results.map(s => (
          <button key={s.file} type="button" onClick={() => onPick(s)}
            className="w-full text-left px-2.5 py-1.5 hover:bg-raised transition-colors cursor-pointer border-b border-raised last:border-0">
            <p className="text-[11px] text-ink-2 font-medium truncate">{s.artist}</p>
            <p className="text-[10px] text-ink-3 truncate">{s.title}</p>
            {s.bpm > 0 && <p className="text-[9px] text-ink-3 tabular-nums">{Math.round(s.bpm)} BPM · {s.camelot}</p>}
          </button>
        ))}
      </div>
    </div>
  );
}

const CAMELOT_OPTIONS = [
  '1A','2A','3A','4A','5A','6A','7A','8A','9A','10A','11A','12A',
  '1B','2B','3B','4B','5B','6B','7B','8B','9B','10B','11B','12B',
];

function VinylTrackEditor({ releaseId, data, onChange, discogsGenre }: {
  releaseId: number;
  data: VinylReleaseData;
  onChange: (d: VinylReleaseData) => void;
  discogsGenre?: string;
}) {
  const tracks = data.tracks;

  function updateTrack(id: string, patch: Partial<VinylTrackEntry>) {
    onChange({ ...data, tracks: tracks.map(t => t.id === id ? { ...t, ...patch } : t) });
  }

  function removeTrack(id: string) {
    onChange({ ...data, tracks: tracks.filter(t => t.id !== id) });
  }

  function addTrack() {
    const pos = nextPosition(tracks);
    const newTrack: VinylTrackEntry = { id: `${releaseId}-${Date.now()}`, position: pos };
    onChange({ ...data, tracks: [...tracks, newTrack] });
  }

  // Group by side letter for display
  const sides = useMemo(() => {
    const map = new Map<string, VinylTrackEntry[]>();
    for (const t of tracks) {
      const side = t.position.match(/^([A-Za-z]+)/)?.[1].toUpperCase() ?? '?';
      if (!map.has(side)) map.set(side, []);
      map.get(side)!.push(t);
    }
    return map;
  }, [tracks]);

  const inputCls = "bg-raised border border-line rounded px-1.5 py-1 text-[11px] text-ink placeholder-ink-5 focus:outline-none focus:border-signal transition-colors";

  return (
    <div className="border-t border-line mt-1 pt-2 flex flex-col gap-2">
      {/* Track list */}
      {tracks.length > 0 && (
        <div className="flex flex-col gap-1">
          {[...sides.entries()].map(([side, sideTracks]) => (
            <div key={side}>
              <div className="text-[10px] text-ink-3 font-semibold mb-1">Side {side}</div>
              {sideTracks.map(track => (
                <div key={track.id} className="flex flex-col gap-1 mb-1.5 bg-raised rounded-md p-1.5 border border-line">
                  {/* Row 1: position · title · delete */}
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={track.position}
                      onChange={e => updateTrack(track.id, { position: e.target.value.toUpperCase() })}
                      className={`w-9 text-center font-bold text-signal-soft ${inputCls}`}
                    />
                    <input
                      type="text"
                      value={track.title ?? ''}
                      onChange={e => updateTrack(track.id, { title: e.target.value || undefined })}
                      placeholder="Title…"
                      className={`flex-1 ${inputCls}`}
                    />
                    <VinylKeyDetect
                      trackLabel={`${track.position}${track.title ? ` ${track.title}` : ''}`}
                      onDetected={r => onChange({ ...data, tracks: tracks.map(t => t.id === track.id ? applyVinylDetection(t, r) : t) })}
                    />
                    <button
                      type="button"
                      onClick={() => removeTrack(track.id)}
                      aria-label={`Remove ${track.position}`}
                      className="text-ink-3 hover:text-bad transition-colors cursor-pointer flex-shrink-0"
                    >
                      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <line x1="12" y1="4" x2="4" y2="12"/><line x1="4" y1="4" x2="12" y2="12"/>
                      </svg>
                    </button>
                  </div>
                  {/* Row 2: BPM + Key + Genre — border + tooltip say where each value came from */}
                  <div className="grid grid-cols-3 gap-1">
                    <input
                      type="number"
                      value={track.bpm ?? ''}
                      onChange={e => onChange({ ...data, tracks: tracks.map(t => t.id === track.id ? editVinylTrack(t, { bpm: e.target.value ? Number(e.target.value) : undefined }) : t) })}
                      placeholder="BPM"
                      aria-label="BPM"
                      title={SOURCE_TITLE[vinylValueSource(track, 'bpm') ?? 'manual']}
                      className={`tabular-nums ${inputCls} ${SOURCE_BORDER[vinylValueSource(track, 'bpm') ?? 'manual']}`}
                    />
                    <select
                      value={track.camelot ?? ''}
                      onChange={e => onChange({ ...data, tracks: tracks.map(t => t.id === track.id ? editVinylTrack(t, { camelot: e.target.value || undefined }) : t) })}
                      aria-label="Key"
                      title={vinylValueSource(track, 'camelot') === 'detected' && track.keyConfidence != null
                        ? `${SOURCE_TITLE.detected} · confidence ${Math.round(track.keyConfidence * 100)}%`
                        : SOURCE_TITLE[vinylValueSource(track, 'camelot') ?? 'manual']}
                      className={`${inputCls} cursor-pointer ${SOURCE_BORDER[vinylValueSource(track, 'camelot') ?? 'manual']}`}
                    >
                      <option value="">Key</option>
                      {CAMELOT_OPTIONS.map(k => <option key={k} value={k}>{k}</option>)}
                    </select>
                    <input
                      type="text"
                      value={track.genre ?? data.genre ?? discogsGenre ?? ''}
                      onChange={e => updateTrack(track.id, { genre: e.target.value || undefined })}
                      placeholder={discogsGenre ?? 'Genre'}
                      className={inputCls}
                    />
                  </div>
                  {/* Row 3: Comment (full width) */}
                  <input
                    type="text"
                    value={track.comment ?? ''}
                    onChange={e => updateTrack(track.id, { comment: e.target.value || undefined })}
                    placeholder="Comment…"
                    className={`w-full ${inputCls}`}
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {tracks.some(t => t.bpm != null || t.camelot) && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-ink-5 mb-1.5" aria-label="Value sources">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2 rounded-sm border border-good/60" />measured</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2 rounded-sm border border-info/50" />looked up</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2 rounded-sm border border-dashed border-warn/50" />AI estimate</span>
        </p>
      )}

      {/* Add track */}
      <button
        type="button"
        onClick={addTrack}
        className="flex items-center justify-center gap-1 w-full py-1.5 rounded-md border border-dashed border-line-2 text-ink-3 hover:border-signal hover:text-signal-soft transition-colors cursor-pointer text-[11px]"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <line x1="8" y1="2" x2="8" y2="14"/><line x1="2" y1="8" x2="14" y2="8"/>
        </svg>
        {nextPosition(tracks)}
      </button>
    </div>
  );
}

export default function CratesTab({
  collection, onSync, syncPhase, syncMessage, hasOAuth, hasSpotify,
  library, manualData, onManualDataChange, vinylStore, setVinylStore, rejectedMatches, onRejectedChange, onSetupVinylData,
}: Props) {
  const [query,  setQuery]  = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort,   setSort]   = useState<SortKey>('artist');

  const [editingComment,  setEditingComment]  = useState<number | null>(null);
  const [linking,         setLinking]         = useState<number | null>(null);
  const [expandedTracks,  setExpandedTracks]  = useState<number | null>(null);
  // Latest store for async work (AI pass, tracklist import) that outlives the render it started in
  const vinylStoreRef = useRef(vinylStore);
  useEffect(() => { vinylStoreRef.current = vinylStore; }, [vinylStore]);
  const [autoImportProgress, setAutoImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [infoOpen, setInfoOpen] = useState<number | null>(null);
  const [printPreview, setPrintPreview] = useState<{ html: string; isA4: boolean } | null>(null);
  const [printMode, setPrintMode] = useState(false);
  const [printSelection, setPrintSelection] = useState<Set<number>>(() => new Set());
  const [printSettings, setPrintSettings] = useState<PrintSettings>(() => {
    try { return { ...DEFAULT_PRINT_SETTINGS, ...JSON.parse(localStorage.getItem('djfriend-print-settings') ?? '{}') }; }
    catch { return DEFAULT_PRINT_SETTINGS; }
  });
  const [customSize, setCustomSize] = useState(false);
  const [releaseInfoCache, setReleaseInfoCache] = useState<Map<number, {
    label?: string; catno?: string; country?: string; notes?: string;
    formats?: string[]; year?: number;
    tracklist?: Array<{ position: string; title: string; duration?: string }>;
  }>>(() => {
    try {
      const raw = localStorage.getItem('djfriend-release-info');
      return raw ? new Map(Object.entries(JSON.parse(raw)).map(([k, v]) => [Number(k), v as never])) : new Map();
    } catch { return new Map(); }
  });


  const [aiLoading, setAiLoading] = useState<number | null>(null);
  const [aiEstimateAllProgress, setAiEstimateAllProgress] = useState<{ done: number; total: number; errors?: number } | null>(null);
  const [aiEstimateError, setAiEstimateError] = useState<string | null>(null);
  const hasAi = getAccessToken();
  // Fill BPM & key works with either source: GetSongBPM lookups and/or OpenAI estimates
  const canFill = hasAi || hasApiKey('getSongBpmKey');

  const commentRef = useRef<HTMLTextAreaElement>(null);
  const prevSyncPhase = useRef<string | undefined>(undefined);
  const autoImportRunning = useRef(false);

  const runTracklsitImport = useCallback((releases: typeof collection extends null ? never : NonNullable<typeof collection>['releases']) => {
    if (autoImportRunning.current) return () => {};
    let infoCache: Record<string, object>;
    try { infoCache = JSON.parse(localStorage.getItem('djfriend-release-info') ?? '{}'); } catch { infoCache = {}; }
    const currentStore = vinylStoreRef.current;
    const toFetch = releases.filter(r =>
      !currentStore[r.releaseId]?.tracks.length || !infoCache[String(r.releaseId)]
    );
    if (!toFetch.length) return () => {};
    let cancelled = false;
    autoImportRunning.current = true;
    (async () => {
      const total = toFetch.length;
      setAutoImportProgress({ done: 0, total });
      const imported: VinylStore = {};
      let infoObj: Record<string, object>;
      try { infoObj = JSON.parse(localStorage.getItem('djfriend-release-info') ?? '{}'); } catch { infoObj = {}; }

      // Phase 1: Discogs tracklist + metadata import
      for (let i = 0; i < toFetch.length; i++) {
        if (cancelled) break;
        const release = toFetch[i];
        try {
          const r = await fetch(`/api/discogs/release-tracklist?id=${release.releaseId}`);
          if (r.ok) {
            const payload = await r.json() as {
              tracklist: Array<{ position: string; title: string; duration?: string }>;
              genres?: string[]; styles?: string[];
              label?: string; catno?: string; country?: string;
              notes?: string; formats?: string[]; year?: number;
            };
            if (payload.tracklist?.length) {
              const tracks: VinylTrackEntry[] = payload.tracklist.map(t => ({
                id: `${release.releaseId}-${t.position}-auto`,
                position: t.position,
                title: t.title || undefined,
              }));
              imported[release.releaseId] = { genre: payload.genres?.[0] ?? payload.styles?.[0], tracks };
            }
            const { label, catno, country, notes, formats, year } = payload;
            infoObj[String(release.releaseId)] = { label, catno, country, notes, formats, year };
          }
        } catch { /* skip */ }
        setAutoImportProgress({ done: i + 1, total });
        if (i < toFetch.length - 1) await new Promise(res => setTimeout(res, 800));
      }

      if (!cancelled) {
        // Merge into the latest state — the user may have edited tracks during the (slow) import
        setVinylStore(prev => {
          const next = { ...prev };
          for (const [id, data] of Object.entries(imported)) {
            const existing = prev[Number(id)];
            next[Number(id)] = {
              genre: existing?.genre ?? data.genre,
              tracks: existing?.tracks.length ? existing.tracks : data.tracks,
            };
          }
          return next;
        });
        try { localStorage.setItem('djfriend-release-info', JSON.stringify(infoObj)); } catch { /* quota */ }
        setReleaseInfoCache(new Map(Object.entries(infoObj).map(([k, v]) => [Number(k), v as never])));
        setAutoImportProgress(null);
      }
      autoImportRunning.current = false;
    })();
    return () => { cancelled = true; autoImportRunning.current = false; };
  }, [setVinylStore]);

  // Trigger on mount (for existing collection) and after each Discogs sync
  useEffect(() => {
    if (!collection?.releases.length) return;
    return runTracklsitImport(collection.releases);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = prevSyncPhase.current;
    prevSyncPhase.current = syncPhase;
    if (prev !== 'syncing' || syncPhase !== 'done') return;
    if (!collection?.releases.length) return;
    return runTracklsitImport(collection.releases);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncPhase]);

  const rejectMatch = useCallback((releaseId: number) => {
    const next = new Set(rejectedMatches).add(releaseId);
    saveRejected(next);
    onRejectedChange(next);
  }, [rejectedMatches, onRejectedChange]);


  const saveComment = useCallback((releaseId: number) => {
    const val = commentRef.current?.value.trim() ?? '';
    const next = new Map(manualData);
    next.set(releaseId, { ...(next.get(releaseId) ?? {}), comment: val || undefined });
    saveManualData(next);
    onManualDataChange(next);
    setEditingComment(null);
  }, [manualData, onManualDataChange]);

  const linkFile = useCallback((releaseId: number, song: Song) => {
    const next = new Map(manualData);
    next.set(releaseId, { ...(next.get(releaseId) ?? {}), matchedFile: song.file });
    saveManualData(next);
    onManualDataChange(next);
    setLinking(null);
  }, [manualData, onManualDataChange]);

  const unlinkFile = useCallback((releaseId: number) => {
    const next = new Map(manualData);
    const curr = next.get(releaseId) ?? {};
    const { matchedFile: _, ...rest } = curr;
    void _;
    next.set(releaseId, rest);
    saveManualData(next);
    onManualDataChange(next);
  }, [manualData, onManualDataChange]);

  const updateVinylData = useCallback((releaseId: number, data: VinylReleaseData) => {
    setVinylStore(prev => ({ ...prev, [releaseId]: data }));
  }, [setVinylStore]);

  // Functional update — always reads current store state, safe inside stale closures
  const patchVinylRelease = useCallback((
    releaseId: number,
    transform: (existing: VinylReleaseData) => VinylReleaseData,
  ) => {
    setVinylStore(prev => ({ ...prev, [releaseId]: transform(prev[releaseId] ?? { tracks: [] }) }));
  }, [setVinylStore]);

  const clearAiEstimates = useCallback((releaseIds: number[]) => {
    const next = new Map(manualData);
    for (const releaseId of releaseIds) {
      const curr = next.get(releaseId);
      if (!curr) continue;
      const { aiBpm: _, aiBpmMin: __, aiBpmMax: ___, aiGenre: ____, aiPerTrack: _____, ...rest } = curr;
      void _; void __; void ___; void ____; void _____;
      next.set(releaseId, rest);
    }
    saveManualData(next);
    onManualDataChange(next);
    setVinylStore(prev => {
      const store = { ...prev };
      for (const releaseId of releaseIds) {
        const existing = store[releaseId];
        if (existing) store[releaseId] = { ...existing, tracks: existing.tracks.map(clearAiFields) };
      }
      return store;
    });
  }, [manualData, onManualDataChange, setVinylStore]);

  const aiEstimateVinyl = useCallback(async (release: DiscogsRelease, currentManualData?: Map<number, ManualData>) => {
    setAiLoading(release.releaseId);
    try {
      // Fetch tracklist if not yet cached (needed for per-track BPM lookup)
      let info = releaseInfoCache.get(release.releaseId);
      if (!info) {
        try {
          const r = await fetch(`/api/discogs/release-tracklist?id=${release.releaseId}`);
          if (r.ok) {
            info = await r.json() as typeof info;
            setReleaseInfoCache(prev => new Map(prev).set(release.releaseId, info!));
          }
        } catch { /* ignore — will fall back to album-level search */ }
      }
      const label = info?.label ?? '';
      const discogsTracklist = info?.tracklist?.filter(t => t.title?.trim()) ?? [];
      const styles = release.styles.join(', ');
      const genres = release.genres.join(', ');

      // 1. Real BPM per track from MusicBrainz (rarely has it, but free and keyless)
      let overallBpm: number | null = null;
      let trackBpms: Array<{ position: string; title: string; bpm: number | null }> = [];
      // If no tracklist available, search by album title as a single entry
      const lookupTracks = discogsTracklist.length > 0
        ? discogsTracklist.map(t => ({ position: t.position ?? '', title: t.title }))
        : [{ position: '', title: release.title }];
      try {
        const r = await fetch('/api/discogs/bpm-lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ artist: release.artist, tracks: lookupTracks }),
        });
        if (r.ok) {
          const d = await r.json() as {
            trackBpms: Array<{ position: string; title: string; bpm: number | null }>;
            overallBpm: number | null;
          };
          trackBpms = d.trackBpms ?? [];
          overallBpm = d.overallBpm;
        }
      } catch { /* network issue — fall through */ }

      // 2. BPM + key from the GetSongBPM database (user's free key)
      const fromTracklist = discogsTracklist.length > 0;
      const found: LookedUpTrack[] = trackBpms
        .filter(t => t.bpm && t.title)
        .map(t => ({ position: t.position, title: t.title, bpm: t.bpm as number }));
      const problems: string[] = [];
      if (hasApiKey('getSongBpmKey') && fromTracklist) {
        const search = async (tracks: Array<{ position: string; title: string }>) => {
          const r = await apiFetch('/api/vinyl/getsongbpm', { method: 'POST', body: JSON.stringify({ artist: isVariousArtist(release.artist) ? '' : release.artist, tracks }) });
          const d = await r.json().catch(() => ({})) as { results?: Array<{ position: string; title: string; response: unknown }>; error?: string };
          if (d.error) problems.push(d.error);
          return d.results ?? [];
        };
        const artist = isVariousArtist(release.artist) ? undefined : release.artist;
        const first = await search(lookupTracks);
        const misses: Array<{ position: string; title: string }> = [];
        for (const res of first) {
          const hit = pickGetSongBpmHit(res.response, { title: res.title, artist });
          if (hit) found.push({ position: res.position, title: res.title, bpm: hit.bpm, camelot: hit.camelot });
          else {
            const bare = stripMixName(res.title);
            if (bare && bare !== res.title) misses.push({ position: res.position, title: bare });
          }
        }
        // Discogs titles often carry the mix name; GetSongBPM usually lists the bare title
        if (misses.length > 0 && problems.length === 0) {
          for (const res of await search(misses)) {
            const hit = pickGetSongBpmHit(res.response, { title: res.title, artist });
            const original = lookupTracks.find(t => t.position === res.position && stripMixName(t.title) === res.title);
            if (hit && original) found.push({ position: original.position, title: original.title, bpm: hit.bpm, camelot: hit.camelot });
          }
        }
      }
      if (found.length > 0) {
        patchVinylRelease(release.releaseId, existing => ({
          ...existing,
          tracks: mergeLookedUpTracks(existing.tracks, found, { releaseId: release.releaseId, addMissing: fromTracklist }),
        }));
      }

      // Without an OpenAI key (or with vinyl estimates switched off) we stop at real data
      if (!hasAi) {
        if (problems.length) setAiEstimateError(problems[0]);
        else if (found.length === 0) setAiEstimateError(`No BPM or key found for "${release.title}". Play it and use Detect, or add an OpenAI key for estimates.`);
        return currentManualData ?? manualData;
      }

      // 2. Ask the AI per track (BPM, Camelot key, genre) plus a release-level genre.
      // Track list priority: Discogs tracklist → tracks already in the vinyl store → whole release.
      const storedTracks = vinylStoreRef.current[release.releaseId]?.tracks ?? [];
      const aiInputTracks = discogsTracklist.length > 0
        ? discogsTracklist.map(t => ({ position: t.position ?? '', title: t.title }))
        : storedTracks.filter(t => t.title?.trim()).map(t => ({ position: t.position, title: t.title as string }));
      const aiTracks = (aiInputTracks.length > 0 ? aiInputTracks : lookupTracks).slice(0, 24);
      const trackLines = aiTracks.map((t, i) => `${i + 1}. [${t.position || '-'}] ${t.title}`).join('\n');

      const raw = await chatComplete([
        {
          role: 'system',
          content: 'You are an expert DJ and vinyl record analyst with deep knowledge of dance music history. For EACH track give its own BPM (a single integer, not a range) and Camelot key (e.g. "8A") when you know or can reasonably infer them from the actual track — never copy one value to all tracks. Use null for a field you cannot determine. Return only valid JSON, no markdown.',
        },
        {
          role: 'user',
          content: [
            `Release: "${release.title}"`,
            `Artist: ${release.artist}`,
            `Label: ${label || 'unknown'}`,
            `Year: ${release.year ?? 'unknown'}`,
            `Discogs genres: ${genres || 'none'}`,
            `Styles: ${styles || 'none'}`,
            `Tracks:\n${trackLines}`,
            `\nReturn: {"genre":"specific sub-genre","tracks":[{"n":1,"bpm":126,"camelot":"8A","genre":"sub-genre"}]} with one entry per track number.`,
          ].join('\n'),
        },
      ], { maxTokens: 120 + aiTracks.length * 40 });

      const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim()) as {
        genre?: string;
        tracks?: Array<{ n?: number; bpm?: number | null; camelot?: string | null; genre?: string | null }>;
      };
      const validBpm = (v: unknown): number | undefined =>
        typeof v === 'number' && v >= 50 && v <= 220 ? Math.round(v) : undefined;
      const validKey = (v: unknown): string | undefined =>
        typeof v === 'string' && CAMELOT_TO_KEY[v.trim().toLowerCase()] ? v.trim().toUpperCase() : undefined;
      const aiByIndex = new Map<number, { bpm?: number; camelot?: string; genre?: string }>();
      for (const t of parsed.tracks ?? []) {
        if (typeof t.n !== 'number') continue;
        aiByIndex.set(t.n - 1, {
          bpm: validBpm(t.bpm),
          camelot: validKey(t.camelot),
          genre: typeof t.genre === 'string' && t.genre.trim() ? t.genre.trim() : undefined,
        });
      }
      // AI results only fill what is still empty — looked-up values were merged above and win
      const finalTracks = aiTracks.map((t, i) => {
        const ai = aiByIndex.get(i);
        return { position: t.position, title: t.title, bpm: ai?.bpm, camelot: ai?.camelot, genre: ai?.genre };
      });

      const aiFromTracks = aiInputTracks.length > 0;
      const perTrackDone = aiFromTracks && (found.length > 0 || finalTracks.some(t => t.bpm || t.camelot || t.genre));
      const trackBpmList = finalTracks.map(t => t.bpm).filter((b): b is number => !!b).sort((a, b) => a - b);
      const effectiveBpm = overallBpm ?? (trackBpmList.length ? trackBpmList[Math.floor(trackBpmList.length / 2)] : undefined);
      const base = currentManualData ?? manualData;
      const next = new Map(base);
      const curr = next.get(release.releaseId) ?? {};
      next.set(release.releaseId, {
        ...curr,
        ...(parsed.genre ? { aiGenre: parsed.genre } : {}),
        aiBpm:    effectiveBpm ?? undefined,
        aiBpmMin: undefined,
        aiBpmMax: undefined,
        // Mark the per-track pass done only if it produced per-track data — otherwise keep the button
        ...(perTrackDone ? { aiPerTrack: true } : {}),
      });
      saveManualData(next);
      onManualDataChange(next);

      // Write per-track data via functional update so we read the latest vinyl store state.
      // Write per-track data via functional update so we read the latest vinyl store state.
      // Only real tracks are added — never the album-title fallback.
      patchVinylRelease(release.releaseId, existing => ({
        ...existing,
        ...(parsed.genre ? { genre: parsed.genre } : {}),
        tracks: mergeAiTracks(existing.tracks, finalTracks, { releaseId: release.releaseId, addMissing: aiFromTracks }),
      }));
      if (problems.length) setAiEstimateError(problems[0]);
      return next;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[AI estimate] failed for', release.title, msg);
      setAiEstimateError(msg);
      return null;
    } finally { setAiLoading(null); }
  }, [manualData, onManualDataChange, releaseInfoCache, setReleaseInfoCache, patchVinylRelease, hasAi]);

  const toggleReleaseInfo = useCallback(async (releaseId: number) => {
    if (infoOpen === releaseId) { setInfoOpen(null); return; }
    setInfoOpen(releaseId);
    if (releaseInfoCache.has(releaseId)) return;
    try {
      const r = await fetch(`/api/discogs/release-tracklist?id=${releaseId}`);
      if (!r.ok) return;
      const d = await r.json() as { label?: string; catno?: string; country?: string; notes?: string; formats?: string[]; year?: number };
      setReleaseInfoCache(prev => {
        const next = new Map(prev).set(releaseId, d);
        try { localStorage.setItem('djfriend-release-info', JSON.stringify(Object.fromEntries(next))); } catch { /* quota */ }
        return next;
      });
    } catch { /* ignore */ }
  }, [infoOpen, releaseInfoCache]);

  const releases = useMemo<DiscogsRelease[]>(() => {
    if (!collection) return [];
    let list = collection.releases.map(r =>
      rejectedMatches.has(r.releaseId)
        ? { ...r, inLibrary: false as boolean, matchConfidence: undefined, matchedFile: undefined }
        : r
    );

    if (filter === 'in-library')     list = list.filter(r => r.inLibrary && r.matchConfidence === 'exact');
    if (filter === 'not-in-library') list = list.filter(r => !r.inLibrary || r.matchConfidence === 'fuzzy');

    if (query.trim()) {
      const q = query.toLowerCase();
      list = list.filter(r =>
        r.title.toLowerCase().includes(q) ||
        r.artist.toLowerCase().includes(q) ||
        r.genres.some(g => g.toLowerCase().includes(q)) ||
        r.styles.some(s => s.toLowerCase().includes(q)),
      );
    }

    return [...list].sort((a, b) => {
      if (sort === 'year')  return (b.year ?? 0) - (a.year ?? 0);
      if (sort === 'title') return a.title.localeCompare(b.title);
      return a.artist.localeCompare(b.artist);
    });
  }, [collection, filter, query, sort, rejectedMatches]);

  const inLibraryCount    = collection?.releases.filter(r => r.inLibrary && r.matchConfidence === 'exact' && !rejectedMatches.has(r.releaseId)).length ?? 0;
  const notInLibraryCount = (collection?.releases.length ?? 0) - inLibraryCount;

  const aiEstimateAll = useCallback(async () => {
    const unestimated = releases.filter(r => {
      const m = manualData.get(r.releaseId);
      const matched = !!(library.find(s => s.file === m?.matchedFile)) || r.inLibrary;
      return !matched && !m?.aiPerTrack;
    });
    if (unestimated.length === 0) return;
    setAiEstimateError(null);
    setAiEstimateAllProgress({ done: 0, total: unestimated.length, errors: 0 });
    let current = new Map(manualData);
    let errors = 0;
    for (let i = 0; i < unestimated.length; i++) {
      const result = await aiEstimateVinyl(unestimated[i], current);
      if (result !== null) {
        current = result;
      } else {
        errors++;
      }
      setAiEstimateAllProgress({ done: i + 1, total: unestimated.length, errors });
      if (i < unestimated.length - 1) await new Promise(res => setTimeout(res, 300));
    }
    // Guarantee final state reflects all accumulated changes regardless of
    // whether intermediate onManualDataChange calls triggered re-renders.
    onManualDataChange(current);
    setAiEstimateAllProgress(null);
  }, [releases, manualData, library, aiEstimateVinyl, onManualDataChange]);

  if (!collection) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 text-center px-8">
        <div className="w-14 h-14 rounded-full bg-raised border border-line-2 flex items-center justify-center">
          <svg className="w-7 h-7 text-ink-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 9l10.5-3m0 6.553v3.75a2.25 2.25 0 01-1.632 2.163l-1.32.377a1.803 1.803 0 11-.99-3.467l2.31-.66a2.25 2.25 0 001.632-2.163zm0 0V2.25L9 5.25v10.303m0 0v3.75a2.25 2.25 0 01-1.632 2.163l-1.32.377a1.803 1.803 0 01-.99-3.467l2.31-.66A2.25 2.25 0 009 15.553z" />
          </svg>
        </div>
        <div>
          <p className="text-sm text-ink-2 font-medium mb-1">No collection synced yet</p>
          <p className="text-[11px] text-ink-3">
            {hasOAuth ? 'Sync your Discogs collection to browse it here.' : 'Connect your Discogs account in Settings first.'}
          </p>
        </div>
        {syncPhase === 'error' && syncMessage && (
          <p className="text-[11px] text-bad max-w-xs">{syncMessage}</p>
        )}
        {hasOAuth
          ? (
            <button type="button" onClick={onSync} disabled={syncPhase === 'syncing'}
              className="px-4 py-2 text-xs font-medium rounded-md bg-signal text-on-signal hover:bg-signal-strong disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer">
              {syncPhase === 'syncing' ? 'Syncing…' : '↺ Sync Collection'}
            </button>
          ) : (
            <button type="button" onClick={() => { window.location.href = '/api/discogs/connect' }}
              className="px-4 py-2 text-xs font-medium rounded-md border border-line-2 text-ink-2 hover:text-ink hover:border-signal transition-colors cursor-pointer">
              Connect Discogs ↗
            </button>
          )
        }
      </div>
    );
  }

  return (
    <div className="relative flex flex-col h-full overflow-hidden">

      {/* ── Toolbar ── */}
      <div className="flex-shrink-0 px-4 pt-4 pb-3 space-y-2.5">
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search artist, title, genre…"
          className="w-full rounded-md border border-line-2 bg-raised px-3 py-2 text-sm text-ink placeholder-ink-5 focus:outline-none focus:border-signal transition-colors"
        />

        <div className="flex items-center gap-2">
          {/* Filter pills */}
          <div className="flex rounded-md overflow-hidden border border-line-2 text-[11px] font-medium">
            {([
              ['all',            `All ${collection.releases.length}`],
              ['in-library',     `+Digital ${inLibraryCount}`],
              ['not-in-library', `Vinyl only ${notInLibraryCount}`],
            ] as [Filter, string][]).map(([f, label]) => (
              <button key={f} type="button" onClick={() => setFilter(f)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${filter === f ? 'bg-signal text-on-signal' : 'text-ink-3 hover:text-ink-2'}`}>
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 ml-auto text-[11px] text-ink-3">
            <span>Sort</span>
            {(['artist', 'title', 'year'] as SortKey[]).map(s => (
              <button key={s} type="button" onClick={() => setSort(s)}
                className={`px-2 py-1 rounded capitalize transition-colors cursor-pointer ${sort === s ? 'text-ink bg-line-2' : 'hover:text-ink-2'}`}>
                {s}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => { setPrintMode(m => !m); setPrintSelection(new Set()); }}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] transition-colors cursor-pointer flex-shrink-0 ${printMode ? 'border-signal bg-signal/10 text-signal-soft' : 'border-line-2 bg-raised text-ink-3 hover:border-signal hover:text-ink'}`}
          >
            <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="currentColor">
              <path d="M4 1h8a1 1 0 011 1v3H3V2a1 1 0 011-1z"/>
              <path d="M1 6h14a1 1 0 011 1v5a1 1 0 01-1 1h-2v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-1H1a1 1 0 01-1-1V7a1 1 0 011-1zm2 3.5a.5.5 0 100 1 .5.5 0 000-1zM4 11h8v3H4v-3z"/>
            </svg>
            Print stickers
          </button>

          <button
            type="button"
            onClick={onSync}
            disabled={syncPhase === 'syncing'}
            title="Sync Discogs collection"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-line-2 bg-raised text-[11px] text-ink-3 hover:border-signal hover:text-ink transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
          >
            <svg className={syncPhase === 'syncing' ? 'animate-spin' : ''} width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              {syncPhase === 'syncing'
                ? <path d="M8 2a6 6 0 0 1 0 12"/>
                : <><path d="M13.5 2.5A7 7 0 1 0 14 8"/><polyline points="14 2.5 14 6.5 10 6.5"/></>
              }
            </svg>
            {syncPhase === 'syncing' ? 'Syncing…' : 'Sync'}
          </button>

          {!canFill && onSetupVinylData && (
            <button
              type="button"
              onClick={onSetupVinylData}
              title="Vinyl has no audio file to analyse — connect GetSongBPM (free) and/or OpenAI to fill BPM and key"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-line-2 text-[11px] text-ink-3 hover:border-signal hover:text-ink transition-colors cursor-pointer flex-shrink-0"
            >
              Set up BPM &amp; key for vinyl
            </button>
          )}
          {canFill && (() => {
            const unmatchedWithoutEstimate = releases.filter(r => {
              const m = manualData.get(r.releaseId);
              const matched = !!(library.find(s => s.file === m?.matchedFile)) || r.inLibrary;
              return !matched && !m?.aiPerTrack;
            });
            const estimatedCount = releases.filter(r => {
              const m = manualData.get(r.releaseId);
              return !!(m?.aiBpm || (m?.aiBpmMin && m?.aiBpmMax) || m?.aiGenre);
            }).length;
            return (
              <>
                {unmatchedWithoutEstimate.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void aiEstimateAll()}
                    disabled={!!aiEstimateAllProgress}
                    title={`Fill BPM, key${hasAi ? ' and genre' : ''} for ${unmatchedWithoutEstimate.length} release${unmatchedWithoutEstimate.length !== 1 ? 's' : ''} not in your library`}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-signal/40 bg-signal/10 text-[11px] text-signal-soft hover:border-signal hover:bg-signal/20 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
                  >
                    {aiEstimateAllProgress ? (
                      <>
                        <span className="w-2.5 h-2.5 rounded-full border border-signal-soft/40 border-t-signal-soft animate-spin" />
                        {aiEstimateAllProgress.done}/{aiEstimateAllProgress.total}
                        {!!aiEstimateAllProgress.errors && (
                          <span className="text-bad"> {aiEstimateAllProgress.errors} failed</span>
                        )}
                      </>
                    ) : (
                      <>
                        Fill BPM &amp; key ({unmatchedWithoutEstimate.length})
                      </>
                    )}
                  </button>
                )}
                {estimatedCount > 0 && !aiEstimateAllProgress && (
                  <button
                    type="button"
                    onClick={() => {
                      clearAiEstimates(releases.map(r => r.releaseId));
                    }}
                    title={`Clear AI estimations for ${estimatedCount} record${estimatedCount !== 1 ? 's' : ''}`}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-bad/30 bg-bad/5 text-[11px] text-bad-soft hover:border-bad/60 hover:bg-bad/10 transition-colors cursor-pointer flex-shrink-0"
                  >
                    ✕ Clear all ({estimatedCount})
                  </button>
                )}
              </>
            );
          })()}
        </div>

        {aiEstimateError && (
          <div className="text-[10px] text-bad leading-tight">
            AI error: {aiEstimateError}
          </div>
        )}

        {autoImportProgress && (
          <div className="flex items-center gap-2 text-[10px] text-ink-3">
            <svg className="animate-spin flex-shrink-0" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M8 2a6 6 0 0 1 0 12"/></svg>
            <span>Syncing from Discogs… {autoImportProgress.done}/{autoImportProgress.total}</span>
            <div className="flex-1 h-1 rounded-full bg-line overflow-hidden">
              <div className="h-full rounded-full bg-signal transition-all" style={{ width: `${(autoImportProgress.done / autoImportProgress.total) * 100}%` }} />
            </div>
          </div>
        )}

        <div className="text-[10px] text-ink-3">
          <span>{releases.length} release{releases.length !== 1 ? 's' : ''}{query ? ' found' : ''}</span>
        </div>
      </div>

      {/* ── Grid ── */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {releases.length === 0 && (
          <p className="text-center text-ink-3 text-sm pt-16">No releases match your filter.</p>
        )}
        <div className="grid grid-cols-6 gap-x-3 gap-y-5">
          {releases.map(release => {
            const manual  = manualData.get(release.releaseId);
            const comment = manual?.comment;
            const imageSrc = proxyThumb(release.coverImage ?? release.thumb);
            const isEditComment = editingComment === release.releaseId;
            const isLinking     = linking === release.releaseId;

            const manualLinkedSong = manual?.matchedFile
              ? library.find(s => s.file === manual.matchedFile)
              : null;
            const effectivelyMatched   = release.inLibrary || !!manualLinkedSong;
            const effectiveMatchedFile = release.matchedFile ?? manual?.matchedFile;
            const bpm     = release.bpm     ?? manualLinkedSong?.bpm     ?? manual?.bpm;
            const camelot = release.camelot ?? manualLinkedSong?.camelot ?? manual?.camelot;
            const energy  = release.energy  ?? manualLinkedSong?.energy;
            const matchedSong = manualLinkedSong ?? (release.matchedFile ? library.find(s => s.file === release.matchedFile) : null);
            const semanticTags = matchedSong?.semanticTags;
            const isManualLink = !release.inLibrary && !!manualLinkedSong;
            const canEdit = !effectivelyMatched;
            const q = encodeURIComponent(`${release.artist} ${release.title}`);

            const isSelected = printSelection.has(release.releaseId);

            return (
              <div key={release.releaseId}
                className={`group flex flex-col bg-panel border border-line hover:border-line-2 transition-colors rounded-lg overflow-hidden ${printMode ? 'cursor-pointer' : ''} ${printMode && isSelected ? 'ring-2 ring-signal' : ''}`}
                onClick={printMode ? () => setPrintSelection(prev => { const n = new Set(prev); if (isSelected) { n.delete(release.releaseId); } else { n.add(release.releaseId); } return n; }) : undefined}
              >
                {/* ── Print mode checkbox overlay ── */}
                {printMode && (
                  <div className="absolute top-2 left-2 z-10 pointer-events-none">
                    <div className={`w-5 h-5 rounded border-2 flex items-center justify-center ${isSelected ? 'bg-signal border-signal' : 'bg-black/40 border-white/50'}`}>
                      {isSelected && <svg viewBox="0 0 16 16" className="w-3 h-3 text-on-signal" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="3 8 6.5 11.5 13 5"/></svg>}
                    </div>
                  </div>
                )}

                {/* ── Art ── */}
                <div className="relative">
                <AlbumArt
                  release={release}
                  imageSrc={imageSrc}
                  isManualLink={isManualLink}
                  effectivelyMatched={effectivelyMatched}
                />
                </div>

                {/* ── Details ── */}
                <div className="px-2 pt-2 pb-2 flex flex-col gap-1.5">

                  {/* Title + artist */}
                  <div>
                    <p className="text-[11px] font-bold text-ink leading-snug line-clamp-2">{release.title}</p>
                    <p className="text-[10px] font-medium text-ink-3 leading-snug mt-0.5 truncate">{release.artist}</p>
                    {release.year && <p className="text-[10px] font-semibold text-ink-5 mt-0.5">{release.year}</p>}
                    {semanticTags && (semanticTags.vibeTags.length > 0 || semanticTags.moodTags.length > 0) && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {semanticTags.vibeTags.map(t => (
                          <span key={t} className="px-1.5 py-0.5 rounded-full text-[9px] font-medium whitespace-nowrap"
                            style={{ backgroundColor: theme.tag.vibe.bg, color: theme.tag.vibe.text }}>{t}</span>
                        ))}
                        {semanticTags.moodTags.map(t => (
                          <span key={t} className="px-1.5 py-0.5 rounded-full text-[9px] font-medium whitespace-nowrap"
                            style={{ backgroundColor: theme.tag.mood.bg, color: theme.tag.mood.text }}>{t}</span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Genre — pre-filled from Discogs, user can override */}
                  {(() => {
                    const discogsGenre = [...release.genres, ...release.styles].filter(Boolean)[0];
                    const storedGenre  = vinylStore[release.releaseId]?.genre;
                    return (
                      <input
                        key={`genre-${release.releaseId}`}
                        type="text"
                        placeholder={discogsGenre ?? 'Genre…'}
                        defaultValue={storedGenre ?? discogsGenre ?? ''}
                        onBlur={e => {
                          const existing = vinylStore[release.releaseId] ?? { tracks: [] };
                          updateVinylData(release.releaseId, { ...existing, genre: e.target.value.trim() || undefined });
                        }}
                        aria-label="Genre" title="Genre — click to edit" className="w-[calc(100%+1rem)] -mx-2 rounded-md px-2 py-1 text-[11px] bg-transparent border border-transparent text-ink-3 placeholder-ink-6 hover:border-line-2 focus:outline-none focus:border-signal focus:bg-well focus:text-ink transition-colors"
                      />
                    );
                  })()}

                  {/* AI estimate — unmatched releases only */}
                  {canEdit && canFill && (() => {
                    const aiData = manual;
                    const isRunning = aiLoading === release.releaseId;

                    // Compute BPM display from per-track data (preferred) or release-level fallback
                    const trackBpmValues = (vinylStore[release.releaseId]?.tracks ?? [])
                      .map(t => t.bpm).filter((b): b is number => !!b);
                    const minTBpm = trackBpmValues.length ? Math.min(...trackBpmValues) : null;
                    const maxTBpm = trackBpmValues.length ? Math.max(...trackBpmValues) : null;
                    const bpmLabel = minTBpm !== null
                      ? (minTBpm !== maxTBpm ? `${minTBpm}–${maxTBpm} BPM` : `${minTBpm} BPM`)
                      : aiData?.aiBpm ? `${aiData.aiBpm} BPM`
                      : (aiData?.aiBpmMin && aiData?.aiBpmMax) ? `~${aiData.aiBpmMin}–${aiData.aiBpmMax} BPM`
                      : null;
                    const hasAnyBpm = !!bpmLabel || !!(aiData?.aiBpmMin && aiData?.aiBpmMax);

                    return (
                      <div className="flex flex-col gap-1">
                        {aiData?.aiGenre && (
                          <span className="self-start px-1.5 py-0.5 rounded text-[9px] font-medium bg-signal/20 text-signal-soft border border-signal/30">
                            ✦ {aiData.aiGenre}
                          </span>
                        )}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {bpmLabel && (
                            <span className="text-[10px] text-ink-2 tabular-nums font-mono font-semibold">
                              {bpmLabel}
                            </span>
                          )}
                          {!aiData?.aiPerTrack && !isRunning && (
                            <button type="button"
                              onClick={() => { setExpandedTracks(release.releaseId); void aiEstimateVinyl(release); }}
                              disabled={isRunning || !!aiEstimateAllProgress}
                              className="text-[9px] text-ink-5 hover:text-signal-soft disabled:opacity-40 transition-colors cursor-pointer"
                            >
                              {hasAnyBpm ? 'Fill per track' : 'Fill BPM & key'}
                            </button>
                          )}
                          {isRunning && (
                            <span className="text-[9px] text-ink-5">…</span>
                          )}
                          {(hasAnyBpm || aiData?.aiGenre) && !isRunning && (
                            <button
                              type="button"
                              onClick={() => clearAiEstimates([release.releaseId])}
                              title="Clear AI estimation"
                              className="text-[9px] text-ink-6 hover:text-bad transition-colors cursor-pointer ml-auto"
                            >
                              ✕ clear
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* BPM / key / energy — matched releases only */}
                  {!canEdit && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {bpm     && <span className="text-[11px] font-semibold text-ink-2 tabular-nums">{Math.round(bpm)} BPM</span>}
                        {camelot && <span className="text-[11px] font-bold text-signal-soft">{camelot}</span>}
                        {energy != null && (
                          <div className="flex-1 min-w-[2rem] h-1.5 rounded-full bg-raised-2 overflow-hidden" title={`Energy ${Math.round(energy * 100)}%`}>
                            <div className="h-full rounded-full bg-signal-soft" style={{ width: `${energy * 100}%` }} />
                          </div>
                        )}
                      </div>
                      {effectiveMatchedFile && (
                        <div className="flex items-center gap-1">
                          <p className="text-[10px] text-ink-5 truncate font-mono flex-1">
                            {effectiveMatchedFile.split(/[\\/]/).pop()}
                          </p>
                          <button type="button"
                            onClick={() => isManualLink ? unlinkFile(release.releaseId) : rejectMatch(release.releaseId)}
                            className="flex-shrink-0 text-ink-5 hover:text-bad transition-colors cursor-pointer"
                            title={isManualLink ? 'Remove link' : 'Remove match'}>
                            <svg viewBox="0 0 16 16" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                              <line x1="12" y1="4" x2="4" y2="12"/><line x1="4" y1="4" x2="12" y2="12"/>
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* AI tags from listening notes */}
                  {manual?.aiTags && manual.aiTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {manual.aiTags.map(tag => (
                        <span key={tag} className="px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-signal/13 text-signal-soft border border-signal/20">{tag}</span>
                      ))}
                    </div>
                  )}

                  {/* Comment */}
                  {isEditComment ? (
                    <div className="flex flex-col gap-1.5">
                      <textarea ref={commentRef} placeholder="Notes…" defaultValue={comment ?? ''} rows={2}
                        className="w-full rounded px-2 py-1 text-[11px] bg-raised border border-line-2 text-ink placeholder-ink-5 focus:outline-none focus:border-signal resize-none" />
                      <div className="flex gap-1.5 flex-wrap">
                        <button type="button" onClick={() => saveComment(release.releaseId)}
                          className="text-[10px] px-2.5 py-1 rounded bg-signal text-on-signal cursor-pointer hover:bg-signal-strong transition-colors">Save</button>
                        <button type="button" onClick={() => setEditingComment(null)}
                          className="text-[10px] px-2.5 py-1 rounded border border-line-2 text-ink-3 cursor-pointer hover:text-ink-2 transition-colors">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <p className={`text-[11px] italic line-clamp-2 cursor-pointer transition-colors ${comment ? 'text-ink-5 hover:text-ink-5' : 'text-ink-6 hover:text-ink-5'}`}
                      onClick={() => setEditingComment(release.releaseId)}>{comment ?? 'Add note…'}</p>
                  )}

                  {/* Release info panel */}
                  {infoOpen === release.releaseId && (() => {
                    const info = releaseInfoCache.get(release.releaseId);
                    return (
                      <div className="bg-raised border border-line-2 rounded-md px-2 py-1.5 text-[10px] text-ink-2 flex flex-col gap-0.5">
                        {info ? (
                          <>
                            {(info.label || info.catno) && (
                              <div><span className="text-ink-3">Label </span>{[info.label, info.catno].filter(Boolean).join(' · ')}</div>
                            )}
                            {info.country && <div><span className="text-ink-3">Country </span>{info.country}</div>}
                            {info.formats?.length ? <div><span className="text-ink-3">Format </span>{info.formats.join(', ')}</div> : null}
                            {info.notes && <div className="text-ink-3 italic mt-0.5">{info.notes}</div>}
                            {!info.label && !info.country && !info.formats?.length && !info.notes && (
                              <span className="text-ink-3">No extra info</span>
                            )}
                          </>
                        ) : (
                          <span className="text-ink-3">Loading…</span>
                        )}
                      </div>
                    );
                  })()}

                  {/* ── Action row ── */}
                  <div className="flex items-center gap-2 pt-1">
                    <a href={`https://www.discogs.com/release/${release.releaseId}`} target="_blank" rel="noopener noreferrer"
                      className="text-ink-5 hover:text-ink transition-colors" title="Open on Discogs">
                      <DiscogsIcon size={14} />
                    </a>
                    <a href={`https://www.beatport.com/search/tracks?q=${q}`} target="_blank" rel="noopener noreferrer"
                      className="text-ink-5 hover:text-[#01ff95] transition-colors" title="Search on Beatport">
                      <BeatportIcon size={14} />
                    </a>
                    <a href={`https://www.traxsource.com/search?term=${q}`} target="_blank" rel="noopener noreferrer"
                      className="text-ink-5 hover:text-[#00aaff] transition-colors" title="Search on Traxsource">
                      <TraxsourceIcon size={14} />
                    </a>
                    {hasSpotify && (
                      <a href={`https://open.spotify.com/search/${q}`} target="_blank" rel="noopener noreferrer"
                        className="text-ink-5 hover:text-spotify transition-colors" title="Search on Spotify">
                        <SpotifyIcon size={14} />
                      </a>
                    )}
                    <button type="button"
                      onClick={() => void toggleReleaseInfo(release.releaseId)}
                      className={`transition-colors cursor-pointer ${infoOpen === release.releaseId ? 'text-signal-soft' : 'text-ink-5 hover:text-signal-soft'}`}
                      title="Release info">
                      <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="currentColor">
                        <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm-.75 1.5h1.5v4h-1.5v-4z"/>
      </svg>
                    </button>

                    <div className="flex items-center gap-2 ml-auto">
                      <button type="button"
                        onClick={() => setExpandedTracks(expandedTracks === release.releaseId ? null : release.releaseId)}
                        className={`transition-colors cursor-pointer ${expandedTracks === release.releaseId ? 'text-signal-soft' : 'text-ink-5 hover:text-signal-soft'}`}
                        title="Edit track list">
                        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                          <line x1="2" y1="4" x2="14" y2="4"/>
                          <line x1="2" y1="8" x2="14" y2="8"/>
                          <line x1="2" y1="12" x2="10" y2="12"/>
                        </svg>
                      </button>
                      <button type="button"
                        onClick={() => setLinking(isLinking ? null : release.releaseId)}
                        className={`transition-colors cursor-pointer ${isLinking ? 'text-signal-soft' : 'text-ink-5 hover:text-signal-soft'}`}
                        title="Link digital file">
                        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                          <path d="M7 9a3 3 0 0 0 4.243 0l2-2a3 3 0 0 0-4.243-4.243l-1 1"/>
                          <path d="M9 7a3 3 0 0 0-4.243 0l-2 2a3 3 0 0 0 4.243 4.243l1-1"/>
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* File picker dropdown */}
                  {isLinking && (
                    <FilePicker
                      library={library}
                      onPick={s => linkFile(release.releaseId, s)}
                      onClose={() => setLinking(null)}
                    />
                  )}

                  {/* Vinyl track editor */}
                  {expandedTracks === release.releaseId && (
                    <VinylTrackEditor
                      releaseId={release.releaseId}
                      data={vinylStore[release.releaseId] ?? { tracks: [] }}
                      onChange={d => updateVinylData(release.releaseId, d)}
                      discogsGenre={[...release.genres, ...release.styles].filter(Boolean)[0]}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Footer ── */}
      <div className="flex-shrink-0 border-t border-line px-4 py-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-ink-3">
          {collection.username} · {(() => {
            const d = Math.floor((+new Date() - collection.syncedAt) / 86400000);
            return d === 0 ? 'synced today' : `synced ${d}d ago`;
          })()}
        </span>
        <button type="button" onClick={onSync} disabled={syncPhase === 'syncing'}
          className="text-[11px] text-ink-3 hover:text-ink-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer">
          {syncPhase === 'syncing' ? 'Syncing…' : '↺ Re-sync'}
        </button>
      </div>
        <p className="mt-1 text-[9px] leading-snug text-ink-4">
          Data from <a href={DISCOGS_URL} target="_blank" rel="noreferrer" className="underline hover:text-ink-2">Discogs</a>. {DISCOGS_NOTICE}
        </p>
        {hasApiKey('getSongBpmKey') && (
          <p className="mt-0.5 text-[9px] leading-snug text-ink-4">
            BPM &amp; key data for vinyl from <a href="https://getsongbpm.com" target="_blank" rel="noreferrer" className="underline hover:text-ink-2">GetSongBPM</a>.
          </p>
        )}
      </div>

      {/* Floating print stickers bar */}
      {printMode && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-raised-2 border border-signal shadow-2xl whitespace-nowrap">
          {printSelection.size === 0 ? (
            <>
              <span className="text-[12px] text-ink-3">Click releases to select</span>
              <div className="w-px h-4 bg-line-2" />
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-ink-3">Size</span>
                {PRINT_PRESETS.map(p => {
                  const active = printSettings.stickerW === p.w && printSettings.stickerH === p.h;
                  return (
                    <button key={p.label} type="button"
                      onClick={() => {
                        const s = { stickerW: p.w, stickerH: p.h };
                        setPrintSettings(s);
                        setCustomSize(false);
                        try { localStorage.setItem('djfriend-print-settings', JSON.stringify(s)); } catch { /* quota */ }
                      }}
                      className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${active ? 'bg-signal text-on-signal' : 'text-ink-3 hover:text-ink border border-line-2 hover:border-signal'}`}>
                      {p.label}
                    </button>
                  );
                })}
                <button type="button"
                  onClick={() => setCustomSize(v => !v)}
                  className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${customSize ? 'bg-signal text-on-signal' : 'text-ink-3 hover:text-ink border border-line-2 hover:border-signal'}`}>
                  Custom
                </button>
                {customSize && (
                  <>
                    <input type="number" min={20} max={300}
                      value={printSettings.stickerW}
                      onChange={e => {
                        const s = { ...printSettings, stickerW: Math.max(20, Number(e.target.value)) };
                        setPrintSettings(s);
                        try { localStorage.setItem('djfriend-print-settings', JSON.stringify(s)); } catch { /* quota */ }
                      }}
                      className="w-12 bg-raised border border-line-2 rounded px-1.5 py-0.5 text-[11px] text-ink text-center focus:outline-none focus:border-signal"
                    />
                    <span className="text-ink-3 text-[11px]">×</span>
                    <input type="number" min={20} max={300}
                      value={printSettings.stickerH}
                      onChange={e => {
                        const s = { ...printSettings, stickerH: Math.max(20, Number(e.target.value)) };
                        setPrintSettings(s);
                        try { localStorage.setItem('djfriend-print-settings', JSON.stringify(s)); } catch { /* quota */ }
                      }}
                      className="w-12 bg-raised border border-line-2 rounded px-1.5 py-0.5 text-[11px] text-ink text-center focus:outline-none focus:border-signal"
                    />
                    <span className="text-ink-3 text-[10px]">mm</span>
                  </>
                )}
              </div>
            </>
          ) : (() => {
              const { stickerW: w, stickerH: h } = printSettings;
              const tracksPerSticker = Math.max(4, Math.round(h / 100 * 6));
              const cols = Math.max(1, Math.floor(190 / (w + 5)));
              const perPage = cols * Math.max(1, Math.floor(277 / (h + 5)));
              const totalStickers = [...printSelection].reduce((sum, id) => {
                const t = vinylStore[id]?.tracks.length ?? 0;
                return sum + Math.ceil(Math.max(t, 1) / tracksPerSticker);
              }, 0);
              const pages = Math.ceil(totalStickers / perPage);
              return (
                <span className="text-[12px] text-signal-soft font-medium">
                  {printSelection.size} sticker{printSelection.size !== 1 ? 's' : ''} · ~{pages} A4 page{pages !== 1 ? 's' : ''}
                </span>
              );
            })()
          }
          {printSelection.size > 0 && (
            <button type="button"
              onClick={() => {
                const { stickerW: w, stickerH: h } = printSettings;
                const tracksPerSticker = Math.max(4, Math.round(h / 100 * 6));
                const stickers = [...printSelection].flatMap(id => {
                  const rel = collection!.releases.find(r => r.releaseId === id);
                  if (!rel) return [];
                  const manual = manualData.get(id);
                  const tracks = vinylStore[id]?.tracks ?? [];
                  const toCell = (t: VinylTrackEntry[]) => {
                    const html = buildStickerHtml({ artist: rel.artist, title: rel.title, year: rel.year, genres: rel.genres, styles: rel.styles, comment: manual?.comment, tracks: t, w, h });
                    return `${extractStickerStyle(html)}<div style="font-family:'Helvetica Neue',Arial,sans-serif;font-size:6pt;color:#111">${extractStickerBody(html)}</div>`;
                  };
                  if (tracks.length <= tracksPerSticker) return [toCell(tracks)];
                  const chunks: VinylTrackEntry[][] = [];
                  for (let i = 0; i < tracks.length; i += tracksPerSticker) chunks.push(tracks.slice(i, i + tracksPerSticker));
                  return chunks.map(toCell);
                }).filter(Boolean);
                setPrintPreview({ html: buildA4Html(stickers, w, h), isA4: true });
                setPrintMode(false);
                setPrintSelection(new Set());
              }}
              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-signal text-on-signal text-[12px] hover:bg-signal-strong transition-colors cursor-pointer">
              OK — Print
            </button>
          )}
          <button type="button" onClick={() => { setPrintMode(false); setPrintSelection(new Set()); setCustomSize(false); }}
            className="text-ink-3 hover:text-ink-2 transition-colors cursor-pointer text-[11px]">
            Cancel
          </button>
        </div>
      )}

      {/* Print preview modal */}
      {printPreview && (() => {
        const MM_TO_PX = 3.7795;
        const W = printPreview.isA4 ? 560 : Math.round(printSettings.stickerW * MM_TO_PX);
        const H = printPreview.isA4 ? 793 : Math.round(printSettings.stickerH * MM_TO_PX);
        // iframe renders at real px size; we scale it down to fit viewport
        const maxH = window.innerHeight * 0.78;
        const scale = Math.min(1, maxH / H);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75" onClick={() => setPrintPreview(null)}>
            <div className="flex flex-col gap-3" onClick={e => e.stopPropagation()}>
              {/* Label */}
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] text-ink-3">
                  {printPreview.isA4 ? `A4 layout · ${printSettings.stickerW}×${printSettings.stickerH}mm stickers` : `Sticker preview (${printSettings.stickerW}×${printSettings.stickerH}mm)`}
                </span>
                <button type="button" onClick={() => setPrintPreview(null)} className="text-ink-3 hover:text-ink transition-colors cursor-pointer text-[18px] leading-none">×</button>
              </div>

              {/* Scaled preview */}
              <div className="bg-white rounded shadow-2xl overflow-hidden" style={{ width: W * scale, height: H * scale }}>
                <div style={{ width: W, height: H, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
                  <iframe
                    srcDoc={printPreview.html}
                    style={{ width: W, height: H, border: 'none', display: 'block' }}
                    scrolling="no"
                  />
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setPrintPreview(null)}
                  className="px-3 py-1.5 rounded border border-line-2 text-ink-3 text-[12px] hover:text-ink transition-colors cursor-pointer">
                  Cancel
                </button>
                <button type="button" onClick={() => { printHtml(printPreview.html); setPrintPreview(null); }}
                  className="px-4 py-1.5 rounded bg-signal text-on-signal text-[12px] hover:bg-signal-strong transition-colors cursor-pointer flex items-center gap-1.5">
                  <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="currentColor">
                    <path d="M4 1h8a1 1 0 011 1v3H3V2a1 1 0 011-1z"/>
                    <path d="M1 6h14a1 1 0 011 1v5a1 1 0 01-1 1h-2v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-1H1a1 1 0 01-1-1V7a1 1 0 011-1zm2 3.5a.5.5 0 100 1 .5.5 0 000-1zM4 11h8v3H4v-3z"/>
                  </svg>
                  Print
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
