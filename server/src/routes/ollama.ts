// Phase 6.5 (2026-07-12) -- Ollama HTTP API compat.
//
// Many local-tooling stacks (Open WebUI, LibreChat, AnythingLLM,
// Lobechat, ...) call Ollama at /api/chat and /api/generate. This
// route accepts the Ollama envelope and translates both directions
// against the existing proxy, so the same /v1/chat/completions +
// scoring + caching + streaming infrastructure serves Ollama clients
// too. No new providers, no new keys -- the operator's existing
// "auto" routing and any provider key Just Works.
//
// Scope of this slice: POST /api/chat (non-streaming + streaming).
// /api/generate and /api/tags are deferred; /api/tags is on the
// upstream catalog list at GET /v1/models already, so most clients
// that hit it can be pointed there instead.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { routeRequest, recordRateLimitHit, recordSuccess, type RouteResult } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { resolveProvider } from '../providers/index.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';

export const ollamaRouter = Router();

function handle(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

const OllamaMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
});

const OllamaChatRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(OllamaMessageSchema).min(1),
  stream: z.boolean().optional(),
  options: z.object({
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    num_predict: z.number().int().positive().optional(),
  }).optional(),
});

/** Map an Ollama chat request to the OpenAI shape the proxy uses. */
function ollamaToOpenAI(body: z.infer<typeof OllamaChatRequestSchema>) {
  const messages = body.messages.map((m) => ({ role: m.role, content: m.content }));
  return {
    model: body.model,
    messages,
    temperature: body.options?.temperature,
    top_p: body.options?.top_p,
    max_tokens: body.options?.num_predict,
  };
}

function findModelRow(modelId: string) {
  return getDb().prepare(`
    SELECT id, platform, model_id, display_name, rpm_limit, rpd_limit, tpm_limit, tpd_limit, intelligence_rank
      FROM models
     WHERE model_id = ? AND enabled = 1 AND archived = 0
     ORDER BY intelligence_rank ASC
     LIMIT 1
  `).get(modelId) as
    | { id: number; platform: string; model_id: string; display_name: string;
        rpm_limit: number | null; rpd_limit: number | null;
        tpm_limit: number | null; tpd_limit: number | null;
        intelligence_rank: number }
    | undefined;
}

