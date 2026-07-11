// Phase 2.8 — Provider-level parallel request gating.
//
// Some providers throttle HARD on concurrent requests (Ollama Cloud
// Free, Vercel AI Gateway free tier, anything behind a shared reverse
// proxy). Previously the proxy's per-minute rate-limit ledger caught
// this AFTER the damage was done — the 5th concurrent request would
// get 429, but the first 4 were already in flight. Phase 2.8 adds an
// IN-FLIGHT counter per (org, provider, key) and rejects the N+1th
// request with 429 IMMEDIATELY before any upstream work.
//
// This is a local-process gate (in-memory), not a distributed lock. For
// a single-server proxy that's correct. The state resets on restart,
// which is fine — fresh process, fresh inflight budget.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  tryAcquire,
  release,
  inflightCount,
  getInflight,
  __resetParallelGateForTests,
  DEFAULT_GATE_LIMITS,
} from '../../services/parallel-gate.js';

// Tests pass an explicit `cap` so they're independent of the
// PARALLEL_GATE_DEFAULT env var. The test still asserts that the
// per-provider cap table exists with the documented overrides.

afterEach(() => {
  __resetParallelGateForTests();
});

beforeEach(() => {
  __resetParallelGateForTests();
});

describe('Phase 2.8 — Provider-level parallel request gating', () => {
  it('DEFAULT_GATE_LIMITS exposes a sensible per-provider cap', () => {
    // Built-in providers with known concurrency limits land here.
    expect(typeof DEFAULT_GATE_LIMITS).toBe('object');
    expect(DEFAULT_GATE_LIMITS['ollama']).toBeDefined();
    expect(DEFAULT_GATE_LIMITS['ovh']).toBeDefined();
    expect(DEFAULT_GATE_LIMITS['pollinations']).toBeDefined();
  });

  it('tryAcquire succeeds while the in-flight count is below the cap', () => {
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
  });

  it('tryAcquire returns null once the cap is hit; release frees a slot', () => {
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    // 4th should be denied.
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).toBeNull();

    // Release one — next try should succeed.
    release({ orgId: 1, provider: 'p', keyId: 1 });
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
  });

  it('inflightCount is scoped to (org, provider, key) — different keys do not block', () => {
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
    // Different key — independent budget.
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 2, cap: 3 })).not.toBeNull();
    // Different provider — also independent.
    expect(tryAcquire({ orgId: 1, provider: 'p2', keyId: 1, cap: 3 })).not.toBeNull();
    // Different org — also independent.
    expect(tryAcquire({ orgId: 2, provider: 'p', keyId: 1, cap: 3 })).not.toBeNull();
  });

  it('getInflight returns the current count for a slot', () => {
    expect(getInflight({ orgId: 1, provider: 'p', keyId: 1 })).toBe(0);
    const t1 = tryAcquire({ orgId: 1, provider: 'p', keyId: 1 });
    expect(getInflight({ orgId: 1, provider: 'p', keyId: 1 })).toBe(1);
    const t2 = tryAcquire({ orgId: 1, provider: 'p', keyId: 1 });
    expect(getInflight({ orgId: 1, provider: 'p', keyId: 1 })).toBe(2);
    release({ orgId: 1, provider: 'p', keyId: 1, token: t1! });
    expect(getInflight({ orgId: 1, provider: 'p', keyId: 1 })).toBe(1);
    release({ orgId: 1, provider: 'p', keyId: 1, token: t2! });
    expect(getInflight({ orgId: 1, provider: 'p', keyId: 1 })).toBe(0);
  });

  it('custom cap overrides the default', () => {
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).toBeNull();
  });

  it('per-org isolation — org A hitting its cap does not block org B', () => {
    // Fill org A's budget (cap=2).
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).not.toBeNull();
    expect(tryAcquire({ orgId: 1, provider: 'p', keyId: 1, cap: 2 })).toBeNull();
    // Org B's budget is independent.
    expect(tryAcquire({ orgId: 2, provider: 'p', keyId: 1, cap: 2 })).not.toBeNull();
  });

  it('inflightCount aggregates across all slots', () => {
    tryAcquire({ orgId: 1, provider: 'p', keyId: 1 });
    tryAcquire({ orgId: 1, provider: 'p', keyId: 2 });
    tryAcquire({ orgId: 2, provider: 'p', keyId: 1 });
    expect(inflightCount()).toBe(3);
  });
});
