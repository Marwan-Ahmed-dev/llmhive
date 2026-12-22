import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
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
  return { status: res.status, body: json, headers: res.headers, raw: text };
}

describe('Ollama /api/generate, /api/tags, and /api/version (Phase 3)', () => {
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

  it('serves /api/tags and /api/version with Cache-Control: no-store and no ETag', async () => {
    const tags = await req(app, 'GET', '/api/tags');
    expect(tags.status).toBe(200);
    expect(tags.headers.get('cache-control')).toBe('no-store');
    expect(tags.headers.get('etag')).toBeNull();
    expect(Array.isArray(tags.body.models)).toBe(true);

    const ver = await req(app, 'GET', '/api/version');
    expect(ver.status).toBe(200);
    expect(ver.headers.get('cache-control')).toBe('no-store');
    expect(ver.body.version).toContain('llmhive');
  });

  it('supports POST /api/generate non-stream and NDJSON stream', async () => {
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_ollama_gen', label: 'o' }, {}, dashToken);
    const model = getDb().prepare("SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { model_id: string };

    vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'ol-1',
      object: 'chat.completion',
      created: 1,
      model: model.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'generated reply' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    });
    vi.spyOn(providers.getProvider('groq')!, 'streamChatCompletion').mockImplementation(async function* () {
      yield {
        id: 'ol-s1',
        object: 'chat.completion.chunk',
        created: 1,
        model: model.model_id,
        choices: [{ index: 0, delta: { content: 'chunk-a ' }, finish_reason: null }],
      };
      yield {
        id: 'ol-s1',
        object: 'chat.completion.chunk',
        created: 1,
        model: model.model_id,
        choices: [{ index: 0, delta: { content: 'chunk-b' }, finish_reason: 'stop' }],
      };
    });

    const jsonRes = await req(app, 'POST', '/api/generate', {
      model: model.model_id,
      prompt: 'say hi',
      stream: false,
    });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.response).toBe('generated reply');
    expect(jsonRes.body.done).toBe(true);

    const streamRes = await req(app, 'POST', '/api/generate', {
      model: model.model_id,
      prompt: 'stream hi',
      stream: true,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toContain('application/x-ndjson');
    expect(streamRes.raw).toContain('chunk-a ');
    expect(streamRes.raw).toContain('"done":true');
  });
});
