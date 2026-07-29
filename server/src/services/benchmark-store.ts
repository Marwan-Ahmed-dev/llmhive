/**
 * F7 (2026-07-21) — Benchmark persistence + leaderboard query.
 *
 * Thin layer over the `benchmark_results` table. The actual scoring
 * lives in `services/benchmark.ts`; this module handles the DB I/O
 * so the route file stays small and the leaderboard endpoint is a
 * one-liner.
 */
import { getDb } from '../db/index.js';
import type { BenchmarkResult } from './benchmark.js';
import { rankLeaderboard } from './benchmark.js';

export interface BenchmarkRow {
  id: number;
  platform: string;
  modelId: string;
  startedAt: string;
  durationMs: number;
  totalCount: number;
  successCount: number;
  score: number;
  avgLatencyMs: number;
  results: unknown[];
  scoreByCategory: Record<string, number>;
}

export function recordBenchmarkResult(result: BenchmarkResult): number {
  const db = getDb();
  const s = result.scoreByCategory ?? {};
  const r = db.prepare(`
    INSERT INTO benchmark_results
      (platform, model_id, started_at, duration_ms, total_count,
       success_count, score, avg_latency_ms, details_json,
       score_qa, score_reasoning, score_summarization, score_code, score_creative)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    result.platform, result.modelId, result.startedAt, result.durationMs,
    result.totalCount, result.successCount, result.score, result.avgLatencyMs,
    JSON.stringify(result.results),
    s.qa ?? null,
    s.reasoning ?? null,
    s.summarization ?? null,
    s.code ?? null,
    s.creative ?? null,
  );
  return Number(r.lastInsertRowid);
}

export interface ListOptions {
  platform?: string;
  modelId?: string;
  /** Most recent N rows total. Default 50. */
  limit?: number;
}

export function listBenchmarkResults(opts: ListOptions = {}): BenchmarkRow[] {
  const db = getDb();
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.platform) { where.push('platform = ?'); params.push(opts.platform); }
  if (opts.modelId) { where.push('model_id = ?'); params.push(opts.modelId); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = opts.limit ?? 50;
  const rows = db.prepare(`
    SELECT id, platform, model_id, started_at, duration_ms,
           total_count, success_count, score, avg_latency_ms, details_json,
           score_qa, score_reasoning, score_summarization, score_code, score_creative
    FROM benchmark_results
    ${whereSql}
    ORDER BY started_at DESC
    LIMIT ?
  `).all(...params, limit) as Array<{
    id: number; platform: string; model_id: string; started_at: string;
    duration_ms: number; total_count: number; success_count: number;
    score: number; avg_latency_ms: number; details_json: string;
    score_qa: number | null; score_reasoning: number | null;
    score_summarization: number | null; score_code: number | null;
    score_creative: number | null;
  }>;
  return rows.map(r => ({
    id: r.id,
    platform: r.platform,
    modelId: r.model_id,
    startedAt: r.started_at,
    durationMs: r.duration_ms,
    totalCount: r.total_count,
    successCount: r.success_count,
    score: r.score,
    avgLatencyMs: r.avg_latency_ms,
    results: safeJson(r.details_json),
    scoreByCategory: pickCategoryScores(r),
  }));
}

function pickCategoryScores(r: {
  score_qa: number | null; score_reasoning: number | null;
  score_summarization: number | null; score_code: number | null;
  score_creative: number | null;
}): Record<string, number> {
  const out: Record<string, number> = {};
  if (r.score_qa != null) out.qa = r.score_qa;
  if (r.score_reasoning != null) out.reasoning = r.score_reasoning;
  if (r.score_summarization != null) out.summarization = r.score_summarization;
  if (r.score_code != null) out.code = r.score_code;
  if (r.score_creative != null) out.creative = r.score_creative;
  return out;
}

/** Most-recent-per-(platform,model) view, ranked. */
export function getLatestLeaderboard(limit = 50): BenchmarkRow[] {
  const db = getDb();
  // Pick the most recent row per (platform, model_id).
  const rows = db.prepare(`
    SELECT br.* FROM benchmark_results br
    JOIN (
      SELECT platform, model_id, MAX(started_at) AS max_started
      FROM benchmark_results
      GROUP BY platform, model_id
    ) latest
      ON br.platform = latest.platform
     AND br.model_id = latest.model_id
     AND br.started_at = latest.max_started
    ORDER BY br.score DESC, br.avg_latency_ms ASC
    LIMIT ?
  `).all(limit) as Array<{
    id: number; platform: string; model_id: string; started_at: string;
    duration_ms: number; total_count: number; success_count: number;
    score: number; avg_latency_ms: number; details_json: string;
    score_qa: number | null; score_reasoning: number | null;
    score_summarization: number | null; score_code: number | null;
    score_creative: number | null;
  }>;
  const mapped = rows.map(r => ({
    id: r.id,
    platform: r.platform,
    modelId: r.model_id,
    startedAt: r.started_at,
    durationMs: r.duration_ms,
    totalCount: r.total_count,
    successCount: r.success_count,
    score: r.score,
    avgLatencyMs: r.avg_latency_ms,
    results: safeJson(r.details_json),
    scoreByCategory: pickCategoryScores(r),
  }));
  return rankLeaderboard(mapped as never) as unknown as BenchmarkRow[];
}

function safeJson(s: string): unknown[] {
  try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
