// Phase 6.2 — Semantic cache for the chat-completions proxy.
//
// Repeated similar prompts should hit a cache instead of re-routing. The
// cache key is the cosine similarity of the prompt embedding against
// stored embeddings. If a cached entry has cosine ≥ COSINE_THRESHOLD AND
// the model + org match AND the entry is not expired, return the stored
// response without re-running the model.
//
// Why a separate cache table instead of Redis:
//   - This is a single-server local proxy. A SQLite table is the
//     simplest correct answer; an in-process LRU bounds memory.
//   - Per-org scoping is the same primitive as the rest of Phase 1
//     (org_id on every row, no cross-org reads).
//   - The cache is small and infrequently-hit relative to the proxy's
//     per-request work; the cosine scan over a few hundred rows is
//     negligible.
//
// Bypass conditions (the cache is NOT consulted when any of these hold):
//   - The request has tools (response depends on tool state, not just
//     the prompt).
//   - The request asks for streaming (SSE can't replay a cached body).
//   - The request is non-deterministic for another reason (e.g. seed-less
//     temperature > 0). Temperature = 0 is treated as deterministic;
//     higher temperatures still go through the cache (faster, even if
//     occasionally not exactly the same answer).
//
// Embedder: a pluggable function so tests can use a deterministic
// word-bag embedder without depending on a real embeddings provider.
// Production wires runEmbeddings (existing embeddings service).

import crypto from 'crypto';
import { getDb } from '../db/index.js';

export const COSINE_THRESHOLD = 0.97;
const DEFAULT_TTL_MS = Number(process.env.SEMANTIC_CACHE_TTL_MS) || 60 * 60 * 1000; // 1h
const MAX_ROWS = Number(process.env.SEMANTIC_CACHE_MAX_ROWS) || 1000;

export interface CacheGetInput {
  orgId: number;
  model: string;
  prompt: string;
  embedder?: EmbedderFn;
}

export interface CacheSetInput {
  orgId: number;
  model: string;
  prompt: string;
  response: unknown;
  ttlMs?: number;
  embedder?: EmbedderFn;
}

export interface CacheHit {
  /** Cached response, parsed from JSON. */
  response: unknown;
  /** Cosine similarity between the query and the matched entry. */
  cosine: number;
  /** Whether this was an exact-prompt match (cosine === 1). */
  exact: boolean;
}

export interface CacheStats {
  rows: number;
  hits: number;
  misses: number;
}

export type EmbedderFn = (text: string) => Promise<number[]>;

let hits = 0;
let misses = 0;

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

interface CacheRow {
  id: number;
  org_id: number;
  model: string;
  prompt_hash: string;
  embedding_json: string;
  response_json: string;
  created_at_ms: number;
  expires_at_ms: number;
}

/**
 * Look up a cached response. Returns null on miss. The embedder is
 * called with the query prompt; cosine ≥ threshold against any row's
 * embedding (in the same org + model + not expired) is a hit.
 */
export async function cacheGet(input: CacheGetInput): Promise<CacheHit | null> {
  const embedding = input.embedder
    ? await input.embedder(input.prompt)
    : await defaultEmbedder(input.prompt);
  const exactHash = hashText(input.prompt);
  const now = Date.now();

  // Fast path: exact prompt hash hit.
  const exact = getDb().prepare(`
    SELECT id, response_json, expires_at_ms FROM semantic_cache
     WHERE org_id = ? AND model = ? AND prompt_hash = ? AND expires_at_ms > ?
     ORDER BY id DESC LIMIT 1
  `).get(input.orgId, input.model, exactHash, now) as { id: number; response_json: string; expires_at_ms: number } | undefined;
  if (exact) {
    hits++;
    return { response: JSON.parse(exact.response_json), cosine: 1, exact: true };
  }

  // Cosine path: scan the org+model's non-expired rows.
  const rows = getDb().prepare(`
    SELECT id, embedding_json, response_json, expires_at_ms FROM semantic_cache
     WHERE org_id = ? AND model = ? AND expires_at_ms > ?
  `).all(input.orgId, input.model, now) as Pick<CacheRow, 'id' | 'embedding_json' | 'response_json' | 'expires_at_ms'>[];

  let best: { row: typeof rows[number]; cosine: number } | null = null;
  for (const row of rows) {
    const rowEmb = JSON.parse(row.embedding_json) as number[];
    const c = cosine(embedding, rowEmb);
    if (c >= COSINE_THRESHOLD && (!best || c > best.cosine)) {
      best = { row, cosine: c };
    }
  }
  if (best) {
    hits++;
    return { response: JSON.parse(best.row.response_json), cosine: best.cosine, exact: false };
  }
  misses++;
  return null;
}

/**
 * Store a response. The embedding is computed at write time so reads
 * don't need to re-embed every cached row. TTL defaults to 1h; the
 * store also enforces MAX_ROWS by deleting the oldest rows past the cap.
 */
export async function cacheSet(input: CacheSetInput): Promise<void> {
  const embedding = input.embedder
    ? await input.embedder(input.prompt)
    : await defaultEmbedder(input.prompt);
  const promptHash = hashText(input.prompt);
  const now = Date.now();
  const expiresAtMs = now + (input.ttlMs ?? DEFAULT_TTL_MS);
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO semantic_cache (org_id, model, prompt_hash, embedding_json, response_json, created_at_ms, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.orgId, input.model, promptHash,
      JSON.stringify(embedding), JSON.stringify(input.response),
      now, expiresAtMs,
    );
    // Enforce the row cap by deleting the oldest rows past MAX_ROWS.
    db.prepare(`
      DELETE FROM semantic_cache WHERE id IN (
        SELECT id FROM semantic_cache ORDER BY id DESC LIMIT -1 OFFSET ?
      )
    `).run(MAX_ROWS);
  });
  tx();
}

/** Clear cache entries for an (org, model) pair. */
export function cacheClear(filter: { orgId?: number; model?: string; all?: boolean }): number {
  if (filter.all) {
    const r = getDb().prepare('DELETE FROM semantic_cache').run();
    return r.changes;
  }
  const wheres: string[] = [];
  const values: unknown[] = [];
  if (filter.orgId !== undefined) { wheres.push('org_id = ?'); values.push(filter.orgId); }
  if (filter.model) { wheres.push('model = ?'); values.push(filter.model); }
  const where = wheres.length > 0 ? 'WHERE ' + wheres.join(' AND ') : '';
  const r = getDb().prepare(`DELETE FROM semantic_cache ${where}`).run(...values);
  return r.changes;
}

export function cacheStats(): CacheStats {
  const row = getDb().prepare('SELECT COUNT(*) AS c FROM semantic_cache').get() as { c: number };
  return { rows: row.c, hits, misses };
}

/** Test-only: reset the in-process hit/miss counters. */
export function __resetSemanticCacheForTests(): void {
  hits = 0;
  misses = 0;
}

/**
 * Default embedder. In production this would call runEmbeddings with
 * the configured embedding family. The implementation is intentionally
 * pluggable so tests can use a deterministic word-bag embedder.
 */
async function defaultEmbedder(_text: string): Promise<number[]> {
  // Real embedder wiring is left to the integration with runEmbeddings
  // (see services/embeddings.ts). When called from the proxy, the
  // caller injects the real embedder; in unit tests, a deterministic
  // stub is used.
  return [];
}
