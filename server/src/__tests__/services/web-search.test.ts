import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import {
  webSearch,
  bm25Score,
  tokenize,
  hybridSearch,
  rerankByOverlap,
  type SearchResult,
} from '../../services/web-search.js';

describe('web-search service (F5)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
  });

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('tokenize + bm25', () => {
    it('lowercases and strips punctuation', () => {
      const toks = tokenize('Hello, World! Foo-bar baz_qux the');
      // We only check for the presence of core words — exact set depends
      // on the tokenizer's stopword list. 'the' is a stopword.
      expect(toks).toContain('hello');
      expect(toks).toContain('world');
      expect(toks).toContain('foo');
      expect(toks).toContain('bar');
      // Underscore is part of identifier tokens, so baz_qux stays whole;
      // we don't expect 'baz' or 'qux' as separate tokens. The test
      // asserts that the underscore form is preserved.
      expect(toks).toContain('baz_qux');
    });

    it('BM25 prefers documents that contain the query terms densely', () => {
      const docs = [
        'The cat sat on the mat',
        'A dog ran in the park',
        'Cats and dogs and cats and dogs',
        'No relevant terms here at all',
      ];
      const query = 'cat sat mat';
      const scores = docs.map(d => bm25Score(tokenize(d), tokenize(query), docs.map(tokenize)));
      // The first document (cat + sat + mat) should score highest.
      expect(scores[0]).toBeGreaterThan(scores[1]!);
      expect(scores[0]).toBeGreaterThan(scores[3]!);
    });

    it('BM25 returns 0 for an empty query or empty doc', () => {
      expect(bm25Score(tokenize('hello'), [], [[]])).toBe(0);
      expect(bm25Score([], tokenize('hello'), [[]])).toBe(0);
    });
  });

  describe('hybridSearch', () => {
    it('combines vector cosine and BM25 with weighted sum', () => {
      const vector = [
        { id: 'a', score: 0.9, text: 'cats are great' },
        { id: 'b', score: 0.7, text: 'dogs are great' },
        { id: 'c', score: 0.5, text: 'fish are great' },
      ];
      // BM25 will favor 'cats' and 'dogs' over 'fish' for the query 'cats'.
      const merged = hybridSearch({
        query: 'cats are great',
        vectorResults: vector,
        k: 5,
        vectorWeight: 0.5,
        bm25Weight: 0.5,
      });
      expect(merged.length).toBeGreaterThan(0);
      // 'a' (cats) should rank first.
      expect(merged[0]!.id).toBe('a');
    });
  });

  describe('rerankByOverlap', () => {
    it('boosts results that share more query terms', () => {
      const query = 'capital city egypt cairo';
      const results: SearchResult[] = [
        { id: '1', title: 'Unrelated', url: 'https://a.com', snippet: 'foo bar baz' },
        { id: '2', title: 'Egypt capital', url: 'https://b.com', snippet: 'Cairo is the capital of Egypt' },
        { id: '3', title: 'About cairo', url: 'https://c.com', snippet: 'Cairo, the city of a million minarets' },
      ];
      const reranked = rerankByOverlap(results, query);
      // The Egypt-capital result should be at the top.
      expect(reranked[0]!.id).toBe('2');
    });
  });

  describe('webSearch (network)', () => {
    it('fetches results and normalizes the shape', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
        data: [
          { title: 'A', url: 'https://a.com', content: 'snippet A' },
          { title: 'B', url: 'https://b.com', content: 'snippet B' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })));
      const out = await webSearch({ query: 'test', provider: 'jina', maxResults: 5 });
      expect(out.provider).toBe('jina');
      expect(out.results.length).toBe(2);
      expect(out.results[0]).toMatchObject({ title: 'A', url: 'https://a.com', snippet: 'snippet A' });
    });

    it('falls back to DuckDuckGo when Jina fails', async () => {
      const fetchMock = vi.fn()
        .mockRejectedValueOnce(new Error('jina down'))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          AbstractText: 'DDG summary',
          AbstractURL: 'https://ddg.example',
          RelatedTopics: [
            { Text: 'topic 1', FirstURL: 'https://t1.example' },
            { Text: 'topic 2', FirstURL: 'https://t2.example' },
          ],
        }), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const out = await webSearch({ query: 'test', provider: 'jina', fallback: 'duckduckgo', maxResults: 5 });
      expect(out.provider).toBe('duckduckgo');
      expect(out.results.length).toBeGreaterThan(0);
    });

    it('returns an empty result (not an error) when no provider succeeds', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('all down')));
      const out = await webSearch({ query: 'test', provider: 'jina', fallback: 'duckduckgo', maxResults: 5 });
      expect(out.results).toEqual([]);
      expect(out.provider).toBe('none');
    });
  });
});
