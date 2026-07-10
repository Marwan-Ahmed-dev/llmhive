// Phase 1.10 — requireAuth must reject sessions whose user has no
// org_members row.
//
// Previously requireAuth would set req.orgId = undefined and call next().
// Every org-scoped query (`WHERE org_id = ?` bound to undefined) silently
// matched zero rows, so the user saw an empty dashboard; org-scoped INSERTs
// failed with a cryptic FOREIGN KEY constraint error. This test creates
// a session whose user has no org_members row, then asserts every gated
// /api/* endpoint rejects with 403 instead of returning empty data or
// crashing on INSERT.

import { describe, it, expect, beforeAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { createUser, createSession } from '../../services/auth.js';
import { hashPassword } from '../../lib/password.js';
import { isGatedApiPath } from '../helpers/auth.js';

let app: Express;
let orphanToken = '';

async function call(method: string, path: string, body?: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) ? { Authorization: `Bearer ${orphanToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('requireAuth rejects org-less sessions (Phase 1.10)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    // Create a user with no org_members row. The simplest way is to insert
    // a user row directly via SQL — createUser always adds the user to a
    // personal org, which would defeat the test.
    const result = getDb().prepare(
      "INSERT INTO users (email, password_hash) VALUES (?, ?)"
    ).run('orphan@example.com', hashPassword('password123'));
    const userId = Number(result.lastInsertRowid);
    orphanToken = createSession(userId);
    // Sanity: the user has no org_members row.
    const om = getDb().prepare(
      "SELECT COUNT(*) AS n FROM org_members WHERE user_id = ?"
    ).get(userId) as { n: number };
    expect(om.n).toBe(0);
  });

  it('GET /api/keys returns 403 for an org-less user', async () => {
    const { status, body } = await call('GET', '/api/keys');
    expect(status).toBe(403);
    expect(body?.error?.message).toMatch(/organization/i);
  });

  it('GET /api/models returns 403 for an org-less user', async () => {
    const { status } = await call('GET', '/api/models');
    expect(status).toBe(403);
  });

  it('POST /api/keys returns 403 (instead of FK constraint crash) for an org-less user', async () => {
    const { status } = await call('POST', '/api/keys', { platform: 'groq', key: 'gsk_orphan' });
    expect(status).toBe(403);
  });
});