import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

// Phase 10 (2026-07-12) -- RAG end-to-end (documents + search + ask).

const chatCompletion = vi.fn();
const runEmbeddings = vi.fn();
const fakeProvider = { name: 'fake', chatCompletion } as any;

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, getProvider: () => fakeProvider, resolveProvider: () => fakeProvider }
})
vi.mock('../../services/embeddings.js', async () => {
  return { runEmbeddings: (...args: any[]) => runEmbeddings(...args) }
})

async function req(app: Express, method: string, path: string, body?: any) {
  const server = app.listen(0)
  const addr = server.address() as any
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  server.close()
  let json: any = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, body: json }
}

// Deterministic pseudo-embedder for tests: maps a string to a stable
// 32-dim vector so identical inputs land on identical embeddings and
// similar strings land on similar vectors (cosine).
function embed(input: string | string[]): { vectors: number[][]; family: string; platform: string; modelId: string; inputTokens: number | null } {
  const inputs = Array.isArray(input) ? input : [input]
  const vectors = inputs.map((text) => {
    const v: number[] = []
    let seed = 0
    for (let k = 0; k < text.length; k++) seed = (seed * 31 + text.charCodeAt(k)) | 0
    for (let k = 0; k < 32; k++) {
      seed = (seed * 1103515245 + 12345) | 0
      v.push(((seed >>> 0) % 1000) / 1000 - 0.5)
    }
    return v
  })
  return { vectors, family: 'test', platform: 'test', modelId: 'test-embedder', inputTokens: inputs.join(' ').length }
}

describe('RAG (Phase 10)', () => {
  let app: Express

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
    app = createApp()
    const db = getDb()
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0
    const { encrypted, iv, authTag } = encrypt('test-key', orgId)
    db.prepare(`INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled) VALUES (?, 'groq', 'test', ?, ?, ?, 'healthy', 1)`)
      .run(orgId, encrypted, iv, authTag)
  })

  beforeEach(() => {
    chatCompletion.mockReset()
    runEmbeddings.mockReset()
    // Default: deterministic embedder, friendly chat answer.
    runEmbeddings.mockImplementation((_m: any, inputs: string[]) => Promise.resolve(embed(inputs)))
    chatCompletion.mockResolvedValue({
      choices: [{ message: { role: 'assistant', content: 'Based on the context, the answer is 42.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
    })
  })

  it('indexes a document, then searches it', async () => {
    const { status, body } = await req(app, 'POST', '/v1/rag/documents', {
      name: 'trivia',
      content: 'Paris is the capital of France. The Eiffel Tower is in Paris. Mars is a planet, not a capital.',
    })
    if (status !== 201) throw new Error(`add doc failed: ${status} ${JSON.stringify(body)}`)
    expect(status).toBe(201)
    expect(body.chunkCount).toBeGreaterThanOrEqual(1)
    expect(body.id).toBeGreaterThan(0)

    const search = await req(app, 'GET', '/v1/rag/search?q=Paris%20capital')
    if (search.status !== 200) throw new Error(`search failed: ${search.status} ${JSON.stringify(search.body)}`)
    expect(search.status).toBe(200)
    expect(search.body.hits.length).toBeGreaterThan(0)
    expect(Number.isFinite(search.body.hits[0].score)).toBe(true)
  })

  it('POST /v1/rag/ask retrieves context and answers', async () => {
    await req(app, 'POST', '/v1/rag/documents', { name: 'doc-a', content: 'The capital of France is Paris.' })
    const { status, body } = await req(app, 'POST', '/v1/rag/ask', { question: 'What is the capital of France?', k: 2 })
    if (status !== 200) throw new Error(`ask failed: ${status} ${JSON.stringify(body)}`)
    expect(status).toBe(200)
    expect(body.answer).toContain('42') // the deterministic answer
    expect(body.sources.length).toBeGreaterThan(0)
    expect(body.sources[0].document).toBe('doc-a')
    // The chat completion must have been called with the retrieved
    // context included in the user message.
    const callArgs = chatCompletion.mock.calls[0]
    expect(callArgs[1][1].content).toContain('France is Paris')
  })

  it('lists and deletes documents', async () => {
    const doc = await req(app, 'POST', '/v1/rag/documents', { name: 'd1', content: 'short text' })
    const list = await req(app, 'GET', '/v1/rag/documents')
    expect(list.body.documents.find((d: any) => d.id === doc.body.id)).toBeTruthy()
    const del = await req(app, 'DELETE', `/v1/rag/documents/${doc.body.id}`)
    expect(del.status).toBe(200)
    const list2 = await req(app, 'GET', '/v1/rag/documents')
    expect(list2.body.documents.find((d: any) => d.id === doc.body.id)).toBeUndefined()
  })

  it('rejects when content is empty', async () => {
    const { status } = await req(app, 'POST', '/v1/rag/documents', { name: 'empty', content: '' })
    expect(status).toBe(400)
  })

  it('rejects when q is missing from search', async () => {
    const { status } = await req(app, 'GET', '/v1/rag/search')
    expect(status).toBe(400)
  })
})
