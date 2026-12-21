// Auto-tagger: turns what the file and the online databases say about a track into per-field
// suggestions with a confidence. Pure — lookups live in src/autoTag.ts, saving in app/services.
import type { AutoTagCandidate, AutoTagField, AutoTagLookup, AutoTagSuggestion, AutoTagValues, Song } from '../types';

export const AUTO_TAG_FIELDS: AutoTagField[] = ['artist', 'title', 'album', 'label', 'catalogNumber', 'year', 'genres', 'isrc'];

export const AUTO_TAG_FIELD_LABELS: Record<AutoTagField, string> = {
  artist: 'Artist', title: 'Title', album: 'Album', label: 'Label', catalogNumber: 'Catalog #',
  year: 'Year', genres: 'Genre', isrc: 'ISRC',
};

/** A match must be at least this close to be used at all. */
export const MIN_MATCH = 0.6;
/** Existing values are only replaced (pre-ticked) when the match is at least this close. */
export const OVERRIDE_MATCH = 0.85;

// ── String matching ──────────────────────────────────────────────────────────

/** Lower-case, no accents, no "(Original Mix)" / "feat." noise, punctuation → spaces. */
export function normalizeTagText(s: string): string {
  return s
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\((original|extended|radio)( mix| version| edit)?\)/g, ' ')
    .replace(/\b(feat|ft|featuring)\.?\s/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}

/** Dice similarity of character bigrams on normalised text, 0–1. */
export function textSimilarity(a: string, b: string): number {
  const x = normalizeTagText(a), y = normalizeTagText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = bigrams(x), B = bigrams(y);
  let inter = 0, total = 0;
  for (const [g, n] of A) { inter += Math.min(n, B.get(g) ?? 0); total += n; }
  for (const n of B.values()) total += n;
  return (2 * inter) / total;
}

/** Artist lists match regardless of order or separator ("A & B" ≈ "B, A"). */
function artistSimilarity(a: string, b: string): number {
  const split = (s: string) => normalizeTagText(s).split(/ (?:and|x|vs|with) | /).filter(Boolean).sort().join(' ');
  return Math.max(textSimilarity(a, b), textSimilarity(split(a), split(b)));
}

// ── Reading the track itself ─────────────────────────────────────────────────

/** True for missing or placeholder values ("Unknown Artist", "Track 01", "untitled"). */
export function isJunkTag(s: string | undefined): boolean {
  const t = (s ?? '').trim().toLowerCase();
  return !t || /^(unknown|untitled|various|va|n\/a|none|-+|\?+)( artist| title| track)?$/.test(t) || /^(track|audiotrack|piste)\s*\d+$/.test(t) || /^\d+$/.test(t);
}

/** "01 - Artist - Title (Remix).mp3" → { artist, title }. Track numbers and the extension are dropped. */
export function parseTagsFromFilename(fileName: string): { artist?: string; title?: string } {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_/g, ' ');
  const noNum = base.replace(/^\s*\d{1,3}\s*[-.)]\s*/, '').replace(/\s+/g, ' ').trim();
  const parts = noNum.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return noNum ? { title: noNum } : {};
}

// ── Scoring candidates ──────────────────────────────────────────────────────

/** How sure we are that an online candidate is this track, 0–1. */
export function matchConfidence(query: { artist: string; title: string; isrc?: string }, c: AutoTagCandidate): number {
  if (c.source === 'file') return 0.95;
  if (c.source === 'filename') return 0.7;
  if (query.isrc && c.isrc && query.isrc.toUpperCase() === c.isrc.toUpperCase()) return 1;
  const a = query.artist && c.artist ? artistSimilarity(query.artist, c.artist) : 0.5;
  // Discogs searches by track title but returns releases — the title matched on their side
  const t = c.title ? textSimilarity(query.title, c.title) : (c.source === 'discogs' ? 0.85 : 0);
  let conf = a * 0.45 + t * 0.55;
  if (c.sourceScore != null && c.sourceScore < 90) conf *= 0.9 + c.sourceScore / 1000;
  if (a < 0.5 || t < 0.5) conf = Math.min(conf, 0.5);   // one side clearly wrong → not this track
  return Math.round(Math.min(1, conf) * 100) / 100;
}

// ── Building suggestions ────────────────────────────────────────────────────

