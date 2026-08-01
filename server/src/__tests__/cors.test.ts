import { describe, it, expect, afterEach } from 'vitest';
import { createApp } from '../app.js';

// R10 (2026-07-29 plan refresh): explicit CORS tests for the dashboard
// + /v1 surface. The CORS config in app.ts allows:
//   1. Requests without an Origin header (server-to-server, curl).
//   2. Requests with an Origin in DEFAULT_DASHBOARD_ORIGINS
//      (http://localhost:5173, http://127.0.0.1:5173).
//   3. Requests with an Origin in the DASHBOARD_ORIGINS env var
//      (comma-separated, appended to the default set).
// Anything else: no Access-Control-Allow-Origin header in the response
// → the browser blocks the cross-origin request.
//
// The previous setup had no test for any of this — a regression in the
// origin-callback would silently break the dashboard. The test exercises
// every branch: allowed origin, blocked origin, no origin, custom env.
//
// createApp() snapshots DASHBOARD_ORIGINS at construction time, so each
// test that needs a different env-var value gets a fresh app.

const ORIGINAL_DASHBOARD_ORIGINS = process.env.DASHBOARD_ORIGINS;
const ORIGINAL_CORS_ORIGIN = process.env.CORS_ORIGIN;
delete process.env.CORS_ORIGIN; // legacy var — not used by app.ts

interface Server {
  port: number;
  close: () => Promise<void>;
}

function start(app: ReturnType<typeof createApp>): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

function makeApp() {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  return createApp();
}

async function fetchCors(
  port: number,
  origin: string | undefined,
  method: 'GET' | 'OPTIONS' = 'GET',
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = { ...extraHeaders };
  if (origin !== undefined) headers['Origin'] = origin;
  return fetch(`http://127.0.0.1:${port}/api/ping`, { method, headers });
}

afterEach(() => {
  if (ORIGINAL_DASHBOARD_ORIGINS === undefined) {
    delete process.env.DASHBOARD_ORIGINS;
  } else {
    process.env.DASHBOARD_ORIGINS = ORIGINAL_DASHBOARD_ORIGINS;
  }
});

describe('CORS (R10)', () => {
  it('allows requests without an Origin header (server-to-server, curl)', async () => {
    delete process.env.DASHBOARD_ORIGINS;
    const srv = await start(makeApp());
    try {
      const res = await fetchCors(srv.port, undefined);
      // The request succeeds. CORS spec: no Origin in request → no
      // Access-Control-Allow-Origin needed in response (the browser
      // is not making a cross-origin request, so it doesn't enforce
      // the header). Either no header or "*" is acceptable.
      expect(res.status).toBe(200);
      const acao = res.headers.get('access-control-allow-origin');
      expect(acao === null || acao === '*').toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('allows requests from the default dashboard origin (localhost:5173)', async () => {
    delete process.env.DASHBOARD_ORIGINS;
    const srv = await start(makeApp());
    try {
      const res = await fetchCors(srv.port, 'http://localhost:5173');
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    } finally {
      await srv.close();
    }
  });

  it('allows requests from the IPv4-loopback default (127.0.0.1:5173)', async () => {
    delete process.env.DASHBOARD_ORIGINS;
    const srv = await start(makeApp());
    try {
      const res = await fetchCors(srv.port, 'http://127.0.0.1:5173');
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
    } finally {
      await srv.close();
    }
  });

  it('rejects requests from a non-allowlisted origin (no allow-origin header)', async () => {
    delete process.env.DASHBOARD_ORIGINS;
    const srv = await start(makeApp());
    try {
      const res = await fetchCors(srv.port, 'https://evil.example.com');
      // The response itself is 200 (CORS is enforced by the BROWSER,
      // not the server), but the server must not echo the origin
      // back in Access-Control-Allow-Origin.
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await srv.close();
    }
  });

  it('extends the allow-list via DASHBOARD_ORIGINS env var', async () => {
    process.env.DASHBOARD_ORIGINS = 'https://app.example.com,https://admin.example.com';
    const srv = await start(makeApp());
    try {
      const r1 = await fetchCors(srv.port, 'https://app.example.com');
      expect(r1.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
      const r2 = await fetchCors(srv.port, 'https://admin.example.com');
      expect(r2.headers.get('access-control-allow-origin')).toBe('https://admin.example.com');
      // The default localhost:5173 is still allowed (env var is
      // APPENDED to the default set, not replacing it).
      const r3 = await fetchCors(srv.port, 'http://localhost:5173');
      expect(r3.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    } finally {
      await srv.close();
    }
  });

  it('rejects a non-allowlisted origin even when DASHBOARD_ORIGINS is set', async () => {
    process.env.DASHBOARD_ORIGINS = 'https://app.example.com';
    const srv = await start(makeApp());
    try {
      const res = await fetchCors(srv.port, 'https://other.example.com');
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await srv.close();
    }
  });

  it('handles CORS preflight (OPTIONS) for an allowlisted origin', async () => {
    process.env.DASHBOARD_ORIGINS = 'https://app.example.com';
    const srv = await start(makeApp());
    try {
      const res = await fetch(srv.port ? `http://127.0.0.1:${srv.port}/api/ping` : '', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://app.example.com',
          'Access-Control-Request-Method': 'GET',
        },
      });
      // Preflight succeeds (200 or 204).
      expect([200, 204]).toContain(res.status);
      expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    } finally {
      await srv.close();
    }
  });
});
