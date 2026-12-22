/** Total play time for a list header: "48 min", "3 h 12 min", "452 h". Pure. */
export function formatTotalDuration(seconds: number): string {
  const mins = Math.round(Math.max(0, seconds) / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  // Past a day of music the minutes are noise
  return h >= 24 || m === 0 ? `${h} h` : `${h} h ${m} min`;
}
