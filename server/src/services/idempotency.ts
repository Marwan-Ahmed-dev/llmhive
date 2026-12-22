import crypto from 'node:crypto';
import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';

function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function idempotencyTtlMs(): number {
  return envNum('IDEMPOTENCY_TTL_MS', 24 * 60 * 60 * 1000);
}

export function hashIdempotencyKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function computeIdempotencyFingerprint(input: {
  model?: string;
  messages: ChatMessage[];
  temperature?: number | null;
  top_p?: number | null;
  max_tokens?: number | null;
  tools?: unknown;
  tool_choice?: unknown;
}): string {
  const stable = JSON.stringify({
    model: input.model ?? null,
    messages: input.messages,
    temperature: input.temperature ?? null,
    top_p: input.top_p ?? null,
    max_tokens: input.max_tokens ?? null,
    tools: input.tools ?? null,
    tool_choice: input.tool_choice ?? null,
  });
  return crypto.createHash('sha256').update(stable).digest('hex');
}

export type IdempotencyClaimResult =
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'conflict' }
  | { kind: 'miss' };

/** Claim an existing completed idempotent response for (orgId, keyHash).
 *  Degrades silently to `{ kind: 'miss' }` if the DB/table is unavailable. */
export function claimIdempotency(
  orgId: number,
  keyHash: string,
  fingerprint: string,
  now = Date.now(),
): IdempotencyClaimResult {
  try {
    const db = getDb();
    const row = db.prepare(`
      SELECT fingerprint, status, body_json, expires_at_ms
        FROM idempotency_claims
       WHERE org_id = ? AND key_hash = ?
    `).get(orgId, keyHash) as {
      fingerprint: string;
      status: number;
      body_json: string;
      expires_at_ms: number;
    } | undefined;

    if (!row) return { kind: 'miss' };
    if (row.expires_at_ms <= now) {
      db.prepare('DELETE FROM idempotency_claims WHERE org_id = ? AND key_hash = ?').run(orgId, keyHash);
      return { kind: 'miss' };
    }
    if (row.fingerprint !== fingerprint) return { kind: 'conflict' };
    return { kind: 'replay', status: row.status, body: JSON.parse(row.body_json) };
  } catch {
    return { kind: 'miss' };
  }
}

export function storeIdempotencyResult(
  orgId: number,
  keyHash: string,
  fingerprint: string,
  status: number,
  body: unknown,
  now = Date.now(),
): void {
  const ttl = idempotencyTtlMs();
  if (ttl <= 0) return;
  try {
    getDb().prepare(`
      INSERT INTO idempotency_claims (key_hash, org_id, fingerprint, status, body_json, created_at_ms, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key_hash, org_id) DO UPDATE SET
        fingerprint = excluded.fingerprint,
        status = excluded.status,
        body_json = excluded.body_json,
        created_at_ms = excluded.created_at_ms,
        expires_at_ms = excluded.expires_at_ms
    `).run(keyHash, orgId, fingerprint, status, JSON.stringify(body), now, now + ttl);
  } catch {
    // Non-fatal: never break proxy responses on idempotency persistence errors.
  }
}

export function pruneExpiredIdempotencyClaims(now = Date.now()): number {
  try {
    const info = getDb().prepare('DELETE FROM idempotency_claims WHERE expires_at_ms <= ?').run(now);
    return info.changes;
  } catch {
    return 0;
  }
}
