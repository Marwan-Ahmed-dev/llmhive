// Phase 12 SaaS gate (2026-07-20) -- license activation + status endpoints.
//
// Three endpoints:
//   GET  /api/license/status   -- current tier + features + limits
//   POST /api/license/activate  -- paste a key, flip the tier
//   POST /api/license/dev       -- one-shot dev-tier grant (gated
//                                  behind LICENSE_DEV_ENDPOINT=1 so
//                                  it can't be turned on in prod by
//                                  accident)
//
// Activation is idempotent: re-activating a key for the same org
// just upserts the license row. The activation history is in
// license_activations for audit.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  TIER_FEATURES, TIER_LIMITS,
  activateLicense, getActiveLicense, getOrgTier, isDevSecret,
  tierMeetsRequirement, verifyLicenseKey,
} from '../services/license.js';

export const licenseRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

const ActivateSchema = z.object({
  key: z.string().min(8).max(2000),
});

licenseRouter.get('/status', handle(async (req, res) => {
  const orgId = req.orgId ?? 1;
  const tier = getOrgTier(orgId);
  const active = getActiveLicense(orgId);
  const features = TIER_FEATURES[tier];
  const limits = TIER_LIMITS[tier];
  res.json({
    tier,
    isDevSecret: isDevSecret(),
    license: active
      ? { tier: active.tier, label: active.label, activatedAt: active.activatedAt, expiresAt: active.expiresAt }
      : null,
    features,
    limits,
  });
}));

licenseRouter.post('/activate', handle(async (req, res) => {
  const parsed = ActivateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') });
    return;
  }
  const orgId = req.orgId ?? 1;
  const verify = verifyLicenseKey(parsed.data.key);
  if (!verify.ok) {
    res.status(400).json({ error: `invalid key: ${verify.reason}` });
    return;
  }
  const ip = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() || req.ip || null;
  const ua = (req.headers['user-agent'] as string | undefined) || null;
  const { tier, label } = activateLicense(orgId, parsed.data.key, verify, ip, ua);
  res.json({ tier, label, daysUntilExpiry: verify.daysUntilExpiry });
}));

/** One-shot dev grant, behind a flag. Not for production. */
licenseRouter.post('/dev', handle(async (req, res) => {
  if (process.env.LICENSE_DEV_ENDPOINT !== '1') {
    res.status(404).json({ error: 'not found' });
    return;
  }
  const orgId = req.orgId ?? 1;
  const current = getOrgTier(orgId);
  // Bump to the next tier above the current one.
  const order = ['free', 'starter', 'pro', 'enterprise'] as const;
  const idx = order.indexOf(current);
  const next = order[Math.min(idx + 1, order.length - 1)];
  // Insert a license row directly.
  const { createHmac } = await import('node:crypto')
  const db = (await import('../db/index.js')).getDb()
  const fakeKey = `llmhive_${next}_devgrant_${createHmac('sha256', 'x').update('y').digest('hex').slice(0, 16)}`
  db.prepare('UPDATE organizations SET tier = ? WHERE id = ?').run(next, orgId)
  db.prepare(`
    INSERT INTO license_keys (org_id, tier, key_hash, label, activated_at, expires_at)
    VALUES (?, ?, ?, 'dev-grant', datetime('now'), NULL)
  `).run(orgId, next, fakeKey.slice(0, 32))
  res.json({ tier: next, dev: true })
}));

/** Test helper used by the tier-middleware below. Exported for use
 *  in routes/services that want to enforce a tier gate. */
export async function checkTier(orgId: number, required: 'starter' | 'pro' | 'enterprise'): Promise<{ ok: boolean; current: string; required: string }> {
  const current = getOrgTier(orgId);
  return { ok: tierMeetsRequirement(current, required), current, required };
}
