// Phase 3.6 — Free-only enforcement on OpenRouter / OpenCode.
//
// The fork's whole reason for being is to ride the free tier. Adding a paid
// OpenRouter model to the catalog silently turns us into a credit-burning
// proxy with no rate-limit tracking. We reject any model_id that doesn't end
// in `:free` for the openrouter / opencode platforms. Other platforms (groq,
// gemini, etc.) don't have a `:free` convention so they're unrestricted.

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

function addCustomProvider() {
  const orgId = dashboardOrgId();
  const { encrypted, iv, authTag } = encrypt('k', orgId);
  getDb().prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES (?, 'openrouter', 'or', ?, ?, ?, 'healthy', 1, 'https://openrouter.ai/api/v1')
  `).run(orgId, encrypted, iv, authTag);
  return (getDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
}

describe('Phase 3.6 — free-only enforcement', () => {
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

  it('sync accepts an OpenRouter `:free` model', async () => {
    const keyId = addCustomProvider();
    const realFetch = globalThis.fetch.bind(globalThis);
    (globalThis as any).fetch = (input: any, init?: any) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers && headers['x-real-fetch'] === '1') {
        return realFetch(input as any, init);
      }
      return Promise.resolve(new Response(JSON.stringify({
        data: [{ id: 'meta-llama/llama-3.3-70b-instruct:free' }],
      }), { status: 200 }));
    };

    const { status, body } = await call('POST', `/api/keys/custom/${keyId}/sync-models`);
    expect(status).toBe(200);
    expect(body.added).toBe(1);
    (globalThis as any).fetch = realFetch;
  });

  it('sync rejects an OpenRouter model without `:free` suffix', async () => {
    const keyId = addCustomProvider();
    const realFetch = globalThis.fetch.bind(globalThis);
    (globalThis as any).fetch = (input: any, init?: any) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers && headers['x-real-fetch'] === '1') {
        return realFetch(input as any, init);
      }
      return Promise.resolve(new Response(JSON.stringify({
        data: [
          { id: 'meta-llama/llama-3.3-70b-instruct:free' },
          { id: 'openai/gpt-4o' },                              // PAID — reject
          { id: 'anthropic/claude-3.5-sonnet' },               // PAID — reject
        ],
      }), { status: 200 }));
    };

    const { status, body } = await call('POST', `/api/keys/custom/${keyId}/sync-models`);
    expect(status).toBe(400);
    expect(body.error.message).toMatch(/free/i);
    // Nothing was inserted.
    const rows = getDb().prepare(
      "SELECT COUNT(*) AS n FROM models WHERE platform = 'openrouter'"
    ).get() as { n: number };
    expect(rows.n).toBe(0);
    (globalThis as any).fetch = realFetch;
  });

  it('Non-OpenRouter providers (groq, custom) are unrestricted', async () => {
    const orgId = dashboardOrgId();
    const { encrypted, iv, authTag } = encrypt('k', orgId);
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES (?, 'custom', 'c', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
    `).run(orgId, encrypted, iv, authTag);
    const keyId = (getDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

    const realFetch = globalThis.fetch.bind(globalThis);
    (globalThis as any).fetch = (input: any, init?: any) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers && headers['x-real-fetch'] === '1') {
        return realFetch(input as any, init);
      }
      return Promise.resolve(new Response(JSON.stringify({
        data: [{ id: 'gpt-4o' }, { id: 'claude-3.5-sonnet' }],
      }), { status: 200 }));
    };

    const { status, body } = await call('POST', `/api/keys/custom/${keyId}/sync-models`);
    expect(status).toBe(200);
    expect(body.added).toBe(2);
    (globalThis as any).fetch = realFetch;
  });
});
