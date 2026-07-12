import { describe, it, expect } from 'vitest';
import { detectProvider, probeAmbiguousOpenAICompat, type ProviderMatch } from '../../services/key-detector.js';

// Phase A.1 (2026-07-12): Smart Key Detection. The prefix detector is the
// single source of truth for the "what provider is this key for" question.
// These tests lock its contract — every rule change must update a test here.

describe('key-detector: detectProvider (prefix-only path)', () => {
  describe('high-confidence unique prefixes', () => {
    it('detects Groq from "gsk_"', () => {
      const matches = detectProvider('gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef');
      expect(matches[0]).toMatchObject({
        platform: 'groq',
        label: 'Groq',
        confidence: 'high',
      });
      expect(matches[0].reason).toContain('gsk_');
    });

    it('detects OpenRouter from "sk-or-"', () => {
      const matches = detectProvider('sk-or-v1-1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab');
      expect(matches[0]).toMatchObject({
        platform: 'openrouter',
        confidence: 'high',
      });
    });

    it('detects Google AI Studio from "AIza"', () => {
      const matches = detectProvider('AIzaSyAbc1234567890def1234567890def12345');
      expect(matches[0]).toMatchObject({
        platform: 'google',
        label: 'Google AI Studio',
        confidence: 'high',
      });
    });

    it('detects Mistral from "sk-mistral-"', () => {
      const matches = detectProvider('sk-mistral-abc1234567890def1234567890ab');
      expect(matches[0]).toMatchObject({
        platform: 'mistral',
        confidence: 'high',
      });
    });

    it('detects Cohere from "co-"', () => {
      const matches = detectProvider('co-abcdefghij1234567890klmnopqrstuvwxyz');
      expect(matches[0]).toMatchObject({
        platform: 'cohere',
        confidence: 'high',
      });
    });

    it('detects Cerebras from "csk-"', () => {
      const matches = detectProvider('csk-abcdefghij1234567890klmnopqrstuvw');
      expect(matches[0]).toMatchObject({
        platform: 'cerebras',
        confidence: 'high',
      });
    });

    it('detects NVIDIA NIM from "nvapi-"', () => {
      const matches = detectProvider('nvapi-abcdefghij1234567890klmnopqrstuvwxyz1234567890abcdefghij12345');
      expect(matches[0]).toMatchObject({
        platform: 'nvidia',
        confidence: 'high',
      });
    });

    it('detects HuggingFace from "hf_"', () => {
      const matches = detectProvider('hf_abcdefghij1234567890klmnopqrstuvwx');
      expect(matches[0]).toMatchObject({
        platform: 'huggingface',
        confidence: 'high',
      });
    });

    it('detects Perplexity from "pplx-"', () => {
      const matches = detectProvider('pplx-1234567890abcdef1234567890abcdef1234567890ab');
      expect(matches[0]).toMatchObject({
        platform: 'perplexity',
        confidence: 'high',
      });
    });

    it('detects Reka from "reka-"', () => {
      const matches = detectProvider('reka-1234567890abcdef1234567890abcdef1234');
      expect(matches[0]).toMatchObject({
        platform: 'reka',
        confidence: 'high',
      });
    });

    it('detects OpenCode Zen from "oc-"', () => {
      const matches = detectProvider('oc-1234567890abcdef1234567890abcdef12345');
      expect(matches[0]).toMatchObject({
        platform: 'opencode',
        confidence: 'high',
      });
    });

    it('detects LLM7 from "llm7-"', () => {
      const matches = detectProvider('llm7-1234567890abcdef123456789012');
      expect(matches[0]).toMatchObject({
        platform: 'llm7',
        confidence: 'high',
      });
    });

    it('detects Anthropic from "sk-ant-" (routed through the Anthropic-compat surface)', () => {
      const matches = detectProvider('sk-ant-api03-' + 'a'.repeat(100));
      expect(matches[0]).toMatchObject({
        platform: 'custom',
        label: 'Anthropic (Claude)',
        confidence: 'high',
      });
    });
  });

  describe('GitHub Models — three prefix variants', () => {
    it('detects GitHub fine-grained PATs (gho_)', () => {
      const matches = detectProvider('gho_1234567890abcdef1234567890abcdef12345678');
      expect(matches[0]?.platform).toBe('github');
    });

    it('detects GitHub user PATs (ghu_)', () => {
      const matches = detectProvider('ghu_1234567890abcdef1234567890abcdef12345678');
      expect(matches[0]?.platform).toBe('github');
    });

    it('treats classic PATs (ghp_) as medium-confidence (works but not the recommended type)', () => {
      const matches = detectProvider('ghp_1234567890abcdef1234567890abcdef12345678');
      expect(matches[0]?.platform).toBe('github');
      expect(matches[0]?.confidence).toBe('medium');
    });
  });

  describe('ambiguous "sk-" prefix — returns the first probe target', () => {
    it('returns "low" confidence for an OpenAI-shaped key with no further signal', () => {
      // A 51-char sk- key that doesn't match any length band exactly but
      // falls into the OpenAI range. The first match in the table is
      // OpenAI. The UI then probes /v1/models to confirm.
      const matches = detectProvider('sk-1234567890abcdef1234567890abcdef1234567890ab');
      expect(matches.length).toBeGreaterThan(0);
      expect(matches[0]?.confidence).toBe('low');
      // The first `sk-` row in the table is OpenAI, so the top match
      // must be OpenAI (or one of the earlier unique-prefix rules if any
      // match — which they don't for this input).
      expect(['openai', 'together', 'fireworks', 'deepinfra', 'deepseek',
              'dashscope', 'aihubmix', 'moonshot-cn', 'friendli',
              'vercel', 'llm7']).toContain(matches[0]?.platform);
    });
  });

  describe('length-band enforcement', () => {
    it('rejects a too-short "gsk_" key', () => {
      // Groq tokens are 50-60 chars. "gsk_x" is way too short.
      const matches = detectProvider('gsk_x');
      expect(matches[0]?.platform).toBe('unknown');
    });

    it('rejects a too-long "co-" key', () => {
      // Cohere tokens are 38-42 chars.
      const matches = detectProvider('co-' + 'x'.repeat(100));
      expect(matches[0]?.platform).toBe('unknown');
    });
  });

  describe('no-match paths', () => {
    it('returns "unknown" for an empty string', () => {
      const matches = detectProvider('');
      expect(matches[0]?.platform).toBe('unknown');
      expect(matches[0]?.reason).toBe('empty input');
    });

    it('returns "unknown" for whitespace-only', () => {
      const matches = detectProvider('   \n\t  ');
      expect(matches[0]?.platform).toBe('unknown');
    });

    it('returns "unknown" for a junk prefix', () => {
      const matches = detectProvider('totally-not-a-key-12345');
      expect(matches[0]?.platform).toBe('unknown');
    });
  });
});

