// WCAG contrast over every theme preset, light and dark (feedback: contrast
// should be tested, not eyeballed). The colours are read from the tokens the
// page really uses (styles/globals.css: `:root`, `.dark`,
// `:root[data-il-theme=…]`, `:root.dark[data-il-theme=…]`, resolved with the
// same specificity order as the browser), so the test follows any token edit.
//
// Pairs checked (AA body text, ≥ 4.5:1):
//   - primary-foreground on primary (buttons, active pills), per theme
//   - primary-foreground on primary-solid (own bubbles, Beskeder buttons), per theme
//   - danger soft: text-destructive on bg-destructive/10 over the page, per theme
//   - changed / cancelled soft badges (forside schedule panel), light + dark
//   - changed / cancelled schedule-brick badges, light + dark
//   - warning and error message boxes (danger), light + dark
// There are no shared success tokens yet (success colours are per-component
// arbitrary values), so there is nothing theme-level to check for success.
//
// KNOWN_LOW_CONTRAST lists today's failures with their measured ratio. They
// live in globals.css, which another work package owns this round, so they
// are recorded instead of fixed here. The test fails when a new pair drops
// below 4.5, when a listed pair gets worse, and when a listed pair is fixed
// (remove it from the list then). The suggested fixes keep hue and chroma and
// only move lightness; see the failure message or run
// `BL_CONTRAST_REPORT=1 bun test lib/theme-contrast.test.ts`.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { nudgeLightness, oklchContrast, parseOklch } from './color-contrast';
import { THEME_PRESETS } from './theme-presets';

const MIN_RATIO = 4.5;
const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8');

type Tokens = Record<string, string>;
type Mode = 'light' | 'dark';

/** Declarations of every top-level rule whose selector is exactly `selector`, in source order. */
function tokensFor(selector: string): Tokens {
  const out: Tokens = {};
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g');
  for (const match of css.matchAll(re)) {
    for (const decl of match[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[decl[1]] = decl[2].trim();
  }
  return out;
}

/** Resolve the page's tokens for a theme + mode, in specificity order. */
function resolveTheme(themeId: string, mode: Mode): Tokens {
  const layers: Tokens[] = [tokensFor(':root')];
  if (mode === 'dark') layers.push(tokensFor('.dark'));
  if (themeId !== 'default') {
    layers.push(tokensFor(`:root[data-il-theme="${themeId}"]`));
    if (mode === 'dark') layers.push(tokensFor(`:root.dark[data-il-theme="${themeId}"]`));
  }
  const merged: Tokens = Object.assign({}, ...layers);
  // Follow var(--x) references (e.g. --lectio-dark-bg: var(--card)).
  for (const [key, value] of Object.entries(merged)) {
    const ref = value.match(/^var\((--[\w-]+)\)$/);
    if (ref && merged[ref[1]]) merged[key] = merged[ref[1]];
  }
  return merged;
}

/**
 * background/color of every (possibly nested) rule whose selector, or one
 * line of a selector list, is exactly `selector`; later rules win.
 */
function declaredColors(selector: string): { background?: string; color?: string } {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out: { background?: string; color?: string } = {};
  for (const match of css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'g'))) {
    const pick = (prop: string) =>
      match[1].match(new RegExp(`(?:^|[\\s;])${prop}\\s*:\\s*(oklch\\([^)]*\\))`))?.[1];
    out.background = pick('background') ?? pick('background-color') ?? out.background;
    out.color = pick('color') ?? out.color;
  }
  return out;
}

function ruleColors(selector: string): { background: string; color: string } {
  const { background, color } = declaredColors(selector);
  if (!background || !color) throw new Error(`No background/color for ${selector} in globals.css`);
  return { background, color };
}

/** Same rule, with the `.dark ` variant overriding what it sets. */
function ruleColorsDark(selector: string): { background: string; color: string } {
  const light = ruleColors(selector);
  const dark = declaredColors(`.dark ${selector}`);
  if (!dark.background && !dark.color) throw new Error(`No .dark ${selector} rule in globals.css`);
  return { background: dark.background ?? light.background, color: dark.color ?? light.color };
}

/** Tailwind's `bg-x/10`: the colour at 10 % alpha. */
function withAlpha(color: string, alpha: number): string {
  const parsed = parseOklch(color);
  if (!parsed) throw new Error(`Not an oklch colour: ${color}`);
  return `oklch(${parsed.l} ${parsed.c} ${parsed.h} / ${alpha})`;
}

interface Pair {
  id: string;
  fg: string;
  bg: string;
  /** Opaque colour under a translucent `bg`. */
  backdrop?: string;
  /** Which side a fix should move (the one the theme owns). */
  fix: 'bg' | 'fg';
}

