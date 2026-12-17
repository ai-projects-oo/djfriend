// Audio quality checker — measures one file for DJ use. Scoring lives in app/lib/audioQuality.ts.
// Decodes the file once (decodeAudioFile) and runs every measurement on that buffer.
import path from 'path';
import * as mm from 'music-metadata';
import { fft } from './dsp.js';
import { decodeAudioFile } from './analyzer-core.js';

/** Signal-side measurements (everything that comes from the decoded samples). */
export interface SignalMetrics {
  cutoffHz: number | null;
  cutoffSharp: boolean;
  peakDb: number;
  loudDb: number;
  crestDb: number;
  clippedRatio: number;
  stereoCorrelation: number | null;
  dcOffset: number;
  dropouts: number;
}

/** Full metrics — same shape as AudioQualityMetrics in app/types/index.ts. */
export interface QualityMetrics extends SignalMetrics {
  codec?: string;
  lossless: boolean;
  bitrateKbps?: number;
  sampleRate: number;
  bitsPerSample?: number;
  channels: number;
  durationSec: number;
  damagedFrames: number;
}

const LOSSLESS_EXT = new Set(['.wav', '.flac', '.aif', '.aiff']);
const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Highest frequency with real content, from an averaged spectrum of loud frames.
 * `sharp` = the spectrum falls off a cliff there (an encoder low-pass) rather than rolling off naturally.
 */
