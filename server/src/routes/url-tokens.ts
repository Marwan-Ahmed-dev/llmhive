import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { createUrlToken, listUrlTokens, revokeUrlToken } from '../services/url-tokens.js';

export const urlTokensRouter = Router();

const createSchema = z.object({
  label: z.string().max(80).optional(),
});

// GET /api/url-tokens — org-scoped list (raw tokens never returned after creation)
urlTokensRouter.get('/', (req: Request, res: Response) => {
  const orgId = req.orgId ?? 1;
  res.json({ tokens: listUrlTokens(orgId) });
});

// POST /api/url-tokens — mint a revocable URL token for /v1/t/:token/*
urlTokensRouter.post('/', (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const orgId = req.orgId ?? 1;
  const created = createUrlToken(orgId, parsed.data.label ?? '');
  res.status(201).json({
    token: created.token,
    urlPrefix: `/v1/t/${created.token}`,
    record: created.record,
  });
});

// DELETE /api/url-tokens/:id — revoke token (org-scoped)
urlTokensRouter.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid token ID' } });
    return;
  }
  const orgId = req.orgId ?? 1;
  const ok = revokeUrlToken(orgId, id);
  if (!ok) {
    res.status(404).json({ error: { message: 'URL token not found' } });
    return;
  }
  res.json({ success: true, id });
});
