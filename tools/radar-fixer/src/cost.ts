// Cost accounting and the per-run cap. Prices are USD per million tokens
// (Anthropic first-party API, December 2026). Unknown models are billed at
// the most expensive listed rate so the cap fails safe.

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** 5-minute cache write = 1.25 × input */
  cacheWrite: number;
}

const PRICES: Record<string, Price> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};
const FALLBACK_PRICE: Price = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export function priceFor(model: string): Price {
  return PRICES[model] ?? FALLBACK_PRICE;
}

export interface UsageLike {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function costOf(model: string, usage: UsageLike): number {
  const p = priceFor(model);
  return (
    (usage.input_tokens * p.input +
      usage.output_tokens * p.output +
      (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * p.cacheRead) /
    1_000_000
  );
}

export const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;
export const MIN_OUTPUT_TOKENS = 8_000;

/**
 * Pick max_tokens for the next call so that the worst case (all input
 * uncached + every output token used) stays under the remaining budget.
 * Returns null when even MIN_OUTPUT_TOKENS would break the cap.
 */
export function budgetMaxTokens(opts: {
  model: string;
  inputTokens: number;
  spentUsd: number;
  capUsd: number;
}): number | null {
  const p = priceFor(opts.model);
  const remaining = opts.capUsd - opts.spentUsd - (opts.inputTokens * p.input) / 1_000_000;
  if (remaining <= 0) return null;
  const affordable = Math.floor((remaining * 1_000_000) / p.output);
  if (affordable < MIN_OUTPUT_TOKENS) return null;
  return Math.min(DEFAULT_MAX_OUTPUT_TOKENS, affordable);
}

export function formatUsd(n: number): string {
  return `$${n.toFixed(n < 1 ? 3 : 2)}`;
}
