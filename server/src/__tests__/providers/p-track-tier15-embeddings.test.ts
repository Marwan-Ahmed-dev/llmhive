import { describe, it, expect, beforeEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { runEmbeddings } from '../../services/embeddings.js';

// P-Track Tier 1.5 — Voyage AI, Jina AI, Nomic Atlas. Embeddings-only
// providers with recurring free monthly token grants. Each adapter is
// verified to take a key, hit the upstream, and return vectors in the
// correct shape for the family.
describe('P-Track Tier 1.5 embeddings providers', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    vi.restoreAllMocks();
  });

  function addKey(platform: string, raw: string) {
    const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted, iv, authTag } = encrypt(raw, orgId);
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, ?, 'test', ?, ?, ?, 'healthy', 1)
    `).run(orgId, platform, encrypted, iv, authTag);
  }

  it('seeds the catalog rows for voyage/jina/nomic', () => {
    const rows = getDb().prepare(
      "SELECT DISTINCT platform FROM embedding_models WHERE platform IN ('voyage', 'jina', 'nomic')"
    ).all() as { platform: string }[];
    const platforms = rows.map(r => r.platform).sort();
    expect(platforms).toEqual(['jina', 'nomic', 'voyage']);
  });

  it('voyage routes through api.voyageai.com', async () => {
    addKey('voyage', 'pa-test');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ embedding: Array(1024).fill(0.1) }],
      usage: { total_tokens: 5 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await runEmbeddings('voyage-3', ['hello']);
    expect(result.platform).toBe('voyage');
    expect(result.dimensions).toBe(1024);
    expect(String(fetchMock.mock.calls[0][0])).toContain('voyageai.com');
  });

  it('jina routes through api.jina.ai', async () => {
    addKey('jina', 'jina-test');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ index: 0, embedding: Array(1024).fill(0.1) }],
      usage: { prompt_tokens: 4 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await runEmbeddings('jina-embeddings-v3', ['hello']);
    expect(result.platform).toBe('jina');
    expect(String(fetchMock.mock.calls[0][0])).toContain('jina.ai');
  });

  it('nomic routes through api-atlas.nomic.ai', async () => {
    addKey('nomic', 'nk-test');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ index: 0, embedding: Array(768).fill(0.1) }],
      usage: { prompt_tokens: 3 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await runEmbeddings('nomic-embed-text-v1.5', ['hello']);
    expect(result.platform).toBe('nomic');
    expect(result.dimensions).toBe(768);
    expect(String(fetchMock.mock.calls[0][0])).toContain('nomic.ai');
  });
});