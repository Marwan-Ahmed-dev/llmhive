// Phase 0.1: rate-limit writes must come off the hot request path.
// Phase 1.5: ledger rows are now per-org (org_id is part of the row).
//
// Upstream `recordUsage()` (services/ratelimit.ts:49-54) ran an INSERT and a
// DELETE on SQLite synchronously for every recorded request/token usage event.
// That's a per-request hit on the event loop that puts a floor on tail latency
// under sustained load. This suite locks in the new contract:
//
//   1. recordRequest / recordTokens do NOT touch SQLite synchronously
//   2. canMakeRequest / canUseTokens still see the write in the same tick
//      (so the router's quota math stays correct between writes and flushes)
//   3. flushPendingUsageWrites() persists everything queued, deterministically
//   4. the "prune stale rows" DELETE is debounced — not run on every write
//   5. org_id is part of every persisted row (Phase 1.5)
//
// Tests must be deterministic on a serial in-memory SQLite (vitest fileParallelism=false).

import fs from 'fs';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  canMakeRequest,
  canUseTokens,
  recordRequest,
  recordTokens,
  flushPendingUsageWrites,
  __resetUsageQueueForTests,
  __getUsageQueueSizeForTests,
  __getUsagePruneCountForTests,
  __resetUsagePruneCountForTests,
} from '../../services/ratelimit.js';

const TEST_DB_PATH = `/tmp/llmhive-ratelimit-async-${Date.now()}-${Math.random()}.db`;
const TEST_ORG = 1;

function removeDbFile(dbPath: string) {
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // best-effort
    }
  }
}

describe('rate-limit async writes (Phase 0.1 / 1.5 per-org)', () => {
  let testId: number;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(TEST_DB_PATH);
  });

  afterAll(() => {
    try { getDb().close(); } catch { /* ignore */ }
    removeDbFile(TEST_DB_PATH);
  });

  beforeEach(() => {
    testId = Math.floor(Math.random() * 1_000_000);
    __resetUsageQueueForTests();
    __resetUsagePruneCountForTests();
  });

  it('recordRequest does not call SQLite synchronously', () => {
    const db = getDb();
    const prepareSpy = vi.spyOn(db, 'prepare');

    recordRequest('groq', `async-${testId}`, testId, TEST_ORG);

    expect(prepareSpy).not.toHaveBeenCalled();
    expect(__getUsageQueueSizeForTests()).toBe(1);

    prepareSpy.mockRestore();
  });

  it('recordTokens does not call SQLite synchronously', () => {
    const db = getDb();
    const prepareSpy = vi.spyOn(db, 'prepare');

    recordTokens('groq', `async-${testId}`, testId, TEST_ORG, 1234);

    expect(prepareSpy).not.toHaveBeenCalled();
    expect(__getUsageQueueSizeForTests()).toBe(1);

    prepareSpy.mockRestore();
  });

  it('canMakeRequest sees a queued (un-flushed) recordRequest in the same tick', () => {
    const platform = 'groq';
    const model = `consistency-${testId}`;
    const limits = { rpm: 1, rpd: null, tpm: null, tpd: null };

    expect(canMakeRequest(platform, model, testId, TEST_ORG, limits)).toBe(true);

    recordRequest(platform, model, testId, TEST_ORG);

    expect(__getUsageQueueSizeForTests()).toBeGreaterThan(0);
    expect(canMakeRequest(platform, model, testId, TEST_ORG, limits)).toBe(false);
  });

  it('canUseTokens sees a queued (un-flushed) recordTokens in the same tick', () => {
    const platform = 'cerebras';
    const model = `consistency-${testId}`;
    const limits = { tpm: 1000, tpd: null };

    expect(canUseTokens(platform, model, testId, TEST_ORG, 500, limits)).toBe(true);

    recordTokens(platform, model, testId, TEST_ORG, 600);

    expect(__getUsageQueueSizeForTests()).toBeGreaterThan(0);
    expect(canUseTokens(platform, model, testId, TEST_ORG, 500, limits)).toBe(false);
  });

  it('flushPendingUsageWrites persists everything queued and empties the queue', async () => {
    const platform = 'openrouter';
    const model = `flush-${testId}`;

    recordRequest(platform, model, testId, TEST_ORG);
    recordRequest(platform, model, testId, TEST_ORG);
    recordTokens(platform, model, testId, TEST_ORG, 500);

    expect(__getUsageQueueSizeForTests()).toBe(3);

    await flushPendingUsageWrites();

    expect(__getUsageQueueSizeForTests()).toBe(0);

    const db = getDb();
    const row = db
      .prepare(`
        SELECT
          COUNT(*) AS rows,
          COALESCE(SUM(CASE WHEN kind = 'request' THEN 1 ELSE 0 END), 0) AS reqs,
          COALESCE(SUM(CASE WHEN kind = 'tokens'  THEN tokens ELSE 0 END), 0) AS tokens
        FROM rate_limit_usage
        WHERE platform = ? AND model_id = ? AND key_id = ? AND org_id = ?
      `)
      .get(platform, model, testId, TEST_ORG) as { rows: number; reqs: number; tokens: number };

    expect(row.rows).toBe(3);
    expect(row.reqs).toBe(2);
    expect(row.tokens).toBe(500);
  });

  it('persisted rows carry org_id (Phase 1.5 — per-org ledger)', async () => {
    const platform = 'groq';
    const model = `orgtag-${testId}`;

    recordRequest(platform, model, testId, TEST_ORG);
    await flushPendingUsageWrites();

    const row = getDb()
      .prepare('SELECT org_id FROM rate_limit_usage WHERE model_id = ? LIMIT 1')
      .get(model) as { org_id: number };
    expect(row.org_id).toBe(TEST_ORG);
  });

  it('prune of stale rows is debounced — not invoked on every write', async () => {
    const platform = 'groq';
    const model = `prune-${testId}`;

    for (let i = 0; i < 50; i++) recordRequest(platform, model, testId, TEST_ORG);
    await flushPendingUsageWrites();

    expect(__getUsagePruneCountForTests()).toBeLessThanOrEqual(1);
  });
});
