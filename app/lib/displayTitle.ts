/**
 * Many DJ libraries bake key and energy into the title ("11A - 7 - Bye Bye Bye", "8A - Track",
 * "5 - 8A - Track"). Lists show those as separate columns, so the prefix is hidden for display.
 * Display only — the stored title, edits and exports keep the full text. Pure.
 */
const PREFIX = /^\s*(?:(?:\d{1,2}[AB]|\d{1,2})\s*[-–—|]\s*){1,2}(?=\S)/i;

export function displayTitle(title: string): string {
  if (!title) return title;
  const m = title.match(PREFIX);
  if (!m) return title;
  // Must contain a Camelot key — a bare "7 - Title" alone is probably part of the real title
  if (!/\d{1,2}[AB]/i.test(m[0])) return title;
  const rest = title.slice(m[0].length).trim();
  return rest || title;
}
