// Library payloads for the window: full waveforms (2000 points × 4 arrays per track) are ~95% of
// results.json, so the library is sent with short ones and full waveforms are fetched on demand.
// Stored data is never changed.

export const LITE_POINTS = 400

/** Max-pool `arr` down to `n` points (peaks stay visible). */
export function downsample(arr: number[], n: number): number[] {
  if (arr.length <= n) return arr
  const out = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * arr.length) / n)
    const b = Math.max(a + 1, Math.floor(((i + 1) * arr.length) / n))
    let m = arr[a]
    for (let j = a + 1; j < b; j++) if (arr[j] > m) m = arr[j]
    out[i] = m
  }
  return out
}

interface WaveformFields {
  waveform?: number[]
  frequencyWaveform?: { bass: number[]; mid: number[]; high: number[] }
}

/** A copy of a song with short waveforms and `waveformLite: true`. Old short waveforms are left as they are. */
export function liteSong<T extends WaveformFields>(song: T): T & { waveformLite?: boolean } {
  if (!song || typeof song !== 'object' || !Array.isArray(song.waveform) || song.waveform.length <= LITE_POINTS) return song
  const fw = song.frequencyWaveform
  return {
    ...song,
    waveform: downsample(song.waveform, LITE_POINTS),
    ...(fw && Array.isArray(fw.bass) ? {
      frequencyWaveform: { bass: downsample(fw.bass, LITE_POINTS), mid: downsample(fw.mid ?? [], LITE_POINTS), high: downsample(fw.high ?? [], LITE_POINTS) },
    } : {}),
    waveformLite: true,
  }
}

/** results.json-shaped object → the same shape with lite songs. */
export function liteResults(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? liteSong(v as WaveformFields) : v
  return out
}
