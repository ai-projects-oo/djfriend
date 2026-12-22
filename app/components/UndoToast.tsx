import { useEffect } from "react";
import type { PlaylistNotice } from "../hooks/usePlaylists";

const SHOW_MS = 6000;

interface Props {
  notice: PlaylistNotice;
  onUndo: () => void;
  onDismiss: () => void;
}

/** Bottom-centre notice after a playlist edit ("Removed 3 tracks from “Warmup”  Undo"). */
export default function UndoToast({ notice, onUndo, onDismiss }: Props) {
  useEffect(() => {
    const t = setTimeout(onDismiss, SHOW_MS);
    return () => clearTimeout(t);
  }, [notice.nonce, onDismiss]);

  return (
    <div role="status" aria-live="polite"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[120] flex items-center gap-3 px-4 py-2.5 rounded-xl border border-line-2 bg-raised shadow-2xl text-xs text-ink max-w-[90vw]">
      <span className="truncate">{notice.text}</span>
      {notice.canUndo && (
        <button type="button" onClick={() => { onUndo(); }} className="font-semibold text-signal-soft hover:text-ink cursor-pointer flex-shrink-0">
          Undo <span className="text-[10px] text-ink-4 font-normal">⌘Z</span>
        </button>
      )}
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="text-ink-4 hover:text-ink cursor-pointer flex-shrink-0">✕</button>
    </div>
  );
}
