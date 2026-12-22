import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/index.js';
import { encrypt, decrypt } from '../lib/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function getBackupDir(): string {
  return process.env.BACKUP_DIR
    ? path.resolve(process.env.BACKUP_DIR)
    : path.resolve(__dirname, '../../data/backups');
}

export interface BackupMeta {
  id: string;
  orgId: number;
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

interface BackupEnvelope {
  version: 1;
  orgId: number;
  createdAt: string;
  encrypted: string;
  iv: string;
  authTag: string;
}

interface BackupPayload {
  orgId: number;
  exportedAt: string;
  settings: Array<{ key: string; value: string }>;
  profiles: Array<{ name: string; emoji: string; color: string; type: string; is_favorite: number; sort_order: number; auto_sort: string | null }>;
  profileKeywordRules: Array<{ profileName: string; pattern: string; is_regex: number; priority: number; enabled: number }>;
  apiKeys: Array<{
    platform: string;
    label: string;
    encrypted_key: string;
    iv: string;
    auth_tag: string;
    base_url: string | null;
    api_style: string | null;
    request_path: string | null;
    extra_headers: string | null;
    enabled: number;
    weight: number;
    monthly_token_budget: number | null;
    group_label: string | null;
  }>;
}

function safeId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{6,80}$/.test(id);
}

function ensureDir(): string {
  const dir = getBackupDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createBackup(orgId: number): BackupMeta {
  const db = getDb();
  const settings = db.prepare('SELECT key, value FROM settings').all() as BackupPayload['settings'];
  const profiles = db.prepare(
    'SELECT name, emoji, color, type, is_favorite, sort_order, auto_sort FROM profiles ORDER BY id ASC',
  ).all() as BackupPayload['profiles'];
  let profileKeywordRules: BackupPayload['profileKeywordRules'] = [];
  try {
    profileKeywordRules = db.prepare(`
      SELECT p.name AS profileName, r.pattern, r.is_regex, r.priority, r.enabled
        FROM profile_keyword_rules r
        JOIN profiles p ON p.id = r.profile_id
    `).all() as BackupPayload['profileKeywordRules'];
  } catch {
    profileKeywordRules = [];
  }

  const apiKeys = db.prepare(`
    SELECT platform, label, encrypted_key, iv, auth_tag, base_url, api_style, request_path, extra_headers,
           enabled, COALESCE(weight, 1) AS weight, monthly_token_budget, group_label
      FROM api_keys
     WHERE org_id = ? AND archived = 0
     ORDER BY id ASC
  `).all(orgId) as BackupPayload['apiKeys'];

  const payload: BackupPayload = {
    orgId,
    exportedAt: new Date().toISOString(),
    settings,
    profiles,
    profileKeywordRules,
    apiKeys,
  };

  const { encrypted, iv, authTag } = encrypt(JSON.stringify(payload), orgId);
  const id = `bk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = payload.exportedAt;
  const envelope: BackupEnvelope = { version: 1, orgId, createdAt, encrypted, iv, authTag };

  const dir = ensureDir();
  const filename = `${id}.enc.json`;
  const raw = JSON.stringify(envelope, null, 2);
  fs.writeFileSync(path.join(dir, filename), raw, 'utf8');

  return { id, orgId, filename, sizeBytes: Buffer.byteLength(raw, 'utf8'), createdAt };
}

export function listBackups(orgId: number): BackupMeta[] {
  const dir = getBackupDir();
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.enc.json'));
  const out: BackupMeta[] = [];
  for (const filename of files) {
    const full = path.join(dir, filename);
    try {
      const stat = fs.statSync(full);
      const env = JSON.parse(fs.readFileSync(full, 'utf8')) as Partial<BackupEnvelope>;
      if (env.orgId !== orgId || !env.createdAt) continue;
      out.push({
        id: filename.replace(/\.enc\.json$/, ''),
        orgId,
        filename,
        sizeBytes: stat.size,
        createdAt: env.createdAt,
      });
    } catch {
      // Skip unreadable/corrupt files.
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function readBackupEnvelope(orgId: number, id: string): BackupEnvelope | null {
  if (!safeId(id)) return null;
  const full = path.join(getBackupDir(), `${id}.enc.json`);
  if (!fs.existsSync(full)) return null;
  try {
    const env = JSON.parse(fs.readFileSync(full, 'utf8')) as BackupEnvelope;
    if (env.version !== 1 || env.orgId !== orgId) return null;
    return env;
  } catch {
    return null;
  }
}

export function restoreBackup(orgId: number, envelope: BackupEnvelope): {
  restoredSettings: number;
  restoredProfiles: number;
  restoredKeys: number;
} {
  if (envelope.version !== 1 || envelope.orgId !== orgId) {
    throw new Error('Backup envelope version or org mismatch');
  }
  const decrypted = decrypt(envelope.encrypted, envelope.iv, envelope.authTag, orgId);
  const payload = JSON.parse(decrypted) as BackupPayload;
  const db = getDb();

  let restoredSettings = 0;
  let restoredProfiles = 0;
  let restoredKeys = 0;

  const tx = db.transaction(() => {
    const upsertSetting = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    for (const s of payload.settings ?? []) {
      upsertSetting.run(s.key, s.value);
      restoredSettings++;
    }

    const insertProfile = db.prepare(`
      INSERT OR IGNORE INTO profiles (name, emoji, color, type, is_favorite, sort_order, auto_sort)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of payload.profiles ?? []) {
      const info = insertProfile.run(p.name, p.emoji, p.color, p.type, p.is_favorite, p.sort_order, p.auto_sort);
      if (info.changes > 0) restoredProfiles++;
    }

    for (const r of payload.profileKeywordRules ?? []) {
      const prof = db.prepare('SELECT id FROM profiles WHERE name = ?').get(r.profileName) as { id: number } | undefined;
      if (!prof) continue;
      db.prepare(`
        INSERT INTO profile_keyword_rules (profile_id, pattern, is_regex, priority, enabled)
        VALUES (?, ?, ?, ?, ?)
      `).run(prof.id, r.pattern, r.is_regex, r.priority, r.enabled);
    }

    const insertKey = db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url, api_style, request_path, extra_headers, weight, monthly_token_budget, group_label)
      VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const k of payload.apiKeys ?? []) {
      insertKey.run(
        orgId, k.platform, k.label, k.encrypted_key, k.iv, k.auth_tag, k.enabled,
        k.base_url, k.api_style ?? 'openai', k.request_path, k.extra_headers,
        k.weight ?? 1, k.monthly_token_budget ?? null, k.group_label ?? null,
      );
      restoredKeys++;
    }
  });
  tx();

  return { restoredSettings, restoredProfiles, restoredKeys };
}
