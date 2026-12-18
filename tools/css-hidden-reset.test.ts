// Guards the reset that neutralises Lectio's `.hidden` rule inside our UI.
//
// Lectio ships `.hidden { visibility: hidden; position: absolute; width: 0;
// height: 0 }`. Tailwind's `hidden` only sets `display`, so `hidden md:flex`
// and friends stayed invisible at the breakpoints where they should show
// (Beskeder panes and "Ny besked", Fravær bars, Dokumenter columns, ...).
// styles/globals.css undoes it in a dedicated cascade layer. This test keeps
// the layer order, the scoping and the root list from regressing.
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const css = readFileSync(join(ROOT, 'styles/globals.css'), 'utf8');
const LAYER = 'bl-lectio-reset';

/** Strip comments so prose in the file never satisfies an assertion. */
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Body of the first `@layer <name> { ... }` block, brace-balanced. */
function layerBlock(source: string, name: string): string | null {
  const start = source.search(new RegExp(`@layer\\s+${name}\\s*\\{`));
  if (start < 0) return null;
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return null;
}

/** Layer names in the order their first statement/block appears. */
function layerOrder(source: string): string[] {
  const order: string[] = [];
  for (const m of source.matchAll(/@layer\s+([^{;]+)[{;]/g)) {
    for (const name of m[1].split(',').map((n) => n.trim()).filter(Boolean)) {
      if (!order.includes(name)) order.push(name);
    }
  }
  return order;
}

const reset = layerBlock(code, LAYER);

describe('Lectio .hidden reset', () => {
  test('the reset layer is declared between lectio and the Tailwind import', () => {
    const statement = code.match(/@layer\s+lectio\s*,\s*bl-lectio-reset\s*;/);
    expect(statement).not.toBeNull();
    const tailwindImport = code.indexOf('@import "tailwindcss"');
    expect(tailwindImport).toBeGreaterThan(-1);
    // Layer order is fixed by first appearance, so the statement must come
    // before Tailwind's own `@layer theme, base, components, utilities;`.
    expect(statement!.index!).toBeLessThan(tailwindImport);
    // Nothing else may declare a layer before it.
    expect(layerOrder(code.slice(0, tailwindImport))).toEqual(['lectio', LAYER]);
  });

  test("Tailwind's layers come after the reset layer, utilities last", () => {
    const twPath = join(ROOT, 'node_modules/tailwindcss/index.css');
    if (!existsSync(twPath)) return; // deps not installed; the statement test still holds
    const tw = readFileSync(twPath, 'utf8');
    const twOrder = layerOrder(tw);
    expect(twOrder.slice(0, 4)).toEqual(['theme', 'base', 'components', 'utilities']);
    expect(twOrder).not.toContain(LAYER);
    expect(twOrder).not.toContain('lectio');
    const full = [...layerOrder(code.slice(0, code.indexOf('@import "tailwindcss"'))), ...twOrder];
    expect(full.indexOf('lectio')).toBeLessThan(full.indexOf(LAYER));
    expect(full.indexOf(LAYER)).toBeLessThan(full.indexOf('base'));
    expect(full.indexOf(LAYER)).toBeLessThan(full.indexOf('utilities'));
  });

  test('the reset block exists and undoes every property Lectio sets', () => {
    expect(reset).not.toBeNull();
    const body = reset!;
    expect(body).toMatch(/visibility:\s*inherit\s*;/);
    expect(body).toMatch(/position:\s*static\s*;/);
    expect(body).toMatch(/width:\s*auto\s*;/);
    expect(body).toMatch(/height:\s*auto\s*;/);
    // Must never touch display (Tailwind's `hidden` has to keep working) and
    // must never use !important (it would beat Tailwind's utilities).
    expect(body).not.toMatch(/display\s*:/);
    expect(body).not.toContain('!important');
  });

  test('the selector is zero-specificity, scoped to our roots and to Tailwind variants', () => {
    const selector = reset!.slice(0, reset!.indexOf('{')).replace(/\s+/g, ' ').trim();
    // Every compound is wrapped in :where(), so the whole selector has zero
    // specificity: Tailwind's `hidden`, `absolute`, `w-28` ... still win.
    expect(selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').trim()).toBe('');
    expect(selector.startsWith(':where(')).toBe(true);
    // Only elements carrying a Tailwind variant; Lectio never uses ':' in a class.
    expect(selector).toContain('.hidden[class*=":"]');
    for (const root of [
      '#il-root',
      '#bl-countdown-fullscreen',
      '#bl-brick-tooltip',
      '[data-bl-preflight]',
      '[data-slot]',
      '[data-radix-popper-content-wrapper]',
      '[data-vaul-drawer]',
      '[data-sonner-toaster]',
    ]) {
      expect(selector).toContain(root);
    }
    // A bare `.hidden` reset anywhere would reveal Lectio's own hidden elements.
    expect(code).not.toMatch(/(^|[\s,}])\.hidden\s*\{/);
  });

  test('the legacy sidebar override is untouched', () => {
    expect(code).toMatch(/\[data-slot="sidebar"\]\.hidden\s*\{\s*display:\s*block\s*!important;/);
  });

  test("Lectio's mobile chrome is hidden while the redesign is mounted", () => {
    for (const sel of ['#s_m_MobilMenuNav', 'nav.ls-mobil-footer', 'nav.ls-mobil-menu', '#mobilMereSheetMenu', '.ls-mobil-mere-sheet-menu', '#modalBackgroundID']) {
      expect(code).toContain(`body.il-dashboard-active ${sel}`);
    }
    // `.ls-mobil-menu-button` lives inside the "Mere" sheet; hiding the sheet is
    // enough, and the class must not be caught by a loose `.ls-mobil-menu` match.
    expect(code).not.toMatch(/body\.il-dashboard-active \.ls-mobil-menu[\s,{]/);
  });
});

// ── Source guards ────────────────────────────────────────────────────────

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

/** `hidden` followed in the same class string by a variant that sets display. */
const RESPONSIVE_HIDDEN = /(^|["'`\s])hidden\s[^"'`]*?[\w\])-]:(?:flex|block|inline|inline-flex|inline-block|grid|inline-grid|table|table-cell|contents|flow-root)(?=["'`\s])/;

const files = ['components', 'lib', 'entrypoints', 'hooks']
  .map((d) => join(ROOT, d))
  .filter(existsSync)
  .flatMap((d) => sourceFiles(d));

describe('Roots of the responsive hidden pattern', () => {
  test('the pattern is in use (the guard below is not vacuous)', () => {
    const users = files.filter((f) => RESPONSIVE_HIDDEN.test(readFileSync(f, 'utf8')));
    expect(users.length).toBeGreaterThan(5);
  });

  test('no component using it portals straight into document.body', () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      if (!RESPONSIVE_HIDDEN.test(src)) return false;
      // `getElementById('il-root') || document.body` is fine: il-root exists
      // whenever our UI is mounted. A bare document.body target is not.
      return /createPortal\([\s\S]*?,\s*document\.body\s*,?\s*\)/.test(src.replace(/document\.getElementById\(\s*["']il-root["']\s*\)\s*\|\|\s*document\.body/g, 'IL_ROOT'));
    });
    expect(offenders.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });

  test('Lectio markup never uses ":" in a class name (the reset relies on it)', () => {
    const fixtureDirs = [join(ROOT, 'test-corpus')].filter(existsSync);
    const html = fixtureDirs.flatMap((d) => {
      const out: string[] = [];
      const walk = (p: string) => {
        for (const n of readdirSync(p)) {
          const q = join(p, n);
          if (statSync(q).isDirectory()) walk(q);
          else if (n.endsWith('.html')) out.push(q);
        }
      };
      walk(d);
      return out;
    });
    if (html.length === 0) return;
    const withColon = html.filter((f) => /\bclass\s*=\s*["'][^"']*:[^"']*["']/i.test(readFileSync(f, 'utf8')));
    expect(withColon.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
});
