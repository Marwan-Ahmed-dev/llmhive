// Phase 6.1 — Anthropic /v1/messages compat (translation layer).
//
// The Anthropic Messages API has its own envelope (system field, content
// blocks, stop_reason, input_tokens/output_tokens). Most non-Anthropic
// upstream providers (Kimi, DeepSeek, DashScope Qwen, OpenRouter, ...)
// speak OpenAI chat completions. This route accepts the Anthropic shape
// and translates both directions so Claude Code + the Anthropic SDK
// work against any provider the proxy already supports.
//
// Scope of this slice: text-only, non-streaming. Tools, vision, and
// streaming are layered on top in a follow-up.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getUnifiedApiKey, getDb } from '../db/index.js';
import { routeRequest, type RouteResult } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { cacheGet, cacheSet as semanticCacheSet } from '../services/semantic-cache.js';
import { getDefaultEmbedder } from '../services/semantic-cache-embedder.js';
import { recordRateLimitHit, recordSuccess } from '../services/router.js';
import { resolveProvider } from '../providers/index.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import { timingSafeStringEqual, extractApiToken } from './proxy.js';

export const anthropicRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

// Content block: Anthropic allows { type: 'text' | 'image' | 'tool_use' | 'tool_result', ... }.
// For this slice we only flatten text blocks to plain strings; non-text blocks
// are passed through as-is and will be ignored by the OpenAI provider (which
// is fine for the smoke test — the user gets a 4xx-style failure rather than
// silent miscompilation).
const ContentBlockSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }).passthrough(),
  z.object({}).passthrough(), // catch-all for non-text blocks
]);

const MessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.union([z.string(), z.array(ContentBlockSchema)]),
});

const AnthropicRequestSchema = z.object({
  model: z.string().min(1, 'model is required'),
  max_tokens: z.number().int().positive('max_tokens is required'),
  system: z.string().optional(),
  messages: z.array(MessageSchema).min(1, 'messages must contain at least one entry'),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
});

/** Convert a single Anthropic message content into the OpenAI `content` field. */
function flattenContent(content: string | Array<{ type?: string; text?: string; [k: string]: unknown }>): string {
  if (typeof content === 'string') return content;
  // Concatenate text blocks with a newline. Non-text blocks are skipped
  // (the OpenAI provider will fail to interpret them anyway; the user
  // gets a clear error rather than a silent miss).
  return content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

/** Map OpenAI finish_reason → Anthropic stop_reason. */
function mapStopReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'stop': return 'end_turn';
    case 'length': return 'max_tokens';
    case 'tool_calls':
    case 'function_call': return 'tool_use';
    case 'content_filter': return 'refusal';
    default: return 'end_turn';
  }
}

const PROVIDER_MAP: Record<string, string> = {
  // Allow Anthropic-style model names to map to real upstream ids.
  // Operators can also pass through the underlying model id directly.
  'claude-3-5-sonnet-20241022': 'claude-3-5-sonnet-20241022',
  'claude-3-5-haiku-20241022': 'claude-3-5-haiku-20241022',
  'claude-3-opus-20240229': 'claude-3-opus-20240229',
};

function anthropicMessagesToOpenAI(body: z.infer<typeof AnthropicRequestSchema>) {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  if (body.system) messages.push({ role: 'system', content: body.system });
  for (const m of body.messages) {
    messages.push({ role: m.role, content: flattenContent(m.content) });
  }
  return {
    model: PROVIDER_MAP[body.model] ?? body.model,
    messages,
    max_tokens: body.max_tokens,
    temperature: body.temperature,
    top_p: body.top_p,
  };
}

