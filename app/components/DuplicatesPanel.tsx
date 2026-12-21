import { useEffect, useMemo, useState } from "react";
import type { AudioFileInfo, Song } from "../types";
import { autoSelectDuplicates, bestCopy, duplicateReplacements, formatAudioFormat, formatBytes } from "../lib/duplicates";
import { fetchFileInfo } from "../services/fileInfo";

export interface DupSource { group: string; label: string }

interface Props {
  groups: Song[][];
  /** Every playlist / Apple Music playlist / set a copy is in. */
  whereIs: (s: Song) => DupSource[];
  /** Deletes the given copies from the library; `replacements` moves their playlist entries to the kept copy. */
  onDelete: (files: string[], replacements: Record<string, string>) => Promise<void>;
}

const fmtDuration = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const baseName = (p: string) => p.replace(/^.*[\\/]/, "");
const dirName = (p: string) => (/[\\/]/.test(p) ? p.replace(/[\\/][^\\/]*$/, "") : "");

/** One copy: file name, folder, file details and every playlist it's in. */
function CopyRow({ song, info, best, checked, onToggle, sources }: {
  song: Song; info?: AudioFileInfo; best: boolean; checked: boolean; onToggle: () => void; sources: DupSource[];
}) {
  const path = song.filePath ?? song.file;
  const groups = [...new Set(sources.map(s => s.group))];
  const details: string[] = [];
  if (info?.exists) {
    details.push(formatAudioFormat(info, path));
    if (info.sizeBytes != null) details.push(formatBytes(info.sizeBytes));
  }
  const dur = info?.durationSec ?? song.duration;
  if (dur != null) details.push(fmtDuration(dur));
  if (song.bpm) details.push(`${song.bpm} BPM`);
  if (song.camelot) details.push(song.camelot);
  if (song.dateAdded) details.push(`added ${fmtDay(song.dateAdded * 1000)}`);
  if (info?.modifiedMs) details.push(`modified ${fmtDay(info.modifiedMs)}`);

  return (
    <label className={`flex gap-3 rounded-lg px-3 py-2 cursor-pointer border transition-colors ${checked ? "border-[#ef4444]/40 bg-[#ef4444]/5" : "border-[#2c2c42] hover:border-[#424f63]"}`}>
      <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`Delete this copy: ${path}`}
        className="mt-0.5 w-3.5 h-3.5 accent-[#ef4444] cursor-pointer flex-shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`text-xs font-medium truncate ${checked ? "text-[#ef4444]/80 line-through" : "text-[#e2e8f0]"}`} title={path}>{baseName(path)}</span>
          {best && <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#22c55e]/15 text-[#4ade80] whitespace-nowrap">best quality</span>}
          {info && !info.exists && <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#ef4444]/15 text-[#f87171] whitespace-nowrap">file missing</span>}
          {checked && <span className="ml-auto text-[9px] uppercase tracking-widest font-semibold text-[#ef4444]/80">delete</span>}
        </div>
        {dirName(path) && <div className="text-[10px] font-mono text-[#7d8ba0] truncate" title={path}>{dirName(path)}</div>}
        <div className="text-[10px] text-[#b6c2d0] mt-0.5">{details.join(" · ") || (info ? "" : "loading file details…")}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1" aria-label={sources.length ? `In ${sources.length} playlist${sources.length === 1 ? "" : "s"}` : "Not in any playlist"}>
          {sources.length === 0 && <span className="text-[10px] text-[#7d8ba0] italic">not in any playlist</span>}
          {groups.map(g => (
            <span key={g} className="flex flex-wrap items-center gap-1">
              <span className="text-[9px] uppercase tracking-widest font-semibold text-[#8d9aab]">{g}</span>
              {sources.filter(s => s.group === g).map(s => (
                <span key={`${g}-${s.label}`} className="text-[10px] px-1.5 py-0.5 rounded border border-[#7c3aed]/40 text-[#c4b5fd] bg-[#7c3aed]/10">{s.label}</span>
              ))}
            </span>
          ))}
        </div>
      </div>
    </label>
  );
}

/** "N duplicate groups found" banner; opens a review list for choosing which copies to delete. */
export default function DuplicatesPanel({ groups, whereIs, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  const [selections, setSelections] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [infos, setInfos] = useState<Map<string, AudioFileInfo>>(new Map());
  const [infosFailed, setInfosFailed] = useState(false);

  // File details for every copy, loaded when the list is opened
  const allFiles = useMemo(() => groups.flat(), [groups]);
  useEffect(() => {
    if (!open) return;
    const missing = allFiles.filter(s => !infos.has(s.file));
    if (!missing.length) return;
    let alive = true;
    fetchFileInfo(missing.map(s => s.filePath ?? s.file))
      .then(list => {
        if (!alive) return;
        setInfos(prev => { const m = new Map(prev); list.forEach((info, i) => { if (missing[i]) m.set(missing[i].file, info); }); return m; });
      })
      .catch(() => { if (alive) setInfosFailed(true); /* details are optional */ });
    return () => { alive = false; };
  }, [open, allFiles, infos]);

  if (groups.length === 0) return null;
  const infosLoading = !infosFailed && allFiles.some(s => !infos.has(s.file));

  const playlistCount = (s: Song) => whereIs(s).length;
  // Every group with a selection, as one delete: files + where their playlist entries move
  const bulk = groups.reduce((acc, g) => {
    const sel = selections[g[0].file];
    if (!sel?.size || sel.size === g.length) return acc;
    acc.files.push(...sel);
    Object.assign(acc.replacements, duplicateReplacements(g, sel, bestCopy(g, infos, playlistCount)));
    return acc;
  }, { files: [] as string[], replacements: {} as Record<string, string> });

  const deleteAllSelected = async () => {
    if (!window.confirm(`Remove ${bulk.files.length} duplicate cop${bulk.files.length === 1 ? "y" : "ies"} from the library? Their DJFriend playlist entries move to the kept copy. Files stay on disk.`)) return;
    setBusy("*");
    try { await onDelete(bulk.files, bulk.replacements); setSelections({}); }
    finally { setBusy(null); }
  };

  const toggle = (gk: string, file: string) =>
    setSelections(prev => { const s = new Set(prev[gk] ?? []); if (s.has(file)) s.delete(file); else s.add(file); return { ...prev, [gk]: s }; });

  return (
    <div className="flex-shrink-0 mx-4 mt-2 rounded-xl border border-[#ef4444]/30 bg-[#ef4444]/5 overflow-hidden">
      <button type="button" className="w-full flex items-center gap-2 px-4 py-2 cursor-pointer hover:bg-[#ef4444]/5 transition-colors" onClick={() => setOpen(o => !o)}>
        <span className="text-[#ef4444]/80 text-xs">⚠</span>
        <span className="text-xs font-semibold text-[#ef4444]/80">{groups.length} duplicate group{groups.length > 1 ? "s" : ""} found</span>
        {open && <span className="text-[10px] text-[#9aa8ba]">— tick the copies to delete; their playlist entries move to the copy you keep</span>}
        <span className="ml-auto text-[10px] text-[#ef4444]/50">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="border-t border-[#ef4444]/20 divide-y divide-[#2c2c42] max-h-[55vh] overflow-y-auto">
          <div className="px-4 py-2 flex items-center gap-3 flex-wrap">
            <button type="button" disabled={busy != null || infosLoading} aria-label="Auto-select duplicates"
              title={infosLoading ? "Checking files…" : undefined}
              onClick={() => setSelections(autoSelectDuplicates(groups, infos, playlistCount))}
              className="text-[10px] px-2.5 py-1 rounded-md border border-[#2c2c42] text-[#e2e8f0] hover:bg-white/5 transition-colors cursor-pointer disabled:opacity-50">
              Auto-select duplicates
            </button>
            {bulk.files.length > 0 && (
              <>
                <button type="button" disabled={busy != null} onClick={() => void deleteAllSelected()}
                  className="text-[10px] px-2.5 py-1 rounded-md border border-[#ef4444]/40 text-[#ef4444]/80 hover:bg-[#ef4444]/10 transition-colors cursor-pointer disabled:opacity-50">
                  {busy === "*" ? "Deleting…" : `Delete all ${bulk.files.length} selected`}
                </button>
                <button type="button" disabled={busy != null} onClick={() => setSelections({})}
                  className="text-[10px] text-[#9aa8ba] hover:text-[#e2e8f0] cursor-pointer">Clear</button>
              </>
            )}
            <span className="text-[10px] text-[#9aa8ba]">Keeps the copy whose file exists and is in the most playlists, then the best-tagged, then the best quality.</span>
          </div>
          {groups.map(group => {
            const gk = group[0].file;
            const sel = selections[gk] ?? new Set<string>();
            const best = bestCopy(group, infos, s => whereIs(s).length);
            const replacements = duplicateReplacements(group, sel, best);
            const keeper = Object.values(replacements)[0];
            const keeperSong = group.find(s => s.file === keeper);
            const allSelected = sel.size === group.length;
            return (
              <div key={gk} className="px-4 py-3">
                <p className="text-xs font-semibold text-[#e2e8f0] mb-2">{group[0].artist} — {group[0].title} <span className="font-normal text-[#8d9aab]">· {group.length} copies</span></p>
                <div className="flex flex-col gap-1.5 mb-2.5">
                  {group.map(s => (
                    <CopyRow key={s.file} song={s} info={infos.get(s.file)} best={s.file === best} checked={sel.has(s.file)}
                      onToggle={() => toggle(gk, s.file)} sources={whereIs(s)} />
                  ))}
                </div>
                {sel.size > 0 && (
                  <div className="flex items-center gap-3 flex-wrap">
                    <button type="button" disabled={busy != null || allSelected}
                      onClick={async () => {
                        setBusy(gk);
                        try {
                          await onDelete([...sel], replacements);
                          setSelections(prev => { const n = { ...prev }; delete n[gk]; return n; });
                        } finally { setBusy(null); }
                      }}
                      className="text-[10px] px-2.5 py-1 rounded-md border border-[#ef4444]/40 text-[#ef4444]/80 hover:bg-[#ef4444]/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
                      {busy === gk ? "Deleting…" : `Delete ${sel.size} selected`}
                    </button>
                    <span className="text-[10px] text-[#9aa8ba]">
                      {allSelected
                        ? "Keep at least one copy."
                        : `Keeping ${baseName(keeperSong?.filePath ?? keeper ?? "")} — DJFriend playlist entries move to it. Apple Music playlists and saved sets aren't changed. Files stay on disk.`}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
