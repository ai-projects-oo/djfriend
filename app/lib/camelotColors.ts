/**
 * Camelot wheel color map — hue follows the wheel (neighbouring keys get neighbouring hues),
 * muted to sit on the warm graphite UI. Minor (A) darker, major (B) lighter.
 * 12 positions × 2 modes (A = minor, B = major).
 * Returns a hex color string for a given Camelot notation (e.g. "8B", "4A").
 */
const CAMELOT_COLOR_MAP: Record<string, string> = {
  '1A':  '#69bf86',
  '1B':  '#88d3a1',
  '2A':  '#69bfbc',
  '2B':  '#88d3d0',
  '3A':  '#6997bf',
  '3B':  '#88b0d3',
  '4A':  '#696cbf',
  '4B':  '#888ad3',
  '5A':  '#9769bf',
  '5B':  '#b088d3',
  '6A':  '#bf699f',
  '6B':  '#d388b7',
  '7A':  '#bf6c69',
  '7B':  '#d38a88',
  '8A':  '#bf8e69',
  '8B':  '#d3a888',
  '9A':  '#bfa869',
  '9B':  '#d3bf88',
  '10A': '#a2bf69',
  '10B': '#bad388',
  '11A': '#6cbf69',
  '11B': '#8ad388',
  '12A': '#69bf9c',
  '12B': '#88d3b5',
};

const FALLBACK_COLOR = '#958d80';

/**
 * Returns the standard Camelot wheel hex color for a given Camelot notation.
 * Accepts values like "8B", "4A", "11B". Case-insensitive.
 * Returns a neutral gray (#958d80) for unknown or empty values.
 */
export function camelotColor(camelot: string): string {
  if (!camelot) return FALLBACK_COLOR;
  const key = camelot.trim().toUpperCase();
  return CAMELOT_COLOR_MAP[key] ?? FALLBACK_COLOR;
}
