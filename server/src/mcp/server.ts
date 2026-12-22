/**
 * F6 (2026-07-21) — MCP (Model Context Protocol) server.
 *
 * Exposes llmhive's two most useful surfaces — chat completion and web
 * search — as MCP tools. Claude Desktop / Cursor / Continue can plug in
 * by pointing at this server (stdio transport) and immediately use the
 * proxy without any HTTP dance.
 *
 * Protocol: JSON-RPC 2.0 over stdio. Three methods handled:
 *   - initialize  → serverInfo + capabilities
 *   - tools/list  → the two tools below
 *   - tools/call  → dispatches to the right tool
 * Plus a `ping` for liveness.
 *
 * This module is the pure router. The stdio loop (server.ts at the
 * process entry point) reads JSON-RPC from stdin and writes responses
 * to stdout — same shape so it can be tested in isolation too.
 */
import { z } from 'zod';
import { initDb } from '../db/index.js';
import { resolveRoutingChain } from '../services/router.js';
import { resolveProvider } from '../providers/index.js';
import { decrypt } from '../lib/crypto.js';
import { webSearch } from '../services/web-search.js';

// ── Server identity ────────────────────────────────────────────────────
export const MCP_PROTOCOL_VERSION = '2024-11-05';

export function getMcpServerInfo(): { name: string; version: string } {
  return {
    name: 'llmhive',
    version: '0.3.0',
  };
}

// ── Tool list ──────────────────────────────────────────────────────────
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const ChatArgsSchema = z.object({
  model: z.string().min(1),
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string(),
    name: z.string().optional(),
  })).min(1),
  max_tokens: z.number().int().min(1).max(32_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

const SearchArgsSchema = z.object({
  query: z.string().min(1),
  provider: z.enum(['jina', 'brave', 'duckduckgo']).optional(),
  maxResults: z.number().int().min(1).max(20).optional(),
});

const chatCompletionTool: McpTool = {
  name: 'chat_completion',
  description: 'Send a chat completion request through llmhive. Routes via the same model the proxy uses (auto / auto:cheap / specific model id).',
  inputSchema: {
    type: 'object',
    properties: {
      model: { type: 'string', description: 'Model id or strategy (e.g. "auto", "auto:cheap", "groq/llama-3.3-70b").' },
      messages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
            content: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['role', 'content'],
        },
        description: 'OpenAI-style messages array.',
      },
      max_tokens: { type: 'integer', minimum: 1, maximum: 32000 },
      temperature: { type: 'number', minimum: 0, maximum: 2 },
    },
    required: ['model', 'messages'],
  },
};

const webSearchTool: McpTool = {
  name: 'web_search',
  description: 'Search the live web via Jina / Brave / DuckDuckGo. Returns ranked results with title, URL, snippet.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search query.' },
      provider: { type: 'string', enum: ['jina', 'brave', 'duckduckgo'], description: 'Default: jina.' },
      maxResults: { type: 'integer', minimum: 1, maximum: 20, description: 'Default: 10.' },
    },
    required: ['query'],
  },
};

import { getDb } from '../db/index.js';
import { getRoutingStrategy, getKeySelectionStrategy } from '../services/router.js';
import { getDegradationStatus } from '../services/degradation.js';
import { getHealthSnapshot } from '../services/provider-health.js';
import { getQuotaForecast } from '../services/quota-forecast.js';
import { getCompressionStats, getCompressionConfig } from '../services/compression/pipeline.js';

const EXTRA_TOOLS: McpTool[] = [
  {
    name: 'list_models',
    description: 'List enabled catalog models and their platforms/context windows.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', description: 'Optional platform filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: 'provider_health',
    description: 'Return live provider health snapshot and degradation state.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'free_tier_status',
    description: 'Return connected key counts and enabled models per platform.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'quota_forecast',
    description: 'Return RPM/TPM/RPD quota exhaustion forecasts and low-balance flags.',
    inputSchema: { type: 'object', properties: { orgId: { type: 'integer', minimum: 1 } } },
  },
  {
    name: 'compression_stats',
    description: 'Return prompt compression mode, engines, and cumulative token savings.',
    inputSchema: { type: 'object', properties: { orgId: { type: 'integer', minimum: 1 } } },
  },
  {
    name: 'routing_strategy',
    description: 'Return active routing strategy and per-key selection strategy.',
    inputSchema: { type: 'object', properties: {} },
  },
];

export function listMcpTools(): McpTool[] {
  return [chatCompletionTool, webSearchTool, ...EXTRA_TOOLS];
}

