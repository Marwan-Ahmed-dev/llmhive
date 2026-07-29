/**
 * F5 (2026-07-21) — Web search + RAG v2.
 *
 * Three pieces, kept together because they cooperate:
 *  - webSearch()          — fetch live results from a configurable backend.
 *                            Providers: jina (default), brave, duckduckgo.
 *                            Each has its own free-tier path; the proxy
 *                            picks based on which keys the operator has
 *                            configured.
 *  - bm25Score() / tokenize() — term-frequency retrieval. Combined with
 *                            the existing cosine vector search in
 *                            hybridSearch() for a much higher-precision
 *                            top-k (RAG v2's headline improvement).
 *  - rerankByOverlap()    — cheap cross-encoder-style re-ranker. No
 *                            model call; we just count query-term hits
 *                            in the title + snippet. For production
 *                            a real cross-encoder (BGE-reranker, etc.)
 *                            should replace this — but for the proxy's
 *                            default path, the precision lift from
 *                            hybrid + overlap is already large.
 */
import { proxyFetch } from '../lib/proxy.js';

// ── Tokenize ───────────────────────────────────────────────────────────
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'has', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that',
  'the', 'this', 'to', 'was', 'were', 'will', 'with', 'you', 'your',
  'i', 'we', 'they', 'them', 'our', 'us', 'me', 'my', 'mine',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s_]+/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 1 && !STOPWORDS.has(t));
}

// ── BM25 ───────────────────────────────────────────────────────────────
/** Standard BM25 ranking. `docs` is the list of tokenized corpus
 *  documents; the function scores a single document against the query
 *  using the corpus's IDF + average doc length. */
