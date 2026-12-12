// The only module that imports the Anthropic SDK at runtime. Everything else
// talks to the `LlmClient` port so tests can mock it and so root CI
// (`bun test ./tools`, which does not install this package's dependencies)
// never needs the SDK.
import Anthropic from '@anthropic-ai/sdk';
import type { LlmClient, LlmResult } from './llm';

export function createAnthropicClient(apiKey: string): LlmClient {
  // maxRetries covers 429/5xx/connection errors; the request itself is
  // streamed so long thinking cannot hit an HTTP timeout.
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 15 * 60 * 1000 });
  return {
    async countTokens(params) {
      const { max_tokens: _m, betas: _b, fallbacks: _f, ...rest } = params;
      const res = await client.beta.messages.countTokens({ ...rest, model: params.model });
      return res.input_tokens;
    },
    async generate(params): Promise<LlmResult> {
      const message = await client.beta.messages.stream(params).finalMessage();
      const text = message.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      return {
        text,
        stopReason: message.stop_reason ?? null,
        refusalCategory: message.stop_reason === 'refusal' ? message.stop_details?.category ?? null : null,
        model: message.model,
        usage: {
          input_tokens: message.usage.input_tokens,
          output_tokens: message.usage.output_tokens,
          cache_creation_input_tokens: message.usage.cache_creation_input_tokens,
          cache_read_input_tokens: message.usage.cache_read_input_tokens,
        },
      };
    },
  };
}
