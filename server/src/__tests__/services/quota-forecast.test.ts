import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { recordQuotaObservation } from '../../services/provider-quota.js';
import { getQuotaForecast } from '../../services/quota-forecast.js';

async function req(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, dashToken = '') {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) && !('Authorization' in headers) && dashToken ? { Authorization: `Bearer ${dashToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Quota forecast (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('computes burn rate, low_balance, exhaustion estimate, and enforces org isolation', async () => {
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO organizations (id, name) VALUES (2, 'other-org')").run();
    const k1 = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_qf_1', label: 'k1' }, {}, dashToken);
    const keyId = Number(k1.body.id);

    const now = Date.now();
    const resetAt = new Date(now + 2 * 60 * 60_000).toISOString();
    recordQuotaObservation({
      orgId: 1,
      platform: 'groq',
      keyId,
      poolKey: 'groq::account',
      metric: 'requests',
      limit: 100,
      remaining: 5,
      resetAt,
      source: 'header',
    });

    const sqliteUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    for (let i = 0; i < 10; i++) {
      db.prepare(`
        INSERT INTO requests (org_id, platform, model_id, key_id, status, input_tokens, output_tokens, latency_ms, created_at)
        VALUES (1, 'groq', 'llama-3.3-70b-versatile', ?, 'success', 100, 50, 120, ?)
      `).run(keyId, sqliteUtc(now - 60_000));
    }
    // Noise in org 2 must not leak into org 1 burn rate.
    for (let i = 0; i < 50; i++) {
      db.prepare(`
        INSERT INTO requests (org_id, platform, model_id, key_id, status, input_tokens, output_tokens, latency_ms, created_at)
        VALUES (2, 'groq', 'llama-3.3-70b-versatile', ?, 'success', 500, 500, 120, ?)
      `).run(keyId, sqliteUtc(now - 60_000));
    }

    const forecast = getQuotaForecast(1, now);
    const entry = forecast.find(e => e.keyId === keyId && e.source === 'header');
    expect(entry).toBeDefined();
    expect(entry!.low_balance).toBe(true);
    expect(entry!.rate_per_min).toBe(1); // 10 req / 10 min
    expect(entry!.tokens_per_min).toBe(150); // 1500 tok / 10 min
    expect(entry!.estimated_exhaustion_at).not.toBeNull();

    // Org 2 has no keys of its own so forecast must be empty.
    expect(getQuotaForecast(2, now)).toEqual([]);

    const routeRes = await req(app, 'GET', '/api/analytics/quota-forecast', undefined, {}, dashToken);
    expect(routeRes.status).toBe(200);
    expect(Array.isArray(routeRes.body.entries)).toBe(true);
    expect(routeRes.body.entries.some((f: any) => f.keyId === keyId && f.low_balance)).toBe(true);
  });
});
