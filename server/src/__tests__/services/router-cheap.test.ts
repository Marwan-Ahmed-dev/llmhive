import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { resolveRoutingChain } from '../../services/router.js';

// Phase C1 (2026-07-12) -- `auto:cheap` strategy routes by ascending
// paid-equivalent cost (free models first, then ascending $/M tokens).
// We seed two model rows with distinct costs and assert the order.

describe('auto:cheap routing (Phase C1)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    const db = getDb();
    // Seed three models with distinct paid prices.
    db.prepare(`INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, paid_input_per_m, paid_output_per_m, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
      .run('expensive', 'm-expensive', 'Expensive', 5, 5, 'Large', 30, 60);
    db.prepare(`INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, paid_input_per_m, paid_output_per_m, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
      .run('cheap', 'm-cheap', 'Cheap', 5, 5, 'Small', 0.5, 1.5);
    db.prepare(`INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, paid_input_per_m, paid_output_per_m, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
      .run('free', 'm-free', 'Free', 5, 5, 'Small', 0, 0);
  });

  it('orders auto:cheap ascending by blended cost', () => {
    const { chain, strategyKey } = resolveRoutingChain('auto:cheap');
    expect(strategyKey).toBe('auto:cheap');
    // The chain is the full enabled catalog. Filter to just the three
    // models we seeded so the assertion is robust against the catalog
    // seed adding more entries.
    const ours = chain.filter((c) => ['free', 'cheap', 'expensive'].includes(c.platform));
    expect(ours.length).toBe(3);
    // The free model must come first among ours.
    expect(ours[0].platform).toBe('free');
    // The cheap one must come before the expensive one.
    const cheapIdx = ours.findIndex((c) => c.platform === 'cheap');
    const expIdx = ours.findIndex((c) => c.platform === 'expensive');
    expect(cheapIdx).toBeGreaterThan(-1);
    expect(expIdx).toBeGreaterThan(-1);
    expect(cheapIdx).toBeLessThan(expIdx);
  });

  it('accepts cheap, cheapest, cost, budget as aliases', () => {
    expect(resolveRoutingChain('auto:cheapest').strategyKey).toBe('auto:cheap');
    expect(resolveRoutingChain('auto:cost').strategyKey).toBe('auto:cheap');
    expect(resolveRoutingChain('auto:budget').strategyKey).toBe('auto:cheap');
  });
});
