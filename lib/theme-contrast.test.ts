// WCAG contrast over every theme preset, light and dark (feedback: contrast
// should be tested, not eyeballed). The colours are read from the tokens the
// page really uses (styles/globals.css: `:root`, `.dark`,
// `:root[data-il-theme=…]`, `:root.dark[data-il-theme=…]`, resolved with the
// same specificity order as the browser), so the test follows any token edit.
//
// Pairs checked (AA body text ≥ 4.5:1 unless noted):
//   - primary-foreground on primary (buttons, active pills), per theme
//   - primary-foreground on primary-solid (own bubbles, Send, Beskeder buttons), per theme
//   - sidebar-primary-foreground on sidebar-primary, per theme
//   - primary as text (links, active labels) on background and card, per theme
//   - focus ring on background and card (non-text UI, ≥ 3:1), per theme
//   - danger soft: text-destructive on bg-destructive/10 over the page, per theme
//   - changed / cancelled soft badges (forside schedule panel), light + dark
//   - changed / cancelled schedule-brick badges, light + dark
//   - warning and error message boxes (danger), light + dark
//   - the toolbar popup's own tokens (entrypoints/popup/style.css), light + dark
// There are no shared success tokens yet (success colours are per-component
// arbitrary values), so there is nothing theme-level to check for success.
//
// One rule for primary fills: --primary-solid is var(--primary) everywhere, and
// --primary-foreground is chosen per mode (near white on the darker light-mode
// primaries, near black on the lighter dark-mode primaries) so it passes AA on
// it. No primary pair may be whitelisted.
//
// KNOWN_LOW_CONTRAST lists the remaining failures with their measured ratio
// and why they are not fixed yet. The test fails when a new pair drops below
// its minimum, when a listed pair gets worse, and when a listed pair is fixed
// (remove it from the list then). The suggested fixes keep hue and chroma and
// only move lightness; see the failure message or run
// `BL_CONTRAST_REPORT=1 bun test lib/theme-contrast.test.ts`.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { nudgeLightness, oklchContrast, parseOklch } from './color-contrast';
import { THEME_PRESETS } from './theme-presets';

const MIN_RATIO = 4.5;
const MIN_NON_TEXT_RATIO = 3;
const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8');
const popupCss = readFileSync(new URL('../entrypoints/popup/style.css', import.meta.url), 'utf8');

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
  /** Required ratio; AA body text (4.5) unless set. */
  min?: number;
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
      // Own message bubbles, Send and primary buttons (Beskeder) fill with --primary-solid.
      id: `${themeId}/${mode}: primary-foreground on primary-solid`,
      fg: need('--primary-foreground'),
      bg: need('--primary-solid'),
      fix: 'bg',
    },
    {
      id: `${themeId}/${mode}: sidebar-primary-foreground on sidebar-primary`,
      fg: need('--sidebar-primary-foreground'),
      bg: need('--sidebar-primary'),
      fix: 'bg',
    },
    {
      // text-primary links and active labels.
      id: `${themeId}/${mode}: primary text on background`,
      fg: need('--primary'),
      bg: need('--background'),
      fix: 'fg',
    },
    {
      id: `${themeId}/${mode}: primary text on card`,
      fg: need('--primary'),
      bg: need('--card'),
      fix: 'fg',
    },
    {
      // Focus rings are non-text UI: WCAG 1.4.11 asks for 3:1 against what is next to them.
      id: `${themeId}/${mode}: focus ring on background`,
      fg: need('--ring'),
      bg: need('--background'),
      fix: 'fg',
      min: MIN_NON_TEXT_RATIO,
    },
    {
      id: `${themeId}/${mode}: focus ring on card`,
      fg: need('--ring'),
      bg: need('--card'),
      fix: 'fg',
      min: MIN_NON_TEXT_RATIO,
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

/** The toolbar popup ships its own copy of the default tokens (light :root, dark media query). */
function popupTokens(mode: Mode): Tokens {
  const block = (source: string) => {
    const out: Tokens = {};
    for (const decl of source.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[decl[1]] = decl[2].trim();
    return out;
  };
  const light = popupCss.match(/(?:^|\n):root\s*\{([^}]*)\}/)?.[1];
  const dark = popupCss.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/)?.[1];
  if (!light || !dark) throw new Error('popup/style.css: light :root or dark media block not found');
  return mode === 'light' ? block(light) : { ...block(light), ...block(dark) };
}

function popupPairs(): Pair[] {
  return (['light', 'dark'] as const).map((mode) => {
    const tokens = popupTokens(mode);
    return {
      id: `popup/${mode}: primary-foreground on primary`,
      fg: tokens['--primary-foreground'],
      bg: tokens['--primary'],
      fix: 'bg' as const,
    };
  });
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
  ...popupPairs(),
];

