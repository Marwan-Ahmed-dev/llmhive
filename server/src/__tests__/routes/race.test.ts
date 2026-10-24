/**
 * C7 — auto:race wired through POST /v1/chat/completions.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { getRateLimitStatus } from '../../services/ratelimit.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';

let dashToken = '';

async function request(app: Express, method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const url = `http://127.0.0.1:${addr.port}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) && !('Authorization' in headers) ? { Authorization: `Bearer ${dashToken}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* SSE */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

function authHeaders() {
  return { Authorization: `Bearer ${getUnifiedApiKey()}` };
}

function mockUpstreams(answers: Record<string, string>, rateLimited: Set<string> = new Set(), delays: Record<string, number> = {}) {
  const origFetch = global.fetch;
  vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
    const u = typeof url === 'string' ? url : url.toString();
    for (const host of rateLimited) {
      if (u.includes(host)) {
        return { ok: false, status: 429, headers: new Headers(), text: () => Promise.resolve('rate limited') } as any;
      }
    }
    for (const [host, content] of Object.entries(answers)) {
      if (u.includes(host)) {
        const ms = delays[host] ?? 0;
        if (ms > 0) await new Promise((r) => setTimeout(r, ms));
        return {
          ok: true,
          json: () => Promise.resolve({
            id: 'chatcmpl-race',
            object: 'chat.completion',
            created: 1,
            model: 'm',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
          }),
        } as any;
      }
    }
    return origFetch(url as any, init as any);
  });
}

