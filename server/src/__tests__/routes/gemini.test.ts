import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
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

describe('Native Google Gemini /v1beta wire protocol (Phase 3)', () => {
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

  it('enforces auth across Bearer, x-goog-api-key, and ?key= and lists /v1beta/models', async () => {
    const unauth = await req(app, 'GET', '/v1beta/models');
    expect(unauth.status).toBe(401);

    const key = getUnifiedApiKey();
    const viaBearer = await req(app, 'GET', '/v1beta/models', undefined, { Authorization: `Bearer ${key}` });
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.body.models[0].name).toBe('models/auto');

    const viaHeader = await req(app, 'GET', '/v1beta/models', undefined, { 'x-goog-api-key': key });
    expect(viaHeader.status).toBe(200);

    const viaQuery = await req(app, 'GET', `/v1beta/models?key=${encodeURIComponent(key)}`);
    expect(viaQuery.status).toBe(200);
  });

  it('handles :generateContent, :streamGenerateContent (SSE & JSON array), and :countTokens', async () => {
    const key = getUnifiedApiKey();
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_gem_test', label: 'g' }, {}, dashToken);
    const model = getDb().prepare("SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { model_id: string };

    vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'gm1',
      object: 'chat.completion',
      created: 1,
      model: model.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'hello from gemini shim' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11 },
    });
    vi.spyOn(providers.getProvider('groq')!, 'streamChatCompletion').mockImplementation(async function* () {
      yield {
        id: 'gs1',
        object: 'chat.completion.chunk',
        created: 1,
        model: model.model_id,
        choices: [{ index: 0, delta: { content: 'part1 ' }, finish_reason: null }],
      };
      yield {
        id: 'gs1',
        object: 'chat.completion.chunk',
        created: 1,
        model: model.model_id,
        choices: [{ index: 0, delta: { content: 'part2' }, finish_reason: 'stop' }],
      };
    });

    const gen = await req(app, 'POST', `/v1beta/models/${model.model_id}:generateContent`, {
      systemInstruction: { parts: [{ text: 'Be helpful.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Say hi' }] }],
    }, { 'x-goog-api-key': key });
    expect(gen.status).toBe(200);
    expect(gen.body.candidates[0].content.parts[0].text).toBe('hello from gemini shim');
    expect(gen.body.usageMetadata.totalTokenCount).toBe(11);

    const sse = await req(app, 'POST', `/v1beta/models/${model.model_id}:streamGenerateContent?alt=sse`, {
      contents: [{ role: 'user', parts: [{ text: 'Stream hi' }] }],
    }, { 'x-goog-api-key': key });
    expect(sse.status).toBe(200);
    expect(sse.raw).toContain('data: ');
    expect(sse.raw).toContain('part1 ');
    expect(sse.raw).toContain('part2');

    const arr = await req(app, 'POST', `/v1beta/models/${model.model_id}:streamGenerateContent`, {
      contents: [{ role: 'user', parts: [{ text: 'Array hi' }] }],
    }, { 'x-goog-api-key': key });
    expect(arr.status).toBe(200);
    expect(Array.isArray(arr.body)).toBe(true);
    expect(arr.body.length).toBe(2);

    const cnt = await req(app, 'POST', `/v1beta/models/${model.model_id}:countTokens`, {
      contents: [{ role: 'user', parts: [{ text: 'hello world test prompt' }] }],
    }, { 'x-goog-api-key': key });
    expect(cnt.status).toBe(200);
    expect(cnt.body.totalTokens).toBeGreaterThan(0);
  });
});
