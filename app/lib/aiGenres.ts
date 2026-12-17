// Pure helpers for the Library "✦ AI genres" bulk action: build the prompt, parse the reply,
// and merge suggested genres into a track's existing genres. The network call lives in the UI
// (via app/services/openAiApi.ts) — nothing here has side effects.
import type { Song } from "../types";
import { BEATPORT_UMBRELLAS } from "./genreUtils";

export const AI_GENRE_BATCH_SIZE = 25;
export const AI_GENRE_MAX_PER_TRACK = 3;

export type AiGenreMode = "add" | "replace";

export interface AiGenreMessage {
  role: "system" | "user";
  content: string;
}

/** Split tracks into prompt-sized batches. */
export function chunkTracks<T>(items: T[], size = AI_GENRE_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function buildAiGenreMessages(songs: Song[]): AiGenreMessage[] {
  const lines = songs.map((s, i) => {
    const parts = [`${i + 1}. ${s.artist || "Unknown artist"} — ${s.title || s.file}`];
    if (s.year) parts.push(`year ${s.year}`);
    if (s.bpm > 0) parts.push(`${Math.round(s.bpm)} BPM`);
    if (s.genres.length) parts.push(`tagged: ${s.genres.join(", ")}`);
    return parts.join(" · ");
  });
  return [
    {
      role: "system",
      content:
        "You are an expert DJ and music librarian. For EACH track give 1–3 specific dance-music genres " +
        "(sub-genres welcome) based on what you know about the actual track or artist. Prefer these labels when they fit: " +
        BEATPORT_UMBRELLAS.map(u => u.label).join(", ") +
        ". Use an empty list when you do not know the track. Never copy one answer to every track. Return only valid JSON, no markdown.",
    },
    {
      role: "user",
      content: `Tracks:\n${lines.join("\n")}\n\nReturn: {"tracks":[{"n":1,"genres":["Tech House"]}]} with one entry per track number.`,
    },
  ];
}

/** Parse the model's reply into suggestions by batch index. Malformed entries are skipped. */
export function parseAiGenreReply(raw: string, count: number): Map<number, string[]> {
  const out = new Map<number, string[]>();
  let parsed: unknown;
  try { parsed = JSON.parse(raw.replace(/```json|```/g, "").trim()); } catch { return out; }
  const tracks = (parsed as { tracks?: unknown })?.tracks;
  if (!Array.isArray(tracks)) return out;
  for (const t of tracks as Array<{ n?: unknown; genres?: unknown }>) {
    if (typeof t?.n !== "number" || !Number.isInteger(t.n) || t.n < 1 || t.n > count) continue;
    if (!Array.isArray(t.genres)) continue;
    const genres = dedupeGenres(
      t.genres.filter((g): g is string => typeof g === "string").map(g => g.trim()).filter(g => g.length > 0 && g.length <= 40),
    ).slice(0, AI_GENRE_MAX_PER_TRACK);
    if (genres.length) out.set(t.n - 1, genres);
  }
  return out;
}

/** Case-insensitive de-duplication, first spelling wins. */
export function dedupeGenres(genres: string[]): string[] {
  const seen = new Set<string>();
  return genres.filter(g => {
    const k = g.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** New genre list for a track, or null when nothing would change. */
export function mergeAiGenres(existing: string[], suggested: string[], mode: AiGenreMode): string[] | null {
  if (!suggested.length) return null;
  const next = mode === "replace" ? dedupeGenres(suggested) : dedupeGenres([...existing, ...suggested]);
  const same = next.length === existing.length && next.every((g, i) => g === existing[i]);
  return same ? null : next;
}
