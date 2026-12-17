import { useEffect, useRef, useState } from "react";
import type { AutoTagField, AutoTagSuggestion, Song } from "../types";
import { AUTO_TAG_FIELDS, AUTO_TAG_FIELD_LABELS, autoTagPatch, buildAutoTagSuggestions, filterAutoTagSuggestions, type AutoTagScope } from "../lib/autoTag";
import { loadAutoTagScope, saveAutoTagScope } from "../services/autoTagScope";
import { lookupAutoTags, patchTrackMeta, type TrackMetaPatch } from "../services/trackMeta";

interface Props {
  songs: Song[];
  onClose: () => void;
  /** Called after a track's tags were saved, so the library can update in place. */
  onSaved: (file: string, patch: TrackMetaPatch) => void;
}

interface Row {
  song: Song;
  status: "waiting" | "looking" | "done" | "error";
  suggestions: AutoTagSuggestion[];
  error?: string;
}

const SOURCE_LABELS: Record<AutoTagSuggestion["source"], string> = {
  file: "file tags", filename: "filename", musicbrainz: "MusicBrainz", discogs: "Discogs",
};

function confColor(c: number): string {
  if (c >= 0.85) return "#22c55e";
  if (c >= 0.7) return "#eab308";
  return "#f97316";
}

/** Auto-tag: looks up each track online, shows current → suggested per field, saves only what's ticked. */
export default function AutoTagModal({ songs, onClose, onSaved }: Props) {
  const [rows, setRows] = useState<Row[]>(() => songs.map(song => ({ song, status: "waiting", suggestions: [] })));
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<{ files: number; libraryOnly: number; failed: number } | null>(null);
  const [scope, setScopeState] = useState<AutoTagScope>(loadAutoTagScope);
  const setScope = (next: AutoTagScope) => { setScopeState(next); saveAutoTagScope(next); };
  const toggleField = (f: AutoTagField) =>
    setScope({ ...scope, fields: scope.fields.includes(f) ? scope.fields.filter(x => x !== f) : AUTO_TAG_FIELDS.filter(x => x === f || scope.fields.includes(x)) });
  const visible = (r: Row) => filterAutoTagSuggestions(r.suggestions, scope);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      for (let i = 0; i < songs.length && alive; i++) {
        setRows(r => r.map((x, j) => (j === i ? { ...x, status: "looking" } : x)));
        try {
          const lookup = await lookupAutoTags(songs[i]);
          if (!alive) return;
          const suggestions = buildAutoTagSuggestions(songs[i], lookup);
          setRows(r => r.map((x, j) => (j === i ? { ...x, status: "done", suggestions } : x)));
          if (lookup.errors.length) setSourceErrors(e => [...new Set([...e, ...lookup.errors])]);
        } catch (err) {
          if (!alive) return;
          setRows(r => r.map((x, j) => (j === i ? { ...x, status: "error", error: err instanceof Error ? err.message : String(err) } : x)));
        }
      }
    })();
    return () => { alive = false; };
  }, [songs]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !applying) onClose(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose, applying]);

  const toggle = (ri: number, field: AutoTagField) =>
    setRows(r => r.map((x, j) => (j !== ri ? x : { ...x, suggestions: x.suggestions.map(s => (s.field === field ? { ...s, selected: !s.selected } : s)) })));
  // Only the suggestions on screen (allowed by the field choice) are ticked/unticked
  const setAll = (selected: boolean) =>
    setRows(r => r.map(x => {
      const shown = new Set(visible(x).map(s => s.field));
      return { ...x, suggestions: x.suggestions.map(s => (shown.has(s.field) ? { ...s, selected } : s)) };
    }));

  const done = rows.filter(r => r.status === "done" || r.status === "error").length;
  const looking = done < rows.length;
  const selectedCount = rows.reduce((n, r) => n + visible(r).filter(s => s.selected).length, 0);

  const apply = async () => {
    setApplying(true);
    let files = 0, libraryOnly = 0, failed = 0;
    for (const r of rows) {
      const patch = autoTagPatch(visible(r));
      if (Object.keys(patch).length === 0) continue;
      try {
        const res = await patchTrackMeta(r.song.file, patch);
        if (!res.ok) { failed++; continue; }
        onSaved(r.song.file, patch);
        if (res.fileWritten) files++; else libraryOnly++;
      } catch { failed++; }
    }
    setApplying(false);
    setResult({ files, libraryOnly, failed });
  };

  return (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={e => { if (e.target === overlayRef.current && !applying) onClose(); }}>
      <div role="dialog" aria-label="Auto-tag" className="bg-[#20202e] border border-[#363650] rounded-2xl shadow-2xl w-full max-w-3xl mx-4 overflow-hidden flex flex-col max-h-[85vh]">
        <div className="bg-[#1c1c2e] px-6 py-4 border-b border-[#2c2c42] flex items-center justify-between gap-4">
          <div>
            <div className="text-[10px] uppercase tracking-widest font-semibold text-[#8d9aab]">Auto-tag</div>
            <div className="text-sm font-semibold text-[#e2e8f0] mt-1">
              {looking ? `Looking up ${done + 1} of ${rows.length}…` : `${rows.length} track${rows.length === 1 ? "" : "s"} — review the changes`}
            </div>
          </div>
          {!looking && !result && (
            <div className="flex gap-2 text-xs">
              <button type="button" onClick={() => setAll(true)} className="text-[#9aa8ba] hover:text-[#ccd6e2] cursor-pointer" aria-label="Tick all suggestions">Tick all</button>
              <span className="text-[#424f63]">·</span>
              <button type="button" onClick={() => setAll(false)} className="text-[#9aa8ba] hover:text-[#ccd6e2] cursor-pointer" aria-label="Untick all suggestions">None</button>
            </div>
          )}
        </div>

        {!result && (
          <div className="px-6 py-2.5 border-b border-[#2c2c42] flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-[10px] uppercase tracking-widest font-semibold text-[#8d9aab]">Update</span>
            {AUTO_TAG_FIELDS.map(f => {
              const on = scope.fields.includes(f);
              return (
                <button key={f} type="button" onClick={() => toggleField(f)} aria-pressed={on} aria-label={`Auto-tag ${AUTO_TAG_FIELD_LABELS[f]}`}
                  className={`text-[11px] px-2 py-0.5 rounded-md border transition-colors cursor-pointer ${on ? "border-[#7c3aed]/60 text-[#c4b5fd] bg-[#7c3aed]/15" : "border-[#2c2c42] text-[#7d8ba0] hover:text-[#b6c2d0]"}`}>
                  {AUTO_TAG_FIELD_LABELS[f]}
                </button>
              );
            })}
            <label className="ml-auto flex items-center gap-1.5 text-[11px] text-[#b6c2d0] cursor-pointer">
              <input type="checkbox" checked={!scope.overwrite} onChange={() => setScope({ ...scope, overwrite: !scope.overwrite })}
                className="accent-[#7c3aed] cursor-pointer" aria-label="Only fill empty fields" />
              Only fill empty fields
            </label>
          </div>
        )}

        {sourceErrors.length > 0 && (
          <div className="px-6 py-2 text-[11px] text-[#eab308] bg-[#eab308]/5 border-b border-[#2c2c42]">
            {sourceErrors.join(" · ")}
          </div>
        )}

        <div className="overflow-y-auto px-6 py-3 flex-1">
          {rows.map((r, ri) => (
            <div key={r.song.file} className="py-2 border-b border-[#2c2c42] last:border-0">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-semibold text-[#e2e8f0] truncate">{r.song.artist} — {r.song.title}</div>
                <div className="text-[10px] text-[#8d9aab] flex-shrink-0">
                  {r.status === "waiting" && "waiting"}
                  {r.status === "looking" && "looking up…"}
                  {r.status === "error" && <span className="text-[#ef4444]">{r.error}</span>}
                  {r.status === "done" && r.suggestions.length === 0 && "tags look right — no changes"}
                  {r.status === "done" && r.suggestions.length > 0 && visible(r).length === 0 && "no changes for the chosen fields"}
                </div>
              </div>
              {visible(r).length > 0 && (
                <table className="w-full mt-1.5 text-xs">
                  <tbody>
                    {visible(r).map(s => (
                      <tr key={s.field} className="align-top">
                        <td className="w-6 py-0.5">
                          <input type="checkbox" checked={s.selected} disabled={!!result} onChange={() => toggle(ri, s.field)}
                            aria-label={`Use suggested ${AUTO_TAG_FIELD_LABELS[s.field]} for ${r.song.title}`} className="accent-[#7c3aed] cursor-pointer" />
                        </td>
                        <td className="w-20 py-0.5 text-[#9aa8ba]">{AUTO_TAG_FIELD_LABELS[s.field]}</td>
                        <td className="py-0.5 text-[#8394a8] max-w-[180px] truncate" title={s.current}>
                          {s.current ? <span className={s.selected ? "line-through" : ""}>{s.current}</span> : <span className="italic">empty</span>}
                        </td>
                        <td className="w-5 py-0.5 text-[#7d8ba0] text-center">→</td>
                        <td className={`py-0.5 max-w-[220px] truncate ${s.selected ? "text-[#e2e8f0]" : "text-[#9aa8ba]"}`} title={s.suggested}>{s.suggested}</td>
                        <td className="w-32 py-0.5 text-right text-[10px] whitespace-nowrap">
                          <span className="text-[#8d9aab]">{SOURCE_LABELS[s.source]}</span>{" "}
                          <span style={{ color: confColor(s.confidence) }}>{Math.round(s.confidence * 100)}%</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>

        <div className="px-6 py-3 border-t border-[#2c2c42] flex items-center justify-between gap-3 bg-[#1c1c2e]">
          <div className="text-[11px] text-[#9aa8ba]">
            {result
              ? `Saved: ${result.files} file${result.files === 1 ? "" : "s"} updated${result.libraryOnly ? `, ${result.libraryOnly} in the library only (format can't be tagged)` : ""}${result.failed ? `, ${result.failed} failed` : ""}.`
              : "MP3 and FLAC files get the new tags written in; other formats are updated in DJFriend only."}
          </div>
          <div className="flex gap-2 flex-shrink-0">
            <button type="button" onClick={onClose} disabled={applying} aria-label="Close auto-tag"
              className="px-4 py-1.5 text-xs border border-[#363650] rounded-lg text-[#b6c2d0] hover:text-[#ccd6e2] hover:border-[#424f63] transition-colors cursor-pointer disabled:opacity-40">
              {result ? "Close" : "Cancel"}
            </button>
            {!result && (
              <button type="button" onClick={() => { void apply(); }} disabled={applying || looking || selectedCount === 0} aria-label="Apply ticked changes"
                className="px-4 py-1.5 text-xs rounded-lg bg-[#7c3aed] text-white hover:bg-[#6d28d9] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer font-medium">
                {applying ? "Saving…" : `Apply ${selectedCount} change${selectedCount === 1 ? "" : "s"}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
