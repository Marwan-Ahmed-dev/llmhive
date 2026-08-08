import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { migrateDbSchema } from '../../db/migrations.js';
import * as keyDetector from '../../services/key-detector.js';

// Phase A.1 (2026-07-12): integration test for the /api/keys/detect
// endpoint. The keys-router test is mounted behind requireAuth, so we go
// through createApp() and seed a dashboard user.

async function callJson(
  app: Express,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  await new Promise<void>((r) => server.close(() => r()));
  return { status: res.status, body: json };
}

describe('GET /api/keys/detect (Smart Key Detection)', () => {
  let app: Express;
  let sessionToken: string;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    process.env.JWT_SECRET = 'test-secret-please-ignore';
    const db = initDb(':memory:');
    migrateDbSchema(db);

    // Create a dashboard user + session for requireAuth.
    const { createUser, createSession } = await import('../../services/auth.js');
    const user = createUser('test@example.com', 'password1234');
    sessionToken = createSession(user.userId);

    // Use the lookup helper from auth.ts — or fall back to the
    // settings-based unified key if a session helper isn't available.
    // (Both auth paths are exercised by other tests; we keep this one
    // narrow by re-using the bootstrap user.)
    void getDb(); // ensure the DB singleton is initialized

    app = createApp();
  });

  it('returns 400 when the key query parameter is missing', async () => {
    const { status, body } = await callJson(app, 'GET', '/api/keys/detect', undefined, {
      Authorization: `Bearer ${sessionToken}`,
    });
    expect(status).toBe(400);
    expect(body.error.message).toMatch(/key.*required/i);
  });

  it('detects a Groq key from the prefix alone (no probe)', async () => {
    const { status, body } = await callJson(
      app,
      'GET',
      '/api/keys/detect?key=' + encodeURIComponent('gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef'),
      undefined,
      { Authorization: `Bearer ${sessionToken}` },
    );
    expect(status).toBe(200);
    expect(body.probed).toBe(false);
    expect(body.matches[0]).toMatchObject({
      platform: 'groq',
      label: 'Groq',
      confidence: 'high',
    });
  });

  it('returns the unknown-platform result for a junk prefix', async () => {
    const { status, body } = await callJson(
      app,
      'GET',
      '/api/keys/detect?key=' + encodeURIComponent('totally-not-a-key'),
      undefined,
      { Authorization: `Bearer ${sessionToken}` },
    );
    expect(status).toBe(200);
    expect(body.matches[0].platform).toBe('unknown');
    expect(body.matches[0].confidence).toBe('low');
  });

  it('returns 401 when the caller is not authenticated', async () => {
    const { status } = await callJson(
      app,
      'GET',
      '/api/keys/detect?key=gsk_x',
    );
    expect(status).toBe(401);
  });

  it('with probe=1 on an ambiguous sk- key, returns the prefix-only match when the probe fails', async () => {
    // The probe path is real network code (up to 3 sequential fetches with
    // 3s timeouts). For this test we stub the probe to reject so the route
    // exercises its "probe failed → fall back to prefix" branch without
    // waiting for the worst-case 9s of network. The fallback path itself
    // is what we're asserting on.
    const probeSpy = vi.spyOn(keyDetector, 'probeAmbiguousOpenAICompat')
      .mockRejectedValueOnce(new Error('probe disabled in test'));
    try {
      const { status, body } = await callJson(
        app,
        'GET',
        '/api/keys/detect?key=' + encodeURIComponent('sk-fake1234567890abcdef1234567890abcdef1234567890ab') + '&probe=1',
        undefined,
        { Authorization: `Bearer ${sessionToken}` },
      );
      expect(status).toBe(200);
      // The top match should still be one of the OpenAI-compat candidates
      // (the probe didn't confirm any one, so the UI shows the prefix guess).
      expect(['openai', 'together', 'fireworks', 'deepinfra', 'deepseek',
              'dashscope', 'aihubmix', 'moonshot-cn', 'friendli',
              'vercel', 'llm7']).toContain(body.matches[0].platform);
      expect(body.matches[0].confidence).toBe('low');
      // The route reports the probe error so the UI can show "probe failed
      // (probe disabled in test)" alongside the prefix guess.
      expect(body.probed).toBe(false);
      expect(body.probeError).toMatch(/probe disabled in test/);
      // Sanity: the stubbed probe was actually called.
      expect(probeSpy).toHaveBeenCalledTimes(1);
    } finally {
      probeSpy.mockRestore();
    }
  });
});
