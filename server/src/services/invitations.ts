// Phase 1.7 — Org invitations.
//
// Pragmatic implementation: the token is generated and stored (hashed at
// rest) but the "send email" step is NOT automatic — the dashboard renders
// the invite URL and the operator shares it. Wiring SMTP is a Phase 5+ task.
//
// Flow:
//   1. Admin (or owner) calls createInvite(orgId, email, role, invitedBy).
//      Returns the raw token + a /api/invitations/<token>/accept URL.
//   2. The recipient hits /api/invitations/<token>/accept with their email +
//      password. If the email matches a pending invite AND the user doesn't
//      exist yet, we create the user account and link it to the org. If
//      the user already exists, we just add them to the org (no password
//      change — accept is just a membership grant).
//   3. The token can't be reused (accepted_at_ms is set on success).
//   4. Expired tokens (>7 days) are rejected.
//
// Why hash the token at rest: if the DB is exfiltrated, the attacker
// cannot mass-accept invitations. Same pattern as /api/auth/sessions
// (which hashes the session token, Phase 1.2).

import crypto from 'crypto';
import { getDb } from '../db/index.js';
import { createUser, createSession, hashPassword, normalizeEmail } from './auth.js';
import type { Role } from './roles.js';
import { INVITABLE_ROLES, isInvitableRole } from './roles.js';
import { recordAudit } from './audit.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
// (re-exported helpers from auth.js)
void hashPassword;

export interface Invite {
  id: number;
  orgId: number;
  email: string;
  role: Role;
  token: string;
  invitedByUserId: number;
  expiresAtMs: number;
  acceptedAtMs: number | null;
  acceptedByUserId: number | null;
}

export class InviteError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

