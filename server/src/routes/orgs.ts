// Phase 1.6 — /api/orgs/* read endpoints.
//
// Write endpoints (invite, change role, remove member) are deferred to
// Phase 1.7 (invitations + member management). This router lands:
//   GET /api/orgs              — list the caller's orgs + their role
//   GET /api/orgs/:id          — org details (caller must be a member)
//   GET /api/orgs/:id/members  — list members of an org (viewer+)
//
// The role hierarchy + canPerform helper lives in services/roles.ts.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/index.js';
import { getUserRole, canPerform, ForbiddenError, type Role } from '../services/roles.js';
import { listAudit } from '../services/audit.js';

export const orgsRouter = Router();

function requireUser(req: Request): { userId: number; orgId: number } {
  // requireAuth middleware has already validated the session and populated
  // req.user + req.orgId. The dashboard's "default" org (req.orgId) is
  // always set by requireAuth since the Phase 1.10 fix.
  if (!req.user || req.orgId === undefined) {
    throw new ForbiddenError('Authentication required');
  }
  return { userId: req.user.userId, orgId: req.orgId };
}

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

// GET /api/orgs — list the caller's orgs with their role on each.
orgsRouter.get('/', handle(async (req, res) => {
  const { userId } = requireUser(req);
  const rows = getDb().prepare(`
    SELECT o.id, o.name, o.created_at, m.role
      FROM organizations o
      JOIN org_members m ON m.org_id = o.id
     WHERE m.user_id = ?
     ORDER BY o.id ASC
  `).all(userId) as { id: number; name: string; created_at: string; role: Role }[];
  res.json({
    orgs: rows.map((o) => ({
      id: o.id,
      name: o.name,
      role: o.role,
      createdAt: o.created_at,
    })),
  });
}));

// GET /api/orgs/:id — org details (caller must be a member).
orgsRouter.get('/:id', handle(async (req, res) => {
  const { userId } = requireUser(req);
  const orgId = Number(req.params.id);
  if (!Number.isFinite(orgId)) {
    res.status(400).json({ error: { message: 'Invalid org id', type: 'invalid_request' } });
    return;
  }
  if (!canPerform(userId, orgId, 'org:read')) {
    res.status(403).json({ error: { message: 'Not a member of this org', type: 'forbidden' } });
    return;
  }
  const row = getDb().prepare(
    'SELECT id, name, created_at FROM organizations WHERE id = ?'
  ).get(orgId) as { id: number; name: string; created_at: string } | undefined;
  if (!row) {
    res.status(404).json({ error: { message: 'Org not found', type: 'not_found' } });
    return;
  }
  const role = getUserRole(userId, orgId);
  res.json({ org: { ...row, role, createdAt: row.created_at } });
}));

// GET /api/orgs/:id/members — list members of an org (viewer+).
orgsRouter.get('/:id/members', handle(async (req, res) => {
  const { userId } = requireUser(req);
  const orgId = Number(req.params.id);
  if (!Number.isFinite(orgId)) {
    res.status(400).json({ error: { message: 'Invalid org id', type: 'invalid_request' } });
    return;
  }
  if (!canPerform(userId, orgId, 'org:list_members')) {
    res.status(403).json({ error: { message: 'Cannot list members of this org', type: 'forbidden' } });
    return;
  }
  const rows = getDb().prepare(`
    SELECT m.user_id, u.email, m.role, m.id
      FROM org_members m
      JOIN users u ON u.id = m.user_id
     WHERE m.org_id = ?
     ORDER BY m.id ASC
  `).all(orgId) as { user_id: number; email: string; role: Role; id: number }[];
  res.json({
    members: rows.map((m) => ({
      id: m.id,
      userId: m.user_id,
      email: m.email,
      role: m.role,
    })),
  });
}));

// GET /api/orgs/:id/audit — admin+ reads the audit log for the org.
orgsRouter.get('/:id/audit', handle(async (req, res) => {
  const { userId } = requireUser(req);
  const orgId = Number(req.params.id);
  if (!Number.isFinite(orgId)) {
    res.status(400).json({ error: { message: 'Invalid org id', type: 'invalid_request' } });
    return;
  }
  // audit read is admin+ — viewer can see members but not what changed
  if (!canPerform(userId, orgId, 'org:manage_members')) {
    res.status(403).json({ error: { message: 'Cannot read audit log', type: 'forbidden' } });
    return;
  }
  const entries = listAudit(orgId, userId);
  res.json({
    entries: entries.map((e) => ({
      id: e.id,
      action: e.action,
      actor: e.userId,
      targetType: e.targetType,
      targetId: e.targetId,
      before: e.before,
      after: e.after,
      createdAt: e.createdAt,
    })),
  });
}));
