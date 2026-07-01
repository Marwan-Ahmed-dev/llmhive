// Phase 2.5 — Edit any model from the dashboard.
//
// Build operator actions:
//   PATCH /api/models/:id           update display_name / intelligence_rank /
//                                   context_window / enabled
//   PATCH /api/models/:id/fallback  toggle fallback_config.enabled for a model
//   GET    /api/models              list all models; custom models are
//                                   scoped to the calling org so we don't leak
//                                   endpoints between users
//
// Editing a built-in (key_id NULL) or any catalog model is global; editing a
// custom model is restricted to the model owner.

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

// Two distinct orgs so we can verify cross-org isolation: the second org
// gets its own dashboard session + custom provider key + a custom model.
function dashboardOrgId(): number {
  const session = (getDb().prepare(
    "SELECT s.user_id FROM sessions s WHERE s.token_hash = ?"
  ).get as any);
  return 0; // placeholder; helper below resolves it
}

function dashboardUserIdByToken(token: string): number {
  const crypto = require('crypto');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = getDb().prepare(
    "SELECT user_id FROM sessions WHERE token_hash = ?"
  ).get(tokenHash) as { user_id: number };
  const om = getDb().prepare(
    "SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1"
  ).get(row.user_id) as { org_id: number };
  return om.org_id;
}

function addCustomModel(orgId: number, modelId: string, platform = 'custom') {
  const { encrypted, iv, authTag } = encrypt('no-key', orgId);
  getDb().prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES (?, 'custom', 'ep', ?, ?, ?, 'healthy', 1, 'http://127.0.0.1:1/v1')
  `).run(orgId, encrypted, iv, authTag);
  const apiKeyId = (getDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
  getDb().prepare(`
    INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                        size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                        monthly_token_budget, context_window, enabled, supports_vision, supports_tools, key_id)
    VALUES (?, ?, ?, 50, 50, 'Custom', NULL, NULL, NULL, NULL, '', NULL, 0, 0, 0, ?)
  `).run(platform, modelId, modelId, apiKeyId);
  return (getDb().prepare(
    "SELECT id FROM models WHERE platform = ? AND model_id = ?"
  ).get(platform, modelId) as { id: number }).id;
}

describe('Phase 2.5 — edit models from dashboard', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  beforeEach(() => {
    getDb().prepare("DELETE FROM profile_models").run();
    getDb().prepare("DELETE FROM fallback_config").run();
    getDb().prepare("DELETE FROM models").run();
    getDb().prepare("DELETE FROM api_keys").run();
  });

  it('PATCH /api/models/:id updates editable fields', async () => {
    const target = getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES ('openai', 'gpt-4o-mini', 'GPT-4o Mini', 10, 8, 'Small', NULL, NULL, NULL, NULL, '', 128000, 1, 0, 1)
    `).run();
    const id = Number(target.lastInsertRowid);

    const { status, body } = await call('PATCH', `/api/models/${id}`, {
      displayName: 'GPT-4o Mini (renamed)',
      intelligenceRank: 5,
      contextWindow: 200000,
      enabled: false,
    });
    expect(status).toBe(200);
    expect(body.id).toBe(id);
    expect(body.displayName).toBe('GPT-4o Mini (renamed)');
    expect(body.intelligenceRank).toBe(5);
    expect(body.contextWindow).toBe(200000);
    expect(body.enabled).toBe(false);
  });

  it('PATCH with no fields leaves the model unchanged', async () => {
    const target = getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES ('groq', 'llama-3.1-8b-instant', 'Llama 3.1 8B Instant', 25, 9, 'Small', NULL, NULL, NULL, NULL, '', 128000, 1, 0, 1)
    `).run();
    const id = Number(target.lastInsertRowid);

    const { status, body } = await call('PATCH', `/api/models/${id}`, {});
    expect(status).toBe(200);
    expect(body.id).toBe(id);
    expect(body.displayName).toBe('Llama 3.1 8B Instant');
  });

  it('PATCH returns 404 for an unknown model id', async () => {
    const { status } = await call('PATCH', '/api/models/999999', { enabled: true });
    expect(status).toBe(404);
  });

  it('PATCH rejects invalid types with 400', async () => {
    const target = getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES ('openai', 'gpt-4o-mini', 'GPT-4o Mini', 10, 8, 'Small', NULL, NULL, NULL, NULL, '', 128000, 1, 0, 1)
    `).run();
    const id = Number(target.lastInsertRowid);

    const { status } = await call('PATCH', `/api/models/${id}`, { contextWindow: 'banana' });
    expect(status).toBe(400);
  });

  it('GET /api/models only returns the calling org\'s custom models', async () => {
    const ownerOrg = dashboardUserIdByToken(dashToken);
    const otherOrg = 999; // different org id; row inserted directly bypasses org_members FK

    // The current session's org has a custom model.
    const myCustomId = addCustomModel(ownerOrg, 'my-custom-model');
    // Another org has a different custom model — operator should never see it.
    const notMineId = addCustomModel(otherOrg, 'leaked-custom-model');

    const { status, body } = await call('GET', '/api/models');
    expect(status).toBe(200);
    const ids = body.map((m: any) => m.id);

    expect(ids).toContain(myCustomId);
    expect(ids).not.toContain(notMineId);

    // Built-in (key_id NULL) catalog models are global and SHOULD appear.
    getDb().prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank,
                          size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit,
                          monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES ('openai', 'gpt-4o', 'GPT-4o', 8, 7, 'Large', NULL, NULL, NULL, NULL, '', 128000, 1, 0, 1)
    `).run();
    const second = await call('GET', '/api/models');
    const allIds = second.body.map((m: any) => m.id);
    expect(allIds).toContain(myCustomId);
    expect(allIds).not.toContain(notMineId);
  });

  it('PATCH on another org\'s custom model returns 404', async () => {
    const ownerOrg = dashboardUserIdByToken(dashToken);
    const notMineId = addCustomModel(999, 'foreign-model');

    const { status } = await call('PATCH', `/api/models/${notMineId}`, { displayName: 'hacked' });
    expect(status).toBe(404);

    // Confirm it wasn't actually changed.
    const row = getDb().prepare(
      "SELECT display_name FROM models WHERE id = ?"
    ).get(notMineId) as { display_name: string };
    expect(row.display_name).toBe('foreign-model');
  });
});
