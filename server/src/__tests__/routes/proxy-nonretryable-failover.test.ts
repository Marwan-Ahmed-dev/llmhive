/**
 * Phase 0.5 — non-retryable provider errors must still fall over to the next
 * model in the chain (fixes #337 "Priority mode stops chain on non-retryable errors").
 *
 * Upstream: the retry loop immediately returned 502 when a provider threw an
 * error that `isRetryableError()` classified as non-retryable (e.g. 401
 * Unauthorized, plain "Invalid API key"). That aborted the entire fallback
 * chain even though the next model might respond successfully.
 *
 * New contract: a non-retryable error from provider A puts that model+key on
 * cooldown and skips the whole model, then the loop continues to provider B
 * rather than surfacing a 502 to the client.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';

// Two fake providers — set up per test so we can script error / success order.
const primaryComplete = vi.fn();
const fallbackComplete = vi.fn();

const fakePrimary = { name: 'fake-primary', chatCompletion: primaryComplete, streamChatCompletion: vi.fn() } as any;
const fakeFallback = { name: 'fake-fallback', chatCompletion: fallbackComplete, streamChatCompletion: vi.fn() } as any;

// providers.index must be mocked before any import that pulls in the router.
// Route by platform: groq → fakePrimary (throws 401), mistral → fakeFallback (succeeds).
// Platform-keyed routing is more reliable than a shared callCount when the router
// may call getProvider for multiple platforms before selecting the winner.
vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    hasProvider: () => true,
    getProvider: (platform: string) => (platform === 'groq' ? fakePrimary : fakeFallback),
    resolveProvider: (platform: string) => (platform === 'groq' ? fakePrimary : fakeFallback),
  };
});

const { createApp } = await import('../../app.js');
const { initDb, getDb, getUnifiedApiKey } = await import('../../db/index.js');
const { encrypt } = await import('../../lib/crypto.js');
const { setRoutingStrategy, __resetChainCacheForTests } = await import('../../services/router.js');

async function post(app: Express, body: any, key: string) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(raw); } catch {}
  return { status: res.status, body: json };
}

const GOOD_RESULT = {
  choices: [{ message: { role: 'assistant', content: 'from fallback' } }],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
};

describe('non-retryable provider error failover (#337)', () => {
  let app: Express;
  let key: string;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    key = getUnifiedApiKey();

    const db = getDb();
    setRoutingStrategy('priority');
    __resetChainCacheForTests();

    // Phase 1.4: encrypt + insert under the seeded "personal" org.
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted: e1, iv: iv1, authTag: at1 } = encrypt('primary-key', orgId);
    const { encrypted: e2, iv: iv2, authTag: at2 } = encrypt('fallback-key', orgId);

    // Two separate platforms so they appear as distinct chain entries.
    db.prepare(
      `INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
       VALUES (?, 'groq', 'primary', ?, ?, ?, 'healthy', 1)`
    ).run(orgId, e1, iv1, at1);

    db.prepare(
      `INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
       VALUES (?, 'mistral', 'fallback', ?, ?, ?, 'healthy', 1)`
    ).run(orgId, e2, iv2, at2);

    // Add two models in the fallback chain — groq at priority 1, mistral at priority 2.
    const groqModel = db.prepare(
      `SELECT id FROM models WHERE platform = 'groq' LIMIT 1`
    ).get() as { id: number } | undefined;
    const mistralModel = db.prepare(
      `SELECT id FROM models WHERE platform = 'mistral' LIMIT 1`
    ).get() as { id: number } | undefined;

    if (groqModel && mistralModel) {
      db.prepare(
        `INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled) VALUES (?, 1, 1)`
      ).run(groqModel.id);
      db.prepare(
        `INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled) VALUES (?, 2, 1)`
      ).run(mistralModel.id);
    }
  });

  beforeEach(() => {
    primaryComplete.mockReset();
    fallbackComplete.mockReset();
    getDb().prepare('DELETE FROM rate_limit_cooldowns').run();
    __resetChainCacheForTests();
  });

  it('falls over to the next model when primary returns a non-retryable 401', async () => {
    // Primary (groq) throws a 401 — classified as non-retryable currently
    primaryComplete.mockRejectedValueOnce(
      Object.assign(new Error('Groq API error 401: Invalid API key'), { status: 401 })
    );
    // Fallback (mistral) succeeds
    fallbackComplete.mockResolvedValueOnce(GOOD_RESULT);

    const { status, body } = await post(app, {
      messages: [{ role: 'user', content: 'hi' }],
    }, key);

    // Must return 200 from the fallback, not 502 from the primary's 401
    expect(status).toBe(200);
    expect(body?.choices?.[0]?.message?.content).toBe('from fallback');
  });
});
