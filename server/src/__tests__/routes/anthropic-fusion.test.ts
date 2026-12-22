import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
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
  return { status: res.status, body: json, raw: text };
}

describe('Anthropic /v1/messages fusion support (Phase 3)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs fusion for model=fusion on /v1/messages (non-stream & SSE)', async () => {
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_ant_fus_1', label: 'g' }, {}, dashToken);
    vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'af-1',
      object: 'chat.completion',
      created: 1,
      model: 'mock',
      choices: [{ index: 0, message: { role: 'assistant', content: 'synthesized anthropic text' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
    });

    const hdr = { 'x-api-key': getUnifiedApiKey() };
    const jsonRes = await req(app, 'POST', '/v1/messages', {
      model: 'fusion',
      max_tokens: 256,
      messages: [{ role: 'user', content: 'Combine perspectives' }],
    }, hdr);
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.type).toBe('message');
    expect(jsonRes.body.content[0].text).toBe('synthesized anthropic text');

    const sseRes = await req(app, 'POST', '/v1/messages', {
      model: 'fusion',
      max_tokens: 256,
      stream: true,
      messages: [{ role: 'user', content: 'Stream fusion' }],
    }, hdr);
    expect(sseRes.status).toBe(200);
    expect(sseRes.raw).toContain('event: message_start');
    expect(sseRes.raw).toContain('synthesized anthropic text');
    expect(sseRes.raw).toContain('event: message_stop');
  });
});