const SOURCE_RANK: Record<AutoTagCandidate['source'], Record<AutoTagField, number>> = {
  // lower = preferred for that field
  file:        { artist: 1, title: 1, album: 1, label: 2, catalogNumber: 2, year: 2, genres: 3, isrc: 0 },
  filename:    { artist: 3, title: 3, album: 9, label: 9, catalogNumber: 9, year: 9, genres: 9, isrc: 9 },
  musicbrainz: { artist: 0, title: 0, album: 0, label: 1, catalogNumber: 1, year: 0, genres: 2, isrc: 1 },
  discogs:     { artist: 2, title: 2, album: 2, label: 0, catalogNumber: 0, year: 1, genres: 0, isrc: 9 },
};

function currentValue(song: Song, field: AutoTagField): AutoTagValues[AutoTagField] {
  switch (field) {
    case 'artist': return song.artist;
    case 'title': return song.title;
    case 'genres': return song.genres;
    default: return song[field];
  }
}

/** The "(… Mix)" / "[… Remix]" part of a title, lower-cased; '' if none. */
function mixInfo(title: string): string {
  return (title.match(/[([][^)\]]*[)\]]/g) ?? []).join(' ').toLowerCase();
}

function display(v: AutoTagValues[AutoTagField]): string {
  if (v == null) return '';
  return Array.isArray(v) ? v.join(', ') : String(v);
}

function isEmpty(field: AutoTagField, v: AutoTagValues[AutoTagField]): boolean {
  if (Array.isArray(v)) return v.length === 0;
  if (field === 'artist' || field === 'title') return isJunkTag(v as string | undefined);
  return v == null || String(v).trim() === '';
}

function sameValue(field: AutoTagField, a: AutoTagValues[AutoTagField], b: AutoTagValues[AutoTagField]): boolean {
  if (field === 'genres') {
    const set = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(g => normalizeTagText(String(g))))].sort().join('|');
    return set(a) === set(b);
  }
  if (field === 'isrc' || field === 'catalogNumber') return display(a).replace(/[\s-]/g, '').toUpperCase() === display(b).replace(/[\s-]/g, '').toUpperCase();
  // Exact text (case included) — fixing "adam beyer" → "Adam Beyer" is a real suggestion
  return display(a).trim() === display(b).trim();
}

/**
 * Per-field suggestions for one track. Only fields whose suggested value differs from the
 * current one are returned. Empty fields are pre-ticked at MIN_MATCH; filled ones only at
 * OVERRIDE_MATCH (artist/title: only when the current value is junk or differs just in spelling).
 */
export function buildAutoTagSuggestions(song: Song, lookup: AutoTagLookup): AutoTagSuggestion[] {
  const fileCand = lookup.candidates.find(c => c.source === 'file');
  const query = {
    artist: !isJunkTag(song.artist) ? song.artist : fileCand?.artist ?? '',
    title: !isJunkTag(song.title) ? song.title : fileCand?.title ?? '',
    isrc: song.isrc ?? fileCand?.isrc,
  };
  const fromName = parseTagsFromFilename(song.filePath ?? song.file);
  const candidates: AutoTagCandidate[] = [...lookup.candidates];
  if (fromName.title) candidates.push({ source: 'filename', ...fromName });

  // Best candidate per source; drop the ones that are clearly a different track
  const scored = candidates
    .map(c => ({ c, conf: matchConfidence(query.title ? query : { ...query, title: fromName.title ?? '' }, c) }))
    .filter(x => x.conf >= MIN_MATCH)
    .sort((a, b) => b.conf - a.conf);

  const out: AutoTagSuggestion[] = [];
  for (const field of AUTO_TAG_FIELDS) {
    const cur = currentValue(song, field);
    const curEmpty = isEmpty(field, cur);
    // Artist/title from the filename only fill junk values
    const options = scored.filter(({ c }) => {
      const v = c[field];
      if (v == null || (Array.isArray(v) ? v.length === 0 : String(v).trim() === '')) return false;
      if (c.source === 'filename' && !curEmpty) return false;
      return true;
    });
    if (options.length === 0) continue;

    let pick = options[0];
    if (field === 'year') {
      // The original release year: the earliest among confident matches
      const confident = options.filter(o => o.conf >= OVERRIDE_MATCH);
      const pool = confident.length ? confident : options;
      pick = pool.reduce((best, o) => ((o.c.year ?? 9999) < (best.c.year ?? 9999) ? o : best));
    } else {
      // Among matches close in confidence (≤ 0.1 apart), prefer the source that's best for this field
      const top = options.filter(o => o.conf >= options[0].conf - 0.1);
      pick = top.reduce((best, o) => (SOURCE_RANK[o.c.source][field] < SOURCE_RANK[best.c.source][field] ? o : best));
    }

    const value = pick.c[field]!;
    if (sameValue(field, cur, value)) continue;
    // Never drop the mix name: "Trasporto (Original Mix)" must not become "Trasporto"
    if (field === 'title' && !curEmpty && mixInfo(display(cur)) && !mixInfo(display(value))) continue;
    let selected = curEmpty ? pick.conf >= MIN_MATCH : pick.conf >= OVERRIDE_MATCH;
    if ((field === 'artist' || field === 'title') && !curEmpty) {
      // Only swap a real name for a spelling/format fix of the same name
      selected = selected && textSimilarity(display(cur), display(value)) >= 0.8;
    }
    out.push({
      field, current: display(cur), suggested: display(value), value,
      source: pick.c.source, confidence: pick.conf, selected,
    });
  }
  return out;
}

