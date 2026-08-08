/**
 * Post-F6 — MCP HTTP transport (streamable-HTTP subset).
 *
 * Exposes the JSON-RPC handler at `POST /mcp` so web-based MCP
 * clients (Cursor's HTTP mode, browser-based agents) can reach the
 * server. The stdio transport (server.ts) is still the primary
 * surface for Claude Desktop; this is a convenience endpoint.
 *
 * Spec coverage: MCP "streamable-HTTP" is a single endpoint that
 * accepts JSON-RPC requests over HTTP. We implement:
 *   - `POST /mcp`        JSON-RPC requests + notifications
 *   - `GET /mcp` (SSE)   long-lived `text/event-stream` for
 *                        server-initiated notifications + heartbeats
 *   - `OPTIONS /mcp`     CORS preflight for browser-based clients
 * The stdio transport (server.ts) is still the primary surface for
 * Claude Desktop; the HTTP transport is a convenience for web-based
 * MCP clients (browser extensions, web IDEs, Cursor's HTTP mode).
 *
 * The endpoint mirrors the JSON-RPC error shape used by the stdio
 * transport (`handleMcpRequest`); we wrap the same router with
 * HTTP-specific concerns: content-type negotiation, CORS for
 * browser clients, notification handling (no `id` → no response
 * payload expected).
 */
import { Router, type Request, type Response } from 'express';
import { handleMcpRequest, getMcpServerInfo, type JsonRpcRequest, type JsonRpcResponse } from './server.js';

export const mcpHttpRouter = Router();

// CORS: web-based MCP clients (browser extensions, web IDEs) need
// `Access-Control-Allow-Origin: *` and the standard preflight headers.
// Without CORS, browser fetches fail before they even reach the router.
//
// We attach the CORS handler ONLY to /mcp paths so we don't clobber
// the main app's dashboard-aware CORS policy (which restricts the
// `Access-Control-Allow-Origin` to the dashboard origin).
mcpHttpRouter.options('/mcp', (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.status(204).end();
});
mcpHttpRouter.post('/mcp', (req: Request, res: Response, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

mcpHttpRouter.post('/mcp', (req: Request, res: Response) => {
  // Content-Type check. The MCP spec allows `application/json` and
  // `text/event-stream` for requests; we only accept JSON today.
  const ct = (req.headers['content-type'] ?? '').toLowerCase();
  if (!ct.includes('application/json')) {
    res.status(415).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: `Content-Type must be application/json (got '${ct}')` },
    });
    return;
  }
  // Body shape check. We accept a single JSON-RPC request OR a batch
  // (array). Most clients send a single object; Claude Desktop in
  // stdio batches by definition, so the wire format allows it.
  if (typeof req.body !== 'object' || req.body === null) {
    res.status(400).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'request body must be a JSON object or array' },
    });
    return;
  }
  const isBatch = Array.isArray(req.body);
  const requests: JsonRpcRequest[] = isBatch ? req.body : [req.body];
  // Validate every request before processing any — if one is malformed,
  // return the parse error for the whole batch (per JSON-RPC 2.0 spec).
  for (const r of requests) {
    if (r.jsonrpc !== '2.0' || typeof r.method !== 'string') {
      res.status(400).json({
        jsonrpc: '2.0',
        id: r.id ?? null,
        error: { code: -32600, message: 'invalid JSON-RPC request' },
      });
      return;
    }
  }
  const responses: JsonRpcResponse[] = requests.map(r => handleMcpRequest(r));
  // Notifications (no `id`) get no response payload per JSON-RPC 2.0.
  // The MCP transport spec is more nuanced: a notification with no
  // id still expects HTTP 2xx so the client knows the server
  // accepted it. We return 200 with an empty body for any
  // notification-only request.
  if (responses.every(r => r.id === null)) {
    res.status(200).end();
    return;
  }
  if (isBatch) {
    res.status(200).json(responses);
  } else {
    // Single response — strip the wrapper and return the envelope
    // directly so the client doesn't have to peel an extra array layer.
    res.status(200).json(responses[0]);
  }
});

// GET is reserved for the streamable-HTTP SSE variant. Clients that
// opt in via `Accept: text/event-stream` get a long-lived
// `text/event-stream` connection we use to push server-initiated
// JSON-RPC notifications. We immediately emit a hello notification
// (server info) so the client knows the stream is alive, then
// heartbeat every 15s to keep middleboxes from closing the connection.
// The stream stays open until the client disconnects; the heartbeat
// timer is cleared on `req.close` so we don't leak intervals.
const SSE_HEARTBEAT_MS = 15_000;
mcpHttpRouter.get('/mcp', (req: Request, res: Response) => {
  const accept = (req.headers['accept'] ?? '').toLowerCase();
  if (!accept.includes('text/event-stream')) {
    res.status(405).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'GET not supported on /mcp — use POST for JSON-RPC requests, or send `Accept: text/event-stream` for the streamable-HTTP SSE variant' },
    });
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable nginx buffering when proxied
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  // Hello event — identifies the server so MCP clients can show which
  // llmhive instance the stream is bound to.
  const hello = {
    jsonrpc: '2.0',
    method: 'notifications/server-info',
    params: { serverInfo: getMcpServerInfo() },
  };
  res.write(`event: message\ndata: ${JSON.stringify(hello)}\n\n`);

  // Heartbeat comments (lines starting with `:` are ignored by EventSource
  // clients but keep the TCP connection warm through proxies).
  const heartbeat = setInterval(() => {
    res.write(`: heartbeat ${Date.now()}\n\n`);
  }, SSE_HEARTBEAT_MS);

  req.on('close', () => {
    clearInterval(heartbeat);
  });
});
