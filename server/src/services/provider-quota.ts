import type { Platform } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { getProvider } from '../providers/index.js';
import { setResponseHeaderObserver } from '../providers/base.js';

export type QuotaMetric = 'requests' | 'tokens' | 'credits';

export interface QuotaObservationView {
  orgId: number;
  platform: string;
  keyId: number;
  poolKey: string;
  metric: QuotaMetric;
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  source: 'header' | 'quota_api';
  observedAt: string;
}

interface HeaderSpec {
  metric: QuotaMetric;
  limit: string;
  remaining: string;
  reset?: string;
}

const HEADER_SPECS: readonly HeaderSpec[] = [
  { metric: 'requests', limit: 'x-ratelimit-limit-requests', remaining: 'x-ratelimit-remaining-requests', reset: 'x-ratelimit-reset-requests' },
  { metric: 'tokens', limit: 'x-ratelimit-limit-tokens', remaining: 'x-ratelimit-remaining-tokens', reset: 'x-ratelimit-reset-tokens' },
  { metric: 'requests', limit: 'ratelimit-limit', remaining: 'ratelimit-remaining', reset: 'ratelimit-reset' },
  { metric: 'requests', limit: 'x-ratelimit-limit', remaining: 'x-ratelimit-remaining', reset: 'x-ratelimit-reset' },
];

function parseNum(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Parse reset headers supporting epoch seconds, delta durations (`6m0.5s`, `12s`, `1m`),
 *  or ISO-8601 timestamps. */
export function parseResetHeader(raw: string | null, now = Date.now()): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Plain numeric (epoch seconds if large, otherwise delta seconds).
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    const ms = val > 1_000_000_000 ? val * 1000 : now + val * 1000;
    return new Date(ms).toISOString();
  }

  // Compound Go duration like `1m26s`, `2h3m`, `7.66s`, `500ms`.
  const durMatches = [...trimmed.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)];
  if (durMatches.length > 0 && durMatches.map(m => m[0]).join('') === trimmed.replace(/\s+/g, '')) {
    let deltaMs = 0;
    for (const [, num, unit] of durMatches) {
      const u = unit.toLowerCase();
      deltaMs += Number(num) * (u === 'ms' ? 1 : u === 's' ? 1000 : u === 'm' ? 60_000 : 3_600_000);
    }
    return new Date(now + deltaMs).toISOString();
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  return null;
}

export function inferPoolForPlatform(platform: string, modelId?: string | null): string {
  const perModel = platform === 'ovh' || platform === 'cloudflare' || platform === 'volcengine';
  if (perModel && modelId) return `${platform}::${modelId}`;
  return `${platform}::account`;
}

export function recordQuotaObservation(input: {
  orgId: number;
  platform: string;
  keyId: number;
  poolKey: string;
  metric: QuotaMetric;
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  source: 'header' | 'quota_api';
}): void {
  try {
    getDb().prepare(`
      INSERT INTO provider_quota_observations
        (org_id, platform, key_id, pool_key, metric, limit_val, remaining_val, reset_at, source, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_id, platform, key_id, pool_key, metric) DO UPDATE SET
        limit_val = COALESCE(excluded.limit_val, provider_quota_observations.limit_val),
        remaining_val = COALESCE(excluded.remaining_val, provider_quota_observations.remaining_val),
        reset_at = COALESCE(excluded.reset_at, provider_quota_observations.reset_at),
        source = excluded.source,
        observed_at = excluded.observed_at
    `).run(
      input.orgId,
      input.platform,
      input.keyId,
      input.poolKey,
      input.metric,
      input.limit,
      input.remaining,
      input.resetAt,
      input.source,
      new Date().toISOString(),
    );
  } catch {
    // Non-fatal if DB isn't migrated yet.
  }
}