describe('auto:race route (/v1/chat/completions)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  beforeEach(async () => {
    const db = getDb();
    db.prepare('DELETE FROM api_keys').run();
    db.prepare('DELETE FROM requests').run();
    for (const platform of ['groq', 'cerebras', 'mistral']) {
      const r = await request(app, 'POST', '/api/keys', {
        platform,
        key: `k_${platform}_race`,
        label: 'race-test',
      });
      expect(r.status).toBe(201);
    }
  });

  afterEach(() => vi.restoreAllMocks());

  it('sends the normalized messages binding, which PII redaction rewrites before the race', () => {
    const src = readFileSync(new URL('../../routes/proxy.ts', import.meta.url), 'utf8');
    const raceAt = src.indexOf("strategyKey === 'auto:race'");
    const callAt = src.indexOf('runRace({', raceAt);
    const call = src.slice(callAt, src.indexOf('});', callAt));
    expect(call).toMatch(/\bmessages,/);
    expect(call).not.toMatch(/rawMessages|parsed\.data\.messages/);
    // PR #3 assigns `messages` from maybeRedactChatMessages above this call.
    // Once that line is in the file, it has to stay before the race.
    const assignAt = src.indexOf('const messages = maybeRedactChatMessages');
    if (assignAt !== -1) expect(assignAt).toBeLessThan(callAt);
  });

  it('lists auto:race in GET /v1/models', async () => {
    const { status, body } = await request(app, 'GET', '/v1/models', undefined, authHeaders());
    expect(status).toBe(200);
    const race = body.data.find((m: any) => m.id === 'auto:race');
    expect(race).toBeTruthy();
    expect(race.name).toMatch(/race/i);
  });

  it('returns the fastest valid contestant and sets X-Routed-Via', async () => {
    mockUpstreams(
      {
        'api.groq.com': 'from-groq',
        'api.cerebras.ai': 'from-cerebras',
        'api.mistral.ai': 'from-mistral',
      },
      new Set(),
      {
        'api.groq.com': 60,
        'api.cerebras.ai': 5,
        'api.mistral.ai': 40,
      },
    );

    const { status, body, headers } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(body.choices[0].message.content).toBe('from-cerebras');
    expect(headers.get('x-routed-via')).toMatch(/cerebras\//);
    expect(headers.get('x-race-meta')).toMatch(/raced/);
  });

  it('still returns a winner when one contestant is rate-limited', async () => {
    mockUpstreams(
      { 'api.cerebras.ai': 'cerebras-ok', 'api.mistral.ai': 'mistral-ok' },
      new Set(['api.groq.com']),
    );

    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(['cerebras-ok', 'mistral-ok']).toContain(body.choices[0].message.content);
  });

  it('returns 503 when every contestant fails', async () => {
    mockUpstreams({}, new Set(['api.groq.com', 'api.cerebras.ai', 'api.mistral.ai']));

    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(503);
    expect(body.error.type).toBe('routing_error');
    expect(body.error.message).toMatch(/auto:race/i);
  });

  it('replays the winner as SSE when stream:true', async () => {
    // Only one upstream answers so the SSE body is deterministic.
    mockUpstreams(
      { 'api.groq.com': 'streamed-winner' },
      new Set(['api.cerebras.ai', 'api.mistral.ai']),
    );

    const { status, text, headers } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(text).toContain('streamed-winner');
    expect(text).toContain('data: [DONE]');
  });

  it('returns before slower contestants finish and aborts their upstream calls', async () => {
    const signals: AbortSignal[] = [];
    const origFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation((url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      const signal = (init as RequestInit | undefined)?.signal ?? undefined;
      const respond = (content: string) => ({
        ok: true,
        json: () => Promise.resolve({
          id: 'chatcmpl-race',
          object: 'chat.completion',
          created: 1,
          model: 'm',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
        }),
      });
      if (u.includes('api.cerebras.ai')) {
        return new Promise((resolve) => setTimeout(() => resolve(respond('from-cerebras') as any), 30));
      }
      if (u.includes('api.groq.com') || u.includes('api.mistral.ai')) {
        if (signal) signals.push(signal);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(respond('slow') as any), 800);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        });
      }
      return origFetch(url as any, init as any);
    });

    const started = Date.now();
    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(body.choices[0].message.content).toBe('from-cerebras');
    expect(Date.now() - started).toBeLessThan(400);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('returns a tool-call-only completion instead of treating it as empty', async () => {
    const toolBody = {
      id: 'chatcmpl-tool',
      object: 'chat.completion',
      created: 1,
      model: 'm',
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
    const origFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('api.cerebras.ai')) return { ok: true, json: () => Promise.resolve(toolBody) } as any;
      if (u.includes('api.groq.com') || u.includes('api.mistral.ai')) {
        return { ok: false, status: 429, headers: new Headers(), text: () => Promise.resolve('rate limited') } as any;
      }
      return origFetch(url as any, init as any);
    });

    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(body.choices[0].message.tool_calls[0].function.name).toBe('get_weather');
    expect(body.choices[0].finish_reason).toBe('tool_calls');
  });

  it('replays tool calls and the real finish_reason in the SSE stream', async () => {
    const toolBody = {
      id: 'chatcmpl-tool',
      object: 'chat.completion',
      created: 1,
      model: 'm',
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
    const origFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('api.groq.com')) return { ok: true, json: () => Promise.resolve(toolBody) } as any;
      if (u.includes('api.cerebras.ai') || u.includes('api.mistral.ai')) {
        return { ok: false, status: 429, headers: new Headers(), text: () => Promise.resolve('rate limited') } as any;
      }
      return origFetch(url as any, init as any);
    });

    const { status, text, headers } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(text).toContain('get_weather');
    expect(text).toContain('"finish_reason":"tool_calls"');
    expect(text).not.toContain('"finish_reason":"stop"');
    expect(text).toContain('data: [DONE]');
  });

  it('keeps a length finish_reason in the SSE replay', async () => {
    const origFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('api.groq.com')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            id: 'chatcmpl-len',
            object: 'chat.completion',
            created: 1,
            model: 'm',
            choices: [{ index: 0, message: { role: 'assistant', content: 'partial' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
        } as any;
      }
      if (u.includes('api.cerebras.ai') || u.includes('api.mistral.ai')) {
        return { ok: false, status: 429, headers: new Headers(), text: () => Promise.resolve('rate limited') } as any;
      }
      return origFetch(url as any, init as any);
    });

    const { status, text } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(text).toContain('partial');
    expect(text).toContain('"finish_reason":"length"');
  });

  it('logs the winner latency instead of zero', async () => {
    mockUpstreams(
      { 'api.cerebras.ai': 'timed' },
      new Set(['api.groq.com', 'api.mistral.ai']),
      { 'api.cerebras.ai': 40 },
    );

    const { status } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());
    expect(status).toBe(200);

    const row = getDb().prepare(
      `SELECT latency_ms FROM requests WHERE status = 'success' AND platform = 'cerebras' ORDER BY id DESC LIMIT 1`,
    ).get() as { latency_ms: number } | undefined;
    expect(row).toBeTruthy();
    expect(row!.latency_ms).toBeGreaterThan(0);
  });

  it('records token usage for a loser that already responded, and not for an aborted loser', async () => {
    const origFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation((url, init) => {
      const u = typeof url === 'string' ? url : url.toString();
      const signal = (init as RequestInit | undefined)?.signal ?? undefined;
      if (u.includes('api.groq.com')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            id: 'chatcmpl-empty',
            object: 'chat.completion',
            created: 1,
            model: 'm',
            choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 11, completion_tokens: 0, total_tokens: 40 },
          }),
        } as any);
      }
      if (u.includes('api.cerebras.ai')) {
        return new Promise((resolve) => setTimeout(() => resolve({
          ok: true,
          json: () => Promise.resolve({
            id: 'chatcmpl-win',
            object: 'chat.completion',
            created: 1,
            model: 'm',
            choices: [{ index: 0, message: { role: 'assistant', content: 'winner' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
          }),
        } as any), 30));
      }
      if (u.includes('api.mistral.ai')) {
        return new Promise((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('should have aborted')), 800);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        });
      }
      return origFetch(url as any, init as any);
    });

    const limits = { rpm: null, rpd: null, tpm: null, tpd: null };
    const groqKey = getDb().prepare(
      `SELECT id FROM api_keys WHERE platform = 'groq' ORDER BY id DESC LIMIT 1`,
    ).get() as { id: number };
    const groqModels = getDb().prepare(
      `SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1`,
    ).all() as Array<{ model_id: string }>;
    const groqBefore = new Map(groqModels.map((m) => [
      m.model_id,
      getRateLimitStatus('groq', m.model_id, groqKey.id, 1, limits).tpm.used,
    ]));
    const mistralKey = getDb().prepare(
      `SELECT id FROM api_keys WHERE platform = 'mistral' ORDER BY id DESC LIMIT 1`,
    ).get() as { id: number };
    const mistralModels = getDb().prepare(
      `SELECT model_id FROM models WHERE platform = 'mistral' AND enabled = 1`,
    ).all() as Array<{ model_id: string }>;
    const mistralBefore = new Map(mistralModels.map((m) => [
      m.model_id,
      getRateLimitStatus('mistral', m.model_id, mistralKey.id, 1, limits).tpm.used,
    ]));

    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());
    expect(status).toBe(200);
    expect(body.choices[0].message.content).toBe('winner');

    const groq = getDb().prepare(
      `SELECT platform, model_id, key_id, org_id FROM requests WHERE platform = 'groq' ORDER BY id DESC LIMIT 1`,
    ).get() as { platform: string; model_id: string; key_id: number; org_id: number } | undefined;
    expect(groq).toBeTruthy();
    const after = getRateLimitStatus(groq!.platform, groq!.model_id, groq!.key_id, groq!.org_id, limits).tpm.used;
    expect(after - (groqBefore.get(groq!.model_id) ?? 0)).toBeGreaterThanOrEqual(40);

    const mistral = getDb().prepare(
      `SELECT platform, model_id, key_id, org_id, error FROM requests WHERE platform = 'mistral' ORDER BY id DESC LIMIT 1`,
    ).get() as { platform: string; model_id: string; key_id: number; org_id: number; error: string | null } | undefined;
    expect(mistral?.error ?? '').toMatch(/abort/i);
    const mistralAfter = getRateLimitStatus(mistral!.platform, mistral!.model_id, mistral!.key_id, mistral!.org_id, limits).tpm.used;
    expect(mistralAfter - (mistralBefore.get(mistral!.model_id) ?? 0)).toBe(0);
  });

  it('accepts auto:speculative as an alias', async () => {
    mockUpstreams({
      'api.groq.com': 'alias-ok',
      'api.cerebras.ai': 'alias-ok',
      'api.mistral.ai': 'alias-ok',
    });

    const { status, body } = await request(app, 'POST', '/v1/chat/completions', {
      model: 'auto:speculative',
      messages: [{ role: 'user', content: 'hello' }],
    }, authHeaders());

    expect(status).toBe(200);
    expect(body.choices[0].message.content).toBe('alias-ok');
  });
});
