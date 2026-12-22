import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import {
  getKeyQuotaHeadroom,
  parseResetHeader,
  pollProviderQuota,
  recordQuotaObservationsFromResponse,
} from '../../services/provider-quota.js';
import { notifyResponseHeaders } from '../../providers/base.js';
import * as providers from '../../providers/index.js';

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

describe('Provider quota learning & probe (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('parses epoch, duration, and ISO reset headers', () => {
    const base = Date.parse('2026-12-22T00:00:00.000Z');
    expect(parseResetHeader('30', base)).toBe('2026-12-22T00:00:30.000Z');
    expect(parseResetHeader('1m26s', base)).toBe('2026-12-22T00:01:26.000Z');
    expect(parseResetHeader('2026-12-22T01:00:00.000Z', base)).toBe('2026-12-22T01:00:00.000Z');
    expect(parseResetHeader('1766361660', base)).toBe(new Date(1766361660 * 1000).toISOString());
    expect(parseResetHeader('not-a-date', base)).toBeNull();
  });

  it('learns quota ceilings from headers via global observer hook', () => {
    const fakeRes = new Response('{}', {
      headers: {
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '25',
        'x-ratelimit-reset-requests': '1m',
      },
    });
    notifyResponseHeaders(fakeRes, { platform: 'groq', modelId: 'llama-3.3-70b-versatile', keyId: 7, orgId: 1 });
    const h = getKeyQuotaHeadroom('groq', 1);
    expect(h.get(7)).toBeCloseTo(0.25, 4);

    // Direct call also records token header observations and picks min fraction.
    const tokRes = new Response('{}', {
      headers: {
        'x-ratelimit-limit-tokens': '1000',
        'x-ratelimit-remaining-tokens': '100',
      },
    });
    recordQuotaObservationsFromResponse(tokRes, { platform: 'groq', modelId: 'llama-3.3-70b-versatile', keyId: 7, orgId: 1 });
    expect(getKeyQuotaHeadroom('groq', 1).get(7)).toBeCloseTo(0.1, 4);
  });

  it('polls provider balance via POST /api/health/quota/:keyId', async () => {
    const created = await req(app, 'POST', '/api/keys', { platform: 'openrouter', key: 'sk-or-v1-test-quota', label: 'or' }, {}, dashToken);
    expect(created.status).toBe(201);
    const keyId = Number(created.body.id);

    const orProvider = providers.getProvider('openrouter')!;
    const spy = vi.spyOn(orProvider, 'fetchQuota').mockResolvedValue({
      metric: 'credits',
      limit: 100,
      remaining: 64,
    });

    const direct = await pollProviderQuota(keyId, 1);
    expect(direct.supported).toBe(true);
    expect(direct.observation?.remaining).toBe(64);

    const routeRes = await req(app, 'POST', `/api/health/quota/${keyId}`, {}, {}, dashToken);
    expect(routeRes.status).toBe(200);
    expect(routeRes.body.supported).toBe(true);
    expect(routeRes.body.observation.remaining).toBe(64);

    // Unsupported platform degrades gracefully.
    const groqKey = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_no_probe', label: 'g' }, {}, dashToken);
    const groqProbe = await req(app, 'POST', `/api/health/quota/${groqKey.body.id}`, {}, {}, dashToken);
    expect(groqProbe.status).toBe(400);
    expect(groqProbe.body.supported).toBe(false);

    spy.mockRestore();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM provider_quota_observations').get()).toBeDefined();
  });
});
