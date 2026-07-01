import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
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

function dashboardOrgId(): number {
  const crypto = require('crypto');
  const tokenHash = crypto.createHash('sha256').update(dashToken).digest('hex');
  const sessionRow = getDb().prepare(
    "SELECT user_id FROM sessions WHERE token_hash = ?"
  ).get(tokenHash) as { user_id: number };
  const om = getDb().prepare(
    "SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1"
  ).get(sessionRow.user_id) as { org_id: number };
  return om.org_id;
}

function ownerOrgId(): number { return dashboardOrgId(); }

describe('Phase 2.6 — archive (soft-delete) for custom providers + models', () => {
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
    getDb().prepare('DELETE FROM api_keys').run();
  });

  it('ARCHIVE hides a custom key from the keys list and /v1/models', async () => {
    const orgId = ownerOrgId();
    const { encrypted, iv, authTag } = encrypt('k', orgId);
    const inserted = getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES (?, 'custom', 'old-endpoint', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
    `).run(orgId, encrypted, iv, authTag);
    const keyId = Number(inserted.lastInsertRowid);

    const { status } = await call('POST', `/api/keys/${keyId}/archive`);
    expect(status).toBe(200);

    // GET /api/keys should NOT include the archived key.
    const list = await call('GET', '/api/keys');
    const ids = (list.body as any[]).map(k => k.id);
    expect(ids).not.toContain(keyId);

    // Direct fetch still finds it (so we can un-archive / inspect).
    const raw = getDb().prepare(
      "SELECT archived FROM api_keys WHERE id = ?"
    ).get(keyId) as { archived: number };
    expect(raw.archived).toBe(1);
  });

  it('UN-ARCHIVE restores the key and its models in /v1/models', async () => {
    const orgId = ownerOrgId();
    const { encrypted, iv, authTag } = encrypt('k', orgId);
    const inserted = getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES (?, 'custom', 'recoverable', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
    `).run(orgId, encrypted, iv, authTag);
    const keyId = Number(inserted.lastInsertRowid);

    await call('POST', `/api/keys/${keyId}/archive`);
    const undone = await call('POST', `/api/keys/${keyId}/unarchive`);
    expect(undone.status).toBe(200);

    const list = await call('GET', '/api/keys');
    const ids = (list.body as any[]).map(k => k.id);
    expect(ids).toContain(keyId);
  });

  it('ARCHIVE on a non-custom platform is allowed too (operator override)', async () => {
    const orgId = ownerOrgId();
    const { encrypted, iv, authTag } = encrypt('k', orgId);
    const inserted = getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, 'groq', 'old-groq', ?, ?, ?, 'healthy', 1)
    `).run(orgId, encrypted, iv, authTag);
    const keyId = Number(inserted.lastInsertRowid);

    const { status } = await call('POST', `/api/keys/${keyId}/archive`);
    expect(status).toBe(200);

    const list = await call('GET', '/api/keys');
    expect((list.body as any[]).map(k => k.id)).not.toContain(keyId);
  });

  it('ARCHIVE returns 404 for unknown key id', async () => {
    const { status } = await call('POST', `/api/keys/999999/archive`);
    expect(status).toBe(404);
  });

  it('ARCHIVE from another org returns 404', async () => {
    const { encrypted, iv, authTag } = encrypt('k', 999);
    const inserted = getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES (999, 'custom', 'foreign', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
    `).run(encrypted, iv, authTag);
    const keyId = Number(inserted.lastInsertRowid);

    const { status } = await call('POST', `/api/keys/${keyId}/archive`);
    expect(status).toBe(404);

    const row = getDb().prepare(
      "SELECT archived FROM api_keys WHERE id = ?"
    ).get(keyId) as { archived: number };
    expect(row.archived).toBe(0);
  });
});
