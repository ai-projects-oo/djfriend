/** Total play time for a list header: "48 min", "3 h 12 min", "452 h". Pure. */
export function formatTotalDuration(seconds: number): string {
  const mins = Math.round(Math.max(0, seconds) / 60);
  if (mins < 60) return `${mins} min`;
  // Past a day of music the minutes are noise — round to the nearest hour
  if (mins >= 24 * 60) return `${Math.round(mins / 60)} h`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
