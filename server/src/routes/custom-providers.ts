// Phase 2.1-2.3 — /api/custom-providers (CRUD for NAMED custom providers).
//
// The existing /api/keys/custom flow creates a 'custom' api_keys row per
// endpoint, but doesn't have a "named provider" concept. Phase 2.1-2.3
// adds that: custom_providers is a first-class table with display name,
// per-provider rate limits, and a soft-delete (archive) flag.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { canPerform, ForbiddenError } from '../services/roles.js';

export const customProvidersRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

function requireUser(req: Request): { userId: number; orgId: number } {
  if (!req.user || req.orgId === undefined) {
    throw new ForbiddenError('Authentication required');
  }
  return { userId: req.user.userId, orgId: req.orgId };
}

interface CustomProviderRow {
  id: number; org_id: number; slug: string; display_name: string;
  base_url: string; max_parallel: number | null;
  rpm_limit: number | null; rpd_limit: number | null;
  tpm_limit: number | null; tpd_limit: number | null;
  archived: number; created_at: string;
}

function rowToProvider(r: CustomProviderRow) {
  return {
    id: r.id,
    slug: r.slug,
    displayName: r.display_name,
    baseUrl: r.base_url,
    maxParallel: r.max_parallel,
    rpmLimit: r.rpm_limit,
    rpdLimit: r.rpd_limit,
    tpmLimit: r.tpm_limit,
    tpdLimit: r.tpd_limit,
    archived: r.archived === 1,
    createdAt: r.created_at,
  };
}

const CreateBody = z.object({
  slug: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/, {
    message: 'slug must be lowercase, alphanumeric, dashes/underscores',
  }),
  displayName: z.string().min(1).max(120),
  baseUrl: z.string().url('baseUrl must be a valid URL'),
  maxParallel: z.number().int().positive().nullable().optional(),
  rpmLimit: z.number().int().positive().nullable().optional(),
  rpdLimit: z.number().int().positive().nullable().optional(),
  tpmLimit: z.number().int().positive().nullable().optional(),
  tpdLimit: z.number().int().positive().nullable().optional(),
});

const UpdateBody = z.object({
  displayName: z.string().min(1).max(120).optional(),
  baseUrl: z.string().url().optional(),
  maxParallel: z.number().int().positive().nullable().optional(),
  rpmLimit: z.number().int().positive().nullable().optional(),
  rpdLimit: z.number().int().positive().nullable().optional(),
  tpmLimit: z.number().int().positive().nullable().optional(),
  tpdLimit: z.number().int().positive().nullable().optional(),
});

