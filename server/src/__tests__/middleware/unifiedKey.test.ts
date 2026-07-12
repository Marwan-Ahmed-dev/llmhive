import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import type { Express, Request, Response } from 'express';
import { initDb, getDb, getUnifiedApiKey, setSetting } from '../../db/index.js';
import { migrateDbSchema } from '../../db/migrations.js';
import { mountUnifiedKeyAuth } from '../../middleware/unifiedKey.js';

// Phase R3 (2026-07-12): the unified-key auth + org-resolution dance is
// duplicated across 5 route handlers in 3 files. This middleware is the
// single source of truth: it validates the token, sets req.orgId, and
// responds with the right error shape (Anthropic for /v1/messages, OpenAI
// for everything else under /v1).

function callJson(app: Express, method: string, path: string, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: any }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, { method, headers });
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    await new Promise<void>((r) => server.close(() => r()));
    resolve({ status: res.status, body });
  });
}

function callText(app: Express, method: string, path: string, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: string }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, { method, headers });
    const body = await res.text();
    await new Promise<void>((r) => server.close(() => r()));
    resolve({ status: res.status, body });
  });
}

function buildApp() {
  // One middleware, mounted under /v1 — picks the error format by the request
  // path (Anthropic for /v1/messages, OpenAI for everything else). This is
  // the same wiring app.ts uses in production.
  const app = express();
  app.use(mountUnifiedKeyAuth());
  app.get('/v1/anything', (req: Request, res: Response) => {
    res.json({ ok: true, orgId: req.orgId });
  });
  app.post('/v1/messages', (req: Request, res: Response) => {
    res.json({ ok: true, orgId: req.orgId });
  });
  return app;
}

describe('mountUnifiedKeyAuth middleware', () => {
  let validToken: string;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    const db = initDb(':memory:');
    migrateDbSchema(db);
    // Migrations already seed a personal org at id=1, so no setup needed.
    validToken = getUnifiedApiKey();
    // Reference db so the variable is "used" if a future test wants to seed.
    void db;
  });

  describe('happy path', () => {
    it('lets a request with a valid Bearer token through and sets req.orgId', async () => {
      const app = buildApp();
      const { status, body } = await callJson(app, 'GET', '/v1/anything', {
        Authorization: `Bearer ${validToken}`,
      });
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(typeof body.orgId).toBe('number');
      expect(body.orgId).toBe(1);
    });

    it('accepts the x-api-key header as well as Authorization: Bearer', async () => {
      const app = buildApp();
      const { status, body } = await callJson(app, 'GET', '/v1/anything', {
        'x-api-key': validToken,
      });
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
    });

    it('resolves orgId to the org that owns the most api_keys when one exists', async () => {
      const db = getDb();
      db.prepare(
        "INSERT INTO organizations (id, name, created_at) VALUES (42, 'work', datetime('now'))"
      ).run();
      // Two api_keys for org 42, one for org 1 — org 42 wins.
      db.prepare(
        "INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled) VALUES (42, 'groq', 'x', 'x', 'x', 'unknown', 1)"
      ).run();
      db.prepare(
        "INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled) VALUES (42, 'cerebras', 'x', 'x', 'x', 'unknown', 1)"
      ).run();
      db.prepare(
        "INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled) VALUES (1, 'ollama', 'x', 'x', 'x', 'unknown', 1)"
      ).run();

      const app = buildApp();
      const { status, body } = await callJson(app, 'GET', '/v1/anything', {
        Authorization: `Bearer ${validToken}`,
      });
      expect(status).toBe(200);
      expect(body.orgId).toBe(42);
    });
  });

  describe('401 — openai format (default for /v1/*)', () => {
    it('rejects a missing token', async () => {
      const app = buildApp();
      const { status, body } = await callJson(app, 'GET', '/v1/anything');
      expect(status).toBe(401);
      expect(body).toMatchObject({ error: { type: 'authentication_error' } });
      expect(body.error.message).toBeDefined();
    });

    it('rejects a wrong-length token without throwing', async () => {
      // Regression guard: a short token should not trigger a buffer-mismatch
      // exception in the timing-safe compare. Previously this 500'd.
      const app = buildApp();
      const { status, body } = await callJson(app, 'GET', '/v1/anything', {
        Authorization: 'Bearer sk-wrong-token-here',
      });
      expect(status).toBe(401);
      expect(body).toMatchObject({ error: { type: 'authentication_error' } });
    });
  });

  describe('401 — anthropic format (only for /v1/messages)', () => {
    it('the middleware picks anthropic format when path is /v1/messages', async () => {
      // This is the real production mounting pattern: one middleware, path-aware
      // format selection. /v1/messages must respond with the Anthropic shape.
      const app = buildApp();
      const { status, body } = await callJson(app, 'POST', '/v1/messages');
      expect(status).toBe(401);
      expect(body).toMatchObject({
        type: 'error',
        error: { type: 'authentication_error' },
      });
    });
  });

  describe('timing safety', () => {
    it('handles tokens of various lengths without throwing', async () => {
      // Smoke test: weird inputs (empty Bearer, very long, single char) must
      // not crash the middleware. All paths must return 401.
      const app = buildApp();
      const { status: s1 } = await callText(app, 'GET', '/v1/anything', { Authorization: 'Bearer x' });
      const { status: s2 } = await callText(app, 'GET', '/v1/anything', { Authorization: `Bearer ${'a'.repeat(500)}` });
      const { status: s3 } = await callText(app, 'GET', '/v1/anything', { Authorization: 'Bearer ' });
      expect(s1).toBe(401);
      expect(s2).toBe(401);
      expect(s3).toBe(401);
      // And the module actually exports the factory:
      const mod = await import('../../middleware/unifiedKey.js');
      expect(typeof mod.mountUnifiedKeyAuth).toBe('function');
    });
  });
});