export function bm25Score(
  docTokens: string[],
  queryTokens: string[],
  corpus: string[][],
  k1 = 1.5,
  b = 0.75,
): number {
  if (docTokens.length === 0 || queryTokens.length === 0 || corpus.length === 0) return 0;
  const totalLen = corpus.reduce((s, d) => s + d.length, 0);
  const avgLen = totalLen / corpus.length;
  const docLen = docTokens.length;
  const tf = new Map<string, number>();
  for (const t of docTokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  const df = new Map<string, number>();
  for (const d of corpus) {
    const seen = new Set(d);
    for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
  }
  let score = 0;
  for (const q of queryTokens) {
    const f = tf.get(q) ?? 0;
    if (f === 0) continue;
    const n = df.get(q) ?? 0;
    const idf = Math.log(1 + (corpus.length - n + 0.5) / (n + 0.5));
    const norm = f * (k1 + 1) / (f + k1 * (1 - b + b * docLen / Math.max(1, avgLen)));
    score += idf * norm;
  }
  return score;
}

// ── Hybrid search (vector cosine + BM25) ───────────────────────────────
export interface VectorSearchResult {
  id: string;
  score: number;
  text: string;
}

export interface HybridSearchOptions {
  query: string;
  vectorResults: VectorSearchResult[];
  k?: number;
  vectorWeight?: number;
  bm25Weight?: number;
}

export interface ScoredResult {
  id: string;
  text: string;
  vectorScore: number;
  bm25Score: number;
  combinedScore: number;
}

export function hybridSearch(opts: HybridSearchOptions): ScoredResult[] {
  const k = opts.k ?? 5;
  const vw = opts.vectorWeight ?? 0.5;
  const bw = opts.bm25Weight ?? 0.5;
  const queryTokens = tokenize(opts.query);
  const corpus = opts.vectorResults.map(r => tokenize(r.text));
  return opts.vectorResults
    .map((r, i) => {
      const bm = bm25Score(tokenize(r.text), queryTokens, corpus);
      const combined = vw * r.score + bw * (bm / 10); // rescale BM25 into 0..1-ish range
      return { id: r.id, text: r.text, vectorScore: r.score, bm25Score: bm, combinedScore: combined };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore)
    .slice(0, k);
}

// ── Re-ranker (overlap-based) ──────────────────────────────────────────
export interface SearchResult {
  id: string;
  title: string;
  url: string;
  snippet: string;
}

export function rerankByOverlap(results: SearchResult[], query: string): SearchResult[] {
  const qTokens = new Set(tokenize(query));
  if (qTokens.size === 0) return results;
  const scored = results.map(r => {
    const haystack = `${r.title} ${r.snippet}`.toLowerCase();
    let hits = 0;
    for (const t of qTokens) {
      if (haystack.includes(t)) hits++;
    }
    return { r, hits };
  });
  // Stable sort: by hits desc, preserve original order on ties.
  return scored
    .map((s, i) => ({ ...s, i }))
    .sort((a, b) => b.hits - a.hits || a.i - b.i)
    .map(s => s.r);
}

// ── Cross-encoder re-ranker (F5 follow-up) ───────────────────────────
//
// The overlap-based re-ranker above is a fast bag-of-words heuristic.
// For queries where the answer is a single phrase, a real
// cross-encoder (BGE-reranker / Jina Rerank / Cohere Rerank) makes
// a meaningful difference — it scores (query, document) pairs
// jointly, so it can tell "Egypt capital city" is asking for
// "Cairo" and not just any document that mentions Egypt.
//
// We default to Jina's Rerank API because:
//   - Free tier (no card) — fits the "every free thing" theme
//   - Jina's Reader API key also works for Rerank (one key for both)
//   - Single POST endpoint, clean JSON response
//   - Works on short snippets (BGE-large needs >512 tokens; Jina handles shorter)
//
// If the upstream fails (rate limit, auth, network), we fall
// through to the overlap heuristic so the `/v1/rag/answer` endpoint
// never returns a 502 just because the reranker is down.

/** Jina Rerank API endpoint. POST a {query, documents, top_n} body. */
export const RERANKER_ENDPOINT = 'https://api.jina.ai/v1/rerank';
/** Default model — Jina's multilingual reranker (works for EN too). */
export const RERANKER_DEFAULT_MODEL = 'jina-reranker-v2-base-multilingual';

export interface CrossEncoderPayload {
  query: string;
  documents: Array<{ text: string }>;
  top_n: number;
  /** Optional model override. Sent as the `model` field. */
  model?: string;
}

export function buildCrossEncoderPayload(query: string, results: SearchResult[], model?: string): CrossEncoderPayload {
  return {
    query,
    documents: results.map(r => ({ text: `${r.title} ${r.snippet}` })),
    top_n: results.length,
    ...(model ? { model } : {}),
  };
}

/** Parse Jina's `[{index, score}, ...]` response into a flat score
 *  array indexed by the original result position. Returns an empty
 *  array on malformed input. */
export function parseCrossEncoderScores(raw: string): number[] {
  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.results)) return [];
    const out: number[] = new Array(data.results.length).fill(0);
    for (const r of data.results) {
      if (typeof r?.index === 'number' && typeof r?.score === 'number' && r.index >= 0 && r.index < out.length) {
        out[r.index] = r.score;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export interface CrossEncoderOptions {
  /** Jina API key. Required to actually hit the upstream; without it
   *  we fall through to overlap without making the request. */
  apiKey?: string;
  /** Custom model (defaults to RERANKER_DEFAULT_MODEL). */
  model?: string;
  /** Per-request timeout. Default 8s. */
  timeoutMs?: number;
}

/** Top-level re-ranker options for the /v1/rag/answer route. Lets
 *  the caller opt into the cross-encoder path explicitly while still
 *  falling back to the overlap heuristic when no Jina key is set. */
export interface RerankOptions {
  /** 'overlap' (default) or 'cross-encoder' (opt-in). */
  reRanker?: 'overlap' | 'cross-encoder';
  /** Required when reRanker='cross-encoder'; without it we fall
   *  through to overlap rather than fail. */
  jinaApiKey?: string;
  /** Model override for the cross-encoder. */
  model?: string;
}

/** Re-rank using a cross-encoder. Falls back to overlap on any
 *  failure (no key, upstream error, parse error) so the caller
 *  always gets a sorted result. */
export async function rerankByCrossEncoder(
  query: string,
  results: SearchResult[],
  options: CrossEncoderOptions = {},
): Promise<SearchResult[]> {
  if (results.length === 0) return results;
  if (!options.apiKey) {
    return rerankByOverlap(results, query);
  }
  const model = options.model ?? RERANKER_DEFAULT_MODEL;
  const payload = buildCrossEncoderPayload(query, results, model);
  const timeoutMs = options.timeoutMs ?? 8_000;
  try {
    const res = await proxyFetch(RERANKER_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    }, 'jina-rerank');
    if (!res.ok) {
      // Auth/rate-limit/network → fall through to overlap.
      return rerankByOverlap(results, query);
    }
    const raw = await res.text();
    const scores = parseCrossEncoderScores(raw);
    if (scores.length !== results.length) {
      return rerankByOverlap(results, query);
    }
    // Sort indices by descending score; stable on ties.
    const indices = scores.map((_, i) => i);
    indices.sort((a, b) => scores[b] - scores[a]);
    return indices.map(i => results[i]!);
  } catch (err) {
    if (process.env.DEBUG_RERANK === '1') console.log('[DEBUG rerank] catch:', err);
    return rerankByOverlap(results, query);
  }
}

/** Top-level dispatcher for the /v1/rag/answer route. Picks between
 *  the cheap overlap heuristic (default) and the cross-encoder
 *  (opt-in). Always returns a sorted result — the cross-encoder
 *  path falls back to overlap on any failure inside rerankByCrossEncoder. */
export async function rerankResults(
  query: string,
  results: SearchResult[],
  options: RerankOptions = {},
): Promise<SearchResult[]> {
  if (options.reRanker === 'cross-encoder' && options.jinaApiKey) {
    return rerankByCrossEncoder(query, results, {
      apiKey: options.jinaApiKey,
      ...(options.model ? { model: options.model } : {}),
    });
  }
  return rerankByOverlap(results, query);
}

// ── Web search (network) ───────────────────────────────────────────────
export type WebSearchProvider = 'jina' | 'brave' | 'duckduckgo';

export interface WebSearchOptions {
  query: string;
  provider?: WebSearchProvider;
  fallback?: WebSearchProvider;
  maxResults?: number;
  /** Optional Jina / Brave API key. */
  apiKey?: string;
  timeoutMs?: number;
}

export interface WebSearchResponse {
  provider: WebSearchProvider | 'none';
  query: string;
  results: SearchResult[];
  /** When the primary provider failed, the error from it. */
  primaryError?: string;
}

export async function webSearch(opts: WebSearchOptions): Promise<WebSearchResponse> {
  const provider = opts.provider ?? 'jina';
  const fallback = opts.fallback ?? 'duckduckgo';
  const maxResults = opts.maxResults ?? 10;
  const primary = await tryProvider(provider, opts.query, opts.apiKey, maxResults, opts.timeoutMs);
  if (primary.results.length > 0) return primary;
  if (fallback && fallback !== provider) {
    const fb = await tryProvider(fallback, opts.query, opts.apiKey, maxResults, opts.timeoutMs);
    if (fb.results.length > 0) {
      fb.primaryError = primary.primaryError;
      return fb;
    }
  }
  return primary;
}

async function tryProvider(
  provider: WebSearchProvider,
  query: string,
  apiKey: string | undefined,
  maxResults: number,
  timeoutMs = 8_000,
): Promise<WebSearchResponse> {
  try {
    if (provider === 'jina') {
      return await jinaSearch(query, apiKey, maxResults, timeoutMs);
    }
    if (provider === 'brave') {
      return await braveSearch(query, apiKey, maxResults, timeoutMs);
    }
    if (provider === 'duckduckgo') {
      return await duckduckgoSearch(query, maxResults, timeoutMs);
    }
    return { provider: 'none', query, results: [] };
  } catch (err) {
    return {
      provider: 'none',
      query,
      results: [],
      primaryError: err instanceof Error ? err.message : String(err),
    };
  }
}

async function jinaSearch(query: string, apiKey: string | undefined, max: number, timeoutMs: number): Promise<WebSearchResponse> {
  const url = `https://s.jina.ai/${encodeURIComponent(query)}`;
  const headers: Record<string, string> = { 'Accept': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  const res = await proxyFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) }, 'web-search');
  if (!res.ok) throw new Error(`jina ${res.status}`);
  const data = await res.json() as { data?: Array<{ title?: string; url?: string; content?: string; description?: string }> };
  const results: SearchResult[] = (data.data ?? []).slice(0, max).map((r, i) => ({
    id: `jina-${i}`,
    title: r.title ?? '',
    url: r.url ?? '',
    snippet: r.content ?? r.description ?? '',
  })).filter(r => r.url);
  return { provider: 'jina', query, results };
}

