// Phase 1.8 — Audit log.
//
// The audit log records every privileged action (invite, role change, member
// removal) with the actor, org, target, before/after state, and a timestamp.
// Read endpoint is admin+; the write side is wired into the route handlers
// that perform privileged actions.
//
// Phase 1.8 also covers Phase 1.9 (single-user → default-org migration tool)
// by exposing a CLI-friendly helper `ensureSingleUserHasOwnerRole` that an
// operator can call from a script to convert a pre-multi-user install.

import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { createUser, hashPassword } from '../../services/auth.js';
import {
  recordAudit,
  listAudit,
  AuditAction,
  ensureSingleUserHasOwnerRole,
} from '../../services/audit.js';
import { createInvite, acceptInvite } from '../../services/invitations.js';

describe('Phase 1.8 — Audit log + 1.9 migration tool', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  describe('recordAudit + listAudit', () => {
    it('records a privileged action with before/after JSON', () => {
      const user = createUser('audit@phase18.test', 'password123');
      const orgRow = getDb().prepare(
        "SELECT org_id FROM org_members WHERE user_id = ?"
      ).get(user.userId) as { org_id: number };
      const orgId = orgRow.org_id;

      recordAudit({
        orgId,
        userId: user.userId,
        action: 'invite.create' as AuditAction,
        targetType: 'invitation',
        targetId: 'invitee@example.com',
        before: null,
        after: { role: 'member', email: 'invitee@example.com' },
      });

      const entries = listAudit(orgId, user.userId);
      const found = entries.find(
        (e) => e.action === 'invite.create' && e.targetId === 'invitee@example.com',
      );
      expect(found).toBeDefined();
      expect(found!.after).toEqual({ role: 'member', email: 'invitee@example.com' });
      expect(found!.before).toBeNull();
    });

    it('captures before+after for role changes (used for diff display)', () => {
      const user = createUser('audit2@phase18.test', 'password123');
      const orgRow = getDb().prepare(
        "SELECT org_id FROM org_members WHERE user_id = ?"
      ).get(user.userId) as { org_id: number };
      const orgId = orgRow.org_id;

      recordAudit({
        orgId,
        userId: user.userId,
        action: 'member.role_change' as AuditAction,
        targetType: 'org_member',
        targetId: '42',
        before: { role: 'member' },
        after: { role: 'admin' },
      });
      const entries = listAudit(orgId, user.userId);
      const change = entries.find((e) => e.action === 'member.role_change');
      expect(change).toBeDefined();
      expect(change!.before).toEqual({ role: 'member' });
      expect(change!.after).toEqual({ role: 'admin' });
    });
  });

  describe('invite flow auto-records to the audit log', () => {
    it('createInvite + acceptInvite both leave audit entries', () => {
      const user = createUser('audit3@phase18.test', 'password123');
      const orgId = (getDb().prepare(
        "SELECT org_id FROM org_members WHERE user_id = ?"
      ).get(user.userId) as { org_id: number }).org_id;

      const invite = createInvite(orgId, 'auto-audited@phase18.test', 'member', user.userId);
      acceptInvite(invite.token, 'auto-audited@phase18.test', 'auditpass1');

      const entries = listAudit(orgId, user.userId);
      const actions = entries.map((e) => e.action);
      expect(actions).toContain('invite.create');
      expect(actions).toContain('invite.accept');
    });
  });

  describe('Phase 1.9 — single-user → default-org migration tool', () => {
    it('ensureSingleUserHasOwnerRole is a no-op when a default owner already exists', () => {
      // The setup above created several users. Calling the migration should
      // not throw and should leave existing data alone.
      const before = (getDb().prepare(
        "SELECT COUNT(*) AS c FROM org_members WHERE role = 'owner'"
      ).get() as { c: number }).c;
      ensureSingleUserHasOwnerRole();
      const after = (getDb().prepare(
        "SELECT COUNT(*) AS c FROM org_members WHERE role = 'owner'"
      ).get() as { c: number }).c;
      expect(after).toBe(before);
    });

    it('promotes a user with no membership into the personal org as owner', () => {
      // Insert a user with NO org_members row.
      const result = getDb().prepare(
        "INSERT INTO users (email, password_hash) VALUES (?, ?)"
      ).run('orphan@phase19.test', hashPassword('orphanpass1'));
      const userId = Number(result.lastInsertRowid);
      ensureSingleUserHasOwnerRole();
      const m = getDb().prepare(
        "SELECT role FROM org_members WHERE user_id = ?"
      ).get(userId) as { role: string } | undefined;
      expect(m?.role).toBe('owner');
    });
  });
});
