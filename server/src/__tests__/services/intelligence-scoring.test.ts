// Phase 3.4 — Benchmark-driven intelligence scoring.
//
// The catalog's `intelligence_rank` is currently a hand-tuned integer used for
// chain ordering. It works but doesn't keep up with monthly leaderboard churn
// and gives operators no way to drill into WHY a model is ranked where it is.
//
// Phase 3.4 adds three benchmark columns on the `models` row:
//
//   - swe_bench_score       (real, 0-1, % of repo issues resolved by Claude Code)
//   - mmlu_score            (real, 0-1, knowledge-base multiple choice)
//   - aa_intelligence       (real, 0-100, Artificial Analysis composite)
//
// Plus a derived `intelligence_composite` that's a weighted average. Tests
// verify: columns exist, composite computation, fallback when no benchmarks,
// and that the composite is exposed through the GET /api/models response so
// the dashboard can surface it.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';

let dashToken = '';
let app: Express;

async function call(method: string, path: string, body?: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) ? { Authorization: `Bearer ${dashToken}` } : {}),
      'x-real-fetch': '1',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.text();
  let json: any = null;
  try { json = JSON.parse(data); } catch {}
  server.close();
  return { status: res.status, body: json, raw: data };
}

describe('Phase 3.4 — benchmark-driven intelligence scoring', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  beforeEach(() => {
    getDb().prepare('DELETE FROM profile_models').run();
    getDb().prepare('DELETE FROM fallback_config').run();
    getDb().prepare('DELETE FROM models').run();
  });

  it('benchmark columns exist on the models table', () => {
    const cols = getDb().prepare("PRAGMA table_info(models)").all() as { name: string }[];
    const names = new Set(cols.map(c => c.name));
    expect(names.has('swe_bench_score')).toBe(true);
    expect(names.has('mmlu_score')).toBe(true);
    expect(names.has('aa_intelligence')).toBe(true);
    expect(names.has('intelligence_composite')).toBe(true);
  });

  it('setting all three benchmarks produces the expected composite', async () => {
    // weights chosen so a model with the maximum of all three = 1.0
    // and a model with all zero = 0.0. SWE-bench dominates (it's the most
    // predictive of real coding utility). AA intelligence normalizes 0-100
    // to 0-1 before mixing in.
    const insert = getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled,
                          swe_bench_score, mmlu_score, aa_intelligence)
      VALUES ('openai', 'test-model', 'Test', 50, 50, 'Large', NULL, NULL, NULL, NULL, '', 128000, 1,
              0.6, 0.85, 75)
    `).run();
    const id = Number(insert.lastInsertRowid);

    // Direct DB inserts don't trigger the GET-time recompute, so exercise
    // the public POST /api/models/recompute-benchmarks endpoint to verify it.
    const { status } = await call('POST', '/api/models/recompute-benchmarks');
    expect(status).toBe(200);

    const row = getDb().prepare(
      "SELECT intelligence_composite FROM models WHERE id = ?"
    ).get(id) as { intelligence_composite: number | null };
    expect(row.intelligence_composite).not.toBeNull();
    // Composite should be > 0.5 (mid-range on every benchmark).
    expect(row.intelligence_composite!).toBeGreaterThan(0.5);
    expect(row.intelligence_composite!).toBeLessThanOrEqual(1.0);
  });

  it('composite gracefully falls back when benchmarks are unknown', () => {
    const insert = getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled)
      VALUES ('openai', 'unknown-benchmarks', 'Unknown', 50, 50, 'Large', NULL, NULL, NULL, NULL, '', 128000, 1)
    `).run();
    const id = Number(insert.lastInsertRowid);

    const row = getDb().prepare(
      "SELECT intelligence_composite FROM models WHERE id = ?"
    ).get(id) as { intelligence_composite: number | null };
    // NULL means "no benchmark data" — composite should be nullable so the
    // router can fall back to intelligence_rank for chain ordering.
    expect(row.intelligence_composite).toBeNull();
  });

  it('GET /api/models returns benchmark columns + composite', async () => {
    getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled,
                          swe_bench_score, mmlu_score, aa_intelligence)
      VALUES ('openai', 'gpt-4o', 'GPT-4o', 8, 7, 'Large', NULL, NULL, NULL, NULL, '', 128000, 1,
              0.43, 0.886, 71)
    `).run();

    const { status, body } = await call('GET', '/api/models');
    expect(status).toBe(200);
    const gpt4o = (body as any[]).find((m: any) => m.modelId === 'gpt-4o');
    expect(gpt4o).toBeDefined();
    expect(typeof gpt4o.sweBenchScore).toBe('number');
    expect(typeof gpt4o.mmluScore).toBe('number');
    expect(typeof gpt4o.aaIntelligence).toBe('number');
    expect(typeof gpt4o.intelligenceComposite).toBe('number');
  });
});
