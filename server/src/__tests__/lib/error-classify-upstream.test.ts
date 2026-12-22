import { describe, it, expect, beforeEach } from 'vitest';
import {
  isKeyScopedAuthOrSuspendedError,
  isRelayPayloadCapError,
} from '../../lib/error-classify.js';
import {
  __resetBenchStateForTests,
  isKeyBenched402,
  isModel404Benched,
  recordKey402Streak,
  recordModel404Hit,
  resetKey402Streak,
} from '../../services/ratelimit.js';

describe('Upstream error classification & 402/404 benching (Phase 3)', () => {
  beforeEach(() => {
    __resetBenchStateForTests();
  });

  it('classifies key-scoped auth/suspension errors and relay payload-cap errors', () => {
    expect(isKeyScopedAuthOrSuspendedError({ status: 401, message: 'unauthorized' })).toBe(true);
    expect(isKeyScopedAuthOrSuspendedError(new Error('Your account suspended due to billing'))).toBe(true);
    expect(isKeyScopedAuthOrSuspendedError(new Error('rate limit exceeded'))).toBe(false);

    expect(isRelayPayloadCapError({ status: 413, message: 'too large' })).toBe(true);
    expect(isRelayPayloadCapError(new Error('context_length_exceeded: maximum context length'))).toBe(true);
    expect(isRelayPayloadCapError(new Error('internal server error'))).toBe(false);
  });

  it('benches a key after 2 consecutive 402s and resets on success', () => {
    expect(recordKey402Streak('openrouter', 9, 1000)).toBe(false);
    expect(isKeyBenched402('openrouter', 9, 1000)).toBe(false);
    expect(recordKey402Streak('openrouter', 9, 2000)).toBe(true);
    expect(isKeyBenched402('openrouter', 9, 3000)).toBe(true);

    resetKey402Streak('openrouter', 9);
    expect(isKeyBenched402('openrouter', 9, 3000)).toBe(false);
  });

  it('benches a model route after 2 404 hits and expires after 24h', () => {
    expect(recordModel404Hit('groq', 'dead-model', 1000)).toBe(false);
    expect(isModel404Benched('groq', 'dead-model', 1000)).toBe(false);
    expect(recordModel404Hit('groq', 'dead-model', 2000)).toBe(true);
    expect(isModel404Benched('groq', 'dead-model', 3000)).toBe(true);
    expect(isModel404Benched('groq', 'dead-model', 2000 + 24 * 60 * 60 * 1000 + 1)).toBe(false);
  });
});
