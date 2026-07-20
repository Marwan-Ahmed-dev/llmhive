import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  buildTtsRequest,
  buildSttMultipart,
  parseSttResponse,
  TTS_DEFAULT_VOICES,
  STT_DEFAULT_MODEL,
  type TtsRequest,
} from '../../routes/audio.js';

describe('audio route helpers (F4)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  describe('buildTtsRequest', () => {
    it('builds an OpenAI TTS-shaped body for /audio/speech', () => {
      const req: TtsRequest = {
        model: 'tts-1',
        input: 'Hello, world.',
        voice: 'alloy',
        response_format: 'mp3',
      };
      const body = buildTtsRequest(req);
      expect(body).toEqual({
        model: 'tts-1',
        input: 'Hello, world.',
        voice: 'alloy',
        response_format: 'mp3',
      });
    });

    it('defaults the voice to "alloy" when not provided', () => {
      const body = buildTtsRequest({ model: 'tts-1', input: 'hi' });
      expect(body.voice).toBe('alloy');
    });

    it('defaults the response format to "mp3"', () => {
      const body = buildTtsRequest({ model: 'tts-1', input: 'hi', voice: 'shimmer' });
      expect(body.response_format).toBe('mp3');
    });

    it('accepts all documented OpenAI TTS voices', () => {
      for (const v of TTS_DEFAULT_VOICES) {
        const body = buildTtsRequest({ model: 'tts-1', input: 'hi', voice: v });
        expect(body.voice).toBe(v);
      }
    });

    it('passes through the speed hint when set', () => {
      const body = buildTtsRequest({
        model: 'tts-1', input: 'hi', voice: 'onyx', speed: 1.25,
      });
      expect(body.speed).toBe(1.25);
    });
  });

  describe('buildSttMultipart + parseSttResponse', () => {
    it('produces a valid multipart envelope for the file upload', () => {
      const fileBytes = new TextEncoder().encode('fake wav data here');
      const { body, contentType } = buildSttMultipart({
        file: { name: 'sample.wav', data: fileBytes, type: 'audio/wav' },
        model: 'whisper-large-v3',
        language: 'en',
        response_format: 'json',
      });
      // The Content-Type should include the boundary.
      expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
      // The body should contain the filename and a field for the model.
      const text = new TextDecoder().decode(body);
      expect(text).toContain('name="file"');
      expect(text).toContain('sample.wav');
      expect(text).toContain('name="model"');
      expect(text).toContain('whisper-large-v3');
      expect(text).toContain('name="language"');
      expect(text).toContain('en');
    });

    it('defaults the model to the F4 default when not given', () => {
      const { body } = buildSttMultipart({
        file: { name: 'a.wav', data: new Uint8Array([1, 2, 3]), type: 'audio/wav' },
      });
      const text = new TextDecoder().decode(body);
      expect(text).toContain(`name="model"`);
      expect(text).toContain(STT_DEFAULT_MODEL);
    });

    it('parses a plain-text STT response into a structured result', () => {
      const parsed = parseSttResponse('Hello there', 'text');
      expect(parsed).toEqual({ text: 'Hello there' });
    });

    it('parses a JSON STT response with segments + language', () => {
      const json = JSON.stringify({
        text: 'Hello there',
        language: 'en',
        segments: [{ start: 0, end: 1.2, text: 'Hello there' }],
        duration: 1.2,
      });
      const parsed = parseSttResponse(json, 'json');
      expect(parsed.text).toBe('Hello there');
      expect(parsed.language).toBe('en');
      expect(parsed.duration).toBe(1.2);
    });

    it('parses verbose_json with word-level timestamps', () => {
      const json = JSON.stringify({
        text: 'hi',
        words: [{ word: 'hi', start: 0, end: 0.3 }],
      });
      const parsed = parseSttResponse(json, 'verbose_json');
      expect(parsed.text).toBe('hi');
      expect(parsed.words).toEqual([{ word: 'hi', start: 0, end: 0.3 }]);
    });
  });
});
