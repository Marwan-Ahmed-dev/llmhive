/**
 * F5 (2026-07-21) — Web search + RAG answer endpoints.
 *
 *  - POST /v1/web/search  — proxy to Jina/Brave/DuckDuckGo with a fallback
 *  - POST /v1/rag/answer   — search the web, re-rank, ask the LLM with
 *                            inline citations, return {answer, citations}
 *
 * Both share the unified-key auth with the rest of /v1.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  webSearch,
  rerankResults,
  type WebSearchProvider,
} from '../services/web-search.js';
import { buildCitations, formatAnswerPrompt } from '../services/rag-v2.js';
import { resolveProvider } from '../providers/index.js';
import { decrypt } from '../lib/crypto.js';

export const webSearchRouter = Router();

const searchSchema = z.object({
  query: z.string().min(1),
  provider: z.enum(['jina', 'brave', 'duckduckgo']).optional(),
  fallback: z.enum(['jina', 'brave', 'duckduckgo']).optional(),
  maxResults: z.number().int().min(1).max(20).optional(),
  apiKey: z.string().optional(),
});

webSearchRouter.post('/web/search', async (req: Request, res: Response) => {
  const parsed = searchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const { query, provider, fallback, maxResults, apiKey } = parsed.data;
  const out = await webSearch({
    query,
    provider: provider as WebSearchProvider,
    fallback: fallback as WebSearchProvider,
    maxResults,
    apiKey,
  });
  res.json(out);
});

const answerSchema = z.object({
  question: z.string().min(1),
  model: z.string().optional(),
  provider: z.enum(['jina', 'brave', 'duckduckgo']).optional(),
  maxResults: z.number().int().min(1).max(10).optional(),
  apiKey: z.string().optional(),
  /** Opt-in to a stronger re-ranker. 'overlap' (default) is the
   *  free, fast bag-of-words heuristic. 'cross-encoder' hits the
   *  Jina Rerank API (or Cohere / BGE-HF, depending on jinaApiKey
   *  support) when jinaApiKey is provided; otherwise it falls
   *  through to overlap. */
  reRanker: z.enum(['overlap', 'cross-encoder']).optional(),
  /** Jina API key for the cross-encoder. Falls back to overlap
   *  when omitted. The same key typically works for Jina's Reader
   *  + Rerank APIs. */
  jinaApiKey: z.string().optional(),
  /** Optional model override for the cross-encoder. */
  rerankModel: z.string().optional(),
});

webSearchRouter.post('/rag/answer', async (req: Request, res: Response) => {
  const parsed = answerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const { question, model, provider, maxResults, apiKey, reRanker, jinaApiKey, rerankModel } = parsed.data;
  // Step 1: search the web.
  const search = await webSearch({
    query: question,
    provider: provider as WebSearchProvider,
    maxResults: maxResults ?? 5,
    apiKey,
  });
  // Step 2: re-rank. The dispatcher picks cross-encoder when
  // requested + a Jina key is set; otherwise the cheap overlap
  // heuristic runs (so the endpoint is free-by-default).
  const reranked = await rerankResults(question, search.results, {
    reRanker,
    jinaApiKey,
    model: rerankModel,
  });
  // Step 3: build citations.
  const sources = reranked.map((r, i) => ({
    id: r.id, text: r.snippet, title: r.title, url: r.url,
  }));
  const citations = buildCitations(sources);
  // Step 4: ask the LLM. The model + platform routing uses the same
  // active chain as the chat proxy — we don't re-implement the bandit.
  const prompt = formatAnswerPrompt(question, citations);
  // Reuse the proxy by calling chat completions internally. The user
  // provides the model; we route via the active chain.
  const { chain } = await import('../services/router.js').then(m => m.resolveRoutingChain(model ?? 'auto'));
  const entry = chain[0];
  if (!entry) {
    res.status(503).json({ error: { message: 'no available model to answer with' } });
    return;
  }
  const db = (await import('../db/index.js')).getDb();
  const key = db.prepare(`
    SELECT id, platform, base_url, api_style, encrypted_key, iv, auth_tag,
           request_path, extra_headers
    FROM api_keys
    WHERE enabled = 1 AND archived = 0 AND org_id = ?
      AND (id = ? OR (? IS NULL))
    ORDER BY id ASC
    LIMIT 1
  `).get(req.orgId!, entry.key_id ?? -1, entry.key_id ?? null) as KeyRow | undefined;
  if (!key) {
    res.status(503).json({ error: { message: `no API key for platform '${entry.platform}'` } });
    return;
  }
  let apiKeyStr: string;
  try {
    apiKeyStr = decrypt(key.encrypted_key, key.iv, key.auth_tag, req.orgId!);
  } catch {
    res.status(500).json({ error: { message: 'failed to decrypt API key' } });
    return;
  }
  const provider_ = resolveProvider(
    key.platform as never,
    key.base_url,
    (key.api_style ?? 'openai') as 'openai' | 'anthropic' | 'passthrough',
    { path: key.request_path ?? null, extraHeaders: parseExtraHeaders(key.extra_headers) },
  );
  if (!provider_) {
    res.status(503).json({ error: { message: `provider '${entry.platform}' not registered` } });
    return;
  }
  try {
    const result = await provider_.chatCompletion(
      apiKeyStr,
      [{ role: 'user', content: prompt }],
      entry.model_id,
      { max_tokens: 800, temperature: 0.3 },
    );
    const text = String(result.choices[0]?.message?.content ?? '');
    res.json({
      answer: text,
      citations: citations.map(c => ({ marker: c.marker, title: c.title, url: c.url })),
      search: { provider: search.provider, query: question, results: search.results },
    });
  } catch (err) {
    res.status(502).json({ error: { message: err instanceof Error ? err.message : String(err) } });
  }
});

interface KeyRow {
  id: number;
  platform: string;
  base_url: string | null;
  api_style: string | null;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  request_path: string | null;
  extra_headers: string | null;
}

function parseExtraHeaders(json: string | null | undefined): Record<string, string> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch { /* fall through */ }
  return null;
}
