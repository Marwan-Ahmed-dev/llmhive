/**
 * Post-F7 (2026-07-27) — Live free-token capacity.
 *
 * The freellm.net audit gives us a static "~723B tokens/day" headline,
 * but the actual number drifts as providers change caps, models are
 * added or removed, and the operator toggles the `enabled` flag. This
 * service reads the current models table and computes the live total
 * so the dashboard can show "right now" instead of "as of the audit".
 *
 * The math per model:
 *   - rpm × 60 × 24  = per-day tokens if we could keep the rate limit
 *                       pegged (assumes each request uses ~60 tokens;
 *                       a conservative midpoint for chat traffic).
 *   - rpd            = per-day requests × 60 tokens (when set)
 *   - tpd            = per-day tokens (when set; an absolute cap)
 *   - per-day = min(rpm-cap, rpd, tpd)  (NULLs are skipped)
 *
 * The 60-token/request assumption is the same one the existing
 * `models.ts` paid-rate calculation uses, so the headline lines up
 * with the operator's intuition from other dashboard widgets.
 */
import { getDb } from '../db/index.js';

const AVG_TOKENS_PER_REQUEST = 60;
const MINUTES_PER_DAY = 24 * 60;

export interface FreeTokenProviderRow {
  platform: string;
  modelId: string;
  enabled: boolean;
  rpm: number | null;
  tpm: number | null;
  rpd: number | null;
  tpd: number | null;
  /** Best per-day estimate for this single model (NULL when none of
   *  rpm/rpd/tpd is set). */
  perDay: number | null;
}

export interface FreeTokenPlatformRow {
  platform: string;
  enabledModels: number;
  perDay: number;
}

export interface FreeTokenCapacity {
  /** Total tokens/day summed across all enabled models. */
  totalPerDay: number;
  enabledModels: number;
  totalModels: number;
  perProvider: FreeTokenProviderRow[];
  byPlatform: FreeTokenPlatformRow[];
  /** ISO timestamp of when this snapshot was taken. */
  takenAt: string;
  /** The constants used in the math, so the dashboard can show them. */
  assumptions: { avgTokensPerRequest: number; minutesPerDay: number };
}

/** Per-model per-day estimate, or null when no rate data is set. */
function perModelPerDay(rpm: number | null, rpd: number | null, tpd: number | null): number | null {
  const candidates: number[] = [];
  if (rpm != null) candidates.push(rpm * AVG_TOKENS_PER_REQUEST * MINUTES_PER_DAY);
  if (rpd != null) candidates.push(rpd * AVG_TOKENS_PER_REQUEST);
  if (tpd != null) candidates.push(tpd);
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function computeFreeTokenCapacity(): FreeTokenCapacity {
  const db = getDb();
  const rows = db.prepare(`
    SELECT platform, model_id, enabled, rpm_limit, tpm_limit, rpd_limit, tpd_limit
    FROM models
  `).all() as Array<{
    platform: string; model_id: string; enabled: number;
    rpm_limit: number | null; tpm_limit: number | null;
    rpd_limit: number | null; tpd_limit: number | null;
  }>;

  const perProvider: FreeTokenProviderRow[] = rows.map(r => {
    const perDay = perModelPerDay(r.rpm_limit, r.rpd_limit, r.tpd_limit);
    return {
      platform: r.platform,
      modelId: r.model_id,
      enabled: r.enabled === 1,
      rpm: r.rpm_limit,
      tpm: r.tpm_limit,
      rpd: r.rpd_limit,
      tpd: r.tpd_limit,
      perDay,
    };
  });

  // Sum the per-day estimates for enabled models. The per-day figure
  // is the operator's intuition-friendly "max tokens we could push
  // through in a day" — it's an optimistic upper bound, not a
  // measurement. Pair it with the `assumptions` block so the
  // dashboard can show the math.
  const enabledRows = perProvider.filter(p => p.enabled && p.perDay != null);
  const totalPerDay = enabledRows.reduce((s, p) => s + (p.perDay ?? 0), 0);

  // Per-platform breakdown. Same sum, grouped by platform.
  const byPlatformMap = new Map<string, { enabledModels: number; perDay: number }>();
  for (const p of enabledRows) {
    const cur = byPlatformMap.get(p.platform) ?? { enabledModels: 0, perDay: 0 };
    cur.enabledModels++;
    cur.perDay += p.perDay ?? 0;
    byPlatformMap.set(p.platform, cur);
  }
  const byPlatform: FreeTokenPlatformRow[] = Array.from(byPlatformMap.entries())
    .map(([platform, v]) => ({ platform, ...v }))
    .sort((a, b) => b.perDay - a.perDay);

  return {
    totalPerDay,
    enabledModels: enabledRows.length,
    totalModels: rows.length,
    perProvider,
    byPlatform,
    takenAt: new Date().toISOString(),
    assumptions: {
      avgTokensPerRequest: AVG_TOKENS_PER_REQUEST,
      minutesPerDay: MINUTES_PER_DAY,
    },
  };
}
