// Duplicate tracks in the library: grouping, the best-quality copy, and where each copy is used.
// Pure — file details come from app/services/fileInfo.ts.
import type { AudioFileInfo, Song } from '../types';
import { isJunkTag } from './autoTag';

/**
 * Same recording = same artist + title after normalising case, accents, punctuation, "feat."
 * and "(Original Mix)". Other mix names stay, so "X (Dub Mix)" and "X (Extended Mix)" are
 * different tracks. A leading Camelot key / energy prefix ("8A - 8 - ") is ignored. Null when the title is a placeholder ("Track 01") — those can't be compared.
 */
export function duplicateKey(s: Pick<Song, 'artist' | 'title'>): string | null {
  if (isJunkTag(s.title)) return null;
  const norm = (x: string) => x
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[([]original( mix)?[)\]]/g, ' ')
    .replace(/\b(feat|ft|featuring)\.?\s.*?(?=[([]|$)/g, ' ')   // drop "feat. X" up to the next bracket
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const artist = isJunkTag(s.artist) ? '' : norm(s.artist);
  // Key/energy prefixes some DJ tools write into titles: "8A - 8 - Title", "8A - Title"
  const title = norm(s.title.replace(/^\s*\d{1,2}[AB]\s*-\s*(\d{1,2}\s*-\s*)?/i, ''));
  return title ? `${artist}|${title}` : null;
}

/** Groups of 2+ library tracks that are the same recording, sorted by artist / title. */
export function findDuplicateGroups(library: Song[]): Song[][] {
  const groups = new Map<string, Song[]>();
  for (const s of library) {
    const k = duplicateKey(s);
    if (k == null) continue;
    const g = groups.get(k);
    if (g) g.push(s); else groups.set(k, [s]);
  }
  return [...groups.values()]
    .filter(g => g.length > 1)
    .sort((a, b) => a[0].artist.localeCompare(b[0].artist) || a[0].title.localeCompare(b[0].title));
}

/** A rough quality rank for a file: lossless > higher bitrate > higher sample rate. */
export function qualityRank(info: AudioFileInfo | undefined): number {
  if (!info || !info.exists) return -1;
  const kbps = info.lossless ? 1411 + (info.bitsPerSample ?? 16) : (info.bitrateKbps ?? 0);
  return kbps * 1000 + (info.sampleRate ?? 0) / 1000;
}

/**
 * The copy to recommend keeping: the best audio quality; ties go to the copy in more playlists.
 * Null when no copy's file details are known.
 */
export function bestCopy(group: Song[], infoByFile: Map<string, AudioFileInfo>, playlistCount: (s: Song) => number): string | null {
  let best: Song | null = null;
  let bestKey: [number, number] = [-1, -1];
  for (const s of group) {
    const key: [number, number] = [qualityRank(infoByFile.get(s.file)), playlistCount(s)];
    if (key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) { best = s; bestKey = key; }
  }
  return best && bestKey[0] >= 0 ? best.file : null;
}

/** How many tag fields a copy has filled in (artist, title, album, label, catalog #, year, genre, ISRC, comment, BPM, key). */
export function tagCompleteness(s: Song): number {
  const filled = (v: string | undefined) => !!v && !isJunkTag(v);
  return [s.artist, s.title, s.album, s.label, s.catalogNumber, s.isrc, s.comment].filter(filled).length
    + (s.year ? 1 : 0) + (s.genres?.length ? 1 : 0) + (s.bpm > 0 ? 1 : 0) + (s.camelot ? 1 : 0);
}

/**
 * The copy Auto-select keeps: in the most playlists, then the most tags filled in, then the best
 * audio quality. Missing files never win while another copy exists.
 */
export function autoKeepCopy(group: Song[], infoByFile: Map<string, AudioFileInfo>, playlistCount: (s: Song) => number): string | null {
  let best: Song | null = null;
  let bestKey: number[] = [];
  for (const s of group) {
    const info = infoByFile.get(s.file);
    const key = [info && !info.exists ? 0 : 1, playlistCount(s), tagCompleteness(s), qualityRank(info)];
    const i = key.findIndex((v, j) => v !== bestKey[j]);
    if (!best || (i >= 0 && key[i] > bestKey[i])) { best = s; bestKey = key; }
  }
  return best?.file ?? null;
}

/** Auto-select: for every group, every copy except the one autoKeepCopy keeps. Keyed by the group's first file. */
export function autoSelectDuplicates(groups: Song[][], infoByFile: Map<string, AudioFileInfo>, playlistCount: (s: Song) => number): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  for (const g of groups) {
    const keep = autoKeepCopy(g, infoByFile, playlistCount);
    if (keep == null) continue;
    out[g[0].file] = new Set(g.filter(s => s.file !== keep).map(s => s.file));
  }
  return out;
}

/**
 * Where playlist entries of deleted copies should move: each deleted file → the copy that's kept
 * (the recommended one if it is kept, else the first kept copy). Empty if every copy is deleted.
 */
export function duplicateReplacements(group: Song[], toDelete: Set<string>, preferred: string | null): Record<string, string> {
  const kept = group.filter(s => !toDelete.has(s.file));
  if (kept.length === 0) return {};
  const keeper = kept.find(s => s.file === preferred)?.file ?? kept[0].file;
  const out: Record<string, string> = {};
  for (const s of group) if (toDelete.has(s.file)) out[s.file] = keeper;
  return out;
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** "MP3 · 320 kbps · 44.1 kHz" / "FLAC · 16-bit · 44.1 kHz" */
export function formatAudioFormat(info: AudioFileInfo, fileName: string): string {
  const ext = fileName.replace(/^.*\./, '').toUpperCase();
  const codec = info.codec?.startsWith('MPEG 1 Layer 3') || info.codec?.startsWith('MPEG 2 Layer 3') ? 'MP3' : (info.codec ?? ext);
  const parts = [codec];
  if (info.lossless) { if (info.bitsPerSample) parts.push(`${info.bitsPerSample}-bit`); }
  else if (info.bitrateKbps) parts.push(`${info.bitrateKbps} kbps`);
  if (info.sampleRate) parts.push(`${(info.sampleRate / 1000).toFixed(1)} kHz`);
  return parts.join(' · ');
}
