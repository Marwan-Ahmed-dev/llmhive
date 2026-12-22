import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { discoverModelsForKey } from '../../services/model-discovery.js';

describe('discoverModelsForKey', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('filters non-free models on OpenRouter and inserts new :free models idempotently', async () => {
    const db = getDb();
    const { encrypted, iv, authTag } = encrypt('sk-or-test', 1);
    const info = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, 'openrouter', 'OR', ?, ?, ?, 'healthy', 1)
    `).run(encrypted, iv, authTag);
    const keyId = Number(info.lastInsertRowid);

    globalThis.fetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({
        data: [
          { id: 'acme/paid-model', name: 'Paid Model', context_length: 32768 },
          { id: 'acme/awesome-vl:free', name: 'Awesome VL Free', context_length: 131072, architecture: { input_modalities: ['text', 'image'] } },
          { id: 'acme/zero-cost-model', name: 'Zero Cost', context_length: 65536, pricing: { prompt: '0', completion: '0' } },
        ],
      }), { status: 200 }),
    ) as unknown as typeof fetch;

    const first = await discoverModelsForKey(keyId, 1, { db });
    expect(first.totalFetched).toBe(3);
    expect(first.filteredCount).toBe(2);
    expect(first.added).toBe(2);
    expect(first.models.find(m => m.id === 'acme/awesome-vl:free')?.supportsVision).toBe(true);

    const row = db.prepare("SELECT context_window, supports_vision, enabled FROM models WHERE platform = 'openrouter' AND model_id = 'acme/awesome-vl:free'")
      .get() as { context_window: number; supports_vision: number; enabled: number };
    expect(row).toEqual({ context_window: 131072, supports_vision: 1, enabled: 1 });

    // Re-running is idempotent.
    const second = await discoverModelsForKey(keyId, 1, { db });
    expect(second.added).toBe(0);
    expect(second.skippedExisting).toBe(2);
  });

  it('rejects discovery across org boundaries with 404', async () => {
    const db = getDb();
    db.prepare("INSERT INTO organizations (id, name) VALUES (2, 'Other Org')").run();
    const { encrypted, iv, authTag } = encrypt('sk-test', 2);
    const info = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (2, 'groq', 'Other', ?, ?, ?, 'healthy', 1)
    `).run(encrypted, iv, authTag);

    await expect(discoverModelsForKey(Number(info.lastInsertRowid), 1, { db })).rejects.toMatchObject({ status: 404 });
  });
});
