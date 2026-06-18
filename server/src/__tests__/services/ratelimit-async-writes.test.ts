// Phase 0.1: rate-limit writes must come off the hot request path.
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

function removeDbFile(dbPath: string) {
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // best-effort
    }
  }
}

describe('rate-limit async writes (Phase 0.1)', () => {
  let testId: number;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    // Use a real file so we can verify SQLite-side state. :memory: is fine too
    // but a file makes the "flushed rows are queryable" assertion unambiguous.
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

    recordRequest('groq', `async-${testId}`, testId);

    // Hot path must be a pure queue push — zero DB statements prepared.
    expect(prepareSpy).not.toHaveBeenCalled();
    expect(__getUsageQueueSizeForTests()).toBe(1);

    prepareSpy.mockRestore();
  });

  it('recordTokens does not call SQLite synchronously', () => {
    const db = getDb();
    const prepareSpy = vi.spyOn(db, 'prepare');

    recordTokens('groq', `async-${testId}`, testId, 1234);

    expect(prepareSpy).not.toHaveBeenCalled();
    expect(__getUsageQueueSizeForTests()).toBe(1);

    prepareSpy.mockRestore();
  });

  it('canMakeRequest sees a queued (un-flushed) recordRequest in the same tick', () => {
    const platform = 'groq';
    const model = `consistency-${testId}`;
    const limits = { rpm: 1, rpd: null, tpm: null, tpd: null };

    // Before any record, room for 1 request.
    expect(canMakeRequest(platform, model, testId, limits)).toBe(true);

    recordRequest(platform, model, testId);

    // The write is still in the queue (not flushed), but the limiter must
    // already count it — otherwise the router would burst past the RPM cap.
    expect(__getUsageQueueSizeForTests()).toBeGreaterThan(0);
    expect(canMakeRequest(platform, model, testId, limits)).toBe(false);
  });

  it('canUseTokens sees a queued (un-flushed) recordTokens in the same tick', () => {
    const platform = 'cerebras';
    const model = `consistency-${testId}`;
    const limits = { tpm: 1000, tpd: null };

    expect(canUseTokens(platform, model, testId, 500, limits)).toBe(true);

    recordTokens(platform, model, testId, 600);

    expect(__getUsageQueueSizeForTests()).toBeGreaterThan(0);
    // 600 already used; 500 more would exceed 1000.
    expect(canUseTokens(platform, model, testId, 500, limits)).toBe(false);
  });

  it('flushPendingUsageWrites persists everything queued and empties the queue', async () => {
    const platform = 'openrouter';
    const model = `flush-${testId}`;

    recordRequest(platform, model, testId);
    recordRequest(platform, model, testId);
    recordTokens(platform, model, testId, 500);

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
        WHERE platform = ? AND model_id = ? AND key_id = ?
      `)
      .get(platform, model, testId) as { rows: number; reqs: number; tokens: number };

    expect(row.rows).toBe(3);
    expect(row.reqs).toBe(2);
    expect(row.tokens).toBe(500);
  });

  it('prune of stale rows is debounced — not invoked on every write', async () => {
    const platform = 'groq';
    const model = `prune-${testId}`;

    // 50 writes in a tight loop: previously each call did an INSERT + DELETE.
    // Post-refactor, the DELETE side should fire at most once per flush.
    for (let i = 0; i < 50; i++) recordRequest(platform, model, testId);
    await flushPendingUsageWrites();

    // Prune is allowed to run zero or one time during a single flush burst.
    expect(__getUsagePruneCountForTests()).toBeLessThanOrEqual(1);
  });
});