function themePairs(themeId: string, mode: Mode): Pair[] {
  const tokens = resolveTheme(themeId, mode);
  const need = (name: string) => {
    const value = tokens[name];
    if (!value) throw new Error(`${themeId}/${mode}: ${name} is not defined`);
    return value;
  };
  return [
    {
      id: `${themeId}/${mode}: primary-foreground on primary`,
      fg: need('--primary-foreground'),
      bg: need('--primary'),
      fix: 'bg',
    },
    {
      // Own message bubbles and primary buttons (Beskeder) fill with --primary-solid.
      id: `${themeId}/${mode}: primary-foreground on primary-solid`,
      fg: need('--primary-foreground'),
      bg: need('--primary-solid'),
      fix: 'bg',
    },
    {
      id: `${themeId}/${mode}: danger soft (text-destructive on bg-destructive/10)`,
      fg: need('--destructive'),
      bg: withAlpha(need('--destructive'), 0.1),
      backdrop: need('--background'),
      fix: 'fg',
    },
  ];
}

function statusPairs(): Pair[] {
  const pairs: Pair[] = [];
  const add = (id: string, selector: string) => {
    for (const mode of ['light', 'dark'] as const) {
      const { background, color } = mode === 'light' ? ruleColors(selector) : ruleColorsDark(selector);
      pairs.push({ id: `${mode}: ${id}`, fg: color, bg: background, fix: 'fg' });
    }
  };
  add('changed soft badge (forside)', '#il-forside-schedule-panel .il-brick-changed-badge');
  add('cancelled soft badge (forside)', '#il-forside-schedule-panel .il-brick-cancelled-badge');
  add('changed badge (schedule brick)', '#il-original-content .il-brick-changed-badge');
  add('cancelled badge (schedule brick)', '#il-original-content .il-brick-cancelled-badge');
  add('warning message', '#il-original-content .ls-warning-message');
  add('danger/error message', '#il-original-content .ls-error-message');
  return pairs;
}

const THEME_IDS = ['default', ...THEME_PRESETS.map((p) => p.id).filter((id) => id !== 'default')];
const ALL_PAIRS: Pair[] = [
  ...THEME_IDS.flatMap((id) => [...themePairs(id, 'light'), ...themePairs(id, 'dark')]),
  ...statusPairs(),
];

const ratioOf = (pair: Pair) => oklchContrast(pair.fg, pair.bg, pair.backdrop);

/**
 * Below 4.5:1 today (measured 2026-12-19; a drop of more than 0.01 fails). Fixing these
 * needs globals.css token changes; see the suggestions printed by the report.
 * Dark "danger soft" needs its own text token: --destructive is also the
 * background of buttons with hard-coded white text, so it cannot simply get
 * lighter in dark mode.
 */
const KNOWN_LOW_CONTRAST: Record<string, number> = {
  'default/light: danger soft (text-destructive on bg-destructive/10)': 3.82,
  'default/dark: primary-foreground on primary': 3.12,
  'default/dark: danger soft (text-destructive on bg-destructive/10)': 3.36,
  'graphite/light: primary-foreground on primary': 3.3,
  'graphite/light: danger soft (text-destructive on bg-destructive/10)': 3.62,
  'graphite/dark: primary-foreground on primary': 2.31,
  'graphite/dark: danger soft (text-destructive on bg-destructive/10)': 3.57,
  'sand/light: danger soft (text-destructive on bg-destructive/10)': 3.8,
  'sand/dark: danger soft (text-destructive on bg-destructive/10)': 3.52,
  'forest/light: primary-foreground on primary': 3.34,
  'forest/light: danger soft (text-destructive on bg-destructive/10)': 3.78,
  'forest/dark: primary-foreground on primary': 2.41,
  'forest/dark: danger soft (text-destructive on bg-destructive/10)': 3.57,
  'pink/light: primary-foreground on primary': 3.86,
  'pink/light: danger soft (text-destructive on bg-destructive/10)': 3.79,
  'pink/dark: primary-foreground on primary': 2.64,
  'pink/dark: danger soft (text-destructive on bg-destructive/10)': 3.52,
  'ocean/light: primary-foreground on primary': 3.52,
  'ocean/light: danger soft (text-destructive on bg-destructive/10)': 3.8,
  'ocean/dark: primary-foreground on primary': 2.41,
  'ocean/dark: danger soft (text-destructive on bg-destructive/10)': 3.51,
  'copper/light: primary-foreground on primary': 3.19,
  'copper/light: danger soft (text-destructive on bg-destructive/10)': 3.81,
  'copper/dark: primary-foreground on primary': 2.23,
  'copper/dark: danger soft (text-destructive on bg-destructive/10)': 3.49,
  'iris/light: primary-foreground on primary': 3.78,
  'iris/light: danger soft (text-destructive on bg-destructive/10)': 3.79,
  'iris/dark: primary-foreground on primary': 2.5,
  'iris/dark: danger soft (text-destructive on bg-destructive/10)': 3.5,
  'light: cancelled badge (schedule brick)': 4.07,
};

