// Phase 1.6 — Role-based authorization.
//
// The org_members table already has a 'role' column with a CHECK constraint
// (owner/admin/member/viewer) from the Phase 1.1 schema. This module
// centralizes the role hierarchy + the action gate so route handlers and
// middleware can do `canPerform(userId, orgId, 'org:invite')` instead of
// open-coding the role string every time.
//
// Role ordering (lowest to highest): viewer < member < admin < owner
// Every action has a minimum required role. canPerform is a strict check:
// a viewer is NOT implicitly a member, even though the order suggests it.
// (No role hierarchy is "implicit promotion" — we always require an
// explicit membership row.)

import { getDb } from '../db/index.js';

export const ROLES = ['viewer', 'member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

// Numeric rank — higher = more privileged. Used for "at least" comparisons
// via rank[min] <= rank[actual].
export const ORG_ROLE_RANK: Record<Role, number> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

// Every gated action in the system. Each action has a minimum role required
// to perform it. Add new actions here (and the route handler that gates on
// them) — keeping the table in one place is the whole point of this module.
export type OrgAction =
  // Read paths
  | 'org:read'
  | 'org:list_members'
  // Write paths (Phase 1.7 wires the actual handlers)
  | 'org:invite'
  | 'org:manage_members'
  | 'org:change_owner'
  | 'org:delete';

const ACTION_MIN_ROLE: Record<OrgAction, Role> = {
  'org:read': 'viewer',
  'org:list_members': 'viewer',
  'org:invite': 'admin',
  'org:manage_members': 'admin',
  'org:change_owner': 'owner',
  'org:delete': 'owner',
};

/** Roles that an admin/owner can INVITE into an org. 'owner' is reserved —
 *  transferring ownership is a separate (Phase 1.7+future) flow. */
export const INVITABLE_ROLES: Role[] = ['admin', 'member', 'viewer'];
export function isInvitableRole(role: string): role is Role {
  return (INVITABLE_ROLES as string[]).includes(role);
}

/** Returns the role of (userId, orgId) or null if not a member. */
export function getUserRole(userId: number, orgId: number): Role | null {
  const row = getDb().prepare(
    "SELECT role FROM org_members WHERE user_id = ? AND org_id = ?"
  ).get(userId, orgId) as { role: Role } | undefined;
  return row?.role ?? null;
}

/**
 * Can the given user perform `action` in `orgId`?
 * Returns false for non-members. Returns true iff the user's role is at
 * least ACTION_MIN_ROLE[action].
 */
export function canPerform(
  userId: number,
  orgId: number,
  action: OrgAction,
): boolean {
  const role = getUserRole(userId, orgId);
  if (role === null) return false;
  return ORG_ROLE_RANK[role] >= ORG_ROLE_RANK[ACTION_MIN_ROLE[action]];
}

/**
 * Throw a 403-style error if the user cannot perform the action. Use in
 * route handlers before doing the work — keeps the gate declarative.
 */
export class ForbiddenError extends Error {
  status = 403;
  constructor(message: string) { super(message); }
}
export function assertCanPerform(
  userId: number,
  orgId: number,
  action: OrgAction,
): void {
  if (!canPerform(userId, orgId, action)) {
    throw new ForbiddenError(`Forbidden: missing ${action} permission`);
  }
}
