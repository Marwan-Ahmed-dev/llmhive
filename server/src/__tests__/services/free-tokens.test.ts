import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { computeFreeTokenCapacity } from '../../services/free-tokens.js';

describe('free-tokens service (post-F7)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  beforeEach(() => {
    const db = getDb();
    db.prepare('DELETE FROM fallback_config').run();
    db.prepare('DELETE FROM models').run();
    db.prepare('DELETE FROM api_keys').run();
  });

  function insertModel(platform: string, modelId: string, opts: {
    enabled?: number; rpm?: number | null; tpm?: number | null; rpd?: number | null; tpd?: number | null;
  }) {
    getDb().prepare(`
      INSERT INTO models
        (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
         rpm_limit, tpm_limit, rpd_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
      VALUES (?, ?, ?, 50, 50, 'Medium', ?, ?, ?, ?, '', NULL, ?, NULL)
    `).run(platform, modelId, modelId, opts.rpm ?? null, opts.tpm ?? null, opts.rpd ?? null, opts.tpd ?? null, opts.enabled ?? 1);
  }

  it('returns 0 when no models are enabled', () => {
    const result = computeFreeTokenCapacity();
    expect(result.enabledModels).toBe(0);
    expect(result.totalPerDay).toBe(0);
  });

  it('skips disabled models in the sum', () => {
    insertModel('groq', 'm1', { rpm: 60, tpm: 1000, rpd: 1000, tpd: 100_000, enabled: 1 });
    insertModel('groq', 'm2', { rpm: 30, tpm: 500, rpd: 500, tpd: 50_000, enabled: 0 });
    const result = computeFreeTokenCapacity();
    expect(result.enabledModels).toBe(1);
    // m1: rpm-cap = 60*60*1440 = 5,184,000; rpd-cap = 1000*60 = 60,000;
    // tpd = 100,000; min = 60,000.
    expect(result.totalPerDay).toBe(60_000);
  });

  it('caps RPM contribution at 1440 per day (per minute → per day)', () => {
    // A 1000 RPM cap → 1000 × 60 × 1440 = 86,400,000 tokens/day.
    // rpd × 60 = 60,000,000. min(86_400_000, 60_000_000) = 60_000_000.
    insertModel('groq', 'm1', { rpm: 1000, tpm: 100_000, rpd: 1_000_000, tpd: null });
    const result = computeFreeTokenCapacity();
    expect(result.totalPerDay).toBe(60_000_000);
  });

  it('uses tpd when set (the operator-provided daily cap)', () => {
    insertModel('groq', 'm1', { rpm: 100, tpm: 100_000, rpd: 100_000, tpd: 250_000 });
    const result = computeFreeTokenCapacity();
    // rpm-cap = 100 × 60 × 1440 = 8,640,000
    // rpd-cap = 100,000 × 60 = 6,000,000
    // tpd     = 250,000
    // min = 250,000 (tpd is the binding constraint)
    expect(result.totalPerDay).toBe(250_000);
  });

  it('sums across multiple models (the headline ~723B figure)', () => {
    // 3 models with different caps. perDay = min(rpm × 60 × 1440,
    // rpd × 60, tpd) for each.
    insertModel('groq', 'm1', { rpm: 30, tpm: 14_000, rpd: 14_400, tpd: null });
    insertModel('cerebras', 'm2', { rpm: 60, tpm: 60_000, rpd: null, tpd: 1_000_000 });
    insertModel('mistral', 'm3', { rpm: 5, tpm: 5_000, rpd: null, tpd: null });
    const result = computeFreeTokenCapacity();
    // groq:    rpm-cap=30*60*1440=2_592_000, rpd-cap=14_400*60=864_000 → 864_000
    // cerebras:rpm-cap=60*60*1440=5_184_000, tpd=1_000_000 → 1_000_000
    // mistral: rpm-cap=5*60*1440=432_000 → 432_000
    expect(result.enabledModels).toBe(3);
    expect(result.totalPerDay).toBe(864_000 + 1_000_000 + 432_000);
  });

  it('breaks down the per-platform contribution', () => {
    insertModel('groq', 'm1', { rpm: 30, tpm: 14_000, rpd: 14_400, tpd: null });
    insertModel('groq', 'm2', { rpm: 30, tpm: 14_000, rpd: 14_400, tpd: null });
    insertModel('mistral', 'm3', { rpm: 5, tpm: 5_000, rpd: null, tpd: null });
    const result = computeFreeTokenCapacity();
    const groq = result.byPlatform.find(b => b.platform === 'groq');
    expect(groq?.enabledModels).toBe(2);
    // Each groq model has perDay=864_000.
    expect(groq?.perDay).toBe(864_000 + 864_000);
  });

  it('returns perProvider breakdown keyed by (platform, modelId)', () => {
    insertModel('groq', 'm1', { rpm: 30, tpm: 14_000, rpd: 14_400, tpd: null });
    const result = computeFreeTokenCapacity();
    expect(result.perProvider).toHaveLength(1);
    // rpm=30 → rpm-cap=30*60*1440=2_592_000; rpd=14_400 → rpd-cap=864_000; min=864_000.
    expect(result.perProvider[0]).toMatchObject({
      platform: 'groq', modelId: 'm1', enabled: true, perDay: 864_000,
    });
  });
});