// POST /api/custom-providers — admin+ creates a named provider.
customProvidersRouter.post('/', handle(async (req, res) => {
  const { userId, orgId } = requireUser(req);
  if (!canPerform(userId, orgId, 'org:manage_members')) {
    // reusing the admin-gated action: adding a custom provider is
    // effectively a "manage members' resources" op (only members with
    // admin role can do it). A dedicated `custom:create` action can be
    // added later if finer granularity is needed.
    res.status(403).json({ error: { message: 'Cannot create custom providers in this org', type: 'forbidden' } });
    return;
  }
  const parsed = CreateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.message, type: 'invalid_request' } });
    return;
  }
  const d = parsed.data;
  try {
    const result = getDb().prepare(`
      INSERT INTO custom_providers
        (org_id, slug, display_name, base_url, max_parallel, rpm_limit, rpd_limit, tpm_limit, tpd_limit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orgId, d.slug, d.displayName, d.baseUrl.replace(/\/+$/, ''),
      d.maxParallel ?? null, d.rpmLimit ?? null, d.rpdLimit ?? null,
      d.tpmLimit ?? null, d.tpdLimit ?? null,
    );
    const row = getDb().prepare(
      "SELECT * FROM custom_providers WHERE id = ?"
    ).get(Number(result.lastInsertRowid)) as CustomProviderRow;
    res.status(201).json({ provider: rowToProvider(row) });
  } catch (err: any) {
    if (String(err?.message ?? '').includes('UNIQUE')) {
      res.status(409).json({ error: { message: 'Slug already in use for this org', type: 'conflict' } });
      return;
    }
    throw err;
  }
}));

// GET /api/custom-providers — viewer+ lists the org's non-archived providers.
customProvidersRouter.get('/', handle(async (req, res) => {
  const { userId, orgId } = requireUser(req);
  if (!canPerform(userId, orgId, 'org:read')) {
    res.status(403).json({ error: { message: 'Not a member of this org', type: 'forbidden' } });
    return;
  }
  const rows = getDb().prepare(`
    SELECT * FROM custom_providers
     WHERE org_id = ? AND archived = 0
     ORDER BY id ASC
  `).all(orgId) as CustomProviderRow[];
  res.json({ providers: rows.map(rowToProvider) });
}));

// GET /api/custom-providers/:id — viewer+ reads one provider.
customProvidersRouter.get('/:id', handle(async (req, res) => {
  const { userId, orgId } = requireUser(req);
  if (!canPerform(userId, orgId, 'org:read')) {
    res.status(403).json({ error: { message: 'Not a member of this org', type: 'forbidden' } });
    return;
  }
  const id = Number(req.params.id);
  const row = getDb().prepare(
    "SELECT * FROM custom_providers WHERE id = ? AND org_id = ? AND archived = 0"
  ).get(id, orgId) as CustomProviderRow | undefined;
  if (!row) {
    res.status(404).json({ error: { message: 'Provider not found', type: 'not_found' } });
    return;
  }
  res.json({ provider: rowToProvider(row) });
}));

// PATCH /api/custom-providers/:id — admin+ updates display name / rate limits.
customProvidersRouter.patch('/:id', handle(async (req, res) => {
  const { userId, orgId } = requireUser(req);
  if (!canPerform(userId, orgId, 'org:manage_members')) {
    res.status(403).json({ error: { message: 'Cannot update custom providers', type: 'forbidden' } });
    return;
  }
  const id = Number(req.params.id);
  const parsed = UpdateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.message, type: 'invalid_request' } });
    return;
  }
  const d = parsed.data;
  const updates: string[] = [];
  const values: unknown[] = [];
  if (d.displayName !== undefined) { updates.push('display_name = ?'); values.push(d.displayName); }
  if (d.baseUrl !== undefined) { updates.push('base_url = ?'); values.push(d.baseUrl.replace(/\/+$/, '')); }
  if (d.maxParallel !== undefined) { updates.push('max_parallel = ?'); values.push(d.maxParallel); }
  if (d.rpmLimit !== undefined) { updates.push('rpm_limit = ?'); values.push(d.rpmLimit); }
  if (d.rpdLimit !== undefined) { updates.push('rpd_limit = ?'); values.push(d.rpdLimit); }
  if (d.tpmLimit !== undefined) { updates.push('tpm_limit = ?'); values.push(d.tpmLimit); }
  if (d.tpdLimit !== undefined) { updates.push('tpd_limit = ?'); values.push(d.tpdLimit); }
  if (updates.length === 0) {
    res.status(400).json({ error: { message: 'No updatable fields supplied', type: 'invalid_request' } });
    return;
  }
  values.push(id, orgId);
  const result = getDb().prepare(`
    UPDATE custom_providers SET ${updates.join(', ')} WHERE id = ? AND org_id = ?
  `).run(...values);
  if (result.changes === 0) {
    res.status(404).json({ error: { message: 'Provider not found', type: 'not_found' } });
    return;
  }
  const row = getDb().prepare(
    "SELECT * FROM custom_providers WHERE id = ?"
  ).get(id) as CustomProviderRow;
  res.json({ provider: rowToProvider(row) });
}));

// DELETE /api/custom-providers/:id — admin+ archives (soft delete).
customProvidersRouter.delete('/:id', handle(async (req, res) => {
  const { userId, orgId } = requireUser(req);
  if (!canPerform(userId, orgId, 'org:manage_members')) {
    res.status(403).json({ error: { message: 'Cannot archive custom providers', type: 'forbidden' } });
    return;
  }
  const id = Number(req.params.id);
  const result = getDb().prepare(
    "UPDATE custom_providers SET archived = 1 WHERE id = ? AND org_id = ?"
  ).run(id, orgId);
  if (result.changes === 0) {
    res.status(404).json({ error: { message: 'Provider not found', type: 'not_found' } });
    return;
  }
  res.json({ ok: true });
}));
