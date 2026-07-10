// Phase 1.7 — /api/orgs/:id/invitations and /api/invitations/:token/accept
//
// The "send the email" step is NOT automatic — the create response includes
// the raw token + a URL the dashboard can copy. Wiring SMTP is a Phase 5+
// task; for now the operator shares the link out of band.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { canPerform, isInvitableRole } from '../services/roles.js';
import { createInvite, listInvites, cancelInvite, acceptInvite, InviteError } from '../services/invitations.js';

export const orgInvitationsRouter = Router({ mergeParams: true });
export const invitationsRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

function handleInviteError(err: unknown, res: Response): boolean {
  if (err instanceof InviteError) {
    res.status(err.status).json({ error: { message: err.message, code: err.code } });
    return true;
  }
  return false;
}

const CreateInviteBody = z.object({
  email: z.string().email(),
  role: z.string().refine((r) => isInvitableRole(r), { message: 'role must be admin, member, or viewer' }),
});

// POST /api/orgs/:id/invitations — admin+ creates an invite.
orgInvitationsRouter.post('/', handle(async (req, res) => {
  const orgId = Number(req.params.id);
  if (!Number.isFinite(orgId)) {
    res.status(400).json({ error: { message: 'Invalid org id', type: 'invalid_request' } });
    return;
  }
  if (!req.user || req.orgId === undefined) {
    res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    return;
  }
  if (!canPerform(req.user.userId, orgId, 'org:invite')) {
    res.status(403).json({ error: { message: 'Cannot invite to this org', type: 'forbidden' } });
    return;
  }
  const parsed = CreateInviteBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.message, type: 'invalid_request' } });
    return;
  }
  const invite = createInvite(orgId, parsed.data.email, parsed.data.role, req.user.userId);
  res.status(201).json({
    invitation: {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      token: invite.token,
      expiresAt: new Date(invite.expiresAtMs).toISOString(),
      // The dashboard renders this URL for the operator to share out of
      // band. SMTP is a Phase 5+ task.
      url: `/api/invitations/${invite.token}/accept`,
    },
  });
}));

// GET /api/orgs/:id/invitations — admin+ lists pending invites.
orgInvitationsRouter.get('/', handle(async (req, res) => {
  const orgId = Number(req.params.id);
  if (!req.user || req.orgId === undefined) {
    res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    return;
  }
  if (!canPerform(req.user.userId, orgId, 'org:list_members')) {
    res.status(403).json({ error: { message: 'Cannot list invites', type: 'forbidden' } });
    return;
  }
  const invites = listInvites(orgId);
  res.json({
    invitations: invites.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: new Date(i.expiresAtMs).toISOString(),
      invitedBy: i.invitedByUserId,
    })),
  });
}));

// DELETE /api/orgs/:id/invitations/:inviteId — admin+ cancels an invite.
orgInvitationsRouter.delete('/:inviteId', handle(async (req, res) => {
  const orgId = Number(req.params.id);
  const inviteId = Number(req.params.inviteId);
  if (!req.user || req.orgId === undefined) {
    res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    return;
  }
  if (!canPerform(req.user.userId, orgId, 'org:manage_members')) {
    res.status(403).json({ error: { message: 'Cannot cancel invites', type: 'forbidden' } });
    return;
  }
  try {
    cancelInvite(orgId, inviteId, req.user.userId);
    res.json({ ok: true });
  } catch (err) {
    if (handleInviteError(err, res)) return;
    throw err;
  }
}));

const AcceptBody = z.object({
  email: z.string().email(),
  password: z.string().optional(),
});

// POST /api/invitations/:token/accept — anyone with the token can accept.
invitationsRouter.post('/:token/accept', handle(async (req, res) => {
  const token = String(req.params.token);
  const parsed = AcceptBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: 'Invalid body', type: 'invalid_request' } });
    return;
  }
  try {
    const result = acceptInvite(token, parsed.data.email, parsed.data.password);
    res.json({
      ok: true,
      userId: result.userId,
      orgId: result.orgId,
      role: result.role,
      // Only set when the user was just created — the dashboard can drop
      // them straight into a logged-in session.
      sessionToken: result.sessionToken,
    });
  } catch (err) {
    if (handleInviteError(err, res)) return;
    throw err;
  }
}));
