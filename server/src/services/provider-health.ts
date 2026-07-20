/**
 * F3 (2026-07-21) — Provider health probe + self-healing.
 *
 * Background loop pings every registered provider's model-list endpoint
 * on a fixed interval. Two consecutive failures mark a provider
 * unhealthy; the next call from the router skips it (until the cooldown
 * elapses, then we try again on the next probe tick).
 *
 * Why this exists: a stale 503 or 429 from an upstream used to get
 * retried indefinitely, hammering an already-degraded provider and
 * blocking every request that routed to it. The health probe lets the
 * router sidestep bad upstreams proactively instead of reactively.
 *
 * Tunables (exported so tests can assert on them):
 *  - HEALTH_PROBE_TIMEOUT_MS  : per-probe deadline.
 *  - HEALTH_FAILURE_THRESHOLD : consecutive failures before "unhealthy".
 *  - HEALTH_COOLDOWN_MS       : how long to skip an unhealthy provider.
 *
 * The snapshot is in-memory (Map). It's per-process; a restart
 * re-probes everyone on the first tick. That's the right trade-off
 * for the 30s probe interval — restart-time is the natural
 * "everything is unknown again" moment.
 */

import { getAllProviders } from '../providers/index.js';
import { proxyFetch } from '../lib/proxy.js';

// ── Tunables ────────────────────────────────────────────────────────────
export const HEALTH_PROBE_TIMEOUT_MS = 5_000;
/** Two consecutive failures = unhealthy. Single blips (a 503 followed by
 * a 200) are tolerated — the goal is to catch sustained outages, not
 * momentary hiccups. */
export const HEALTH_FAILURE_THRESHOLD = 2;
/** 60s cooldown. Short enough that a recovered provider comes back into
 * the routing rotation within a minute, long enough that we don't
 * thunder against a down upstream. */
export const HEALTH_COOLDOWN_MS = 60_000;

// ── Types ───────────────────────────────────────────────────────────────
export interface ProviderHealth {
  platform: string;
  healthy: boolean;
  consecutiveFailures: number;
  /** Epoch ms. While `Date.now() < cooldownUntilMs`, the router treats
   *  this provider as unhealthy regardless of the flag. */
  cooldownUntilMs: number;
  lastCheckedAtMs: number;
  lastLatencyMs: number;
  /** Last HTTP status (or 0 for a network error). */
  status?: number;
  /** Last error message, if any. */
  error?: string;
}

export interface ProbeSpec {
  platform: string;
  name: string;
  baseUrl: string;
  /** Some providers expose a different URL for the model list (Kilo
   *  uses /api/gateway/models, not /v1/models). When set, the probe
   *  hits this URL instead of `${baseUrl}/models`. */
  validateUrl?: string;
  timeoutMs?: number;
}

// ── Snapshot ────────────────────────────────────────────────────────────
const snapshot: Map<string, ProviderHealth> = new Map();

export function getHealthSnapshot(): Map<string, ProviderHealth> {
  return snapshot;
}

export function getProviderHealth(platform: string): ProviderHealth | undefined {
  return snapshot.get(platform);
}

/** Whether the router should consider this provider for new requests.
 *  A provider is unhealthy ONLY while the cooldown window is still
 *  active. The `healthy` field on the snapshot is the result of the
 *  most recent probe (informational); the router's "skip this one" check
 *  is gated on the cooldown, which is set once consecutive failures cross
 *  the threshold. After the cooldown elapses, we trust the next probe
 *  to catch a real outage instead of carrying the failure count forward
 *  indefinitely. */
export function isProviderHealthy(platform: string): boolean {
  const h = snapshot.get(platform);
  if (!h) return true; // unknown → optimistic default
  if (h.cooldownUntilMs > Date.now()) return false;
  return true;
}

// ── Failure / success recorders ────────────────────────────────────────
export function recordFailure(platform: string, status: number, error?: string): void {
  const prev = snapshot.get(platform);
  const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
  // Cross the threshold → start the cooldown. Below the threshold → the
  // probe failed but the provider is still in the routing rotation.
  const cooldownUntilMs = consecutiveFailures >= HEALTH_FAILURE_THRESHOLD
    ? Date.now() + HEALTH_COOLDOWN_MS
    : 0;
  snapshot.set(platform, {
    platform,
    // The most recent probe result. Informational; the router's
    // isProviderHealthy() check ignores this and looks at the cooldown.
    healthy: false,
    consecutiveFailures,
    cooldownUntilMs,
    lastCheckedAtMs: Date.now(),
    lastLatencyMs: prev?.lastLatencyMs ?? 0,
    status,
    error,
  });
}

export function recordSuccess(platform: string, latencyMs: number, status = 200): void {
  const prev = snapshot.get(platform);
  snapshot.set(platform, {
    platform,
    healthy: true,
    consecutiveFailures: 0,
    cooldownUntilMs: 0,
    lastCheckedAtMs: Date.now(),
    lastLatencyMs: latencyMs,
    status,
  });
}

// ── Single probe ────────────────────────────────────────────────────────
export async function probeProvider(spec: ProbeSpec): Promise<ProviderHealth> {
  const url = spec.validateUrl ?? `${spec.baseUrl.replace(/\/+$/, '')}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), spec.timeoutMs ?? HEALTH_PROBE_TIMEOUT_MS);
  const start = Date.now();
  try {
    const res = await proxyFetch(url, { signal: controller.signal, method: 'GET' }, spec.platform);
    const latency = Date.now() - start;
    if (res.ok) {
      // Drain so the connection can be reused.
      await res.text().catch(() => {});
      recordSuccess(spec.platform, latency, res.status);
    } else {
      recordFailure(spec.platform, res.status);
    }
  } catch (err) {
    recordFailure(spec.platform, 0, err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
  return snapshot.get(spec.platform)!;
}

// ── Background loop ────────────────────────────────────────────────────
export interface HealthLoopOptions {
  intervalMs?: number;
  /** Defaults to every provider registered in providers/index.ts. */
  providers?: ProbeSpec[];
}

/** Start the background probe loop. Returns a stop() function. Idempotent
 *  — calling start twice is a no-op (the second call returns a no-op
 *  stopper so a missed teardown in tests doesn't break things). */
let loopHandle: ReturnType<typeof setInterval> | null = null;
export function startHealthLoop(opts: HealthLoopOptions = {}): () => void {
  if (loopHandle) return () => { /* already running */ };
  const intervalMs = opts.intervalMs ?? 30_000;
  const providers: ProbeSpec[] = opts.providers ?? getAllProviders().map(p => ({
    platform: p.platform,
    name: p.name,
    baseUrl: (p as unknown as { baseUrl?: string }).baseUrl ?? '',
    // The provider's own validateUrl wins when set (Kilo, etc.).
    validateUrl: (p as unknown as { validateUrl?: string }).validateUrl,
  })).filter(p => p.baseUrl || p.validateUrl);

  const tick = async () => {
    // Probe in parallel; each provider's timeout caps the worst case.
    await Promise.allSettled(providers.map(p => probeProvider(p)));
  };
  // Fire one immediately so the snapshot is populated before the first
  // interval ticks.
  void tick();
  loopHandle = setInterval(() => { void tick(); }, intervalMs);
  return () => {
    if (loopHandle) {
      clearInterval(loopHandle);
      loopHandle = null;
    }
  };
}
