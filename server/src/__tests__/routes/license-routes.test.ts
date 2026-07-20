import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { issueLicenseKey, verifyLicenseKey } from '../../services/license.js';

// Phase 12 SaaS gate (2026-07-20) -- license routes end-to-end.

async function req(app: Express, method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const server = app.listen(0)
  const addr = server.address() as any
  const init: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}`, ...headers },
  }
  if (body) init.body = JSON.stringify(body)
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, init)
  const text = await res.text()
  server.close()
  let json: any = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, body: json }
}

describe('License routes (Phase 12 SaaS gate)', () => {
  let app: Express

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
    app = createApp()
  })

  beforeEach(() => {
    // Reset the 'personal' org's tier to 'free' so each test is hermetic.
    const db = getDb()
    db.prepare("UPDATE organizations SET tier = 'free' WHERE name = 'personal'").run()
    db.prepare("DELETE FROM license_keys").run()
    db.prepare("DELETE FROM license_activations").run()
  })

  it('GET /api/license/status returns the current tier (default free)', async () => {
    const { status, body } = await req(app, 'GET', '/v1/license/status')
    expect(status).toBe(200)
    expect(body.tier).toBe('free')
    expect(body.features).toBeDefined()
    expect(body.limits).toBeDefined()
    expect(body.license).toBeNull()
  })

  it('POST /api/license/activate accepts a valid key and flips the tier', async () => {
    const key = issueLicenseKey('pro', { org: 'test', label: 'Pro License' })
    const { status, body } = await req(app, 'POST', '/v1/license/activate', { key })
    expect(status).toBe(200)
    expect(body.tier).toBe('pro')
    expect(body.label).toBe('Pro License')

    // Verify the status reflects the new tier.
    const statusRes = await req(app, 'GET', '/v1/license/status')
    expect(statusRes.body.tier).toBe('pro')
    expect(statusRes.body.license.label).toBe('Pro License')
  })

  it('POST /api/license/activate rejects a malformed key with 400', async () => {
    const { status, body } = await req(app, 'POST', '/v1/license/activate', { key: 'llmhive_starter_only3parts' })
    expect(status).toBe(400)
    expect(body.error).toContain('malformed')
  })

  it('POST /api/license/activate rejects a tampered signature with 400', async () => {
    const key = issueLicenseKey('pro', { org: 'test', label: 'A' })
    const tampered = key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a')
    const { status, body } = await req(app, 'POST', '/v1/license/activate', { key: tampered })
    expect(status).toBe(400)
    expect(body.error).toContain('signature')
  })

  it('POST /api/license/activate rejects an expired key with 400', async () => {
    const key = issueLicenseKey('pro', { org: 'test', label: 'Old', exp: Math.floor(Date.now() / 1000) - 60 })
    const { status, body } = await req(app, 'POST', '/v1/license/activate', { key })
    expect(status).toBe(400)
    expect(body.error).toContain('expired')
  })

  it('rejects when the key field is missing', async () => {
    const { status } = await req(app, 'POST', '/v1/license/activate', {})
    expect(status).toBe(400)
  })

  it('POST /api/license/dev is gated behind LICENSE_DEV_ENDPOINT=1', async () => {
    delete process.env.LICENSE_DEV_ENDPOINT
    const r1 = await req(app, 'POST', '/v1/license/dev')
    expect(r1.status).toBe(404)

    process.env.LICENSE_DEV_ENDPOINT = '1'
    const r2 = await req(app, 'POST', '/v1/license/dev')
    expect(r2.status).toBe(200)
    expect(r2.body.tier).toBeTruthy()
    expect(r2.body.dev).toBe(true)
    delete process.env.LICENSE_DEV_ENDPOINT
  })
})
