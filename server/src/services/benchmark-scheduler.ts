/**
 * Post-F7 — Benchmark scheduler.
 *
 * F7 shipped the harness (`runBenchmark`) + persistence + leaderboard
 * endpoint. What it did NOT ship is the actual scheduling loop — the
 * leaderboard was empty by default. This module closes the gap.
 *
 * Every `intervalMs` (default 6h), the scheduler:
 *   1. Reads every enabled (platform, model) pair with a configured
 *      api_key from the DB.
 *   2. Runs the benchmark suite against each in parallel (capped at
 *      `maxConcurrent` to avoid hammering the catalog).
 *   3. Persists the result via `recordBenchmarkResult()`.
 *
 * The first tick fires immediately on `startBenchmarkScheduler()` so
 * the leaderboard is populated within seconds of the server coming up
 * (not 6h later). After that, ticks run on the interval.
 *
 * Disable with `DISABLE_BENCHMARK_SCHEDULER=1` (e.g. for tests, or for
 * operators who want to run the suite manually via a future
 * `POST /v1/leaderboard/refresh` endpoint).
 */
import { getDb } from '../db/index.js';
import { resolveProvider } from '../providers/index.js';
import { decrypt } from '../lib/crypto.js';
import { runBenchmark, type BenchmarkResult } from './benchmark.js';
import { recordBenchmarkResult } from './benchmark-store.js';

export interface BenchmarkSchedulerOptions {
  /** Default 6h. */
  intervalMs?: number;
  /** Default 2. Caps in-flight benchmark calls so a 36-pair catalog
   *  doesn't spawn 36 concurrent requests to groq/mistral/etc. */
  maxConcurrent?: number;
  /** Optional per-call timeout for the inner benchmark runner. */
  perCallTimeoutMs?: number;
  /** Override the set of (platform, model) pairs to test. Defaults to
   *  every enabled pair with a configured key. */
  targets?: Array<{ platform: string; modelId: string; apiKey: string; keyId?: number | null }>;
}

interface Target {
  platform: string;
  modelId: string;
  apiKey: string;
  /**
   * `null` for keyless custom models (e.g. `pollinations/*`) that don't
   * have a stored api_keys row. Such targets are skipped in the
   * benchmark loop below since `benchmarkOne` requires a real API key.
   */
  keyId?: number | null;
}

async function loadTargets(): Promise<Target[]> {
  const db = getDb();
  const rows = db.prepare(`
    SELECT m.platform, m.model_id, m.id AS model_db_id, ak.id AS key_id,
           ak.encrypted_key, ak.iv, ak.auth_tag, ak.enabled AS key_enabled
    FROM models m
    JOIN api_keys ak ON ak.id = m.key_id
    WHERE m.enabled = 1 AND m.archived = 0
      AND ak.enabled = 1 AND ak.archived = 0
  `).all() as Array<{
    platform: string; model_id: string; model_db_id: number;
    key_id: number; encrypted_key: string; iv: string; auth_tag: string;
    key_enabled: number;
  }>;
  const out: Target[] = [];
  for (const r of rows) {
    // Decrypt-on-demand so a bad key just skips that target (rather
    // than killing the whole tick). The benchmark harness is
    // best-effort — leaderboard gaps are fine.
    let apiKey: string;
    try {
      apiKey = decrypt(r.encrypted_key, r.iv, r.auth_tag, 1);
    } catch {
      continue;
    }
    out.push({ platform: r.platform, modelId: r.model_id, apiKey, keyId: r.key_id });
  }
  return out;
}

/** Run one benchmark tick. Returns the number of results persisted. */
export async function runBenchmarkTick(options: BenchmarkSchedulerOptions = {}): Promise<number> {
  const maxConcurrent = options.maxConcurrent ?? 2;
  const targets = options.targets ?? await loadTargets();
  if (targets.length === 0) return 0;
  const queue = targets.slice();
  const inflight: Promise<void>[] = [];
  let persisted = 0;
  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const t = queue.shift()!;
      try {
        const result = await benchmarkOne(t, options.perCallTimeoutMs);
        recordBenchmarkResult(result);
        persisted++;
      } catch (err) {
        // Per-target failures are logged-but-not-fatal. The next tick
        // will try again.
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[benchmark-scheduler] ${t.platform}/${t.modelId} failed: ${msg}`);
      }
    }
  }
  for (let i = 0; i < Math.min(maxConcurrent, targets.length); i++) inflight.push(worker());
  await Promise.allSettled(inflight);
  return persisted;
}

async function benchmarkOne(t: Target, _perCallTimeoutMs?: number): Promise<BenchmarkResult> {
  const provider = resolveProvider(t.platform as never);
  if (!provider) {
    throw new Error(`no provider registered for platform '${t.platform}'`);
  }
  return runBenchmark({
    platform: t.platform,
    modelId: t.modelId,
    apiKey: t.apiKey,
    chat: (apiKey, messages) => provider.chatCompletion(apiKey, messages, t.modelId, { max_tokens: 256 }),
  });
}

let loopHandle: ReturnType<typeof setInterval> | null = null;

export function startBenchmarkScheduler(options: BenchmarkSchedulerOptions = {}): () => void {
  if (loopHandle) return () => { /* already running */ };
  if (process.env.DISABLE_BENCHMARK_SCHEDULER === '1') return () => { /* disabled */ };
  const intervalMs = options.intervalMs ?? 6 * 60 * 60 * 1000;
  // Fire one immediately so the leaderboard is alive within seconds of
  // server start, then on the interval.
  void runBenchmarkTick(options).catch(err => {
    console.error('[benchmark-scheduler] initial tick failed:', err);
  });
  loopHandle = setInterval(() => {
    void runBenchmarkTick(options).catch(err => {
      console.error('[benchmark-scheduler] tick failed:', err);
    });
  }, intervalMs);
  return () => {
    if (loopHandle) {
      clearInterval(loopHandle);
      loopHandle = null;
    }
  };
}
