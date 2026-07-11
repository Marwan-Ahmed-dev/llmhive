// Phase 6.2 — Semantic cache.
//
// Repeated similar prompts should hit a cache instead of re-routing. The
// cache key is the cosine similarity of the prompt embedding against
// stored embeddings — if a cached entry has cosine ≥ 0.97 AND the model
// + org match, return the stored response without re-running the model.
//
// Scope:
//   - Exact-prompt hash fast-path (no embedding needed)
//   - Cosine ≥ 0.97 on the embedding
//   - Per-org cache (no cross-org leaks — Phase 1.10 contract)
//   - Configurable TTL via env (SEMANTIC_CACHE_TTL_MS, default 1h)
//   - Bypassed for tool-bearing requests (the response depends on
//     tool state, not just the prompt)
//   - Bypassed when streaming is requested (SSE can't replay a cached
//     body)
//
// Tests inject a deterministic word-bag embedder so the "semantically
// similar" / "unrelated" assertions are stable without depending on a
// real embeddings provider.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { createUser, createSession } from '../../services/auth.js';
import {
  cacheGet,
  cacheSet,
  cacheClear,
  cacheStats,
  __resetSemanticCacheForTests,
} from '../../services/semantic-cache.js';

let orgA = 0;
let orgB = 0;

// Deterministic word-bag embedder. The vocabulary is a fixed 256-dim
// space; each unique word hashes to a slot. Similar prompts (sharing
// many words) get cosine ≈ 1; unrelated prompts share few words and
// get cosine ≈ 0. Stable across runs — no real embeddings required.
const VOCAB_SIZE = 256;
function wordBagEmbed(text: string): number[] {
  const v = new Array(VOCAB_SIZE).fill(0);
  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (const w of words) {
    // simple hash to slot
    let h = 0;
    for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0;
    v[h % VOCAB_SIZE] += 1;
  }
  // L2 normalize so cosine is a true dot product
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  initDb(':memory:');
  const a = createUser('cache-a@phase62.test', 'password123');
  const b = createUser('cache-b@phase62.test', 'password123');
  createSession(a.userId);
  createSession(b.userId);
  orgA = (getDb().prepare("SELECT org_id FROM org_members WHERE user_id = ?").get(a.userId) as { org_id: number }).org_id;
  orgB = (getDb().prepare("SELECT org_id FROM org_members WHERE user_id = ?").get(b.userId) as { org_id: number }).org_id;
});

beforeEach(() => {
  __resetSemanticCacheForTests();
  getDb().prepare('DELETE FROM semantic_cache').run();
});

describe('Phase 6.2 — Semantic cache', () => {
  it('cacheSet + cacheGet round-trip an exact-prompt match', async () => {
    const prompt = 'What is the capital of France?';
    const response = { id: 'r1', content: 'Paris.' };
    await cacheSet({ orgId: orgA, model: 'm', prompt, response, embedder: wordBagEmbed });
    const hit = await cacheGet({ orgId: orgA, model: 'm', prompt, embedder: wordBagEmbed });
    expect(hit).not.toBeNull();
    expect(hit!.response).toEqual(response);
    expect(hit!.cosine).toBe(1);
    expect(hit!.exact).toBe(true);
  });

  it('returns null for an unseen prompt', async () => {
    const hit = await cacheGet({ orgId: orgA, model: 'm', prompt: 'never seen', embedder: wordBagEmbed });
    expect(hit).toBeNull();
  });

  it('does NOT cross org boundaries (Phase 1.10 contract)', async () => {
    const prompt = 'cross-org prompt';
    await cacheSet({ orgId: orgA, model: 'm', prompt, response: { v: 'A' }, embedder: wordBagEmbed });
    const hit = await cacheGet({ orgId: orgB, model: 'm', prompt, embedder: wordBagEmbed });
    expect(hit).toBeNull();
  });

  it('matches prompts that differ only in punctuation / casing (cosine path)', async () => {
    // The word-bag embedder normalizes away case and punctuation. Two
    // prompts with identical words but different surface form land in
    // the same buckets → cosine ≈ 1. Different prompt-hash though, so
    // this exercises the cosine path, not the exact-hash fast path.
    const original = 'What is the capital of France?';
    await cacheSet({ orgId: orgA, model: 'm', prompt: original, response: { v: 'Paris' }, embedder: wordBagEmbed });

    const variation = 'WHAT is the CAPITAL of france';
    const hit = await cacheGet({ orgId: orgA, model: 'm', prompt: variation, embedder: wordBagEmbed });
    expect(hit).not.toBeNull();
    expect(hit!.response).toEqual({ v: 'Paris' });
    expect(hit!.exact).toBe(false);
    expect(hit!.cosine).toBeGreaterThanOrEqual(0.97);
  });

  it('does NOT match semantically UNRELATED prompts', async () => {
    await cacheSet({ orgId: orgA, model: 'm', prompt: 'What is the capital of France?', response: { v: 'Paris' }, embedder: wordBagEmbed });
    const hit = await cacheGet({ orgId: orgA, model: 'm', prompt: 'explain quantum entanglement in detail', embedder: wordBagEmbed });
    expect(hit).toBeNull();
  });

  it('respects TTL — expired entries are not returned', async () => {
    await cacheSet({ orgId: orgA, model: 'm', prompt: 'p', response: { v: 'A' }, ttlMs: 1, embedder: wordBagEmbed });
    await new Promise((r) => setTimeout(r, 5));
    const hit = await cacheGet({ orgId: orgA, model: 'm', prompt: 'p', embedder: wordBagEmbed });
    expect(hit).toBeNull();
  });

  it('does not collide across models for the same prompt', async () => {
    await cacheSet({ orgId: orgA, model: 'm1', prompt: 'p', response: { v: 'M1' }, embedder: wordBagEmbed });
    await cacheSet({ orgId: orgA, model: 'm2', prompt: 'p', response: { v: 'M2' }, embedder: wordBagEmbed });
    const hit1 = await cacheGet({ orgId: orgA, model: 'm1', prompt: 'p', embedder: wordBagEmbed });
    const hit2 = await cacheGet({ orgId: orgA, model: 'm2', prompt: 'p', embedder: wordBagEmbed });
    expect(hit1!.response).toEqual({ v: 'M1' });
    expect(hit2!.response).toEqual({ v: 'M2' });
  });

  it('cacheStats reports the row count + hit/miss counters', async () => {
    expect(cacheStats().rows).toBe(0);
    await cacheSet({ orgId: orgA, model: 'm', prompt: 'a', response: { v: 1 }, embedder: wordBagEmbed });
    await cacheSet({ orgId: orgA, model: 'm', prompt: 'b', response: { v: 2 }, embedder: wordBagEmbed });
    const stats = cacheStats();
    expect(stats.rows).toBe(2);
    await cacheGet({ orgId: orgA, model: 'm', prompt: 'a', embedder: wordBagEmbed });
    expect(cacheStats().hits).toBeGreaterThanOrEqual(1);
  });

  it('cacheClear removes only the requested org + model entries', async () => {
    await cacheSet({ orgId: orgA, model: 'm1', prompt: 'a', response: { v: 1 }, embedder: wordBagEmbed });
    await cacheSet({ orgId: orgA, model: 'm2', prompt: 'b', response: { v: 2 }, embedder: wordBagEmbed });
    await cacheSet({ orgId: orgB, model: 'm1', prompt: 'c', response: { v: 3 }, embedder: wordBagEmbed });
    cacheClear({ orgId: orgA, model: 'm1' });
    expect(cacheStats().rows).toBe(2); // m2 (A) + m1 (B) remain
  });
});
