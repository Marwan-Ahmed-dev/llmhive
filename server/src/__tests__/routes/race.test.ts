/**
 * C7 — auto:race wired through POST /v1/chat/completions.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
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
