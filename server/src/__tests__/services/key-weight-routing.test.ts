import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { routePinnedModel, setKeySelectionStrategy, getKeySelectionStrategy } from '../../services/router.js';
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

describe('Per-key routing weights & selection strategies (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('persists weight, monthlyTokenBudget, and groupLabel on keys CRUD and switches keySelectionStrategy', async () => {
    const k1 = await req(app, 'POST', '/api/keys', {
      platform: 'groq',
      key: 'gsk_w_1',
      label: 'primary',
      weight: 4,
      monthlyTokenBudget: 500000,
      groupLabel: 'prod',
    }, {}, dashToken);
    expect(k1.status).toBe(201);
    expect(k1.body.weight).toBe(4);
    expect(k1.body.monthlyTokenBudget).toBe(500000);
    expect(k1.body.groupLabel).toBe('prod');

    const patch = await req(app, 'PATCH', `/api/keys/${k1.body.id}`, { weight: 3, groupLabel: 'tier-a' }, {}, dashToken);
    expect(patch.status).toBe(200);
    expect(patch.body.weight).toBe(3);

    const list = await req(app, 'GET', '/api/keys', undefined, {}, dashToken);
    expect(list.body[0].weight).toBe(3);
    expect(list.body[0].groupLabel).toBe('tier-a');

    const putStrat = await req(app, 'PUT', '/api/fallback/routing', { keySelectionStrategy: 'weighted' }, {}, dashToken);
    expect(putStrat.status).toBe(200);
    expect(putStrat.body.keySelectionStrategy).toBe('weighted');

    const getStrat = await req(app, 'GET', '/api/fallback/routing', undefined, {}, dashToken);
    expect(getStrat.status).toBe(200);
    expect(getStrat.body.keySelectionStrategy).toBe('weighted');
  });

  it('routes proportionally under weighted, prefers headroom under least-remaining/auto, and rotates under round-robin', async () => {
    const k1 = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_sel_1', label: 'heavy', weight: 3 }, {}, dashToken);
    const k2 = await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_sel_2', label: 'light', weight: 1 }, {}, dashToken);
    const id1 = Number(k1.body.id);
    const id2 = Number(k2.body.id);
    const model = getDb().prepare("SELECT id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { id: number };

    setKeySelectionStrategy('weighted');
    expect(getKeySelectionStrategy()).toBe('weighted');
    const weightedPicks: number[] = [];
    for (let i = 0; i < 4; i++) {
      weightedPicks.push(routePinnedModel(model.id, 100, undefined, 1)!.keyId);
    }
    expect(weightedPicks.filter(id => id === id1).length).toBe(3);
    expect(weightedPicks.filter(id => id === id2).length).toBe(1);

    setKeySelectionStrategy('round-robin');
    const rrPicks = [
      routePinnedModel(model.id, 100, undefined, 1)!.keyId,
      routePinnedModel(model.id, 100, undefined, 1)!.keyId,
    ];
    expect(new Set(rrPicks)).toEqual(new Set([id1, id2]));

    // Under least-remaining, key with higher remaining fraction wins first.
    recordQuotaObservation({
      orgId: 1, platform: 'groq', keyId: id1, poolKey: 'groq::account',
      metric: 'requests', limit: 100, remaining: 10, resetAt: null, source: 'header',
    });
    recordQuotaObservation({
      orgId: 1, platform: 'groq', keyId: id2, poolKey: 'groq::account',
      metric: 'requests', limit: 100, remaining: 90, resetAt: null, source: 'header',
    });
    setKeySelectionStrategy('least-remaining');
    expect(routePinnedModel(model.id, 100, undefined, 1)!.keyId).toBe(id2);

    // Under auto, weight 3 * 0.1 = 0.3 vs weight 1 * 0.9 = 0.9 => id2 dominates.
    setKeySelectionStrategy('auto');
    const autoPicks = Array.from({ length: 4 }, () => routePinnedModel(model.id, 100, undefined, 1)!.keyId);
    expect(autoPicks.filter(id => id === id2).length).toBeGreaterThanOrEqual(2);
  });
});
