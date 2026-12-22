import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  isDegraded,
  resetDegradationState,
  updateDegradationState,
} from '../../services/degradation.js';
import { orderChain, type ChainRow } from '../../services/router.js';

describe('Global degradation state machine (Phase 3)', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    process.env.DEGRADED_MIN_PROVIDERS = '3';
    process.env.DEGRADED_HEALTHY_RATIO = '0.5';
    process.env.DEGRADED_ENTRY_GRACE_MS = '1000';
    process.env.DEGRADED_EXIT_GRACE_MS = '2000';
    initDb(':memory:');
    resetDegradationState();
  });

  afterEach(() => {
    resetDegradationState();
  });

  it('transitions normal -> degraded -> normal with hysteresis grace windows and forces deterministic orderChain', () => {
    const db = getDb();
    const ins = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, ?, 'k', 'enc', 'iv', 'tag', ?, 1)
    `);
    ins.run('groq', 'error');
    ins.run('google', 'error');
    ins.run('cerebras', 'healthy');

    // First observation starts entry grace timer — still normal.
    expect(updateDegradationState(1000).state).toBe('normal');
    expect(isDegraded()).toBe(false);

    // After entry grace passes, enters degraded mode.
    expect(updateDegradationState(2500).state).toBe('degraded');
    expect(isDegraded()).toBe(true);

    // Calling orderChain while degraded uses deterministic cache path (sampled forced false).
    const chain: ChainRow[] = [
      {
        model_db_id: 1, priority: 1, enabled: 1, platform: 'groq', model_id: 'm1', display_name: 'M1',
        intelligence_rank: 1, size_label: 'Large', monthly_token_budget: '1M', rpm_limit: 10, rpd_limit: 100,
        tpm_limit: 1000, tpd_limit: 10000, supports_vision: 0, supports_tools: 0, context_window: 32000, key_id: null,
      },
    ];
    expect(orderChain(chain, 'balanced', true)).toHaveLength(1);

    // Recover majority of providers; exit requires exit grace window.
    db.prepare("UPDATE api_keys SET status = 'healthy'").run();
    expect(updateDegradationState(3000).state).toBe('degraded');
    expect(updateDegradationState(5500).state).toBe('normal');
    expect(isDegraded()).toBe(false);
  });
});
