import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { initDb } from '../../db/index.js';
import { keysRouter } from '../../routes/keys.js';

function makeApp(orgId = 1, userId?: number) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.orgId = orgId;
    if (userId !== undefined) req.user = { userId, email: 'test@example.com' };
    next();
  });
  app.use('/api/keys', keysRouter);
  return app;
}

async function reqJson(app: express.Express, method: string, path: string, body?: unknown) {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, text, json };
  } finally {
    server.close();
  }
}

describe('keys routes: platforms, enable-keyless, import-env, export', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  it('lists 130+ supported platforms dynamically including keyless and upstream gateways', async () => {
    const app = makeApp();
    const res = await reqJson(app, 'GET', '/api/keys/platforms');
    expect(res.status).toBe(200);
    const body = res.json as { platforms: Array<{ value: string; keyless: boolean }> };
    expect(body.platforms.length).toBeGreaterThanOrEqual(130);
    expect(body.platforms.some(p => p.value === 'aihorde' && p.keyless)).toBe(true);
    expect(body.platforms.some(p => p.value === 'meldport')).toBe(true);
  });

  it('supports dryRun preview and real bulk .env import + masked export in json/env/csv', async () => {
    const app = makeApp();
    const envText = [
      '# comment',
      'GROQ_API_KEY=gsk_1234567890abcdef1234567890',
      'OPENROUTER_API_KEY="sk-or-v1-secret9876543210"',
      'UNKNOWN_VAR=ignoreme',
    ].join('\n');

    const preview = await reqJson(app, 'POST', '/api/keys/import-env', { envText, dryRun: true });
    expect(preview.status).toBe(200);
    const pBody = preview.json as { detected: number; importable: number };
    expect(pBody.detected).toBe(3);
    expect(pBody.importable).toBe(2);

    const imp = await reqJson(app, 'POST', '/api/keys/import-env', { envText });
    expect(imp.status).toBe(201);
    const iBody = imp.json as { importedCount: number; skipped: unknown[] };
    expect(iBody.importedCount).toBe(2);
    expect(iBody.skipped).toHaveLength(1);

    const expJson = await reqJson(app, 'GET', '/api/keys/export?format=json');
    expect(expJson.status).toBe(200);
    expect(expJson.text).not.toContain('gsk_1234567890abcdef1234567890');

    const expEnv = await reqJson(app, 'GET', '/api/keys/export?format=env');
    expect(expEnv.status).toBe(200);
    expect(expEnv.text).toContain('GROQ_API_KEY=');

    const expCsv = await reqJson(app, 'GET', '/api/keys/export?format=csv');
    expect(expCsv.status).toBe(200);
    expect(expCsv.text).toContain('id,platform,label,key,base_url,enabled,status');
  });

  it('enables keyless providers on demand via POST /api/keys/enable-keyless', async () => {
    const app = makeApp();
    const res = await reqJson(app, 'POST', '/api/keys/enable-keyless', {});
    expect(res.status).toBe(200);
    const body = res.json as { count: number; enabled: string[] };
    expect(body.count).toBeGreaterThanOrEqual(4);
    expect(body.enabled).toContain('aihorde');
  });
});
