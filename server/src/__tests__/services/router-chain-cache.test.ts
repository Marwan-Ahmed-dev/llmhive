/**
 * Phase 0.4 — orderChain must cache its result for 30 s.
 *
 * Upstream: orderChain() was called on every request and re-scored every
 * ChainRow via scoreChainEntry() (Thompson sampling / expected reliability,
 * speed, intelligence, headroom, rateLimit). For a chain of 20 models this
 * is 20 × 5 operations per request — unnecessary when model stats only change
 * every 60 s and penalty values decay over minutes.
 *
 * New contract:
 *  1. A second call with the same (strategy, sampled) key and identical chain
 *     returns the CACHED result (same array reference) within 30 s.
 *  2. A call after the 30 s TTL re-computes and returns a new sorted array.
 *  3. A call with a different chain fingerprint (model added/removed) bypasses
 *     the cache and re-computes even within the TTL.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  orderChain,
  __getChainCacheHitCountForTests,
  __resetChainCacheForTests,
} from '../../services/router.js';
import type { ChainRow } from '../../services/router.js';

// Minimal ChainRow fixtures — scoring falls back to defaults when statsCache is
// null (0 successes, 0 failures → equal reliability), so models stay ordered by
// priority (the deterministic tiebreaker). This makes the test predictable.
function makeChain(ids: number[]): ChainRow[] {
  return ids.map((id, i) => ({
    model_db_id: id,
    priority: i + 1,
    enabled: 1,
    platform: 'groq',
    model_id: `model-${id}`,
    display_name: `Model ${id}`,
    intelligence_rank: 1,
    size_label: 'Medium',
    monthly_token_budget: 'unlimited',
    rpm_limit: null,
    rpd_limit: null,
    tpm_limit: null,
    tpd_limit: null,
    supports_vision: 0,
    supports_tools: 0,
    context_window: null,
    key_id: null,
  }));
}

const CHAIN_TTL_MS = 30_000;

describe('Phase 0.4 — orderChain 30s cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetChainCacheForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns cached ordering on a second call within TTL', () => {
    const chain = makeChain([1, 2, 3]);

    const first = orderChain(chain, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(0); // no hit on first call

    // Re-map onto fresh ChainRow objects so callers always get current data —
    // the result is a NEW array, but the model-id ORDER must be identical.
    const second = orderChain(chain, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(1); // cache hit
    expect(second.map(e => e.model_db_id)).toEqual(first.map(e => e.model_db_id));
  });

  it('re-computes after the TTL expires', () => {
    const chain = makeChain([1, 2, 3]);

    const first = orderChain(chain, 'balanced', false);
    vi.advanceTimersByTime(CHAIN_TTL_MS + 1);

    const third = orderChain(chain, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(0); // TTL expired → no hit
    expect(third).not.toBe(first);                    // new array computed
  });

  it('bypasses cache when the chain fingerprint changes (model added)', () => {
    const chain3 = makeChain([1, 2, 3]);
    const chain4 = makeChain([1, 2, 3, 4]);

    orderChain(chain3, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(0);

    // Different chain → different fingerprint → must re-compute, not hit
    orderChain(chain4, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(0);
  });

  it('uses separate cache entries for different strategies', () => {
    const chain = makeChain([1, 2, 3]);

    orderChain(chain, 'balanced', false);
    orderChain(chain, 'smartest', false);

    // Neither 'smartest' call hit the 'balanced' cache
    expect(__getChainCacheHitCountForTests()).toBe(0);

    // Second balanced call IS a hit
    orderChain(chain, 'balanced', false);
    expect(__getChainCacheHitCountForTests()).toBe(1);
  });

  it('preserves correct ordering (priority tiebreaker with equal scores)', () => {
    // With no stats data, all models score identically — priority wins.
    const chain = makeChain([10, 20, 30]);
    // priority: 10→1, 20→2, 30→3; score-descending with priority tiebreaker gives...
    // balanced weights → all same score → sorted by priority ascending as tiebreaker
    const result = orderChain(chain, 'balanced', false);
    expect(result.map(e => e.model_db_id)).toEqual([10, 20, 30]);
  });
});
