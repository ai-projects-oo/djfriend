import { useEffect, useMemo, useRef, useState } from "react";
import type { Playlist, PlaylistFolder } from "../types";
import { buildPlaylistTree, flattenPlaylistTree, isInsideFolder, playlistsInFolder, type FolderNode } from "../lib/playlists";
import type { PlaylistsApi } from "../hooks/usePlaylists";
import { DRAG_FOLDER, DRAG_PLAYLIST, DRAG_TRACKS, sameView, type LibraryView, type SourceItem } from "../lib/libraryView";

interface Props {
  playlists: PlaylistsApi;
  view: LibraryView;
  onSelectView: (v: LibraryView) => void;
  libraryCount: number;
  /** Track count per playlist id, after resolving against the library. */
  playlistCounts: Map<string, number>;
  appleSources: SourceItem[];
  spotifySources: SourceItem[];
  setSources: SourceItem[];
  onDropTracks: (playlistId: string, files: string[]) => void;
  onSaveAsPlaylist: (source: SourceItem) => void;
  onImportApple?: () => void;
  onImportSpotify?: () => void;
  onExportPlaylist?: (playlist: Playlist, format: "M3U" | "XML") => void;
  /** Id of a playlist created elsewhere that should open straight into rename. */
  renameRequest?: string;
  /** Set on macOS desktop only: push playlists (or all of them) into Music.app. */
  onPushToAppleMusic?: (playlistIds: string[] | "all", title: string) => void;
  /** Playlists containing the tracks selected in the table — marked with a dot. */
  highlightIds?: Set<string>;
  /** Open the smart playlist editor: for an existing playlist, or a new one (optionally in a folder). */
  onEditSmart?: (playlist: Playlist | null, folderId?: string) => void;
  /** Turn a smart playlist into a regular one with its current tracks. */
  onFreezeSmart?: (playlist: Playlist) => void;
  /** Open the Set Generator using this playlist / import as the source, and generate. */
  onGenerateSet?: (view: LibraryView) => void;
}

type Renaming = { kind: "playlist" | "folder"; id: string } | null;
type Menu = { x: number; y: number; target: { kind: "playlist"; playlist: Playlist } | { kind: "folder"; folder: PlaylistFolder } | { kind: "source"; source: SourceItem } } | null;

const itemBase = "w-full flex items-center gap-2 px-2 py-1 rounded-md text-xs transition-colors cursor-pointer select-none";

function readDrag(e: React.DragEvent, type: string): string | null {
  return e.dataTransfer.types.includes(type) ? e.dataTransfer.getData(type) : null;
}

// ─── Inline rename input ─────────────────────────────────────────────────────

function RenameInput({ initial, onCommit, onCancel }: { initial: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <input
      ref={ref}
      autoFocus
      defaultValue={initial}
      aria-label="Name"
      onBlur={e => onCommit(e.target.value)}
      onKeyDown={e => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") onCancel();
      }}
      onClick={e => e.stopPropagation()}
      className="flex-1 min-w-0 bg-well border border-signal rounded px-1.5 py-0.5 text-xs text-ink outline-none"
    />
  );
}

// ─── Context menu ─────────────────────────────────────────────────────────────

function SidebarMenu({ menu, folders, onClose, children }: { menu: NonNullable<Menu>; folders: PlaylistFolder[]; onClose: () => void; children: (folders: PlaylistFolder[]) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [onClose]);
  return (
    <div ref={ref} role="menu" className="fixed z-[100] bg-raised border border-line-2 rounded-xl shadow-2xl py-1 min-w-[180px] max-h-[70vh] overflow-y-auto" style={{ top: menu.y, left: menu.x }}>
      {children(folders)}
    </div>
  );
}

function MenuItem({ label, onClick, danger }: { label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className={`w-full text-left px-3 py-1.5 text-xs transition-colors cursor-pointer ${danger ? "text-bad/80 hover:bg-bad/10 hover:text-bad" : "text-ink-2 hover:bg-line hover:text-ink"}`}>
      {label}
    </button>
  );
}
const MenuSep = () => <div className="my-1 border-t border-line" />;
const MenuLabel = ({ text }: { text: string }) => <div className="px-3 pt-1 pb-0.5 text-[10px] font-semibold text-ink-4">{text}</div>;

// ─── Sidebar ──────────────────────────────────────────────────────────────────


