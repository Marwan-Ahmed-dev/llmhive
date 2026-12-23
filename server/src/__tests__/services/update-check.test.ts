import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken } from '../helpers/auth.js';
import {
  compareSemver,
  checkForUpdate,
  resetUpdateCheckCache,
} from '../../services/update-check.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('compareSemver', () => {
  it('orders standard versions and strips leading v', () => {
    expect(compareSemver('0.2.1', '0.2.1')).toBe(0);
    expect(compareSemver('v0.2.2', '0.2.1')).toBe(1);
    expect(compareSemver('0.2.1', 'v0.3.0')).toBe(-1);
    expect(compareSemver('1.0.0', '0.99.99')).toBe(1);
  });

  it('ranks stable above prerelease and handles malformed inputs safely', () => {
    expect(compareSemver('1.0.0', '1.0.0-alpha.1')).toBe(1);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-beta.1')).toBe(-1);
    expect(compareSemver('not-a-version', '0.2.1')).toBe(0);
    expect(compareSemver('0.2.1', 'dev')).toBe(0);
  });
});

describe('checkForUpdate', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetUpdateCheckCache();
    delete process.env.DISABLE_UPDATE_CHECK;
    delete process.env.UPDATE_CHECK_URL;
    delete process.env.UPDATE_CHECK_REPO;
    delete process.env.UPDATE_CHECK_TTL_MS;
    process.env.LLMHIVE_VERSION = '0.2.1';
  });

  afterEach(() => {
    resetUpdateCheckCache();
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('reports updateAvailable=true when GitHub release is newer', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        tag_name: 'v0.3.0',
        name: 'llmhive v0.3.0',
        html_url: 'https://github.com/Marwan-Ahmed-dev/llmhive/releases/tag/v0.3.0',
        body: 'x'.repeat(600),
        published_at: '2026-12-23T00:00:00Z',
      }),
    );

    const res = await checkForUpdate({ fetchImpl: fetchMock });
    expect(res.updateAvailable).toBe(true);
    expect(res.currentVersion).toBe('0.2.1');
    expect(res.latestVersion).toBe('0.3.0');
    expect(res.source).toBe('release');
    expect(res.releaseNotes?.length).toBeLessThanOrEqual(500);
    expect(res.updateCommand).toContain('Marwan-Ahmed-dev/llmhive/main/scripts/install.sh');
  });

  it('reports updateAvailable=false when already up to date', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ tag_name: 'v0.2.1', name: 'v0.2.1', html_url: 'https://example.com/r' }),
    );

    const res = await checkForUpdate({ fetchImpl: fetchMock });
    expect(res.updateAvailable).toBe(false);
    expect(res.latestVersion).toBe('0.2.1');
    expect(res.source).toBe('release');
  });

  it('falls back to /tags when /releases/latest returns 404', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse([
          { name: 'nightly-2026' },
          { name: 'v0.2.0' },
          { name: 'v0.4.1' },
          { name: 'v0.3.9' },
        ]),
      );

    const res = await checkForUpdate({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.source).toBe('tag');
    expect(res.updateAvailable).toBe(true);
    expect(res.latestVersion).toBe('0.4.1');
    expect(res.releaseUrl).toBe('https://github.com/Marwan-Ahmed-dev/llmhive/releases/tag/v0.4.1');
  });

  it('caches results until force=true is passed', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ tag_name: 'v0.2.5' }))
      .mockResolvedValueOnce(jsonResponse({ tag_name: 'v0.2.6' }));

    const first = await checkForUpdate({ fetchImpl: fetchMock });
    const second = await checkForUpdate({ fetchImpl: fetchMock });
    const forced = await checkForUpdate({ force: true, fetchImpl: fetchMock });

    expect(first.latestVersion).toBe('0.2.5');
    expect(second.source).toBe('cache');
    expect(second.latestVersion).toBe('0.2.5');
    expect(forced.source).toBe('release');
    expect(forced.latestVersion).toBe('0.2.6');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('skips network calls when DISABLE_UPDATE_CHECK=1', async () => {
    process.env.DISABLE_UPDATE_CHECK = '1';
    const fetchMock = vi.fn<typeof fetch>();

    const res = await checkForUpdate({ fetchImpl: fetchMock });
    expect(res.disabled).toBe(true);
    expect(res.source).toBe('disabled');
    expect(res.updateAvailable).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('degrades gracefully on network errors without throwing', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline'));

    const res = await checkForUpdate({ fetchImpl: fetchMock });
    expect(res.updateAvailable).toBe(false);
    expect(res.source).toBe('error');
    expect(res.error).toContain('offline');
  });
});

describe('GET /api/updates/check', () => {
  let app: Express;
  let dashToken: string;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetUpdateCheckCache();
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    process.env.DISABLE_UPDATE_CHECK = '1';
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  afterEach(() => {
    resetUpdateCheckCache();
    process.env = { ...originalEnv };
  });

  it('requires dashboard auth and returns update payload when authorized', async () => {
    const server = app.listen(0);
    const addr = server.address() as { port: number };
    try {
      const unauth = await fetch(`http://127.0.0.1:${addr.port}/api/updates/check`);
      expect(unauth.status).toBe(401);

      const ok = await fetch(`http://127.0.0.1:${addr.port}/api/updates/check`, {
        headers: { Authorization: `Bearer ${dashToken}` },
      });
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as { disabled: boolean; updateAvailable: boolean; currentVersion: string };
      expect(body.disabled).toBe(true);
      expect(body.updateAvailable).toBe(false);
      expect(body.currentVersion).toBeTruthy();
    } finally {
      server.close();
    }
  });
});
