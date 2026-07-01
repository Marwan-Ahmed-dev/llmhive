import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { routeRequest } from '../../services/router.js';
import { setRoutingStrategy } from '../../services/router.js';

const TEST_ORG_ID = 1;

describe('Strict model pinning (Phase 3.5)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    setRoutingStrategy('priority');
  });

  beforeEach(() => {
    const db = getDb();
    db.prepare('DELETE FROM api_keys').run();
    db.prepare("DELETE FROM settings WHERE key = 'active_profile_id'").run();
    const models = db.prepare('SELECT id, intelligence_rank FROM models ORDER BY intelligence_rank ASC').all() as any[];
    const update = db.prepare('UPDATE fallback_config SET priority = ? WHERE model_db_id = ?');
    for (let i = 0; i < models.length; i++) {
      update.run(i + 1, models[i].id);
    }
  });

  function insertKey(platform: string, raw: string, enabled = 1) {
    const orgId = (getDb().prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? TEST_ORG_ID;
    const { encrypted, iv, authTag } = encrypt(raw, orgId);
    getDb().prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, ?, 'test', ?, ?, ?, 'healthy', ?)
    `).run(orgId, platform, encrypted, iv, authTag, enabled);
  }

  function pinnedModelId(): number {
    const row = getDb().prepare("SELECT id FROM models WHERE platform = 'groq' AND model_id LIKE '%llama%' LIMIT 1").get() as { id: number } | undefined;
    return row?.id ?? 1;
  }

  it('strictPin=true with a usable pinned model succeeds', () => {
    insertKey('groq', 'gsk-good');
    const result = routeRequest(1000, undefined, pinnedModelId(), false, false, undefined, undefined, true);
    expect(result).toBeDefined();
    expect(result.modelDbId).toBe(pinnedModelId());
  });

  it('strictPin=true with NO usable key for pinned model throws instead of substituting', () => {
    // Disable all groq keys so the pinned model has no usable route
    insertKey('groq', 'gsk-bad', 0);
    expect(() => routeRequest(1000, undefined, pinnedModelId(), false, false, undefined, undefined, true)).toThrow(/Pinned model/);
  });

  it('strictPin=false (default) substitutes to next model when pinned is unavailable', () => {
    // Pin a groq model but disable all groq keys. Add a working google key
    // so the router has somewhere to substitute to.
    insertKey('groq', 'gsk-bad', 0);
    insertKey('google', 'goog-key');
    const result = routeRequest(1000, undefined, pinnedModelId(), false, false, undefined, undefined, false);
    expect(result).toBeDefined();
    // The model should NOT be the pinned (groq) one — substituted to google
    expect(result.modelDbId).not.toBe(pinnedModelId());
    expect(result.platform).toBe('google');
  });
});