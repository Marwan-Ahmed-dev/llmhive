import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { initDb, getDb } from '../../db/index.js'
import { migrateDbSchema } from '../../db/migrations.js'
import {
  recordPaidKeySpend,
  listPaidKeys,
  getSpendStatus,
  getPaidKey,
  resetPaidKeySpend,
  type PaidKeyRow,
} from '../../services/spend-tracker.js'
import { encrypt } from '../../lib/crypto.js'
import { priceFor, estimateCostCents } from '../../data/pricing.js'

// Phase A.3 (2026-07-12): spend tracker unit tests. The tracker mutates
// the paid_keys table; tests build a fresh :memory: DB per test.

function seedPaidKey(orgId: number, platform: string, capCents: number | null = null, includeInAuto = 0): number {
  const { encrypted, iv, authTag } = encrypt('sk-fake', orgId)
  const r = getDb().prepare(`
    INSERT INTO paid_keys (org_id, platform, label, encrypted_key, iv, auth_tag,
                           monthly_cap_cents, include_in_auto, status, enabled)
    VALUES (?, ?, 'test-key', ?, ?, ?, ?, ?, 'unknown', 1)
  `).run(orgId, platform, encrypted, iv, authTag, capCents, includeInAuto)
  return Number(r.lastInsertRowid)
}

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64)
})

beforeEach(() => {
  initDb(':memory:')
  migrateDbSchema(getDb())
  // Migrations create a default org at id=1.
})

describe('data/pricing', () => {
  it('returns 0 cents for known-free platforms', () => {
    expect(estimateCostCents('groq', 'llama-3.3-70b-versatile', 1_000_000, 1_000_000)).toBe(0)
    expect(estimateCostCents('cerebras', 'llama-3.3-70b', 1_000_000, 1_000_000)).toBe(0)
    expect(estimateCostCents('ollama', 'llama3', 1_000_000, 1_000_000)).toBe(0)
  })

  it('estimates cents for known paid models', () => {
    // 1M input + 1M output of gpt-4o = $2.50 + $10.00 = $12.50 = 1250 cents
    expect(estimateCostCents('openai', 'gpt-4o', 1_000_000, 1_000_000)).toBe(1250)
    // 1M input + 1M output of claude-3-5-sonnet = $3 + $15 = $18 = 1800 cents
    expect(estimateCostCents('anthropic', 'claude-3-5-sonnet-latest', 1_000_000, 1_000_000)).toBe(1800)
  })

  it('returns null for unknown models', () => {
    expect(estimateCostCents('openrouter', 'some-paid-model', 1_000_000, 1_000_000)).toBeNull()
  })

  it('falls back to per-platform default when model is unknown', () => {
    // gpt-5 not in the table, but openai.default = gpt-4o pricing
    const p = priceFor('openai', 'gpt-5-future')
    expect(p).toEqual({ in: 2.50, out: 10.00 })
  })
})

describe('spend-tracker', () => {
  it('lists empty for a fresh org', () => {
    expect(listPaidKeys(1)).toEqual([])
  })

  it('records spend and updates the cap fraction', () => {
    const id = seedPaidKey(1, 'openai', 10_00) // $10 cap
    // 1M in + 0M out of gpt-4o = $2.50 = 250 cents
    const status = recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    expect(status.spendCents).toBe(250)
    expect(status.capCents).toBe(1000)
    expect(status.fraction).toBeCloseTo(0.25)
    expect(status.approaching).toBe(false)
    expect(status.exceeded).toBe(false)
  })

  it('marks the key as approaching when 80% of the cap is consumed', () => {
    const id = seedPaidKey(1, 'openai', 10_00)
    // 1M in + 0M out of gpt-4o = 250 cents. 4 calls = 1000 cents = 100% cap.
    // 3 calls = 750 cents = 75% — not yet approaching.
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    const status = getSpendStatus(getPaidKey(id, 1)!)
    expect(status.fraction).toBeCloseTo(0.75)
    expect(status.approaching).toBe(false)
    // 4th call: 1000 cents = 100% = exceeded
    const next = recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    expect(next.exceeded).toBe(true)
  })

  it('auto-disables the key when the cap is exceeded', () => {
    const id = seedPaidKey(1, 'openai', 5_00) // $5 cap
    // 1M in + 0M out of gpt-4o = 250 cents. 3 calls = 750 cents > 500.
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    const row = getPaidKey(id, 1)!
    expect(row.enabled).toBe(0)
  })

  it('no cap means the spend is recorded but never flagged as exceeded', () => {
    const id = seedPaidKey(1, 'openai', null) // no cap
    for (let i = 0; i < 100; i++) {
      recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    }
    const row = getPaidKey(id, 1)!
    expect(row.spendCents).toBe(25_000)
    expect(row.enabled).toBe(1)
    const status = getSpendStatus(row)
    expect(status.fraction).toBe(null)
    expect(status.exceeded).toBe(false)
  })

  it('skips the spend update for unknown-priced models but still marks the key as used', () => {
    const id = seedPaidKey(1, 'openrouter')
    const status = recordPaidKeySpend(id, 1, 'openrouter', 'mystery-model', 1_000_000, 1_000_000)
    expect(status.spendCents).toBe(0)
    const row = getPaidKey(id, 1)!
    expect(row.lastUsedAt).not.toBeNull()
  })

  it('resetPaidKeySpend zeroes the counter', () => {
    const id = seedPaidKey(1, 'openai', 10_00)
    recordPaidKeySpend(id, 1, 'openai', 'gpt-4o', 1_000_000, 0)
    resetPaidKeySpend(id, 1)
    const row = getPaidKey(id, 1)!
    expect(row.spendCents).toBe(0)
  })
})
