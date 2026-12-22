import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDb } from '../db/index.js';
import { getDegradationStatus, updateDegradationState } from '../services/degradation.js';

export const statusRouter = Router();

/** Unauthenticated liveness probe for Docker / Kubernetes / Fly.io. */
statusRouter.get('/livez', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

/** Unauthenticated readiness probe verifying SQLite readability and reporting
 *  current provider degradation state. */
statusRouter.get('/readyz', (_req: Request, res: Response) => {
  try {
    getDb().prepare('SELECT 1 AS ok').get();
  } catch {
    res.status(503).json({
      status: 'unavailable',
      reason: 'database_unavailable',
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const degradation = updateDegradationState();
  const status = getDegradationStatus();
  res.status(200).json({
    status: status.state === 'degraded' ? 'degraded' : 'ready',
    degradation,
    timestamp: new Date().toISOString(),
  });
});
