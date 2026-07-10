import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { hasProvider } from '../providers/index.js';
import { recomputeIntelligenceComposites } from '../db/migrations.js';

export const modelsRouter = Router();

// List all models with availability info.
//
// Phase 1.4 + 2.5: built-in (key_id NULL) catalog models are global — every
// org sees them. Custom-platform models (key_id NOT NULL) are private to the
// owning org (operator of that org's custom endpoint). Without this filter an
// operator in org A could enumerate the URLs of org B's custom endpoints via
// `displayName: 'ep'` and a few guesses at model IDs.
modelsRouter.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const orgId = req.orgId!;
  // Phase 3.4 — keep composite scores fresh on read. Cost is negligible
  // (single UPDATE per row, indexed PK), and avoids stale composites after
  // a benchmark column was set without recompute.
  try { recomputeIntelligenceComposites(db); } catch { /* migrations module optional in early boot */ }
  const models = db.prepare(`
    SELECT m.*, fc.priority, fc.enabled as fallback_enabled
    FROM models m
    LEFT JOIN fallback_config fc ON fc.model_db_id = m.id
    WHERE m.archived = 0
      AND (m.key_id IS NULL
           OR m.key_id IN (SELECT id FROM api_keys WHERE org_id = ?))
    ORDER BY COALESCE(fc.priority, m.intelligence_rank) ASC
  `).all(orgId) as any[];

  // Count keys per platform, scoped to the calling org. Previously this
  // counted ALL keys across orgs, which let org A's dashboard reveal that
  // org B had (e.g.) 3 custom endpoints configured — a small but real
  // cross-org info leak. Now each row reflects only the keys that belong
  // to req.orgId, matching the row-level filter above.
  const keyCounts = db.prepare(`
    SELECT platform, COUNT(*) as count
    FROM api_keys
    WHERE enabled = 1 AND org_id = ?
    GROUP BY platform
  `).all(orgId) as { platform: string; count: number }[];

  const keyCountMap = new Map(keyCounts.map(k => [k.platform, k.count]));

  const result = models.map(m => ({
    id: m.id,
    platform: m.platform,
    modelId: m.model_id,
    displayName: m.display_name,
    intelligenceRank: m.intelligence_rank,
    speedRank: m.speed_rank,
    sizeLabel: m.size_label,
    rpmLimit: m.rpm_limit,
    rpdLimit: m.rpd_limit,
    tpmLimit: m.tpm_limit,
    tpdLimit: m.tpd_limit,
    monthlyTokenBudget: m.monthly_token_budget,
    contextWindow: m.context_window,
    enabled: m.enabled === 1,
    supportsVision: m.supports_vision === 1,
    supportsTools: m.supports_tools === 1,
    priority: m.priority,
    fallbackEnabled: m.fallback_enabled === 1,
    // Phase 3.4 — benchmark intelligence columns
    sweBenchScore: m.swe_bench_score,
    mmluScore: m.mmlu_score,
    aaIntelligence: m.aa_intelligence,
    intelligenceComposite: m.intelligence_composite,
    hasProvider: hasProvider(m.platform),
    keyCount: keyCountMap.get(m.platform) ?? 0,
  }));

  res.json(result);
});

// Phase 3.4 — recompute intelligence_composite for the whole catalog. Operator
// hits this after seeding/updating benchmark columns (or after a quarterly
// leaderboard refresh). The migration pipeline also calls it once at startup
// so new columns populate from the seed data without manual intervention.
modelsRouter.post('/recompute-benchmarks', (_req: Request, res: Response) => {
  const touched = recomputeIntelligenceComposites(getDb());
  res.json({ success: true, recomputed: touched });
});

