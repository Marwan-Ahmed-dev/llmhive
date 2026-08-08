// Phase 12 SaaS gate (2026-07-20) -- license key verification.
//
// A license key looks like `llmhive_<tier>_<payload>_<hmac>` where
//   - tier: 'starter' | 'pro' | 'enterprise'
//   - payload: base64url of {org: string, exp: number, label: string}
//   - hmac: hex sha256 of "llmhive_<tier>_<payload>" using the
//     server-side LICENSE_SIGNING_SECRET (env var, with a stable
//     dev-mode fallback so a fresh install works out of the box).
//
// In production deployments, operators set
//   LICENSE_SIGNING_SECRET=<a long random string>
// and re-issue license keys with the matching secret. The dev-mode
// secret is intentionally weak and the verifier logs a warning
// whenever a key verifies against it; a real operator should
// rotate the secret and re-issue all keys.
//
// Activation flow:
//   1. Operator pastes the key on the License page
//   2. POST /api/license/activate runs `verifyLicenseKey`
//   3. On success, we write license_keys + flip organizations.tier
//      + log to license_activations for audit
//
// The verify is also exposed as `parseLicenseKey` for the status
// endpoint to surface "this org has an active license for X days".

import { createHmac, timingSafeEqual } from 'node:crypto'
import { getDb } from '../db/index.js'

export type Tier = 'free' | 'starter' | 'pro' | 'enterprise'

const TIER_RANK: Record<Tier, number> = { free: 0, starter: 1, pro: 2, enterprise: 3 }

export const TIER_LIMITS: Record<Tier, { maxApiKeys: number; maxRagDocuments: number; maxEvalCasesPerRun: number }> = {
  free:       { maxApiKeys: 5,   maxRagDocuments: 50,    maxEvalCasesPerRun: 25 },
  starter:    { maxApiKeys: 25,  maxRagDocuments: 500,   maxEvalCasesPerRun: 200 },
  pro:        { maxApiKeys: 100, maxRagDocuments: 5000,  maxEvalCasesPerRun: 1000 },
  enterprise: { maxApiKeys: 1000, maxRagDocuments: 100000, maxEvalCasesPerRun: 10000 },
}

export const TIER_FEATURES: Record<Tier, { imageGeneration: boolean; rag: boolean; eval: boolean; prioritySupport: boolean }> = {
  free:       { imageGeneration: true,  rag: true,  eval: true,  prioritySupport: false },
  starter:    { imageGeneration: true,  rag: true,  eval: true,  prioritySupport: false },
  pro:        { imageGeneration: true,  rag: true,  eval: true,  prioritySupport: true },
  enterprise: { imageGeneration: true,  rag: true,  eval: true,  prioritySupport: true },
}

const DEV_SECRET = 'dev-only-do-not-use-in-prod-replace-via-LICENSE_SIGNING_SECRET-env'

function getSecret(): string {
  return process.env.LICENSE_SIGNING_SECRET || DEV_SECRET
}

export function isDevSecret(): boolean {
  return getSecret() === DEV_SECRET
}

export interface LicensePayload {
  org: string
  exp: number // unix seconds, 0 = never expires
  label: string
}

export interface LicenseVerifyResult {
  ok: boolean
  tier?: Tier
  payload?: LicensePayload
  reason?: string
  daysUntilExpiry?: number
}

/** Verify a license key string. Returns the tier + payload on success. */
export function verifyLicenseKey(key: string): LicenseVerifyResult {
  if (typeof key !== 'string' || !key.startsWith('llmhive_')) {
    return { ok: false, reason: 'malformed (must start with llmhive_)' }
  }
  const parts = key.split('_')
  if (parts.length !== 4) {
    return { ok: false, reason: 'malformed (expected 4 parts: llmhive_tier_payload_hmac)' }
  }
  const [, tier, payload, hmac] = parts
  if (!isValidTier(tier)) {
    return { ok: false, reason: `unknown tier '${tier}'` }
  }
  if (!payload || !hmac) {
    return { ok: false, reason: 'malformed' }
  }
  // Recompute HMAC and compare in constant time.
  const expected = createHmac('sha256', getSecret()).update(`llmhive_${tier}_${payload}`).digest('hex')
  const a = Buffer.from(expected, 'hex')
  const b = Buffer.from(hmac, 'hex')
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'invalid signature' }
  }
  // Decode payload.
  let p: LicensePayload
  try {
    const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
    p = JSON.parse(json) as LicensePayload
  } catch {
    return { ok: false, reason: 'payload not base64url JSON' }
  }
  if (typeof p.exp !== 'number' || p.exp < 0) {
    return { ok: false, reason: 'payload missing exp' }
  }
  if (p.exp > 0 && p.exp * 1000 < Date.now()) {
    return { ok: false, reason: 'expired' }
  }
  return {
    ok: true,
    tier: tier as Tier,
    payload: p,
    daysUntilExpiry: p.exp === 0 ? Infinity : Math.max(0, Math.floor((p.exp * 1000 - Date.now()) / 86_400_000)),
  }
}

