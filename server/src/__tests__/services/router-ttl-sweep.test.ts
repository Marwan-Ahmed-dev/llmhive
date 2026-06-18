/**
 * Phase 0.2 — TTL sweep tests for two in-memory maps that grow unboundedly
 * without a proactive sweep:
 *  • stickySessionMap  in routes/proxy.ts (sessions pinned to a model)
 *  • rateLimitPenalties in services/router.ts (per-model 429 penalty counters)
 *
 * Both maps already do LAZY eviction (delete on read), but entries for inactive
 * sessions / removed models are never read again, so they linger forever.
 * These tests verify that an explicit sweep function cleans them up.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  recordRateLimitHit,
  sweepRateLimitPenalties,
  __getPenaltyMapSizeForTests,
  __resetPenaltyMapForTests,
} from '../../services/router.js';
import {
  setStickyModel,
  sweepStickySessions,
  __getStickyMapSizeForTests,
  __resetStickyMapForTests,
} from '../../routes/proxy.js';

// STICKY_TTL_MS = 30 * 60 * 1000 (30 min) — matches proxy.ts constant
const STICKY_TTL_MS = 30 * 60 * 1000;
// DECAY_INTERVAL_MS = 2 * 60 * 1000, PENALTY_PER_429 = 3 → 3 steps = 6 min to fully decay
const FULL_DECAY_MS = 3 * 2 * 60 * 1000;

describe('Phase 0.2 — TTL sweeps', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetStickyMapForTests();
    __resetPenaltyMapForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── stickySessionMap ──────────────────────────────────────────────────────

  describe('stickySessionMap sweep', () => {
    it('sweepStickySessions removes expired entries even when map size < 500', () => {
      setStickyModel([], 42, 'session-expired-1');
      setStickyModel([], 43, 'session-expired-2');
      expect(__getStickyMapSizeForTests()).toBe(2);

      vi.advanceTimersByTime(STICKY_TTL_MS + 1);
      sweepStickySessions();

      expect(__getStickyMapSizeForTests()).toBe(0);
    });

    it('sweepStickySessions keeps entries that have not yet expired', () => {
      setStickyModel([], 42, 'session-fresh');
      expect(__getStickyMapSizeForTests()).toBe(1);

      // Advance only 10 min — well within the 30-min TTL
      vi.advanceTimersByTime(10 * 60 * 1000);
      sweepStickySessions();

      expect(__getStickyMapSizeForTests()).toBe(1);
    });

    it('sweepStickySessions selectively evicts only the stale entries', () => {
      setStickyModel([], 1, 'old-session');
      vi.advanceTimersByTime(STICKY_TTL_MS + 1);   // this one expires
      setStickyModel([], 2, 'new-session');          // fresh entry added after advance

      sweepStickySessions();

      // Only the fresh session should remain
      expect(__getStickyMapSizeForTests()).toBe(1);
    });
  });

  // ── rateLimitPenalties ────────────────────────────────────────────────────

  describe('rateLimitPenalties sweep', () => {
    it('sweepRateLimitPenalties evicts fully-decayed entries for removed models', () => {
      const modelId = 888_001;
      recordRateLimitHit(modelId);
      expect(__getPenaltyMapSizeForTests()).toBe(1);

      // Advance past full decay (3 decay steps × 2 min each)
      vi.advanceTimersByTime(FULL_DECAY_MS + 1);
      // Without the sweep, the entry for model 888_001 stays in memory
      // because getPenalty(888_001) is never called (model removed from chain).
      sweepRateLimitPenalties();

      expect(__getPenaltyMapSizeForTests()).toBe(0);
    });

    it('sweepRateLimitPenalties keeps entries whose penalty has not fully decayed', () => {
      const modelId = 888_002;
      recordRateLimitHit(modelId);
      expect(__getPenaltyMapSizeForTests()).toBe(1);

      // Advance only 1 decay step → penalty drops from 3 to 2 (still > 0)
      vi.advanceTimersByTime(2 * 60 * 1000);
      sweepRateLimitPenalties();

      expect(__getPenaltyMapSizeForTests()).toBe(1);
    });
  });
});
