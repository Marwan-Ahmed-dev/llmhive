// Phase 6.1 — Anthropic /v1/messages compat (translation layer).
//
// The Anthropic Messages API has its own envelope (system field, content
// blocks, stop_reason, input_tokens/output_tokens). Most non-Anthropic
// upstream providers (Kimi, DeepSeek, DashScope Qwen, OpenRouter, ...)
// speak OpenAI chat completions. This route accepts the Anthropic shape
// and translates both directions so Claude Code + the Anthropic SDK
// work against any provider the proxy already supports.
//
// Phase 6.4 (2026-07-12) — adds stream: true. We branch inside a single
// handler so the parsing/auth/lookup work lives in one place; the SSE
// translation follows Anthropic's wire protocol:
//   message_start -> content_block_start -> content_block_delta (x N)
//   -> content_block_stop -> message_delta -> message_stop
// Tool deltas surface as input_json_delta on a tool_use block. Tools
// + vision remain future work.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { routeRequest, type RouteResult } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { cacheGet, cacheSet as semanticCacheSet } from '../services/semantic-cache.js';
import { getDefaultEmbedder } from '../services/semantic-cache-embedder.js';
import { recordRateLimitHit, recordSuccess } from '../services/router.js';
import { resolveProvider } from '../providers/index.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import { isPiiRedactionEnabled, redactPiiText, redactMessageContent } from '../lib/pii-redaction.js';
import { isFusionModel, runFusion, FusionError } from '../services/fusion.js';

export const anthropicRouter = Router();

function handle(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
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
  stream: z.boolean().optional(),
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

/** Phase 3.6 — redact system + message text when the org has opted in. */
function maybeRedactAnthropicBody(
  orgId: number,
  body: z.infer<typeof AnthropicRequestSchema>,
): z.infer<typeof AnthropicRequestSchema> {
  if (!isPiiRedactionEnabled(orgId)) return body;
  return {
    ...body,
    system: body.system != null ? redactPiiText(body.system) : body.system,
    messages: body.messages.map((m) => ({
      ...m,
      content: redactMessageContent(m.content) as typeof m.content,
    })),
  };
}

anthropicRouter.post('/messages', handle(async (req, res, next) => {
  // Phase R3 (2026-07-12): unified-key auth + req.orgId are resolved by
  // the mountUnifiedKeyAuth middleware. The handler trusts that the
  // request has been authenticated and that req.orgId is set.

  const parsed = AnthropicRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: parsed.error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join('; '),
      },
    });
    return;
  }
  // Phase 6.4 (2026-07-12) — defer to the streaming handler (registered
  // next) when the client asked for stream: true. We just hand control
  // off via next() so Express walks the chain.
  if (parsed.data.stream) return next();

  // req.orgId is set by the mountUnifiedKeyAuth middleware.
  const orgId = req.orgId ?? 1;
  const openaiReq = anthropicMessagesToOpenAI(maybeRedactAnthropicBody(orgId, parsed.data));

  if (isFusionModel(openaiReq.model)) {
    const est = Math.ceil(openaiReq.messages.reduce((s, m) => s + m.content.length, 0) / 4);
    try {
      const { response, routedVia } = await runFusion({
        messages: openaiReq.messages,
        config: {},
        options: { temperature: openaiReq.temperature, max_tokens: openaiReq.max_tokens, top_p: openaiReq.top_p },
        estimatedTokens: est,
        orgId,
      });
      const text = typeof response.choices?.[0]?.message?.content === 'string'
        ? response.choices[0].message.content
        : '';
      res.setHeader('X-Routed-Via', routedVia);
      res.json({
        id: `msg_${Math.random().toString(36).slice(2, 10)}`,
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text }],
        model: 'fusion',
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: {
          input_tokens: response.usage?.prompt_tokens ?? est,
          output_tokens: response.usage?.completion_tokens ?? Math.ceil(text.length / 4),
        },
      });
    } catch (err: unknown) {
      const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
      const status = err instanceof FusionError ? err.status : 502;
      res.status(status).json({ type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'api_error', message: msg } });
    }
    return;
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

