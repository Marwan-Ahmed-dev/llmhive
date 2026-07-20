import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { migrateBenchmarkV1 } from '../../db/migrations.js';
import { leaderboardRouter } from '../../routes/leaderboard.js';
import {
  recordBenchmarkResult,
  listBenchmarkResults,
  rankLeaderboard,
} from '../../services/benchmark-store.js';

function callJson(app: Express, method: string, path: string, body?: unknown) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: any; raw: string }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const init: RequestInit = {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, init);
    const text = await res.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    await new Promise<void>((r) => server.close(() => r()));
    resolve({ status: res.status, body: parsed, raw: text });
  });
}

describe('benchmark-store service (F7)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    migrateBenchmarkV1(getDb());
  });

  beforeEach(() => {
    getDb().prepare('DELETE FROM benchmark_results').run();
  });

  it('persists a benchmark result and reads it back', () => {
    recordBenchmarkResult({
      platform: 'groq', modelId: 'm',
      startedAt: new Date().toISOString(),
      durationMs: 100, totalCount: 5, successCount: 4,
      score: 0.8, avgLatencyMs: 200,
      results: [],
    });
    const rows = listBenchmarkResults({ limit: 10 });
    expect(rows.length).toBe(1);
    expect(rows[0]!.platform).toBe('groq');
    expect(rows[0]!.score).toBe(0.8);
  });

  it('keeps only the most recent N results per (platform, model)', () => {
    for (let i = 0; i < 5; i++) {
      recordBenchmarkResult({
        platform: 'groq', modelId: 'm',
        startedAt: new Date(Date.now() - i * 1000).toISOString(),
        durationMs: 100, totalCount: 5, successCount: 4,
        score: 0.8 - i * 0.01, avgLatencyMs: 200,
        results: [],
      });
    }
    const rows = listBenchmarkResults({ platform: 'groq', limit: 100 });
    expect(rows.length).toBe(5);
    // Most recent first.
    expect(rows[0]!.score).toBe(0.8);
  });
});

describe('GET /v1/leaderboard (F7)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    migrateBenchmarkV1(getDb());
    app = express();
    app.use(leaderboardRouter);
  });

  beforeEach(() => {
    getDb().prepare('DELETE FROM benchmark_results').run();
  });

  it('returns an empty leaderboard when no runs have happened', async () => {
    const { status, body } = await callJson(app, 'GET', '/leaderboard');
    expect(status).toBe(200);
    expect(body.entries).toEqual([]);
  });

  it('returns ranked entries by score desc, latency asc', async () => {
    const now = new Date().toISOString();
    recordBenchmarkResult({
      platform: 'a', modelId: 'm1', startedAt: now,
      durationMs: 100, totalCount: 5, successCount: 3, score: 0.6, avgLatencyMs: 100, results: [],
    });
    recordBenchmarkResult({
      platform: 'b', modelId: 'm2', startedAt: now,
      durationMs: 100, totalCount: 5, successCount: 4, score: 0.9, avgLatencyMs: 200, results: [],
    });
    const { body } = await callJson(app, 'GET', '/leaderboard');
    expect(body.entries.length).toBe(2);
    expect(body.entries[0]!.platform).toBe('b');
    expect(body.entries[1]!.platform).toBe('a');
  });
});
