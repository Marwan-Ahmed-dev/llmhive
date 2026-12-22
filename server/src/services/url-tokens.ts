import crypto from 'node:crypto';
import { getDb } from '../db/index.js';

export interface UrlTokenRow {
  id: number;
  orgId: number;
  label: string;
  tokenPrefix: string;
  revoked: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function createUrlToken(orgId: number, label = ''): { token: string; record: UrlTokenRow } {
  const raw = `utok_${crypto.randomBytes(20).toString('hex')}`;
  const prefix = raw.slice(0, 12);
  const hash = hashToken(raw);
  const info = getDb().prepare(`
    INSERT INTO url_tokens (org_id, label, token_prefix, token_hash, revoked)
    VALUES (?, ?, ?, ?, 0)
  `).run(orgId, label.trim(), prefix, hash);
  const id = Number(info.lastInsertRowid);
  const row = listUrlTokens(orgId).find(t => t.id === id)!;
  return { token: raw, record: row };
}

export function listUrlTokens(orgId: number): UrlTokenRow[] {
  try {
    const rows = getDb().prepare(`
      SELECT id, org_id, label, token_prefix, revoked, created_at, last_used_at
        FROM url_tokens
       WHERE org_id = ?
       ORDER BY id DESC
    `).all(orgId) as Array<{
      id: number; org_id: number; label: string; token_prefix: string;
      revoked: number; created_at: string; last_used_at: string | null;
    }>;
    return rows.map(r => ({
      id: r.id,
      orgId: r.org_id,
      label: r.label,
      tokenPrefix: r.token_prefix,
      revoked: r.revoked === 1,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    }));
  } catch {
    return [];
  }
}

export function revokeUrlToken(orgId: number, id: number): boolean {
  const info = getDb()
    .prepare('UPDATE url_tokens SET revoked = 1 WHERE id = ? AND org_id = ?')
    .run(id, orgId);
  return info.changes > 0;
}

export function resolveUrlToken(raw: string): { id: number; orgId: number } | null {
  if (!raw || !raw.startsWith('utok_')) return null;
  try {
    const db = getDb();
    const row = db.prepare(
      'SELECT id, org_id, revoked FROM url_tokens WHERE token_hash = ?',
    ).get(hashToken(raw)) as { id: number; org_id: number; revoked: number } | undefined;
    if (!row || row.revoked === 1) return null;
    db.prepare("UPDATE url_tokens SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
    return { id: row.id, orgId: row.org_id };
  } catch {
    return null;
  }
}
