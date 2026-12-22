import type { VinylTrackEntry } from '../types';

/** Auto-suggest the next position given existing tracks */
export function nextPosition(tracks: VinylTrackEntry[]): string {
  if (tracks.length === 0) return 'A1';
  const last = tracks[tracks.length - 1].position;
  const m = last.match(/^([A-Za-z]+)(\d+)$/);
  if (!m) return 'A1';
  const side = m[1].toUpperCase();
  const num  = parseInt(m[2], 10);
  return `${side}${num + 1}`;
}

export interface AiTrackResult {
  position: string;
  title: string;
  bpm?: number;
  camelot?: string;
  genre?: string;
}

const sameTitle = (a?: string, b?: string) =>
  !!a?.trim() && !!b?.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Merges per-track AI results into the stored tracks. A stored track is matched by title first;
 * a position match is used only when that position is unique on both sides (old auto-imports
 * gave many tracks the same position, which would copy one track's values onto all of them).
 * Only empty fields are filled, and each filled field is recorded in `aiFields`.
 * With `addMissing`, AI results that match no stored track are appended as new tracks.
 */
export function mergeAiTracks(
  stored: VinylTrackEntry[],
  ai: AiTrackResult[],
  opts: { releaseId: number; addMissing: boolean },
): VinylTrackEntry[] {
  const count = <T,>(items: T[], pos: (t: T) => string | undefined) => {
    const m = new Map<string, number>();
    for (const t of items) { const p = pos(t); if (p) m.set(p, (m.get(p) ?? 0) + 1); }
    return m;
  };
  const storedPos = count(stored, t => t.position);
  const aiPos = count(ai, t => t.position);
  const used = new Set<AiTrackResult>();

  const find = (t: VinylTrackEntry): AiTrackResult | undefined =>
    ai.find(a => !used.has(a) && sameTitle(a.title, t.title)) ??
    (t.position && storedPos.get(t.position) === 1 && aiPos.get(t.position) === 1
      ? ai.find(a => !used.has(a) && a.position === t.position)
      : undefined);

  const merged = stored.map(t => {
    const hit = find(t);
    if (!hit) return t;
    used.add(hit);
    const filled: Array<'bpm' | 'camelot' | 'genre'> = [];
    const next: VinylTrackEntry = { ...t };
    if (t.bpm == null && hit.bpm) { next.bpm = hit.bpm; filled.push('bpm'); }
    if (!t.camelot && hit.camelot) { next.camelot = hit.camelot; filled.push('camelot'); }
    if (!t.genre && hit.genre) { next.genre = hit.genre; filled.push('genre'); }
    if (filled.length > 0) next.aiFields = [...new Set([...(t.aiFields ?? []), ...filled])];
    return next;
  });

  if (!opts.addMissing) return merged;
  const added = ai
    .filter(a => !used.has(a) && a.title?.trim())
    .map((a, i): VinylTrackEntry => {
      const aiFields = (['bpm', 'camelot', 'genre'] as const).filter(f => a[f]);
      return {
        id: `${opts.releaseId}-${a.position || 'x'}-${merged.length + i}-ai`,
        position: a.position || `A${merged.length + i + 1}`,
        title: a.title,
        ...(a.bpm ? { bpm: a.bpm } : {}),
        ...(a.camelot ? { camelot: a.camelot } : {}),
        ...(a.genre ? { genre: a.genre } : {}),
        ...(aiFields.length > 0 ? { aiFields } : {}),
      };
    });
  return [...merged, ...added];
}

/**
 * Removes AI-filled values from a track, keeping anything entered by hand.
 * Tracks from before `aiFields` existed lose only their BPM (the previous behaviour).
 */
export function clearAiFields(t: VinylTrackEntry): VinylTrackEntry {
  const fields = t.aiFields ?? ['bpm'];
  const next: VinylTrackEntry = { ...t };
  for (const f of fields) delete next[f];
  delete next.aiFields;
  return next;
}

/**
 * Merges a key/BPM measured from the record into a vinyl track. The key always replaces an AI guess;
 * BPM fills in only when empty or AI-estimated — a hand-entered BPM is kept.
 */
export function applyVinylDetection(track: VinylTrackEntry, r: { camelot: string; bpm: number; keyConfidence?: number }): VinylTrackEntry {
  const ai = new Set(track.aiFields ?? []);
  const detected = new Set(track.detectedFields ?? []);
  const looked = new Set(track.lookedUpFields ?? []);
  const next: VinylTrackEntry = { ...track, camelot: r.camelot, keyConfidence: r.keyConfidence };
  ai.delete('camelot'); looked.delete('camelot'); detected.add('camelot');
  const bpmReplaceable = track.bpm == null || ai.has('bpm') || looked.has('bpm') || detected.has('bpm');
  if (bpmReplaceable && r.bpm > 0) { next.bpm = Math.round(r.bpm * 10) / 10; ai.delete('bpm'); looked.delete('bpm'); detected.add('bpm'); }
  next.aiFields = ai.size ? [...ai] : undefined;
  next.lookedUpFields = looked.size ? [...looked] : undefined;
  next.detectedFields = [...detected];
  return next;
}

/**
 * A hand edit of a vinyl track (phone or desktop): the edited BPM / key no longer count as
 * AI-estimated or detected from the record.
 */
export function editVinylTrack(track: VinylTrackEntry, patch: Partial<Pick<VinylTrackEntry, 'position' | 'title' | 'bpm' | 'camelot' | 'genre' | 'comment'>>): VinylTrackEntry {
  const next: VinylTrackEntry = { ...track, ...patch };
  const touched = (['bpm', 'camelot'] as const).filter(f => f in patch);
  if (!touched.length) return next;
  const ai = (track.aiFields ?? []).filter(f => !touched.includes(f as 'bpm' | 'camelot'));
  const detected = (track.detectedFields ?? []).filter(f => !touched.includes(f));
  const looked = (track.lookedUpFields ?? []).filter(f => !touched.includes(f));
  next.aiFields = ai.length ? ai : undefined;
  next.detectedFields = detected.length ? detected : undefined;
  next.lookedUpFields = looked.length ? looked : undefined;
  if (touched.includes('camelot')) next.keyConfidence = undefined;
  return next;
}

export interface LookedUpTrack { position: string; title: string; bpm?: number; camelot?: string }

/**
 * Merges BPM/key from an online database (GetSongBPM) into the stored tracks — matched like
 * mergeAiTracks (title first, then a unique position). A looked-up value fills an empty field or
 * replaces an AI estimate; values measured from the record or typed by hand are never replaced.
 * With `addMissing`, results that match no stored track are appended as new tracks.
 */
export function mergeLookedUpTracks(
  stored: VinylTrackEntry[],
  found: LookedUpTrack[],
  opts: { releaseId: number; addMissing: boolean },
): VinylTrackEntry[] {
  const used = new Set<LookedUpTrack>();
  const posCount = (ps: Array<string | undefined>) => {
    const m = new Map<string, number>();
    for (const p of ps) if (p) m.set(p, (m.get(p) ?? 0) + 1);
    return m;
  };
  const storedPos = posCount(stored.map(t => t.position));
  const foundPos = posCount(found.map(f => f.position));
  const match = (t: VinylTrackEntry) =>
    found.find(f => !used.has(f) && sameTitle(f.title, t.title)) ??
    (t.position && storedPos.get(t.position) === 1 && foundPos.get(t.position) === 1
      ? found.find(f => !used.has(f) && f.position === t.position)
      : undefined);

  const merged = stored.map(t => {
    const hit = match(t);
    if (!hit) return t;
    used.add(hit);
    const ai = new Set(t.aiFields ?? []);
    const looked = new Set(t.lookedUpFields ?? []);
    const next: VinylTrackEntry = { ...t };
    const replaceable = (f: 'bpm' | 'camelot') => (f === 'bpm' ? t.bpm == null : !t.camelot) || ai.has(f) || looked.has(f);
    if (hit.bpm && replaceable('bpm')) { next.bpm = hit.bpm; ai.delete('bpm'); looked.add('bpm'); }
    if (hit.camelot && replaceable('camelot')) { next.camelot = hit.camelot; ai.delete('camelot'); looked.add('camelot'); }
    next.aiFields = ai.size ? [...ai] : undefined;
    next.lookedUpFields = looked.size ? [...looked] : undefined;
    return next;
  });
  if (!opts.addMissing) return merged;
  const added = found
    .filter(f => !used.has(f) && f.title?.trim() && (f.bpm || f.camelot))
    .map((f, i): VinylTrackEntry => {
      const lookedUpFields = (['bpm', 'camelot'] as const).filter(k => f[k]);
      return {
        id: `${opts.releaseId}-${f.position || 'x'}-${merged.length + i}-gsb`,
        position: f.position || `A${merged.length + i + 1}`,
        title: f.title,
        ...(f.bpm ? { bpm: f.bpm } : {}),
        ...(f.camelot ? { camelot: f.camelot } : {}),
        lookedUpFields,
      };
    });
  return [...merged, ...added];
}

export type VinylValueSource = 'detected' | 'lookedUp' | 'ai' | 'manual';

/** Where a vinyl track's BPM or key came from; undefined when the field is empty. */
export function vinylValueSource(t: VinylTrackEntry, field: 'bpm' | 'camelot'): VinylValueSource | undefined {
  if (field === 'bpm' ? t.bpm == null : !t.camelot) return undefined;
  if (t.detectedFields?.includes(field)) return 'detected';
  if (t.lookedUpFields?.includes(field)) return 'lookedUp';
  if (t.aiFields?.includes(field)) return 'ai';
  return 'manual';
}
