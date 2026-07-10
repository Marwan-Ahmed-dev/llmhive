// Phase 1.7 — Email invitation flow.
//
// Pragmatic implementation: the token + acceptance are stored in
// `org_invitations` but the "send email" step is NOT automatic — the
// dashboard renders the invite URL and the operator shares it (or wires
// SMTP later via a Phase 5+ task). The token is a 32-byte random hex,
// the link expires in 7 days, and an accepted token can't be reused.
//
// POST /api/orgs/:id/invitations   — admin+ creates an invite
// GET  /api/orgs/:id/invitations   — admin+ lists pending invites
// DELETE /api/orgs/:id/invitations/:inviteId — admin+ cancels
// POST /api/invitations/:token/accept — anyone with the token can
//                                        accept (creates the user if
//                                        they don't exist, else adds
//                                        them to the org)

import { describe, it, expect, beforeAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { createUser, createSession, hashPassword } from '../../services/auth.js';

let app: Express;
let ownerToken = '';
let adminToken = '';
let memberToken = '';
let ownerUserId = 0;
let adminUserId = 0;
let orgId = 0;
let otherUserId = 0;

async function call(method: string, path: string, body?: any, token?: string) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Phase 1.7 — Invitations', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();

    // Setup: one org with owner + admin + member.
    const owner = createUser('owner@phase17.test', 'password123');
    const admin = createUser('admin@phase17.test', 'password123');
    const member = createUser('member@phase17.test', 'password123');
    const other = createUser('other@phase17.test', 'password123');
    ownerUserId = owner.userId;
    adminUserId = admin.userId;
    otherUserId = other.userId;
    ownerToken = createSession(ownerUserId);
    adminToken = createSession(adminUserId);
    memberToken = createSession(member.userId);

    const ownerOrgId = (getDb().prepare(
      "SELECT org_id FROM org_members WHERE user_id = ? AND role = 'owner'"
    ).get(ownerUserId) as { org_id: number }).org_id;
    orgId = ownerOrgId;
    for (const [uid, role] of [
      [adminUserId, 'admin'],
      [member.userId, 'member'],
    ] as [number, 'admin' | 'member'][]) {
      getDb().prepare(
        "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, ?)"
      ).run(uid, orgId, role);
    }
  });

  describe('POST /api/orgs/:id/invitations', () => {
    it('admin can create an invite for a new email', async () => {
      const { status, body } = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'invitee@phase17.test', role: 'member' },
        adminToken,
      );
      expect(status).toBe(201);
      expect(body.invitation.email).toBe('invitee@phase17.test');
      expect(body.invitation.role).toBe('member');
      expect(body.invitation.token).toMatch(/^[0-9a-f]{64}$/);
      expect(body.invitation.expiresAt).toBeDefined();
      expect(body.invitation.url).toContain(body.invitation.token);
    });

    it('owner can also create invites', async () => {
      const { status } = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'from-owner@phase17.test', role: 'viewer' },
        ownerToken,
      );
      expect(status).toBe(201);
    });

    it('member (not admin) is rejected with 403', async () => {
      const { status } = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'rejected@phase17.test', role: 'member' },
        memberToken,
      );
      expect(status).toBe(403);
    });

    it('rejects an invalid role', async () => {
      const { status } = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'invalid-role@phase17.test', role: 'superadmin' },
        adminToken,
      );
      expect(status).toBe(400);
    });
  });

  describe('POST /api/invitations/:token/accept', () => {
    it('accepting a valid token adds the new user to the org as the invited role', async () => {
      // Create the invite.
      const create = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'newuser@phase17.test', role: 'admin' },
        adminToken,
      );
      const token = create.body.invitation.token;

      // Accept with a new user (passes email + password; the server creates
      // the user record so they can log in later).
      const accept = await call(
        'POST', `/api/invitations/${token}/accept`,
        { email: 'newuser@phase17.test', password: 'newpass1234' },
      );
      expect(accept.status).toBe(200);
      expect(accept.body.role).toBe('admin');

      // Verify membership was created.
      const newUser = getDb().prepare(
        "SELECT id FROM users WHERE email = ?"
      ).get('newuser@phase17.test') as { id: number };
      const m = getDb().prepare(
        "SELECT role FROM org_members WHERE user_id = ? AND org_id = ?"
      ).get(newUser.id, orgId) as { role: string };
      expect(m.role).toBe('admin');
    });

    it('a token cannot be accepted twice', async () => {
      const create = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'twice@phase17.test', role: 'member' },
        adminToken,
      );
      const token = create.body.invitation.token;
      const first = await call('POST', `/api/invitations/${token}/accept`, {
        email: 'twice@phase17.test', password: 'twicepass1',
      });
      expect(first.status).toBe(200);
      const second = await call('POST', `/api/invitations/${token}/accept`, {
        email: 'twice@phase17.test', password: 'twicepass1',
      });
      expect(second.status).toBe(410); // gone
    });

    it('an invalid token returns 404', async () => {
      const { status } = await call(
        'POST', '/api/invitations/0000000000000000000000000000000000000000000000000000000000000000/accept',
        { email: 'fake@phase17.test', password: 'fakepass1' },
      );
      expect(status).toBe(404);
    });
  });

  describe('DELETE /api/orgs/:id/invitations/:inviteId', () => {
    it('admin can cancel a pending invite', async () => {
      const create = await call(
        'POST', `/api/orgs/${orgId}/invitations`,
        { email: 'cancel-me@phase17.test', role: 'member' },
        adminToken,
      );
      const inviteId = create.body.invitation.id;
      const cancel = await call('DELETE', `/api/orgs/${orgId}/invitations/${inviteId}`, undefined, adminToken);
      expect(cancel.status).toBe(200);

      // The token should no longer be acceptable.
      const token = create.body.invitation.token;
      const accept = await call('POST', `/api/invitations/${token}/accept`, {
        email: 'cancel-me@phase17.test', password: 'cancelpass',
      });
      expect(accept.status).toBe(404);
    });
  });

  describe('GET /api/orgs/:id/invitations (list pending invites)', () => {
    it('admin sees the list of pending invites', async () => {
      // Create two invites for distinct emails.
      await call('POST', `/api/orgs/${orgId}/invitations`,
        { email: 'list-a@phase17.test', role: 'member' }, adminToken);
      await call('POST', `/api/orgs/${orgId}/invitations`,
        { email: 'list-b@phase17.test', role: 'viewer' }, adminToken);

      const { status, body } = await call(
        'GET', `/api/orgs/${orgId}/invitations`, undefined, adminToken,
      );
      expect(status).toBe(200);
      const emails = (body.invitations as Array<{ email: string }>).map((i) => i.email);
      expect(emails).toContain('list-a@phase17.test');
      expect(emails).toContain('list-b@phase17.test');
    });
  });
});
