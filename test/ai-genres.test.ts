import { describe, it, expect } from "vitest";
import type { Song } from "../app/types";
import { buildAiGenreMessages, chunkTracks, dedupeGenres, mergeAiGenres, parseAiGenreReply, AI_GENRE_MAX_PER_TRACK } from "../app/lib/aiGenres";

const song = (over: Partial<Song> = {}): Song => ({
  file: "a.mp3", title: "Track", artist: "Artist", bpm: 126, key: "A minor", camelot: "8A",
  energy: 0.7, genres: [], ...over,
} as Song);

describe("chunkTracks", () => {
  it("splits into batches and handles empty input", () => {
    expect(chunkTracks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkTracks([], 2)).toEqual([]);
  });
});

describe("buildAiGenreMessages", () => {
  it("numbers tracks and includes known metadata", () => {
    const [sys, user] = buildAiGenreMessages([
      song({ artist: "A", title: "One", year: 1999, genres: ["House"] }),
      song({ artist: "", title: "", file: "x.mp3", bpm: 0 }),
    ]);
    expect(sys.role).toBe("system");
    expect(sys.content).toContain("Tech House");
    expect(user.content).toContain("1. A — One · year 1999 · 126 BPM · tagged: House");
    expect(user.content).toContain("2. Unknown artist — x.mp3");
    expect(user.content).not.toContain("0 BPM");
  });
});

describe("parseAiGenreReply", () => {
  it("parses fenced JSON, trims, dedupes and caps genres", () => {
    const raw = '```json\n{"tracks":[{"n":1,"genres":[" Techno ","techno","Acid","Hard Techno","Industrial"]},{"n":2,"genres":[]}]}\n```';
    const out = parseAiGenreReply(raw, 2);
    expect(out.get(0)).toEqual(["Techno", "Acid", "Hard Techno"].slice(0, AI_GENRE_MAX_PER_TRACK));
    expect(out.has(1)).toBe(false);
  });
  it("skips out-of-range, non-integer and malformed entries", () => {
    const raw = JSON.stringify({ tracks: [{ n: 0, genres: ["A"] }, { n: 3, genres: ["B"] }, { n: 1.5, genres: ["C"] }, { n: 2, genres: "House" }, { n: 1, genres: [5, "", "x".repeat(41), "Deep House"] }] });
    expect([...parseAiGenreReply(raw, 2)]).toEqual([[0, ["Deep House"]]]);
  });
  it("returns empty on invalid JSON or missing tracks", () => {
    expect(parseAiGenreReply("not json", 3).size).toBe(0);
    expect(parseAiGenreReply('{"foo":1}', 3).size).toBe(0);
    expect(parseAiGenreReply("null", 3).size).toBe(0);
  });
});

describe("mergeAiGenres", () => {
  it("adds without duplicating (case-insensitive)", () => {
    expect(mergeAiGenres(["House"], ["house", "Deep House"], "add")).toEqual(["House", "Deep House"]);
  });
  it("replaces", () => {
    expect(mergeAiGenres(["Pop"], ["Nu Disco", "nu disco"], "replace")).toEqual(["Nu Disco"]);
  });
  it("returns null when nothing changes or nothing suggested", () => {
    expect(mergeAiGenres(["House"], ["house"], "add")).toBeNull();
    expect(mergeAiGenres(["House"], ["House"], "replace")).toBeNull();
    expect(mergeAiGenres(["House"], [], "replace")).toBeNull();
  });
  it("dedupeGenres keeps first spelling", () => {
    expect(dedupeGenres(["Techno", "TECHNO", "Acid"])).toEqual(["Techno", "Acid"]);
  });
});
