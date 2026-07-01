// Phase 1.10 — Cross-org leak regression suite.
//
// Defense-in-depth: even if a future refactor accidentally drops the
// `org_id = ?` filter from a query, this test suite catches it before it
// ships. We seed model / key / request / settings data for ONE org, then
// mint a SECOND user belonging to a DIFFERENT org, exercise every gated
// `/api/*` endpoint, and assert the second org can't see / mutate the
// first org's data.
//
// Coverage:
//   - GET  /api/keys                       lists only own keys
//   - GET  /api/models                     lists only own custom models
//   - PATCH /api/models/:id                can't edit other-org's model
//   - POST /api/keys/custom/:id/sync-models  can't discover on other-org's key
//   - POST /api/keys/:id/archive           can't archive other-org's key
//   - POST /api/keys/:id/unarchive         can't unarchive other-org's key
//   - DELETE /api/keys/:id                 can't delete other-org's key
//
// Run as part of the regular suite; **must never be skipped**.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import crypto from 'crypto';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { createUser, createSession } from '../../services/auth.js';
import { isGatedApiPath } from '../helpers/auth.js';

let app: Express;

// Two distinct sessions — org A owns the seed data, org B is the attacker.
let tokenA = '';
let tokenB = '';

async function call(method: string, path: string, token: string, body?: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) ? { Authorization: `Bearer ${token}` } : {}),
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

function orgIdForToken(token: string): number {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessionRow = getDb().prepare(
    "SELECT user_id FROM sessions WHERE token_hash = ?"
  ).get(tokenHash) as { user_id: number };
  const om = getDb().prepare(
    "SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1"
  ).get(sessionRow.user_id) as { org_id: number };
  return om.org_id;
}

function seedOrgA() {
  const orgA = orgIdForToken(tokenA);
  const { encrypted, iv, authTag } = encrypt('a-secret', orgA);
  getDb().prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES (?, 'custom', 'A-endpoint', ?, ?, ?, 'healthy', 1, 'http://a.example/v1')
  `).run(orgA, encrypted, iv, authTag);
  const keyId = (getDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

  // A built-in style shared model for sanity check (NULL key_id is global).
  getDb().prepare(`
    INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                        size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                        monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
    VALUES ('openai', 'gpt-4o', 'GPT-4o', 8, 7, 'Large', NULL, NULL, NULL, NULL, '', 128000, 1, 0, 1)
  `).run();

  // And a custom-platform model that belongs to org A (so we can verify org B
  // never sees it).
  getDb().prepare(`
    INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                        size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                        monthly_token_budget, context_window, enabled, supports_vision, supports_tools, key_id)
    VALUES ('custom', 'a-custom-model', 'A Custom Model', 50, 50, 'Custom',
            NULL, NULL, NULL, NULL, '', NULL, 0, 0, 0, ?)
  `).run(keyId);

  return keyId;
}

describe('Phase 1.10 — cross-org leak regression suite', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    // Two distinct users / sessions. createUser puts each in their own
    // freshly-created 'personal' org, which is exactly what we want — a
    // genuine org separation.
    const userA = createUser('alice@example.com', 'password123');
    const userB = createUser('bob@example.com', 'password123');
    tokenA = createSession(userA.userId);
    tokenB = createSession(userB.userId);
    // Ensure A and B ended up in different org ids (sanity).
    expect(orgIdForToken(tokenA)).not.toBe(orgIdForToken(tokenB));
  });

  beforeEach(() => {
    getDb().prepare("DELETE FROM profile_models").run();
    getDb().prepare("DELETE FROM fallback_config").run();
    getDb().prepare("DELETE FROM models").run();
    getDb().prepare("DELETE FROM api_keys").run();
  });

  it('GET /api/keys never returns another org\'s keys', async () => {
    const keyId = seedOrgA();

    const asB = await call('GET', '/api/keys', tokenB);
    expect(asB.status).toBe(200);
    const ids = (asB.body as any[]).map(k => k.id);
    expect(ids).not.toContain(keyId);
  });

  it('GET /api/models never returns another org\'s custom models', async () => {
    seedOrgA();

    const asB = await call('GET', '/api/models', tokenB);
    expect(asB.status).toBe(200);
    const modelIds = (asB.body as any[]).map(m => m.modelId);
    expect(modelIds).not.toContain('a-custom-model');
    // Built-in shared models are still visible.
    expect(modelIds).toContain('gpt-4o');
  });

  it('PATCH /api/models/:id of another org\'s custom model returns 404', async () => {
    seedOrgA();
    // Find A's custom model id.
    const aModelId = (getDb().prepare(
      "SELECT id FROM models WHERE model_id = 'a-custom-model'"
    ).get() as { id: number }).id;

    const asB = await call('PATCH', `/api/models/${aModelId}`, tokenB, {
      displayName: 'hijacked',
    });
    expect(asB.status).toBe(404);

    // And it's unchanged.
    const row = getDb().prepare(
      "SELECT display_name FROM models WHERE id = ?"
    ).get(aModelId) as { display_name: string };
    expect(row.display_name).toBe('A Custom Model');
  });

  it('POST /api/keys/:id/sync-models on another org\'s key returns 404', async () => {
    const keyId = seedOrgA();
    const asB = await call('POST', `/api/keys/custom/${keyId}/sync-models`, tokenB);
    expect(asB.status).toBe(404);
  });

  it('POST /api/keys/:id/archive on another org\'s key returns 404', async () => {
    const keyId = seedOrgA();
    const asB = await call('POST', `/api/keys/${keyId}/archive`, tokenB);
    expect(asB.status).toBe(404);

    const row = getDb().prepare("SELECT archived FROM api_keys WHERE id = ?").get(keyId) as { archived: number };
    expect(row.archived).toBe(0);
  });

  it('POST /api/keys/:id/unarchive on another org\'s already-archived key returns 404', async () => {
    const keyId = seedOrgA();
    // Archive as A (legit).
    const archive = await call('POST', `/api/keys/${keyId}/archive`, tokenA);
    expect(archive.status).toBe(200);

    // B cannot unarchive.
    const asB = await call('POST', `/api/keys/${keyId}/unarchive`, tokenB);
    expect(asB.status).toBe(404);
    const row = getDb().prepare("SELECT archived FROM api_keys WHERE id = ?").get(keyId) as { archived: number };
    expect(row.archived).toBe(1);
  });

  it('DELETE /api/keys/:id on another org\'s key returns 404', async () => {
    const keyId = seedOrgA();
    const asB = await call('DELETE', `/api/keys/${keyId}`, tokenB);
    expect(asB.status).toBe(404);

    const stillThere = getDb().prepare("SELECT id FROM api_keys WHERE id = ?").get(keyId);
    expect(stillThere).toBeDefined();
  });
});
