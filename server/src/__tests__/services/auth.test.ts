import { describe, it, expect, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { createUser } from '../../services/auth.js';

// R4 (2026-07-29 plan refresh): the first user of a fresh install
// should be added to the default personal org (id 1) that migrations
// create on bootstrap, instead of having a fresh "personal" org
// inserted for every signup. The current behavior spams the orgs
// table with one row per user and confuses the unified-key
// resolution heuristic (setUnifiedRequestOrg picks the org with the
// most keys — but the operator's "real" org is the default one).
//
// For multi-tenant SaaS, the second-and-onward user still gets
// their own personal org (they're not the operator, they get a
// tenant).

describe('createUser (R4: first user reuses default org)', () => {
  beforeEach(() => {
    initDb(':memory:');
  });

  it('first user is added to the default org (id 1), not a fresh one', () => {
    const user = createUser('first@example.com', 'password123');
    const db = getDb();
    const member = db.prepare(
      'SELECT org_id, role FROM org_members WHERE user_id = ?'
    ).get(user.userId) as { org_id: number; role: string };
    expect(member.org_id).toBe(1);
    expect(member.role).toBe('owner');
    // The "personal" org exists exactly once.
    const orgCount = db.prepare('SELECT COUNT(*) AS c FROM organizations').get() as { c: number };
    expect(orgCount.c).toBe(1);
  });

  it('second user gets their own personal org (multi-tenant case)', () => {
    createUser('first@example.com', 'password123');
    const second = createUser('second@example.com', 'password123');
    const db = getDb();
    const member = db.prepare(
      'SELECT org_id, role FROM org_members WHERE user_id = ?'
    ).get(second.userId) as { org_id: number; role: string };
    expect(member.org_id).not.toBe(1);
    expect(member.role).toBe('owner');
    // Two personal orgs now: the default + the new tenant.
    const orgCount = db.prepare('SELECT COUNT(*) AS c FROM organizations').get() as { c: number };
    expect(orgCount.c).toBe(2);
  });

  it('throws { code: "email_taken" } on duplicate email regardless of org state', () => {
    createUser('first@example.com', 'password123');
    expect(() => createUser('first@example.com', 'password123')).toThrowError(
      expect.objectContaining({ code: 'email_taken' })
    );
    // And the org count is still 1 (the failed attempt did not insert).
    const db = getDb();
    const orgCount = db.prepare('SELECT COUNT(*) AS c FROM organizations').get() as { c: number };
    expect(orgCount.c).toBe(1);
  });
});
