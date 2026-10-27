/**
 * Phase 0.6 — express.json body limit must be configurable via BODY_LIMIT_MB.
 *
 * Upstream: the limit was hardcoded to '10mb'. Operators who don't host large
 * code-agent sessions (or who run in memory-constrained environments) had no
 * way to tighten it without patching app.ts.
 *
 * New contract: BODY_LIMIT_MB env var (integer megabytes) sets the limit.
 * Default is 10 MB (preserves existing behaviour for code agents).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Express } from 'express';

let app: Express;
let key: string;
let serverPort: number;

async function request(method: string, path: string, body?: any, extraHeaders: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${serverPort}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${key}`,
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

describe('Phase 0.6 — BODY_LIMIT_MB configures express.json limit', () => {
  const savedLimit = process.env.BODY_LIMIT_MB;

  beforeAll(async () => {
    // Set a tiny 1 MB limit so the test doesn't need to allocate 10 MB+.
    process.env.BODY_LIMIT_MB = '1';
    process.env.ENCRYPTION_KEY = '0'.repeat(64);

    const { createApp } = await import('../../app.js');
    const { initDb, getUnifiedApiKey } = await import('../../db/index.js');

    initDb(':memory:');
    app = createApp();
    key = getUnifiedApiKey();

    await new Promise<void>(resolve => {
      const srv = app.listen(0, () => {
        serverPort = (srv.address() as any).port;
        resolve();
      });
    });
    // The hook cold-imports app.js (Express + every route + every
    // provider). On a loaded machine that import regularly took >10s and
    // tripped vitest's default 10s hookTimeout — a false failure that has
    // nothing to do with the body limit. 60s is generous but the import
    // is real work, not a hang.
  }, 60_000);

  afterAll(() => {
    // Restore original env so other test files aren't affected.
    if (savedLimit === undefined) delete process.env.BODY_LIMIT_MB;
    else process.env.BODY_LIMIT_MB = savedLimit;
  });

  it('accepts a payload under the configured limit', async () => {
    // ~100 bytes — well under 1 MB
    const { status } = await request('POST', '/v1/chat/completions', {
      messages: [{ role: 'user', content: 'hello' }],
    });
    // Can be 400 (no key/model), 503 (no models), etc. — anything but 413.
    expect(status).not.toBe(413);
  });

  it('returns 413 when the request body exceeds BODY_LIMIT_MB', async () => {
    // Build a body that, when JSON-stringified, exceeds 1 MB.
    const bigContent = 'x'.repeat(1.2 * 1024 * 1024);
    const { status } = await request('POST', '/v1/chat/completions', {
      messages: [{ role: 'user', content: bigContent }],
    });
    expect(status).toBe(413);
  });
});
