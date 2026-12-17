import type { AutoTagLookup, AutoTagValues, Song } from "../types";
import { apiFetch } from "./apiFetch";

export type TrackMetaPatch = AutoTagValues & { comment?: string };

/** Saves tag edits to the library (and into the file for MP3/FLAC). `fileWritten` = the file itself was updated. */
export async function patchTrackMeta(file: string, patch: TrackMetaPatch): Promise<{ ok: boolean; fileWritten: boolean }> {
  const res = await apiFetch("/api/track-meta", { method: "PATCH", body: JSON.stringify({ file, patch }) });
  const data = await res.json().catch(() => ({})) as { fileWritten?: boolean };
  return { ok: res.ok, fileWritten: data.fileWritten === true };
}

/** Auto-tagger lookup for one track: its file tags + MusicBrainz + Discogs matches. */
export async function lookupAutoTags(song: Song): Promise<AutoTagLookup> {
  const res = await apiFetch("/api/auto-tag/lookup", {
    method: "POST",
    body: JSON.stringify({ file: song.file, filePath: song.filePath, artist: song.artist, title: song.title }),
  });
  const data = await res.json().catch(() => ({})) as Partial<AutoTagLookup> & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Lookup failed (${res.status})`);
  return { candidates: data.candidates ?? [], errors: data.errors ?? [] };
}
