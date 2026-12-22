import { getDb } from '../db/index.js';

export type LogLevel = 'info' | 'warn' | 'error';

export interface ServerLogEntry {
  id: number;
  level: LogLevel;
  source: string;
  message: string;
  createdAt: string;
}

const MAX_RING_SIZE = 500;
const ring: ServerLogEntry[] = [];
let nextId = 1;
let initializedFromDb = false;

const SECRET_RE = /\b(sk-[a-zA-Z0-9_-]{8,}|gsk_[a-zA-Z0-9_-]{8,}|csk-[a-zA-Z0-9_-]{8,}|nvapi-[a-zA-Z0-9_-]{8,}|AIza[a-zA-Z0-9_-]{8,}|freellmapi-[a-f0-9]{12,}|utok_[a-f0-9]{12,}|hf_[a-zA-Z0-9_-]{8,})\b/g;

export function redactLogSecrets(text: string): string {
  return text.replace(SECRET_RE, (m) => `${m.slice(0, 6)}…[redacted]`);
}

function syncIdCounter(): void {
  if (initializedFromDb) return;
  try {
    const row = getDb().prepare('SELECT COALESCE(MAX(id), 0) AS mx FROM server_logs').get() as { mx: number };
    nextId = Math.max(nextId, (row?.mx ?? 0) + 1);
    initializedFromDb = true;
  } catch {
    // Table may not exist yet during early boot.
  }
}

export function appendServerLog(level: LogLevel, source: string, rawMessage: string): ServerLogEntry {
  syncIdCounter();
  const message = redactLogSecrets(rawMessage).slice(0, 2000);
  const createdAt = new Date().toISOString();
  let id = nextId++;

  try {
    const db = getDb();
    const info = db.prepare(
      'INSERT INTO server_logs (level, source, message, created_at) VALUES (?, ?, ?, ?)',
    ).run(level, source, message, createdAt);
    id = Number(info.lastInsertRowid);
    nextId = Math.max(nextId, id + 1);
    // Keep SQLite log table bounded.
    if (id % 50 === 0) {
      db.prepare(`
        DELETE FROM server_logs WHERE id NOT IN (
          SELECT id FROM server_logs ORDER BY id DESC LIMIT 2000
        )
      `).run();
    }
  } catch {
    // Fall back to in-memory ring buffer.
  }

  const entry: ServerLogEntry = { id, level, source, message, createdAt };
  ring.push(entry);
  if (ring.length > MAX_RING_SIZE) ring.shift();
  return entry;
}

export function queryServerLogs(opts: {
  level?: LogLevel;
  search?: string;
  sinceId?: number;
  limit?: number;
} = {}): ServerLogEntry[] {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  try {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.level) {
      clauses.push('level = ?');
      params.push(opts.level);
    }
    if (opts.sinceId && opts.sinceId > 0) {
      clauses.push('id > ?');
      params.push(opts.sinceId);
    }
    if (opts.search && opts.search.trim()) {
      clauses.push('(LOWER(message) LIKE ? OR LOWER(source) LIKE ?)');
      const q = `%${opts.search.trim().toLowerCase()}%`;
      params.push(q, q);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = getDb().prepare(`
      SELECT id, level, source, message, created_at
        FROM server_logs
        ${where}
       ORDER BY id DESC
       LIMIT ?
    `).all(...params, limit) as Array<{ id: number; level: LogLevel; source: string; message: string; created_at: string }>;
    return rows.map(r => ({
      id: r.id,
      level: r.level,
      source: r.source,
      message: r.message,
      createdAt: r.created_at,
    }));
  } catch {
    return ring
      .filter(e => (!opts.level || e.level === opts.level))
      .filter(e => (!opts.sinceId || e.id > opts.sinceId))
      .filter(e => (!opts.search || e.message.toLowerCase().includes(opts.search.toLowerCase())))
      .slice(-limit)
      .reverse();
  }
}

export function resetServerLogState(): void {
  ring.length = 0;
  initializedFromDb = false;
  nextId = 1;
}