export function recordQuotaObservationsFromResponse(
  res: Response,
  ctx: { platform: Platform; modelId: string; keyId?: number | null; orgId?: number },
): void {
  if (!ctx.keyId || ctx.keyId <= 0) return;
  const orgId = ctx.orgId ?? 1;
  const poolKey = inferPoolForPlatform(ctx.platform, ctx.modelId);
  const seen = new Set<string>();

  for (const spec of HEADER_SPECS) {
    if (seen.has(spec.metric)) continue;
    const limit = parseNum(res.headers.get(spec.limit));
    const remaining = parseNum(res.headers.get(spec.remaining));
    if (limit === null && remaining === null) continue;
    seen.add(spec.metric);
    const resetAt = spec.reset ? parseResetHeader(res.headers.get(spec.reset)) : null;
    recordQuotaObservation({
      orgId,
      platform: ctx.platform,
      keyId: ctx.keyId,
      poolKey,
      metric: spec.metric,
      limit,
      remaining,
      resetAt,
      source: 'header',
    });
  }
}

// Auto-register global header observer so every BaseProvider adapter feeds quota learning.
setResponseHeaderObserver((res, ctx) => {
  recordQuotaObservationsFromResponse(res, ctx);
});

export function getQuotaStateForKeys(orgId?: number): QuotaObservationView[] {
  try {
    const db = getDb();
    const rows = orgId !== undefined
      ? db.prepare('SELECT * FROM provider_quota_observations WHERE org_id = ? ORDER BY observed_at DESC').all(orgId)
      : db.prepare('SELECT * FROM provider_quota_observations ORDER BY observed_at DESC').all();
    return (rows as Array<{
      org_id: number; platform: string; key_id: number; pool_key: string; metric: QuotaMetric;
      limit_val: number | null; remaining_val: number | null; reset_at: string | null;
      source: 'header' | 'quota_api'; observed_at: string;
    }>).map(r => ({
      orgId: r.org_id,
      platform: r.platform,
      keyId: r.key_id,
      poolKey: r.pool_key,
      metric: r.metric,
      limit: r.limit_val,
      remaining: r.remaining_val,
      resetAt: r.reset_at,
      source: r.source,
      observedAt: r.observed_at,
    }));
  } catch {
    return [];
  }
}

/** Return map of keyId -> remaining fraction [0..1] for headroom-aware key selection. */
export function getKeyQuotaHeadroom(platform: string, orgId = 1): Map<number, number> {
  const out = new Map<number, number>();
  const now = Date.now();
  for (const row of getQuotaStateForKeys(orgId)) {
    if (row.platform !== platform) continue;
    if (row.limit === null || row.limit <= 0 || row.remaining === null) continue;
    if (row.resetAt && Date.parse(row.resetAt) <= now) continue;
    const frac = Math.min(1, Math.max(0, row.remaining / row.limit));
    const prev = out.get(row.keyId);
    if (prev === undefined || frac < prev) out.set(row.keyId, frac);
  }
  return out;
}

export async function pollProviderQuota(
  keyId: number,
  orgId: number,
): Promise<{ supported: boolean; observation?: QuotaObservationView | null; message?: string }> {
  const db = getDb();
  const row = db.prepare(
    'SELECT id, org_id, platform, encrypted_key, iv, auth_tag FROM api_keys WHERE id = ? AND org_id = ? AND archived = 0',
  ).get(keyId, orgId) as { id: number; org_id: number; platform: string; encrypted_key: string; iv: string; auth_tag: string } | undefined;

  if (!row) {
    const err = new Error('Key not found') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const provider = getProvider(row.platform as Platform);
  if (!provider?.fetchQuota || !provider.quotaProbe) {
    return { supported: false, message: `Platform '${row.platform}' does not expose a balance/quota probe` };
  }

  const apiKey = decrypt(row.encrypted_key, row.iv, row.auth_tag, orgId);
  const res = await provider.fetchQuota(apiKey);
  if (!res) {
    return { supported: true, observation: null, message: 'Probe returned no quota numbers' };
  }

  const metric: QuotaMetric = (res.metric === 'tokens' || res.metric === 'credits') ? res.metric : 'requests';
  const poolKey = inferPoolForPlatform(row.platform);
  recordQuotaObservation({
    orgId,
    platform: row.platform,
    keyId: row.id,
    poolKey,
    metric,
    limit: res.limit,
    remaining: res.remaining,
    resetAt: null,
    source: 'quota_api',
  });

  const obs = getQuotaStateForKeys(orgId).find(
    o => o.platform === row.platform && o.keyId === row.id && o.metric === metric,
  ) ?? null;
  return { supported: true, observation: obs };
}
