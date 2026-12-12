import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { UsageLike } from './cost';

/** The exact streaming request body sent to the Messages API (beta endpoint). */
export type RequestParams = BetaMessageStreamParams;

export interface LlmResult {
  text: string;
  stopReason: string | null;
  refusalCategory: string | null;
  /** Model that actually answered (differs from the request after a fallback). */
  model: string;
  usage: UsageLike;
}

/** Port for the model call; claude.ts implements it with the SDK, tests mock it. */
export interface LlmClient {
  countTokens(params: RequestParams): Promise<number>;
  generate(params: RequestParams): Promise<LlmResult>;
}
