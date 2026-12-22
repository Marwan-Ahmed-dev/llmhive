import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { headroomFactor, rateWindowHeadroomFactor, HEADROOM_FLOOR, HEADROOM_RAMP_START } from '../../services/scoring.js';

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

describe('Headroom settings & rate-window guardrail (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('supports GET/PUT /api/settings/headroom and validates bounds', async () => {
    const def = await req(app, 'GET', '/api/settings/headroom', undefined, {}, dashToken);
    expect(def.status).toBe(200);
    expect(def.body.rampStart).toBe(HEADROOM_RAMP_START);
    expect(def.body.floor).toBe(HEADROOM_FLOOR);

    const bad = await req(app, 'PUT', '/api/settings/headroom', { rampStart: 0 }, {}, dashToken);
    expect(bad.status).toBe(400);

    const ok = await req(app, 'PUT', '/api/settings/headroom', { rampStart: 0.35, floor: 0.2 }, {}, dashToken);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ rampStart: 0.35, floor: 0.2 });
  });

  it('ramps headroomFactor and rateWindowHeadroomFactor using custom thresholds', () => {
    expect(headroomFactor(50, 100, { rampStart: 0.4, floor: 0.2 })).toBe(1);
    expect(headroomFactor(80, 100, { rampStart: 0.4, floor: 0.2 })).toBeCloseTo(0.6, 5);
    expect(headroomFactor(100, 100, { rampStart: 0.4, floor: 0.2 })).toBeCloseTo(0.2, 5);

    expect(rateWindowHeadroomFactor(0, { rampStart: 0.3, floor: 0.1 })).toBe(1);
    expect(rateWindowHeadroomFactor(0.5, { rampStart: 0.3, floor: 0.1 })).toBe(1);
    expect(rateWindowHeadroomFactor(0.85, { rampStart: 0.3, floor: 0.1 })).toBeCloseTo(0.55, 5);
    expect(rateWindowHeadroomFactor(1.0, { rampStart: 0.3, floor: 0.1 })).toBeCloseTo(0.1, 5);
  });
});