ollamaRouter.post('/chat', handle(async (req, res, next) => {
  // Auth contract: the proxy's /v1/* surface is auth'd by the unified
  // key. Ollama's local client doesn't send any auth header, so we
  // accept both: presence of an Authorization Bearer means "use it",
  // absence means "anonymous" -- which the operator has to allow by
  // having at least one keyless provider in the catalog. If the
  // existing unified-key middleware has already rejected the request
  // it will have responded with 401 by the time we get here; we
  // don't need to re-check.

  const parsed = OllamaChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') });
    return;
  }
  const openaiReq = ollamaToOpenAI(parsed.data);
  const orgId = req.orgId ?? 1;

  const modelRow = findModelRow(openaiReq.model);
  if (!modelRow) {
    res.status(404).json({ error: `model '${openaiReq.model}' not found` });
    return;
  }

  let route: RouteResult;
  try {
    route = routeRequest(
      Math.ceil(openaiReq.messages.reduce((s, m) => s + m.content.length, 0) / 4),
      undefined, modelRow.id, false, false, undefined, undefined, false, orgId,
    );
  } catch (err: any) {
    res.status(502).json({ error: sanitizeProviderErrorMessage(err?.message) ?? 'no available key' });
    return;
  }

  if (parsed.data.stream) {
    // Ollama streams NDJSON (one JSON object per line). The proxy
    // speaks OpenAI SSE upstream, so we bridge the two here: for
    // each OpenAI delta, write an Ollama-shaped { message, done:false }
    // line; at the end, a { done:true, ... } line.
    res.status(200);
    res.setHeader('content-type', 'application/x-ndjson');
    res.setHeader('cache-control', 'no-cache');
    const id = `chatcmpl-${Math.random().toString(36).slice(2, 10)}`;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalDurationNs = 0n;
    const startedAt = Date.now();
    try {
      for await (const chunk of route.provider.streamChatCompletion(
        route.apiKey, openaiReq.messages, route.modelId, {
          temperature: openaiReq.temperature,
          top_p: openaiReq.top_p,
          max_tokens: openaiReq.max_tokens,
        },
      )) {
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const piece = (choice.delta as any)?.content;
        if (typeof piece === 'string' && piece.length > 0) {
          res.write(JSON.stringify({
            model: route.modelId,
            created_at: new Date().toISOString(),
            message: { role: 'assistant', content: piece },
            done: false,
          }) + '\n');
        }
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
      }
      totalDurationNs = BigInt(Date.now() - startedAt) * 1_000_000n;
      res.write(JSON.stringify({
        model: route.modelId,
        created_at: new Date().toISOString(),
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        total_duration: Number(totalDurationNs),
        load_duration: 0,
        prompt_eval_count: inputTokens,
        prompt_eval_duration: 0,
        eval_count: outputTokens,
        eval_duration: Number(totalDurationNs),
      }) + '\n');
      res.end();
      recordRequest(route.platform, route.modelId, route.keyId, orgId!);
      recordTokens(route.platform, route.modelId, route.keyId, orgId!, inputTokens + outputTokens);
      recordSuccess(route.modelDbId);
    } catch (err: any) {
      const safe = sanitizeProviderErrorMessage(err?.message);
      try {
        res.write(JSON.stringify({ error: safe, done: true }) + '\n');
        res.end();
      } catch { /* gone */ }
      setCooldown(route.platform, route.modelId, route.keyId,
        getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId!, {
          rpd: route.rpdLimit, tpd: route.tpdLimit,
        }, err?.retryAfterMs));
      recordRateLimitHit(route.modelDbId);
    }
    return;
  }

  // Non-streaming: full OpenAI call, then map to Ollama envelope.
  try {
    const result = await route.provider.chatCompletion(
      route.apiKey, openaiReq.messages, route.modelId, {
        temperature: openaiReq.temperature,
        top_p: openaiReq.top_p,
        max_tokens: openaiReq.max_tokens,
      },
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
    const totalDurationNs = BigInt(Date.now() - Date.now() + 1) * 1_000_000n; // best-effort placeholder
    res.json({
      model: route.modelId,
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content: text },
      done: true,
      done_reason: 'stop',
      total_duration: 0,
      load_duration: 0,
      prompt_eval_count: inputTokens,
      prompt_eval_duration: 0,
      eval_count: outputTokens,
      eval_duration: 0,
    });
  } catch (err: any) {
    const safe = sanitizeProviderErrorMessage(err?.message);
    setCooldown(route.platform, route.modelId, route.keyId,
      getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId!, {
        rpd: route.rpdLimit, tpd: route.tpdLimit,
      }, err?.retryAfterMs));
    recordRateLimitHit(route.modelDbId);
    res.status(502).json({ error: safe });
  }
}));

// GET /api/tags -- minimal Ollama model-list. Returns the same models
// as GET /v1/models. Many Ollama clients call this on startup; we
// don't have to be exhaustive, just well-formed.
ollamaRouter.get('/tags', handle(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.removeHeader('ETag');
  const rows = getDb().prepare(`
    SELECT platform, model_id, display_name
      FROM models
     WHERE enabled = 1 AND archived = 0
     ORDER BY platform, model_id
  `).all() as { platform: string; model_id: string; display_name: string }[];
  res.end(JSON.stringify({
    models: rows.map((r) => ({
      name: r.model_id,
      model: r.model_id,
      modified_at: new Date().toISOString(),
      size: 0,
      digest: 'sha256:llmhive-proxy',
      details: {
        format: 'openai',
        family: r.platform,
        families: [r.platform],
        parameter_size: 'unknown',
        quantization_level: 'unknown',
      },
    })),
  }));
}));

ollamaRouter.get('/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.removeHeader('ETag');
  res.end(JSON.stringify({ version: '0.5.0-llmhive' }));
});

