import { describe, it, expect } from 'vitest'
import { downsample, liteResults, liteSong, LITE_POINTS } from '../src/waveformLite'

const wave = (n: number) => Array.from({ length: n }, (_, i) => (i % 10) / 10)

describe('waveformLite', () => {
  it('downsample keeps peaks and the requested length', () => {
    const out = downsample(wave(2000), 400)
    expect(out).toHaveLength(400)
    expect(Math.max(...out)).toBe(0.9)
    expect(downsample([1, 2], 400)).toEqual([1, 2])
  })
  it('liteSong shortens waveform + frequency bands and flags the song', () => {
    const song = { file: 'a', waveform: wave(2000), frequencyWaveform: { bass: wave(2000), mid: wave(2000), high: wave(2000) }, bpm: 120 }
    const lite = liteSong(song)
    expect(lite.waveformLite).toBe(true)
    expect(lite.waveform).toHaveLength(LITE_POINTS)
    expect(lite.frequencyWaveform?.high).toHaveLength(LITE_POINTS)
    expect(lite.bpm).toBe(120)
    expect(song.waveform).toHaveLength(2000)               // the stored song is untouched
  })
  it('leaves old short waveforms and songs without one alone', () => {
    const old = { file: 'a', waveform: wave(300) }
    expect(liteSong(old)).toBe(old)
    const none = { file: 'b' }
    expect(liteSong(none)).toBe(none)
  })
  it('liteResults maps every entry and keeps non-song values', () => {
    const out = liteResults({ a: { waveform: wave(2000) }, schemaVersion: 3 })
    expect((out.a as { waveformLite?: boolean }).waveformLite).toBe(true)
    expect(out.schemaVersion).toBe(3)
  })
})
