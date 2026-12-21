import type { FrequencyWaveform, Song } from "../types";
import { apiFetch } from "./apiFetch";

type Full = { waveform?: number[]; frequencyWaveform?: FrequencyWaveform };

/** Full waveforms for tracks the library sent with short ones, 200 per request. Keyed by filePath ?? file. */
export async function fetchFullWaveforms(songs: Song[]): Promise<Map<string, Full>> {
  const ids = songs.filter(s => s.waveformLite).map(s => s.filePath ?? s.file);
  const out = new Map<string, Full>();
  for (let i = 0; i < ids.length; i += 200) {
    const res = await apiFetch("/api/waveforms", { method: "POST", body: JSON.stringify({ files: ids.slice(i, i + 200) }) });
    if (!res.ok) throw new Error(`Waveforms failed (${res.status})`);
    const data = await res.json() as Record<string, Full>;
    for (const [k, v] of Object.entries(data)) out.set(k, v);
  }
  return out;
}

/** The tracks with full waveforms in place of short ones (for cue detection in exports). Unchanged on failure. */
export async function withFullWaveforms<T extends Song>(tracks: T[]): Promise<T[]> {
  if (!tracks.some(t => t.waveformLite)) return tracks;
  try {
    const full = await fetchFullWaveforms(tracks);
    return tracks.map(t => {
      const f = full.get(t.filePath ?? t.file);
      return f?.waveform ? { ...t, waveform: f.waveform, frequencyWaveform: f.frequencyWaveform ?? t.frequencyWaveform, waveformLite: false } : t;
    });
  } catch { return tracks; }
}