/** Create a pending invite. Returns the raw token (only the hash is persisted). */
export function createInvite(
  orgId: number,
  email: string,
  role: Role,
  invitedByUserId: number,
  now: number = Date.now(),
): Invite {
  const normalized = normalizeEmail(email);
  if (!isInvitableRole(role)) {
    throw new InviteError(400, 'invalid_role', `role must be one of: ${INVITABLE_ROLES.join(', ')}`);
  }
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAtMs = now + INVITE_TTL_MS;
  const result = getDb().prepare(`
    INSERT INTO org_invitations
      (org_id, email, role, token_hash, invited_by_user_id, expires_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(orgId, normalized, role, sha256(token), invitedByUserId, expiresAtMs);
  // Phase 1.8 — record the invite creation in the audit log.
  recordAudit({
    orgId,
    userId: invitedByUserId,
    action: 'invite.create',
    targetType: 'invitation',
    targetId: normalized,
    after: { role, email: normalized, expiresAtMs },
  });
  return {
    id: Number(result.lastInsertRowid),
    orgId,
    email: normalized,
    role,
    token,
    invitedByUserId,
    expiresAtMs,
    acceptedAtMs: null,
    acceptedByUserId: null,
  };
}

export function listInvites(orgId: number): Invite[] {
  const rows = getDb().prepare(`
    SELECT id, org_id, email, role, token_hash, invited_by_user_id,
           expires_at_ms, accepted_at_ms, accepted_by_user_id
      FROM org_invitations
     WHERE org_id = ? AND accepted_at_ms IS NULL AND expires_at_ms > ?
     ORDER BY id DESC
  `).all(orgId, Date.now()) as Array<{
    id: number; org_id: number; email: string; role: Role;
    token_hash: string; invited_by_user_id: number;
    expires_at_ms: number; accepted_at_ms: number | null;
    accepted_by_user_id: number | null;
  }>;
  // We never return the token_hash; clients only have the raw token until
  // they consume it. The list endpoint doesn't need the token at all.
  return rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    email: r.email,
    role: r.role,
    token: '', // not exposed in list view
    invitedByUserId: r.invited_by_user_id,
    expiresAtMs: r.expires_at_ms,
    acceptedAtMs: r.accepted_at_ms,
    acceptedByUserId: r.accepted_by_user_id,
  }));
}

export function cancelInvite(orgId: number, inviteId: number, cancelledByUserId?: number): void {
  // Read first so we can capture the before-state for the audit log.
  const before = getDb().prepare(
    "SELECT email, role FROM org_invitations WHERE id = ? AND org_id = ?"
  ).get(inviteId, orgId) as { email: string; role: Role } | undefined;
  const result = getDb().prepare(
    "DELETE FROM org_invitations WHERE id = ? AND org_id = ?"
  ).run(inviteId, orgId);
  if (result.changes === 0) {
    throw new InviteError(404, 'not_found', 'Invitation not found');
  }
  if (cancelledByUserId !== undefined && before) {
    recordAudit({
      orgId,
      userId: cancelledByUserId,
      action: 'invite.cancel',
      targetType: 'invitation',
      targetId: String(inviteId),
      before,
    });
  }
}

export interface AcceptResult {
  userId: number;
  orgId: number;
  role: Role;
  /** Newly issued dashboard session token, only when the user was just created. */
  sessionToken?: string;
}

/**
 * Accept an invite token. If the invite's email does not match a user yet,
 * we create the user with the supplied password and link them. If a user
 * with that email already exists, we just add them to the org (and return
 * no session token — the existing user logs in normally).
 */
export function acceptInvite(
  token: string,
  email: string,
  password: string | undefined,
  now: number = Date.now(),
): AcceptResult {
  const tokenHash = sha256(token);
  const row = getDb().prepare(`
    SELECT id, org_id, email, role, expires_at_ms, accepted_at_ms
      FROM org_invitations
     WHERE token_hash = ?
  `).get(tokenHash) as {
    id: number; org_id: number; email: string; role: Role;
    expires_at_ms: number; accepted_at_ms: number | null;
  } | undefined;
  if (!row) throw new InviteError(404, 'not_found', 'Invitation not found');
  if (row.accepted_at_ms !== null) throw new InviteError(410, 'gone', 'Invitation already accepted');
  if (row.expires_at_ms < now) throw new InviteError(410, 'gone', 'Invitation expired');

  const normalized = normalizeEmail(email);
  if (normalized !== row.email) {
    throw new InviteError(400, 'email_mismatch', 'Email does not match the invitation');
  }

  // Find or create the user.
  const existing = getDb().prepare(
    "SELECT id FROM users WHERE email = ?"
  ).get(normalized) as { id: number } | undefined;
  let userId: number;
  let sessionToken: string | undefined;
  if (existing) {
    userId = existing.id;
  } else {
    if (!password || password.length < 8) {
      throw new InviteError(400, 'password_required', 'Password is required (min 8 chars) for new accounts');
    }
    const u = createUser(normalized, password);
    userId = u.userId;
    sessionToken = createSession(userId);
  }

  // Idempotency: if the user is already a member, return the existing role.
  const existingMember = getDb().prepare(
    "SELECT role FROM org_members WHERE user_id = ? AND org_id = ?"
  ).get(userId, row.org_id) as { role: Role } | undefined;
  if (!existingMember) {
    getDb().prepare(
      "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, ?)"
    ).run(userId, row.org_id, row.role);
  }

  // Mark the invite accepted.
  getDb().prepare(
    "UPDATE org_invitations SET accepted_at_ms = ?, accepted_by_user_id = ? WHERE id = ?"
  ).run(now, userId, row.id);

  // Phase 1.8 — record the accept in the audit log. If the user already
  // existed (no sessionToken issued), this is purely a membership grant;
  // either way, the before-state is the absent membership and the
  // after-state is the membership row we just wrote.
  recordAudit({
    orgId: row.org_id,
    userId,
    action: 'invite.accept',
    targetType: 'invitation',
    targetId: String(row.id),
    before: existingMember ? { role: existingMember.role } : null,
    after: { role: row.role, userId, email: normalized },
  });

  return {
    userId,
    orgId: row.org_id,
    role: existingMember?.role ?? row.role,
    sessionToken,
  };
}

// helper used by the test
export { hashPassword };
