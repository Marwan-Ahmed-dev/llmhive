import type { Request, Response, NextFunction } from 'express';
import { Router } from 'express';
import { asyncHandler } from './utils.js';
import { validate } from '../middleware/validate.js';
import * as ApiTokenService from '../services/api-token.js';
import { z } from 'zod';

const router = Router();

// GET /api/api-tokens - list tokens for the authenticated user's default org
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const orgId = req.orgId!; // set by requireAuth middleware
  const tokens = ApiTokenService.listApiTokens(userId, orgId);
  res.json({ tokens });
}));

// POST /api/api-tokens - create a new token
const createApiTokenSchema = z.object({
  label: z.string().min(1).max(100),
  scope: z.string().min(1).max(50),
  expiresInDays: z.number().int().min(1).max(365).optional()
});
router.post('/', asyncHandler(async (req: Request, res: Response) => {
  const { label, scope, expiresInDays } = validate(createApiTokenSchema, req.body);
  const userId = req.user!.userId;
  const orgId = req.orgId!;
  const { token, apiToken } = await ApiTokenService.createApiToken(userId, orgId, label, scope, expiresInDays);
  // Return the plain token only once
  res.status(201).json({ token, apiToken });
}));

// DELETE /api/api-tokens/:id - revoke a token
router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid token ID', type: 'invalid_request_error' } });
    return;
  }
  const userId = req.user!.userId;
  const orgId = req.orgId!;
  const success = ApiTokenService.revokeApiToken(id, userId, orgId);
  if (!success) {
    res.status(404).json({ error: { message: 'Token not found or not authorized', type: 'not_found_error' } });
    return;
  }
  res.status(204).end();
}));

export { router as apiTokensRouter };