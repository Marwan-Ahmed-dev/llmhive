// Phase 3.4 — Benchmark-driven intelligence scoring.
//
// The schema columns + composite recompute are in place (see migrations.ts).
// What's missing is the DATA — public benchmark scores for the catalog
// models, seeded from Artificial Analysis, SWE-rebench, and Open LLM
// Leaderboard snapshots. The data lives in services/benchmarks.ts and
// is applied via seedBenchmarkScores(); the operator triggers a refresh
// via POST /api/models/recompute-benchmarks (already wired).

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { seedBenchmarkScores, BENCHMARK_SNAPSHOT } from '../../services/benchmarks.js';

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  initDb(':memory:');
});

beforeEach(() => {
  getDb().prepare('UPDATE models SET swe_bench_score = NULL, mmlu_score = NULL, aa_intelligence = NULL').run();
});

describe('Phase 3.4 — Benchmark data seeding', () => {
  it('BENCHMARK_SNAPSHOT is non-empty and covers the major free-tier providers', () => {
    expect(BENCHMARK_SNAPSHOT.length).toBeGreaterThan(10);
    const platforms = new Set(BENCHMARK_SNAPSHOT.map((b) => b.platform));
    expect(platforms.has('openrouter')).toBe(true);
    expect(platforms.has('groq')).toBe(true);
    expect(platforms.has('cerebras')).toBe(true);
    expect(platforms.has('sambanova')).toBe(true);
    expect(platforms.has('mistral')).toBe(true);
    expect(platforms.has('google')).toBe(true);
  });

  it('all snapshot rows have a source attribution', () => {
    for (const r of BENCHMARK_SNAPSHOT) {
      expect(r.source).toBeTruthy();
      expect(r.source.length).toBeGreaterThan(5);
    }
  });

  it('all scores are in [0, 100]', () => {
    for (const r of BENCHMARK_SNAPSHOT) {
      if (r.sweBench !== null) {
        expect(r.sweBench).toBeGreaterThanOrEqual(0);
        expect(r.sweBench).toBeLessThanOrEqual(100);
      }
      if (r.mmlu !== null) {
        expect(r.mmlu).toBeGreaterThanOrEqual(0);
        expect(r.mmlu).toBeLessThanOrEqual(100);
      }
      if (r.aaIntelligence !== null) {
        expect(r.aaIntelligence).toBeGreaterThanOrEqual(0);
        expect(r.aaIntelligence).toBeLessThanOrEqual(100);
      }
    }
  });

  it('seedBenchmarkScores writes the data to the catalog', () => {
    const touched = seedBenchmarkScores();
    // Should match at least as many rows as the catalog has for the
    // snapshot's platforms. We don't assert an exact number because the
    // catalog grows over time.
    expect(touched).toBeGreaterThan(0);

    // Spot-check a well-known model.
    const row = getDb().prepare(`
      SELECT swe_bench_score, mmlu_score, aa_intelligence FROM models
       WHERE platform = 'groq' AND model_id = 'openai/gpt-oss-120b'
    `).get() as { swe_bench_score: number | null; mmlu_score: number | null; aa_intelligence: number | null } | undefined;
    expect(row).toBeDefined();
    expect(row!.swe_bench_score).toBe(62.4);
    expect(row!.mmlu_score).toBe(85);
  });

  it('seedBenchmarkScores is idempotent — re-running does not double-write', () => {
    const first = seedBenchmarkScores();
    const second = seedBenchmarkScores();
    // Same rows updated, same value (no change in stored data).
    expect(first).toBe(second);
  });

  it('a model in the snapshot but not the catalog is silently skipped (no crash)', () => {
    const touched = seedBenchmarkScores([
      { modelId: 'totally-fake-model', platform: 'nowhere', sweBench: 99, mmlu: 99, aaIntelligence: 99, source: 'test' },
    ]);
    expect(touched).toBe(0);
  });
});
