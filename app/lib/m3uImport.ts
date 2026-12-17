// Pure parsing for "Import M3U / TXT": turns playlist file text into audio file paths (desktop)
// and artist/title pairs (fallback when no paths resolve, and the web build).

export interface PlaylistMetaTrack { artist: string; title: string }

export interface ParsedPlaylist {
  /** Absolute file paths, in playlist order, de-duplicated. */
  paths: string[];
  /** Artist/title pairs for Spotify matching. */
  tracks: PlaylistMetaTrack[];
}

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus|alac|wma)$/i;

function splitArtistTitle(s: string): PlaylistMetaTrack {
  const i = s.indexOf(" - ");
  return i !== -1 ? { artist: s.slice(0, i).trim(), title: s.slice(i + 3).trim() } : { artist: "", title: s.trim() };
}

function dirOf(p: string): string {
  const i = p.replace(/\\/g, "/").lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : "";
}

/** Join and normalise POSIX-style ("." / ".." segments). */
function joinPath(dir: string, rel: string): string {
  const out: string[] = [];
  for (const seg of `${dir}/${rel}`.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop(); else out.push(seg);
  }
  return `/${out.join("/")}`;
}

/**
 * Resolve one playlist line to an absolute path, or null.
 * Handles absolute POSIX/Windows paths, file:// URLs (percent-encoded) and paths relative to the playlist file.
 */
export function resolveEntryPath(line: string, playlistPath?: string): string | null {
  let p = line.trim();
  if (!p) return null;
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\/(localhost)?/i, "");
    try { p = decodeURIComponent(p); } catch { /* keep as-is */ }
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); // file:///C:/… → C:/…
    return p;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return null;         // http(s) streams etc.
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\")) return p;
  const dir = playlistPath ? dirOf(playlistPath) : "";
  if (!dir.startsWith("/")) return null;                       // relative path but no POSIX base to resolve against
  return joinPath(dir, p.replace(/\\/g, "/"));
}

export function parsePlaylistText(text: string, playlistPath?: string): ParsedPlaylist {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const paths: string[] = [];
  const tracks: PlaylistMetaTrack[] = [];
  const seen = new Set<string>();

  // Apple Music "Export Playlist" text: tab-separated, header starts with "Name"
  const header = lines[0] ?? "";
  if (header.includes("\t") && header.split("\t")[0].trim() === "Name") {
    const cols = header.split("\t").map(h => h.trim());
    const nameIdx = cols.indexOf("Name"), artistIdx = cols.indexOf("Artist"), locIdx = cols.indexOf("Location");
    for (const row of lines.slice(1)) {
      const c = row.split("\t");
      const title = c[nameIdx]?.trim() ?? "";
      if (!title) continue;
      tracks.push({ artist: artistIdx >= 0 ? (c[artistIdx]?.trim() ?? "") : "", title });
      const loc = locIdx >= 0 ? resolveEntryPath(c[locIdx] ?? "", playlistPath) : null;
      if (loc && !seen.has(loc)) { seen.add(loc); paths.push(loc); }
    }
    return { paths, tracks };
  }

  let pendingMeta: PlaylistMetaTrack | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) { pendingMeta = splitArtistTitle(line.replace(/^#EXTINF:[^,]*,/, "")); continue; }
    if (line.startsWith("#")) continue;
    const resolved = resolveEntryPath(line, playlistPath);
    if (resolved && AUDIO_EXT.test(resolved)) {
      if (!seen.has(resolved)) { seen.add(resolved); paths.push(resolved); }
    }
    if (pendingMeta) tracks.push(pendingMeta);
    else {
      const base = (line.replace(/\\/g, "/").split("/").pop() ?? line).replace(AUDIO_EXT, "").trim();
      if (base) tracks.push(splitArtistTitle(base));
    }
    pendingMeta = null;
  }
  return { paths, tracks };
}
