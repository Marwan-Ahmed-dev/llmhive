import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDb } from '../db/index.js';
import { getQuotaStateForKeys } from '../services/provider-quota.js';

export const freeTierRouter = Router();

const AVG_TOKENS_PER_REQ = 60;
const MINUTES_PER_DAY = 24 * 60;
const DAYS_PER_MONTH = 30;

function perModelDailyTokens(rpm: number | null, rpd: number | null, tpd: number | null): number {
  const c: number[] = [];
  if (rpm != null && rpm > 0) c.push(rpm * AVG_TOKENS_PER_REQ * MINUTES_PER_DAY);
  if (rpd != null && rpd > 0) c.push(rpd * AVG_TOKENS_PER_REQ);
  if (tpd != null && tpd > 0) c.push(tpd);
  return c.length > 0 ? Math.min(...c) : 0;
}

/**
 * GET /api/free-tier — Org-scoped live summary of the connected free-token
 * pool across all enabled healthy/unknown keys, including real observed
 * provider quota balances and soonest reset timestamps.
 */
freeTierRouter.get('/', (req: Request, res: Response) => {
  const orgId = req.orgId ?? 1;
  const db = getDb();

  const keyCounts = db.prepare(`
    SELECT platform, COUNT(*) AS usable_keys
      FROM api_keys
     WHERE org_id = ? AND archived = 0 AND enabled = 1 AND status IN ('healthy', 'unknown')
     GROUP BY platform
  `).all(orgId) as Array<{ platform: string; usable_keys: number }>;
  const usableKeysMap = new Map(keyCounts.map(k => [k.platform, k.usable_keys]));

  const modelRows = db.prepare(`
    SELECT platform, model_id, rpm_limit, rpd_limit, tpm_limit, tpd_limit
      FROM models
     WHERE enabled = 1 AND archived = 0
  `).all() as Array<{
    platform: string; model_id: string;
    rpm_limit: number | null; rpd_limit: number | null;
    tpm_limit: number | null; tpd_limit: number | null;
  }>;

  const observations = getQuotaStateForKeys(orgId);
  const obsByPlatform = new Map<string, typeof observations>();
  for (const obs of observations) {
    const list = obsByPlatform.get(obs.platform) ?? [];
    list.push(obs);
    obsByPlatform.set(obs.platform, list);
  }

  const byPlatformMap = new Map<string, {
    platform: string;
    usableKeys: number;
    enabledModels: number;
    estimatedDailyTokens: number;
    estimatedMonthlyTokens: number;
    observedLimit: number | null;
    observedRemaining: number | null;
    observedMetric: string | null;
    soonestResetAt: string | null;
  }>();

  for (const m of modelRows) {
    const keys = usableKeysMap.get(m.platform) ?? 0;
    if (keys === 0) continue;
    const perKeyDay = perModelDailyTokens(m.rpm_limit, m.rpd_limit, m.tpd_limit);
    const totalDay = perKeyDay * keys;
    const entry = byPlatformMap.get(m.platform) ?? {
      platform: m.platform,
      usableKeys: keys,
      enabledModels: 0,
      estimatedDailyTokens: 0,
      estimatedMonthlyTokens: 0,
      observedLimit: null,
      observedRemaining: null,
      observedMetric: null,
      soonestResetAt: null,
    };
    entry.enabledModels++;
    entry.estimatedDailyTokens += totalDay;
    entry.estimatedMonthlyTokens += totalDay * DAYS_PER_MONTH;
    byPlatformMap.set(m.platform, entry);
  }

  for (const [platform, entry] of byPlatformMap) {
    const obsList = obsByPlatform.get(platform);
    if (!obsList || obsList.length === 0) continue;
    const chosenMetric = obsList.some(o => o.metric === 'tokens')
      ? 'tokens'
      : obsList.some(o => o.metric === 'requests')
        ? 'requests'
        : obsList[0]!.metric;
    entry.observedMetric = chosenMetric;
    const filtered = obsList.filter(o => o.metric === chosenMetric);
    const seen = new Set<number>();
    for (const o of filtered) {
      if (seen.has(o.keyId)) continue;
      seen.add(o.keyId);
      if (o.limit !== null) entry.observedLimit = (entry.observedLimit ?? 0) + o.limit;
      if (o.remaining !== null) entry.observedRemaining = (entry.observedRemaining ?? 0) + o.remaining;
      if (o.resetAt && (entry.soonestResetAt === null || o.resetAt < entry.soonestResetAt)) {
        entry.soonestResetAt = o.resetAt;
      }
    }
  }

  const platforms = [...byPlatformMap.values()].sort((a, b) => b.estimatedDailyTokens - a.estimatedDailyTokens);
  const totalDailyTokens = platforms.reduce((s, p) => s + p.estimatedDailyTokens, 0);
  const totalMonthlyTokens = platforms.reduce((s, p) => s + p.estimatedMonthlyTokens, 0);

  res.json({
    orgId,
    activePlatforms: platforms.length,
    totalUsableKeys: keyCounts.reduce((s, k) => s + k.usable_keys, 0),
    totalDailyTokens,
    totalMonthlyTokens,
    platforms,
    takenAt: new Date().toISOString(),
  });
});
