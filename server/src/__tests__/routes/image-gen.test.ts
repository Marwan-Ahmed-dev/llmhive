import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

// Phase 11 multi-modal (2026-07-20) -- /v1/images/generations.
//
// We mock the upstream provider network at the proxyFetch layer so
// the tests don't depend on Pollinations / HF / fal / Replicate
// actually being reachable. Each test stubs a single expected
// response shape from one of the four providers.

const proxyFetch = vi.fn();

vi.mock('../../lib/proxy.js', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, proxyFetch: (...args: any[]) => proxyFetch(...args) }
});

async function post(app: Express, path: string, body: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}`, ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text };
}

function pngBytes(seed = 0): Uint8Array {
  // 1x1 transparent PNG -- deterministic, no network needed.
  // Header + IHDR + IDAT + IEND.
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00,
    0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, 0x33, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
}

function mockProxyFetchOnce(fn) {
  proxyFetch.mockImplementationOnce(async (url, init) => {
    const res = await fn(url, init)
    // Make sure res.ok is set so the providers' `!res.ok` checks work.
    if (typeof res.ok !== 'boolean') {
      Object.defineProperty(res, 'ok', { get: () => res.status >= 200 && res.status < 300, enumerable: true })
    }
    return res
  })
}

describe('Image generation /v1/images/generations (Phase 11 multi-modal)', () => {
  let app: Express

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
    app = createApp()
    const db = getDb()
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0
    // Add API keys for the three non-anonymous providers.
    for (const platform of ['huggingface', 'fal', 'replicate'] as const) {
      const { encrypted, iv, authTag } = encrypt(`test-key-${platform}`, orgId)
      db.prepare(`
        INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
        VALUES (?, ?, 'test', ?, ?, ?, 'healthy', 1)
      `).run(orgId, platform, encrypted, iv, authTag)
    }
  })

  it('routes to Pollinations (anonymous, no key) and returns a base64 PNG', async () => {
    mockProxyFetchOnce(async (url) => ({
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      arrayBuffer: async () => pngBytes().buffer,
      text: async () => '',
      json: async () => null,
    }))
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'a cat', model: 'pollinations-flux' })
    if (status !== 200) throw new Error(`expected 200 got ${status}: ${JSON.stringify(body)}`)
    expect(status).toBe(200)
    expect(body.platform).toBe('pollinations')
    expect(body.model).toBe('pollinations-flux')
    expect(body.data.length).toBe(1)
    expect(body.data[0].b64_json).toMatch(/^data:image\/png;base64,/)
  })

  it('routes to HuggingFace when the model prefix matches', async () => {
    mockProxyFetchOnce(async (url, init) => {
      // The URL should be the SDXL endpoint.
      expect(url).toContain('stable-diffusion-xl-base-1.0')
      // The bearer token should be in the headers.
      expect((init?.headers as any)?.Authorization).toMatch(/^Bearer /)
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'image/jpeg' }),
        arrayBuffer: async () => pngBytes().buffer,
        text: async () => '',
        json: async () => null,
      }
    })
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'a dog', model: 'huggingface-sdxl' })
    expect(status).toBe(200)
    expect(body.platform).toBe('huggingface')
    expect(body.data[0].b64_json).toMatch(/^data:image\/jpeg;base64,/)
  })

  it('routes to fal and returns a URL when the provider gives one', async () => {
    mockProxyFetchOnce(async (url, init) => {
      expect(url).toContain('fal.run')
      expect((init?.headers as any)?.Authorization).toMatch(/^Key /)
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => JSON.stringify({ images: [{ url: 'https://fal.example/img.png' }] }),
        json: async () => ({ images: [{ url: 'https://fal.example/img.png' }] }),
      }
    })
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'a bird', model: 'fal-flux-schnell', response_format: 'url' })
    expect(status).toBe(200)
    expect(body.platform).toBe('fal')
    expect(body.data[0].url).toBe('https://fal.example/img.png')
  })

  it('routes to Replicate and returns a URL', async () => {
    mockProxyFetchOnce(async (url, init) => {
      expect(url).toContain('replicate.com/v1/predictions')
      expect((init?.headers as any)?.Authorization).toMatch(/^Bearer /)
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => JSON.stringify({ status: 'succeeded', output: ['https://replicate.example/img.png'] }),
        json: async () => ({ status: 'succeeded', output: ['https://replicate.example/img.png'] }),
      }
    })
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'a fish', model: 'replicate-sdxl', response_format: 'url' })
    expect(status).toBe(200)
    expect(body.platform).toBe('replicate')
    expect(body.data[0].url).toBe('https://replicate.example/img.png')
  })

  it('returns 400 when the model id is unknown', async () => {
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'x', model: 'unknown-model' })
    expect(status).toBe(400)
    expect(body.error.message).toContain('Unknown image model')
  })

  it('returns 400 when prompt is missing', async () => {
    const { status } = await post(app, '/v1/images/generations', { model: 'pollinations-flux' })
    expect(status).toBe(400)
  })

  it('returns 401 when a non-anonymous platform has no key configured', async () => {
    // The beforeAll set up HF, fal, replicate keys. Here we test
    // the negative path by temporarily deleting the HF row.
    const db = getDb()
    db.prepare("DELETE FROM api_keys WHERE platform = 'huggingface'").run()
    // No mock -- the route should reject before any network call.
    proxyFetch.mockClear()
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'x', model: 'huggingface-sdxl' })
    expect(status).toBe(401)
    expect(body.error.message).toContain('No API key')
  })

  it('returns 502 when the upstream errors', async () => {
    mockProxyFetchOnce(async () => ({
      status: 500,
      headers: new Headers({ 'content-type': 'text/plain' }),
      arrayBuffer: async () => new ArrayBuffer(0),
      text: async () => 'upstream blew up',
      json: async () => ({}),
    }))
    const { status, body } = await post(app, '/v1/images/generations', { prompt: 'a cat', model: 'pollinations-flux' })
    expect(status).toBe(502)
    expect(body.error.message).toContain('upstream')
  })
})
