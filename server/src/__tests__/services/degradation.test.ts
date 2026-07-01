import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  degradationConfig,
  degradationFactor,
  type FailureSeverity,
} from '../../services/scoring.js';

describe('Dynamic Degradation (Phase 3.1)', () => {
  // Reset env between tests so DEGRADATION_* overrides don't leak.
  const ORIGINAL_ENV = { ...process.env };
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('DEGRADATION_')) delete process.env[key];
    }
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('factor is 1 at zero penalty', () => {
    for (const severity of ['minor', 'major', 'critical'] as FailureSeverity[]) {
      expect(degradationFactor(0, severity)).toBeCloseTo(1, 5);
    }
  });

  it('factor floors at the configured minFactor at max penalty', () => {
    const cfg = degradationConfig();
    for (const severity of ['minor', 'major', 'critical'] as FailureSeverity[]) {
      expect(degradationFactor(cfg[severity].max, severity)).toBeCloseTo(cfg.minFactor, 5);
    }
  });

  it('factor is monotonically decreasing as penalty increases', () => {
    const severity: FailureSeverity = 'major';
    let prev = degradationFactor(0, severity);
    for (let p = 1; p <= 10; p++) {
      const next = degradationFactor(p, severity);
      expect(next).toBeLessThanOrEqual(prev);
      prev = next;
    }
  });

  it('configurable via DEGRADATION_MIN_FACTOR env override', () => {
    process.env.DEGRADATION_MIN_FACTOR = '0.6';
    const cfg = degradationConfig();
    expect(cfg.minFactor).toBe(0.6);
  });

  it('configurable per-tier max and half-life', () => {
    process.env.DEGRADATION_MAJOR_MAX = '20';
    process.env.DEGRADATION_MAJOR_HALFLIFE_MIN = '30';
    const cfg = degradationConfig();
    expect(cfg.major.max).toBe(20);
    expect(cfg.major.halfLifeMs).toBe(30 * 60_000);
  });

  it('a single hard failure (5xx) damps more than a single soft failure (429)', () => {
    // The whole point of the severity tiers: a 5xx should demote a model harder
    // than a 429, so the router avoids it sooner. We model this by feeding the
    // tier-specific perHit counts. A single 429 adds cfg.minor.perHit (1) of
    // penalty, a single 5xx adds cfg.major.perHit (3). At those small values
    // all tiers sit mid-curve, so the strict ordering holds without anyone
    // being clamped to the floor.
    const cfg = degradationConfig();
    const minorPenalty = cfg.minor.perHit;    // 1
    const majorPenalty = cfg.major.perHit;    // 3
    const criticalPenalty = cfg.critical.perHit; // 5

    const minorFactor = degradationFactor(minorPenalty, 'minor');
    const majorFactor = degradationFactor(majorPenalty, 'major');
    const criticalFactor = degradationFactor(criticalPenalty, 'critical');

    // The 5xx tier demotes the model harder than the 429 tier.
    expect(criticalFactor).toBeLessThan(majorFactor);
    expect(majorFactor).toBeLessThan(minorFactor);
  });
});