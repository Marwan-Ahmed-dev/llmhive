import { describe, it, expect, beforeAll } from 'vitest';
import { initDb } from '../../db/index.js';
import { encrypt, decrypt, maskKey } from '../../lib/crypto.js';

// Phase 1.3 added per-org encryption via HKDF. Tests must pass an orgId so
// the derived key matches between encrypt and decrypt, and so we exercise
// the new API. Using a fixed test org id keeps assertions deterministic.
const TEST_ORG_ID = 1;

describe('Crypto', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  it('should encrypt and decrypt a key round-trip', () => {
    const original = 'gsk_test1234567890abcdef';
    const { encrypted, iv, authTag } = encrypt(original, TEST_ORG_ID);
    const decrypted = decrypt(encrypted, iv, authTag, TEST_ORG_ID);
    expect(decrypted).toBe(original);
  });

  it('should produce different ciphertext for same input (random IV)', () => {
    const original = 'same-key';
    const a = encrypt(original, TEST_ORG_ID);
    const b = encrypt(original, TEST_ORG_ID);
    expect(a.encrypted).not.toBe(b.encrypted);
    expect(a.iv).not.toBe(b.iv);
  });

  it('should fail to decrypt with wrong auth tag', () => {
    const { encrypted, iv } = encrypt('test-key', TEST_ORG_ID);
    expect(() => decrypt(encrypted, iv, 'a'.repeat(32), TEST_ORG_ID)).toThrow();
  });

  it('should reject truncated auth tags (< 16 bytes) to block forgery brute-force', () => {
    const { encrypted, iv, authTag } = encrypt('test-key', TEST_ORG_ID);
    for (const truncatedBytes of [4, 8, 12, 13, 14, 15]) {
      const truncated = authTag.slice(0, truncatedBytes * 2);
      expect(() => decrypt(encrypted, iv, truncated, TEST_ORG_ID)).toThrow();
    }
  });

  // Phase 1.3: encryption is per-org. Same plaintext encrypted with two different
  // orgIds must produce different ciphertext (proves HKDF is actually applied).
  it('should produce different ciphertext per org (HKDF per-org keys)', () => {
    const a = encrypt('shared-key', 1);
    const b = encrypt('shared-key', 2);
    expect(a.encrypted).not.toBe(b.encrypted);
  });

  describe('maskKey', () => {
    it('should mask long keys', () => {
      expect(maskKey('gsk_test1234567890abcdef')).toBe('gsk_...cdef');
    });

    it('should mask short keys', () => {
      expect(maskKey('abcd')).toBe('****abcd');
    });
  });
});