// Edit a model from the dashboard.
//
// Built-in catalog models (key_id IS NULL) are global — any authenticated
// user can adjust them since the catalog is shared across all orgs and the
// fork's audience is single-tenant. Custom-platform models (key_id NOT NULL)
// are scoped to the owning org so an operator in org A can't rename or
// disable org B's models.
//
// Editable fields: displayName, intelligenceRank, contextWindow, enabled.
// Other columns (rpm/tpd/rpd/tpm limits, monthly budget, vision/tools flags,
// speed rank) are set by the catalog seed / migration pipeline and weren't
// part of the Phase 2.5 operator UX.
const updateSchema = z.object({
  displayName: z.string().min(1).max(120).optional(),
  intelligenceRank: z.number().int().min(0).max(100).optional(),
  contextWindow: z.union([z.number().int().positive(), z.null()]).optional(),
  enabled: z.boolean().optional(),
}).strict();

modelsRouter.patch('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: { message: 'Invalid model id' } });
    return;
  }

  const parsed = updateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: { message: 'Invalid body', issues: parsed.error.issues } });
    return;
  }
  // Empty body is allowed — caller is just fetching the current row (useful
  // for the dashboard "open model" form to hydrate before editing).

  const db = getDb();
  const existing = db.prepare(
    "SELECT m.*, fc.priority, fc.enabled as fallback_enabled FROM models m LEFT JOIN fallback_config fc ON fc.model_db_id = m.id WHERE m.id = ?"
  ).get(id) as any | undefined;
  if (!existing) {
    res.status(404).json({ error: { message: 'Model not found' } });
    return;
  }

  // Org-scope check: if this is a custom-platform model, the calling org must
  // own the api_key that produced it. Built-in (key_id NULL) is global.
  const orgId = req.orgId!;
  if (existing.key_id != null) {
    const owner = db.prepare(
      "SELECT org_id FROM api_keys WHERE id = ?"
    ).get(existing.key_id) as { org_id: number } | undefined;
    if (!owner || owner.org_id !== orgId) {
      // Treat as not-found so we don't reveal the existence of foreign models.
      res.status(404).json({ error: { message: 'Model not found' } });
      return;
    }
  }

  // Build the SET clause from the supplied fields only — no spurious defaults.
  const setFragments: string[] = [];
  const values: any[] = [];
  if (parsed.data.displayName !== undefined) {
    setFragments.push('display_name = ?');
    values.push(parsed.data.displayName);
  }
  if (parsed.data.intelligenceRank !== undefined) {
    setFragments.push('intelligence_rank = ?');
    values.push(parsed.data.intelligenceRank);
  }
  if (parsed.data.contextWindow !== undefined) {
    setFragments.push('context_window = ?');
    values.push(parsed.data.contextWindow);
  }
  if (parsed.data.enabled !== undefined) {
    setFragments.push('enabled = ?');
    values.push(parsed.data.enabled ? 1 : 0);
  }
  if (setFragments.length > 0) {
    values.push(id);
    db.prepare(`UPDATE models SET ${setFragments.join(', ')} WHERE id = ?`).run(...values);
  }

  const updated = db.prepare(`
    SELECT m.*, fc.priority, fc.enabled as fallback_enabled FROM models m LEFT JOIN fallback_config fc ON fc.model_db_id = m.id WHERE m.id = ?
  `).get(id) as any;

  res.json({
    id: updated.id,
    platform: updated.platform,
    modelId: updated.model_id,
    displayName: updated.display_name,
    intelligenceRank: updated.intelligence_rank,
    speedRank: updated.speed_rank,
    sizeLabel: updated.size_label,
    rpmLimit: updated.rpm_limit,
    rpdLimit: updated.rpd_limit,
    tpmLimit: updated.tpm_limit,
    tpdLimit: updated.tpd_limit,
    monthlyTokenBudget: updated.monthly_token_budget,
    contextWindow: updated.context_window,
    enabled: updated.enabled === 1,
    supportsVision: updated.supports_vision === 1,
    supportsTools: updated.supports_tools === 1,
    priority: updated.priority ?? null,
    fallbackEnabled: updated.fallback_enabled === 1,
    hasProvider: hasProvider(updated.platform),
  });
});