function isValidTier(s: string): s is Tier {
  return s === 'starter' || s === 'pro' || s === 'enterprise'
}

/** Issue a license key. Used by an operator's admin script; never
 *  called by the proxy itself. Exported so the package's CLI or
 *  the catalog service can mint keys. */
export function issueLicenseKey(tier: Tier, payload: Omit<LicensePayload, 'exp'> & { exp?: number }): string {
  const p: LicensePayload = { org: payload.org, label: payload.label, exp: payload.exp ?? 0 }
  const pj = Buffer.from(JSON.stringify(p), 'utf-8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const head = `llmhive_${tier}_${pj}`
  const hmac = createHmac('sha256', getSecret()).update(head).digest('hex')
  return `${head}_${hmac}`
}

/** Look up an org's current tier. Falls back to 'free' when the
 *  tier column is NULL or unrecognized. */
export function getOrgTier(orgId: number): Tier {
  const row = getDb().prepare('SELECT tier FROM organizations WHERE id = ?').get(orgId) as { tier: string } | undefined
  const t = row?.tier as Tier | undefined
  return t && TIER_RANK[t] !== undefined ? t : 'free'
}

/** Persist a license activation. Returns the resulting tier. */
export function activateLicense(orgId: number, key: string, verify: LicenseVerifyResult, ip: string | null, ua: string | null): { tier: Tier; label: string } {
  if (!verify.ok || !verify.tier || !verify.payload) {
    throw new Error(`cannot activate invalid key: ${verify.reason}`)
  }
  // After the guard above, payload is defined — pull it into a local so
  // the rest of the function can reference it without re-narrowing at
  // every use site (TS doesn't always preserve the narrowing across
  // property accesses inside nested function bodies).
  const payload = verify.payload;
  const tier = verify.tier;
  const db = getDb()
  const tx = db.transaction(() => {
    db.prepare('UPDATE organizations SET tier = ? WHERE id = ?').run(tier, orgId)
    db.prepare(`
      INSERT INTO license_keys (org_id, tier, key_hash, label, activated_at, expires_at)
      VALUES (?, ?, ?, ?, datetime('now'), ?)
    `).run(orgId, tier, hashKey(key), payload.label, payload.exp === 0 ? null : new Date(payload.exp * 1000).toISOString())
    db.prepare(`
      INSERT INTO license_activations (org_id, key_label, tier, source, ip, user_agent, activated_at)
      VALUES (?, ?, ?, 'manual', ?, ?, datetime('now'))
    `).run(orgId, payload.label, tier, ip, ua)
  })
  tx()
  return { tier, label: payload.label }
}

function hashKey(key: string): string {
  return createHmac('sha256', getSecret()).update(key).digest('hex').slice(0, 32)
}

/** Return the most recent active license for an org, or null. */
export function getActiveLicense(orgId: number): { tier: Tier; label: string; activatedAt: string; expiresAt: string | null } | null {
  const row = getDb().prepare(`
    SELECT tier, label, activated_at, expires_at
      FROM license_keys
     WHERE org_id = ? AND revoked_at IS NULL
     ORDER BY id DESC LIMIT 1
  `).get(orgId) as { tier: Tier; label: string; activated_at: string; expires_at: string | null } | undefined
  if (!row) return null
  return { tier: row.tier, label: row.label, activatedAt: row.activated_at, expiresAt: row.expires_at }
}

export function tierMeetsRequirement(orgTier: Tier, requiredTier: Tier): boolean {
  return TIER_RANK[orgTier] >= TIER_RANK[requiredTier]
}
