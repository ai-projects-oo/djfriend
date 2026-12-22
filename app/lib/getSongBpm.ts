/**
 * GetSongBPM (getsongbpm.com) search results → BPM + Camelot key for one track. Pure.
 * The API answers /search/?type=both&lookup=song:<title> artist:<artist> with
 * { search: [{ title, artist: { name }, tempo: "124", key_of: "F♯m", open_key: "11m" }, …] }
 * (format per the API docs, v1.3).
 * Field shapes are parsed defensively — anything unexpected is treated as "no match".
 */
import { textSimilarity } from './autoTag';

export interface GetSongBpmHit { bpm?: number; camelot?: string; title: string; artist: string; confidence: number }

// Camelot by pitch class (C = 0)
const MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];
const NOTE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "Em", "F#m", "F♯m", "Bb", "B♭", "C# minor", "Ab major" → Camelot ("9A"…); null if unparsable. */
export function keyNameToCamelot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b').match(/^([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major)?$/i);
  if (!m) return null;
  let pc = NOTE[m[1].toUpperCase()];
  if (m[2] === '#') pc += 1;
  if (m[2] === 'b') pc -= 1;
  pc = (pc + 12) % 12;
  const minor = !!m[3] && /^m(in(or)?)?$/i.test(m[3]);
  return (minor ? MINOR : MAJOR)[pc];
}

/** Traktor Open Key ("1m" = A minor = 8A, "1d" = C major = 8B) → Camelot; null if unparsable. */
export function openKeyToCamelot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d{1,2})\s*([md])$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (n < 1 || n > 12) return null;
  return `${((n + 6) % 12) + 1}${m[2].toLowerCase() === 'm' ? 'A' : 'B'}`;
}

function str(v: unknown): string { return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''; }

/**
 * Best search result for a track. Title must match closely (≥ 0.8); when an artist is given it
 * must match reasonably (≥ 0.6). Values outside a plausible DJ range (60–200 BPM) are dropped.
 */
export function pickGetSongBpmHit(response: unknown, query: { title: string; artist?: string }): GetSongBpmHit | null {
  const list = (response as { search?: unknown })?.search;
  if (!Array.isArray(list)) return null;
  let best: GetSongBpmHit | null = null;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const title = str(o.title ?? o.song_title);
    const artistObj = o.artist as Record<string, unknown> | string | undefined;
    const artist = typeof artistObj === 'string' ? artistObj : str(artistObj?.name);
    // Databases often add "(feat. …)" or a mix name the Discogs title lacks (or the reverse)
    const titleSim = Math.max(textSimilarity(query.title, title), textSimilarity(stripMixName(query.title), stripMixName(title)));
    if (titleSim < 0.8) continue;
    const artistSim = query.artist?.trim() ? textSimilarity(query.artist, artist) : 1;
    if (artistSim < 0.6) continue;
    const tempo = parseFloat(str(o.tempo));
    const bpm = tempo >= 60 && tempo <= 200 ? Math.round(tempo * 10) / 10 : undefined;
    const camelot = keyNameToCamelot(o.key_of) ?? openKeyToCamelot(o.open_key) ?? undefined;
    if (bpm == null && !camelot) continue;
    const confidence = titleSim * 0.6 + artistSim * 0.4;
    if (!best || confidence > best.confidence) best = { bpm, camelot, title, artist, confidence };
  }
  return best;
}

/** "Track (Dub Mix)" → "Track". Discogs titles often carry the mix; databases list the bare title. */
export function stripMixName(title: string): string {
  return title.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Compilations: the release artist ("Various") says nothing about each track's artist. */
export function isVariousArtist(artist: string): boolean {
  return /^various( artists)?$/i.test(artist.trim());
}
