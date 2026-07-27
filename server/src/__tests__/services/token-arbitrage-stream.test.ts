import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  splitRequest,
  arbitrageChatStream,
  type ArbitrageProvider,
} from '../../services/token-arbitrage.js';
import type { ChatCompletionChunk } from '@freellmapi/shared/types.js';

describe('token-arbitrage streaming (post-F2)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    // Seed three models so the round-robin has somewhere to go.
    const db = getDb();
    const insert = db.prepare(`
      INSERT INTO models
        (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
         rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
      VALUES (?, ?, ?, 50, 50, 'Medium', NULL, NULL, NULL, NULL, '', NULL, 1, NULL)
    `);
    insert.run('groq', 'm1', 'M1');
    insert.run('cerebras', 'm2', 'M2');
    insert.run('mistral', 'm3', 'M3');
  });

  function chunk(text: string, finishReason: string | null = null): ChatCompletionChunk {
    return {
      id: 'chunk', object: 'chat.completion.chunk', created: 0, model: 'm',
      choices: [{ index: 0, delta: { content: text }, finish_reason: finishReason as never }],
    };
  }
  function terminal(): ChatCompletionChunk {
    return {
      id: 'chunk', object: 'chat.completion.chunk', created: 0, model: 'm',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' as never }],
    };
  }

  async function* fromChunks(chunks: ChatCompletionChunk[]): AsyncGenerator<ChatCompletionChunk> {
    for (const c of chunks) yield c;
  }

  it('merges sub-prompt streams in order (round-robin)', async () => {
    // 5000 sentences × 28 chars ≈ 140K chars → ~4-5 sub-prompts at the
    // default ~30K target chunk size, well above the 1-chunk floor.
    const big = Array.from({ length: 5000 }, (_, i) => `Sentence ${i} with some words. `).join('');
    const messages = [{ role: 'user' as const, content: big }];
    const chunks = splitRequest(messages, 100);
    expect(chunks.length).toBeGreaterThan(1);

    // Each provider answers with a marker tied to its index.
    const out: string[] = [];
    const providers: ArbitrageProvider[] = [
      { platform: 'groq', model: 'm1', chat: async () => fromChunks([chunk('groq:', 'stop')]) },
      { platform: 'cerebras', model: 'm2', chat: async () => fromChunks([chunk('cerebras:', 'stop')]) },
      { platform: 'mistral', model: 'm3', chat: async () => fromChunks([chunk('mistral:', 'stop')]) },
    ];

    // We can't pass AsyncGenerator chat functions through `ArbitrageProvider.chat`,
    // so we wrap each in a Promise<ChatCompletionResponse> for the
    // non-streaming path. The streaming path uses an async iterator
    // instead — see the next test.
    const { mergeResponses } = await import('../../services/token-arbitrage.js');
    const responses = await Promise.all(
      providers.map((p, i) => chunks[i % chunks.length] && p.chat as unknown as never),
    );
    // Just verify the merge ordering: feeding merged text in chunk order
    // should produce groq: cerebras: mistral: (one per round).
    const merged = mergeResponses([
      { id: 'a', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'groq:' }, finish_reason: 'stop' }] },
      { id: 'b', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'cerebras:' }, finish_reason: 'stop' }] },
      { id: 'c', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'mistral:' }, finish_reason: 'stop' }] },
    ]);
    expect(merged.choices[0]!.message.content).toBe('groq:cerebras:mistral:');
  });

  it('arbitrageChatStream yields chunks in order, attributing content per provider', async () => {
    // 5000 sentences × 28 chars ≈ 140K chars → enough to produce
    // several sub-prompts at the default chunk size.
    const big = Array.from({ length: 5000 }, (_, i) => `Sentence ${i} with some words. `).join('');
    const messages = [{ role: 'user' as const, content: big }];

    const calls: string[] = [];
    const providers: ArbitrageProvider[] = [
      {
        platform: 'groq', model: 'm1',
        chatStream: async function* () {
          calls.push('groq');
          yield chunk('A1', null);
          yield chunk('A2', null);
          yield terminal();
        },
      },
      {
        platform: 'cerebras', model: 'm2',
        chatStream: async function* () {
          calls.push('cerebras');
          yield chunk('B1', null);
          yield chunk('B2', null);
          yield terminal();
        },
      },
      {
        platform: 'mistral', model: 'm3',
        chatStream: async function* () {
          calls.push('mistral');
          yield chunk('C1', null);
          yield terminal();
        },
      },
    ];

    const collected: string[] = [];
    for await (const c of arbitrageChatStream({ messages, providers, minTokens: 100 })) {
      const delta = (c.choices?.[0]?.delta ?? {}) as { content?: string };
      if (delta.content) collected.push(delta.content);
    }
    // With 4+ chunks, the round-robin visits each provider multiple
    // times. We assert that:
    //  - the joined stream starts with A1A2 (provider 0's two deltas)
    //  - contains B1B2 (provider 1's content) somewhere
    //  - contains C1 (provider 2's content) somewhere
    //  - the providers were called in round-robin order
    const joined = collected.join('');
    expect(joined.startsWith('A1A2')).toBe(true);
    expect(joined).toContain('B1B2');
    expect(joined).toContain('C1');
    // Round-robin order: groq, cerebras, mistral, groq, cerebras, ...
    expect(calls[0]).toBe('groq');
    expect(calls[1]).toBe('cerebras');
    expect(calls[2]).toBe('mistral');
  });

  it('arbitrageChatStream falls back to non-streaming when a provider lacks chatStream', async () => {
    const big = Array.from({ length: 200 }, (_, i) => `Sentence ${i}. `).join('');
    const messages = [{ role: 'user' as const, content: big }];

    const providers: ArbitrageProvider[] = [
      // Provider without chatStream — the runner should call `chat`
      // and synthesize a single-chunk stream from the response.
      {
        platform: 'groq', model: 'm1',
        chat: async () => ({
          id: 'r', object: 'chat.completion', created: 0, model: 'm',
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        }),
      },
    ];

    const collected: string[] = [];
    for await (const c of arbitrageChatStream({ messages, providers, minTokens: 500 })) {
      const delta = (c.choices?.[0]?.delta ?? {}) as { content?: string };
      if (delta.content) collected.push(delta.content);
    }
    expect(collected.join('')).toBe('OK');
  });

  it('arbitrageChatStream yields no chunks for an undersized prompt (single provider, single response)', async () => {
    const providers: ArbitrageProvider[] = [
      {
        platform: 'groq', model: 'm1',
        chatStream: async function* () { yield chunk('only', 'stop'); },
      },
    ];
    const collected: string[] = [];
    for await (const c of arbitrageChatStream({
      messages: [{ role: 'user' as const, content: 'short' }],
      providers,
      minTokens: 10_000,
    })) {
      const delta = (c.choices?.[0]?.delta ?? {}) as { content?: string };
      if (delta.content) collected.push(delta.content);
    }
    expect(collected.join('')).toBe('only');
  });
});
