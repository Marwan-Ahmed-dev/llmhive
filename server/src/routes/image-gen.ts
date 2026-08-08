// Phase 11 multi-modal (2026-07-20) -- image generation endpoint.
//
// OpenAI DALL-E wire-compatible. Accepts the standard
// { model, prompt, n, size, response_format, ... } body and returns
// { created, data: [{ url | b64_json }] } in the OpenAI shape.
//
// Key resolution: an explicit platform hint in the body wins;
// otherwise we look at the model id prefix. The first enabled
// image provider for that platform is used. No api_keys row is
// required for Pollinations (anonymous); for the other three, the
// operator adds a key on the Keys page and we look it up by
// platform.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getImageProvider, platformForModel } from '../providers/image/index.js';
import { decrypt } from '../lib/crypto.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { recordRateLimitHit, recordSuccess } from '../services/router.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import type { ImageGenerationRequest, ImageGenerationResponse, ImageModel, ImagePlatform } from '@freellmapi/shared/types.js';

export const imageGenRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

const ImageRequestSchema = z.object({
  prompt: z.string().min(1).max(8000),
  model: z.string().optional(),
  n: z.number().int().min(1).max(4).optional(),
  size: z.string().regex(/^\d+x\d+$/).optional(),
  quality: z.enum(['standard', 'hd']).optional(),
  response_format: z.enum(['url', 'b64_json']).optional(),
  user: z.string().optional(),
  // Internal: pin a specific platform (for tests + power users who
  // want to override the model id prefix).
  platform: z.enum(['pollinations', 'huggingface', 'fal', 'replicate']).optional(),
});

imageGenRouter.post('/images/generations', handle(async (req, res) => {
  const parsed = ImageRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        message: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
        type: 'invalid_request_error',
      },
    });
    return;
  }
  const body = parsed.data;
  const model = (body.model || 'pollinations-flux') as ImageModel;
  // Resolve platform: explicit body.platform > model id prefix.
  const platform: ImagePlatform | null = body.platform ?? platformForModel(model);
  if (!platform) {
    res.status(400).json({
      error: {
        message: `Unknown image model '${model}'. Use a model id prefixed with pollinations- / huggingface- / fal- / replicate-, or pass the 'platform' field.`,
        type: 'invalid_request_error',
      },
    });
    return;
  }
  const provider = getImageProvider(platform);
  if (!provider) {
    res.status(400).json({ error: { message: `No provider for platform '${platform}'`, type: 'invalid_request_error' } });
    return;
  }
  // Key resolution. Pollinations is anonymous (any non-empty sentinel
  // works); the others need a real key.
  const orgId = req.orgId ?? 1;
  const apiKey = lookupKey(platform, orgId);
  if (!apiKey && platform !== 'pollinations') {
    res.status(401).json({
      error: {
        message: `No API key configured for image provider '${platform}'. Add one on the Keys page.`,
        type: 'auth_error',
      },
    });
    return;
  }
  // Optional response_format downgrade: if the caller asked for url
  // but Pollinations/HF only produce bytes, we base64-encode the
  // bytes and return as data: URLs (matches the OpenAI b64_json
  // mode). The user-friendly 'url' format is supported when the
  // provider actually returns URLs (fal, Replicate).
  const want = body.response_format || (platform === 'fal' || platform === 'replicate' ? 'url' : 'b64_json');
  const fullReq: ImageGenerationRequest = {
    prompt: body.prompt,
    model,
    n: body.n,
    size: body.size,
    quality: body.quality,
    response_format: want,
    user: body.user,
    platform,
  }
  const startedAt = Date.now();
  try {
    const out: ImageGenerationResponse = await provider.generate(apiKey || 'anonymous', fullReq, model);
    recordRequest(platform, model, null, orgId);
    recordTokens(platform, model, null, orgId, estimateTokens(body.prompt));
    recordSuccess(0);
    res.setHeader('X-Image-Platform', platform);
    res.setHeader('X-Image-Model', model);
    res.setHeader('X-Image-Latency-Ms', String(Date.now() - startedAt));
    res.json(out);
  } catch (err: any) {
    const safe = sanitizeProviderErrorMessage(err?.message);
    setCooldown(platform, model, null, getCooldownDurationForLimit(platform, model, null, orgId, { rpd: null, tpd: null }, err?.retryAfterMs));
    recordRateLimitHit(0);
    res.status(502).json({ error: { message: safe, type: 'api_error' } });
  }
}));

function lookupKey(platform: ImagePlatform, orgId: number): string | null {
  // Map image-platform -> platform id used in api_keys.platform.
  // We store the same id (pollinations, huggingface, fal, replicate)
  // so a single row covers both chat and image use of the same key.
  const db = getDb();
  const row = db.prepare(`
    SELECT id, encrypted_key, iv, auth_tag
      FROM api_keys
     WHERE org_id = ? AND platform = ? AND enabled = 1 AND status IN ('healthy', 'unknown', 'rate_limited')
     ORDER BY created_at DESC
     LIMIT 1
  `).get(orgId, platform) as { id: number; encrypted_key: string; iv: string; auth_tag: string } | undefined;
  if (!row) return null;
  try {
    return decrypt(row.encrypted_key, row.iv, row.auth_tag, orgId);
  } catch {
    return null;
  }
}

function estimateTokens(prompt: string): number {
  return Math.max(1, Math.ceil(prompt.length / 4));
}
