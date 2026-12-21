import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { palette, energyColor } from '../app/lib/theme';

const css = readFileSync(join(__dirname, '../app/index.css'), 'utf8');
const themeBlock = css.slice(css.indexOf('@theme {'), css.indexOf('}', css.indexOf('@theme {')));
const cssColors = Object.fromEntries(
  [...themeBlock.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2].toLowerCase()]),
);

describe('design tokens', () => {
  it('palette (JS) mirrors every --color-* token in index.css', () => {
    expect(Object.keys(palette).sort()).toEqual(Object.keys(cssColors).sort());
    for (const [name, hex] of Object.entries(palette)) {
      expect(hex.toLowerCase(), name).toBe(cssColors[name]);
    }
  });

  it('dimmest readable ink passes WCAG AA (4.5:1) on panel', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    expect(ratio(palette['ink-5'], palette.panel)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(palette['on-signal'], palette.signal)).toBeGreaterThanOrEqual(4.5);
  });

  it('energyColor runs green → red and clamps out-of-range input', () => {
    expect(energyColor(0)).toBe('hsl(120, 72%, 52%)');
    expect(energyColor(1)).toBe('hsl(0, 72%, 52%)');
    expect(energyColor(-1)).toBe(energyColor(0));
    expect(energyColor(2)).toBe(energyColor(1));
  });
});
