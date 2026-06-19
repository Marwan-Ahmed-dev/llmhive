import type { Request, Response, NextFunction } from 'express';
import { validateSession } from '../services/auth.js';
import { getDb } from '../db/index.js';

// Gate the /api/* admin surface behind a dashboard session (#35, item #2).
// The token is the opaque session token issued by /api/auth/login|setup, sent
// as `Authorization: Bearer <token>`. The /v1 proxy is NOT gated by this — it
// keeps its own unified-API-key auth for app clients.
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '')
    ?? (req.headers['x-dashboard-token'] as string | undefined);
  const session = validateSession(token);
  if (!session) {
    res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    return;
  }
  // Resolve default organization (personal org) for the user
  const db = getDb();
  const orgRow = db.prepare('SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1').get(session.userId) as { org_id: number } | undefined;
  const orgId = orgRow?.org_id;
  (req as Request & { user?: typeof session; orgId?: number }).user = session;
  (req as Request & { orgId?: number }).orgId = orgId;
  next();
}
