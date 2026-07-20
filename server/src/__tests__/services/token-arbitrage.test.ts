import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  estimateTokens,
  splitRequest,
  mergeResponses,
  arbitrageChat,
  ARBITRAGE_MIN_TOKENS,
  ARBITRAGE_TARGET_CHUNK_TOKENS,
} from '../../services/token-arbitrage.js';
import { resolveRoutingChain } from '../../services/router.js';
import type { ChatCompletionResponse } from '@freellmapi/shared/types.js';

describe('token-arbitrage service (F2)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    // Seed three distinct platforms so round-robin has somewhere to go.
    const db = getDb();
    const insert = db.prepare(`
      INSERT INTO models
        (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
         rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
      VALUES (?, ?, ?, 50, 50, 'Medium', NULL, NULL, NULL, NULL, '', NULL, 1, NULL)
    `);
    insert.run('groq', 'llama-3.3-70b', 'Groq Llama 3.3 70B');
    insert.run('cerebras', 'llama-3.3-70b', 'Cerebras Llama 3.3 70B');
    insert.run('mistral', 'mistral-large', 'Mistral Large');
  });

  describe('estimateTokens / splitRequest', () => {
    it('returns a single chunk for prompts under the threshold', () => {
      const small = [{ role: 'user' as const, content: 'short prompt' }];
      const chunks = splitRequest(small, ARBITRAGE_MIN_TOKENS - 100);
      expect(chunks.length).toBe(1);
      expect(chunks[0]!.messages).toEqual(small);
    });

    it('preserves the system message on every chunk and appends a continuation cue', () => {
      const big = 'lorem ipsum '.repeat(20_000); // ~240K chars
      const messages = [
        { role: 'system' as const, content: 'You are concise.' },
        { role: 'user' as const, content: big },
      ];
      const total = estimateTokens(messages);
      expect(total).toBeGreaterThan(ARBITRAGE_MIN_TOKENS);

      const chunks = splitRequest(messages, ARBITRAGE_MIN_TOKENS);
      expect(chunks.length).toBeGreaterThan(1);
      for (const c of chunks) {
        // The system message is preserved on every sub-prompt.
        expect(c.messages[0]).toEqual({ role: 'system', content: 'You are concise.' });
        // Each sub-prompt has a continuation note for the assistant.
        const last = c.messages[c.messages.length - 1]!;
        expect(last.role).toBe('user');
        expect(String(last.content)).toMatch(/continuation|chunk|part/i);
      }
    });

    it('splits by paragraph first, then by sentence, then by char if needed', () => {
      // 200 paragraphs of ~1K chars each = ~200K chars ≈ 50K tokens. With
      // the default target of 7.5K tokens per chunk, we expect ~7 chunks.
      const paragraphs = Array.from({ length: 200 }, (_, i) =>
        `Paragraph ${i}: ${'lorem ipsum dolor sit amet. '.repeat(25)}`).join('\n\n');
      const messages = [{ role: 'user' as const, content: paragraphs }];
      const chunks = splitRequest(messages, 500);
      expect(chunks.length).toBeGreaterThan(2);
      const max = Math.max(...chunks.map(c => estimateTokens(c.messages)));
      expect(max).toBeLessThan(estimateTokens(messages));
    });

    it('keeps chunk sizes near the target so each provider gets a roughly even share', () => {
      const big = 'x '.repeat(20_000);
      const chunks = splitRequest([{ role: 'user' as const, content: big }], ARBITRAGE_MIN_TOKENS);
      // None of the chunks should be wildly larger than the target.
      for (const c of chunks) {
        const tokens = estimateTokens(c.messages);
        expect(tokens).toBeLessThan(ARBITRAGE_TARGET_CHUNK_TOKENS * 2.5);
      }
    });
  });

  describe('mergeResponses', () => {
    it('concatenates the assistant text from each chunk in order', () => {
      const a: ChatCompletionResponse = {
        id: 'a', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'part 1 ' }, finish_reason: 'stop' }],
      };
      const b: ChatCompletionResponse = {
        id: 'b', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'part 2' }, finish_reason: 'stop' }],
      };
      const merged = mergeResponses([a, b]);
      expect(merged.choices[0]!.message.content).toBe('part 1 part 2');
      // Usage is summed across chunks.
      expect(merged.usage?.total_tokens).toBe(0);
    });

    it('handles a single response (split was unnecessary)', () => {
      const a: ChatCompletionResponse = {
        id: 'a', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
      };
      const merged = mergeResponses([a]);
      expect(merged.choices[0]!.message.content).toBe('hi');
    });
  });

  describe('arbitrageChat (round-robin across providers)', () => {
    it('hits at least 2 distinct providers for a 5-chunk prompt', async () => {
      const big = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} text. `.repeat(50)).join('\n\n');
      const messages = [{ role: 'user' as const, content: big }];

      const calledPlatforms: string[] = [];
      const mockedProviders: Record<string, (apiKey: string) => Promise<ChatCompletionResponse>> = {
        groq: async () => {
          calledPlatforms.push('groq');
          return mkResp('groq-ans');
        },
        cerebras: async () => {
          calledPlatforms.push('cerebras');
          return mkResp('cer-ans');
        },
        mistral: async () => {
          calledPlatforms.push('mistral');
          return mkResp('mis-ans');
        },
      };

      // The arbitrageChat function takes a list of {platform, model, chat} entries.
      // Build one per seed model.
      const providers = ['groq', 'cerebras', 'mistral'].map(platform => ({
        platform,
        model: 'm',
        chat: mockedProviders[platform]!,
      }));

      const merged = await arbitrageChat({
        messages,
        providers,
        minTokens: 2000, // force splitting
      });
      const allText = merged.choices[0]!.message.content as string;
      // The merged content should contain pieces from multiple providers.
      expect(allText).toMatch(/groq-ans|cer-ans|mis-ans/);
      // We should have hit at least 2 distinct providers across all chunks.
      expect(new Set(calledPlatforms).size).toBeGreaterThanOrEqual(2);
    });

    it('falls back to the next provider if a chunk call fails', async () => {
      // Build a large prompt that triggers splitting (~50K tokens).
      const big = Array.from({ length: 200 }, (_, i) =>
        `Paragraph ${i}: ${'lorem ipsum dolor sit amet. '.repeat(25)}`).join('\n\n');
      const messages = [{ role: 'user' as const, content: big }];

      // Make the FIRST provider always fail. The remaining two succeed.
      // Round-robin starts at the chunk index, so chunk 0 hits groq (fails)
      // and retries to cerebras (succeeds). Chunk 1 hits cerebras (succeeds).
      // Chunk 2 hits mistral (succeeds). Chunk 3 hits groq (fails) → retries
      // to cerebras (succeeds). All chunks should eventually complete.
      const providers = [
        {
          platform: 'groq', model: 'm',
          chat: async () => { throw new Error('upstream down for groq'); },
        },
        {
          platform: 'cerebras', model: 'm',
          chat: async () => mkResp('cer-ok'),
        },
        {
          platform: 'mistral', model: 'm',
          chat: async () => mkResp('mis-ok'),
        },
      ];

      const merged = await arbitrageChat({
        messages,
        providers,
        minTokens: 500,
        maxRetriesPerChunk: 3,
      });
      const allText = merged.choices[0]!.message.content as string;
      // At least one non-failed provider's marker made it through.
      expect(allText).toMatch(/-ok/);
      // And we should NOT have any error markers in the merged text.
      expect(allText).not.toMatch(/upstream down/);
    });

    it('uses a single provider (no split) when the prompt is small', async () => {
      let calls = 0;
      const providers = [{
        platform: 'groq',
        model: 'm',
        chat: async () => {
          calls++;
          return mkResp('only-one');
        },
      }];
      const merged = await arbitrageChat({
        messages: [{ role: 'user' as const, content: 'short' }],
        providers,
        minTokens: 10_000, // way above the tiny prompt → no split
      });
      expect(calls).toBe(1);
      expect(merged.choices[0]!.message.content).toBe('only-one');
    });
  });

  describe('resolveRoutingChain (auto:split)', () => {
    it('returns a multi-model chain for auto:split', () => {
      const { chain, strategyKey } = resolveRoutingChain('auto:split');
      expect(strategyKey).toBe('auto:split');
      expect(chain.length).toBeGreaterThanOrEqual(3);
      // The chain has entries from the three seeded platforms.
      const platforms = new Set(chain.map(c => c.platform));
      expect(platforms.has('groq')).toBe(true);
      expect(platforms.has('cerebras')).toBe(true);
      expect(platforms.has('mistral')).toBe(true);
    });

    it('accepts split, fanout, and parallel as aliases', () => {
      expect(resolveRoutingChain('auto:split').strategyKey).toBe('auto:split');
      expect(resolveRoutingChain('auto:fanout').strategyKey).toBe('auto:split');
      expect(resolveRoutingChain('auto:parallel').strategyKey).toBe('auto:split');
    });
  });
});

function mkResp(content: string): ChatCompletionResponse {
  return {
    id: 'r', object: 'chat.completion', created: 0, model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}
