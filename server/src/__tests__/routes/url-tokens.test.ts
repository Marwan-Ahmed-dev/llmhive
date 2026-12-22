import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import { initDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';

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

describe('Revocable URL tokens /v1/t/:token/* (Phase 3)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('creates, authenticates /v1/t/:token/models without Authorization header, and rejects after revoke', async () => {
    const created = await req(app, 'POST', '/api/url-tokens', { label: 'mobile-shortcut' }, {}, dashToken);
    expect(created.status).toBe(201);
    const { token, record } = created.body;
    expect(token).toMatch(/^utok_/);

    const models = await req(app, 'GET', `/v1/t/${token}/models`);
    expect(models.status).toBe(200);
    expect(models.body.object).toBe('list');

    const listed = await req(app, 'GET', '/api/url-tokens', undefined, {}, dashToken);
    expect(listed.status).toBe(200);
    expect(listed.body.tokens[0].id).toBe(record.id);
    expect(listed.body.tokens[0].token).toBeUndefined(); // raw secret never leaked

    const revoked = await req(app, 'DELETE', `/api/url-tokens/${record.id}`, undefined, {}, dashToken);
    expect(revoked.status).toBe(200);

    const afterRevoke = await req(app, 'GET', `/v1/t/${token}/models`);
    expect(afterRevoke.status).toBe(401);
  });
});
