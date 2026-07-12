import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import type { Express } from 'express'
import { createApp } from '../../app.js'
import { initDb, getDb } from '../../db/index.js'
import { migrateDbSchema } from '../../db/migrations.js'
import { encrypt } from '../../lib/crypto.js'
import { mintDashboardToken } from '../helpers/auth.js'

// Phase A.3 (2026-07-12): integration tests for the /api/paid-keys
// routes. Authenticated via the dashboard session (same pattern as the
// existing /api/keys tests).

async function call(
  app: Express,
  method: string,
  path: string,
  body?: unknown,
  dashToken?: string,
): Promise<{ status: number; body: any }> {
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  const addr = server.address() as { port: number }
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(dashToken ? { Authorization: `Bearer ${dashToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  await new Promise<void>((r) => server.close(() => r()))
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

function seedPaidKey(orgId: number, platform: string, capCents: number | null = null): number {
  const { encrypted, iv, authTag } = encrypt('sk-fake', orgId)
  return Number(getDb().prepare(`
    INSERT INTO paid_keys (org_id, platform, label, encrypted_key, iv, auth_tag,
                           monthly_cap_cents, status, enabled)
    VALUES (?, ?, 'test-key', ?, ?, ?, ?, 'unknown', 1)
  `).run(orgId, platform, encrypted, iv, authTag, capCents).lastInsertRowid)
}

let app: Express
let dashToken: string
let userOrgId: number

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64)
  initDb(':memory:')
  migrateDbSchema(getDb())
  app = createApp()
  dashToken = mintDashboardToken()
  // mintDashboardToken() creates a NEW personal org (since the user is
  // the first user in this fresh :memory: DB, but the migrations already
  // seeded a default org at id=1; createUser inserts the next id, which
  // is 2). Read the user's actual org_id back from the DB so seeds use it.
  const user = getDb().prepare("SELECT id FROM users WHERE email = 'test@example.com'").get() as { id: number } | undefined
  if (!user) throw new Error('seedPaidKey setup: no test user found')
  const member = getDb().prepare("SELECT org_id AS orgId FROM org_members WHERE user_id = ?").get(user.id) as { orgId: number } | undefined
  if (!member) throw new Error('seedPaidKey setup: no org_member found')
  userOrgId = member.orgId
})

beforeEach(() => {
  // Each test starts with a clean paid_keys table. The DB singleton and
  // the app stay the same; only the rows change.
  getDb().prepare('DELETE FROM paid_keys').run()
})

describe('GET /api/paid-keys (A.3)', () => {
  it('returns 401 without a dashToken', async () => {
    const { status } = await call(app, 'GET', '/api/paid-keys')
    expect(status).toBe(401)
  })

  it('returns an empty list for a fresh org', async () => {
    const { status, body } = await call(app, 'GET', '/api/paid-keys', undefined, dashToken)
    expect(status).toBe(200)
    expect(body).toEqual([])
  })

  it('returns a masked key with spend status', async () => {
    seedPaidKey(userOrgId, 'openai', 10_00) // $10 cap
    const { status, body } = await call(app, 'GET', '/api/paid-keys', undefined, dashToken)
    expect(status).toBe(200)
    expect(body.length).toBe(1)
    const k = body[0]
    expect(k.platform).toBe('openai')
    expect(k.monthlyCapCents).toBe(1000)
    expect(k.spendCents).toBe(0)
    expect(k.spendFraction).toBe(0)
    expect(k.spendApproaching).toBe(false)
    expect(k.spendExceeded).toBe(false)
  })
})

describe('POST /api/paid-keys (A.3)', () => {
  it('rejects a request with no key field', async () => {
    const { status, body } = await call(app, 'POST', '/api/paid-keys', { platform: 'openai' }, dashToken)
    expect(status).toBe(400)
    // zod's missing-field error is 'Required'; a custom message would
    // require a more elaborate schema. The 400 status is the contract.
    expect(body.error.message).toBeDefined()
  })

  it('creates a paid key and returns 201', async () => {
    const { status, body } = await call(app, 'POST', '/api/paid-keys', {
      platform: 'openai',
      key: 'sk-test-fake-key-with-some-length',
      label: 'my openai key',
      monthlyCapCents: 500,
      includeInAuto: true,
    }, dashToken)
    expect(status).toBe(201)
    expect(body.platform).toBe('openai')
    expect(body.label).toBe('my openai key')
    expect(body.monthlyCapCents).toBe(500)
    expect(body.includeInAuto).toBe(true)
  })
})

describe('PATCH /api/paid-keys/:id (A.3)', () => {
  it('updates the cap and includeInAuto flag', async () => {
    const id = seedPaidKey(userOrgId, 'openai', null)
    const { status, body } = await call(app, 'PATCH', `/api/paid-keys/${id}`, {
      monthlyCapCents: 2000,
      includeInAuto: true,
    }, dashToken)
    expect(status).toBe(200)
    expect(body.monthlyCapCents).toBe(2000)
    expect(body.includeInAuto).toBe(true)
  })
})

describe('POST /api/paid-keys/:id/reset-spend (A.3)', () => {
  it('zeros the spend counter', async () => {
    const id = seedPaidKey(userOrgId, 'openai', 10_00)
    // Manually bump spend.
    getDb().prepare("UPDATE paid_keys SET spend_cents = 500 WHERE id = ?").run(id)
    const { status } = await call(app, 'POST', `/api/paid-keys/${id}/reset-spend`, {}, dashToken)
    expect(status).toBe(200)
    const row = getDb().prepare("SELECT spend_cents AS s FROM paid_keys WHERE id = ?").get(id) as { s: number }
    expect(row.s).toBe(0)
  })
})

describe('DELETE /api/paid-keys/:id (A.3)', () => {
  it('hard-deletes a paid key', async () => {
    const id = seedPaidKey(userOrgId, 'openai')
    const { status } = await call(app, 'DELETE', `/api/paid-keys/${id}`, undefined, dashToken)
    expect(status).toBe(200)
    const row = getDb().prepare("SELECT id FROM paid_keys WHERE id = ?").get(id)
    expect(row).toBeUndefined()
  })
})
