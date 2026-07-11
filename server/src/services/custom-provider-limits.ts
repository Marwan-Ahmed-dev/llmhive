// Phase 2.1-2.3 — custom_providers rate-limit composition.
//
// custom_providers stores per-provider rate limits (rpm, rpd, tpm, tpd,
// max_parallel). When a key is linked to a custom_provider via
// api_keys.custom_provider_id, those limits must be composed with the
// model-level limits during routing. The effective limit is the TIGHTER
// of the two (MIN) — a request must satisfy BOTH the model's limits
// AND the provider's limits. This prevents a custom_provider from being
// overwhelmed even if individual models on it have generous limits.
//
// max_parallel is the parallel-gate cap override. The gate fires before
// the rate-limit ledger, so it gets the provider's cap directly (no
// composition needed there).

import { getDb } from '../db/index.js';

export interface CustomProviderLimits {
  customProviderId: number;
  maxParallel: number | null;
  rpm: number | null;
  rpd: number | null;
  tpm: number | null;
  tpd: number | null;
}

interface KeyRow {
  custom_provider_id: number | null;
}

interface ProviderRow {
  id: number;
  max_parallel: number | null;
  rpm_limit: number | null;
  rpd_limit: number | null;
  tpm_limit: number | null;
  tpd_limit: number | null;
}

/**
 * Look up the custom_provider limits for a key, or null if the key is
 * not linked to a custom_provider. The lookup is a single JOIN
 * (api_keys → custom_providers) — cheap enough to call per-route.
 */
export function getProviderLimitsForKey(keyId: number): CustomProviderLimits | null {
  const db = getDb();
  const row = db.prepare(`
    SELECT cp.id, cp.max_parallel, cp.rpm_limit, cp.rpd_limit, cp.tpm_limit, cp.tpd_limit
      FROM api_keys ak
      JOIN custom_providers cp ON cp.id = ak.custom_provider_id
     WHERE ak.id = ? AND cp.archived = 0
  `).get(keyId) as ProviderRow | undefined;
  if (!row) return null;
  return {
    customProviderId: row.id,
    maxParallel: row.max_parallel,
    rpm: row.rpm_limit,
    rpd: row.rpd_limit,
    tpm: row.tpm_limit,
    tpd: row.tpd_limit,
  };
}

/**
 * Compose model-level limits with custom_provider limits. The effective
 * limit for each field is the MIN of (model, provider) when both are
 * set; null on either side means "no limit on that side" so the other
 * side wins. This is the tighter-of-two contract.
 */
export function composeLimits(
  model: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null },
  provider: CustomProviderLimits | null,
): { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null } {
  if (!provider) return model;
  return {
    rpm: minOrNull(model.rpm, provider.rpm),
    rpd: minOrNull(model.rpd, provider.rpd),
    tpm: minOrNull(model.tpm, provider.tpm),
    tpd: minOrNull(model.tpd, provider.tpd),
  };
}

function minOrNull(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}
