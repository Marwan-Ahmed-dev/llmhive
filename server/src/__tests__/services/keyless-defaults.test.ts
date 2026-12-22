import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { ensureKeylessDefaults, DEFAULT_KEYLESS_CHAT_PLATFORMS } from '../../services/keyless-defaults.js';

describe('ensureKeylessDefaults', () => {
  const prevFlag = process.env.DISABLE_KEYLESS_DEFAULTS;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    delete process.env.DISABLE_KEYLESS_DEFAULTS;
    initDb(':memory:');
  });

  afterEach(() => {
    if (prevFlag === undefined) delete process.env.DISABLE_KEYLESS_DEFAULTS;
    else process.env.DISABLE_KEYLESS_DEFAULTS = prevFlag;
  });

  it('idempotently seeds default keyless providers for an org without re-enabling disabled rows', () => {
    const db = getDb();
    const first = ensureKeylessDefaults(db, 1);
    expect(first).toEqual([...DEFAULT_KEYLESS_CHAT_PLATFORMS]);

    // Disable one manually and re-run — must remain disabled and not duplicate.
    db.prepare("UPDATE api_keys SET enabled = 0 WHERE org_id = 1 AND platform = 'kilo'").run();
    const second = ensureKeylessDefaults(db, 1);
    expect(second).toEqual([]);

    const kilo = db.prepare("SELECT enabled FROM api_keys WHERE org_id = 1 AND platform = 'kilo'").get() as { enabled: number };
    expect(kilo.enabled).toBe(0);
  });

  it('respects DISABLE_KEYLESS_DEFAULTS=1', () => {
    process.env.DISABLE_KEYLESS_DEFAULTS = '1';
    expect(ensureKeylessDefaults(getDb(), 1)).toEqual([]);
  });
});
