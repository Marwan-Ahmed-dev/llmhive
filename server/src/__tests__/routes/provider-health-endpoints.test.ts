import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { healthRouter } from '../../routes/health.js';
import {
  getHealthSnapshot,
  recordFailure,
  recordSuccess,
  HEALTH_FAILURE_THRESHOLD,
  isProviderHealthy,
} from '../../services/provider-health.js';

function callJson(app: Express, method: string, path: string) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: any; raw: string }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, { method });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    await new Promise<void>((r) => server.close(() => r()));
    resolve({ status: res.status, body, raw: text });
  });
}

describe('GET /api/health/providers (F3)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = express();
    app.use(healthRouter);
  });

  beforeEach(() => {
    getHealthSnapshot().clear();
  });

  it('returns the full provider roster with health status', async () => {
    recordSuccess('groq', 42, 200);
    recordFailure('broken', 503);

    const { status, body } = await callJson(app, 'GET', '/providers');
    expect(status).toBe(200);
    expect(body.providers).toBeDefined();
    expect(Array.isArray(body.providers)).toBe(true);
    // The roster includes groq (and 'broken' is a phantom — won't appear
    // because the endpoint iterates getAllProviders, not the snapshot).
    const groq = body.providers.find((p: { platform: string }) => p.platform === 'groq');
    expect(groq).toBeDefined();
    expect(groq.healthy).toBe(true);
    expect(groq.lastLatencyMs).toBe(42);
    expect(groq.lastStatus).toBe(200);
    // Tunables are surfaced for the dashboard.
    expect(body.tunables).toBeDefined();
    expect(body.tunables.failureThreshold).toBe(HEALTH_FAILURE_THRESHOLD);
    expect(body.timestamp).toBeDefined();
  });

  it('reports a platform as unhealthy when the snapshot marks it as such', async () => {
    for (let i = 0; i < HEALTH_FAILURE_THRESHOLD; i++) recordFailure('groq', 503);
    expect(isProviderHealthy('groq')).toBe(false);
    const { body } = await callJson(app, 'GET', '/providers');
    const groq = body.providers.find((p: { platform: string }) => p.platform === 'groq');
    expect(groq.healthy).toBe(false);
    expect(groq.consecutiveFailures).toBe(HEALTH_FAILURE_THRESHOLD);
    expect(groq.cooldownUntilMs).toBeGreaterThan(Date.now());
  });
});

describe('POST /api/health/providers/probe (F3)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = express();
    app.use(express.json());
    app.use(healthRouter);
  });

  beforeEach(() => {
    getHealthSnapshot().clear();
    vi.unstubAllGlobals();
  });

  it('rejects an unknown platform with 404', async () => {
    const { status, body } = await callJson(app, 'POST', '/providers/probe?platform=does-not-exist');
    expect(status).toBe(404);
    expect(body.error.message).toMatch(/does-not-exist/);
  });

  it('probes a single platform and returns the resulting health', async () => {
    // Only intercept UPSTREAM calls (https://...). The test's own
    // localhost fetch needs to reach the test server.
    const upstreamFetch = vi.fn().mockResolvedValueOnce(
      new Response('[]', { status: 200 }),
    );
    const realFetch = global.fetch;
    global.fetch = ((url: any, init?: any) => {
      if (typeof url === 'string' && url.startsWith('http://127.0.0.1')) {
        return realFetch(url, init);
      }
      return upstreamFetch(url, init);
    }) as typeof global.fetch;
    try {
      const { status, body, raw } = await callJson(app, 'POST', '/providers/probe?platform=groq');
      expect(status).toBe(200);
      if (!body || !body.probed) {
        throw new Error(`probe response was: ${JSON.stringify(body)} | raw: ${raw.slice(0, 500)}`);
      }
      expect(body.probed).toBe(1);
      expect(body.results).toHaveLength(1);
      expect(body.results[0].platform).toBe('groq');
      expect(body.results[0].ok).toBe(true);
      expect(body.results[0].health.healthy).toBe(true);
    } finally {
      global.fetch = realFetch;
    }
  });

  it('probes every platform when no ?platform= is given', async () => {
    const upstreamFetch = vi.fn().mockResolvedValue(
      new Response('[]', { status: 200 }),
    );
    const realFetch = global.fetch;
    global.fetch = ((url: any, init?: any) => {
      if (typeof url === 'string' && url.startsWith('http://127.0.0.1')) {
        return realFetch(url, init);
      }
      return upstreamFetch(url, init);
    }) as typeof global.fetch;
    try {
      const { status, body, raw } = await callJson(app, 'POST', '/providers/probe');
      expect(status).toBe(200);
      if (!body || !body.probed) {
        throw new Error(`probe response was: ${JSON.stringify(body)} | raw: ${raw.slice(0, 500)}`);
      }
      // The roster has many providers; we just want > 1 to confirm the loop ran.
      expect(body.probed).toBeGreaterThan(1);
    } finally {
      global.fetch = realFetch;
    }
  });
});
