import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  clearResponseCache,
  getResponseCacheConfig,
  getResponseCacheStats,
  setResponseCacheConfig,
} from '../services/response-cache.js';

export const cacheRouter = Router();

cacheRouter.get('/stats', (req: Request, res: Response) => {
  res.json(getResponseCacheStats(req.orgId ?? 1));
});

cacheRouter.delete('/', (req: Request, res: Response) => {
  const cleared = clearResponseCache(req.orgId ?? 1);
  res.json({ success: true, cleared });
});

export const cacheSettingsRouter = Router();

const cachePatchSchema = z.object({
  enabled: z.boolean().optional(),
  ttlSeconds: z.number().int().min(10).max(604800).optional(),
  maxEntries: z.number().int().min(10).max(50000).optional(),
});

cacheSettingsRouter.get('/', (req: Request, res: Response) => {
  res.json(getResponseCacheConfig(req.orgId ?? 1));
});

cacheSettingsRouter.put('/', (req: Request, res: Response) => {
  const parsed = cachePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  res.json(setResponseCacheConfig(req.orgId ?? 1, parsed.data));
});
