import { describe, it, expect } from 'vitest'
import { scoreAudioQuality, QUALITY_VERDICTS } from '../app/lib/audioQuality'
import { measureCutoff, measureSignal } from '../src/audioQuality'
import type { AudioQualityMetrics } from '../app/types'

const SR = 44100

const good: AudioQualityMetrics = {
  codec: 'MPEG 1 Layer 3', lossless: false, bitrateKbps: 320, sampleRate: 44100, channels: 2, durationSec: 360,
  cutoffHz: 20000, cutoffSharp: true, peakDb: -0.3, loudDb: -9, crestDb: 8.7, clippedRatio: 0,
  stereoCorrelation: 0.6, dcOffset: 0, dropouts: 0, damagedFrames: 0,
}
const score = (patch: Partial<AudioQualityMetrics>) => scoreAudioQuality({ ...good, ...patch })

// Deterministic PRNG so the noise tests are stable
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5 } }

function whiteNoise(len: number, amp = 0.3, seed = 1): Float32Array {
  const r = rng(seed), out = new Float32Array(len)
  for (let i = 0; i < len; i++) out[i] = r() * 2 * amp
  return out
}

/** Many sines with nothing above `cutHz` — the spectrum shape an MP3 encoder's low-pass leaves. */
function lowpassedNoise(len: number, cutHz: number, seed = 2): Float32Array {
  const r = rng(seed), out = new Float32Array(len)
  for (let s = 0; s < 150; s++) {
    const f = 50 + (r() + 0.5) * (cutHz - 300), ph = (r() + 0.5) * 2 * Math.PI, w = (2 * Math.PI * f) / SR
    for (let i = 0; i < len; i++) out[i] += 0.02 * Math.sin(w * i + ph)
  }
  return out
}

describe('scoreAudioQuality', () => {
  it('gives 5 to a clean 320 kbps full-range file', () => {
    const r = score({})
    expect(r.score).toBe(5)
    expect(r.verdict).toBe(QUALITY_VERDICTS[5])
    expect(r.issues).toEqual([{ severity: 'info', text: 'No problems found' }])
  })

  it('caps by frequency cut-off when the edge is sharp', () => {
    expect(score({ cutoffHz: 10000 }).score).toBe(1)
    expect(score({ cutoffHz: 14000 }).score).toBe(2)
    expect(score({ cutoffHz: 16000 }).score).toBe(2)   // 320 kbps label + 16 kHz content = re-encode
    expect(score({ cutoffHz: 16000, bitrateKbps: 192 }).score).toBe(3)
    expect(score({ cutoffHz: 18000 }).score).toBe(4)
  })

  it('only penalises natural roll-off when it is very low', () => {
    expect(score({ cutoffHz: 16000, cutoffSharp: false }).score).toBe(5)
    expect(score({ cutoffHz: 11000, cutoffSharp: false }).score).toBe(3)
  })

  it('flags fake lossless', () => {
    const r = score({ lossless: true, bitrateKbps: 900, cutoffHz: 16000 })
    expect(r.score).toBe(2)
    expect(r.issues.some(i => i.text.includes('fake lossless'))).toBe(true)
  })

  it('ignores bitrate for lossless files', () => {
    expect(score({ lossless: true, bitrateKbps: 100, cutoffHz: 22000, cutoffSharp: false }).score).toBe(5)
  })

  it('caps by declared lossy bitrate', () => {
    expect(score({ bitrateKbps: 64 }).score).toBe(1)
    expect(score({ bitrateKbps: 96 }).score).toBe(2)
    expect(score({ bitrateKbps: 128 }).score).toBe(3)
    expect(score({ bitrateKbps: 192 }).score).toBe(4)
    expect(score({ bitrateKbps: 256 }).score).toBe(5)
    expect(score({ bitrateKbps: undefined }).score).toBe(5)
  })

  it('flags damage, dropouts and low sample rate', () => {
    expect(score({ damagedFrames: 100 }).score).toBe(1)
    expect(score({ damagedFrames: 10 }).score).toBe(2)
    expect(score({ damagedFrames: 1 }).score).toBe(3)
    expect(score({ dropouts: 3 }).score).toBe(2)
    expect(score({ dropouts: 1 }).score).toBe(4)
    expect(score({ sampleRate: 22050 }).score).toBe(2)
  })

  it('flags clipping, level, dynamics, phase, DC and short files', () => {
    expect(score({ clippedRatio: 0.01 }).score).toBe(2)
    expect(score({ clippedRatio: 0.001 }).score).toBe(3)
    expect(score({ clippedRatio: 0.0001 }).score).toBe(4)
    expect(score({ loudDb: -35 }).score).toBe(3)
    expect(score({ loudDb: -25 }).score).toBe(4)
    expect(score({ crestDb: 4 }).score).toBe(4)
    expect(score({ stereoCorrelation: -0.5 }).score).toBe(2)
    expect(score({ stereoCorrelation: 0 }).score).toBe(3)
    expect(score({ dcOffset: 0.05 }).score).toBe(4)
    expect(score({ durationSec: 30 }).score).toBe(3)
  })

  it('takes the lowest cap and lists the worst issue first', () => {
    const r = score({ bitrateKbps: 192, damagedFrames: 100, crestDb: 4 })
    expect(r.score).toBe(1)
    expect(r.issues[0].severity).toBe('critical')
    expect(r.issues.map(i => i.severity)).toEqual(['critical', 'minor', 'minor'])
  })

  it('notes mono files without penalty', () => {
    const r = score({ channels: 1, stereoCorrelation: null })
    expect(r.score).toBe(5)
    expect(r.issues).toEqual([{ severity: 'info', text: 'Mono file' }])
  })
})

