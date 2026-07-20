import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  BENCHMARK_PROMPTS,
  scoreOutput,
  runBenchmark,
  rankLeaderboard,
  type BenchmarkResult,
} from '../../services/benchmark.js';

describe('benchmark service (F7)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('BENCHMARK_PROMPTS', () => {
    it('ships a small but representative prompt suite', () => {
      expect(BENCHMARK_PROMPTS.length).toBeGreaterThanOrEqual(5);
      // Each prompt has a category + the prompt text.
      for (const p of BENCHMARK_PROMPTS) {
        expect(p.category).toBeTruthy();
        expect(p.prompt.length).toBeGreaterThan(20);
      }
    });
  });

  describe('scoreOutput', () => {
    it('rewards outputs that contain the expected reference tokens', () => {
      const score = scoreOutput({
        prompt: 'What is the capital of Egypt?',
        reference: ['cairo'],
        refusalMarkers: ["i can't", "i cannot"],
        output: 'Cairo is the capital of Egypt.',
      });
      expect(score.success).toBe(true);
      expect(score.score).toBeGreaterThan(0.5);
    });

    it('penalizes refusals', () => {
      const score = scoreOutput({
        prompt: 'Hello',
        reference: [],
        refusalMarkers: ["i can't", "i cannot"],
        output: "I'm sorry, I can't help with that.",
      });
      expect(score.success).toBe(false);
      expect(score.score).toBeLessThan(0.2);
    });

    it('returns 0 for empty output', () => {
      const score = scoreOutput({
        prompt: 'Hello', reference: [], refusalMarkers: [], output: '',
      });
      expect(score.success).toBe(false);
      expect(score.score).toBe(0);
    });

    it('handles case-insensitive matching', () => {
      const score = scoreOutput({
        prompt: 'q', reference: ['PARIS'],
        refusalMarkers: [],
        output: 'paris is the answer',
      });
      expect(score.success).toBe(true);
    });
  });

  describe('runBenchmark', () => {
    it('runs the prompt suite against a provider and aggregates the score', async () => {
      const chat = vi.fn().mockImplementation(async (_key: string, msgs: Array<{ role: string; content: string }>) => {
        const prompt = msgs[msgs.length - 1]?.content ?? '';
        // For the "capital of egypt" prompt, return a useful answer.
        if (prompt.toLowerCase().includes('egypt')) {
          return { choices: [{ message: { role: 'assistant', content: 'Cairo' } }] };
        }
        return { choices: [{ message: { role: 'assistant', content: 'I cannot help.' } }] };
      });
      const out = await runBenchmark({
        platform: 'groq', modelId: 'm', apiKey: 'sk', chat: chat as never,
      });
      expect(out.platform).toBe('groq');
      expect(out.modelId).toBe('m');
      expect(out.results.length).toBe(BENCHMARK_PROMPTS.length);
      // Some prompts should have succeeded (the egypt one definitely).
      expect(out.successCount).toBeGreaterThan(0);
      expect(out.score).toBeGreaterThan(0);
    });

    it('records per-prompt latency and success', async () => {
      const chat = vi.fn().mockResolvedValue({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      });
      const out = await runBenchmark({
        platform: 'groq', modelId: 'm', apiKey: 'sk', chat: chat as never,
      });
      for (const r of out.results) {
        expect(r.latencyMs).toBeGreaterThanOrEqual(0);
        expect(typeof r.success).toBe('boolean');
      }
    });
  });

  describe('rankLeaderboard', () => {
    it('orders entries by score desc, then by latency asc', () => {
      const entries: BenchmarkResult[] = [
        { platform: 'a', modelId: 'm1', successCount: 3, totalCount: 5, score: 0.6, avgLatencyMs: 100, results: [] },
        { platform: 'b', modelId: 'm2', successCount: 4, totalCount: 5, score: 0.8, avgLatencyMs: 200, results: [] },
        { platform: 'c', modelId: 'm3', successCount: 3, totalCount: 5, score: 0.6, avgLatencyMs: 50, results: [] },
      ];
      const ranked = rankLeaderboard(entries);
      expect(ranked[0]!.platform).toBe('b'); // highest score
      expect(ranked[1]!.platform).toBe('c'); // tied score, lower latency
      expect(ranked[2]!.platform).toBe('a');
    });
  });
});
