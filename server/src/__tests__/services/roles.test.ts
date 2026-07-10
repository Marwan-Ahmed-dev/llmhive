// Phase 1.6 — Role-based authorization.
//
// The org_members table already has a 'role' column with a CHECK constraint
// (owner/admin/member/viewer) from the Phase 1.1 schema. This test exercises
// the role helpers + the new /api/orgs/* read endpoints.
//
// Authorization model (smallest viable):
//   owner   — can do anything in the org
//   admin   — can invite/remove members, change roles, manage keys
//   member  — can manage their own keys + view analytics
//   viewer  — read-only
//
// Write paths (PUT/DELETE on /api/orgs/:id/members/:userId) are deferred to
// Phase 1.7 (invitations + member management). This phase lands the
// permission helpers and the read endpoints so the dashboard can render
// "your role is X" and the future member-management UI has the data it
// needs.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { createUser, createSession } from '../../services/auth.js';
import {
  getUserRole,
  canPerform,
  ORG_ROLE_RANK,
  ROLES,
} from '../../services/roles.js';

let app: Express;
let ownerToken = '';
let adminToken = '';
let memberToken = '';
let viewerToken = '';
let otherToken = '';
let ownerUserId = 0;
let adminUserId = 0;
let memberUserId = 0;
let viewerUserId = 0;
let otherUserId = 0;
let orgId = 0;