export function measureCutoff(mono: Float32Array, sampleRate: number): { cutoffHz: number | null; sharp: boolean } {
  const N = sampleRate > 50000 ? 16384 : 8192;
  if (mono.length < N * 4) return { cutoffHz: null, sharp: false };
  const half = N / 2;
  const power = new Float64Array(half);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const re = new Float64Array(N), im = new Float64Array(N);

  const start = Math.floor(mono.length * 0.1), end = Math.floor(mono.length * 0.9) - N;
  const FRAMES = 48;
  let used = 0;
  for (let f = 0; f < FRAMES; f++) {
    const off = start + Math.floor(((end - start) * f) / Math.max(1, FRAMES - 1));
    let e = 0;
    for (let i = 0; i < N; i++) e += mono[off + i] * mono[off + i];
    if (Math.sqrt(e / N) < 0.01) continue;   // skip quiet frames (breakdowns, silence)
    for (let i = 0; i < N; i++) { re[i] = mono[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < half; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    used++;
  }
  if (used < 4) return { cutoffHz: null, sharp: false };

  // ~100 Hz bands, in dB
  const binHz = sampleRate / N;
  const bandBins = Math.max(1, Math.round(100 / binHz));
  const bands: number[] = [];
  for (let b = 0; b + bandBins <= half; b += bandBins) {
    let s = 0;
    for (let k = b; k < b + bandBins; k++) s += power[k];
    bands.push(10 * Math.log10(s / bandBins / used + 1e-30));
  }
  const bandHz = bandBins * binHz;
  const bandAt = (hz: number) => Math.min(bands.length - 1, Math.floor(hz / bandHz));

  // Reference level: 1–6 kHz average
  let refP = 0;
  const r0 = bandAt(1000), r1 = bandAt(6000);
  for (let b = r0; b <= r1; b++) refP += Math.pow(10, bands[b] / 10);
  const ref = 10 * Math.log10(refP / (r1 - r0 + 1));

  let c = bands.length - 1;
  while (c > r1 && bands[c] < ref - 55) c--;
  const cutoffHz = Math.round((c + 1) * bandHz);
  if (cutoffHz >= 0.97 * (sampleRate / 2)) return { cutoffHz, sharp: false };   // full band

  const mean = (a: number, b: number) => {
    let s = 0, n = 0;
    for (let i = Math.max(0, a); i <= Math.min(bands.length - 1, b); i++) { s += bands[i]; n++; }
    return n > 0 ? s / n : NaN;
  };
  const below = mean(c - 8, c - 3);
  const above = mean(c + 2, c + 12);
  return { cutoffHz, sharp: Number.isFinite(above) && below - above >= 25 };
}

/** Level, clipping, stereo, DC and dropout measurements over the whole track. */
export function measureSignal(channels: Float32Array[], sampleRate: number): SignalMetrics {
  const chs = channels.slice(0, 2);
  const len = chs[0].length;
  const nCh = chs.length;

  let peak = 0, sum = 0;
  for (const ch of chs) for (let i = 0; i < len; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; sum += ch[i]; }

  // Clipping: runs of ≥ 3 consecutive samples at the track's own peak (flat tops)
  let clipped = 0;
  if (peak > 0.5) {
    const level = peak * 0.999;
    for (const ch of chs) {
      let run = 0;
      for (let i = 0; i <= len; i++) {
        if (i < len && Math.abs(ch[i]) >= level) run++;
        else { if (run >= 3) clipped += run; run = 0; }
      }
    }
  }

  // Loudness: RMS of the louder half of 400 ms blocks
  const block = Math.max(1, Math.round(sampleRate * 0.4));
  const blockPow: number[] = [];
  for (let b = 0; b + block <= len; b += block) {
    let s = 0;
    for (const ch of chs) for (let i = b; i < b + block; i++) s += ch[i] * ch[i];
    blockPow.push(s / (block * nCh));
  }
  blockPow.sort((a, b) => b - a);
  const top = blockPow.slice(0, Math.max(1, Math.ceil(blockPow.length / 2)));
  const loudPow = top.reduce((a, b) => a + b, 0) / top.length;
  const loudDb = loudPow > 0 ? 10 * Math.log10(loudPow) : -120;

  // Stereo correlation
  let stereoCorrelation: number | null = null;
  if (nCh === 2) {
    let lr = 0, ll = 0, rr = 0;
    const [L, R] = chs;
    for (let i = 0; i < len; i++) { lr += L[i] * R[i]; ll += L[i] * L[i]; rr += R[i] * R[i]; }
    // Identical channels = mono content in a stereo file
    stereoCorrelation = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : null;
  }

  // Dropouts: 30 ms–2 s of digital silence with loud audio right before and after, away from intro/outro
  const minGap = Math.round(sampleRate * 0.03), maxGap = sampleRate * 2, ctx = Math.round(sampleRate * 0.05);
  const lo = Math.floor(len * 0.05), hi = Math.floor(len * 0.95);
  const rmsAt = (a: number, b: number) => {
    let s = 0;
    const from = Math.max(0, a), to = Math.min(len, b);
    for (const ch of chs) for (let i = from; i < to; i++) s += ch[i] * ch[i];
    return Math.sqrt(s / Math.max(1, (to - from) * nCh));
  };
  let dropouts = 0;
  let gapStart = -1;
  for (let i = lo; i < hi; i++) {
    let silent = true;
    for (const ch of chs) if (Math.abs(ch[i]) > 1e-5) { silent = false; break; }
    if (silent) { if (gapStart < 0) gapStart = i; continue; }
    if (gapStart >= 0) {
      const g = i - gapStart;
      if (g >= minGap && g <= maxGap && rmsAt(gapStart - ctx, gapStart) > 0.03 && rmsAt(i, i + ctx) > 0.03) dropouts++;
      gapStart = -1;
    }
  }

  const mono = nCh === 1 ? chs[0] : (() => {
    const m = new Float32Array(len);
    for (let i = 0; i < len; i++) m[i] = (chs[0][i] + chs[1][i]) / 2;
    return m;
  })();
  const { cutoffHz, sharp } = measureCutoff(mono, sampleRate);

  const peakDb = db(peak);
  return {
    cutoffHz, cutoffSharp: sharp,
    peakDb: round1(peakDb), loudDb: round1(loudDb), crestDb: round1(peakDb - loudDb),
    clippedRatio: clipped / (len * nCh),
    stereoCorrelation: stereoCorrelation == null ? null : Math.round(stereoCorrelation * 100) / 100,
    dcOffset: Math.abs(sum / (len * nCh)),
    dropouts,
  };
}

/** Decodes and measures one file. Throws when the file cannot be decoded. */
export async function checkAudioQuality(filePath: string): Promise<QualityMetrics> {
  let meta: mm.IAudioMetadata | null = null;
  try { meta = await mm.parseFile(filePath, { skipCovers: true, duration: true }); } catch { /* tags optional */ }
  const { audioBuffer, damagedFrames } = await decodeAudioFile(filePath, { exact: true });
  const channels: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, audioBuffer.numberOfChannels); c++) channels.push(audioBuffer.getChannelData(c));
  if (channels.length === 0 || channels[0].length === 0) throw new Error('No audio in file');

  const signal = measureSignal(channels, audioBuffer.sampleRate);
  const f = meta?.format;
  return {
    ...signal,
    codec: f?.codec,
    lossless: f?.lossless ?? LOSSLESS_EXT.has(path.extname(filePath).toLowerCase()),
    bitrateKbps: f?.bitrate ? Math.round(f.bitrate / 1000) : undefined,
    sampleRate: f?.sampleRate ?? audioBuffer.sampleRate,
    bitsPerSample: f?.bitsPerSample,
    channels: f?.numberOfChannels ?? audioBuffer.numberOfChannels,
    durationSec: f?.duration ?? audioBuffer.length / audioBuffer.sampleRate,
    damagedFrames,
  };
}
