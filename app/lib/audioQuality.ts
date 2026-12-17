// Audio quality score (1–5) for DJ use, from measurements taken by src/audioQuality.ts.
// Pure: every check caps the score; the lowest cap wins.
import type { AudioQualityIssue, AudioQualityMetrics, AudioQualityReport, AudioQualityScore } from '../types';

export const QUALITY_VERDICTS: Record<AudioQualityScore, string> = {
  1: "Don't play it",
  2: 'Poor — avoid on a big system',
  3: 'OK — usable, but find a better copy',
  4: 'Good — fine for club play',
  5: 'Great for DJ use',
};

const SEVERITY_FOR_CAP: Record<AudioQualityScore, AudioQualityIssue['severity']> = {
  1: 'critical', 2: 'major', 3: 'major', 4: 'minor', 5: 'info',
};

const kHz = (hz: number) => `${(hz / 1000).toFixed(1)} kHz`;
const pct = (r: number) => `${(r * 100).toFixed(r < 0.001 ? 3 : 2)}%`;

export function scoreAudioQuality(m: AudioQualityMetrics): AudioQualityReport {
  let score: AudioQualityScore = 5;
  const issues: (AudioQualityIssue & { cap: AudioQualityScore })[] = [];
  const flag = (cap: AudioQualityScore, text: string) => {
    if (cap < score) score = cap;
    issues.push({ severity: SEVERITY_FOR_CAP[cap], text, cap });
  };
  const note = (text: string) => issues.push({ severity: 'info', text, cap: 5 });

  // ── Damage ────────────────────────────────────────────────────────────────
  if (m.damagedFrames > 50) flag(1, `${m.damagedFrames} damaged MP3 frames — the file is corrupt`);
  else if (m.damagedFrames > 5) flag(2, `${m.damagedFrames} damaged MP3 frames — audible glitches likely`);
  else if (m.damagedFrames > 0) flag(3, `${m.damagedFrames} damaged MP3 frame${m.damagedFrames === 1 ? '' : 's'} — check by ear`);

  if (m.dropouts >= 2) flag(2, `${m.dropouts} sudden gaps of silence mid-track — likely a damaged file`);
  else if (m.dropouts === 1) flag(4, 'One sudden gap of silence mid-track — check it is intended');

  // ── Frequency range (the real source quality, whatever the bitrate says) ──
  if (m.cutoffHz != null) {
    const c = m.cutoffHz;
    if (m.cutoffSharp) {
      if (c < 11000) flag(1, `Nothing above ${kHz(c)} — very low-quality source (≤ 64 kbps or ripped from video)`);
      else if (c < 15000) flag(2, `Cut off at ${kHz(c)} — low-bitrate source (≈ 96–128 kbps); sounds dull on big speakers`);
      else if (c < 16500) flag(3, `Cut off at ${kHz(c)} — 128 kbps-class source`);
      else if (c < 19000) flag(4, `Cut off at ${kHz(c)} — 192 kbps-class source`);
      if (c < 19000 && m.lossless) flag(c < 16500 ? 2 : 3, `Lossless file, but its spectrum stops at ${kHz(c)} — it was made from an MP3 (fake lossless)`);
      else if (c < 16500 && !m.lossless && (m.bitrateKbps ?? 0) >= 256) flag(2, `Says ${m.bitrateKbps} kbps, but its spectrum stops at ${kHz(c)} — re-encoded from a low-quality copy`);
    } else if (c < 12000) flag(3, `Very little content above ${kHz(c)} — sounds muffled (old recording or dark master)`);
  }

  // ── Format ────────────────────────────────────────────────────────────────
  if (!m.lossless && m.bitrateKbps != null) {
    if (m.bitrateKbps < 96) flag(1, `Very low bitrate: ${m.bitrateKbps} kbps`);
    else if (m.bitrateKbps < 128) flag(2, `Low bitrate: ${m.bitrateKbps} kbps`);
    else if (m.bitrateKbps < 160) flag(3, `${m.bitrateKbps} kbps — below club standard (use 256–320 kbps or lossless)`);
    else if (m.bitrateKbps < 224) flag(4, `${m.bitrateKbps} kbps — acceptable, 320 kbps or lossless is better`);
  }
  if (m.sampleRate < 44100) flag(2, `Sample rate ${m.sampleRate} Hz — below CD quality`);

  // ── Level & distortion ───────────────────────────────────────────────────
  if (m.clippedRatio > 0.005) flag(2, `Heavy clipping (${pct(m.clippedRatio)} of samples) — audible distortion`);
  else if (m.clippedRatio > 0.0005) flag(3, `Clipping (${pct(m.clippedRatio)} of samples) — may distort when gained up`);
  else if (m.clippedRatio > 0.00005) flag(4, `Light clipping (${pct(m.clippedRatio)} of samples)`);

  if (m.loudDb < -30) flag(3, `Very quiet (${m.loudDb.toFixed(1)} dBFS) — needs a lot of gain, noise comes up with it`);
  else if (m.loudDb < -22) flag(4, `Quiet (${m.loudDb.toFixed(1)} dBFS) — needs extra gain`);

  if (m.crestDb < 5) flag(4, `Crushed dynamics (crest ${m.crestDb.toFixed(1)} dB) — tiring on a loud system`);

  // ── Stereo ───────────────────────────────────────────────────────────────
  if (m.stereoCorrelation != null) {
    if (m.stereoCorrelation < -0.2) flag(2, 'Channels out of phase — parts cancel out on mono club systems');
    else if (m.stereoCorrelation < 0.05) flag(3, 'Very wide / partly out-of-phase stereo — may thin out in mono');
  }
  if (m.channels === 1) note('Mono file');

  if (m.dcOffset > 0.01) flag(4, `DC offset (${(m.dcOffset * 100).toFixed(1)}%) — wastes headroom`);
  if (m.durationSec < 60) flag(3, `Only ${Math.round(m.durationSec)} s long — a clip or preview, not a full track`);

  if (issues.length === 0) note('No problems found');

  issues.sort((a, b) => a.cap - b.cap);
  return { score, verdict: QUALITY_VERDICTS[score], issues: issues.map(({ severity, text }) => ({ severity, text })), metrics: m };
}
