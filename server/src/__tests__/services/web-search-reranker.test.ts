import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  rerankByCrossEncoder,
  rerankResults,
  buildCrossEncoderPayload,
  parseCrossEncoderScores,
  RERANKER_DEFAULT_MODEL,
  RERANKER_ENDPOINT,
} from '../../services/web-search.js';
import type { SearchResult } from '../../services/web-search.js';

describe('cross-encoder re-ranker (F5 follow-up)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('buildCrossEncoderPayload / parseCrossEncoderScores', () => {
    it('builds the Jina-style {query, documents} payload from a query + results', () => {
      const results: SearchResult[] = [
        { id: 'a', title: 'A', url: 'https://a', snippet: 'snippet A' },
        { id: 'b', title: 'B', url: 'https://b', snippet: 'snippet B' },
      ];
      const payload = buildCrossEncoderPayload('what is X?', results);
      expect(payload).toEqual({
        query: 'what is X?',
        documents: [
          { text: 'A snippet A' },
          { text: 'B snippet B' },
        ],
        top_n: 2,
      });
    });

    it('parses a Jina-style scores response into a score array', () => {
      const body = JSON.stringify({
        results: [
          { index: 1, score: 0.92 },
          { index: 0, score: 0.41 },
        ],
      });
      const scores = parseCrossEncoderScores(body);
      expect(scores).toEqual([0.41, 0.92]); // sorted by index
    });

    it('returns an empty array on malformed JSON', () => {
      expect(parseCrossEncoderScores('not json')).toEqual([]);
    });

    it('exposes the default model + endpoint so the dashboard can surface them', () => {
      expect(RERANKER_DEFAULT_MODEL).toMatch(/bge|reranker|jina/i);
      expect(RERANKER_ENDPOINT).toMatch(/jina|huggingface|cohere/);
    });
  });

  describe('rerankByCrossEncoder (network)', () => {
    it('returns results sorted by descending score', async () => {
      const results: SearchResult[] = [
        { id: 'low', title: 'Irrelevant', url: 'https://a', snippet: 'unrelated topic' },
        { id: 'high', title: 'Relevant', url: 'https://b', snippet: 'exactly the answer' },
        { id: 'mid', title: 'Tangential', url: 'https://c', snippet: 'mentions it in passing' },
      ];
      const mp = buildCrossEncoderPayload('exact answer', results, RERANKER_DEFAULT_MODEL);
      // Jina returns scores per the original index.
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
        results: [
          { index: 0, score: 0.1 },
          { index: 1, score: 0.95 },
          { index: 2, score: 0.4 },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const ranked = await rerankByCrossEncoder('exact answer', results, { apiKey: 'sk-test' });
        expect(ranked.map(r => r.id)).toEqual(['high', 'mid', 'low']);
        // The URL we hit is the documented RERANKER_ENDPOINT.
        const [url] = fetchMock.mock.calls[0] as [string];
        expect(url).toBe(RERANKER_ENDPOINT);
        // The payload was sent in the request body.
        const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
        const body = JSON.parse(init.body as string);
        expect(body).toEqual(mp);
      } finally {
        global.fetch = realFetch;
      }
    });

    it('falls back to overlap-based order when the upstream fails', async () => {
      const results: SearchResult[] = [
        { id: 'a', title: 'cairo egypt capital', url: 'https://a', snippet: 'Cairo is the capital of Egypt' },
        { id: 'b', title: 'unrelated', url: 'https://b', snippet: 'no overlap here' },
      ];
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response('upstream down', { status: 503 }));
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const ranked = await rerankByCrossEncoder('cairo egypt', results, { apiKey: 'sk-test' });
        // The 'a' result mentions cairo + egypt → higher overlap score.
        expect(ranked[0]!.id).toBe('a');
      } finally {
        global.fetch = realFetch;
      }
    });
  });

  describe('rerankResults (dispatcher for /v1/rag/answer)', () => {
    it('uses overlap when reRanker is omitted', async () => {
      const results: SearchResult[] = [
        { id: 'a', title: 'unrelated', url: 'https://a', snippet: 'no match' },
        { id: 'b', title: 'exact match', url: 'https://b', snippet: 'exact' },
      ];
      // No fetch should be made; the dispatcher should never call upstream.
      const fetchMock = vi.fn();
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const ranked = await rerankResults('exact', results);
        // overlap picks 'b' first (it has 'exact'), 'a' second.
        expect(ranked.map(r => r.id)).toEqual(['b', 'a']);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        global.fetch = realFetch;
      }
    });

    it('uses cross-encoder when reRanker=cross-encoder and a Jina key is set', async () => {
      const results: SearchResult[] = [
        { id: 'low', title: 'Irrelevant', url: 'https://a', snippet: 'unrelated topic' },
        { id: 'high', title: 'Relevant', url: 'https://b', snippet: 'exactly the answer' },
        { id: 'mid', title: 'Tangential', url: 'https://c', snippet: 'mentions it in passing' },
      ];
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
        results: [
          { index: 0, score: 0.1 },
          { index: 1, score: 0.95 },
          { index: 2, score: 0.4 },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const ranked = await rerankResults('exact answer', results, {
          reRanker: 'cross-encoder',
          jinaApiKey: 'sk-jina',
        });
        expect(ranked.map(r => r.id)).toEqual(['high', 'mid', 'low']);
        // It should have hit the Jina rerank endpoint.
        const [url] = fetchMock.mock.calls[0] as [string];
        expect(url).toBe(RERANKER_ENDPOINT);
      } finally {
        global.fetch = realFetch;
      }
    });

    it('falls back to overlap when reRanker=cross-encoder but no Jina key is set', async () => {
      const results: SearchResult[] = [
        { id: 'a', title: 'cairo egypt capital', url: 'https://a', snippet: 'Cairo is the capital of Egypt' },
        { id: 'b', title: 'unrelated', url: 'https://b', snippet: 'no overlap here' },
      ];
      const fetchMock = vi.fn();
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const ranked = await rerankResults('cairo egypt', results, {
          reRanker: 'cross-encoder',
          // no jinaApiKey
        });
        // Overlap ranks 'a' first.
        expect(ranked[0]!.id).toBe('a');
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        global.fetch = realFetch;
      }
    });
  });
});
