// Phase 1.5 — Per-org rate-limit ledger + shared-upstream-key warning.
//
// The rate-limit service previously tracked usage per-(platform, modelId, keyId)
// only. With multi-tenancy, that means:
//   - Org A's 1000-RPM usage on a shared key shows up in Org B's dashboard
//     (privacy leak + confusing analytics)
//   - canMakeRequest returns false for Org B even when Org B's own ledger is
//     empty, because the unscoped count includes Org A's calls
//
// The fix scopes the ledger by org_id and exposes a `getSharedKeyContention`
// helper that surfaces "you're on a shared key and other orgs are using X% of
// the daily cap" as a warning (not a hard block — operators opt in to warnings).
//
// This test seeds two orgs sharing a single groq key, then asserts:
//   1. recordRequest(orgId) writes per-org rows (the COUNT(*) for this key
//      grouped by org_id matches expectations)
//   2. canMakeRequest with orgId A only sees A's usage (B can still proceed)
//   3. canMakeRequest with orgId A returns false once A's per-org RPM is hit
//   4. getSharedKeyContention(platform, keyId, orgA) reports (thisOrg, others)
//      so the dashboard can render "shared with N other orgs, using X%"
//   5. getRateLimitStatus includes a `sharedContention` field when contention
//      exceeds a threshold

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import crypto from 'crypto';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { createUser, createSession } from '../../services/auth.js';
import {
  recordRequest,
  canMakeRequest,
  getRateLimitStatus,
  __resetUsageQueueForTests,
  getSharedKeyContention,
} from '../../services/ratelimit.js';

function orgIdForToken(token: string): number {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessionRow = getDb().prepare(
    "SELECT user_id FROM sessions WHERE token_hash = ?"
  ).get(tokenHash) as { user_id: number };
  const om = getDb().prepare(
    "SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1"
  ).get(sessionRow.user_id) as { org_id: number };
  return om.org_id;
}

function insertKey(orgId: number, platform: string, rawKey: string) {
  const { encrypted, iv, authTag } = encrypt(rawKey, orgId);
  return (getDb().prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, ?, 'shared', ?, ?, ?, 'healthy', 1)
  `).run(orgId, platform, encrypted, iv, authTag).lastInsertRowid) as number;
}

describe('Per-org rate-limit ledger (Phase 1.5)', () => {
  let orgA = 0;
  let orgB = 0;
  let sharedKeyId = 0;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    const userA = createUser('rl-alice@example.com', 'password123');
    const userB = createUser('rl-bob@example.com', 'password123');
    createSession(userA.userId);
    createSession(userB.userId);
    orgA = orgIdForToken(createSession(userA.userId));
    orgB = orgIdForToken(createSession(userB.userId));
    expect(orgA).not.toBe(orgB);

    // Both orgs store their own copy of the same upstream key.
    // (Phase 1.x model: each org's dashboard holds its own encrypted copy
    // of an upstream key, and the upstream sees all calls as one account.
    // The rate-limit ledger MUST scope by org so the dashboards don't
    // show each other's usage.)
    insertKey(orgA, 'groq', 'gsk-shared-1');
    insertKey(orgB, 'groq', 'gsk-shared-1');
    // Pick orgA's key id for the shared key (both rows are the same upstream
    // key, so any of the rows' id is fine for the test).
    sharedKeyId = (getDb().prepare(
      "SELECT id FROM api_keys WHERE org_id = ? AND platform = 'groq' LIMIT 1"
    ).get(orgA) as { id: number }).id;
  });

  beforeEach(() => {
    __resetUsageQueueForTests();
    getDb().prepare('DELETE FROM rate_limit_usage').run();
  });

  it('recordRequest writes per-org rows to rate_limit_usage', async () => {
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgB);
    // Force the async write queue to flush so we can inspect persisted rows.
    const { flushPendingUsageWrites } = await import('../../services/ratelimit.js');
    await flushPendingUsageWrites();

    const aRows = getDb().prepare(
      "SELECT COUNT(*) AS n FROM rate_limit_usage WHERE org_id = ? AND key_id = ? AND kind = 'request'"
    ).get(orgA, sharedKeyId) as { n: number };
    const bRows = getDb().prepare(
      "SELECT COUNT(*) AS n FROM rate_limit_usage WHERE org_id = ? AND key_id = ? AND kind = 'request'"
    ).get(orgB, sharedKeyId) as { n: number };
    expect(aRows.n).toBe(2);
    expect(bRows.n).toBe(1);
  });

  it('canMakeRequest with orgId A only sees A\'s per-org usage', () => {
    const limits = { rpm: 2, rpd: null, tpm: null, tpd: null };

    // Burn through A's quota.
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    expect(canMakeRequest('groq', 'llama-70b', sharedKeyId, orgA, limits)).toBe(false);

    // B has not made any calls — B can still make a request even though the
    // upstream key has been used twice by A.
    expect(canMakeRequest('groq', 'llama-70b', sharedKeyId, orgB, limits)).toBe(true);
  });

  it('getSharedKeyContention reports thisOrg + others usage', () => {
    // A makes 3 calls, B makes 1. The shared key totals 4 calls.
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    recordRequest('groq', 'llama-70b', sharedKeyId, orgB);

    const contentionA = getSharedKeyContention('groq', sharedKeyId, orgA);
    expect(contentionA).not.toBeNull();
    expect(contentionA!.thisOrg).toBe(3);
    expect(contentionA!.others).toBe(1);
    expect(contentionA!.total).toBe(4);

    const contentionB = getSharedKeyContention('groq', sharedKeyId, orgB);
    expect(contentionB!.thisOrg).toBe(1);
    expect(contentionB!.others).toBe(3);
    expect(contentionB!.total).toBe(4);
  });

  it('getRateLimitStatus returns a sharedContention field with warning when others dominate', () => {
    // A makes 1 call, B makes 9 — contention is heavy on B.
    recordRequest('groq', 'llama-70b', sharedKeyId, orgA);
    for (let i = 0; i < 9; i++) recordRequest('groq', 'llama-70b', sharedKeyId, orgB);

    const statusA = getRateLimitStatus(
      'groq', 'llama-70b', sharedKeyId, orgA,
      { rpm: 100, rpd: 100, tpm: null, tpd: null },
    );
    expect(statusA.sharedContention).toBeDefined();
    // A is the small player; the warning should report others=9, thisOrg=1.
    expect(statusA.sharedContention!.others).toBe(9);
    expect(statusA.sharedContention!.thisOrg).toBe(1);
  });

  it('returns null contention for a key that only one org uses', () => {
    recordRequest('cerebras', 'qwen3', sharedKeyId, orgA);
    const c = getSharedKeyContention('cerebras', sharedKeyId, orgA);
    expect(c).toBeNull();
  });
});
