/**
 * C7 — auto:race (speculative parallel, first-valid-wins).
 *
 * The race service fires a small set of contestants in parallel, returns the
 * first non-empty completion, soft-cancels the losers, and reuses the
 * parallel gate so a race cannot stampede a provider's concurrency cap.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  raceChat,
  raceReplayFrames,
  selectRaceContestants,
  RACE_DEFAULT_K,
  RACE_HARD_MAX_K,
  RaceError,
} from '../../services/race.js';
import {
  tryAcquire,
  release,
  getInflight,
  __resetParallelGateForTests,
} from '../../services/parallel-gate.js';
import { initDb, getDb } from '../../db/index.js';
import { resolveRoutingChain } from '../../services/router.js';
import type { ChatCompletionResponse } from '@freellmapi/shared/types.js';

function mkResp(content: string, model = 'm'): ChatCompletionResponse {
  return {
    id: `chatcmpl-${content}`,
    object: 'chat.completion',
    created: 1,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function mkToolResp(): ChatCompletionResponse {
  return {
    id: 'chatcmpl-tool',
    object: 'chat.completion',
    created: 1,
    model: 'tool-model',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
        }],
      },
      finish_reason: 'tool_calls',
    }],
    usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 },
  };
}

beforeEach(() => {
  __resetParallelGateForTests();
});

afterEach(() => {
  __resetParallelGateForTests();
});

describe('raceChat (first-valid-wins)', () => {
  it('returns the first non-empty completion and soft-cancels the losers', async () => {
    const cancelled: string[] = [];
    const result = await raceChat({
      contestants: [
        {
          platform: 'slow',
          model: 'a',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            await delay(80);
            return mkResp('slow-wins-if-alone', 'a');
          },
          onCancel: () => cancelled.push('slow'),
        },
        {
          platform: 'fast',
          model: 'b',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(10);
            return mkResp('fast-answer', 'b');
          },
          onCancel: () => cancelled.push('fast'),
        },
        {
          platform: 'mid',
          model: 'c',
          keyId: 3,
          orgId: 1,
          chat: async () => {
            await delay(40);
            return mkResp('mid-answer', 'c');
          },
          onCancel: () => cancelled.push('mid'),
        },
      ],
      useParallelGate: false,
    });

    expect(result.response.choices[0]!.message.content).toBe('fast-answer');
    expect(result.winner).toEqual({ platform: 'fast', model: 'b', keyId: 2 });
    // Losers are soft-cancelled; the winner is not.
    expect(cancelled.sort()).toEqual(['mid', 'slow']);
    expect(result.cancelled.map((c) => c.platform).sort()).toEqual(['mid', 'slow']);
  });

  it('skips empty completions and waits for the next valid answer', async () => {
    const result = await raceChat({
      contestants: [
        {
          platform: 'empty',
          model: 'e',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            await delay(5);
            return mkResp('', 'e');
          },
        },
        {
          platform: 'ok',
          model: 'o',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(20);
            return mkResp('real', 'o');
          },
        },
      ],
      useParallelGate: false,
    });
    expect(result.winner.platform).toBe('ok');
    expect(result.response.choices[0]!.message.content).toBe('real');
    expect(result.failed.some((f) => f.platform === 'empty')).toBe(true);
  });

  it('ignores failing contestants and still returns a winner', async () => {
    const result = await raceChat({
      contestants: [
        {
          platform: 'boom',
          model: 'x',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            await delay(5);
            throw new Error('upstream 500');
          },
        },
        {
          platform: 'ok',
          model: 'y',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(15);
            return mkResp('survived', 'y');
          },
        },
      ],
      useParallelGate: false,
    });
    expect(result.winner.platform).toBe('ok');
    expect(result.failed).toEqual([
      expect.objectContaining({ platform: 'boom', error: expect.stringMatching(/500/) }),
    ]);
  });

  it('throws RaceError when every contestant fails or returns empty', async () => {
    await expect(
      raceChat({
        contestants: [
          {
            platform: 'a',
            model: 'm',
            keyId: 1,
            orgId: 1,
            chat: async () => {
              throw new Error('nope');
            },
          },
          {
            platform: 'b',
            model: 'm',
            keyId: 2,
            orgId: 1,
            chat: async () => mkResp(''),
          },
        ],
        useParallelGate: false,
      }),
    ).rejects.toBeInstanceOf(RaceError);
  });

  it('throws RaceError when there are no contestants', async () => {
    await expect(raceChat({ contestants: [], useParallelGate: false })).rejects.toBeInstanceOf(RaceError);
  });

  it('acquires a parallel-gate slot per contestant and releases on settle', async () => {
    let midInflight = 0;
    const result = await raceChat({
      contestants: [
        {
          platform: 'p1',
          model: 'm1',
          keyId: 10,
          orgId: 7,
          chat: async () => {
            midInflight = getInflight({ orgId: 7, provider: 'p1', keyId: 10 });
            await delay(20);
            return mkResp('one', 'm1');
          },
        },
        {
          platform: 'p2',
          model: 'm2',
          keyId: 20,
          orgId: 7,
          chat: async () => {
            await delay(5);
            return mkResp('two', 'm2');
          },
        },
      ],
      useParallelGate: true,
      gateCap: 2,
    });
    expect(result.winner.platform).toBe('p2');
    // While racing, the slower contestant held a slot.
    expect(midInflight).toBe(1);
    // The winner returns before the slower chat finishes; its slot frees
    // when that call settles in the background.
    await delay(40);
    expect(getInflight({ orgId: 7, provider: 'p1', keyId: 10 })).toBe(0);
    expect(getInflight({ orgId: 7, provider: 'p2', keyId: 20 })).toBe(0);
  });

  it('returns as soon as the first valid response arrives', async () => {
    let slowFinished = false;
    const started = Date.now();
    const result = await raceChat({
      contestants: [
        {
          platform: 'slow',
          model: 's',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            await delay(400);
            slowFinished = true;
            return mkResp('slow');
          },
        },
        {
          platform: 'fast',
          model: 'f',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(20);
            return mkResp('fast');
          },
        },
      ],
      useParallelGate: false,
    });

    expect(result.response.choices[0]!.message.content).toBe('fast');
    expect(Date.now() - started).toBeLessThan(200);
    expect(slowFinished).toBe(false);
    expect(result.winnerLatencyMs).toBeGreaterThan(0);
  });

  it('aborts in-flight losers when the first valid response wins', async () => {
    let loserSignal: AbortSignal | undefined;
    const result = await raceChat({
      contestants: [
        {
          platform: 'slow',
          model: 's',
          keyId: 1,
          orgId: 1,
          chat: (signal) => new Promise((resolve, reject) => {
            loserSignal = signal;
            const timer = setTimeout(() => resolve(mkResp('slow')), 400);
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(new DOMException('The operation was aborted', 'AbortError'));
            });
          }),
        },
        {
          platform: 'fast',
          model: 'f',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(20);
            return mkResp('fast');
          },
        },
      ],
      useParallelGate: false,
    });

    expect(result.winner.platform).toBe('fast');
    expect(loserSignal?.aborted).toBe(true);
  });

  it('treats a tool-call-only response as valid', async () => {
    const result = await raceChat({
      contestants: [
        {
          platform: 'tools',
          model: 't',
          keyId: 1,
          orgId: 1,
          chat: async () => mkToolResp(),
        },
        {
          platform: 'text',
          model: 'x',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(80);
            return mkResp('too late');
          },
        },
      ],
      useParallelGate: false,
    });

    expect(result.winner.platform).toBe('tools');
    expect(result.response.choices[0]!.message.tool_calls?.[0]?.function.name).toBe('get_weather');
    expect(result.response.choices[0]!.finish_reason).toBe('tool_calls');
  });

  it('hands a losing response that already completed to onLose', async () => {
    const lost: ChatCompletionResponse[] = [];
    const late = mkResp('consumed');
    late.usage = { prompt_tokens: 4, completion_tokens: 9, total_tokens: 13 };

    const result = await raceChat({
      contestants: [
        {
          platform: 'fast',
          model: 'f',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            await delay(15);
            return mkResp('win');
          },
        },
        {
          platform: 'late',
          model: 'l',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            await delay(40);
            return late;
          },
          onLose: (response) => lost.push(response),
        },
      ],
      useParallelGate: false,
    });

    expect(result.winner.platform).toBe('fast');
    expect(lost).toHaveLength(0);
    await delay(60);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.usage.total_tokens).toBe(13);
  });

  it('skips a contestant whose parallel-gate slot is already full', async () => {
    // Saturate p1's gate so the race must skip it and take p2.
    expect(tryAcquire({ orgId: 1, provider: 'p1', keyId: 1, cap: 1 })).not.toBeNull();

    const called: string[] = [];
    const result = await raceChat({
      contestants: [
        {
          platform: 'p1',
          model: 'blocked',
          keyId: 1,
          orgId: 1,
          chat: async () => {
            called.push('p1');
            return mkResp('should-not-run');
          },
        },
        {
          platform: 'p2',
          model: 'ok',
          keyId: 2,
          orgId: 1,
          chat: async () => {
            called.push('p2');
            return mkResp('from-p2');
          },
        },
      ],
      useParallelGate: true,
      gateCap: 1,
    });

    expect(called).toEqual(['p2']);
    expect(result.winner.platform).toBe('p2');
    release({ orgId: 1, provider: 'p1', keyId: 1 });
  });
});

describe('raceReplayFrames', () => {
  it('preserves tool calls and the winner finish_reason', () => {
    const frames = raceReplayFrames(mkToolResp(), 'tool-model');
    const serialized = JSON.stringify(frames);
    expect(serialized).toContain('get_weather');
    expect(serialized).toContain('Paris');
    const finish = frames[frames.length - 1] as {
      choices: Array<{ finish_reason: string | null }>;
    };
    expect(finish.choices[0]!.finish_reason).toBe('tool_calls');
    expect(serialized).not.toContain('"finish_reason":"stop"');
  });

  it('passes through a non-stop finish_reason', () => {
    const resp = mkResp('partial');
    resp.choices[0]!.finish_reason = 'length';
    const frames = raceReplayFrames(resp, 'm');
    const finish = frames[frames.length - 1] as {
      choices: Array<{ finish_reason: string | null; delta: { content?: string } }>;
    };
    expect(finish.choices[0]!.finish_reason).toBe('length');
    expect(JSON.stringify(frames)).toContain('partial');
  });
});

describe('selectRaceContestants', () => {
  it('clamps k to [1, RACE_HARD_MAX_K] and prefers one model per platform', () => {
    const chain = [
      { platform: 'groq', modelId: 'a', modelDbId: 1, displayName: 'A' },
      { platform: 'groq', modelId: 'a2', modelDbId: 2, displayName: 'A2' },
      { platform: 'cerebras', modelId: 'b', modelDbId: 3, displayName: 'B' },
      { platform: 'mistral', modelId: 'c', modelDbId: 4, displayName: 'C' },
      { platform: 'google', modelId: 'd', modelDbId: 5, displayName: 'D' },
    ];
    const picked = selectRaceContestants(chain, RACE_DEFAULT_K);
    expect(picked).toHaveLength(3);
    expect(picked.map((p) => p.platform)).toEqual(['groq', 'cerebras', 'mistral']);
    // Second groq model is deferred until platforms are exhausted.
    expect(selectRaceContestants(chain, 4).map((p) => p.platform)).toEqual([
      'groq', 'cerebras', 'mistral', 'google',
    ]);
    expect(selectRaceContestants(chain, 99)).toHaveLength(RACE_HARD_MAX_K);
    expect(selectRaceContestants(chain, 0)).toHaveLength(1);
  });
});

describe('resolveRoutingChain (auto:race)', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    const db = getDb();
    const insert = db.prepare(`
      INSERT INTO models
        (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
         rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
      VALUES (?, ?, ?, 50, ?, 'Medium', NULL, NULL, NULL, NULL, '', NULL, 1, NULL)
    `);
    // Lower speed_rank = faster in the bandit scoring convention used elsewhere.
    insert.run('groq', 'llama-fast', 'Groq Fast', 10);
    insert.run('cerebras', 'llama-mid', 'Cerebras Mid', 50);
    insert.run('mistral', 'mistral-slow', 'Mistral Slow', 90);
  });

  it('returns strategyKey auto:race and a multi-model chain', () => {
    const { chain, strategyKey } = resolveRoutingChain('auto:race');
    expect(strategyKey).toBe('auto:race');
    expect(chain.length).toBeGreaterThanOrEqual(3);
  });

  it('accepts speculative and first as aliases', () => {
    expect(resolveRoutingChain('auto:speculative').strategyKey).toBe('auto:race');
    expect(resolveRoutingChain('auto:first').strategyKey).toBe('auto:race');
  });
});
