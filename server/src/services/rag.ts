// Phase 10 (2026-07-12) -- minimal RAG (retrieval-augmented generation).
//
// Three primitives:
//   - POST /v1/rag/documents: take a chunk of text, split into ~512-token
//     chunks, embed each one through the existing /v1/embeddings pipeline,
//     and store the vectors in SQLite.
//   - GET /v1/rag/search: cosine-similarity top-k against the stored
//     vectors, returning the matching chunks with their source name and
//     the similarity score.
//   - POST /v1/rag/ask: end-to-end -- embed the question, retrieve the
//     top-k chunks, inject them as context into a chat completion, and
//     stream the answer.
//
// Implementation notes:
//   * Vectors are stored as JSON-in-TEXT (not BLOB) so they survive
//     schema migrations cleanly. At operator scale (hundreds of docs
//     × ~512-token chunks × ~1024 dims) this is plenty fast -- the
//     JS-side cosine is ~10ms for 10k vectors on a modern machine.
//   * If the corpus grows past ~50k chunks, swap to sqlite-vss or
//     a separate vector store; the API surface is the same.
//   * No background reindexing. Deletions are full-row; a future
//     "rebuild" endpoint can come later.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { routeRequest, recordRateLimitHit, recordSuccess, type RouteResult } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { runEmbeddings } from '../services/embeddings.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';

export const ragRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

interface ChunkRow {
  id: number
  document_id: number
  position: number
  text: string
  embedding: number[]
}

interface DocumentRow {
  id: number
  name: string
  chunk_count: number
  created_at: string
}

// Cheap, deterministic chunker. ~512-token windows with 50-token
// overlap so a sentence that straddles a boundary still lands in
// at least one chunk. We measure tokens as words * 1.3 which is
// good enough for English; multilingual corpora will want a real
// tokenizer here.
function chunkText(text: string, chunkWords = 380, overlapWords = 50): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  if (words.length <= chunkWords) return [words.join(' ')]
  const chunks: string[] = []
  let i = 0
  while (i < words.length) {
    const slice = words.slice(i, i + chunkWords)
    chunks.push(slice.join(' '))
    if (i + chunkWords >= words.length) break
    i += chunkWords - overlapWords
  }
  return chunks
}

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0
  let dot = 0; let na = 0; let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const den = Math.sqrt(na) * Math.sqrt(nb)
  return den === 0 ? 0 : dot / den
}

const AddDocumentSchema = z.object({
  name: z.string().min(1).max(200),
  content: z.string().min(1).max(2_000_000), // 2MB safety cap
})

ragRouter.post('/documents', handle(async (req, res) => {
  const parsed = AddDocumentSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') })
    return
  }
  const orgId = req.orgId ?? 1
  const { name, content } = parsed.data
  const db = getDb()
  const chunks = chunkText(content)
  if (chunks.length === 0) {
    res.status(400).json({ error: 'no text to index' })
    return
  }
  // Embed in one batch. The existing /v1/embeddings accepts a string
  // array and returns one vector per input.
  let vectors: number[][]
  try {
    const result = await runEmbeddings(undefined, chunks)
    vectors = result.vectors
  } catch (err: any) {
    res.status(502).json({ error: `embed failed: ${sanitizeProviderErrorMessage(err?.message) ?? 'unknown'}` })
    return
  }
  const docInsert = db.prepare('INSERT INTO rag_documents (org_id, name, chunk_count, created_at) VALUES (?, ?, ?, ?)')
  const chunkInsert = db.prepare('INSERT INTO rag_chunks (document_id, position, text, embedding) VALUES (?, ?, ?, ?)')
  const tx = db.transaction((rows: { text: string; embedding: number[] }[]) => {
    const r = docInsert.run(orgId, name, rows.length, new Date().toISOString())
    const id = Number(r.lastInsertRowid)
    rows.forEach((row, i) => chunkInsert.run(id, i, row.text, JSON.stringify(row.embedding)))
    return id
  })
  const docId = tx(chunks.map((text, i) => ({ text, embedding: vectors[i] })))
  res.status(201).json({ id: docId, name, chunkCount: chunks.length })
}))

const SearchSchema = z.object({
  q: z.string().min(1),
  k: z.number().int().min(1).max(50).default(5),
  // Optional document_id filter so a search can be scoped to a subset.
  documentId: z.number().int().optional(),
})

ragRouter.get('/search', handle(async (req, res) => {
  const parsed = SearchSchema.safeParse(req.query)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') })
    return
  }
  const orgId = req.orgId ?? 1
  const { q, k, documentId } = parsed.data
  let queryVec: number[]
  try {
    const result = await runEmbeddings(undefined, [q])
    queryVec = result.vectors[0]
  } catch (err: any) {
    res.status(502).json({ error: `embed failed: ${sanitizeProviderErrorMessage(err?.message) ?? 'unknown'}` })
    return
  }
  // Pull all chunks for the org, optionally scoped to one document.
  const sql = documentId
    ? `SELECT c.id, c.document_id, c.position, c.text, c.embedding, d.name
         FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id
        WHERE d.org_id = ? AND c.document_id = ?`
    : `SELECT c.id, c.document_id, c.position, c.text, c.embedding, d.name
         FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id
        WHERE d.org_id = ?`
  const rows = (documentId
    ? getDb().prepare(sql).all(orgId, documentId)
    : getDb().prepare(sql).all(orgId)) as { id: number; document_id: number; position: number; text: string; embedding: string; name: string }[]
  const scored = rows.map((r) => {
    const vec = JSON.parse(r.embedding) as number[]
    return { id: r.id, documentId: r.document_id, documentName: r.name, position: r.position, text: r.text, score: cosine(queryVec, vec) }
  })
  scored.sort((a, b) => b.score - a.score)
  res.json({ hits: scored.slice(0, k) })
}))

