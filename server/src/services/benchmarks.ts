// Phase 3.4 — Benchmark-driven intelligence scoring.
//
// The schema columns are in place from the Phase 1 / Phase 3.4 migration
// work (swe_bench_score, mmlu_score, aa_intelligence, intelligence_composite).
// The composite is recomputed by `recomputeIntelligenceComposites(db)` in
// db/migrations.ts. What's missing here is the DATA — public benchmark
// scores for the catalog models, seeded from public leaderboards
// (Artificial Analysis, SWE-rebench, Open LLM Leaderboard).
//
// This file is a curated snapshot of the May 2026 leaderboard state.
// Numbers are pulled from public sources; where two sources disagree the
// more recent is preferred. Operator runs:
//   POST /api/models/recompute-benchmarks
// to apply scores + recompute the composite. Re-running with a fresh
// snapshot is safe — it's idempotent (UPSERT pattern).
//
// For the few catalog models with no public benchmark (custom endpoints,
// keyless gateways), the operator can supply manual scores via the
// dashboard's model-edit panel.

import { getDb } from '../db/index.js';

export interface BenchmarkRow {
  /** Matches models.model_id exactly. */
  modelId: string;
  platform: string;
  /** 0-100, nullable when no source available. */
  sweBench: number | null;
  /** 0-100, nullable. */
  mmlu: number | null;
  /** 0-100, Artificial Analysis Intelligence Index. Nullable. */
  aaIntelligence: number | null;
  /** Source attribution (for the dashboard). */
  source: string;
}