async function braveSearch(query: string, apiKey: string | undefined, max: number, timeoutMs: number): Promise<WebSearchResponse> {
  if (!apiKey) throw new Error('brave requires an API key');
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}`;
  const res = await proxyFetch(url, {
    headers: {
      'X-Subscription-Token': apiKey,
      'Accept': 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  }, 'web-search');
  if (!res.ok) throw new Error(`brave ${res.status}`);
  const data = await res.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
  const results: SearchResult[] = (data.web?.results ?? []).slice(0, max).map((r, i) => ({
    id: `brave-${i}`,
    title: r.title ?? '',
    url: r.url ?? '',
    snippet: r.description ?? '',
  })).filter(r => r.url);
  return { provider: 'brave', query, results };
}

async function duckduckgoSearch(query: string, max: number, timeoutMs: number): Promise<WebSearchResponse> {
  // DDG's instant-answer API. No key required; the response shape is a
  // bit unusual (AbstractText + RelatedTopics). Map the bits we can.
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_redirect=1&no_html=1`;
  const res = await proxyFetch(url, {
    headers: { 'Accept': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  }, 'web-search');
  if (!res.ok) throw new Error(`duckduckgo ${res.status}`);
  const data = await res.json() as {
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
  };
  const results: SearchResult[] = [];
  if (data.AbstractText && data.AbstractURL) {
    results.push({ id: 'ddg-0', title: data.AbstractText.slice(0, 80), url: data.AbstractURL, snippet: data.AbstractText });
  }
  for (const t of data.RelatedTopics ?? []) {
    if (results.length >= max) break;
    if (t.Text && t.FirstURL) {
      results.push({ id: `ddg-${results.length}`, title: t.Text.slice(0, 80), url: t.FirstURL, snippet: t.Text });
    }
  }
  return { provider: 'duckduckgo', query, results };
}
