import { describe, it, expect, beforeAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb } from '../../db/index.js';

// Phase 12 (2026-07-12) -- OpenAPI spec + docs page.

describe('OpenAPI spec + docs (Phase 12)', () => {
  let app: Express

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
    app = createApp()
  })

  it('GET /openapi.json returns a valid OpenAPI 3.1 document', async () => {
    const server = app.listen(0)
    const addr = server.address() as any
    const res = await fetch(`http://127.0.0.1:${addr.port}/openapi.json`)
    const body = await res.json()
    server.close()
    expect(res.status).toBe(200)
    expect(body.openapi).toBe('3.1.0')
    expect(body.info.title).toBe('llmhive')
    // A few headline paths the spec promises to document.
    expect(body.paths['/v1/chat/completions']).toBeDefined()
    expect(body.paths['/v1/embeddings']).toBeDefined()
    expect(body.paths['/v1/messages']).toBeDefined()
    expect(body.paths['/api/chat']).toBeDefined()
    expect(body.paths['/v1/rag/ask']).toBeDefined()
    expect(body.paths['/v1/eval/runs']).toBeDefined()
    expect(body.paths['/v1/files/extract']).toBeDefined()
    expect(body.paths['/api/ping']).toBeDefined()
    // Security schemes so SDK generators know how to auth.
    expect(body.components.securitySchemes.UnifiedKey).toBeDefined()
    expect(body.components.securitySchemes.UnifiedKey.scheme).toBe('bearer')
  })

  it('GET /docs serves a Swagger UI page that points at /openapi.json', async () => {
    const server = app.listen(0)
    const addr = server.address() as any
    const res = await fetch(`http://127.0.0.1:${addr.port}/docs`)
    const text = await res.text()
    server.close()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/html/)
    expect(text).toContain('/openapi.json')
    expect(text).toContain('SwaggerUIBundle')
  })
})
