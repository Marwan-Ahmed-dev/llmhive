// Phase A.3 (2026-07-12): spend tracker for paid keys.
//
// When a request goes through a paid key, the proxy estimates the cost
// (see data/pricing.ts) and adds it to `paid_keys.spend_cents`. If the
// key has a `monthly_cap_cents` set, the tracker also returns a
// `SpendStatus` describing whether the cap is approaching or exceeded.
//
// Spend is tracked LOCALLY only — the operator's account on the
// upstream provider is the source of truth. The local tracker is a
// safety rail so a misconfigured model or runaway loop doesn't drain
// an entire monthly credit grant in one session.

import { getDb } from '../db/index.js';
import { estimateCostCents } from '../data/pricing.js';
import type { Platform } from '@freellmapi/shared/types.js';

export interface PaidKeyRow {
  id: number;
  orgId: number;
  platform: Platform;
  label: string | null;
  monthlyCapCents: number | null;
  spendCents: number;
  spendUpdatedAt: string | null;
  includeInAuto: number;
  status: string;
  enabled: number;
  archived: number;
  createdAt: string;
  lastUsedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  // The raw encrypted values — used by the route to build a masked
  // display. Camel-case keys because the SQL aliased columns use AS.
  encrypted_key: string;
  iv: string;
  auth_tag: string;
}

export interface SpendStatus {
  spendCents: number;
  capCents: number | null;
  /** 0-1: fraction of cap consumed. null if no cap. */
  fraction: number | null;
  /** true when fraction >= 0.8 (warning threshold). */
  approaching: boolean;
  /** true when fraction >= 1.0 (cap hit, key should be auto-disabled). */
  exceeded: boolean;
}

/** Read a paid key row by id (org-scoped). */
export function getPaidKey(id: number, orgId: number): PaidKeyRow | null {
  const row = getDb().prepare(`
    SELECT id, org_id AS orgId, platform, label,
           monthly_cap_cents AS monthlyCapCents,
           spend_cents AS spendCents,
           spend_updated_at AS spendUpdatedAt,
           include_in_auto AS includeInAuto,
           status, enabled, archived,
           created_at AS createdAt,
           last_used_at AS lastUsedAt,
           last_checked_at AS lastCheckedAt,
           last_error AS lastError,
           encrypted_key, iv, auth_tag
      FROM paid_keys
     WHERE id = ? AND org_id = ?
  `).get(id, orgId) as PaidKeyRow | undefined;
  return row ?? null;
}

/** List active (non-archived) paid keys for an org. */
export function listPaidKeys(orgId: number): PaidKeyRow[] {
  return getDb().prepare(`
    SELECT id, org_id AS orgId, platform, label,
           monthly_cap_cents AS monthlyCapCents,
           spend_cents AS spendCents,
           spend_updated_at AS spendUpdatedAt,
           include_in_auto AS includeInAuto,
           status, enabled, archived,
           created_at AS createdAt,
           last_used_at AS lastUsedAt,
           last_checked_at AS lastCheckedAt,
           last_error AS lastError,
           encrypted_key, iv, auth_tag
      FROM paid_keys
     WHERE org_id = ? AND archived = 0
     ORDER BY created_at DESC
  `).all(orgId) as PaidKeyRow[];
}

/** Compute the spend status for a key. */
export function getSpendStatus(row: PaidKeyRow): SpendStatus {
  const cap = row.monthlyCapCents;
  const fraction = cap && cap > 0 ? row.spendCents / cap : null;
  return {
    spendCents: row.spendCents,
    capCents: cap,
    fraction,
    approaching: fraction !== null && fraction >= 0.8,
    exceeded: fraction !== null && fraction >= 1.0,
  };
}

/** Record spend for a paid key. Returns the new status.
 *  If the cap is exceeded, the key is auto-disabled and an audit row
 *  could be added in a follow-up. */
export function recordPaidKeySpend(id: number, orgId: number, platform: Platform, modelId: string, promptTokens: number, completionTokens: number): SpendStatus {
  const cents = estimateCostCents(platform, modelId, promptTokens, completionTokens);
  const db = getDb();
  if (cents === null) {
    // Unknown price — skip the spend update but mark the key as used.
    db.prepare("UPDATE paid_keys SET last_used_at = datetime('now') WHERE id = ? AND org_id = ?").run(id, orgId);
    const row = getPaidKey(id, orgId);
    if (!row) throw new Error(`paid key ${id} not found`);
    return getSpendStatus(row);
  }
  db.prepare(`
    UPDATE paid_keys
       SET spend_cents = spend_cents + ?,
           spend_updated_at = datetime('now'),
           last_used_at = datetime('now')
     WHERE id = ? AND org_id = ?
  `).run(cents, id, orgId);
  const row = getPaidKey(id, orgId);
  if (!row) throw new Error(`paid key ${id} not found`);
  const status = getSpendStatus(row);
  if (status.exceeded && row.enabled) {
    db.prepare("UPDATE paid_keys SET enabled = 0 WHERE id = ? AND org_id = ?").run(id, orgId);
  }
  return status;
}

/** Reset the spend counter (e.g. start of a new billing month). */
export function resetPaidKeySpend(id: number, orgId: number): void {
  getDb().prepare(`
    UPDATE paid_keys
       SET spend_cents = 0, spend_updated_at = datetime('now')
     WHERE id = ? AND org_id = ?
  `).run(id, orgId);
}