describe('measureCutoff', () => {
  it('reports full band for white noise', () => {
    const r = measureCutoff(whiteNoise(SR * 10), SR)
    expect(r.cutoffHz).toBeGreaterThan(21000)
    expect(r.sharp).toBe(false)
  })

  it('finds a sharp 16 kHz encoder low-pass', () => {
    const r = measureCutoff(lowpassedNoise(SR * 10, 16000), SR)
    expect(r.cutoffHz).toBeGreaterThan(15500)
    expect(r.cutoffHz).toBeLessThan(16500)
    expect(r.sharp).toBe(true)
  })

  it('returns null for too-short or silent audio', () => {
    expect(measureCutoff(new Float32Array(1000), SR).cutoffHz).toBeNull()
    expect(measureCutoff(new Float32Array(SR * 10), SR).cutoffHz).toBeNull()
  })
})

describe('measureSignal', () => {
  it('measures a clean stereo signal', () => {
    const L = whiteNoise(SR * 10, 0.3, 3), R = new Float32Array(L)
    const m = measureSignal([L, R], SR)
    expect(m.stereoCorrelation).toBe(1)
    expect(m.clippedRatio).toBe(0)
    expect(m.dropouts).toBe(0)
    expect(m.peakDb).toBeLessThan(-10)
    expect(m.crestDb).toBeGreaterThan(3)
  })

  it('detects out-of-phase channels', () => {
    const L = whiteNoise(SR * 5, 0.3, 4), R = L.map(x => -x)
    expect(measureSignal([L, R], SR).stereoCorrelation).toBe(-1)
  })

  it('detects flat-topped clipping', () => {
    const x = whiteNoise(SR * 5, 3, 5).map(v => Math.max(-1, Math.min(1, v)))
    expect(measureSignal([x], SR).clippedRatio).toBeGreaterThan(0.1)
  })

  it('detects a dropout mid-track but not silence at the start', () => {
    const x = whiteNoise(SR * 20, 0.3, 6)
    x.fill(0, 0, SR)                       // intro silence — ignored
    x.fill(0, SR * 10, SR * 10 + SR / 5)   // 200 ms gap mid-track
    const m = measureSignal([x], SR)
    expect(m.dropouts).toBe(1)
    expect(m.stereoCorrelation).toBeNull()
  })

  it('measures DC offset', () => {
    const x = whiteNoise(SR * 5, 0.1, 7).map(v => v + 0.05)
    expect(measureSignal([x], SR).dcOffset).toBeCloseTo(0.05, 2)
  })
})
