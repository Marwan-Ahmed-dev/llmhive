// Phase 2.1-2.3 — custom_providers rate-limit composition tests.
//
// Verifies the tighter-of-two contract: when a key is linked to a
// custom_provider, the effective rate limit for each field is the MIN
// of (model limit, provider limit). A null on either side means "no
// limit on that side" so the other side wins. Keys not linked to a
// custom_provider fall through to model-only limits (unchanged
// behavior).

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  getProviderLimitsForKey,
  composeLimits,
  type CustomProviderLimits,
} from '../../services/custom-provider-limits.js';

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  initDb(':memory:');
});

beforeEach(() => {
  getDb().prepare('DELETE FROM custom_providers').run();
  getDb().prepare('DELETE FROM api_keys').run();
});

describe('Phase 2.1-2.3 — custom_providers rate-limit composition', () => {
  it('returns null when the key is not linked to a custom_provider', () => {
    const db = getDb();
    const { encrypted, iv, authTag } = encrypt('test', 1);
    const { lastInsertRowid: keyId } = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (1, 'custom', 'standalone', ?, ?, ?, 'healthy', 1)
    `).run(encrypted, iv, authTag);
    expect(getProviderLimitsForKey(Number(keyId))).toBeNull();
  });

  it('returns the provider limits when the key is linked', () => {
    const db = getDb();
    const cpId = db.prepare(`
      INSERT INTO custom_providers (org_id, slug, display_name, base_url, max_parallel, rpm_limit, rpd_limit, tpm_limit, tpd_limit)
      VALUES (1, 'my-proxy', 'My Proxy', 'https://example.com', 4, 60, 1000, 100000, 2000000)
    `).run().lastInsertRowid;
    const { encrypted, iv, authTag } = encrypt('test', 1);
    const keyId = Number(db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, custom_provider_id)
      VALUES (1, 'custom', 'linked', ?, ?, ?, 'healthy', 1, ?)
    `).run(encrypted, iv, authTag, cpId).lastInsertRowid);

    const limits = getProviderLimitsForKey(keyId);
    expect(limits).toEqual({
      customProviderId: Number(cpId),
      maxParallel: 4,
      rpm: 60,
      rpd: 1000,
      tpm: 100000,
      tpd: 2000000,
    });
  });

  it('skips archived providers', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO custom_providers (org_id, slug, display_name, base_url, rpm_limit, archived)
      VALUES (1, 'archived', 'Archived', 'https://example.com', 60, 1)
    `).run();
    const cpId = db.prepare(`SELECT id FROM custom_providers WHERE slug = 'archived'`).get() as { id: number };
    const { encrypted, iv, authTag } = encrypt('test', 1);
    const keyId = Number(db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, custom_provider_id)
      VALUES (1, 'custom', 'linked-archived', ?, ?, ?, 'healthy', 1, ?)
    `).run(encrypted, iv, authTag, cpId.id).lastInsertRowid);
    expect(getProviderLimitsForKey(keyId)).toBeNull();
  });

  describe('composeLimits — tighter-of-two contract', () => {
    it('passes through model limits when no provider is linked', () => {
      const model = { rpm: 100, rpd: 1000, tpm: 50000, tpd: 1000000 };
      expect(composeLimits(model, null)).toEqual(model);
    });

    it('returns provider limits when model has null on every field', () => {
      const model = { rpm: null, rpd: null, tpm: null, tpd: null };
      const provider: CustomProviderLimits = {
        customProviderId: 1, maxParallel: 4,
        rpm: 60, rpd: 1000, tpm: 100000, tpd: 2000000,
      };
      expect(composeLimits(model, provider)).toEqual({
        rpm: 60, rpd: 1000, tpm: 100000, tpd: 2000000,
      });
    });

    it('returns model limits when provider has null on every field', () => {
      const model = { rpm: 100, rpd: 1000, tpm: 50000, tpd: 1000000 };
      const provider: CustomProviderLimits = {
        customProviderId: 1, maxParallel: null,
        rpm: null, rpd: null, tpm: null, tpd: null,
      };
      expect(composeLimits(model, provider)).toEqual(model);
    });

    it('takes the MIN per field (tighter wins)', () => {
      const model = { rpm: 100, rpd: 1000, tpm: 50000, tpd: 1000000 };
      const provider: CustomProviderLimits = {
        customProviderId: 1, maxParallel: 4,
        rpm: 60, rpd: 2000, tpm: 100000, tpd: 500000,
      };
      // rpm: 60 < 100 → 60 (provider wins)
      // rpd: 1000 < 2000 → 1000 (model wins)
      // tpm: 50000 < 100000 → 50000 (model wins)
      // tpd: 500000 < 1000000 → 500000 (provider wins)
      expect(composeLimits(model, provider)).toEqual({
        rpm: 60, rpd: 1000, tpm: 50000, tpd: 500000,
      });
    });

    it('treats null on one side as "no limit" — the other side wins', () => {
      const model = { rpm: null, rpd: 1000, tpm: null, tpd: 1000000 };
      const provider: CustomProviderLimits = {
        customProviderId: 1, maxParallel: 4,
        rpm: 60, rpd: null, tpm: 100000, tpd: null,
      };
      expect(composeLimits(model, provider)).toEqual({
        rpm: 60, rpd: 1000, tpm: 100000, tpd: 1000000,
      });
    });
  });
});

// Helper imported lazily so the test file can stand alone.
import { encrypt } from '../../lib/crypto.js';
