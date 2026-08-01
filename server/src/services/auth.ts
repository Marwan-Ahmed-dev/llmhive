import crypto from 'crypto';
import { getDb } from '../db/index.js';
import { hashPassword, verifyPassword } from '../lib/password.js';

// Re-export password helpers so other services (e.g. invitations) can
// import them from a single place.
export { hashPassword, verifyPassword };

// Dashboard authentication: email + password accounts with opaque session
// tokens. Distinct from the unified API key, which authenticates the /v1 proxy
// for apps — this gates the /api/* admin surface for the human operator (#35).

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface SessionUser {
  userId: number;
  email: string;
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function userCount(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  return row.c;
}

/**
 * Create a user. Throws { code: 'email_taken' } if the email already exists.
 *
 * R4 (2026-07-29 plan refresh): the very first user of a fresh
 * install reuses the default personal org that migrations create on
 * bootstrap (id 1), instead of inserting a fresh "personal" row
 * every signup. This keeps a single-user self-host to one org row
 * (matching what the operator's UI shows), and the second-and-onward
 * users in a multi-tenant install still get their own personal
 * org — they're a new tenant, not the operator.
 */
export function createUser(email: string, password: string): SessionUser {
  const db = getDb();
  const normalized = normalizeEmail(email);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalized);
  if (existing) {
    const err = new Error('An account with that email already exists') as any;
    err.code = 'email_taken';
    throw err;
  }
  // Snapshot the user count BEFORE we insert — the first user is
  // "no users exist yet", not "this user exists".
  const isFirstUser = userCount() === 0;
  const result = db.prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)')
    .run(normalized, hashPassword(password));
  const userId = Number(result.lastInsertRowid);
  // Reuse the default personal org (id 1) for the very first user;
  // create a fresh personal org for every subsequent signup.
  let orgId: number;
  if (isFirstUser) {
    // The default personal org was created by migrations on bootstrap.
    // Look it up rather than assuming id=1 in case a future migration
    // changes the seed.
    const def = db
      .prepare("SELECT id FROM organizations WHERE name = 'personal' ORDER BY id ASC LIMIT 1")
      .get() as { id: number } | undefined;
    if (def) {
      orgId = def.id;
    } else {
      const orgResult = db
        .prepare("INSERT INTO organizations (name) VALUES ('personal')")
        .run();
      orgId = Number(orgResult.lastInsertRowid);
    }
  } else {
    const orgResult = db
      .prepare("INSERT INTO organizations (name) VALUES ('personal')")
      .run();
    orgId = Number(orgResult.lastInsertRowid);
  }
  db.prepare('INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, ?)')
    .run(userId, orgId, 'owner');
  return { userId, email: normalized };
}

/** Verify credentials. Returns the user on success, null on failure. */
export function verifyCredentials(email: string, password: string): SessionUser | null {
  const db = getDb();
  const row = db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
    .get(normalizeEmail(email)) as { id: number; email: string; password_hash: string } | undefined;
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return { userId: row.id, email: row.email };
}

/** Mint a session and return the raw token (only the hash is persisted). */
export function createSession(userId: number): string {
  const token = crypto.randomBytes(32).toString('hex');
  getDb().prepare('INSERT INTO sessions (token_hash, user_id, expires_at_ms) VALUES (?, ?, ?)')
    .run(sha256(token), userId, Date.now() + SESSION_TTL_MS);
  return token;
}

/** Resolve a session token to its user, or null if missing/expired. */
export function validateSession(token: string | undefined | null): SessionUser | null {
  if (!token) return null;
  const db = getDb();
  const row = db.prepare(`
    SELECT s.user_id, s.expires_at_ms, u.email
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(sha256(token)) as { user_id: number; expires_at_ms: number; email: string } | undefined;
  if (!row) return null;
  if (row.expires_at_ms < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    return null;
  }
  return { userId: row.user_id, email: row.email };
}

export function deleteSession(token: string | undefined | null): void {
  if (!token) return;
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}
