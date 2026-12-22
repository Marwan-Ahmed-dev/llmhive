import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDb } from '../db/index.js';
import { checkKeyHealth, checkAllKeys } from '../services/health.js';
import { hasProvider } from '../providers/index.js';
import { inflightCount } from '../services/parallel-gate.js';
import { cacheStats } from '../services/semantic-cache.js';
import {
  getHealthSnapshot,
  isProviderHealthy,
  probeProvider,
  HEALTH_PROBE_TIMEOUT_MS,
  HEALTH_FAILURE_THRESHOLD,
  HEALTH_COOLDOWN_MS,
} from '../services/provider-health.js';
import { getAllProviders } from '../providers/index.js';
import { pollProviderQuota } from '../services/provider-quota.js';
import { getDegradationStatus } from '../services/degradation.js';

export const healthRouter = Router();

// Get health status for all platforms
healthRouter.get('/', (_req: Request, res: Response) => {
  const db = getDb();

  const platforms = db.prepare(`
    SELECT
      platform,
      COUNT(*) as total_keys,
      SUM(CASE WHEN status = 'healthy' THEN 1 ELSE 0 END) as healthy_keys,
      SUM(CASE WHEN status = 'rate_limited' THEN 1 ELSE 0 END) as rate_limited_keys,
      SUM(CASE WHEN status = 'invalid' THEN 1 ELSE 0 END) as invalid_keys,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_keys,
      SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) as unknown_keys,
      SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as enabled_keys
    FROM api_keys
    GROUP BY platform
  `).all() as any[];

  const keys = db.prepare(`
    SELECT id, platform, label, status, enabled, created_at, last_checked_at
    FROM api_keys
    ORDER BY platform, created_at DESC
  `).all() as any[];

  res.json({
    degradation: getDegradationStatus(),
    platforms: platforms.map(p => ({
      platform: p.platform,
      hasProvider: hasProvider(p.platform),
      totalKeys: p.total_keys,
      healthyKeys: p.healthy_keys,
      rateLimitedKeys: p.rate_limited_keys,
      invalidKeys: p.invalid_keys,
      errorKeys: p.error_keys,
      unknownKeys: p.unknown_keys,
      enabledKeys: p.enabled_keys,
    })),
    keys: keys.map(k => ({
      id: k.id,
      platform: k.platform,
      label: k.label,
      status: k.status,
      enabled: k.enabled === 1,
      createdAt: k.created_at,
      lastCheckedAt: k.last_checked_at,
    })),
  });
});

// Live in-flight stats — the same numbers the dashboard polls every
// few seconds to show "3 requests in flight" / cache hit rate. Local
// counters only (no DB read); cheap to call repeatedly.
healthRouter.get('/live', (_req: Request, res: Response) => {
  const cache = cacheStats();
  res.json({
    inflight: inflightCount(),
    cache: {
      rows: cache.rows,
      hits: cache.hits,
      misses: cache.misses,
      // Hit rate as a 0..1 ratio. NaN-safe: returns 0 when no requests
      // have been observed yet.
      hitRate: cache.hits + cache.misses > 0 ? cache.hits / (cache.hits + cache.misses) : 0,
    },
    timestamp: new Date().toISOString(),
  });
});

// Check a specific key
healthRouter.post('/check/:keyId', async (req: Request, res: Response) => {
  const keyId = parseInt(String(req.params.keyId), 10);
  if (isNaN(keyId)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }

  const status = await checkKeyHealth(keyId);
  res.json({ keyId, status });
});

// Manual provider-balance quota poll (upstream #1403)
healthRouter.post('/quota/:keyId', async (req: Request, res: Response) => {
  const keyId = parseInt(String(req.params.keyId), 10);
  if (isNaN(keyId)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }
  try {
    const out = await pollProviderQuota(keyId, req.orgId ?? 1);
    res.status(out.supported ? 200 : 400).json(out);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
    res.status(status).json({ error: { message: e.message ?? 'Quota poll failed' } });
  }
});

// Check all keys
healthRouter.post('/check-all', async (_req: Request, res: Response) => {
  await checkAllKeys();
  res.json({ success: true });
});

// ── F3 (2026-07-21) — live provider health ───────────────────────────────
// The /api/health/key view above tells you which api_keys rows look good;
// this endpoint tells you which UPSTREAM PROVIDERS are reachable right
// now, regardless of the keys the operator has on file. The router uses
// this snapshot to skip an unhealthy upstream for HEALTH_COOLDOWN_MS.
healthRouter.get('/providers', (_req: Request, res: Response) => {
  const snap = getHealthSnapshot();
  const providers = getAllProviders().map(p => {
    const h = snap.get(p.platform);
    return {
      platform: p.platform,
      name: p.name,
      keyless: p.keyless === true,
      healthy: isProviderHealthy(p.platform),
      consecutiveFailures: h?.consecutiveFailures ?? 0,
      cooldownUntilMs: h?.cooldownUntilMs ?? 0,
      lastCheckedAtMs: h?.lastCheckedAtMs ?? 0,
      lastLatencyMs: h?.lastLatencyMs ?? 0,
      lastStatus: h?.status,
      lastError: h?.error,
    };
  });
  res.json({
    providers,
    tunables: {
      probeTimeoutMs: HEALTH_PROBE_TIMEOUT_MS,
      failureThreshold: HEALTH_FAILURE_THRESHOLD,
      cooldownMs: HEALTH_COOLDOWN_MS,
    },
    timestamp: new Date().toISOString(),
  });
});

// Force a fresh probe of a single provider (or all of them when no
// platform query is given). Used by the dashboard's "Re-probe" button
// so the operator doesn't have to wait for the next interval.
healthRouter.post('/providers/probe', async (req: Request, res: Response) => {
  const platform = typeof req.query.platform === 'string' ? req.query.platform : undefined;
  const all = getAllProviders();
  const targets = platform
    ? all.filter(p => p.platform === platform)
    : all;
  if (platform && targets.length === 0) {
    res.status(404).json({ error: { message: `Unknown platform '${platform}'` } });
    return;
  }
  const results = await Promise.allSettled(targets.map(p => {
    const spec = {
      platform: p.platform,
      name: p.name,
      baseUrl: (p as unknown as { baseUrl?: string }).baseUrl ?? '',
      validateUrl: (p as unknown as { validateUrl?: string }).validateUrl,
    };
    return probeProvider(spec);
  }));
  res.json({
    probed: results.length,
    results: results.map((r, i) => ({
      platform: targets[i]!.platform,
      ok: r.status === 'fulfilled',
      health: r.status === 'fulfilled' ? r.value : undefined,
      error: r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : undefined,
    })),
  });
});
