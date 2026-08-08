/**
 * F7 (2026-07-21) — Public-facing leaderboard.
 *
 *  GET /v1/leaderboard       — most-recent benchmark per (platform, model),
 *                              ranked by score desc / latency asc.
 *  GET /v1/leaderboard/:platform — history for one platform.
 *
 * No auth — the leaderboard is meant to be embeddable (the dashboard
 * shows it; external scripts can poll it for a "is provider X alive
 * right now?" check). Scores are not sensitive; per-prompt details
 * could be added later behind a separate authenticated route.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { listBenchmarkResults, getLatestLeaderboard } from '../services/benchmark-store.js';

export const leaderboardRouter = Router();

leaderboardRouter.get('/leaderboard', (req: Request, res: Response) => {
  const limit = Math.min(parseInt(String(req.query.limit ?? '50'), 10) || 50, 200);
  const entries = getLatestLeaderboard(limit);
  res.json({
    entries: entries.map(e => ({
      platform: e.platform,
      modelId: e.modelId,
      score: e.score,
      scoreByCategory: e.scoreByCategory ?? {},
      successCount: e.successCount,
      totalCount: e.totalCount,
      avgLatencyMs: Math.round(e.avgLatencyMs),
      startedAt: e.startedAt,
    })),
    timestamp: new Date().toISOString(),
  });
});

leaderboardRouter.get('/leaderboard/:platform', (req: Request, res: Response) => {
  const platform = String(req.params.platform ?? '');
  const limit = Math.min(parseInt(String(req.query.limit ?? '20'), 10) || 20, 100);
  const rows = listBenchmarkResults({ platform, limit });
  res.json({
    platform,
    runs: rows.map(r => ({
      modelId: r.modelId,
      score: r.score,
      scoreByCategory: r.scoreByCategory ?? {},
      successCount: r.successCount,
      totalCount: r.totalCount,
      avgLatencyMs: Math.round(r.avgLatencyMs),
      durationMs: r.durationMs,
      startedAt: r.startedAt,
    })),
  });
});
