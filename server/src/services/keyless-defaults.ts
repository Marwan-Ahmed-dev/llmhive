import type Database from 'better-sqlite3';
import { getDb } from '../db/index.js';
import { encrypt } from '../lib/crypto.js';
import { getAllProviders } from '../providers/index.js';

/** Default keyless chat providers auto-provisioned for new orgs so a fresh
 *  install serves completions immediately with zero API key setup. */
export const DEFAULT_KEYLESS_CHAT_PLATFORMS = ['kilo', 'ovh', 'pollinations', 'aihorde'] as const;

export function getKeylessPlatforms(): string[] {
  return getAllProviders()
    .filter(p => p.keyless)
    .map(p => p.platform);
}

/**
 * Idempotently ensures an org has enabled sentinel rows (`no-key`) for the
 * default keyless chat providers when it has no row for that platform yet.
 * Respects `DISABLE_KEYLESS_DEFAULTS=1` and never re-enables a row that an
 * operator explicitly disabled or archived.
 */
export function ensureKeylessDefaults(
  db: Database.Database = getDb(),
  orgId = 1,
  platforms: readonly string[] = DEFAULT_KEYLESS_CHAT_PLATFORMS,
): string[] {
  if (process.env.DISABLE_KEYLESS_DEFAULTS === '1') return [];
  const registeredKeyless = new Set(getKeylessPlatforms());
  const existingRows = db
    .prepare('SELECT platform FROM api_keys WHERE org_id = ?')
    .all(orgId) as { platform: string }[];
  const existing = new Set(existingRows.map(r => r.platform));

  const inserted: string[] = [];
  const insertStmt = db.prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, ?, ?, ?, ?, ?, 'unknown', 1)
  `);

  const tx = db.transaction(() => {
    for (const platform of platforms) {
      if (!registeredKeyless.has(platform)) continue;
      if (existing.has(platform)) continue;
      const { encrypted, iv, authTag } = encrypt('no-key', orgId);
      insertStmt.run(orgId, platform, 'Keyless Free Tier', encrypted, iv, authTag);
      inserted.push(platform);
    }
  });
  tx();
  return inserted;
}