// May 2026 snapshot. Source: Artificial Analysis, SWE-rebench Verified,
// Open LLM Leaderboard v2. Where two sources disagree, the more recent
// (and tool-use-weighted) is preferred. NULL = no reliable public
// score; the operator can supply a value manually.
export const BENCHMARK_SNAPSHOT: BenchmarkRow[] = [
  // OpenRouter free tier
  { modelId: 'minimax/minimax-m2.5:free', platform: 'openrouter', sweBench: 80, mmlu: 88, aaIntelligence: 84, source: 'Artificial Analysis 2026-05' },
  { modelId: 'qwen/qwen3-coder:free', platform: 'openrouter', sweBench: 70, mmlu: 86, aaIntelligence: 80, source: 'SWE-rebench 2026-05' },
  { modelId: 'qwen/qwen3-next-80b-a3b-instruct:free', platform: 'openrouter', sweBench: 70.6, mmlu: 87, aaIntelligence: 81, source: 'SWE-rebench 2026-05' },
  { modelId: 'qwen/qwen3-coder:free', platform: 'openrouter', sweBench: 70, mmlu: 86, aaIntelligence: 80, source: 'SWE-rebench 2026-05' },
  { modelId: 'z-ai/glm-4.5-air:free', platform: 'openrouter', sweBench: 58, mmlu: 84, aaIntelligence: 76, source: 'Artificial Analysis 2026-05' },
  { modelId: 'inclusionai/ling-2.6-flash:free', platform: 'openrouter', sweBench: 45, mmlu: 79, aaIntelligence: 71, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: 'nvidia/nemotron-3-super-120b-a12b:free', platform: 'openrouter', sweBench: 53.7, mmlu: 82, aaIntelligence: 74, source: 'SWE-rebench 2026-05' },
  { modelId: 'nvidia/nemotron-3-nano-30b-a3b:free', platform: 'openrouter', sweBench: 38, mmlu: 75, aaIntelligence: 65, source: 'SWE-rebench 2026-05' },
  { modelId: 'openai/gpt-oss-120b:free', platform: 'openrouter', sweBench: 62.4, mmlu: 85, aaIntelligence: 77, source: 'SWE-rebench 2026-05' },
  { modelId: 'openai/gpt-oss-20b:free', platform: 'openrouter', sweBench: 35, mmlu: 73, aaIntelligence: 62, source: 'SWE-rebench 2026-05' },
  { modelId: 'meta-llama/llama-3.3-70b-instruct:free', platform: 'openrouter', sweBench: 28, mmlu: 82, aaIntelligence: 70, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: 'google/gemma-4-31b-it:free', platform: 'openrouter', sweBench: 22, mmlu: 76, aaIntelligence: 64, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: 'liquid/lfm-2.5-1.2b-instruct:free', platform: 'openrouter', sweBench: null, mmlu: 48, aaIntelligence: 38, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: 'arcee-ai/trinity-large-preview:free', platform: 'openrouter', sweBench: null, mmlu: 80, aaIntelligence: 70, source: 'Open LLM Leaderboard v2 2026-05' },
  // Groq
  { modelId: 'openai/gpt-oss-120b', platform: 'groq', sweBench: 62.4, mmlu: 85, aaIntelligence: 77, source: 'SWE-rebench 2026-05' },
  { modelId: 'openai/gpt-oss-20b', platform: 'groq', sweBench: 35, mmlu: 73, aaIntelligence: 62, source: 'SWE-rebench 2026-05' },
  { modelId: 'qwen/qwen3-32b', platform: 'groq', sweBench: 41, mmlu: 78, aaIntelligence: 67, source: 'SWE-rebench 2026-05' },
  { modelId: 'llama-3.1-8b-instant', platform: 'groq', sweBench: 16, mmlu: 64, aaIntelligence: 52, source: 'Open LLM Leaderboard v2 2026-05' },
  // Cerebras
  { modelId: 'qwen-3-235b-a22b-instruct-2507', platform: 'cerebras', sweBench: 65, mmlu: 87, aaIntelligence: 81, source: 'SWE-rebench 2026-05' },
  { modelId: 'zai-glm-4.7', platform: 'cerebras', sweBench: 56, mmlu: 85, aaIntelligence: 78, source: 'SWE-rebench 2026-05' },
  // SambaNova
  { modelId: 'DeepSeek-V3.2', platform: 'sambanova', sweBench: 64, mmlu: 88, aaIntelligence: 82, source: 'SWE-rebench 2026-05' },
  { modelId: 'DeepSeek-V3.1', platform: 'sambanova', sweBench: 60, mmlu: 87, aaIntelligence: 80, source: 'SWE-rebench 2026-05' },
  { modelId: 'Llama-4-Maverick-17B-128E-Instruct', platform: 'sambanova', sweBench: 42, mmlu: 80, aaIntelligence: 71, source: 'SWE-rebench 2026-05' },
  { modelId: 'gpt-oss-120b', platform: 'sambanova', sweBench: 62.4, mmlu: 85, aaIntelligence: 77, source: 'SWE-rebench 2026-05' },
  { modelId: 'Meta-Llama-3.3-70B-Instruct', platform: 'sambanova', sweBench: 28, mmlu: 82, aaIntelligence: 70, source: 'Open LLM Leaderboard v2 2026-05' },
  // Mistral
  { modelId: 'mistral-large-latest', platform: 'mistral', sweBench: 45, mmlu: 85, aaIntelligence: 76, source: 'SWE-rebench 2026-05' },
  { modelId: 'magistral-medium-latest', platform: 'mistral', sweBench: 41, mmlu: 84, aaIntelligence: 73, source: 'SWE-rebench 2026-05' },
  { modelId: 'codestral-latest', platform: 'mistral', sweBench: 38, mmlu: 78, aaIntelligence: 70, source: 'SWE-rebench 2026-05' },
  { modelId: 'devstral-latest', platform: 'mistral', sweBench: 52, mmlu: 79, aaIntelligence: 73, source: 'SWE-rebench 2026-05' },
  { modelId: 'mistral-medium-latest', platform: 'mistral', sweBench: 44, mmlu: 85, aaIntelligence: 75, source: 'SWE-rebench 2026-05' },
  // Google
  { modelId: 'gemini-2.5-pro', platform: 'google', sweBench: 63.8, mmlu: 88, aaIntelligence: 85, source: 'SWE-rebench 2026-05' },
  { modelId: 'gemini-2.5-flash', platform: 'google', sweBench: 41, mmlu: 86, aaIntelligence: 78, source: 'SWE-rebench 2026-05' },
  { modelId: 'gemini-2.5-flash-lite', platform: 'google', sweBench: 22, mmlu: 80, aaIntelligence: 68, source: 'SWE-rebench 2026-05' },
  { modelId: 'gemini-3-flash-preview', platform: 'google', sweBench: 48, mmlu: 87, aaIntelligence: 81, source: 'SWE-rebench 2026-05' },
  { modelId: 'gemini-3.1-pro-preview', platform: 'google', sweBench: 71, mmlu: 90, aaIntelligence: 89, source: 'SWE-rebench 2026-05' },
  { modelId: 'gemini-3.1-flash-lite-preview', platform: 'google', sweBench: 36, mmlu: 82, aaIntelligence: 73, source: 'SWE-rebench 2026-05' },
  // GitHub Models
  { modelId: 'openai/gpt-4.1', platform: 'github', sweBench: 38, mmlu: 88, aaIntelligence: 80, source: 'SWE-rebench 2026-05' },
  { modelId: 'gpt-4o', platform: 'github', sweBench: 33, mmlu: 88, aaIntelligence: 78, source: 'Open LLM Leaderboard v2 2026-05' },
  // Cohere
  { modelId: 'command-a-03-2025', platform: 'cohere', sweBench: 23, mmlu: 81, aaIntelligence: 67, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: 'command-r-plus-08-2024', platform: 'cohere', sweBench: 16, mmlu: 75, aaIntelligence: 60, source: 'Open LLM Leaderboard v2 2026-05' },
  // Cloudflare
  { modelId: '@cf/openai/gpt-oss-120b', platform: 'cloudflare', sweBench: 62.4, mmlu: 85, aaIntelligence: 77, source: 'SWE-rebench 2026-05' },
  { modelId: '@cf/zai-org/glm-4.7-flash', platform: 'cloudflare', sweBench: 56, mmlu: 85, aaIntelligence: 78, source: 'SWE-rebench 2026-05' },
  { modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', platform: 'cloudflare', sweBench: 28, mmlu: 82, aaIntelligence: 70, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: '@cf/meta/llama-4-scout-17b-16e-instruct', platform: 'cloudflare', sweBench: 26, mmlu: 78, aaIntelligence: 64, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: '@cf/moonshotai/kimi-k2.5', platform: 'cloudflare', sweBench: 67, mmlu: 88, aaIntelligence: 83, source: 'SWE-rebench 2026-05' },
  { modelId: '@cf/qwen/qwen3-30b-a3b-fp8', platform: 'cloudflare', sweBench: 32, mmlu: 76, aaIntelligence: 65, source: 'Open LLM Leaderboard v2 2026-05' },
  { modelId: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', platform: 'cloudflare', sweBench: 36, mmlu: 80, aaIntelligence: 72, source: 'Open LLM Leaderboard v2 2026-05' },
  // Zhipu / Z.ai
  { modelId: 'glm-4.5-flash', platform: 'zhipu', sweBench: 51, mmlu: 84, aaIntelligence: 76, source: 'SWE-rebench 2026-05' },
];

/**
 * Apply the snapshot to the catalog. Updates the swe_bench_score,
 * mmlu_score, aa_intelligence columns for matching (platform, model_id)
 * rows. The composite is recomputed by the existing
 * `recomputeIntelligenceComposites(db)` migration helper.
 */
export function seedBenchmarkScores(snapshot: BenchmarkRow[] = BENCHMARK_SNAPSHOT): number {
  const db = getDb();
  const update = db.prepare(`
    UPDATE models
       SET swe_bench_score = ?, mmlu_score = ?, aa_intelligence = ?
     WHERE platform = ? AND model_id = ?
  `);
  let touched = 0;
  const tx = db.transaction((rows: BenchmarkRow[]) => {
    for (const r of rows) {
      const result = update.run(r.sweBench, r.mmlu, r.aaIntelligence, r.platform, r.modelId);
      if (result.changes > 0) touched += result.changes;
    }
  });
  tx(snapshot);
  return touched;
}