async function call(method: string, path: string, token?: string) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Phase 1.6 — Roles', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();

    // Seed: one shared org with one of each role + an outsider.
    const owner = createUser('owner@phase16.test', 'password123');
    const admin = createUser('admin@phase16.test', 'password123');
    const member = createUser('member@phase16.test', 'password123');
    const viewer = createUser('viewer@phase16.test', 'password123');
    const other = createUser('other@phase16.test', 'password123');
    ownerUserId = owner.userId;
    adminUserId = admin.userId;
    memberUserId = member.userId;
    viewerUserId = viewer.userId;
    otherUserId = other.userId;
    ownerToken = createSession(ownerUserId);
    adminToken = createSession(adminUserId);
    memberToken = createSession(memberUserId);
    viewerToken = createSession(viewerUserId);
    otherToken = createSession(otherUserId);

    // Move admin/member/viewer into the OWNER's org (not their auto-personal orgs).
    const ownerOrgId = (getDb().prepare(
      "SELECT org_id FROM org_members WHERE user_id = ? AND role = 'owner'"
    ).get(ownerUserId) as { org_id: number }).org_id;
    orgId = ownerOrgId;
    for (const [uid, role] of [
      [adminUserId, 'admin'],
      [memberUserId, 'member'],
      [viewerUserId, 'viewer'],
    ] as [number, 'admin' | 'member' | 'viewer'][]) {
      getDb().prepare(
        "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, ?)"
      ).run(uid, orgId, role);
    }
  });

  beforeEach(() => {
    // no per-test state; tests are order-independent
  });

  describe('role constants and helpers', () => {
    it('declares the four roles with the right rank ordering', () => {
      expect(ROLES).toEqual(['viewer', 'member', 'admin', 'owner']);
      expect(ORG_ROLE_RANK.viewer).toBeLessThan(ORG_ROLE_RANK.member);
      expect(ORG_ROLE_RANK.member).toBeLessThan(ORG_ROLE_RANK.admin);
      expect(ORG_ROLE_RANK.admin).toBeLessThan(ORG_ROLE_RANK.owner);
    });

    it('getUserRole returns the role of a user in an org', () => {
      expect(getUserRole(ownerUserId, orgId)).toBe('owner');
      expect(getUserRole(adminUserId, orgId)).toBe('admin');
      expect(getUserRole(memberUserId, orgId)).toBe('member');
      expect(getUserRole(viewerUserId, orgId)).toBe('viewer');
      // outsider (no org_members row for the shared org)
      expect(getUserRole(otherUserId, orgId)).toBeNull();
    });
  });

  describe('canPerform (role-gated action check)', () => {
    it('owner can perform every action', () => {
      expect(canPerform(ownerUserId, orgId, 'org:read')).toBe(true);
      expect(canPerform(ownerUserId, orgId, 'org:invite')).toBe(true);
      expect(canPerform(ownerUserId, orgId, 'org:manage_members')).toBe(true);
      expect(canPerform(ownerUserId, orgId, 'org:delete')).toBe(true);
    });

    it('admin can manage members but cannot delete the org', () => {
      expect(canPerform(adminUserId, orgId, 'org:invite')).toBe(true);
      expect(canPerform(adminUserId, orgId, 'org:manage_members')).toBe(true);
      expect(canPerform(adminUserId, orgId, 'org:delete')).toBe(false);
    });

    it('member can view the org but cannot manage members', () => {
      expect(canPerform(memberUserId, orgId, 'org:read')).toBe(true);
      expect(canPerform(memberUserId, orgId, 'org:invite')).toBe(false);
      expect(canPerform(memberUserId, orgId, 'org:manage_members')).toBe(false);
    });

    it('viewer is read-only', () => {
      expect(canPerform(viewerUserId, orgId, 'org:read')).toBe(true);
      expect(canPerform(viewerUserId, orgId, 'org:invite')).toBe(false);
      expect(canPerform(viewerUserId, orgId, 'org:manage_members')).toBe(false);
      expect(canPerform(viewerUserId, orgId, 'org:delete')).toBe(false);
    });

    it('outsider (no membership) is denied every action', () => {
      expect(canPerform(otherUserId, orgId, 'org:read')).toBe(false);
      expect(canPerform(otherUserId, orgId, 'org:invite')).toBe(false);
    });
  });

  describe('GET /api/orgs (list the user\'s orgs)', () => {
    it('returns the user\'s own orgs with their role', async () => {
      const { status, body } = await call('GET', '/api/orgs', ownerToken);
      expect(status).toBe(200);
      const orgs = body.orgs as Array<{ id: number; name: string; role: string }>;
      const shared = orgs.find((o) => o.id === orgId);
      expect(shared).toBeDefined();
      expect(shared!.role).toBe('owner');
    });

    it('admin sees the same org with role=admin', async () => {
      const { body } = await call('GET', '/api/orgs', adminToken);
      const orgs = body.orgs as Array<{ id: number; role: string }>;
      const shared = orgs.find((o) => o.id === orgId);
      expect(shared!.role).toBe('admin');
    });

    it('rejects unauthenticated requests with 401', async () => {
      const { status } = await call('GET', '/api/orgs');
      expect(status).toBe(401);
    });
  });

  describe('GET /api/orgs/:id/members (list members of an org)', () => {
    it('admin can list members', async () => {
      const { status, body } = await call(
        'GET', `/api/orgs/${orgId}/members`, adminToken,
      );
      expect(status).toBe(200);
      const members = body.members as Array<{ userId: number; email: string; role: string }>;
      expect(members.find((m) => m.userId === ownerUserId)?.role).toBe('owner');
      expect(members.find((m) => m.userId === adminUserId)?.role).toBe('admin');
      expect(members.find((m) => m.userId === memberUserId)?.role).toBe('member');
      expect(members.find((m) => m.userId === viewerUserId)?.role).toBe('viewer');
    });

    it('viewer can also list members (it is a read endpoint)', async () => {
      const { status, body } = await call(
        'GET', `/api/orgs/${orgId}/members`, viewerToken,
      );
      expect(status).toBe(200);
      expect(body.members).toBeDefined();
    });

    it('outsider (not a member of this org) is denied with 403', async () => {
      // `other` is in their own personal org, not the shared one.
      const { status } = await call(
        'GET', `/api/orgs/${orgId}/members`, otherToken,
      );
      expect(status).toBe(403);
    });
  });
});
