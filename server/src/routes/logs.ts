import { Router } from 'express';
import type { Request, Response } from 'express';
import { queryServerLogs, type LogLevel } from '../lib/server-logs.js';

export const logsRouter = Router();

// GET /api/logs?level=&search=&sinceId=&limit=
logsRouter.get('/', (req: Request, res: Response) => {
  const rawLevel = String(req.query.level ?? '').toLowerCase();
  const level: LogLevel | undefined =
    rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const sinceId = req.query.sinceId !== undefined ? parseInt(String(req.query.sinceId), 10) : undefined;
  const limit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : 100;

  const entries = queryServerLogs({
    level,
    search,
    sinceId: sinceId && !isNaN(sinceId) ? sinceId : undefined,
    limit: !isNaN(limit) ? limit : 100,
  });
  res.json({ entries, count: entries.length });
});
