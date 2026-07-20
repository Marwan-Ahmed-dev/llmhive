import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  activateLicense, getActiveLicense, getOrgTier, isDevSecret, issueLicenseKey,
  tierMeetsRequirement, verifyLicenseKey, TIER_FEATURES, TIER_LIMITS,
} from '../../services/license.js';

// Phase 12 SaaS gate (2026-07-20) -- license service end-to-end.

describe('License service (Phase 12 SaaS gate)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
  })

  beforeEach(() => {
    // Reset the 'personal' org to free so each test is hermetic.
    const db = getDb()
    db.prepare("UPDATE organizations SET tier = 'free' WHERE name = 'personal'").run()
    db.prepare("DELETE FROM license_keys").run()
    db.prepare("DELETE FROM license_activations").run()
  })

  it('issues and verifies a starter key', () => {
    const key = issueLicenseKey('starter', { org: 'test', label: 'Acme Co' })
    const v = verifyLicenseKey(key)
    expect(v.ok).toBe(true)
    expect(v.tier).toBe('starter')
    expect(v.payload?.org).toBe('test')
    expect(v.payload?.label).toBe('Acme Co')
    expect(v.daysUntilExpiry).toBe(Infinity) // exp: 0
  })

  it('rejects a key with the wrong signature', () => {
    const key = issueLicenseKey('starter', { org: 'test', label: 'A' })
    // Flip the last hex char
    const tampered = key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a')
    const v = verifyLicenseKey(tampered)
    expect(v.ok).toBe(false)
    expect(v.reason).toMatch(/signature/)
  })

  it('rejects a malformed key', () => {
    expect(verifyLicenseKey('').ok).toBe(false)
    expect(verifyLicenseKey('garbage').ok).toBe(false)
    expect(verifyLicenseKey('llmhive_unknown_x_y').ok).toBe(false)
    expect(verifyLicenseKey('llmhive_starter_only_three_parts').ok).toBe(false)
  })

  it('rejects an expired key', () => {
    // Issue with exp = 1 second in the past
    const key = issueLicenseKey('pro', { org: 'test', label: 'A', exp: Math.floor(Date.now() / 1000) - 60 })
    const v = verifyLicenseKey(key)
    expect(v.ok).toBe(false)
    expect(v.reason).toBe('expired')
  })

  it('tierMeetsRequirement works for all combinations', () => {
    expect(tierMeetsRequirement('enterprise', 'starter')).toBe(true)
    expect(tierMeetsRequirement('pro', 'pro')).toBe(true)
    expect(tierMeetsRequirement('free', 'starter')).toBe(false)
    expect(tierMeetsRequirement('starter', 'enterprise')).toBe(false)
  })

  it('activates a license and flips the org tier', () => {
    const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal'").get() as { id: number }).id
    expect(getOrgTier(orgId)).toBe('free')
    const key = issueLicenseKey('pro', { org: 'test', label: 'Prod' })
    const v = verifyLicenseKey(key)
    expect(v.ok).toBe(true)
    const result = activateLicense(orgId, key, v, '127.0.0.1', 'vitest')
    expect(result.tier).toBe('pro')
    expect(result.label).toBe('Prod')
    expect(getOrgTier(orgId)).toBe('pro')
  })

  it('records an activation row in license_activations', () => {
    const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal'").get() as { id: number }).id
    const key = issueLicenseKey('enterprise', { org: 'test', label: 'Audit Me' })
    activateLicense(orgId, key, verifyLicenseKey(key)!, '10.0.0.1', 'audit-test')
    const row = getDb().prepare('SELECT * FROM license_activations WHERE org_id = ?').get(orgId) as any
    expect(row).toBeTruthy()
    expect(row.tier).toBe('enterprise')
    expect(row.key_label).toBe('Audit Me')
    expect(row.ip).toBe('10.0.0.1')
  })

  it('getActiveLicense returns the latest non-revoked row', () => {
    const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal'").get() as { id: number }).id
    const k1 = issueLicenseKey('starter', { org: 'test', label: 'first' })
    const k2 = issueLicenseKey('pro', { org: 'test', label: 'second' })
    activateLicense(orgId, k1, verifyLicenseKey(k1)!, null, null)
    activateLicense(orgId, k2, verifyLicenseKey(k2)!, null, null)
    const active = getActiveLicense(orgId)
    expect(active?.tier).toBe('pro')
    expect(active?.label).toBe('second')
  })

  it('reports isDevSecret = true with no env override', () => {
    delete process.env.LICENSE_SIGNING_SECRET
    expect(isDevSecret()).toBe(true)
  })

  it('reports isDevSecret = false with a custom env override', () => {
    process.env.LICENSE_SIGNING_SECRET = 'a-real-secret-from-an-operator'
    expect(isDevSecret()).toBe(false)
    delete process.env.LICENSE_SIGNING_SECRET
  })

  it('exports feature + limit tables for every tier', () => {
    for (const t of ['free', 'starter', 'pro', 'enterprise'] as const) {
      expect(TIER_FEATURES[t]).toBeDefined()
      expect(TIER_LIMITS[t]).toBeDefined()
      expect(TIER_LIMITS[t].maxApiKeys).toBeGreaterThan(0)
    }
  })
})