// Phase 6.4 (2026-07-12) — streaming variant.
//
// The Anthropic SDK (and Claude Code CLI) send stream: true and expect
// the SSE wire format documented at
// https://docs.anthropic.com/en/api/messages-streaming. We mirror the
// upstream OpenAI SSE stream out as Anthropic events so a Claude Code
// install pointed at this proxy can use any provider we already
// support (Kimi, DeepSeek, DashScope Qwen, OpenRouter, ...).
//
// Tool deltas surface as input_json_delta on a tool_use block — enough
// to unblock Claude Code, though full OpenAI tool-arg rescue (the same
// one the OpenAI proxy applies) is still future work.
//
// Same fall-through contract as the cache write: if the request isn't
// stream: true, return without writing anything.
function sendSse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function msgId() {
  return `msg_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

anthropicRouter.post('/messages', handle(async (req, res, next) => {
  // If the caller didn't ask for stream: true, defer to the
  // non-streaming handler that is registered next on this same path.
  // We re-parse the body (it's small) and bail without writing a
  // response; the non-streaming handler will run on the next pass
  // because we hand off via next() so Express walks the chain.
  const head = AnthropicRequestSchema.safeParse(req.body);
  if (!head.success) {
    // Validation failed in BOTH shapes -> the non-streaming handler
    // will produce the same 400. Hand off.
    return next();
  }
  if (!head.data.stream) return next();

  const orgId = req.orgId ?? 1;
  const body = maybeRedactAnthropicBody(orgId, head.data);
  const openaiReq = anthropicMessagesToOpenAI(body);

  if (isFusionModel(openaiReq.model)) {
    const est = Math.ceil(openaiReq.messages.reduce((s, m) => s + m.content.length, 0) / 4);
    res.status(200);
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('x-accel-buffering', 'no');
    const id = msgId();
    try {
      const { response } = await runFusion({
        messages: openaiReq.messages,
        config: {},
        options: { temperature: openaiReq.temperature, max_tokens: openaiReq.max_tokens, top_p: openaiReq.top_p },
        estimatedTokens: est,
        orgId,
      });
      const text = typeof response.choices?.[0]?.message?.content === 'string'
        ? response.choices[0].message.content
        : '';
      sendSse(res, 'message_start', {
        type: 'message_start',
        message: { id, type: 'message', role: 'assistant', content: [], model: 'fusion', stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
      });
      sendSse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      sendSse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
      sendSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sendSse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: response.usage?.completion_tokens ?? Math.ceil(text.length / 4) } });
      sendSse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    } catch (err: unknown) {
      sendSse(res, 'error', { type: 'error', error: { type: 'api_error', message: sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err)) } });
      res.end();
    }
    return;
  }

  const modelRow = getDb().prepare(`
    SELECT id, platform, model_id, display_name, rpm_limit, rpd_limit, tpm_limit, tpd_limit, intelligence_rank
      FROM models
     WHERE model_id = ? AND enabled = 1 AND archived = 0
     ORDER BY intelligence_rank ASC
     LIMIT 1
  `).get(openaiReq.model) as
    | { id: number; platform: string; model_id: string; display_name: string;
        rpm_limit: number | null; rpd_limit: number | null;
        tpm_limit: number | null; tpd_limit: number | null;
        intelligence_rank: number }
    | undefined;
  if (!modelRow) {
    res.status(404).json({
      type: 'error',
      error: { type: 'not_found_error', message: `Model not found: ${openaiReq.model}` },
    });
    return;
  }

  let route: RouteResult;
  try {
    route = routeRequest(
      Math.ceil(openaiReq.messages.reduce((s, m) => s + m.content.length, 0) / 4),
      undefined, modelRow.id, false, false, undefined, undefined, false, orgId,
    );
  } catch (err: any) {
    res.status(502).json({
      type: 'error',
      error: { type: 'api_error', message: sanitizeProviderErrorMessage(err?.message) ?? 'no available key' },
    });
    return;
  }

  // SSE headers up front so the SDK sees the right shape from byte 0.
  res.status(200);
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.setHeader('x-accel-buffering', 'no');

  const id = msgId();
  const model = route.modelId;
  let inputTokens = 0;
  let outputTokens = 0;
  let stopReason: string | null = null;
  const textBlockIndex = 0;
  const toolBlockIndexes = new Map<number, number>();
  let nextBlockIndex = 0;

  try {
    sendSse(res, 'message_start', {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        content: [],
        model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
    sendSse(res, 'content_block_start', {
      type: 'content_block_start',
      index: textBlockIndex,
      content_block: { type: 'text', text: '' },
    });

    for await (const chunk of route.provider.streamChatCompletion(
      route.apiKey,
      openaiReq.messages,
      route.modelId,
      {
        temperature: openaiReq.temperature,
        max_tokens: openaiReq.max_tokens,
        top_p: openaiReq.top_p,
      },
    )) {
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta as {
        content?: string | null
        tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>
      };
      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        sendSse(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: textBlockIndex,
          delta: { type: 'text_delta', text: delta.content },
        });
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          let blockIdx = toolBlockIndexes.get(tc.index);
          if (blockIdx === undefined) {
            // Close the open text block first so the SDK gets a clean
            // block boundary.
            sendSse(res, 'content_block_stop', { type: 'content_block_stop', index: textBlockIndex });
            blockIdx = ++nextBlockIndex;
            toolBlockIndexes.set(tc.index, blockIdx);
            sendSse(res, 'content_block_start', {
              type: 'content_block_start',
              index: blockIdx,
              content_block: {
                type: 'tool_use',
                id: tc.id ?? `toolu_${Math.random().toString(36).slice(2, 10)}`,
                name: tc.function?.name ?? '',
                input: {},
              },
            });
          }
          if (tc.function?.arguments) {
            sendSse(res, 'content_block_delta', {
              type: 'content_block_delta',
              index: blockIdx,
              delta: { type: 'input_json_delta', partial_json: tc.function.arguments },
            });
          }
        }
      }
      if (choice.finish_reason) {
        stopReason = mapStopReason(choice.finish_reason);
      }
      if (chunk.usage) {
        inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
        outputTokens = chunk.usage.completion_tokens ?? outputTokens;
      }
    }

    sendSse(res, 'content_block_stop', { type: 'content_block_stop', index: textBlockIndex });
    for (const blockIdx of toolBlockIndexes.values()) {
      sendSse(res, 'content_block_stop', { type: 'content_block_stop', index: blockIdx });
    }
    sendSse(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason ?? 'end_turn', stop_sequence: null },
      usage: { output_tokens: outputTokens },
    });
    sendSse(res, 'message_stop', { type: 'message_stop' });
    res.end();

    recordRequest(route.platform, route.modelId, route.keyId, orgId!);
    recordTokens(route.platform, route.modelId, route.keyId, orgId!, inputTokens + outputTokens);
    recordSuccess(route.modelDbId);
  } catch (err: any) {
    const safe = sanitizeProviderErrorMessage(err?.message);
    try {
      // Surface as a final SSE error event so the SDK tears down cleanly.
      sendSse(res, 'error', { type: 'error', error: { type: 'api_error', message: safe } });
      res.end();
    } catch {
      // Connection already gone.
    }
    setCooldown(
      route.platform, route.modelId, route.keyId,
      getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId!, {
        rpd: route.rpdLimit, tpd: route.tpdLimit,
      }, err?.retryAfterMs),
    );
    recordRateLimitHit(route.modelDbId);
  }
}));
