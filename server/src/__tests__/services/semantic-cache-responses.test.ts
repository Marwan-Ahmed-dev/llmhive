// Phase 6.2 — Semantic cache wire-in test for the OpenAI Responses
// API surface (/v1/responses). Mirrors semantic-cache-proxy.test.ts
// (which covers /v1/chat/completions) but for the Responses shim.
//
// /v1/responses auto-routes (no client model pinning), and the router
// is non-deterministic across calls (different models get picked each
// time). Testing the cache-hit path here would require either mocking
// the router or pre-seeding the cache for every model in the chain.
// Instead, this file focuses on what the responses-specific wire-in
// adds: confirming the cache code path is reached, and that the
// documented bypass conditions (streaming, tool-bearing) still apply.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { cacheStats, __resetSemanticCacheForTests } from '../../services/semantic-cache.js';
import { __resetParallelGateForTests } from '../../services/parallel-gate.js';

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
  choices: [{ message: { role: 'assistant', content: 'fresh answer' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

async function postResponses(app: Express, body: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}/v1/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text };
}

describe('Phase 6.2 — Semantic cache wire-in (/v1/responses)', () => {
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

  it('writes the response to the cache on a successful non-streaming, non-tool request', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD);
    const before = cacheStats();

    const r = await postResponses(app, { model: 'llama-3.3-70b-versatile', input: 'What is 2+2?' });
    expect(r.status).toBe(200);
    expect(chatCompletion).toHaveBeenCalledTimes(1);

    // The cache write is fire-and-forget; give it a moment to settle.
    await new Promise((res) => setTimeout(res, 50));

    const rows = getDb().prepare('SELECT org_id, model, prompt_hash FROM semantic_cache').all() as any[];
    expect(rows.length).toBeGreaterThan(0);
    // Every row must be scoped to the personal org (org_id 1) — the
    // per-org isolation contract (Phase 1.10).
    expect(rows.every((r) => r.org_id === 1)).toBe(true);
    // The cache miss counter must have advanced (we did a lookup before
    // the row was written).
    const after = cacheStats();
    expect(after.misses).toBeGreaterThan(before.misses);
  });

  it('skips the cache on streaming responses requests', async () => {
    async function* goodStream() {
      yield { choices: [{ delta: { content: 'streamed' } }] };
    }
    streamChatCompletion.mockReturnValueOnce(goodStream());

    const before = cacheStats();
    const r = await postResponses(app, { model: 'llama-3.3-70b-versatile', input: 'streaming test', stream: true });
    expect(r.status).toBe(200);
    expect(streamChatCompletion).toHaveBeenCalled();
    // No cache lookup should have been performed for the streaming path.
    await new Promise((res) => setTimeout(res, 50));
    const after = cacheStats();
    expect(after.misses + after.hits).toBe(before.misses + before.hits);
  });

  it('skips the cache on tool-bearing responses requests', async () => {
    chatCompletion.mockResolvedValueOnce({
      choices: [{ message: { role: 'assistant', content: 'live answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

    const before = cacheStats();
    const r = await postResponses(app, {
      model: 'llama-3.3-70b-versatile', input: 'tool test',
      tools: [{ type: 'function', name: 'noop', parameters: {} }],
    });
    expect(r.status).toBe(200);
    expect(chatCompletion).toHaveBeenCalled();
    // No cache lookup should have been performed for the tool path.
    await new Promise((res) => setTimeout(res, 50));
    const after = cacheStats();
    expect(after.misses + after.hits).toBe(before.misses + before.hits);
  });
});
