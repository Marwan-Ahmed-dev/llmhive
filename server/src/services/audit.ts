// Phase 1.8 — Audit log + 1.9 single-user → default-org migration tool.
//
// Audit log: every privileged action (invite, role change, member removal)
// records an entry with the actor, org, target, before/after state, and
// timestamp. The before/after are JSON-serialized (caller pre-serializes
// for safety; the API doesn't try to interpret them). The log is read-only
// via listAudit; the write side is called by route handlers / services.
//
// Phase 1.9: ensureSingleUserHasOwnerRole() is the migration tool that
// converts a pre-multi-user install (where the bootstrap user had no
// org_members row) into the new model. It is idempotent: if every user
// already has an org_members row, it does nothing.

import { getDb } from '../db/index.js';

// Add new actions by extending this tuple. TypeScript will fail any
// recordAudit call that uses an action outside the union.
export const AUDIT_ACTIONS = [
  'invite.create',
  'invite.cancel',
  'invite.accept',
  'member.add',
  'member.remove',
  'member.role_change',
  'org.create',
  'org.delete',
  'org.rename',
  'key.add',
  'key.remove',
  'key.archive',
  'key.unarchive',
  'auth.login',
  'auth.logout',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  id: number;
  orgId: number;
  userId: number;
  action: AuditAction;
  targetType: string | null;
  targetId: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface RecordAuditInput {
  orgId: number;
  userId: number;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
}

/**
 * Record an audit entry. Wraps the writes in a transaction so a partial
 * failure doesn't leave the log inconsistent. Safe to call from any code
 * path that already holds a DB lock — it uses a fresh transaction.
 */
export function recordAudit(input: RecordAuditInput): void {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO audit_log
        (org_id, user_id, action, target_type, target_id, before_json, after_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.orgId,
      input.userId,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      input.before !== undefined ? JSON.stringify(input.before) : null,
      input.after !== undefined ? JSON.stringify(input.after) : null,
    );
  });
  tx();
}

/**
 * List the audit log for an org, newest first. The `userId` parameter is
 * the CALLER — used for filtering only entries the caller is allowed to
 * see (admin+ can see everything; viewers see only their own actions).
 * For the simplest implementation we return all entries for the org and
 * let the route handler filter for viewer access.
 */
export function listAudit(orgId: number, _userId: number, limit = 200): AuditEntry[] {
  const rows = getDb().prepare(`
    SELECT id, org_id, user_id, action, target_type, target_id,
           before_json, after_json, created_at
      FROM audit_log
     WHERE org_id = ?
     ORDER BY id DESC
     LIMIT ?
  `).all(orgId, limit) as Array<{
    id: number; org_id: number; user_id: number; action: AuditAction;
    target_type: string | null; target_id: string | null;
    before_json: string | null; after_json: string | null; created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    userId: r.user_id,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    before: r.before_json ? JSON.parse(r.before_json) : null,
    after: r.after_json ? JSON.parse(r.after_json) : null,
    createdAt: r.created_at,
  }));
}

/**
 * Phase 1.9 — single-user → default-org migration tool.
 *
 * Pre-Phase-1 installs had a single user with no `org_members` row. The
 * Phase 1.1 migration backfilled rows for existing users, but if a fresh
 * install on top of an older binary ever ends up with a user that has no
 * org_members row (e.g. the bootstrap flow was interrupted), this helper
 * promotes them to owner of the seeded 'personal' org. Idempotent.
 *
 * Safe to call on every server start — does nothing if every user
 * already has at least one membership.
 */
export function ensureSingleUserHasOwnerRole(): void {
  const db = getDb();
  // Find the seeded personal org (or create one if it doesn't exist).
  let orgId: number;
  const personal = db.prepare(
    "SELECT id FROM organizations WHERE name = 'personal' LIMIT 1"
  ).get() as { id: number } | undefined;
  if (personal) {
    orgId = personal.id;
  } else {
    const r = db.prepare("INSERT INTO organizations (name) VALUES ('personal')").run();
    orgId = Number(r.lastInsertRowid);
  }

  // Find users with no org_members row at all and add them as owner.
  const orphans = db.prepare(`
    SELECT u.id FROM users u
     WHERE NOT EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = u.id)
  `).all() as { id: number }[];
  if (orphans.length === 0) return;
  const insert = db.prepare(
    "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, 'owner')"
  );
  const tx = db.transaction((rows: { id: number }[]) => {
    for (const r of rows) insert.run(r.id, orgId);
  });
  tx(orphans);
}
