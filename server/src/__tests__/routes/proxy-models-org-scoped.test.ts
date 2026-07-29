// Phase 1.4a — `/v1/models` `available` flag must be org-scoped.
//
// The /v1/models catalog lists every model and tags each with an `available`
// boolean (#242). The flag drives downstream UX (auto's advertised context
// window is the max of available models' windows — #282; clients use it to
// decide which model to pick).
//
// Today the available subquery is GLOBAL — it checks if ANY org has an
// enabled key for the platform. In a multi-org world, that means a model
// only org A can serve is reported as "available" to org B (which has no key
// for it). The actual routing in `services/router.ts` correctly filters by
// org_id, so the request will fail at routing, but the UI hint is wrong.
//
// This test fails today: it sets up two orgs (A has 1 groq key, B has 2
// cerebras keys; the unified key resolves to B as the "most keys" org),
// hits /v1/models, and expects groq models to come back as `available: false`
// for org B. Currently they come back as `available: true`.

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

let app: Express;

async function request(app: Express, method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}${path}`;
  const realFetch = global.fetch;
  // The test itself uses fetch for loopback URLs (the local Express server).
  // Some production code in proxy.ts may make upstream calls; stub a 401 for
  // anything non-loopback so any accidental upstream call fails fast.
  global.fetch = (async (u: any, init?: any) => {
    if (typeof u === 'string' && u.startsWith('http://127.0.0.1')) {
      return realFetch(u, init);
    }
    return new Response(JSON.stringify({ error: { message: 'simulated upstream down' } }), {
      status: 401, headers: { 'content-type': 'application/json' },
    });
  }) as typeof global.fetch;
  try {
    const res = await fetch(url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.text();
    let json: any = null;
    try { json = JSON.parse(data); } catch { /* not json */ }
    return { status: res.status, body: json, raw: data };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    global.fetch = realFetch;
  }
}

const auth = () => ({ Authorization: `Bearer ${getUnifiedApiKey()}` });

function seedKey(orgId: number, platform: string, key = `sk_${platform}_${orgId}_test`): number {
  const { encrypted, iv, authTag } = encrypt(key, orgId);
  const db = getDb();
  db.prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES (?, ?, ?, ?, ?, ?, 'healthy', 1, 'http://test.example/v1')
  `).run(orgId, platform, `${platform}-org${orgId}`, encrypted, iv, authTag);
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

function ensureOrg(orgId: number, name: string): void {
  const db = getDb();
  // upsert by id
  const existing = db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId);
  if (!existing) {
    db.prepare(
      "INSERT INTO organizations (id, name, created_at) VALUES (?, ?, datetime('now'))"
    ).run(orgId, name);
  } else {
    db.prepare("UPDATE organizations SET name = ? WHERE id = ?").run(name, orgId);
  }
}

describe('Phase 1.4a — /v1/models available flag is org-scoped', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
  });

  beforeEach(() => {
    // Clean state per test.
    const db = getDb();
    db.prepare('DELETE FROM api_keys').run();
    db.prepare('DELETE FROM organizations WHERE id != 1').run();
  });

  afterEach(() => {
    // restore global.fetch to whatever vitest set up
  });

  it('marks models as unavailable when the current org has no key for their platform', async () => {
    // Two distinct orgs. Org B (cerebras-only) wins the unified-key
    // resolution (most keys = 2 vs A's 1).
    ensureOrg(1, 'personal');
    ensureOrg(2, 'work');
    seedKey(1, 'groq');                 // org A: 1 groq key
    seedKey(2, 'cerebras');
    seedKey(2, 'cerebras');             // org B: 2 cerebras keys (most keys → wins resolution)

    const { status, body } = await request(app, 'GET', '/v1/models', undefined, auth());
    expect(status).toBe(200);
    const models = body.data.filter((m: any) => m.id !== 'auto' && m.id !== 'fusion');

    // Every cerebras model should be available (org B has cerebras keys).
    const cerebrasAvailable = models.filter((m: any) => m.owned_by === 'cerebras' && m.available);
    expect(cerebrasAvailable.length).toBeGreaterThan(0);

    // Every groq model should be UNavailable for org B (org B has no groq key).
    const groqLeaked = models.filter((m: any) => m.owned_by === 'groq' && m.available);
    expect(groqLeaked).toEqual([]); // currently fails — groq leaks through

    // And they should be marked with the 'no_key' reason (not 'disabled' —
    // the model is enabled, just unreachable for this org).
    const groqNoKey = models.filter((m: any) => m.owned_by === 'groq' && m.unavailable_reason === 'no_key');
    expect(groqNoKey.length).toBeGreaterThan(0);
  });

  it('auto\'s advertised context window is the max among the current org\'s available models', async () => {
    // The auto model's context_window is the max of `available` models.
    // If a model only org A can serve is incorrectly reported as available
    // to org B, the advertised window could be larger than what's actually
    // reachable. This guards against that.
    ensureOrg(1, 'personal');
    ensureOrg(2, 'work');
    seedKey(1, 'groq');                 // org A: 1 groq key
    seedKey(2, 'cerebras');
    seedKey(2, 'cerebras');             // org B wins resolution

    // Sanity: there IS a groq model in the catalog.
    const db = getDb();
    const groqModel = db.prepare(
      "SELECT model_id, context_window FROM models WHERE platform='groq' AND enabled=1 AND context_window IS NOT NULL LIMIT 1"
    ).get() as { model_id: string; context_window: number } | undefined;
    expect(groqModel).toBeDefined();

    const { body } = await request(app, 'GET', '/v1/models', undefined, auth());
    const auto = body.data.find((m: any) => m.id === 'auto');
    expect(typeof auto.context_window).toBe('number');
    // If groq models leak into "available", auto.context_window could
    // be inflated beyond what org B can actually serve. Compute the max
    // reachable window from the response and assert it matches.
    const reachable = body.data
      .filter((m: any) => m.id !== 'auto' && m.id !== 'fusion' && m.available && typeof m.context_window === 'number')
      .map((m: any) => m.context_window);
    const expectedMax = reachable.length > 0 ? Math.max(...reachable) : null;
    expect(auto.context_window).toBe(expectedMax);
  });
});
