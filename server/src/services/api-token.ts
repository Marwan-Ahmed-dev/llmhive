import crypto from 'crypto';
import { getDb } from '../db/index.js';
import { hashPassword, verifyPassword } from '../lib/password.js';

export interface ApiToken {
  id: number;
  userId: number;
  orgId: number;
  label: string;
  // tokenHash is the hashed token (we don't expose the plain token after creation)
  tokenHash: string;
  scope: string;
  createdAt: string;
  expiresAt: string | null;
}

/**
 * Generate a new API token string in the format: fla_<scope>_<prefix>_<hex>
 * where prefix is first 8 hex chars of a 24-byte random value, and the remaining
 * 40 hex chars are the rest.
 * The token_prefix column stores the prefix for lookup.
 */
export function generateToken(scope: string): { token: string; prefix: string } {
  const randomBytes = crypto.randomBytes(24); // 24 bytes => 48 hex chars
  const fullHex = randomBytes.toString('hex');
  const prefix = fullHex.slice(0, 8);
  const remainder = fullHex.slice(8);
  const token = `fla_${scope}_${prefix}_${remainder}`;
  return { token, prefix };
}

export async function createApiToken(userId: number, orgId: number, label: string, scope: string, expiresInDays?: number): Promise<{ token: string; apiToken: ApiToken }> {
  const db = getDb();
  const { token, prefix } = generateToken(scope);
  const tokenHash = hashPassword(token);
  let expiresAt: string | null = null;
  if (expiresInDays) {
    const expires = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    expiresAt = expires.toISOString();
  }
  const result = db.prepare(`
    INSERT INTO api_tokens (user_id, org_id, label, token_prefix, token_hash, scope, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?)
  `).run(userId, orgId, label, prefix, tokenHash, scope, expiresAt);
  const id = Number(result.lastInsertRowid);
  const apiToken: ApiToken = {
    id,
    userId,
    orgId,
    label,
    tokenHash: tokenHash,
    scope,
    createdAt: new Date().toISOString(), // approximate; we could fetch from DB
    expiresAt
  };
  // Return the plain token only once
  return { token, apiToken: { ...apiToken, tokenHash: '' } }; // Don't return hash
}

/**
 * Validate an API token string and return the token record if valid and not expired.
 */
export function validateApiToken(token: string): ApiToken | null {
  const db = getDb();
  // Expected format: fla_<scope>_<prefix>_<remainder>
  const match = token.match(/^fla_[^_]+_[a-f0-9]{8}_[a-f0-9]+$/i);
  if (!match) return null;
  // Extract prefix (characters after second underscore, length 8)
  const prefix = token.split('_')[2];
  // Look up by prefix
  const row = db.prepare(`
    SELECT id, user_id, org_id, label, token_hash, scope, created_at, expires_at
    FROM api_tokens
    WHERE token_prefix = ?
  `).get(prefix) as any;
  if (!row) return null;
  if (!verifyPassword(token, row.token_hash)) return null;
  // Check expiry
  if (row.expires_at) {
    const expires = new Date(row.expires_at);
    if (expires < new Date()) {
      return null; // expired
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    orgId: row.org_id,
    label: row.label,
    tokenHash: row.token_hash,
    scope: row.scope,
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? null
  };
}

/**
 * List API tokens for a user and org.
 */
export function listApiTokens(userId: number, orgId: number): Omit<ApiToken, 'tokenHash'>[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT id, user_id, org_id, label, scope, created_at, expires_at
    FROM api_tokens
    WHERE user_id = ? AND org_id = ?
    ORDER BY created_at DESC
  `).all(userId, orgId) as any[];
  return rows.map(row => ({
    id: row.id,
    userId: row.user_id,
    orgId: row.org_id,
    label: row.label,
    scope: row.scope,
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? null
  }));
}

/**
 * Revoke (delete) an API token by ID, ensuring it belongs to the user/org.
 */
export function revokeApiToken(id: number, userId: number, orgId: number): boolean {
  const db = getDb();
  const result = db.prepare(`
    DELETE FROM api_tokens
    WHERE id = ? AND user_id = ? AND org_id = ?
  `).run(id, userId, orgId);
  return result.changes > 0;
}