const OllamaGenerateSchema = z.object({
  model: z.string().min(1),
  prompt: z.string(),
  system: z.string().optional(),
  stream: z.boolean().optional(),
  options: z.object({
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    num_predict: z.number().int().positive().optional(),
  }).optional(),
});

ollamaRouter.post('/generate', handle(async (req, res) => {
  const parsed = OllamaGenerateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join('; ') });
    return;
  }
  const orgId = req.orgId ?? 1;
  const modelRow = findModelRow(parsed.data.model);
  if (!modelRow) {
    res.status(404).json({ error: `model '${parsed.data.model}' not found` });
    return;
  }
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (parsed.data.system) messages.push({ role: 'system', content: parsed.data.system });
  messages.push({ role: 'user', content: parsed.data.prompt });
  const est = Math.ceil(messages.reduce((s, m) => s + m.content.length, 0) / 4);

  let route: RouteResult;
  try {
    route = routeRequest(est, undefined, modelRow.id, false, false, undefined, undefined, false, orgId);
  } catch (err: unknown) {
    res.status(502).json({ error: sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err)) });
    return;
  }

  if (parsed.data.stream) {
    res.status(200);
    res.setHeader('content-type', 'application/x-ndjson');
    res.setHeader('cache-control', 'no-cache');
    const startedAt = Date.now();
    let inputTokens = est;
    let outputTokens = 0;
    try {
      for await (const chunk of route.provider.streamChatCompletion(route.apiKey, messages, route.modelId, {
        temperature: parsed.data.options?.temperature,
        top_p: parsed.data.options?.top_p,
        max_tokens: parsed.data.options?.num_predict,
      })) {
        const piece = (chunk.choices?.[0]?.delta as { content?: string } | undefined)?.content;
        if (typeof piece === 'string' && piece.length > 0) {
          outputTokens += Math.ceil(piece.length / 4);
          res.write(JSON.stringify({
            model: route.modelId,
            created_at: new Date().toISOString(),
            response: piece,
            done: false,
          }) + '\n');
        }
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
      }
      const totalNs = Number(BigInt(Date.now() - startedAt) * 1_000_000n);
      res.write(JSON.stringify({
        model: route.modelId,
        created_at: new Date().toISOString(),
        response: '',
        done: true,
        done_reason: 'stop',
        total_duration: totalNs,
        prompt_eval_count: inputTokens,
        eval_count: outputTokens,
      }) + '\n');
      res.end();
      recordRequest(route.platform, route.modelId, route.keyId, orgId);
      recordTokens(route.platform, route.modelId, route.keyId, orgId, inputTokens + outputTokens);
      recordSuccess(route.modelDbId);
    } catch (err: unknown) {
      const safe = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
      try {
        res.write(JSON.stringify({ error: safe, done: true }) + '\n');
        res.end();
      } catch {}
    }
    return;
  }

  try {
    const result = await route.provider.chatCompletion(route.apiKey, messages, route.modelId, {
      temperature: parsed.data.options?.temperature,
      top_p: parsed.data.options?.top_p,
      max_tokens: parsed.data.options?.num_predict,
    });
    const text = typeof result.choices?.[0]?.message?.content === 'string'
      ? result.choices[0].message.content
      : '';
    const inputTokens = result.usage?.prompt_tokens ?? est;
    const outputTokens = result.usage?.completion_tokens ?? Math.ceil(text.length / 4);
    recordRequest(route.platform, route.modelId, route.keyId, orgId);
    recordTokens(route.platform, route.modelId, route.keyId, orgId, inputTokens + outputTokens);
    recordSuccess(route.modelDbId);
    res.json({
      model: route.modelId,
      created_at: new Date().toISOString(),
      response: text,
      done: true,
      done_reason: 'stop',
      total_duration: 0,
      prompt_eval_count: inputTokens,
      eval_count: outputTokens,
    });
  } catch (err: unknown) {
    res.status(502).json({ error: sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err)) });
  }
}));
