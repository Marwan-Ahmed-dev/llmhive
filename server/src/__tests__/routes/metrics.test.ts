import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import type { Express } from 'express'
import { createApp } from '../../app.js'
import { initDb, getDb } from '../../db/index.js'
import { migrateDbSchema } from '../../db/migrations.js'
import { mintDashboardToken } from '../helpers/auth.js'

// Phase B3 (2026-07-12): Prometheus /metrics endpoint integration.

let app: Express

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64)
  initDb(':memory:')
  migrateDbSchema(getDb())
  app = createApp()
  // The endpoint is unauthenticated; mint a token to seed the user.
  mintDashboardToken()
})

beforeEach(() => {
  getDb().prepare('DELETE FROM requests').run()
  getDb().prepare('DELETE FROM api_keys').run()
})

async function call(path: string): Promise<{ status: number; body: string; contentType: string }> {
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  const addr = server.address() as { port: number }
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`)
  const body = await res.text()
  await new Promise<void>((r) => server.close(() => r()))
  return { status: res.status, body, contentType: res.headers.get('content-type') ?? '' }
}

function seedRequest(platform: string, modelId: string, status: string, inTok = 100, outTok = 200, latMs = 250): void {
  getDb().prepare(`
    INSERT INTO requests (platform, model_id, status, input_tokens, output_tokens, latency_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(platform, modelId, status, inTok, outTok, latMs)
}

describe('GET /metrics (B3)', () => {
  it('returns 200 with the prom text format on an empty DB', async () => {
    const { status, body, contentType } = await call('/metrics')
    expect(status).toBe(200)
    expect(contentType).toMatch(/text\/plain/)
    expect(body).toMatch(/# HELP llmhive_up/)
    expect(body).toMatch(/^llmhive_up 1$/m)
    // Migrations create a default org at id=1; mintDashboardToken
    // creates a second. We don't pin the exact count — just that the
    // metric is present and a positive integer.
    expect(body).toMatch(/llmhive_organizations \d+/)
    expect(body).toMatch(/llmhive_active_api_keys 0/)
  })

  it('reports request counters per platform and status', async () => {
    seedRequest('groq', 'llama', 'success', 100, 200, 100)
    seedRequest('groq', 'llama', 'success', 50, 100, 200)
    seedRequest('cerebras', 'llama', 'error', 0, 0, 50)
    const { body } = await call('/metrics')
    expect(body).toMatch(/llmhive_requests_total\{platform="groq",status="success"\} 2/)
    expect(body).toMatch(/llmhive_requests_total\{platform="cerebras",status="error"\} 1/)
    expect(body).toMatch(/llmhive_input_tokens_total\{platform="groq"\} 150/)
    expect(body).toMatch(/llmhive_output_tokens_total\{platform="groq"\} 300/)
    expect(body).toMatch(/llmhive_request_latency_ms_sum\{platform="groq"\} 300/)
    expect(body).toMatch(/llmhive_request_count\{platform="groq"\} 2/)
  })

  it('counts enabled, non-archived api keys', async () => {
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled, archived)
      VALUES (1, 'groq', 'x', 'x', 'x', 'unknown', 1, 0)
    `).run()
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled, archived)
      VALUES (1, 'cerebras', 'x', 'x', 'x', 'unknown', 0, 0)
    `).run()
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, status, enabled, archived)
      VALUES (1, 'ollama', 'x', 'x', 'x', 'unknown', 1, 1)
    `).run()
    const { body } = await call('/metrics')
    expect(body).toMatch(/llmhive_active_api_keys 1/)
  })
})
