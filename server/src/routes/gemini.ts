import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import { timingSafeStringEqual } from '../middleware/unifiedKeyShared.js';
import { setUnifiedRequestOrg } from '../middleware/unifiedKey.js';
import { routeRequest, resolveRoutingChain, recordRateLimitHit, recordSuccess } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { geminiToOpenAI, openAIToGemini, estimateGeminiTokens, type GeminiGenerateRequest } from '../services/gemini-map.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import { isPiiRedactionEnabled, maybeRedactChatMessages } from '../lib/pii-redaction.js';

export const geminiRouter = Router();

function extractGeminiKey(req: Request): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const goog = req.headers['x-goog-api-key'];
  if (typeof goog === 'string' && goog.trim()) return goog.trim();
  if (typeof req.query.key === 'string' && req.query.key.trim()) return req.query.key.trim();
  return '';
}

geminiRouter.use((req: Request, res: Response, next) => {
  const token = extractGeminiKey(req);
  if (!token || !timingSafeStringEqual(token, getUnifiedApiKey())) {
    res.status(401).json({
      error: {
        code: 401,
        message: 'API key not valid. Please pass a valid key via Authorization: Bearer, x-goog-api-key, or ?key=.',
        status: 'UNAUTHENTICATED',
      },
    });
    return;
  }
  setUnifiedRequestOrg(req);
  next();
});

// GET /v1beta/models
geminiRouter.get('/models', (_req: Request, res: Response) => {
  const rows = getDb().prepare(`
    SELECT model_id, display_name, context_window
      FROM models
     WHERE enabled = 1 AND archived = 0
     ORDER BY intelligence_rank ASC, id ASC
  `).all() as Array<{ model_id: string; display_name: string; context_window: number | null }>;

  res.json({
    models: [
      {
        name: 'models/auto',
        baseModelId: 'auto',
        version: '1.0',
        displayName: 'Auto Router',
        description: 'Routes automatically across configured free LLM providers',
        inputTokenLimit: 128000,
        outputTokenLimit: 8192,
        supportedGenerationMethods: ['generateContent', 'streamGenerateContent', 'countTokens'],
      },
      ...rows.map(r => ({
        name: `models/${r.model_id}`,
        baseModelId: r.model_id,
        version: '1.0',
        displayName: r.display_name,
        description: r.display_name,
        inputTokenLimit: r.context_window ?? 32768,
        outputTokenLimit: 8192,
        supportedGenerationMethods: ['generateContent', 'streamGenerateContent', 'countTokens'],
      })),
    ],
  });
});

// POST /v1beta/models/:modelAction (e.g. models/gemini-2.5-flash:generateContent)
geminiRouter.post('/models/:modelAction', async (req: Request, res: Response) => {
  const raw = String(req.params.modelAction ?? '');
  const colonIdx = raw.lastIndexOf(':');
  if (colonIdx <= 0) {
    res.status(400).json({ error: { code: 400, message: `Invalid model action '${raw}'`, status: 'INVALID_ARGUMENT' } });
    return;
  }
  const modelId = raw.slice(0, colonIdx);
  const action = raw.slice(colonIdx + 1);
  const body = (req.body ?? {}) as GeminiGenerateRequest;
  const orgId = req.orgId ?? 1;

  if (action === 'countTokens') {
    res.json({ totalTokens: estimateGeminiTokens(body) });
    return;
  }

  if (action !== 'generateContent' && action !== 'streamGenerateContent') {
    res.status(404).json({ error: { code: 404, message: `Unsupported action '${action}'`, status: 'NOT_FOUND' } });
    return;
  }

  const mapped = geminiToOpenAI(body);
  const messages = isPiiRedactionEnabled(orgId)
    ? maybeRedactChatMessages(orgId, mapped.messages)
    : mapped.messages;

  const isAuto = modelId === 'auto' || modelId.startsWith('auto:');
  let preferredModelId: number | undefined;
  let chain;
  if (isAuto) {
    chain = resolveRoutingChain(modelId).chain;
  } else {
    const row = getDb().prepare('SELECT id FROM models WHERE model_id = ? AND enabled = 1 AND archived = 0 LIMIT 1').get(modelId) as { id: number } | undefined;
    if (!row) {
      res.status(404).json({ error: { code: 404, message: `Model '${modelId}' not found`, status: 'NOT_FOUND' } });
      return;
    }
    preferredModelId = row.id;
  }

  const estimatedTokens = estimateGeminiTokens(body);
  let route;
  try {
    route = routeRequest(estimatedTokens, undefined, preferredModelId, false, Boolean(mapped.options.tools?.length), undefined, chain, false, orgId);
  } catch (err: unknown) {
    const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
    res.status(429).json({ error: { code: 429, message: msg, status: 'RESOURCE_EXHAUSTED' } });
    return;
  }

  if (action === 'streamGenerateContent') {
    const altSse = String(req.query.alt ?? '').toLowerCase() === 'sse';
    const collected: unknown[] = [];
    if (altSse) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }
    try {
      let outChars = 0;
      for await (const chunk of route.provider.streamChatCompletion(route.apiKey, messages, route.modelId, {
        ...mapped.options,
        quotaContext: { keyId: route.keyId, orgId },
      })) {
        const delta = chunk.choices?.[0]?.delta?.content;
        const text = typeof delta === 'string' ? delta : '';
        if (!text) continue;
        outChars += text.length;
        const frame = {
          candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
          modelVersion: route.modelId,
        };
        if (altSse) res.write(`data: ${JSON.stringify(frame)}\n\n`);
        else collected.push(frame);
      }
      recordRequest(route.platform, route.modelId, route.keyId, orgId);
      recordTokens(route.platform, route.modelId, route.keyId, orgId, estimatedTokens + Math.ceil(outChars / 4));
      recordSuccess(route.modelDbId);
      if (altSse) res.end();
      else res.json(collected);
    } catch (err: unknown) {
      const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
      setCooldown(
        route.platform, route.modelId, route.keyId,
        getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId, { rpd: route.rpdLimit, tpd: route.tpdLimit }),
      );
      recordRateLimitHit(route.modelDbId);
      if (altSse) {
        res.write(`data: ${JSON.stringify({ error: { code: 502, message: msg, status: 'INTERNAL' } })}\n\n`);
        res.end();
      } else {
        res.status(502).json({ error: { code: 502, message: msg, status: 'INTERNAL' } });
      }
    }
    return;
  }

  try {
    const resp = await route.provider.chatCompletion(route.apiKey, messages, route.modelId, {
      ...mapped.options,
      quotaContext: { keyId: route.keyId, orgId },
    });
    const total = resp.usage?.total_tokens ?? 0;
    recordRequest(route.platform, route.modelId, route.keyId, orgId);
    recordTokens(route.platform, route.modelId, route.keyId, orgId, total);
    recordSuccess(route.modelDbId);
    res.setHeader('X-Routed-Via', `${route.platform}/${route.modelId}`);
    res.json(openAIToGemini(resp));
  } catch (err: unknown) {
    const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
    setCooldown(
      route.platform, route.modelId, route.keyId,
      getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId, { rpd: route.rpdLimit, tpd: route.tpdLimit }),
    );
    recordRateLimitHit(route.modelDbId);
    res.status(502).json({ error: { code: 502, message: msg, status: 'INTERNAL' } });
  }
});