describe('key-detector: probeAmbiguousOpenAICompat', () => {
  it('returns the prefix-only top match unchanged for high-confidence prefixes', async () => {
    const matches: ProviderMatch[] = [{
      platform: 'groq',
      label: 'Groq',
      confidence: 'high',
      reason: 'starts with "gsk_"',
      signupUrl: 'https://console.groq.com/keys',
    }];
    const result = await probeAmbiguousOpenAICompat('gsk_x', matches);
    expect(result).toBe(matches[0]);
  });

  it('returns the prefix-only top match when no probe target returns 200', async () => {
    // Simulate all probe targets failing by passing an immediately-aborted
    // signal — every fetch call will abort before the network round trip.
    const controller = new AbortController();
    controller.abort();

    const matches: ProviderMatch[] = [{
      platform: 'openai',
      label: 'OpenAI',
      confidence: 'low',
      reason: 'OpenAI-style "sk-…" — will probe to confirm',
      signupUrl: 'https://platform.openai.com/api-keys',
    }];
    const result = await probeAmbiguousOpenAICompat('sk-test', matches, {
      signal: controller.signal,
      timeoutMs: 100,
      maxAttempts: 11,
    });
    expect(result.platform).toBe('openai');
    expect(result.confidence).toBe('low');
  });
});
