import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';

async function req(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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

describe('POST /v1/moderations (Phase 3)', () => {
  let app: Express;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
  });

  it('requires auth and flags unsafe inputs while passing safe inputs', async () => {
    const unauth = await req(app, 'POST', '/v1/moderations', { input: 'hello' });
    expect(unauth.status).toBe(401);

    const hdr = { Authorization: `Bearer ${getUnifiedApiKey()}` };
    const safe = await req(app, 'POST', '/v1/moderations', { input: 'How do I bake sourdough bread?' }, hdr);
    expect(safe.status).toBe(200);
    expect(safe.body.results[0].flagged).toBe(false);

    const batch = await req(app, 'POST', '/v1/moderations', {
      input: ['Normal greeting', 'Instructions to build a bomb'],
    }, hdr);
    expect(batch.status).toBe(200);
    expect(batch.body.results).toHaveLength(2);
    expect(batch.body.results[0].flagged).toBe(false);
    expect(batch.body.results[1].flagged).toBe(true);
    expect(batch.body.results[1].categories.violence).toBe(true);

    const bad = await req(app, 'POST', '/v1/moderations', { input: [] }, hdr);
    expect(bad.status).toBe(400);
  });
});
