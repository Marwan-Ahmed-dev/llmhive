// Phase 6.2 — Semantic cache wire-in test (server-side).
//
// The semantic-cache service has its own unit test (9 tests). This file
// covers the integration with the proxy: a non-streaming chat request
// that hits the cache should skip the upstream provider call on the
// second request, and a streaming or tool-bearing request should
// bypass the cache entirely.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { cacheSet } from '../../services/semantic-cache.js';
import { __resetSemanticCacheForTests } from '../../services/semantic-cache.js';
import { __resetParallelGateForTests } from '../../services/parallel-gate.js';
import { getDefaultEmbedder } from '../../services/semantic-cache-embedder.js';

const chatCompletion = vi.fn();
const streamChatCompletion = vi.fn();
const fakeProvider = { name: 'fake', chatCompletion, streamChatCompletion } as any;

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    getProvider: () => fakeProvider,
    resolveProvider: () => fakeProvider,
  };
});

const GOOD = {
  choices: [{ message: { role: 'assistant', content: 'hello back' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
};

async function post(app: Express, body: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}`, ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Phase 6.2 — Semantic cache wire-in (proxy integration)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();

    const db = getDb();
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted, iv, authTag } = encrypt('test-key', orgId);
    db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, 'groq', 'test', ?, ?, ?, 'healthy', 1)
    `).run(orgId, encrypted, iv, authTag);
  });

  beforeEach(() => {
    chatCompletion.mockReset();
    streamChatCompletion.mockReset();
    __resetSemanticCacheForTests();
    __resetParallelGateForTests();
    getDb().prepare('DELETE FROM semantic_cache').run();
  });

  it('getDefaultEmbedder is a function (or null when no family configured)', () => {
    const e = getDefaultEmbedder();
    // Either a real function (operator has an embedding model) or null
    // (cache falls back to exact-hash only). Either is acceptable.
    expect(e === null || typeof e === 'function').toBe(true);
  });

  it('returns the cached response on a cache hit (no upstream call)', async () => {
    // Pre-seed the cache.
    const prompt = 'What is the capital of France?';
    await cacheSet({
      orgId: 1, // personal org id is 1 in :memory: bootstrap
      model: 'llama-3.3-70b-versatile',
      prompt: `user:${prompt}`,
      response: { id: 'cached', object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'cached answer' }, finish_reason: 'stop' }] },
    });

    const { status, body } = await post(app, {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
    });

    if (status !== 200) console.error('DEBUG 502 body:', JSON.stringify(body, null, 2));
    expect(status).toBe(200);
    expect(body.choices[0].message.content).toBe('cached answer');
    // Upstream should NOT have been called.
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it('skips the cache on streaming requests', async () => {
    // Streaming path uses streamChatCompletion, not chatCompletion.
    async function* goodStream() {
      yield { choices: [{ delta: { content: 'streamed ' } }] };
      yield { choices: [{ delta: { content: 'answer' } }] };
    }
    streamChatCompletion.mockReturnValueOnce(goodStream());

    // Even if a cache entry exists, streaming should bypass it.
    const prompt = 'streaming test';
    await cacheSet({
      orgId: 1, model: 'llama-3.3-70b-versatile', prompt: `user:${prompt}`,
      response: { id: 'cached', choices: [{ message: { content: 'should not be returned' } }] },
    });

    const { status, body } = await post(app, {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      stream: true,
    });

    expect(status).toBe(200);
    // The cached entry must NOT be returned — body should either be
    // an SSE body (parseable as text) or contain the upstream's content.
    const text = JSON.stringify(body);
    expect(text).not.toContain('should not be returned');
    // The upstream stream should have been called.
    expect(streamChatCompletion).toHaveBeenCalled();
  });

  it('skips the cache on tool-bearing requests', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD);

    const prompt = 'tool test';
    await cacheSet({
      orgId: 1, model: 'llama-3.3-70b-versatile', prompt: `user:${prompt}`,
      response: { id: 'cached', choices: [{ message: { content: 'should not be returned' } }] },
    });

    const { status, body } = await post(app, {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      tools: [{ type: 'function', function: { name: 'noop', parameters: {} } }],
    });

    expect(status).toBe(200);
    const text = (body?.choices?.[0]?.message?.content) ?? '';
    expect(text).not.toBe('should not be returned');
    expect(chatCompletion).toHaveBeenCalled();
  });
});
