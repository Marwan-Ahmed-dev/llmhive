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