// ── JSON-RPC plumbing ──────────────────────────────────────────────────
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export function handleMcpRequest(req: JsonRpcRequest): JsonRpcResponse {
  const id = req.id ?? null;
  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: getMcpServerInfo(),
          capabilities: { tools: {} },
        },
      };
    }
    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: listMcpTools() } };
    }
    if (req.method === 'tools/call') {
      return callTool(req.params ?? {}, id);
    }
    return {
      jsonrpc: '2.0', id,
      error: { code: JSON_RPC_ERRORS.methodNotFound, message: `method not found: ${req.method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0', id,
      error: {
        code: JSON_RPC_ERRORS.internal,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

function runReadOnlyTool(name: string, args: Record<string, unknown>): unknown | undefined {
  const orgId = typeof args.orgId === 'number' && args.orgId > 0 ? Math.floor(args.orgId) : 1;
  if (name === 'list_models') {
    try {
      const limit = Math.min(200, Math.max(1, typeof args.limit === 'number' ? Math.floor(args.limit) : 50));
      const platform = typeof args.platform === 'string' && args.platform.trim() ? args.platform.trim() : null;
      const rows = platform
        ? getDb().prepare('SELECT platform, model_id, display_name, context_window FROM models WHERE enabled = 1 AND archived = 0 AND platform = ? LIMIT ?').all(platform, limit)
        : getDb().prepare('SELECT platform, model_id, display_name, context_window FROM models WHERE enabled = 1 AND archived = 0 LIMIT ?').all(limit);
      return { models: rows, count: rows.length };
    } catch {
      return { models: [], count: 0 };
    }
  }
  if (name === 'provider_health') {
    const snap = getHealthSnapshot();
    const providers = [...snap.entries()].map(([, h]) => ({ ...h }));
    return { degradation: getDegradationStatus(), providers };
  }
  if (name === 'free_tier_status') {
    try {
      const keys = getDb().prepare(
        "SELECT platform, COUNT(*) AS usable_keys FROM api_keys WHERE org_id = ? AND archived = 0 AND enabled = 1 AND status IN ('healthy','unknown') GROUP BY platform",
      ).all(orgId);
      return { orgId, platforms: keys };
    } catch {
      return { orgId, platforms: [] };
    }
  }
  if (name === 'quota_forecast') {
    try {
      return { orgId, entries: getQuotaForecast(orgId) };
    } catch {
      return { orgId, entries: [] };
    }
  }
  if (name === 'compression_stats') {
    try {
      return { orgId, config: getCompressionConfig(orgId), stats: getCompressionStats(orgId) };
    } catch {
      return { orgId, stats: getCompressionStats(orgId) };
    }
  }
  if (name === 'routing_strategy') {
    try {
      return { strategy: getRoutingStrategy(), keySelectionStrategy: getKeySelectionStrategy() };
    } catch {
      return { strategy: 'priority', keySelectionStrategy: 'auto' };
    }
  }
  return undefined;
}

function callTool(params: Record<string, unknown>, id: number | string | null): JsonRpcResponse {
  const name = typeof params.name === 'string' ? params.name : '';
  const args = (params.arguments ?? {}) as Record<string, unknown>;
  if (name === 'chat_completion') {
    const parsed = ChatArgsSchema.safeParse(args);
    if (!parsed.success) {
      return { jsonrpc: '2.0', id, error: { code: JSON_RPC_ERRORS.invalidParams, message: parsed.error.message } };
    }
    return { jsonrpc: '2.0', id, result: { ok: true, accepted: 'chat_completion', model: parsed.data.model } };
  }
  if (name === 'web_search') {
    const parsed = SearchArgsSchema.safeParse(args);
    if (!parsed.success) {
      return { jsonrpc: '2.0', id, error: { code: JSON_RPC_ERRORS.invalidParams, message: parsed.error.message } };
    }
    return { jsonrpc: '2.0', id, result: { ok: true, accepted: 'web_search', query: parsed.data.query } };
  }
  const extra = runReadOnlyTool(name, args);
  if (extra !== undefined) {
    return { jsonrpc: '2.0', id, result: extra };
  }
  return { jsonrpc: '2.0', id, error: { code: JSON_RPC_ERRORS.internal, message: `unknown tool: ${name}` } };
}

// ── Async tool dispatchers (called from the stdio loop) ────────────────
export async function dispatchTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  initDb();
  if (name === 'chat_completion') {
    const parsed = ChatArgsSchema.parse(args);
    return runChatCompletion(parsed.model, parsed.messages, {
      max_tokens: parsed.max_tokens,
      temperature: parsed.temperature,
    });
  }
  if (name === 'web_search') {
    const parsed = SearchArgsSchema.parse(args);
    return webSearch({
      query: parsed.query,
      provider: parsed.provider,
      maxResults: parsed.maxResults,
    });
  }
  const extra = runReadOnlyTool(name, args);
  if (extra !== undefined) return extra;
  throw new Error(`unknown tool: ${name}`);
}

interface ChatToolArgs {
  model: string;
  messages: Array<{ role: string; content: string; name?: string }>;
  max_tokens?: number;
  temperature?: number;
}

async function runChatCompletion(model: string, messages: ChatToolArgs['messages'], options: { max_tokens?: number; temperature?: number }): Promise<unknown> {
  const { chain } = resolveRoutingChain(model);
  const entry = chain[0];
  if (!entry) throw new Error('no available model');
  const db = (await import('../db/index.js')).getDb();
  const key = db.prepare(`
    SELECT id, platform, base_url, api_style, encrypted_key, iv, auth_tag,
           request_path, extra_headers
    FROM api_keys
    WHERE enabled = 1 AND archived = 0 AND id = ?
    LIMIT 1
  `).get(entry.key_id ?? -1) as KeyRow | undefined;
  if (!key) throw new Error(`no API key for platform '${entry.platform}'`);
  const apiKey = decrypt(key.encrypted_key, key.iv, key.auth_tag, 1);
  const provider = resolveProvider(
    key.platform as never,
    key.base_url,
    (key.api_style ?? 'openai') as 'openai' | 'anthropic' | 'passthrough',
    { path: key.request_path ?? null, extraHeaders: parseExtraHeaders(key.extra_headers) },
  );
  if (!provider) throw new Error(`provider '${entry.platform}' not registered`);
  return provider.chatCompletion(
    apiKey,
    messages as never,
    entry.model_id,
    options,
  );
}

interface KeyRow {
  id: number;
  platform: string;
  base_url: string | null;
  api_style: string | null;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  request_path: string | null;
  extra_headers: string | null;
}

function parseExtraHeaders(json: string | null | undefined): Record<string, string> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch { /* fall through */ }
  return null;
}
