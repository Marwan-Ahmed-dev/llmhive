/**
 * Phase 0.8 — 429 penalty constants must be configurable via env vars.
 *
 * Upstream: PENALTY_PER_429, MAX_PENALTY, DECAY_INTERVAL_MINUTES, and
 * DECAY_AMOUNT were module-level literals. Operators who wanted to tune the
 * penalty aggressiveness had to patch router.ts.
 *
 * New contract: each constant reads from its matching env var at CALL TIME
 * (not module load time) so vi.stubEnv / process.env changes take effect
 * without re-importing the module.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  recordRateLimitHit,
  getPenalty,
  __resetPenaltyMapForTests,
} from '../../services/router.js';
import { initDb } from '../../db/index.js';

describe('Phase 0.8 — configurable penalty decay', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    __resetPenaltyMapForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    __resetPenaltyMapForTests();
  });

  it('uses default PENALTY_PER_429=3 when env var is absent', () => {
    delete process.env.PENALTY_PER_429;
    recordRateLimitHit(1);
    expect(getPenalty(1)).toBe(3);
  });

  it('respects PENALTY_PER_429 env var', () => {
    vi.stubEnv('PENALTY_PER_429', '5');
    recordRateLimitHit(1);
    expect(getPenalty(1)).toBe(5);
  });

  it('uses default MAX_PENALTY=10 — penalty never exceeds cap', () => {
    delete process.env.PENALTY_PER_429;
    delete process.env.MAX_PENALTY;
    // With default per=3, cap=10: need 4 hits to reach 12 → capped at 10
    for (let i = 0; i < 4; i++) recordRateLimitHit(1);
    expect(getPenalty(1)).toBe(10);
  });

  it('respects MAX_PENALTY env var', () => {
    vi.stubEnv('PENALTY_PER_429', '4');
    vi.stubEnv('MAX_PENALTY', '6');
    // 2 hits × 4 = 8, capped at 6
    recordRateLimitHit(1);
    recordRateLimitHit(1);
    expect(getPenalty(1)).toBe(6);
  });

  it('uses default DECAY_INTERVAL_MINUTES=2 — penalty decays after 2 min', () => {
    delete process.env.DECAY_INTERVAL_MINUTES;
    delete process.env.DECAY_AMOUNT;
    delete process.env.PENALTY_PER_429;
    recordRateLimitHit(1);
    expect(getPenalty(1)).toBe(3); // 3 immediately
    vi.advanceTimersByTime(2 * 60 * 1000 + 1); // just past one decay interval
    expect(getPenalty(1)).toBe(2); // 3 - 1 decay step = 2
  });

  it('respects DECAY_INTERVAL_MINUTES env var', () => {
    vi.stubEnv('PENALTY_PER_429', '3');
    vi.stubEnv('DECAY_INTERVAL_MINUTES', '5');
    vi.stubEnv('DECAY_AMOUNT', '1');
    recordRateLimitHit(1);
    vi.advanceTimersByTime(2 * 60 * 1000 + 1); // 2 min → no decay yet (interval is 5 min)
    expect(getPenalty(1)).toBe(3);
    vi.advanceTimersByTime(3 * 60 * 1000); // now past 5 min
    expect(getPenalty(1)).toBe(2); // one decay step
  });

  it('respects DECAY_AMOUNT env var', () => {
    vi.stubEnv('PENALTY_PER_429', '6');
    vi.stubEnv('DECAY_INTERVAL_MINUTES', '2');
    vi.stubEnv('DECAY_AMOUNT', '3');
    recordRateLimitHit(1);
    vi.advanceTimersByTime(2 * 60 * 1000 + 1);
    expect(getPenalty(1)).toBe(3); // 6 - 3 = 3
  });
});
