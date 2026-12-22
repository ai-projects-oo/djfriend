/**
 * DJFriend Design Tokens — JS mirror of the @theme tokens in app/index.css.
 *
 * Prefer Tailwind utilities (bg-panel, text-ink-3) or var(--color-*) in style props.
 * USE THIS FILE only where a CSS variable can't be used:
 *   - canvas drawing (fillStyle / strokeStyle)
 *   - SVG presentation attributes (stroke={palette.signal})
 *   - computed colors: energyColor(), tagChip()
 *
 * If you change a color, change it in index.css AND here.
 */

export const palette = {
  well:     '#100f0e',
  deck:     '#191816',
  panel:    '#201f1c',
  raised:   '#292724',
  'raised-2': '#33312d',

  line:     '#312e2a',
  'line-2': '#46423c',

  ink:     '#f2ece1',
  'ink-2': '#dbd4c7',
  'ink-3': '#c3bbad',
  'ink-4': '#aca395',
  'ink-5': '#958d80',
  'ink-6': '#6d665c',

  signal:          '#ffa21f',
  'signal-strong': '#e58a06',
  'signal-soft':   '#ffc266',
  'on-signal':     '#1d1404',

  good:          '#5bcf7f',
  'good-strong': '#3fae62',
  'good-soft':   '#9ae6b0',
  'good-deep':   '#1f5133',
  warn:          '#f0cf45',
  'warn-soft':   '#f7e08a',
  'warn-deep':   '#5e4b0c',
  hot:           '#f5813d',
  fresh:         '#a6d25a',
  bad:           '#f0555a',
  'bad-soft':    '#f79a9c',
  'bad-deep':    '#7a2326',
  info:          '#6cb4ea',
  'info-soft':   '#a8d3f5',
  'info-deep':   '#1f4f7a',

  spotify:      '#1db954',
  'spotify-hi': '#1ed760',
} as const;

export type PaletteToken = keyof typeof palette;

export const theme = {
  text: {
    primary: palette.ink,
  },

  /** Semantic tag chip colors, keyed by tag category */
  tag: {
    vibe:  { bg: '#ffa21f1f', text: '#ffc266' },
    mood:  { bg: '#6cb4ea1f', text: '#a8d3f5' },
    venue: { bg: '#5bcf7f1f', text: '#9ae6b0' },
    time:  { bg: '#f0cf451f', text: '#f7e08a' },
    vocal: { bg: '#e48fd21f', text: '#efb6e3' },
  },
} as const;

/**
 * Smooth green → yellow → red gradient for energy values (0–1).
 * Matches the CSS variable --dj-energy-saturation / --dj-energy-lightness.
 */
export function energyColor(energy: number): string {
  const hue = Math.round((1 - Math.max(0, Math.min(1, energy))) * 120);
  return `hsl(${hue}, 72%, 52%)`;
}
