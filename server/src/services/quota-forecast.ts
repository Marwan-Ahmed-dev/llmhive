import { getDb } from '../db/index.js';
import { getQuotaStateForKeys, inferPoolForPlatform } from './provider-quota.js';

export const LOW_BALANCE_THRESHOLD = 0.1;
export const LOW_BALANCE_ABSOLUTE = 20;
export const LOW_BALANCE_ABSOLUTE_MIN_LIMIT = 200;
export const RATE_OBSERVATION_WINDOW_MINUTES = 10;
export const MIN_FORECAST_REQUESTS = 1;

export interface QuotaForecastEntry {
  platform: string;
  keyId: number;
  pool: string;
  metric: 'requests' | 'tokens' | 'credits';
  used: number | null;
  remaining: number | null;
  limit: number | null;
  remaining_pct: number | null;
  reset_at: string | null;
  seconds_until_reset: number | null;
  low_balance: boolean;
  rate_per_min: number | null;
  tokens_per_min: number | null;
  estimated_exhaustion_at: string | null;
  source: 'header' | 'quota_api' | 'local_window';
}

function secondsUntilReset(resetAt: string | null, now: number): number | null {
  if (!resetAt) return null;
  const ms = Date.parse(resetAt) - now;
  if (Number.isNaN(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

function estimateExhaustionAt(
  remaining: number,
  burnPerMin: number | null,
  resetAt: string | null,
  now: number,
): string | null {
  if (burnPerMin === null || burnPerMin <= 0) return null;
  const secFromNow = Math.ceil((remaining / burnPerMin) * 60);
  const targetMs = now + secFromNow * 1000;
  const resetMs = resetAt ? Date.parse(resetAt) : Infinity;
  if (!Number.isFinite(targetMs) || Number.isNaN(resetMs) || targetMs >= resetMs || targetMs <= now) {
    return null;
  }
  return new Date(targetMs).toISOString();
}

export function getQuotaForecast(orgId = 1, now = Date.now()): QuotaForecastEntry[] {
  const db = getDb();
  const sqliteUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const since = sqliteUtc(now - RATE_OBSERVATION_WINDOW_MINUTES * 60_000);

  // Recent 10-minute request & token burn rate per (platform, key_id).
  const activityRows = db.prepare(`
    SELECT platform,
           COALESCE(key_id, 0) AS key_id,
           COUNT(*) AS req_count,
           COALESCE(SUM(input_tokens + output_tokens), 0) AS total_tokens
      FROM requests
     WHERE created_at >= ? AND status = 'success' AND org_id = ?
     GROUP BY platform, key_id
  `).all(since, orgId) as Array<{ platform: string; key_id: number; req_count: number; total_tokens: number }>;

  const activityByKey = new Map<string, { rpm: number; tpm: number; reqCount: number }>();
  for (const r of activityRows) {
    const key = `${r.platform}:${r.key_id}`;
    const rpm = Math.round((r.req_count / RATE_OBSERVATION_WINDOW_MINUTES) * 100) / 100;
    const tpm = Math.round((r.total_tokens / RATE_OBSERVATION_WINDOW_MINUTES) * 100) / 100;
    activityByKey.set(key, { rpm, tpm, reqCount: r.req_count });
  }

  // Scope key ids owned by this org to preserve multi-tenant isolation.
  const orgKeyRows = db.prepare(
    'SELECT id, platform FROM api_keys WHERE org_id = ? AND archived = 0 AND enabled = 1',
  ).all(orgId) as Array<{ id: number; platform: string }>;
  const orgKeyIds = new Set(orgKeyRows.map(k => k.id));

  const out: QuotaForecastEntry[] = [];
  const seenPlatforms = new Set<string>();

  for (const obs of getQuotaStateForKeys(orgId)) {
    if (!orgKeyIds.has(obs.keyId)) continue;
    const act = activityByKey.get(`${obs.platform}:${obs.keyId}`);
    const ratePerMin = act && act.reqCount >= MIN_FORECAST_REQUESTS ? act.rpm : null;
    const tokensPerMin = act && act.reqCount >= MIN_FORECAST_REQUESTS ? act.tpm : null;
    const used = obs.limit !== null && obs.remaining !== null
      ? Math.max(0, obs.limit - obs.remaining)
      : null;
    const remainingPct = obs.limit !== null && obs.limit > 0 && obs.remaining !== null
      ? Math.round(Math.min(100, Math.max(0, (obs.remaining / obs.limit) * 100)) * 10) / 10
      : null;
    const lowBalance = obs.remaining !== null && obs.limit !== null && obs.limit > 0
      ? (obs.remaining / obs.limit < LOW_BALANCE_THRESHOLD)
        || (obs.limit >= LOW_BALANCE_ABSOLUTE_MIN_LIMIT && obs.remaining < LOW_BALANCE_ABSOLUTE)
      : false;
    const burn = obs.metric === 'tokens' ? tokensPerMin : ratePerMin;
    out.push({
      platform: obs.platform,
      keyId: obs.keyId,
      pool: obs.poolKey,
      metric: obs.metric,
      used,
      remaining: obs.remaining,
      limit: obs.limit,
      remaining_pct: remainingPct,
      reset_at: obs.resetAt,
      seconds_until_reset: secondsUntilReset(obs.resetAt, now),
      low_balance: lowBalance,
      rate_per_min: ratePerMin,
      tokens_per_min: tokensPerMin,
      estimated_exhaustion_at: obs.remaining !== null ? estimateExhaustionAt(obs.remaining, burn, obs.resetAt, now) : null,
      source: obs.source,
    });
    seenPlatforms.add(`${obs.platform}:${obs.keyId}`);
  }

  // Fallback local sliding-window RPM/TPM forecasts for org keys without header observations yet.
  const limitRows = db.prepare(`
    SELECT platform, MAX(rpd_limit) AS max_rpd, MAX(tpd_limit) AS max_tpd
      FROM models
     WHERE enabled = 1 AND archived = 0
     GROUP BY platform
  `).all() as Array<{ platform: string; max_rpd: number | null; max_tpd: number | null }>;
  const limitByPlatform = new Map(limitRows.map(r => [r.platform, r]));

  for (const k of orgKeyRows) {
    if (seenPlatforms.has(`${k.platform}:${k.id}`)) continue;
    const act = activityByKey.get(`${k.platform}:${k.id}`);
    const limits = limitByPlatform.get(k.platform);
    const localReq = db.prepare(`
      SELECT COUNT(*) AS n FROM rate_limit_usage
       WHERE org_id = ? AND platform = ? AND key_id = ? AND kind = 'request' AND created_at_ms > ?
    `).get(orgId, k.platform, k.id, now - 24 * 60 * 60 * 1000) as { n: number };
    const limit = limits?.max_rpd ?? null;
    const used = localReq.n;
    const remaining = limit !== null ? Math.max(0, limit - used) : null;
    const remainingPct = limit !== null && limit > 0 && remaining !== null
      ? Math.round((remaining / limit) * 1000) / 10
      : null;
    const lowBalance = remaining !== null && limit !== null && limit > 0
      ? (remaining / limit < LOW_BALANCE_THRESHOLD)
        || (limit >= LOW_BALANCE_ABSOLUTE_MIN_LIMIT && remaining < LOW_BALANCE_ABSOLUTE)
      : false;
    const ratePerMin = act && act.reqCount >= MIN_FORECAST_REQUESTS ? act.rpm : null;
    const tokensPerMin = act && act.reqCount >= MIN_FORECAST_REQUESTS ? act.tpm : null;
    out.push({
      platform: k.platform,
      keyId: k.id,
      pool: inferPoolForPlatform(k.platform),
      metric: 'requests',
      used,
      remaining,
      limit,
      remaining_pct: remainingPct,
      reset_at: null,
      seconds_until_reset: null,
      low_balance: lowBalance,
      rate_per_min: ratePerMin,
      tokens_per_min: tokensPerMin,
      estimated_exhaustion_at: remaining !== null ? estimateExhaustionAt(remaining, ratePerMin, null, now) : null,
      source: 'local_window',
    });
  }

  return out.sort((a, b) => Number(b.low_balance) - Number(a.low_balance) || (a.remaining_pct ?? 100) - (b.remaining_pct ?? 100));
}
