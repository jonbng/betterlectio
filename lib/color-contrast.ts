// WCAG 2.x contrast for the extension's oklch() colours. Pure maths, no DOM:
// oklch → OKLab → linear sRGB (Björn Ottosson's matrices), gamut-clipped, then
// WCAG relative luminance. Alpha is composited in gamma-encoded sRGB, which is
// what browsers do when painting a translucent colour over a backdrop.

export interface Oklch {
  l: number;
  c: number;
  h: number;
  alpha: number;
}

/** Parse `oklch(L C H)` / `oklch(L C H / A)`; L and A accept `%`. */
export function parseOklch(value: string): Oklch | null {
  const match = value
    .trim()
    .match(/^oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+%?)\s*)?\)$/i);
  if (!match) return null;
  const num = (raw: string, percentScale: number) =>
    raw.endsWith('%') ? (Number(raw.slice(0, -1)) / 100) * percentScale : Number(raw);
  return {
    l: num(match[1], 1),
    c: Number(match[2]),
    h: Number(match[3]),
    alpha: match[4] === undefined ? 1 : num(match[4], 1),
  };
}

export function formatOklch({ l, c, h }: Pick<Oklch, 'l' | 'c' | 'h'>): string {
  const round = (n: number, digits: number) => Number(n.toFixed(digits));
  return `oklch(${round(l, 3)} ${round(c, 3)} ${round(h, 2)})`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Linear-light sRGB channels (0–1), clipped to the sRGB gamut. */
export function oklchToLinearSrgb({ l, c, h }: Pick<Oklch, 'l' | 'c' | 'h'>): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3;
  const M = m_ ** 3;
  const S = s_ ** 3;
  return [
    clamp01(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clamp01(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clamp01(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** Gamma-encoded sRGB (0–1). */
export function oklchToSrgb(color: Pick<Oklch, 'l' | 'c' | 'h'>): [number, number, number] {
  const [r, g, b] = oklchToLinearSrgb(color);
  return [encode(r), encode(g), encode(b)];
}

/** Paint `top` (with its alpha) over an opaque `backdrop`; returns opaque sRGB. */
export function compositeOver(top: Oklch, backdrop: [number, number, number]): [number, number, number] {
  const fg = oklchToSrgb(top);
  return [0, 1, 2].map((i) => fg[i] * top.alpha + backdrop[i] * (1 - top.alpha)) as [number, number, number];
}

export function relativeLuminance(srgb: [number, number, number]): number {
  const [r, g, b] = srgb.map(decode);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Contrast of text `fg` on `bg`; a translucent `bg` is first painted over `backdrop`. */
export function oklchContrast(fg: string, bg: string, backdrop?: string): number {
  const fgColor = parseOklch(fg);
  const bgColor = parseOklch(bg);
  if (!fgColor || !bgColor) throw new Error(`Not an oklch colour: ${!fgColor ? fg : bg}`);
  const base = backdrop ? parseOklch(backdrop) : null;
  if (backdrop && !base) throw new Error(`Not an oklch colour: ${backdrop}`);
  const baseSrgb = base ? oklchToSrgb(base) : ([1, 1, 1] as [number, number, number]);
  const bgSrgb = bgColor.alpha < 1 ? compositeOver(bgColor, baseSrgb) : oklchToSrgb(bgColor);
  const fgSrgb = fgColor.alpha < 1 ? compositeOver(fgColor, bgSrgb) : oklchToSrgb(fgColor);
  return contrastRatio(fgSrgb, bgSrgb);
}

/**
 * Smallest lightness change to `color` (hue and chroma kept) that gives
 * `minRatio` against `other`, searching in `direction` ('darker' | 'lighter').
 * Returns null if no lightness in 0–1 reaches it.
 */
export function nudgeLightness(
  color: string,
  other: string,
  minRatio: number,
  direction: 'darker' | 'lighter',
): string | null {
  const parsed = parseOklch(color);
  if (!parsed) return null;
  const step = direction === 'darker' ? -0.005 : 0.005;
  for (let l = parsed.l; l >= 0 && l <= 1; l += step) {
    const candidate = formatOklch({ ...parsed, l });
    if (oklchContrast(other, candidate) >= minRatio) return candidate;
  }
  return null;
}