const AskSchema = z.object({
  question: z.string().min(1),
  k: z.number().int().min(1).max(20).default(4),
  model: z.string().min(1).optional(), // let the proxy pick by default
  system: z.string().optional(),
})

ragRouter.post('/ask', handle(async (req, res) => {
  const parsed = AskSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') })
    return
  }
  const orgId = req.orgId ?? 1
  const { question, k, model, system } = parsed.data

  // 1. Embed the question.
  let queryVec: number[]
  try {
    const result = await runEmbeddings(undefined, [question])
    queryVec = result.vectors[0]
  } catch (err: any) {
    res.status(502).json({ error: `embed failed: ${sanitizeProviderErrorMessage(err?.message) ?? 'unknown'}` })
    return
  }
  // 2. Top-k chunks across the org's corpus.
  const rows = getDb().prepare(`
    SELECT c.id, c.document_id, c.position, c.text, c.embedding, d.name
      FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id
     WHERE d.org_id = ?
  `).all(orgId) as { id: number; document_id: number; position: number; text: string; embedding: string; name: string }[]
  const scored = rows.map((r) => {
    const vec = JSON.parse(r.embedding) as number[]
    return { id: r.id, documentId: r.document_id, documentName: r.name, position: r.position, text: r.text, score: cosine(queryVec, vec) }
  })
  scored.sort((a, b) => b.score - a.score)
  const hits = scored.slice(0, k)
  // 3. Build a context block and a chat completion.
  const contextBlock = hits.map((h, i) => `[${i + 1}] (${h.documentName}, score ${h.score.toFixed(3)})\n${h.text}`).join('\n\n')
  const userMessage = `Use the following context to answer the question. If the context doesn't contain the answer, say so explicitly.\n\nContext:\n${contextBlock}\n\nQuestion: ${question}`
  const sysPrompt = system ?? 'You answer questions using the provided context. Quote the source by its [n] marker when you reference a fact. Be concise.'
  const messages = [
    { role: 'system' as const, content: sysPrompt },
    { role: 'user' as const, content: userMessage },
  ]
  // 4. Route + call.
  let route: RouteResult
  try {
    route = routeRequest(
      Math.ceil((userMessage.length + sysPrompt.length) / 4),
      undefined,
      model ? lookupModelDbId(model) : undefined,
      false, false, undefined, undefined, false, orgId,
    )
  } catch (err: any) {
    res.status(502).json({ error: sanitizeProviderErrorMessage(err?.message) ?? 'no available key' })
    return
  }
  try {
    const result = await route.provider.chatCompletion(route.apiKey, messages, route.modelId, {})
    const text = typeof result.choices?.[0]?.message?.content === 'string'
      ? result.choices[0].message.content
      : Array.isArray(result.choices?.[0]?.message?.content)
        ? result.choices[0].message.content.map((b: any) => b?.text ?? '').join('')
        : ''
    const inT = result.usage?.prompt_tokens ?? 0
    const outT = result.usage?.completion_tokens ?? 0
    recordRequest(route.platform, route.modelId, route.keyId, orgId)
    recordTokens(route.platform, route.modelId, route.keyId, orgId, inT + outT)
    recordSuccess(route.modelDbId)
    res.json({
      answer: text,
      model: route.modelId,
      sources: hits.map((h) => ({ id: h.id, document: h.documentName, position: h.position, score: h.score })),
      tokens: { input: inT, output: outT },
    })
  } catch (err: any) {
    res.status(502).json({ error: sanitizeProviderErrorMessage(err?.message) ?? 'upstream error' })
  }
}))

function lookupModelDbId(modelId: string): number | undefined {
  const row = getDb().prepare('SELECT id FROM models WHERE model_id = ? AND enabled = 1 LIMIT 1').get(modelId) as { id: number } | undefined
  return row?.id
}

ragRouter.get('/documents', handle(async (req, res) => {
  const orgId = req.orgId ?? 1
  const rows = getDb().prepare(`
    SELECT id, name, chunk_count, created_at
      FROM rag_documents
     WHERE org_id = ?
     ORDER BY id DESC LIMIT 200
  `).all(orgId)
  res.json({ documents: rows })
}))

ragRouter.delete('/documents/:id', handle(async (req, res) => {
  const id = parseInt(String(req.params.id ?? ''), 10)
  if (isNaN(id)) { res.status(400).json({ error: 'invalid id' }); return }
  const orgId = req.orgId ?? 1
  const tx = getDb().transaction(() => {
    getDb().prepare('DELETE FROM rag_chunks WHERE document_id = ?').run(id)
    getDb().prepare('DELETE FROM rag_documents WHERE id = ? AND org_id = ?').run(id, orgId)
  })
  tx()
  res.json({ deleted: true, id })
}))
