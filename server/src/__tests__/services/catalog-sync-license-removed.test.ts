import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { initDb, getDb, setSetting } from '../../db/index.js';
import { syncCatalog } from '../../services/catalog-sync.js';

// Phase R1/R2 (2026-07-12): the Premium dashboard is gone and the fork does
// not sell subscriptions. These tests assert that no part of the catalog-sync
// surface still talks to the freellmapi.co license service or sends a Bearer
// token. The Authorization header must never appear in the outbound /v1/latest
// request, regardless of whatever is in the settings table.

function mockResponse(status: number, body: string = ''): Response {
  // Build a real Response. The standard `Response` constructor disallows 304
  // and a few other no-body statuses, so we return a tiny shim that satisfies
  // the catalog-sync code path (which only reads .status, .ok, .headers.get,
  // .arrayBuffer, .json).
  if (status === 304) {
    return {
      status: 304,
      ok: false,
      headers: { get: (_: string) => null },
      arrayBuffer: async () => new ArrayBuffer(0),
      json: async () => ({}),
      text: async () => '',
    } as unknown as Response;
  }
  return new Response(body, { status });
}

describe('catalog-sync: license plumbing removed', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  it('does not send an Authorization header to the catalog service', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse(304));

    const result = await syncCatalog();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url.toString()).toContain('/v1/latest');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    // And the result is still a successful 304 short-circuit.
    expect(result.ok).toBe(true);
    expect(result.action).toBe('up_to_date');
  });

  it('ignores a stale premium_license_key setting in the DB', async () => {
    // Some installs may have a setting row left over from a pre-R1 upgrade.
    // The sync path must not pick it up and add it as a Bearer token.
    setSetting('premium_license_key', 'sk-fake-license-from-upgrade');

    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse(304));

    await syncCatalog();

    const [, init] = fetchSpy.mock.calls[0]!;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization ?? headers.authorization).toBeUndefined();
  });

  it('the license check helpers are no longer exported', async () => {
    // Compile-time check (via dynamic import) that the dead functions are gone.
    const mod = (await import('../../services/catalog-sync.js')) as Record<string, unknown>;
    expect(mod.refreshLicenseStatus).toBeUndefined();
    expect(mod.getCachedLicenseStatus).toBeUndefined();
    expect(mod.SETTING_LICENSE_KEY).toBeUndefined();
    expect(mod.SETTING_LICENSE_STATUS).toBeUndefined();
  });
});
