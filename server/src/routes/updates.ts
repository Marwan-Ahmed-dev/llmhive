import { Router } from 'express';
import type { Request, Response } from 'express';
import { checkForUpdate } from '../services/update-check.js';

export const updatesRouter = Router();

/** Checks GitHub Releases (with tags fallback) for a newer llmhive version. */
updatesRouter.get('/check', async (req: Request, res: Response) => {
  const forceParam = String(req.query.force ?? '').toLowerCase();
  const force = forceParam === '1' || forceParam === 'true';
  const result = await checkForUpdate({ force });
  res.json(result);
});