/* Sidebar line icons — 14px, stroke = currentColor */
const ico = { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
const Chevron = ({ open }: { open: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={`flex-shrink-0 transition-transform ${open ? "rotate-90" : ""}`}><path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
const FolderIcon = () => <svg {...ico}><path d="M2 4.5v7.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3a1 1 0 0 0-1 1z" /></svg>;
const PlaylistIcon = () => <svg {...ico}><path d="M2 4h8M2 8h8M2 12h5" /><circle cx="12" cy="11.5" r="1.5" /><path d="M13.5 11.5V4l1.5.5" /></svg>;
const SmartIcon = () => <svg {...ico}><path d="M2 4h5M2 8h4M2 12h4" /><path d="M11.5 3v2M11.5 10v2M9 7.5h-2M16 7.5h-2M9.7 5.7l1.1 1.1M12.2 8.2l1.1 1.1M13.3 5.7l-1.1 1.1M10.8 8.2l-1.1 1.1" /></svg>;
const LibraryIcon = () => <svg {...ico}><rect x="2" y="2.5" width="3" height="11" rx="0.5" /><rect x="6.5" y="2.5" width="3" height="11" rx="0.5" /><path d="m11 3.2 2.6-.7 2 10.6-2.6.6z" /></svg>;
const UploadIcon = () => <svg {...ico}><path d="M8 11V3M5 6l3-3 3 3M3 13h10" /></svg>;
const DownloadIcon = () => <svg {...ico}><path d="M8 3v8M5 8l3 3 3-3M3 13h10" /></svg>;
const PlusIcon = () => <svg {...ico}><path d="M8 3v10M3 8h10" /></svg>;

export default function LibrarySidebar({
  playlists, view, onSelectView, libraryCount, playlistCounts, appleSources, spotifySources, setSources,
  onDropTracks, onSaveAsPlaylist, onImportApple, onImportSpotify, onExportPlaylist, renameRequest, onPushToAppleMusic, highlightIds,
  onEditSmart, onFreezeSmart, onGenerateSet,
}: Props) {
  const hasHighlight = (node: FolderNode): boolean =>
    !!highlightIds && (node.playlists.some(p => highlightIds.has(p.id)) || node.folders.some(hasHighlight));
  const dot = (label: string) => (
    <span className="w-1.5 h-1.5 rounded-full bg-signal-soft flex-shrink-0" title={label} aria-label={label} />
  );
  const { library: lib } = playlists;
  const tree = useMemo(() => buildPlaylistTree(lib), [lib]);
  const [renaming, setRenaming] = useState<Renaming>(null);
  const [handledRename, setHandledRename] = useState(renameRequest);
  if (renameRequest !== handledRename) {
    setHandledRename(renameRequest);
    if (renameRequest) setRenaming({ kind: "playlist", id: renameRequest });
  }
  const [menu, setMenu] = useState<Menu>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);   // "pl:<id>" | "fd:<id>" | "root"
  const [showAllSets, setShowAllSets] = useState(false);
  const [filter, setFilter] = useState("");
  const [openAppleGroups, setOpenAppleGroups] = useState<Set<string>>(new Set());
  const toggleAppleGroup = (g: string) => setOpenAppleGroups(prev => { const n = new Set(prev); if (n.has(g)) n.delete(g); else n.add(g); return n; });
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? flattenPlaylistTree(lib, p => p.name.toLowerCase().includes(q)) : [];
  }, [lib, filter]);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());

  const toggleSection = (s: string) => setCollapsedSections(prev => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });

  const openMenu = (e: React.MouseEvent, target: NonNullable<Menu>["target"]) => {
    e.preventDefault();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 200), y: Math.min(e.clientY, window.innerHeight - 260), target });
  };

  const newPlaylist = (folderId?: string) => {
    const id = playlists.createPlaylist("Untitled Playlist", { folderId });
    onSelectView({ kind: "playlist", id });
    setRenaming({ kind: "playlist", id });
  };
  const newFolder = (parentId?: string) => {
    const id = playlists.createFolder("New Folder", parentId);
    setRenaming({ kind: "folder", id });
  };

  // ── Drop handling ────────────────────────────────────────────────────────
  const acceptsDrop = (e: React.DragEvent, key: string, types: string[]) => {
    if (!types.some(t => e.dataTransfer.types.includes(t))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes(DRAG_TRACKS) ? "copy" : "move";
    if (dropTarget !== key) setDropTarget(key);
  };
  const dropOnPlaylist = (e: React.DragEvent, p: Playlist) => {
    e.preventDefault();
    setDropTarget(null);
    const raw = readDrag(e, DRAG_TRACKS);
    if (!raw) return;
    try { onDropTracks(p.id, JSON.parse(raw) as string[]); } catch { /* bad payload */ }
  };
  const dropOnFolder = (e: React.DragEvent, folderId: string | undefined) => {
    e.preventDefault();
    setDropTarget(null);
    const pl = readDrag(e, DRAG_PLAYLIST);
    if (pl) { playlists.movePlaylistToFolder(pl, folderId); return; }
    const fd = readDrag(e, DRAG_FOLDER);
    if (fd && fd !== folderId && !(folderId && isInsideFolder(lib, folderId, fd))) playlists.moveFolder(fd, folderId);
  };

  // ── Rows ─────────────────────────────────────────────────────────────────
  const renderPlaylist = (p: Playlist, depth: number) => {
    const active = view.kind === "playlist" && view.id === p.id;
    const key = `pl:${p.id}`;
    return (
      <div
        key={p.id}
        draggable={renaming?.id !== p.id}
        onDragStart={e => { e.dataTransfer.setData(DRAG_PLAYLIST, p.id); e.dataTransfer.effectAllowed = "move"; }}
        onDragOver={e => { if (!p.smart) acceptsDrop(e, key, [DRAG_TRACKS]); }}
        onDragLeave={() => setDropTarget(t => (t === key ? null : t))}
        onDrop={e => dropOnPlaylist(e, p)}
        onClick={() => onSelectView({ kind: "playlist", id: p.id })}
        onDoubleClick={() => setRenaming({ kind: "playlist", id: p.id })}
        onContextMenu={e => openMenu(e, { kind: "playlist", playlist: p })}
        role="button"
        aria-label={`${p.smart ? "Smart playlist" : "Playlist"} ${p.name}`}
        aria-current={active ? "true" : undefined}
        className={`${itemBase} ${dropTarget === key ? "bg-signal/30 ring-1 ring-signal" : active ? "bg-signal/15 text-ink" : "text-ink-2 hover:bg-raised"}`}
        style={{ paddingLeft: 8 + depth * 12 }}
      >
        <span className={`flex-shrink-0 ${active ? "text-signal" : "text-ink-5"}`}>{p.smart ? <SmartIcon /> : <PlaylistIcon />}</span>
        {renaming?.kind === "playlist" && renaming.id === p.id ? (
          <RenameInput initial={p.name} onCancel={() => setRenaming(null)} onCommit={name => { playlists.renamePlaylist(p.id, name); setRenaming(null); }} />
        ) : (
          <span className="flex-1 min-w-0 truncate">{p.name}</span>
        )}
        {highlightIds?.has(p.id) && dot("Contains the selected track")}
        {p.appleMusicId && <span className="text-[9px] text-ink-4 flex-shrink-0" title="Linked to Apple Music — push again to update" aria-label="Linked to Apple Music"></span>}
        <span className="text-[10px] text-ink-4 tabular-nums flex-shrink-0">{playlistCounts.get(p.id) ?? 0}</span>
      </div>
    );
  };

  const renderFolder = (node: FolderNode, depth: number): React.ReactNode => {
    const f = node.folder;
    const key = `fd:${f.id}`;
    return (
      <div key={f.id}>
        <div
          draggable={renaming?.id !== f.id}
          onDragStart={e => { e.dataTransfer.setData(DRAG_FOLDER, f.id); e.dataTransfer.effectAllowed = "move"; }}
          onDragOver={e => acceptsDrop(e, key, [DRAG_PLAYLIST, DRAG_FOLDER])}
          onDragLeave={() => setDropTarget(t => (t === key ? null : t))}
          onDrop={e => dropOnFolder(e, f.id)}
          onClick={() => playlists.toggleFolder(f.id)}
          onDoubleClick={() => setRenaming({ kind: "folder", id: f.id })}
          onContextMenu={e => openMenu(e, { kind: "folder", folder: f })}
          role="button"
          aria-label={`Folder ${f.name}`}
          aria-expanded={!f.collapsed}
          className={`${itemBase} ${dropTarget === key ? "bg-signal/30 ring-1 ring-signal" : "text-ink-2 hover:bg-raised"}`}
          style={{ paddingLeft: 8 + depth * 12 }}
        >
          <span className="text-ink-5"><Chevron open={!f.collapsed} /></span>
          <span className="flex-shrink-0 text-ink-5"><FolderIcon /></span>
          {renaming?.kind === "folder" && renaming.id === f.id ? (
            <RenameInput initial={f.name} onCancel={() => setRenaming(null)} onCommit={name => { playlists.renameFolder(f.id, name); setRenaming(null); }} />
          ) : (
            <span className="flex-1 min-w-0 truncate font-medium">{f.name}</span>
          )}
          {f.collapsed && hasHighlight(node) && dot("A playlist inside contains the selected track")}
        </div>
        {!f.collapsed && (
          <>
            {node.folders.map(child => renderFolder(child, depth + 1))}
            {node.playlists.map(p => renderPlaylist(p, depth + 1))}
            {node.folders.length === 0 && node.playlists.length === 0 && (
              <div className="text-[10px] text-ink-5 italic py-0.5" style={{ paddingLeft: 28 + depth * 12 }}>Empty folder</div>
            )}
          </>
        )}
      </div>
    );
  };

  const renderSource = (s: SourceItem) => {
    const active = sameView(view, s.view);
    return (
      <div
        key={`${s.view.kind}:${s.label}:${"id" in s.view ? s.view.id : ""}`}
        onClick={() => onSelectView(s.view)}
        onContextMenu={e => openMenu(e, { kind: "source", source: s })}
        role="button"
        aria-label={s.label}
        aria-current={active ? "true" : undefined}
        className={`${itemBase} ${active ? "bg-signal/15 text-ink" : "text-ink-3 hover:bg-raised"}`}
      >
        <span className="flex-1 min-w-0 truncate">{s.label}</span>
        <span className="text-[10px] text-ink-4 tabular-nums flex-shrink-0">{s.count}</span>
      </div>
    );
  };

  const sectionHeader = (id: string, label: string, actions?: React.ReactNode, dropProps?: React.HTMLAttributes<HTMLDivElement>) => (
    <div className={`flex items-center gap-1 px-2 pt-3 pb-1 rounded-md ${dropTarget === "root" && id === "playlists" ? "bg-signal/20" : ""}`} {...dropProps}>
      <button type="button" onClick={() => toggleSection(id)} aria-expanded={!collapsedSections.has(id)}
        className="flex-1 flex items-center gap-1 text-left text-[11px] font-semibold text-ink-4 hover:text-ink-2 cursor-pointer">
        <Chevron open={!collapsedSections.has(id)} />{label}
      </button>
      {actions}
    </div>
  );

  const iconBtn = (label: string, glyph: React.ReactNode, onClick: () => void) => (
    <button type="button" onClick={onClick} title={label} aria-label={label}
      className="w-5 h-5 flex items-center justify-center rounded text-ink-4 hover:text-ink hover:bg-line text-xs cursor-pointer transition-colors">
      {glyph}
    </button>
  );

  const visibleSets = showAllSets ? setSources : setSources.slice(0, 15);

  return (
    <aside aria-label="Library sources and playlists" className="w-60 flex-shrink-0 border-r border-line bg-panel overflow-y-auto px-2 pb-4">
      {/* Library */}
      {sectionHeader("library", "Library")}
      {!collapsedSections.has("library") && (
        <div
          onClick={() => onSelectView({ kind: "all" })}
          role="button"
          aria-label="All tracks"
          aria-current={view.kind === "all" ? "true" : undefined}
          className={`${itemBase} ${view.kind === "all" ? "bg-signal/15 text-ink" : "text-ink-2 hover:bg-raised"}`}
        >
          <span className={view.kind === "all" ? "text-signal" : "text-ink-5"}><LibraryIcon /></span>
          <span className="flex-1">All tracks</span>
          <span className="text-[10px] text-ink-4 tabular-nums">{libraryCount}</span>
        </div>
      )}

      {/* Playlists */}
      {sectionHeader(
        "playlists",
        "Playlists",
        <>
          {iconBtn("New folder", <FolderIcon />, () => newFolder())}
          {onEditSmart && iconBtn("New smart playlist", <SmartIcon />, () => onEditSmart(null))}
          {iconBtn("New playlist", <PlusIcon />, () => newPlaylist())}
        </>,
        {
          onDragOver: e => acceptsDrop(e, "root", [DRAG_PLAYLIST, DRAG_FOLDER]),
          onDragLeave: () => setDropTarget(t => (t === "root" ? null : t)),
          onDrop: e => dropOnFolder(e, undefined),
        },
      )}
      {!collapsedSections.has("playlists") && lib.playlists.length > 5 && (
        <div className="px-1 pb-1">
          <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Find playlist…" aria-label="Find playlist"
            className="w-full bg-well border border-line rounded-md px-2 py-1 text-[11px] text-ink placeholder-ink-5 focus:outline-none focus:border-signal" />
        </div>
      )}
      {!collapsedSections.has("playlists") && filter.trim() !== "" && (
        <div className="flex flex-col">
          {filtered.map(e => e.kind === "folder" ? (
            <div key={`f-${e.id}`} className="text-[10px] text-ink-4 truncate py-0.5" style={{ paddingLeft: 8 + e.depth * 12 }}>{e.name}</div>
          ) : renderPlaylist(lib.playlists.find(p => p.id === e.id)!, e.depth))}
          {filtered.length === 0 && <p className="px-2 text-[10px] text-ink-5">No playlist matches “{filter}”</p>}
        </div>
      )}
      {!collapsedSections.has("playlists") && filter.trim() === "" && (
        <div className="flex flex-col">
          {tree.folders.map(n => renderFolder(n, 0))}
          {tree.playlists.map(p => renderPlaylist(p, 0))}
          {lib.playlists.length === 0 && lib.folders.length === 0 && (
            <button type="button" onClick={() => newPlaylist()}
              className="mx-2 mt-1 text-left text-[11px] text-ink-4 hover:text-signal-soft cursor-pointer">
              + Create your first playlist
            </button>
          )}
          {playlists.saveError && <p className="px-2 pt-1 text-[10px] text-bad" role="alert">{playlists.saveError}</p>}
        </div>
      )}

      {/* Sources (read-only) */}
      {sectionHeader("apple", "Apple Music", <>
        {onPushToAppleMusic && lib.playlists.length > 0 && iconBtn("Export all playlists to Apple Music", <UploadIcon />, () => onPushToAppleMusic("all", `Export all ${lib.playlists.length} playlists to Apple Music`))}
        {onImportApple && iconBtn("Import from Apple Music", <DownloadIcon />, onImportApple)}
      </>)}
      {!collapsedSections.has("apple") && (
        appleSources.length > 0
          ? (() => {
              // Music folders: collapsed by default (big libraries have hundreds of playlists);
              // the folder holding the open playlist stays expanded
              const loose = appleSources.filter(s => !s.group);
              const groups = [...new Set(appleSources.map(s => s.group).filter((g): g is string => !!g))].sort((a, b) => a.localeCompare(b));
              return (
                <>
                  {loose.map(renderSource)}
                  {groups.map(g => {
                    const items = appleSources.filter(s => s.group === g);
                    const open = openAppleGroups.has(g) || items.some(s => sameView(view, s.view));
                    const trackTotal = items.reduce((n, s) => n + s.count, 0);
                    return (
                      <div key={`apple-group-${g}`}>
                        <button type="button" onClick={() => toggleAppleGroup(g)} aria-expanded={open} aria-label={`Apple Music folder ${g}`}
                          className={`${itemBase} text-ink-3 hover:bg-raised`}>
                          <span className="text-ink-5"><Chevron open={open} /></span>
                          <span className="text-ink-5"><FolderIcon /></span>
                          <span className="flex-1 min-w-0 truncate text-left">{g}</span>
                          <span className="text-[10px] text-ink-4 tabular-nums" title={`${trackTotal} tracks in ${items.length} playlist${items.length === 1 ? "" : "s"}`}>{trackTotal}</span>
                        </button>
                        {open && <div className="pl-4">{items.map(renderSource)}</div>}
                      </div>
                    );
                  })}
                </>
              );
            })()
          : <p className="px-2 text-[10px] text-ink-5">No playlists imported</p>
      )}

      {sectionHeader("spotify", "Spotify")}
      {!collapsedSections.has("spotify") && (
        <>
          {onImportSpotify && (
            <div
              onClick={onImportSpotify}
              role="button"
              aria-label="Import a Spotify playlist"
              title="Import a Spotify playlist and match it to your library"
              aria-current={view.kind === "imports" ? "true" : undefined}
              className={`${itemBase} ${view.kind === "imports" ? "bg-signal/15 text-ink" : "text-ink-3 hover:bg-raised"}`}
            >
              <span className={view.kind === "imports" ? "text-signal" : "text-ink-5"}><PlusIcon /></span>
              <span className="flex-1">Import a playlist…</span>
            </div>
          )}
          {spotifySources.length > 0
            ? spotifySources.map(renderSource)
            : !onImportSpotify && <p className="px-2 text-[10px] text-ink-5">No playlists imported</p>}
        </>
      )}

      {sectionHeader("sets", "Sets")}
      {!collapsedSections.has("sets") && (
        <>
          {setSources.length > 0
            ? visibleSets.map(renderSource)
            : <p className="px-2 text-[10px] text-ink-5">No saved sets</p>}
          {setSources.length > 15 && (
            <button type="button" onClick={() => setShowAllSets(s => !s)} className="px-2 pt-0.5 text-[10px] text-ink-4 hover:text-signal-soft cursor-pointer">
              {showAllSets ? "Show fewer" : `Show all ${setSources.length}`}
            </button>
          )}
        </>
      )}

      {menu && (
        <SidebarMenu menu={menu} folders={lib.folders} onClose={() => setMenu(null)}>
          {folders => {
            const close = (fn: () => void) => () => { fn(); setMenu(null); };
            const t = menu.target;
            if (t.kind === "playlist") {
              const p = t.playlist;
              return (
                <>
                  {onGenerateSet && <MenuItem label="Generate Set from Playlist" onClick={close(() => onGenerateSet({ kind: "playlist", id: p.id }))} />}
                  {onGenerateSet && <MenuSep />}
                  {p.smart && onEditSmart && <MenuItem label="Edit Rules…" onClick={close(() => onEditSmart(p))} />}
                  <MenuItem label="Rename" onClick={close(() => setRenaming({ kind: "playlist", id: p.id }))} />
                  <MenuItem label="Duplicate" onClick={close(() => playlists.duplicatePlaylist(p.id))} />
                  {p.smart && onFreezeSmart && <MenuItem label="Convert to Regular Playlist" onClick={close(() => onFreezeSmart(p))} />}
                  {onPushToAppleMusic && <MenuItem label={p.appleMusicId ? "Update in Apple Music" : "Push to Apple Music"} onClick={close(() => onPushToAppleMusic([p.id], `Push “${p.name}” to Apple Music`))} />}
                  {onExportPlaylist && <MenuItem label="Export as M3U" onClick={close(() => onExportPlaylist(p, "M3U"))} />}
                  {onExportPlaylist && <MenuItem label="Export as Rekordbox XML" onClick={close(() => onExportPlaylist(p, "XML"))} />}
                  <MenuSep />
                  <MenuLabel text="Move to" />
                  {p.folderId && <MenuItem label="Top level" onClick={close(() => playlists.movePlaylistToFolder(p.id, undefined))} />}
                  {folders.filter(f => f.id !== p.folderId).map(f => (
                    <MenuItem key={f.id} label={f.name} onClick={close(() => playlists.movePlaylistToFolder(p.id, f.id))} />
                  ))}
                  <MenuSep />
                  <MenuItem label="Delete playlist" danger onClick={close(() => {
                    playlists.deletePlaylist(p.id);   // undoable from the notice
                    if (view.kind === "playlist" && view.id === p.id) onSelectView({ kind: "all" });
                  })} />
                </>
              );
            }
            if (t.kind === "folder") {
              const f = t.folder;
              return (
                <>
                  <MenuItem label="New playlist here" onClick={close(() => newPlaylist(f.id))} />
                  {onEditSmart && <MenuItem label="New smart playlist here" onClick={close(() => onEditSmart(null, f.id))} />}
                  <MenuItem label="New folder here" onClick={close(() => newFolder(f.id))} />
                  <MenuItem label="Rename" onClick={close(() => setRenaming({ kind: "folder", id: f.id }))} />
                  {onPushToAppleMusic && playlistsInFolder(lib, f.id).length > 0 && (
                    <MenuItem label="Push folder to Apple Music" onClick={close(() => onPushToAppleMusic(playlistsInFolder(lib, f.id), `Push folder “${f.name}” to Apple Music`))} />
                  )}
                  <MenuSep />
                  <MenuItem label="Delete folder (keeps playlists)" danger onClick={close(() => playlists.deleteFolder(f.id))} />
                </>
              );
            }
            return (
              <>
                {onGenerateSet && t.source.view.kind !== "set" && (
                  <MenuItem label="Generate Set from Playlist" onClick={close(() => onGenerateSet(t.source.view))} />
                )}
                <MenuItem label="Save as playlist" onClick={close(() => onSaveAsPlaylist(t.source))} />
              </>
            );
          }}
        </SidebarMenu>
      )}
    </aside>
  );
}
