import type { CSSProperties } from 'react';

// Colors are stored as tokens and resolved through CSS variables (see styles/tokens.css), so each
// one has a light and a dark step. The categorical order is fixed and validated for color
// vision deficiency; the status and priority tokens are kept apart from it.

export const CATEGORICAL = ['blue', 'orange', 'aqua', 'yellow', 'magenta', 'green', 'violet', 'red'] as const;
export const STATUS_COLORS = ['good', 'warning', 'serious', 'critical'] as const;
export const PRIORITY_COLORS = ['p1', 'p2', 'p3', 'p4'] as const;

export const IDENTITY_COLORS: readonly string[] = [...CATEGORICAL, 'gray'];
export const LABEL_COLORS: readonly string[] = [...STATUS_COLORS, 'gray', ...PRIORITY_COLORS, ...CATEGORICAL];

const NAMES: Record<string, string> = {
  blue: 'Blue',
  orange: 'Orange',
  aqua: 'Aqua',
  yellow: 'Yellow',
  magenta: 'Magenta',
  green: 'Green',
  violet: 'Violet',
  red: 'Red',
  gray: 'Gray',
  good: 'Status green',
  warning: 'Status amber',
  serious: 'Status orange',
  critical: 'Status red',
  p1: 'Petrol, faintest',
  p2: 'Petrol, faint',
  p3: 'Petrol, strong',
  p4: 'Petrol, strongest',
};

const TOKENS = new Set(Object.keys(NAMES));

export const fillOf = (color: string) => (TOKENS.has(color) ? `var(--c-${color})` : color);
export const inkOf = (color: string) => (TOKENS.has(color) ? `var(--c-${color}-ink)` : inkForHex(color));
export const colorName = (color: string) => NAMES[color] ?? color;

/**
 * The style for anything drawn in a label's color: --tone is the solid color and --tone-ink the text
 * color on top of it. The stylesheet decides how much of the color shows (see styles/labels.css).
 */
export const toneOf = (color: string) => ({ '--tone': fillOf(color), '--tone-ink': inkOf(color) }) as CSSProperties;

export function categoricalAt(index: number): string {
  return CATEGORICAL[((index % CATEGORICAL.length) + CATEGORICAL.length) % CATEGORICAL.length];
}

/** White or near-black text, whichever contrasts more with a custom hex fill. */
function inkForHex(color: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (lum + 0.05) / 0.0533 > 1.05 / (lum + 0.05) ? '#0b0b0b' : '#ffffff';
}
