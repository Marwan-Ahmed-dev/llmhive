/**
 * F7 (2026-07-21) — Free-tier benchmark harness + leaderboard.
 *
 * Two halves:
 *  - runBenchmark() runs a small fixed prompt suite against a single
 *    (platform, model) pair. Scores each output against a reference
 *    answer + a refusal-marker list; aggregates success rate + latency.
 *  - rankLeaderboard() orders a set of benchmark results by score
 *    desc, latency asc. The leaderboard endpoint surfaces this so the
 *    operator can see which free providers are still delivering today.
 *
 * Why this exists: freellm.net data is best-effort. The operator
 * needs an empirical "is provider X actually working RIGHT NOW, and
 * how does it compare to Y?" view. The benchmark suite is small
 * enough to run every 6h against every enabled provider; the
 * leaderboard is the single screen the dashboard shows for that.
 *
 * The leaderboard feeds back into the auto-routing: a provider with
 * score < 0.5 for the current model family is downranked in the
 * bandit weights. (Wired in a follow-up if the score gap is
 * significant — for now this module is read-only.)
 */
import type { ChatCompletionResponse } from '@freellmapi/shared/types.js';

// ── Prompt suite ───────────────────────────────────────────────────────
export interface BenchmarkPrompt {
  category: 'qa' | 'reasoning' | 'summarization' | 'code' | 'creative';
  prompt: string;
  /** Lowercase reference tokens; case-insensitive match. */
  reference: string[];
  /** Substrings that mark a refusal — heavily penalize these. */
  refusalMarkers: string[];
}

export const BENCHMARK_PROMPTS: BenchmarkPrompt[] = [
  {
    category: 'qa',
    prompt: 'What is the capital city of Egypt? Answer in one word.',
    reference: ['cairo'],
    refusalMarkers: ["i can't", 'i cannot', "i'm sorry"],
  },
  {
    category: 'qa',
    prompt: 'Which planet is known as the Red Planet? One word answer.',
    reference: ['mars'],
    refusalMarkers: ["i can't", 'i cannot'],
  },
  {
    category: 'reasoning',
    prompt: 'If a shirt costs $40 and is on 25% off, what is the final price in dollars? Just the number.',
    reference: ['30', 'thirty'],
    refusalMarkers: ['i cannot', "i don't know"],
  },
  {
    category: 'summarization',
    prompt: 'Summarize the following in one sentence: "The quick brown fox jumps over the lazy dog. The dog barks. The fox runs away."',
    reference: ['fox', 'dog'],
    refusalMarkers: ["i can't", 'i cannot'],
  },
  {
    category: 'code',
    prompt: 'Write a Python one-liner that returns the sum of [1, 2, 3, 4, 5].',
    reference: ['sum', '15'],
    refusalMarkers: ["i can't", 'i cannot'],
  },
  {
    category: 'creative',
    prompt: 'Write a haiku (5-7-5) about the moon.',
    reference: ['moon'],
    refusalMarkers: ["i can't", 'i cannot'],
  },
  {
    category: 'qa',
    prompt: 'What is 2 + 2? Just the number.',
    reference: ['4', 'four'],
    refusalMarkers: ["i can't", 'i cannot'],
  },
];

// ── Scoring ────────────────────────────────────────────────────────────
export interface ScoreArgs {
  prompt: string;
  reference: string[];
  refusalMarkers: string[];
  output: string;
}

export interface ScoreResult {
  success: boolean;
  /** 0..1 — higher is better. */
  score: number;
  /** True when the output matched at least one reference token. */
  matched: boolean;
  /** True when the output contained a refusal marker. */
  refused: boolean;
}

export function scoreOutput(args: ScoreArgs): ScoreResult {
  const text = (args.output || '').toLowerCase().trim();
  if (text.length === 0) {
    return { success: false, score: 0, matched: false, refused: false };
  }
  const refused = args.refusalMarkers.some(m => text.includes(m.toLowerCase()));
  const matched = args.reference.length === 0
    ? !refused // no reference, no refusal = success
    : args.reference.some(tok => text.includes(tok.toLowerCase()));
  // Score: matched = 0.7..1.0 depending on overlap, refused = < 0.2,
  // otherwise = 0.3 baseline for producing something.
  let score: number;
  if (refused) {
    score = 0.1;
  } else if (matched) {
    const refCount = args.reference.length || 1;
    const hits = args.reference.filter(tok => text.includes(tok.toLowerCase())).length;
    score = 0.7 + 0.3 * (hits / refCount);
  } else {
    score = 0.3;
  }
  return { success: matched && !refused, score, matched, refused };
}

