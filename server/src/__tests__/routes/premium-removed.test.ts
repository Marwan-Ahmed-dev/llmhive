import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { migrateDbSchema } from '../../db/migrations.js';

// Phase R1 (2026-07-12): the Premium dashboard page is gone. The
// `/api/premium/*` mount must be removed too — no UI consumes it, the
// route still pings freellmapi.co for license activation, and the
// license key persistence has no future. The /api prefix should now
// 404 for any /premium path.

async function status(app: Express, method: string, path: string): Promise<number> {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, { method });
  res.body?.cancel();
  await new Promise<void>((r) => server.close(() => r()));
  return res.status;
}

describe('premium route is removed', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    const db = initDb(':memory:');
    migrateDbSchema(db);
    // Touch getDb() so any side-effect from the singleton is flushed before
    // the app reads it.
    void getDb();
    app = createApp();
  });

  afterAll(() => {
    // no-op: each test spins up its own ephemeral server
  });

  it('GET /api/premium returns 404 (route is gone)', async () => {
    expect(await status(app, 'GET', '/api/premium')).toBe(404);
  });

  it('GET /api/premium/key returns 404', async () => {
    expect(await status(app, 'GET', '/api/premium/key')).toBe(404);
  });

  it('GET /api/ping still works (regression: the SPA fallback did not eat real routes)', async () => {
    expect(await status(app, 'GET', '/api/ping')).toBe(200);
  });
});
