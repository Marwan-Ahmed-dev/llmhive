import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hasProvider, getProvider, getAllProviders } from '../../providers/index.js';
import { parseStatedRetryMs, providerHttpError } from '../../providers/base.js';
import { OpenAICompatProvider } from '../../providers/openai-compat.js';
import { GoogleProvider } from '../../providers/google.js';
import { CloudflareProvider } from '../../providers/cloudflare.js';
import { ZhipuProvider } from '../../providers/zhipu.js';
import { PollinationsProvider } from '../../providers/pollinations.js';
import { ModelScopeProvider } from '../../providers/modelscope.js';
import { AIHordeProvider } from '../../providers/aihorde.js';
import { MeldportProvider } from '../../providers/meldport.js';
import { SixtyDbProvider } from '../../providers/sixtydb.js';

describe('upstream v0.16.80 providers & adapter hardening', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('registers all major upstream v0.16.80 platforms and existing P-Track platforms', () => {
    const required = [
      'google', 'groq', 'cerebras', 'nvidia', 'mistral', 'openrouter', 'cohere', 'cloudflare',
      'zhipu', 'ollama', 'kilo', 'pollinations', 'llm7', 'huggingface', 'opencode', 'ovh',
      'agnes', 'reka', 'together', 'fireworks', 'deepinfra', 'vercel', 'perplexity', 'deepseek',
      'aihorde', 'puter', 'meldport', '60db', 'meganova', 'voidai', 'munito', 'kado',
      'routeway', 'bazaarlink', 'requesty', 'navy', 'nara', 'sealion', 'orcarouter', 'unorouter',
      'xkiro', 'anyapi', 'powertokens', 'cheapllm', 'llmkiwi', 'tokenreply', 'radeon',
      'qianfan', 'volcengine', 'longcat', 'xfyun', 'tavily', 'exa', 'brave', 'parallel', 'keenable',
      'halx', 'aisense', 'classifierdev', 'tanod', 'speechify', 'rime', 'sttai', 'custom',
    ] as const;

    for (const p of required) {
      expect(hasProvider(p), `expected provider '${p}' to be registered`).toBe(true);
    }
    expect(getAllProviders().length).toBeGreaterThanOrEqual(130);
    expect(getProvider('openrouter')?.quotaProbe?.url).toBe('https://openrouter.ai/api/v1/key');
    expect(getProvider('siliconflow')?.quotaProbe?.url).toBe('https://api.siliconflow.com/v1/user/info');
  });

  it('parseStatedRetryMs handles protobuf retryDelay, structured fields, and compound prose', () => {
    expect(parseStatedRetryMs({ error: { details: [{ retryDelay: '17s' }] } })).toBe(17_000);
    expect(parseStatedRetryMs({ retry_after: 4.5 })).toBe(4_500);
    expect(parseStatedRetryMs('Please try again in 1m26s')).toBe(86_000);
    expect(parseStatedRetryMs('nothing here')).toBeUndefined();

    const res = new Response('{}', { status: 429 });
    const err = providerHttpError(res, 'quota exceeded', { error: { details: [{ retryDelay: '12s' }], message: 'requests per day' } });
    expect(err.retryAfterMs).toBe(12_000);
    expect(err.dailyQuotaExhausted).toBe(true);
  });

  it('ZhipuProvider auto-detects global api.z.ai keys when domestic host returns 401', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = new ZhipuProvider();
    expect(await p.validateKey('global-key-123')).toBe(true);
    expect(p.getResolvedBaseUrl('global-key-123')).toBe('https://api.z.ai/api/paas/v4');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('api.z.ai');
  });

  it('PollinationsProvider omits auth header for keyless sentinel and validates real keys via /account/key', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = new PollinationsProvider();
    await p.chatCompletion('no-key', [{ role: 'user', content: 'hi' }], 'openai-fast');
    const anonHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(anonHeaders.Authorization).toBeUndefined();

    expect(await p.validateKey('pol_real_key')).toBe(true);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('https://gen.pollinations.ai/account/key');
  });

  it('ModelScopeProvider caches valid key check to avoid burning quota on repeat probes', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'Qwen/Test' }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = new ModelScopeProvider();
    expect(await p.validateKey('ms-cache-key')).toBe(true);
    expect(await p.validateKey('ms-cache-key')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2); // second call served from cache
  });

  it('AIHordeProvider uses anonymous bearer 0000000000 and synthesizes token usage', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({
        id: 'h1',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from AI Horde!' }, finish_reason: 'stop' }],
        usage: { kudos: 2.5 },
      }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = new AIHordeProvider();
    const out = await p.chatCompletion('no-key', [{ role: 'user', content: 'Say hello' }], 'aphrodite/test');
    const hdr = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(hdr.Authorization).toBe('Bearer 0000000000');
    expect(out.usage.total_tokens).toBeGreaterThan(0);
  });

  it('MeldportProvider rejects responses without X-Meldport-Funding: promo and disallowed routes', async () => {
    const p = new MeldportProvider();
    await expect(p.chatCompletion('k', [{ role: 'user', content: 'hi' }], 'paid-model')).rejects.toThrow(/Unsupported free/);

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ model: 'gpt-5.6-luna:free', choices: [{ message: { content: 'ok' } }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(p.chatCompletion('k', [{ role: 'user', content: 'hi' }], 'gpt-5.6-luna:free')).rejects.toThrow(/allowance funding/);
  });

  it('SixtyDbProvider rejects non-free workspaces', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { plan: { slug: 'pro', next_payment_usd: 20 }, credits: { remaining_credits: 10 } } }), { status: 200 }),
    ) as unknown as typeof fetch;

    const p = new SixtyDbProvider();
    expect(await p.validateKey('db-key')).toBe(false);
  });

  it('OpenAICompatProvider retries without reasoning_content on 400, extracts <think>, aborts via signal, and supports fetchQuota', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Unknown field reasoning_content' } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: '1', object: 'chat.completion', created: 1, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: '<think>step 1</think>final answer' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { limit: 10, limit_remaining: 7.5 } }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p = new OpenAICompatProvider({
      platform: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      quotaProbe: { url: 'https://openrouter.ai/api/v1/key', metric: 'credits', limitFields: ['limit'], remainingFields: ['limit_remaining'] },
    });

    const resp = await p.chatCompletion('k', [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'a', reasoning_content: 'r' }], 'm');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(secondBody.messages[1].reasoning_content).toBeUndefined();
    expect(resp.choices[0]?.message.content).toBe('final answer');
    expect(resp.choices[0]?.message.reasoning_content).toBe('step 1');

    const quota = await p.fetchQuota('k');
    expect(quota).toEqual({ metric: 'credits', limit: 10, remaining: 7.5, notes: undefined });

    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason ?? new Error('aborted'));
      });
    }) as unknown as typeof fetch;
    await expect(p.chatCompletion('k', [{ role: 'user', content: 'hi' }], 'm', { signal: ac.signal })).rejects.toThrow(/cancelled/);
  });

  it('GoogleProvider rejects non-ASCII keys cleanly before calling fetch', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const g = new GoogleProvider();
    await expect(g.chatCompletion('bad-key-مفتاح', [{ role: 'user', content: 'hi' }], 'gemini-2.5-flash')).rejects.toThrow(/ASCII/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('CloudflareProvider preserves numeric assistant content verbatim', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({
        id: 'cf1', object: 'chat.completion', created: 1, model: '@cf/test',
        choices: [{ index: 0, message: { role: 'assistant', content: 42 }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }), { status: 200 }),
    ) as unknown as typeof fetch;

    const cf = new CloudflareProvider();
    const out = await cf.chatCompletion('acc:tok', [{ role: 'user', content: '6*7' }], '@cf/test');
    expect(out.choices[0]?.message.content).toBe('42');
  });
});