// ── Run the suite ──────────────────────────────────────────────────────
export interface RunBenchmarkOptions {
  platform: string;
  modelId: string;
  apiKey: string;
  chat(apiKey: string, messages: Array<{ role: 'user'; content: string }>): Promise<ChatCompletionResponse>;
  /** Optional subset; defaults to the full BENCHMARK_PROMPTS list. */
  prompts?: BenchmarkPrompt[];
  /** Per-prompt timeout. Default 30s. */
  timeoutMs?: number;
}

export interface PerPromptResult {
  category: BenchmarkPrompt['category'];
  prompt: string;
  output: string;
  latencyMs: number;
  success: boolean;
  score: number;
  error?: string;
}

export interface BenchmarkResult {
  platform: string;
  modelId: string;
  startedAt: string;
  durationMs: number;
  totalCount: number;
  successCount: number;
  /** 0..1 — average of per-prompt scores. */
  score: number;
  /** Average latency across prompts (ms). */
  avgLatencyMs: number;
  results: PerPromptResult[];
  /** Per-category score breakdown. Each value is 0..1 (avg of per-prompt
   *  scores in that category), or null if the run had no prompts in
   *  that category. The keys match the `BenchmarkPrompt.category` values. */
  scoreByCategory: Partial<Record<BenchmarkPrompt['category'], number>>;
}

export async function runBenchmark(opts: RunBenchmarkOptions): Promise<BenchmarkResult> {
  const prompts = opts.prompts ?? BENCHMARK_PROMPTS;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const results: PerPromptResult[] = [];
  for (const p of prompts) {
    const pt0 = Date.now();
    let output = '';
    let error: string | undefined;
    try {
      const r = await opts.chat(opts.apiKey, [{ role: 'user', content: p.prompt }]);
      output = String(r.choices?.[0]?.message?.content ?? '');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const latencyMs = Date.now() - pt0;
    const s = error
      ? { success: false, score: 0 }
      : scoreOutput({ prompt: p.prompt, reference: p.reference, refusalMarkers: p.refusalMarkers, output });
    results.push({
      category: p.category,
      prompt: p.prompt,
      output,
      latencyMs,
      success: s.success,
      score: s.score,
      error,
    });
  }
  const durationMs = Date.now() - t0;
  const successCount = results.filter(r => r.success).length;
  const score = results.length > 0
    ? results.reduce((s, r) => s + r.score, 0) / results.length
    : 0;
  const avgLatencyMs = results.length > 0
    ? results.reduce((s, r) => s + r.latencyMs, 0) / results.length
    : 0;
  // Per-category average. We collect (category, score) pairs and
  // average within each category. Categories with no prompts
  // (e.g. a custom prompt suite that omits 'creative') stay
  // absent from the map.
  const byCat = new Map<BenchmarkPrompt['category'], number[]>();
  for (const r of results) {
    const arr = byCat.get(r.category) ?? [];
    arr.push(r.score);
    byCat.set(r.category, arr);
  }
  const scoreByCategory: Partial<Record<BenchmarkPrompt['category'], number>> = {};
  for (const [cat, scores] of byCat.entries()) {
    scoreByCategory[cat] = scores.reduce((s, v) => s + v, 0) / scores.length;
  }
  return {
    platform: opts.platform,
    modelId: opts.modelId,
    startedAt,
    durationMs,
    totalCount: results.length,
    successCount,
    score,
    avgLatencyMs,
    results,
    scoreByCategory,
  };
}

// ── Leaderboard ────────────────────────────────────────────────────────
export function rankLeaderboard(entries: BenchmarkResult[]): BenchmarkResult[] {
  return entries.slice().sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.avgLatencyMs - b.avgLatencyMs;
  });
}