function suggestion(pair: Pair): string {
  const target = MIN_RATIO + 0.05;
  if (pair.fix === 'bg') {
    const fgL = parseOklch(pair.fg)?.l ?? 1;
    const darker = nudgeLightness(pair.bg, pair.fg, target, fgL > 0.5 ? 'darker' : 'lighter');
    return darker ? `move the background to ${darker}` : 'no lightness of the background reaches 4.5:1';
  }
  const bgL = parseOklch(pair.bg)?.l ?? 1;
  const backdropL = pair.backdrop ? parseOklch(pair.backdrop)?.l ?? 1 : bgL;
  const direction = backdropL > 0.5 ? 'darker' : 'lighter';
  const parsed = parseOklch(pair.fg)!;
  for (let l = parsed.l; l >= 0 && l <= 1; l += direction === 'darker' ? -0.005 : 0.005) {
    const fg = `oklch(${l.toFixed(3)} ${parsed.c} ${parsed.h})`;
    if (oklchContrast(fg, pair.bg, pair.backdrop) >= target) return `move the text to ${fg}`;
  }
  return 'no lightness of the text reaches 4.5:1';
}

describe('theme tokens resolve', () => {
  test('every preset in theme-presets.ts has light and dark tokens in globals.css', () => {
    for (const preset of THEME_PRESETS) {
      if (preset.id === 'default') continue;
      expect(css.includes(`:root[data-il-theme="${preset.id}"]`)).toBe(true);
      expect(css.includes(`:root.dark[data-il-theme="${preset.id}"]`)).toBe(true);
    }
  });

  test("the picker swatch's primary is the primary the page really uses", () => {
    for (const preset of THEME_PRESETS) {
      for (const mode of ['light', 'dark'] as const) {
        expect([preset.id, mode, preset.colors[mode].primary]).toEqual([
          preset.id,
          mode,
          resolveTheme(preset.id, mode)['--primary'],
        ]);
      }
    }
  });
});

describe('WCAG contrast (≥ 4.5:1) over all presets, light and dark', () => {
  if (process.env.BL_CONTRAST_REPORT) {
    for (const pair of ALL_PAIRS) {
      const ratio = ratioOf(pair);
      console.log(`${ratio.toFixed(2).padStart(5)}  ${ratio < MIN_RATIO ? 'FAIL' : 'ok  '}  ${pair.id}${ratio < MIN_RATIO ? `  -> ${suggestion(pair)}` : ''}`);
    }
  }

  for (const pair of ALL_PAIRS) test(pair.id, () => {
    const ratio = ratioOf(pair);
    const known = KNOWN_LOW_CONTRAST[pair.id];
    if (known === undefined) {
      if (ratio < MIN_RATIO) {
        throw new Error(`${pair.id}: ${ratio.toFixed(2)}:1 is below ${MIN_RATIO}:1 (${pair.fg} on ${pair.bg}); ${suggestion(pair)}`);
      }
      return;
    }
    if (ratio >= MIN_RATIO) {
      throw new Error(`${pair.id} now passes (${ratio.toFixed(2)}:1): remove it from KNOWN_LOW_CONTRAST`);
    }
    if (ratio < known - 0.01) {
      throw new Error(`${pair.id} got worse: ${ratio.toFixed(2)}:1 < recorded ${known}:1; ${suggestion(pair)}`);
    }
  });

  test('the known list only names pairs that exist', () => {
    const ids = new Set(ALL_PAIRS.map((p) => p.id));
    expect(Object.keys(KNOWN_LOW_CONTRAST).filter((id) => !ids.has(id))).toEqual([]);
  });
});

describe('color-contrast maths', () => {
  test('matches known WCAG reference values', () => {
    expect(oklchContrast('oklch(0 0 0)', 'oklch(1 0 0)')).toBeCloseTo(21, 1);
    expect(oklchContrast('oklch(1 0 0)', 'oklch(1 0 0)')).toBeCloseTo(1, 5);
    // #767676 on white is the classic 4.54:1 boundary grey (oklch ≈ 0.5657 0 0).
    expect(oklchContrast('oklch(0.5657 0 0)', 'oklch(1 0 0)')).toBeCloseTo(4.54, 1);
  });

  test('translucent backgrounds are painted over the backdrop first', () => {
    const opaque = oklchContrast('oklch(0.2 0 0)', 'oklch(1 0 0)');
    const tinted = oklchContrast('oklch(0.2 0 0)', 'oklch(0.2 0 0 / 0.5)', 'oklch(1 0 0)');
    expect(tinted).toBeLessThan(opaque);
    expect(oklchContrast('oklch(0.2 0 0)', 'oklch(0.2 0 0 / 0)', 'oklch(1 0 0)')).toBeCloseTo(opaque, 5);
  });

  test('nudgeLightness keeps hue and chroma and reaches the target', () => {
    const fixed = nudgeLightness('oklch(0.62 0.16 235)', 'oklch(0.985 0 0)', 4.55, 'darker')!;
    const parsed = parseOklch(fixed)!;
    expect(parsed.c).toBe(0.16);
    expect(parsed.h).toBe(235);
    expect(parsed.l).toBeLessThan(0.62);
    expect(oklchContrast('oklch(0.985 0 0)', fixed)).toBeGreaterThanOrEqual(4.55);
  });
});