const minOf = (pair: Pair) => pair.min ?? MIN_RATIO;
const ratioOf = (pair: Pair) => oklchContrast(pair.fg, pair.bg, pair.backdrop);

/**
 * Below the minimum today (measured 2026-12-19; a drop of more than 0.01
 * fails), each with the reason it is not fixed yet. Never add a
 * primary-foreground pair here: text on a primary fill must pass (see the
 * test below).
 */
const DARK_DANGER_SOFT =
  'dark --destructive is also the fill of buttons with hard-coded white text, so it cannot get lighter; needs its own danger-text token and component changes';
const SAND_PRIMARY_TEXT =
  "sand's yellow primary is a fill for dark text; readable gold text-primary needs its own --primary-text token, not a darker preset colour";
const KNOWN_LOW_CONTRAST: Record<string, { ratio: number; reason: string }> = {
  'default/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.36, reason: DARK_DANGER_SOFT },
  'graphite/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.57, reason: DARK_DANGER_SOFT },
  'sand/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.52, reason: DARK_DANGER_SOFT },
  'forest/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.57, reason: DARK_DANGER_SOFT },
  'pink/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.52, reason: DARK_DANGER_SOFT },
  'ocean/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.51, reason: DARK_DANGER_SOFT },
  'copper/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.49, reason: DARK_DANGER_SOFT },
  'iris/dark: danger soft (text-destructive on bg-destructive/10)': { ratio: 3.5, reason: DARK_DANGER_SOFT },
  'sand/light: primary text on background': { ratio: 2.38, reason: SAND_PRIMARY_TEXT },
  'sand/light: primary text on card': { ratio: 2.47, reason: SAND_PRIMARY_TEXT },
};

function suggestion(pair: Pair): string {
  const target = minOf(pair) + 0.05;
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
      const fail = ratio < minOf(pair);
      console.log(`${ratio.toFixed(2).padStart(5)}  ${fail ? 'FAIL' : 'ok  '}  ${pair.id}${fail ? `  -> ${suggestion(pair)}` : ''}`);
    }
  }

  for (const pair of ALL_PAIRS) test(pair.id, () => {
    const ratio = ratioOf(pair);
    const min = minOf(pair);
    const known = KNOWN_LOW_CONTRAST[pair.id];
    if (known === undefined) {
      if (ratio < min) {
        throw new Error(`${pair.id}: ${ratio.toFixed(2)}:1 is below ${min}:1 (${pair.fg} on ${pair.bg}); ${suggestion(pair)}`);
      }
      return;
    }
    if (ratio >= min) {
      throw new Error(`${pair.id} now passes (${ratio.toFixed(2)}:1): remove it from KNOWN_LOW_CONTRAST`);
    }
    if (ratio < known.ratio - 0.01) {
      throw new Error(`${pair.id} got worse: ${ratio.toFixed(2)}:1 < recorded ${known.ratio}:1; ${suggestion(pair)}`);
    }
  });

  test('the known list only names pairs that exist', () => {
    const ids = new Set(ALL_PAIRS.map((p) => p.id));
    expect(Object.keys(KNOWN_LOW_CONTRAST).filter((id) => !ids.has(id))).toEqual([]);
  });

  test('no text on a primary fill is whitelisted, and every entry says why', () => {
    expect(Object.keys(KNOWN_LOW_CONTRAST).filter((id) => /primary-foreground/.test(id))).toEqual([]);
    for (const [id, { reason }] of Object.entries(KNOWN_LOW_CONTRAST)) {
      expect([id, reason.trim().length > 0 && !reason.includes('\n')]).toEqual([id, true]);
    }
  });
});

describe('one rule for primary fills', () => {
  test('--primary-solid is --primary in every theme and mode', () => {
    for (const themeId of THEME_IDS) {
      for (const mode of ['light', 'dark'] as const) {
        const tokens = resolveTheme(themeId, mode);
        expect([themeId, mode, tokens['--primary-solid']]).toEqual([themeId, mode, tokens['--primary']]);
      }
    }
  });

  test('--primary-solid has no per-theme override that could drift from --primary', () => {
    const declarations = [...css.matchAll(/--primary-solid\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(declarations.length).toBeGreaterThan(0);
    expect(declarations.filter((value) => value !== 'var(--primary)')).toEqual([]);
  });

  test('dark modes pair their light primary with dark text, light modes with light text (sand excepted)', () => {
    for (const themeId of THEME_IDS) {
      for (const mode of ['light', 'dark'] as const) {
        const tokens = resolveTheme(themeId, mode);
        const fgL = parseOklch(tokens['--primary-foreground'])!.l;
        const bgL = parseOklch(tokens['--primary'])!.l;
        // The foreground sits on the far side of the primary's lightness.
        expect([themeId, mode, fgL > 0.5 ? 'light text' : 'dark text']).toEqual([
          themeId,
          mode,
          bgL > 0.62 ? 'dark text' : 'light text',
        ]);
      }
    }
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
