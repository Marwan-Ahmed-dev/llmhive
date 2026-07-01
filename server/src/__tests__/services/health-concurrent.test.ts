/**
 * Phase 0.3 — checkAllKeys must run concurrently, not sequentially.
 *
 * Upstream code: `for (const key of keys) { await checkKeyHealth(key.id); }`
 * Each validateKey() call (outbound HTTP) waited for the previous to finish,
 * so N keys took N × avg_latency — dragging out the health-check cycle and
 * creating unnecessary event-loop jitter.
 *
 * New contract:
 *  1. All enabled-key checks are launched concurrently (Promise.allSettled).
 *  2. A single key failure does not abort the remaining checks.
 *  3. The setInterval timer in startHealthChecker() is unref'd so it
 *     does not block process exit.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { checkAllKeys, checkKeyHealth } from '../../services/health.js';
import { encrypt } from '../../lib/crypto.js';
import * as providers from '../../providers/index.js';

const TEST_DB_PATH = `/tmp/llmhive-health-${Date.now()}-${Math.random()}.db`;

function insertKey(platform: string, rawKey: string) {
  // Phase 1.3: encrypt requires an orgId so the HKDF-derived key matches
  // production. Use the seeded personal org id (the migration backfills it
  // to api_keys.org_id as well, so the row is selectable).
  const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
  const { encrypted, iv, authTag } = encrypt(rawKey, orgId);
  const db = getDb();
  db.prepare(
    `INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, label, status, enabled)
     VALUES (?, ?, ?, ?, ?, ?, 'unknown', 1)`
  ).run(orgId, platform, encrypted, iv, authTag, `${platform}-test`);
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

describe('health-checker concurrent execution (Phase 0.3)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(TEST_DB_PATH);
  });

  afterAll(() => {
    const fs = require('fs');
    for (const s of ['', '-shm', '-wal']) { try { fs.unlinkSync(`${TEST_DB_PATH}${s}`); } catch {} }
  });

  beforeEach(() => {
    getDb().prepare('DELETE FROM api_keys').run();
    vi.restoreAllMocks();
  });

  it('checkAllKeys runs all key checks concurrently, not sequentially', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const mockProvider = {
      validateKey: vi.fn().mockImplementation(() => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<boolean>(resolve => {
          // Yield to the event loop — a sequential loop would only ever have 1
          // check in-flight at a time; concurrent execution would have all N.
          setImmediate(() => {
            inFlight--;
            resolve(true);
          });
        });
      }),
    };

    vi.spyOn(providers, 'resolveProvider').mockReturnValue(mockProvider as any);

    insertKey('groq', 'gsk_key_one');
    insertKey('groq', 'gsk_key_two');
    insertKey('groq', 'gsk_key_three');

    await checkAllKeys();

    expect(mockProvider.validateKey).toHaveBeenCalledTimes(3);
    // Sequential execution would give maxInFlight === 1.
    // Concurrent execution gives maxInFlight === 3.
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it('checkAllKeys does not abort when one key check throws', async () => {
    let callCount = 0;
    const mockProvider = {
      validateKey: vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 2) throw new Error('simulated transport error');
        return Promise.resolve(true);
      }),
    };
    vi.spyOn(providers, 'resolveProvider').mockReturnValue(mockProvider as any);

    insertKey('groq', 'gsk_healthy_1');
    insertKey('groq', 'gsk_throw_2');
    insertKey('groq', 'gsk_healthy_3');

    // Must NOT throw — errors are absorbed by Promise.allSettled
    await expect(checkAllKeys()).resolves.toBeUndefined();
    expect(callCount).toBe(3);
  });

  it('checkAllKeys skips disabled keys', async () => {
    const mockProvider = {
      validateKey: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(providers, 'resolveProvider').mockReturnValue(mockProvider as any);

    insertKey('groq', 'gsk_enabled');
    // Disable the second key
    const db = getDb();
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted, iv, authTag } = encrypt('gsk_disabled', orgId);
    db.prepare(
      `INSERT INTO api_keys (org_id, platform, encrypted_key, iv, auth_tag, label, status, enabled)
       VALUES (?, 'groq', ?, ?, ?, 'disabled-key', 'unknown', 0)`
    ).run(orgId, encrypted, iv, authTag);

    await checkAllKeys();

    // Only the enabled key should be checked
    expect(mockProvider.validateKey).toHaveBeenCalledTimes(1);
  });
});
