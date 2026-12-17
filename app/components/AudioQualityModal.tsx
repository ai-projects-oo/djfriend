import { useEffect, useRef, useState } from "react";
import type { AudioQualityIssue, AudioQualityMetrics, AudioQualityReport, AudioQualityScore, Song } from "../types";
import { checkTrackQuality } from "../services/trackActions";

interface Props {
  song: Song;
  onClose: () => void;
}

const SCORE_COLORS: Record<AudioQualityScore, string> = {
  1: "#ef4444", 2: "#f97316", 3: "#eab308", 4: "#84cc16", 5: "#22c55e",
};

const SEVERITY_STYLE: Record<AudioQualityIssue["severity"], { icon: string; color: string }> = {
  critical: { icon: "✕", color: "#ef4444" },
  major:    { icon: "!", color: "#f97316" },
  minor:    { icon: "•", color: "#eab308" },
  info:     { icon: "i", color: "#9aa8ba" },
};

function metricRows(m: AudioQualityMetrics): [string, string][] {
  const rows: [string, string][] = [
    ["Format", [m.codec, m.lossless ? "lossless" : null].filter(Boolean).join(" · ") || "—"],
    ["Bitrate", m.bitrateKbps != null ? `${m.bitrateKbps} kbps` : "—"],
    ["Sample rate", `${(m.sampleRate / 1000).toFixed(1)} kHz${m.bitsPerSample ? ` · ${m.bitsPerSample}-bit` : ""}`],
    ["Frequency range", m.cutoffHz == null ? "—" : `up to ${(m.cutoffHz / 1000).toFixed(1)} kHz${m.cutoffSharp ? " (hard cut-off)" : ""}`],
    ["Peak", `${m.peakDb.toFixed(1)} dBFS`],
    ["Loudness", `${m.loudDb.toFixed(1)} dBFS RMS`],
    ["Dynamics (crest)", `${m.crestDb.toFixed(1)} dB`],
    ["Clipped samples", m.clippedRatio > 0 ? `${(m.clippedRatio * 100).toFixed(3)}%` : "none"],
    ["Stereo", m.stereoCorrelation == null ? "mono" : `correlation ${m.stereoCorrelation.toFixed(2)}`],
  ];
  if (m.damagedFrames > 0) rows.push(["Damaged frames", String(m.damagedFrames)]);
  if (m.dropouts > 0) rows.push(["Dropouts", String(m.dropouts)]);
  return rows;
}

/** Runs the audio quality checker on one library track and shows its 1–5 score. */
export default function AudioQualityModal({ song, onClose }: Props) {
  const [report, setReport] = useState<AudioQualityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    checkTrackQuality(song)
      .then(r => { if (alive) setReport(r); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "Could not check this file"); });
    return () => { alive = false; };
  }, [song]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);

  const color = report ? SCORE_COLORS[report.score] : "#7c3aed";

  return (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={e => { if (e.target === overlayRef.current) onClose(); }}>
      <div role="dialog" aria-label="Audio quality" className="bg-[#20202e] border border-[#363650] rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden">
        <div className="bg-[#1c1c2e] px-6 py-4 border-b border-[#2c2c42]">
          <div className="text-[10px] uppercase tracking-widest font-semibold text-[#8d9aab]">Audio quality</div>
          <div className="text-sm font-semibold text-[#e2e8f0] truncate mt-1">{song.title}</div>
          <div className="text-xs text-[#9aa8ba] truncate">{song.artist}</div>
        </div>

        <div className="px-6 py-5">
          {!report && !error && (
            <div className="flex items-center gap-3 text-xs text-[#b6c2d0]">
              <span className="w-4 h-4 border-2 border-[#7c3aed] border-t-transparent rounded-full animate-spin" aria-hidden />
              Listening to the whole file…
            </div>
          )}
          {error && <div className="text-xs text-[#ef4444]">{error}</div>}
          {report && (
            <>
              <div className="flex items-center gap-4">
                <div className="text-4xl font-bold tabular-nums" style={{ color }} aria-label={`Score ${report.score} out of 5`}>
                  {report.score}<span className="text-base text-[#7d8ba0]">/5</span>
                </div>
                <div className="flex-1">
                  <div className="flex gap-1 mb-1.5" aria-hidden>
                    {[1, 2, 3, 4, 5].map(i => (
                      <div key={i} className="h-1.5 flex-1 rounded-full" style={{ background: i <= report.score ? color : "#2c2c42" }} />
                    ))}
                  </div>
                  <div className="text-sm font-medium" style={{ color }}>{report.verdict}</div>
                </div>
              </div>

              <ul className="mt-4 space-y-1.5">
                {report.issues.map((issue, i) => {
                  const st = SEVERITY_STYLE[issue.severity];
                  return (
                    <li key={i} className="flex gap-2 text-xs text-[#ccd6e2]">
                      <span className="w-4 text-center font-bold flex-shrink-0" style={{ color: st.color }} aria-label={issue.severity}>{st.icon}</span>
                      <span>{issue.text}</span>
                    </li>
                  );
                })}
              </ul>

              <div className="mt-4 pt-4 border-t border-[#2c2c42] grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                {metricRows(report.metrics).map(([k, v]) => (
                  <div key={k} className="contents">
                    <span className="text-[#9aa8ba]">{k}</span>
                    <span className="text-[#ccd6e2] tabular-nums">{v}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-3 border-t border-[#2c2c42] flex justify-end bg-[#1c1c2e]">
          <button type="button" onClick={onClose} aria-label="Close audio quality"
            className="px-4 py-1.5 text-xs border border-[#363650] rounded-lg text-[#b6c2d0] hover:text-[#ccd6e2] hover:border-[#424f63] transition-colors cursor-pointer">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