anthropicRouter.post('/messages', handle(async (req, res) => {
  // Auth — same unified-key path as /v1/chat/completions.
  const token = extractApiToken(req);
  const unifiedKey = getUnifiedApiKey();
  if (!token || !timingSafeStringEqual(token, unifiedKey)) {
    res.status(401).json({
      type: 'error',
      error: { type: 'authentication_error', message: 'Invalid API key' },
    });
    return;
  }

  const parsed = AnthropicRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
      },
    });
    return;
  }
  const openaiReq = anthropicMessagesToOpenAI(parsed.data);

  // Resolve the orgId (same helper the proxy uses — keeps Phase 1.5's
  // per-org rate-limit ledger working).
  let orgId = req.orgId;
  if (orgId === undefined) {
    const db = getDb();
    const keyed = db.prepare(`
      SELECT org_id FROM api_keys
       WHERE org_id IS NOT NULL
       GROUP BY org_id
       ORDER BY COUNT(*) DESC, MAX(id) DESC
       LIMIT 1
    `).get() as { org_id: number } | undefined;
    if (keyed) orgId = keyed.org_id;
    else {
      const personal = db.prepare(
        "SELECT id FROM organizations WHERE name = 'personal' ORDER BY id DESC LIMIT 1"
      ).get() as { id: number } | undefined;
      orgId = personal?.id ?? 1;
    }
  }

  // Find a model row that matches the requested id. We pick the FIRST
  // enabled, healthy model whose model_id equals what the caller asked
  // for — the same lookup the proxy uses.
  const modelRow = getDb().prepare(`
    SELECT id, platform, model_id, display_name, rpm_limit, rpd_limit, tpm_limit, tpd_limit, intelligence_rank
      FROM models
     WHERE model_id = ? AND enabled = 1 AND archived = 0
     ORDER BY intelligence_rank ASC
     LIMIT 1
  `).get(openaiReq.model) as
    { id: number; platform: string; model_id: string; display_name: string;
      rpm_limit: number | null; rpd_limit: number | null;
      tpm_limit: number | null; tpd_limit: number | null;
      intelligence_rank: number } | undefined;
  if (!modelRow) {
    res.status(404).json({
      type: 'error',
      error: { type: 'not_found_error', message: `Model not found: ${openaiReq.model}` },
    });
    return;
  }

  // Find a key for this model.
  const start = Date.now();
  const route = (() => {
    try {
      return routeRequest(
        Math.ceil((openaiReq.messages.reduce((s, m) => s + m.content.length, 0)) / 4),
        undefined, modelRow.id, false, false, undefined, undefined, false, orgId,
      );
    } catch (err: any) {
      res.status(502).json({
        type: 'error',
        error: { type: 'api_error', message: sanitizeProviderErrorMessage(err?.message) ?? 'no available key' },
      });
      return null;
    }
  })();
  if (!route) return;

  // Phase 6.2 — semantic cache. The Anthropic compat route is
  // non-streaming, non-tool-bearing in this slice; cache by
  // (orgId, route.modelId, prompt). On hit, return the cached response
  // with an _cached marker and skip the upstream call. Tool-bearing
  // requests bypass the cache (response depends on tool state, same
  // contract as the other two proxy surfaces).
  const wantsTools = Array.isArray((openaiReq as any).tools) && (openaiReq as any).tools.length > 0;
  const cacheKey = wantsTools ? null : openaiReq.messages.map((m) => `${m.role}:${m.content}`).join('|');
  const embedder = wantsTools ? null : getDefaultEmbedder();
  const cacheHit = cacheKey ? await cacheGet({
    orgId: orgId!,
    model: route.modelId,
    prompt: cacheKey,
    embedder: embedder ?? undefined,
  }) : null;
  if (cacheHit) {
    const cached = cacheHit.response as any;
    if (cached && typeof cached === 'object') {
      cached._cached = true;
      cached._cache_cosine = cacheHit.cosine;
    }
    res.json(cached);
    return;
  }

  try {
    const result = await route.provider.chatCompletion(
      route.apiKey, openaiReq.messages, route.modelId,
      { temperature: openaiReq.temperature, max_tokens: openaiReq.max_tokens, top_p: openaiReq.top_p },
    );
    const choice = result.choices?.[0];
    const text = typeof choice?.message?.content === 'string'
      ? choice.message.content
      : Array.isArray(choice?.message?.content)
        ? choice.message.content.map((b: any) => b?.text ?? '').join('')
        : '';

    const inputTokens = result.usage?.prompt_tokens ?? 0;
    const outputTokens = result.usage?.completion_tokens ?? 0;

    recordRequest(route.platform, route.modelId, route.keyId, orgId!);
    recordTokens(route.platform, route.modelId, route.keyId, orgId!, inputTokens + outputTokens);
    recordSuccess(route.modelDbId);

    const outboundResp = {
      id: `msg_${Math.random().toString(36).slice(2, 10)}`,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      model: route.modelId,
      stop_reason: mapStopReason(choice?.finish_reason),
      stop_sequence: null,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
      },
    };
    // Phase 6.2 — cache write. Fire-and-forget; failures must never
    // break a successful response. Only write if we actually computed
    // a cache key (tool-bearing requests bypass the cache entirely).
    if (cacheKey) {
      semanticCacheSet({
        orgId: orgId!,
        model: route.modelId,
        prompt: cacheKey,
        response: outboundResp,
        embedder: embedder ?? undefined,
      }).catch(() => { /* swallow */ });
    }
    res.json(outboundResp);
  } catch (err: any) {
    const safe = sanitizeProviderErrorMessage(err?.message);
    setCooldown(route.platform, route.modelId, route.keyId,
      getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId!, {
        rpd: route.rpdLimit, tpd: route.tpdLimit,
      }, err?.retryAfterMs));
    recordRateLimitHit(route.modelDbId);
    res.status(502).json({
      type: 'error',
      error: { type: 'api_error', message: safe },
    });
  }
}));
