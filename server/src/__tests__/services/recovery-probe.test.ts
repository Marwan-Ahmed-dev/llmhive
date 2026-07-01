import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  shouldRecoveryProbe,
  __resetRecoveryProbeForTests,
} from '../../services/ratelimit.js';

// Phase 3.2 — recovery probe. When every key for a model is on cooldown,
// the router drops to a 1-RPM probe so the model becomes routable again the
// moment one of its keys recovers, instead of staying dark until the longest
// cooldown expires.
describe('Recovery probe (Phase 3.2)', () => {
  beforeEach(() => {
    __resetRecoveryProbeForTests();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('permits the first probe immediately', () => {
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(true);
  });

  it('throttles subsequent probes to once per minute', () => {
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(true);
    // Less than 60s later — denied.
    vi.advanceTimersByTime(30 * 1000);
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(false);
    // 60s after the first probe — allowed again.
    vi.advanceTimersByTime(31 * 1000);
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(true);
  });

  it('probes are tracked per (platform, model) pair', () => {
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(true);
    // Different model — independent timer.
    expect(shouldRecoveryProbe('groq', 'llama-3.3-70b-versatile')).toBe(true);
    // Same models as before — denied (within window).
    expect(shouldRecoveryProbe('groq', 'openai/gpt-oss-120b')).toBe(false);
    expect(shouldRecoveryProbe('groq', 'llama-3.3-70b-versatile')).toBe(false);
  });

  it('different providers are independent', () => {
    expect(shouldRecoveryProbe('groq', 'm1')).toBe(true);
    expect(shouldRecoveryProbe('cerebras', 'm1')).toBe(true);
  });
});