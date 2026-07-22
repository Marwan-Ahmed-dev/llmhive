import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { migrateBenchmarkV1 } from '../../db/migrations.js';
import { listBenchmarkResults } from '../../services/benchmark-store.js';
import { startBenchmarkScheduler, runBenchmarkTick } from '../../services/benchmark-scheduler.js';
import { encrypt } from '../../lib/crypto.js';

describe('benchmark-scheduler service (post-F7)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    migrateBenchmarkV1(getDb());
  });

  beforeEach(() => {
    const db = getDb();
    // Order matters: benchmark_results has no FK, but models is referenced
    // by fallback_config (without ON DELETE CASCADE), so we clear that first.
    db.prepare('DELETE FROM benchmark_results').run();
    db.prepare('DELETE FROM fallback_config').run();
    db.prepare('DELETE FROM models').run();
    db.prepare('DELETE FROM api_keys').run();
    vi.unstubAllGlobals();
  });

  it('runs the benchmark for every enabled (platform, model) with a configured key', async () => {
    // Seed two (platform, model) pairs with valid keys.
    const db = getDb();
    const insertKey = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, ?, 'test', ?, ?, ?, 'healthy', 1)
    `);
    const insertModel = db.prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, enabled, key_id)
      VALUES (?, ?, ?, 50, 50, 'Medium', 1, ?)
    `);
    const e1 = encrypt('sk-groq-test', 1);
    const k1 = insertKey.run('groq', e1.encrypted, e1.iv, e1.authTag).lastInsertRowid as number;
    insertModel.run('groq', 'm1', 'M1', k1);
    const e2 = encrypt('sk-mistral-test', 1);
    const k2 = insertKey.run('mistral', e2.encrypted, e2.iv, e2.authTag).lastInsertRowid as number;
    insertModel.run('mistral', 'm2', 'M2', k2);

    // Mock the chat provider to return a useful answer for every prompt.
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Cairo is the capital of Egypt.' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    await runBenchmarkTick();
    const rows = listBenchmarkResults({ limit: 100 });
    expect(rows.length).toBe(2);
    const platforms = new Set(rows.map(r => r.platform));
    expect(platforms.has('groq')).toBe(true);
    expect(platforms.has('mistral')).toBe(true);
  });

  it('skips models without a key_id (legacy / keyless catalog rows)', async () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, enabled, key_id)
      VALUES ('ollama', 'm1', 'M1', 50, 50, 'Medium', 1, NULL)
    `).run();
    vi.stubGlobal('fetch', vi.fn());
    await runBenchmarkTick();
    const rows = listBenchmarkResults({ limit: 100 });
    expect(rows.length).toBe(0);
  });

  it('startBenchmarkScheduler fires a tick immediately then on the interval', async () => {
    const db = getDb();
    const insertKey = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, 'groq', 'test', ?, ?, ?, 'healthy', 1)
    `);
    const e = encrypt('sk-groq-test', 1);
    const kid = insertKey.run(e.encrypted, e.iv, e.authTag).lastInsertRowid as number;
    db.prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, enabled, key_id)
      VALUES ('groq', 'm', 'M', 50, 50, 'Medium', 1, ?)
    `).run(kid);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Cairo' } }],
    }), { status: 200 })));

    const stop = startBenchmarkScheduler({ intervalMs: 100, maxConcurrent: 1 });
    // Initial tick fires immediately, so by the time we await 50ms, at
    // least one result row should exist.
    await new Promise(r => setTimeout(r, 50));
    stop();
    const rows = listBenchmarkResults({ limit: 100 });
    expect(rows.length).toBeGreaterThan(0);
  });
});
