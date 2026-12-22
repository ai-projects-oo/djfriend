/**
 * Saved column choices. Sprint 63 hid the guessed tag columns (Vibe / Mood / Vocals — derived from
 * BPM, key and energy, not analysed) by default; a one-time migration removes them from choices
 * saved before then. Pure: callers pass the stored JSON and persist the result themselves.
 */
export const GUESSED_TAG_COLUMNS = ['vibeTags', 'moodTags', 'vocalType'] as const;

/** Parses saved columns; when `migrated` is false, drops the guessed tag columns once. */
export function parseSavedColumns<T extends string>(raw: string | null, defaults: T[], migrated: boolean): T[] {
  let cols: T[] = defaults;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) cols = parsed.filter((c): c is T => typeof c === 'string');
    } catch { /* corrupt — use defaults */ }
  }
  return migrated ? cols : cols.filter(c => !(GUESSED_TAG_COLUMNS as readonly string[]).includes(c));
}
