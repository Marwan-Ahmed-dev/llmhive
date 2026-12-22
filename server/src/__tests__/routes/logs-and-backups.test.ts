import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { appendServerLog, resetServerLogState } from '../../lib/server-logs.js';

async function req(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, dashToken = '') {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) && !('Authorization' in headers) && dashToken ? { Authorization: `Bearer ${dashToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, raw: text };
}

describe('Server logs & encrypted backups (Phase 3)', () => {
  let app: Express;
  let dashToken: string;
  let tmpBackupDir: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmhive-bk-test-'));
    process.env.BACKUP_DIR = tmpBackupDir;
    initDb(':memory:');
    resetServerLogState();
    app = createApp();
    dashToken = mintDashboardToken();
  });

  afterEach(() => {
    delete process.env.BACKUP_DIR;
    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
  });

  it('redacts secrets in server logs and supports level/search filtering', async () => {
    appendServerLog('info', 'boot', 'server ready');
    appendServerLog('error', 'proxy', 'failed with gsk_secret_token_1234567890');

    const errs = await req(app, 'GET', '/api/logs?level=error', undefined, {}, dashToken);
    expect(errs.status).toBe(200);
    expect(errs.body.entries).toHaveLength(1);
    expect(errs.body.entries[0].message).toContain('[redacted]');
    expect(errs.body.entries[0].message).not.toContain('1234567890');

    const search = await req(app, 'GET', '/api/logs?search=ready', undefined, {}, dashToken);
    expect(search.body.entries).toHaveLength(1);
  });

  it('creates, lists, downloads, and restores encrypted backups', async () => {
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_backup_secret', label: 'bk-key' }, {}, dashToken);
    const created = await req(app, 'POST', '/api/backups', {}, {}, dashToken);
    expect(created.status).toBe(201);
    const backupId = created.body.id;

    const list = await req(app, 'GET', '/api/backups', undefined, {}, dashToken);
    expect(list.status).toBe(200);
    expect(list.body.backups.some((b: any) => b.id === backupId)).toBe(true);

    const dl = await req(app, 'GET', `/api/backups/${backupId}/download`, undefined, {}, dashToken);
    expect(dl.status).toBe(200);
    expect(dl.raw).not.toContain('gsk_backup_secret'); // encrypted on disk/wire!

    // Wipe keys and restore from backup.
    getDb().prepare('DELETE FROM api_keys').run();
    const restored = await req(app, 'POST', '/api/backups/restore', { id: backupId }, {}, dashToken);
    expect(restored.status).toBe(200);
    expect(restored.body.restoredKeys).toBe(1);
    const keysAfter = await req(app, 'GET', '/api/keys', undefined, {}, dashToken);
    expect(keysAfter.body).toHaveLength(1);
  });
});
