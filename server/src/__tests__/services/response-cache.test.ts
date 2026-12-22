import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import {
  computeResponseCacheKey,
  getCachedResponse,
  setCachedResponse,
  setResponseCacheConfig,
} from '../../services/response-cache.js';
import * as providers from '../../providers/index.js';

async function req(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, dashToken = '') {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) && !('Authorization' in headers) && dashToken ? { Authorization: `Bearer ${dashToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, headers: res.headers };
}

describe('Exact response cache (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('isolates cache entries by org and expires after TTL', () => {
    setResponseCacheConfig(1, { enabled: true, ttlSeconds: 10 });
    const k1 = computeResponseCacheKey({ orgId: 1, model: 'm1', messages: [{ role: 'user', content: 'hi' }] });
    const k2 = computeResponseCacheKey({ orgId: 2, model: 'm1', messages: [{ role: 'user', content: 'hi' }] });
    expect(k1).not.toBe(k2);

    const now = Date.now();
    setCachedResponse(1, k1, 'm1', { ok: 1 }, 5, 3, now);
    expect(getCachedResponse(2, k1, now)).toBeNull();
    expect(getCachedResponse(1, k1, now + 1000)?.body).toEqual({ ok: 1 });
    expect(getCachedResponse(1, k1, now + 15_000)).toBeNull();
  });

  it('serves X-Cache: HIT on repeated prompt, respects no-cache, and exposes stats/clear routes', async () => {
    await req(app, 'PUT', '/api/settings/cache', { enabled: true, ttlSeconds: 60 }, {}, dashToken);
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_cache_test', label: 'c' }, {}, dashToken);
    const groqModel = getDb().prepare("SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { model_id: string };
    const spy = vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'c1',
      object: 'chat.completion',
      created: 1,
      model: groqModel.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'cached answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
    });

    const payload = { model: groqModel.model_id, temperature: 0, messages: [{ role: 'user', content: 'What is 2+2?' }] };
    const hdr = { Authorization: `Bearer ${getUnifiedApiKey()}` };

    const first = await req(app, 'POST', '/v1/chat/completions', payload, hdr);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-cache')).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);

    const second = await req(app, 'POST', '/v1/chat/completions', payload, hdr);
    expect(second.status).toBe(200);
    expect(second.headers.get('x-cache')).toBe('HIT');
    expect(second.body.choices[0].message.content).toBe('cached answer');
    expect(spy).toHaveBeenCalledTimes(1);

    // Cache-Control: no-cache bypasses cache.
    const bypassed = await req(app, 'POST', '/v1/chat/completions', payload, { ...hdr, 'Cache-Control': 'no-cache' });
    expect(bypassed.status).toBe(200);
    expect(bypassed.headers.get('x-cache')).toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);

    const stats = await req(app, 'GET', '/api/cache/stats', undefined, {}, dashToken);
    expect(stats.status).toBe(200);
    expect(stats.body.entries).toBe(1);
    expect(stats.body.totalHits).toBe(1);
    expect(stats.body.estimatedTokensSaved).toBe(20);

    const cleared = await req(app, 'DELETE', '/api/cache', undefined, {}, dashToken);
    expect(cleared.status).toBe(200);
    expect(cleared.body.cleared).toBe(1);

    spy.mockRestore();
  });
});
