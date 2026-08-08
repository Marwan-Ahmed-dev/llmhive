import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import express from 'express';
import type { Express } from 'express';
import { initDb, getDb } from '../../db/index.js';
import { migrateDbSchema } from '../../db/migrations.js';
import { mcpHttpRouter } from '../../mcp/http.js';

function callJson(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  return new Promise<{ status: number; body: any; raw: string; contentType?: string }>(async (resolve) => {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const init: RequestInit = {
      method,
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    };
    const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, init);
    const text = await res.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    await new Promise<void>((r) => server.close(() => r()));
    resolve({ status: res.status, body: parsed, raw: text, contentType: res.headers.get('content-type') ?? undefined });
  });
}

describe('MCP HTTP transport (post-F6)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    migrateDbSchema(getDb());
    app = express();
    app.use(express.json());
    app.use(mcpHttpRouter);
  });

  beforeEach(() => {
    // No key state to clear between tests; the router is stateless.
  });

  it('POST /mcp handles initialize and returns the server info', async () => {
    const { status, body } = await callJson(app, 'POST', '/mcp', {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect(status).toBe(200);
    expect(body.jsonrpc).toBe('2.0');
    expect(body.id).toBe(1);
    expect(body.result.serverInfo.name).toBe('llmhive');
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it('POST /mcp handles tools/list', async () => {
    const { body } = await callJson(app, 'POST', '/mcp', {
      jsonrpc: '2.0', id: 2, method: 'tools/list',
    });
    const names = body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('chat_completion');
    expect(names).toContain('web_search');
  });

  it('POST /mcp rejects unknown methods with a -32601 error', async () => {
    const { body } = await callJson(app, 'POST', '/mcp', {
      jsonrpc: '2.0', id: 3, method: 'unknown/method',
    });
    expect(body.error.code).toBe(-32601);
  });

  it('POST /mcp accepts notifications/initialized with no response payload', async () => {
    // The MCP spec says notifications (no `id`) get a 2xx with no
    // response payload. We return 200 + an empty body.
    const { status, body, raw } = await callJson(app, 'POST', '/mcp', {
      jsonrpc: '2.0', method: 'notifications/initialized',
    });
    expect(status).toBe(200);
    // Body is empty — the operator-side `handleMcpRequest` returned
    // an envelope with `id: null`, but we explicitly skip emitting
    // one for notification-only requests so clients don't choke on
    // an empty `id`.
    expect(raw).toBe('');
    expect(body).toBeNull();
  });

  it('POST /mcp returns 400 on a malformed JSON-RPC body', async () => {
    const { status, body } = await callJson(app, 'POST', '/mcp', { not: 'jsonrpc' });
    expect(status).toBe(400);
    expect(body.error.code).toBe(-32600);
  });

  it('POST /mcp returns 415 when Content-Type is not JSON', async () => {
    // Send a JSON body but with text/plain content type.
    const { status } = await callJson(app, 'POST', '/mcp',
      { jsonrpc: '2.0', id: 4, method: 'ping' },
      { 'Content-Type': 'text/plain' },
    );
    expect(status).toBe(415);
  });

  it('POST /mcp returns CORS headers for browser-based clients', async () => {
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/mcp`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    // The MCP HTTP transport serves any origin (web clients are
    // typically browser extensions, web IDEs, etc., all of which
    // come from a different origin than the dashboard).
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toMatch(/POST/);
    server.close();
  });

  it('GET /mcp returns 405 when no Accept header is sent (streamable-HTTP is opt-in)', async () => {
    // The streamable-HTTP GET endpoint is opt-in via `Accept: text/event-stream`.
    // A bare GET (no Accept, or Accept for some other content type) is
    // still a 405 with a JSON-RPC error envelope so non-SSE clients get a
    // clear "use POST or set Accept: text/event-stream" hint.
    const { status, body } = await callJson(app, 'GET', '/mcp');
    expect(status).toBe(405);
    expect(body.error.message).toMatch(/GET not supported/);
  });

  it('GET /mcp returns 405 when Accept is not text/event-stream', async () => {
    // Browser fetches that don't opt in via Accept should still see 405,
    // not an open stream. The streamable-HTTP spec is opt-in.
    const { status, body } = await callJson(app, 'GET', '/mcp', undefined, { Accept: 'application/json' });
    expect(status).toBe(405);
    expect(body.error.message).toMatch(/GET not supported/);
  });

  it('GET /mcp with Accept: text/event-stream opens a streamable SSE response', async () => {
    // Streamable-HTTP spec: GET with the right Accept opens a long-lived
    // text/event-stream. We send a hello notification immediately, then
    // heartbeats. The test reads the first chunk and aborts so the test
    // doesn't hang on the open connection.
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const addr = server.address() as { port: number };
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${addr.port}/mcp`, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    try {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
      // Read the first chunk — should contain the hello SSE event.
      const reader = res.body!.getReader();
      const { value } = await reader.read();
      const text = new TextDecoder().decode(value);
      expect(text).toMatch(/^event: message/);
      expect(text).toMatch(/data: /);
      // The hello payload identifies the server so MCP clients can show
      // which llmhive instance they're connected to.
      const dataLine = text.split('\n').find((l) => l.startsWith('data: '))!;
      const payload = JSON.parse(dataLine.slice('data: '.length));
      expect(payload.jsonrpc).toBe('2.0');
      expect(payload.params.serverInfo.name).toBe('llmhive');
      // Abort the request so the test doesn't hang on the long-lived
      // stream. The server's `req.on('close')` should clear the
      // heartbeat timer.
      await reader.cancel();
    } finally {
      ac.abort();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
