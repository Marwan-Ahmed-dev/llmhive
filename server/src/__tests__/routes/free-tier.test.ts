import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { recordQuotaObservation } from '../../services/provider-quota.js';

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

describe('GET /api/free-tier (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('aggregates org-scoped free-token pool and observed quota balances', async () => {
    const empty = await req(app, 'GET', '/api/free-tier', undefined, {}, dashToken);
    expect(empty.status).toBe(200);
    expect(empty.body.activePlatforms).toBe(0);
    expect(empty.body.totalUsableKeys).toBe(0);

    const k1 = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_ft_1', label: 'a' }, {}, dashToken);
    const k2 = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_ft_2', label: 'b' }, {}, dashToken);
    recordQuotaObservation({
      orgId: 1,
      platform: 'groq',
      keyId: Number(k1.body.id),
      poolKey: 'groq::account',
      metric: 'tokens',
      limit: 50000,
      remaining: 42000,
      resetAt: '2026-12-23T00:00:00.000Z',
      source: 'header',
    });
    recordQuotaObservation({
      orgId: 1,
      platform: 'groq',
      keyId: Number(k2.body.id),
      poolKey: 'groq::account',
      metric: 'tokens',
      limit: 50000,
      remaining: 38000,
      resetAt: '2026-12-22T12:00:00.000Z',
      source: 'header',
    });

    const pool = await req(app, 'GET', '/api/free-tier', undefined, {}, dashToken);
    expect(pool.status).toBe(200);
    expect(pool.body.activePlatforms).toBe(1);
    expect(pool.body.totalUsableKeys).toBe(2);
    expect(pool.body.totalDailyTokens).toBeGreaterThan(0);
    const groq = pool.body.platforms.find((p: any) => p.platform === 'groq');
    expect(groq.observedMetric).toBe('tokens');
    expect(groq.observedLimit).toBe(100000);
    expect(groq.observedRemaining).toBe(80000);
    expect(groq.soonestResetAt).toBe('2026-12-22T12:00:00.000Z');
  });
});