/** The selected suggestions as a tag patch for saving. */
export function autoTagPatch(suggestions: AutoTagSuggestion[]): AutoTagValues {
  const patch: AutoTagValues = {};
  for (const s of suggestions) {
    if (!s.selected) continue;
    if (s.field === 'genres') patch.genres = s.value as string[];
    else if (s.field === 'year') patch.year = Number(s.value);
    else patch[s.field] = String(s.value);
  }
  return patch;
}

/** Which fields Auto-tag may change, and whether it may replace values that are already set. */
export interface AutoTagScope {
  fields: AutoTagField[];
  overwrite: boolean;   // false = only fill empty fields
}

export const DEFAULT_AUTO_TAG_SCOPE: AutoTagScope = { fields: [...AUTO_TAG_FIELDS], overwrite: true };

/** Suggestions allowed by the scope: chosen fields only, and only empty ones unless overwriting. */
export function filterAutoTagSuggestions(suggestions: AutoTagSuggestion[], scope: AutoTagScope): AutoTagSuggestion[] {
  const allowed = new Set(scope.fields);
  return suggestions.filter(s => allowed.has(s.field) && (scope.overwrite || s.current.trim() === ''));
}

/** Parses a stored scope, dropping unknown fields; falls back to the default. */
export function parseAutoTagScope(raw: unknown): AutoTagScope {
  if (!raw || typeof raw !== 'object') return DEFAULT_AUTO_TAG_SCOPE;
  const r = raw as { fields?: unknown; overwrite?: unknown };
  const fields = Array.isArray(r.fields) ? AUTO_TAG_FIELDS.filter(f => (r.fields as unknown[]).includes(f)) : DEFAULT_AUTO_TAG_SCOPE.fields;
  return { fields, overwrite: typeof r.overwrite === 'boolean' ? r.overwrite : true };
}

/** Field values as typed in the Get Info form (strings; genres comma-separated). */
export interface TrackFormValues {
  title: string;
  artist: string;
  genres: string;
  album: string;
  label: string;
  catalogNumber: string;
  year: string;
}

/**
 * "Suggest" for one empty Get Info field: the best confident value from an Auto-tag lookup,
 * as form text (genres joined with ", "). Uses the form's current values, so a title typed
 * a moment ago improves the match. Returns null when nothing matches well enough.
 */
export function suggestFieldValue(song: Song, form: TrackFormValues, lookup: AutoTagLookup, field: Exclude<AutoTagField, 'isrc'>): string | null {
  const year = parseInt(form.year, 10);
  const edited: Song = {
    ...song,
    title: form.title,
    artist: form.artist,
    genres: form.genres.split(',').map(g => g.trim()).filter(Boolean),
    album: form.album || undefined,
    label: form.label || undefined,
    catalogNumber: form.catalogNumber || undefined,
    year: Number.isNaN(year) ? undefined : year,
  };
  const s = buildAutoTagSuggestions(edited, lookup).find(x => x.field === field);
  if (!s || !s.selected) return null;
  return field === 'genres' ? (s.value as string[]).join(', ') : String(s.value);
}
