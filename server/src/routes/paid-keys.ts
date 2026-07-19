import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { getDb } from '../db/index.js'
import { encrypt, decrypt, maskKey } from '../lib/crypto.js'
import {
  listPaidKeys,
  getPaidKey,
  resetPaidKeySpend,
  getSpendStatus,
  type PaidKeyRow,
} from '../services/spend-tracker.js'

// Phase A.3 (2026-07-12): Paid Keys (BYOK) — Bring Your Own Key.
//
// The operator can add a paid key for any provider the proxy already
// supports. The proxy encrypts the key with the org-scoped master key,
// tracks spend locally against an optional monthly cap, and includes
// the key in routing when:
//   - the request pins a model that's served by the key's platform
//     (always, regardless of the include_in_auto flag), OR
//   - the request uses an auto:* strategy AND include_in_auto = 1
//
// The proxy never bills the operator — the operator's account on the
// upstream provider is charged directly. The local spend tracker is a
// safety rail, not a billing-grade statement.

export const paidKeysRouter = Router()

// Whitelist: the operator can add a paid key for any platform the proxy
// supports. Keep this in sync with shared/types.ts Platform enum.
const PLATFORMS = [
  'google', 'groq', 'cerebras', 'nvidia', 'mistral',
  'openrouter', 'github', 'cohere', 'cloudflare', 'zhipu', 'ollama',
  'kilo', 'pollinations', 'llm7', 'huggingface', 'opencode', 'ovh',
  'agnes', 'reka', 'together', 'fireworks', 'deepinfra', 'vercel',
  'perplexity', 'dashscope', 'deepseek', 'moonshot-cn', 'aihubmix',
  'friendli', 'anthropic', 'openai', 'custom',
] as const

interface MaskedPaidKey {
  id: number
  platform: string
  label: string | null
  maskedKey: string
  monthlyCapCents: number | null
  spendCents: number
  spendFraction: number | null
  spendApproaching: boolean
  spendExceeded: boolean
  includeInAuto: boolean
  status: string
  enabled: boolean
  createdAt: string
  lastUsedAt: string | null
  lastCheckedAt: string | null
  lastError: string | null
}

function rowToMasked(row: PaidKeyRow): MaskedPaidKey {
  let maskedKey = '[decrypt failed]'
  try {
    const real = decrypt(row.encrypted_key as string, row.iv as string, row.auth_tag as string, row.orgId)
    maskedKey = maskKey(real)
  } catch {
    // Keep the default; do not throw to the client.
  }
  const status = getSpendStatus(row)
  return {
    id: row.id,
    platform: row.platform,
    label: row.label,
    maskedKey,
    monthlyCapCents: row.monthlyCapCents,
    spendCents: row.spendCents,
    spendFraction: status.fraction,
    spendApproaching: status.approaching,
    spendExceeded: status.exceeded,
    includeInAuto: row.includeInAuto === 1,
    status: row.status,
    enabled: row.enabled === 1,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    lastCheckedAt: row.lastCheckedAt,
    lastError: row.lastError,
  }
}

// List (masked, active only)
paidKeysRouter.get('/', (req: Request, res: Response) => {
  const rows = listPaidKeys(req.orgId!)
  res.json(rows.map(rowToMasked))
})

// Get one (masked)
paidKeysRouter.get('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  const row = getPaidKey(id, req.orgId!)
  if (!row) { res.status(404).json({ error: { message: 'Paid key not found' } }); return }
  res.json(rowToMasked(row))
})

// Add a paid key
const addSchema = z.object({
  platform: z.enum(PLATFORMS as unknown as [string, ...string[]]),
  key: z.string().min(1, 'key is required'),
  label: z.string().optional(),
  monthlyCapCents: z.number().int().nonnegative().nullable().optional(),
  includeInAuto: z.boolean().optional(),
})

paidKeysRouter.post('/', (req: Request, res: Response) => {
  const parsed = addSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } })
    return
  }
  const { platform, key, label } = parsed.data
  const { encrypted, iv, authTag } = encrypt(key, req.orgId!)
  const result = getDb().prepare(`
    INSERT INTO paid_keys (org_id, platform, label, encrypted_key, iv, auth_tag,
                           monthly_cap_cents, include_in_auto, status, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', 1)
  `).run(
    req.orgId!,
    platform,
    label ?? '',
    encrypted,
    iv,
    authTag,
    parsed.data.monthlyCapCents ?? null,
    parsed.data.includeInAuto ? 1 : 0,
  )
  const id = Number(result.lastInsertRowid)
  res.status(201).json(rowToMasked(getPaidKey(id, req.orgId!)!))
})

// Update (label, cap, includeInAuto, enabled)
const updateSchema = z.object({
  label: z.string().optional(),
  monthlyCapCents: z.number().int().nonnegative().nullable().optional(),
  includeInAuto: z.boolean().optional(),
  enabled: z.boolean().optional(),
})

paidKeysRouter.patch('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  const parsed = updateSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } })
    return
  }
  const row = getPaidKey(id, req.orgId!)
  if (!row) { res.status(404).json({ error: { message: 'Paid key not found' } }); return }
  const sets: string[] = []
  const vals: (string | number | null)[] = []
  if (parsed.data.label !== undefined) { sets.push('label = ?'); vals.push(parsed.data.label) }
  if (parsed.data.monthlyCapCents !== undefined) { sets.push('monthly_cap_cents = ?'); vals.push(parsed.data.monthlyCapCents) }
  if (parsed.data.includeInAuto !== undefined) { sets.push('include_in_auto = ?'); vals.push(parsed.data.includeInAuto ? 1 : 0) }
  if (parsed.data.enabled !== undefined) { sets.push('enabled = ?'); vals.push(parsed.data.enabled ? 1 : 0) }
  if (sets.length === 0) {
    res.json(rowToMasked(row))
    return
  }
  vals.push(id, req.orgId!)
  getDb().prepare(`UPDATE paid_keys SET ${sets.join(', ')} WHERE id = ? AND org_id = ?`).run(...vals)
  res.json(rowToMasked(getPaidKey(id, req.orgId!)!))
})

// Soft delete (archive)
paidKeysRouter.post('/:id/archive', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  const result = getDb().prepare("UPDATE paid_keys SET archived = 1, enabled = 0 WHERE id = ? AND org_id = ?").run(id, req.orgId!)
  if (result.changes === 0) { res.status(404).json({ error: { message: 'Paid key not found' } }); return }
  res.json({ success: true, archived: true })
})

paidKeysRouter.post('/:id/unarchive', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  const result = getDb().prepare("UPDATE paid_keys SET archived = 0 WHERE id = ? AND org_id = ?").run(id, req.orgId!)
  if (result.changes === 0) { res.status(404).json({ error: { message: 'Paid key not found' } }); return }
  res.json({ success: true, archived: false })
})

// Reset spend (e.g. start of a new billing month)
paidKeysRouter.post('/:id/reset-spend', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  resetPaidKeySpend(id, req.orgId!)
  res.json({ success: true })
})

// Hard delete
paidKeysRouter.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10)
  if (isNaN(id)) { res.status(400).json({ error: { message: 'Invalid id' } }); return }
  const result = getDb().prepare("DELETE FROM paid_keys WHERE id = ? AND org_id = ?").run(id, req.orgId!)
  if (result.changes === 0) { res.status(404).json({ error: { message: 'Paid key not found' } }); return }
  res.json({ success: true })
})
