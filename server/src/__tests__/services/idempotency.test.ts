import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import {
  claimIdempotency,
  computeIdempotencyFingerprint,
  hashIdempotencyKey,
  storeIdempotencyResult,
} from '../../services/idempotency.js';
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

describe('Idempotency-Key support (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('isolates claims by org and expires past TTL', () => {
    const kh = hashIdempotencyKey('k-unit');
    const fp = computeIdempotencyFingerprint({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    const now = Date.now();
    storeIdempotencyResult(1, kh, fp, 200, { ok: true }, now);

    expect(claimIdempotency(2, kh, fp, now).kind).toBe('miss');
    expect(claimIdempotency(1, kh, fp, now + 1000)).toEqual({ kind: 'replay', status: 200, body: { ok: true } });
    expect(claimIdempotency(1, kh, fp, now + 25 * 60 * 60 * 1000).kind).toBe('miss');
  });

  it('replays verbatim with Idempotency-Replayed: true and 409s on payload mismatch', async () => {
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_idem_test', label: 'i' }, {}, dashToken);
    const groqModel = getDb().prepare("SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { model_id: string };
    const spy = vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'id-1',
      object: 'chat.completion',
      created: 1,
      model: groqModel.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'once' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    });

    const hdr = { Authorization: `Bearer ${getUnifiedApiKey()}`, 'Idempotency-Key': 'req-123' };
    const payload = { model: groqModel.model_id, messages: [{ role: 'user', content: 'ping' }] };

    const first = await req(app, 'POST', '/v1/chat/completions', payload, hdr);
    expect(first.status).toBe(200);
    expect(first.headers.get('idempotency-replayed')).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);

    const replay = await req(app, 'POST', '/v1/chat/completions', payload, hdr);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.body.choices[0].message.content).toBe('once');
    expect(spy).toHaveBeenCalledTimes(1);

    const conflict = await req(app, 'POST', '/v1/chat/completions', {
      model: groqModel.model_id,
      messages: [{ role: 'user', content: 'different prompt' }],
    }, hdr);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_key_conflict');
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockRestore();
  });
});
