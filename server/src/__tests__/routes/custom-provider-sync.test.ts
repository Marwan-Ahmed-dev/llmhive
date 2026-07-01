import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import crypto from 'crypto';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';

let dashToken = '';
let app: Express;

// Returns the org the dashboard user (created by mintDashboardToken) belongs
// to. We can't use the "personal LIMIT 1" trick because there are now TWO
// personal-named rows (the seeded default and the one createUser makes for
// every test user). The dashboard user's session is the most recently issued
// one, so look it up via the token_hash and walk back to the user_id.
function dashboardOrgId(): number {
  const tokenHash = crypto.createHash('sha256').update(dashToken).digest('hex');
  const sessionRow = getDb().prepare(
    "SELECT user_id FROM sessions WHERE token_hash = ?"
  ).get(tokenHash) as { user_id: number } | undefined;
  if (!sessionRow) throw new Error('No session for the dashboard token');
  const row = getDb().prepare(
    "SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1"
  ).get(sessionRow.user_id) as { org_id: number } | undefined;
  if (!row) throw new Error(`User ${sessionRow.user_id} has no org_members row`);
  return row.org_id;
}

function addKey() {
  const orgId = dashboardOrgId();
  const { encrypted, iv, authTag } = encrypt('no-key', orgId);
  getDb().prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES (?, 'custom', 'test-endpoint', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
  `).run(orgId, encrypted, iv, authTag);
  return (getDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
}

async function call(method: string, path: string, body?: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    // Marker that tells the discovery-fetch mock to PASS THROUGH to the real
    // fetch (see mockDiscoveryFetch below). Without this the mock would answer
    // the test's outbound HTTP too, so the server never sees the request.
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

// vi.stubGlobal('fetch', ...) replaces fetch globally — which means the test's
// own outbound HTTP call to the test-server ALSO gets intercepted and never
// reaches Express. Capture the real fetch BEFORE stubbing and have the mock
// delegate to it whenever the request has the x-real-fetch passthrough marker.
const realFetch = globalThis.fetch.bind(globalThis);
function mockDiscoveryFetch(handler: typeof fetch) {
  vi.stubGlobal('fetch', ((input: any, init: any = {}) => {
    const headers = init?.headers as Record<string, string> | undefined;
    if (headers && headers['x-real-fetch'] === '1') {
      return realFetch(input, init);
    }
    return handler(input, init);
  }) as typeof fetch);
}

describe('Phase 2.4 — custom provider auto-discovery', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  beforeEach(() => {
    // Delete fallback_config rows FIRST — fallback_config has no ON DELETE
    // CASCADE on models(id), so deleting models while orphaned fallback rows
    // exist raises FOREIGN KEY constraint failed.
    getDb().prepare(`
      DELETE FROM fallback_config
       WHERE model_db_id IN (SELECT id FROM models WHERE platform = ?)
    `).run('custom');
    getDb().prepare('DELETE FROM models WHERE platform = ?').run('custom');
    getDb().prepare('DELETE FROM api_keys WHERE platform = ?').run('custom');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('discovered models are inserted disabled with a chain entry', async () => {
    const keyId = addKey();
    mockDiscoveryFetch(vi.fn(async () => new Response(JSON.stringify({
      data: [
        { id: 'model-a' },
        { id: 'model-b' },
      ],
    }), { status: 200 })));

    const { status, body } = await call('POST', `/api/keys/custom/${keyId}/sync-models`);
    expect(status).toBe(200);
    expect(body.added).toBe(2);

    const models = getDb().prepare(
      "SELECT model_id, enabled, key_id FROM models WHERE platform = 'custom' ORDER BY model_id"
    ).all() as { model_id: string; enabled: number; key_id: number }[];
    expect(models.map(m => m.model_id)).toEqual(['model-a', 'model-b']);
    // Discovered models are disabled by default — operator enables manually.
    expect(models.every(m => m.enabled === 0)).toBe(true);
    expect(models.every(m => m.key_id === keyId)).toBe(true);

    const chain = getDb().prepare(
      "SELECT m.model_id FROM fallback_config f JOIN models m ON m.id = f.model_db_id WHERE m.platform = 'custom' ORDER BY f.priority"
    ).all() as { model_id: string }[];
    expect(chain.map(c => c.model_id)).toEqual(['model-a', 'model-b']);
  });

  it('re-running discovery does not duplicate existing models', async () => {
    const keyId = addKey();
    mockDiscoveryFetch(vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'model-x' }],
    }), { status: 200 })));

    await call('POST', `/api/keys/custom/${keyId}/sync-models`);
    const second = await call('POST', `/api/keys/custom/${keyId}/sync-models`);

    expect(second.body.added).toBe(0); // INSERT OR IGNORE
    expect(second.body.total).toBe(1);
    const rows = getDb().prepare("SELECT COUNT(*) AS n FROM models WHERE platform = 'custom'").get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it('returns 404 for a non-custom key id', async () => {
    const { status } = await call('POST', `/api/keys/custom/999999/sync-models`);
    expect(status).toBe(404);
  });
});