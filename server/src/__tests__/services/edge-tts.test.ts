import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  edgeTts,
  splitForEdgeTts,
  EDGE_TTS_MAX_CHARS,
  EDGE_TTS_VOICES,
  EDGE_TTS_ENDPOINT,
} from '../../services/edge-tts.js';

describe('edge-tts service (post-F4)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('splitForEdgeTts', () => {
    it('returns a single chunk for short text', () => {
      const out = splitForEdgeTts('Hello, world.', EDGE_TTS_MAX_CHARS);
      expect(out).toEqual(['Hello, world.']);
    });

    it('splits at sentence boundaries for medium-length text', () => {
      const text = Array.from({ length: 10 }, (_, i) => `Sentence number ${i}.`).join(' ');
      // Each sentence is ~20 chars; total ~200 chars. Should fit in 1-2 chunks.
      const chunks = splitForEdgeTts(text, 100);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.length).toBeLessThan(10);
      // All chunks fit under the cap.
      for (const c of chunks) expect(c.length).toBeLessThanOrEqual(100);
    });

    it('hard-splits pathological words that exceed the cap', () => {
      const huge = 'a'.repeat(500);
      const chunks = splitForEdgeTts(huge, 100);
      expect(chunks.length).toBe(5);
      for (const c of chunks) expect(c.length).toBe(100);
    });

    it('returns an empty array for empty input', () => {
      expect(splitForEdgeTts('', 100)).toEqual([]);
      expect(splitForEdgeTts('   ', 100)).toEqual([]);
    });
  });

  describe('edgeTts (network)', () => {
    it('synthesizes short text in a single request', async () => {
      const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04]); // fake ID3 header
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(mp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
      );
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        const out = await edgeTts({ text: 'Hello.', voice: 'Brian' });
        expect(out.voice).toBe('Brian');
        expect(out.chunkCount).toBe(1);
        expect(out.audio).toEqual(mp3);
        expect(out.contentType).toBe('audio/mpeg');
        // Verify the URL we hit.
        const [url] = fetchMock.mock.calls[0] as [string];
        expect(url).toBe(`${EDGE_TTS_ENDPOINT}?voice=Brian&text=Hello.`);
      } finally {
        global.fetch = realFetch;
      }
    });

    it('splits long text into multiple requests and concatenates the bytes', async () => {
      const part1 = new Uint8Array([0x01, 0x02]);
      const part2 = new Uint8Array([0x03, 0x04, 0x05]);
      // Default mock returns an empty MP3 for any extra chunk the
      // test doesn't queue explicitly. Keeps the test resilient to
      // small tweaks in the chunking heuristic.
      const fetchMock = vi.fn().mockImplementation(async () => {
        return new Response(new Uint8Array([0x00]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      });
      fetchMock
        .mockResolvedValueOnce(new Response(part1, { status: 200, headers: { 'content-type': 'audio/mpeg' } }))
        .mockResolvedValueOnce(new Response(part2, { status: 200, headers: { 'content-type': 'audio/mpeg' } }));
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        // Build a long-ish text that produces multiple chunks at
        // maxChunkChars=40. We don't pin the exact chunk count —
        // we just verify that the first two chunks concatenated match
        // the first two mock responses (the rest are 0x00).
        const text = Array.from({ length: 12 }, (_, i) => `Sentence ${i}.`).join(' ');
        const out = await edgeTts({ text, voice: 'Amy', maxChunkChars: 40 });
        expect(out.chunkCount).toBeGreaterThanOrEqual(2);
        // Find the first two non-zero chunks in the concatenation and
        // verify they're part1 then part2. The mock responses were
        // issued in order, so the first non-zero bytes must be 0x01 0x02
        // followed by 0x03 0x04 0x05.
        const bytes = Array.from(out.audio);
        // Concatenation order matches mock call order.
        expect(bytes[0]).toBe(0x01);
        expect(bytes[1]).toBe(0x02);
        expect(bytes[2]).toBe(0x03);
        expect(bytes[3]).toBe(0x04);
        expect(bytes[4]).toBe(0x05);
        // Both requests used the same voice but different text.
        const urls = fetchMock.mock.calls.map(c => c[0] as string);
        expect(urls[0]).toMatch(/voice=Amy/);
        expect(urls[1]).toMatch(/voice=Amy/);
        expect(urls[0]).not.toBe(urls[1]);
      } finally {
        global.fetch = realFetch;
      }
    });

    it('throws on a non-2xx response', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response('upstream said no', { status: 503, statusText: 'Service Unavailable' }),
      );
      const realFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof global.fetch;
      try {
        await expect(edgeTts({ text: 'hi' })).rejects.toThrow(/503/);
      } finally {
        global.fetch = realFetch;
      }
    });

    it('throws on empty text', async () => {
      await expect(edgeTts({ text: '' })).rejects.toThrow(/empty/);
    });

    it('exposes a stable voice list', () => {
      expect(EDGE_TTS_VOICES.length).toBeGreaterThan(5);
      expect(EDGE_TTS_VOICES).toContain('Brian');
    });
  });
});
