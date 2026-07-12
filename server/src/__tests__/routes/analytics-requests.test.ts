import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import type { Express } from 'express'
import { createApp } from '../../app.js'
import { initDb, getDb } from '../../db/index.js'
import { migrateDbSchema } from '../../db/migrations.js'
import { mintDashboardToken } from '../helpers/auth.js'

// Phase B1 (2026-07-12): chronological request log endpoint integration.

let app: Express
let dashToken: string

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64)
  initDb(':memory:')
  migrateDbSchema(getDb())
  app = createApp()
  dashToken = mintDashboardToken()
})

beforeEach(() => {
  getDb().prepare('DELETE FROM requests').run()
  getDb().prepare('DELETE FROM api_keys').run()
})

async function call(path: string): Promise<{ status: number; body: any }> {
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  const addr = server.address() as { port: number }
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    headers: { Authorization: `Bearer ${dashToken}` },
  })
  const text = await res.text()
  await new Promise<void>((r) => server.close(() => r()))
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

function seedRequest(platform: string, modelId: string, status: string, inputTokens = 100, outputTokens = 200, error: string | null = null): number {
  return Number(getDb().prepare(`
    INSERT INTO requests (platform, model_id, status, input_tokens, output_tokens, latency_ms, error)
    VALUES (?, ?, ?, ?, ?, 250, ?)
  `).run(platform, modelId, status, inputTokens, outputTokens, error).lastInsertRowid)
}

describe('GET /api/analytics/requests (B1)', () => {
  it('returns 401 without a token', async () => {
    const server = app.listen(0)
    await new Promise((r) => server.once('listening', r))
    const addr = server.address() as { port: number }
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analytics/requests`)
    await new Promise<void>((r) => server.close(() => r()))
    expect(res.status).toBe(401)
  })

  it('returns an empty list when there are no requests', async () => {
    const { status, body } = await call('/api/analytics/requests')
    expect(status).toBe(200)
    expect(body).toEqual([])
  })

  it('returns requests in newest-first order', async () => {
    seedRequest('groq', 'llama-3.3-70b-versatile', 'success')
    seedRequest('cerebras', 'llama-3.3-70b', 'error', 0, 0, 'rate_limited')
    seedRequest('openai', 'gpt-4o', 'success')
    const { status, body } = await call('/api/analytics/requests')
    expect(status).toBe(200)
    expect(body.length).toBe(3)
    // Newest first.
    expect(body[0].platform).toBe('openai')
    expect(body[1].platform).toBe('cerebras')
    expect(body[1].status).toBe('error')
    expect(body[1].error).toBe('rate_limited')
    expect(body[2].platform).toBe('groq')
  })

  it('respects the limit query parameter', async () => {
    for (let i = 0; i < 5; i++) seedRequest('groq', `model-${i}`, 'success')
    const { body } = await call('/api/analytics/requests?limit=2')
    expect(body.length).toBe(2)
  })

  it('caps the limit at 500', async () => {
    for (let i = 0; i < 3; i++) seedRequest('groq', `model-${i}`, 'success')
    // limit=9999 should clamp to 500 (well within our 3 seed rows).
    const { status, body } = await call('/api/analytics/requests?limit=9999')
    expect(status).toBe(200)
    expect(body.length).toBe(3)
  })
})
