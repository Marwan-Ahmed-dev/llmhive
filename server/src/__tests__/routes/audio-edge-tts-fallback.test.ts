import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { audioRouter } from '../../routes/audio.js';

function callJson(app: Express, method: string, path: string, body?: unknown) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: any; raw: string; contentType?: string }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const init: RequestInit = {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, init);
    const buf = await res.arrayBuffer();
    const text = new TextDecoder().decode(buf);
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    await new Promise<void>((r) => server.close(() => r()));
    resolve({
      status: res.status,
      body: parsed,
      raw: text,
      contentType: res.headers.get('content-type') ?? undefined,
    });
  });
}

describe('/v1/audio/speech edge-tts fallback (post-F4)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = express();
    app.use(express.json());
    app.use(audioRouter);
  });

  beforeEach(() => {
    const db = getDb();
    db.prepare('DELETE FROM fallback_config').run();
    db.prepare('DELETE FROM models').run();
    db.prepare('DELETE FROM api_keys').run();
  });

  // Wraps global.fetch so only upstream calls (https://api.streamelements or
  // any non-loopback URL) are intercepted. The test's own callJson fetch
  // against 127.0.0.1 passes through to the real Express server.
  function mockUpstream(mp3: Uint8Array) {
    const realFetch = global.fetch;
    const fetchMock = vi.fn().mockImplementation(async (url: any, init?: any) => {
      if (typeof url === 'string' && url.startsWith('http://127.0.0.1')) {
        return realFetch(url, init);
      }
      return new Response(mp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;
    return {
      fetchMock,
      restore: () => { global.fetch = realFetch; },
    };
  }

  it('routes to edge-tts when no key is configured (default behavior)', async () => {
    const mp3 = new Uint8Array([0x49, 0x44, 0x33]);
    const { fetchMock, restore } = mockUpstream(mp3);
    try {
      const { status, contentType, raw } = await callJson(app, 'POST', '/speech', {
        model: 'tts-1', input: 'Hello.', voice: 'Brian',
      });
      expect(status).toBe(200);
      expect(contentType).toMatch(/mpeg/);
      const bytes = new Uint8Array(new TextEncoder().encode(raw));
      expect(bytes[0]).toBe(0x49);
      // The upstream mock was hit with the streamelements URL.
      const upstreamCall = fetchMock.mock.calls.find(c => typeof c[0] === 'string' && c[0].includes('streamelements'));
      expect(upstreamCall).toBeDefined();
      expect(upstreamCall![0] as string).toMatch(/streamelements/);
    } finally {
      restore();
    }
  });

  it('forces edge-tts when ttsProvider="edge-tts" even if keys are configured', async () => {
    const e = (await import('../../lib/crypto.js')).encrypt('sk-test', 1);
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, 'groq', 'test', ?, ?, ?, 'healthy', 1)
    `).run(e.encrypted, e.iv, e.authTag);

    const mp3 = new Uint8Array([0xAA, 0xBB]);
    const { fetchMock, restore } = mockUpstream(mp3);
    try {
      const { status, contentType } = await callJson(app, 'POST', '/speech', {
        model: 'tts-1', input: 'Hi', voice: 'Brian', ttsProvider: 'edge-tts',
      });
      expect(status).toBe(200);
      expect(contentType).toMatch(/mpeg/);
      const upstreamCall = fetchMock.mock.calls.find(c => typeof c[0] === 'string' && c[0].includes('streamelements'));
      expect(upstreamCall).toBeDefined();
    } finally {
      restore();
    }
  });

  it('returns 502 when DISABLE_EDGE_TTS=1 and no key is configured', async () => {
    const realEnv = process.env.DISABLE_EDGE_TTS;
    process.env.DISABLE_EDGE_TTS = '1';
    try {
      const { status, body } = await callJson(app, 'POST', '/speech', {
        model: 'tts-1', input: 'Hi', voice: 'Brian',
      });
      expect(status).toBe(502);
      expect(body.error.message).toMatch(/No working TTS/);
    } finally {
      if (realEnv === undefined) delete process.env.DISABLE_EDGE_TTS;
      else process.env.DISABLE_EDGE_TTS = realEnv;
    }
  });
});
