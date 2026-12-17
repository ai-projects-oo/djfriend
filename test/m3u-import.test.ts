import { describe, it, expect } from "vitest";
import { parsePlaylistText, resolveEntryPath } from "../app/lib/m3uImport";

describe("resolveEntryPath", () => {
  it("keeps absolute POSIX and Windows paths", () => {
    expect(resolveEntryPath("/Music/a.mp3")).toBe("/Music/a.mp3");
    expect(resolveEntryPath("C:\\Music\\a.mp3")).toBe("C:\\Music\\a.mp3");
    expect(resolveEntryPath("\\\\nas\\a.mp3")).toBe("\\\\nas\\a.mp3");
  });
  it("decodes file:// URLs", () => {
    expect(resolveEntryPath("file:///Users/me/My%20Music/A%20%26%20B.mp3")).toBe("/Users/me/My Music/A & B.mp3");
    expect(resolveEntryPath("file://localhost/Music/a.mp3")).toBe("/Music/a.mp3");
    expect(resolveEntryPath("file:///C:/Music/a.mp3")).toBe("C:/Music/a.mp3");
    expect(resolveEntryPath("file:///bad%E0%A4%A.mp3")).toBe("/bad%E0%A4%A.mp3");
  });
  it("resolves relative paths against the playlist folder", () => {
    expect(resolveEntryPath("tracks/a.mp3", "/Users/me/Playlists/set.m3u")).toBe("/Users/me/Playlists/tracks/a.mp3");
    expect(resolveEntryPath("../Music/./a.mp3", "/Users/me/Playlists/set.m3u")).toBe("/Users/me/Music/a.mp3");
    expect(resolveEntryPath("..\\Music\\a.mp3", "/Users/me/Playlists/set.m3u")).toBe("/Users/me/Music/a.mp3");
  });
  it("returns null for relative paths without a base, streams and blanks", () => {
    expect(resolveEntryPath("a.mp3")).toBeNull();
    expect(resolveEntryPath("a.mp3", "set.m3u")).toBeNull();
    expect(resolveEntryPath("https://radio.example/stream")).toBeNull();
    expect(resolveEntryPath("   ")).toBeNull();
  });
});

describe("parsePlaylistText", () => {
  it("parses extended M3U with BOM, CRLF, relative paths and EXTINF metadata", () => {
    const text = "\uFEFF#EXTM3U\r\n#EXTINF:300,Artist A - Title A\r\nA.mp3\r\n#EXTINF:200,Only Title\r\nsub/B.flac\r\n";
    expect(parsePlaylistText(text, "/m/set.m3u8")).toEqual({
      paths: ["/m/A.mp3", "/m/sub/B.flac"],
      tracks: [{ artist: "Artist A", title: "Title A" }, { artist: "", title: "Only Title" }],
    });
  });
  it("de-duplicates paths and derives artist/title from file names", () => {
    const out = parsePlaylistText("/x/Foo - Bar.mp3\n/x/Foo - Bar.mp3\n# comment\n\n", undefined);
    expect(out.paths).toEqual(["/x/Foo - Bar.mp3"]);
    expect(out.tracks[0]).toEqual({ artist: "Foo", title: "Bar" });
  });
  it("treats plain text lines as artist - title with no paths", () => {
    const out = parsePlaylistText("Daft Punk - Da Funk\nAerodynamic", "/m/list.txt");
    expect(out.paths).toEqual([]);
    expect(out.tracks).toEqual([{ artist: "Daft Punk", title: "Da Funk" }, { artist: "", title: "Aerodynamic" }]);
  });
  it("parses Apple Music text exports including Location", () => {
    const text = "Name\tArtist\tLocation\nOne\tA\t/Music/one.m4a\nTwo\t\t\n\t\t\n";
    expect(parsePlaylistText(text)).toEqual({
      paths: ["/Music/one.m4a"],
      tracks: [{ artist: "A", title: "One" }, { artist: "", title: "Two" }],
    });
  });
  it("Apple Music export without Artist/Location columns", () => {
    expect(parsePlaylistText("Name\tTime\nSong\t3:00")).toEqual({ paths: [], tracks: [{ artist: "", title: "Song" }] });
  });
  it("returns empty for empty input", () => {
    expect(parsePlaylistText("")).toEqual({ paths: [], tracks: [] });
  });
});
