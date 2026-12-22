import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';

async function req(app: Express, method: string, path: string, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, { method, headers });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, contentType: res.headers.get('content-type') };
}

describe('Health probes & unmatched JSON 404 (Phase 3)', () => {
  let app: Express;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
  });

  it('serves /livez and /readyz without auth', async () => {
    const live = await req(app, 'GET', '/livez');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');

    const ready = await req(app, 'GET', '/readyz');
    expect(ready.status).toBe(200);
    expect(['ready', 'degraded']).toContain(ready.body.status);
    expect(ready.body.degradation).toBeDefined();
  });

  it('returns JSON 404 for unmatched /v1/* and /v1beta/* routes', async () => {
    const hdr = { Authorization: `Bearer ${getUnifiedApiKey()}` };
    const v1 = await req(app, 'GET', '/v1/does-not-exist', hdr);
    expect(v1.status).toBe(404);
    expect(v1.contentType).toContain('application/json');
    expect(v1.body.error.message).toContain('/v1/does-not-exist');

    const v1beta = await req(app, 'GET', '/v1beta/does-not-exist', hdr);
    expect(v1beta.status).toBe(404);
    expect(v1beta.contentType).toContain('application/json');
  });
});
