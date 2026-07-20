// Phase 11 multi-modal (2026-07-20) -- image generation providers.
//
// Each adapter is small and self-contained. They follow the
// BaseProvider pattern loosely (only the methods image generation
// needs), so they don't pollute the chat-completion provider tree.
//
// Supported providers:
//   - Pollinations (anonymous, free, fast, no key)
//   - HuggingFace Inference (free tier with HF token)
//   - fal.ai (free credits on signup, then pay-as-you-go)
//   - Replicate (pay-per-use)
//
// All four accept the OpenAI DALL-E wire shape on input and return
// the OpenAI DALL-E shape on output, so clients using
// client.images.generate work without modification.

import type {
  ImageGenerationRequest,
  ImageGenerationResponse,
  ImagePlatform,
  ImageModel,
} from '@freellmapi/shared/types.js';
import { proxyFetch } from '../../lib/proxy.js';

export interface ImageProvider {
  readonly platform: ImagePlatform
  readonly name: string
  /** Validate the API key. Returns true when the key is accepted. */
  validateKey(apiKey: string): Promise<boolean>
  /** Generate one or more images. Throws on upstream error. */
  generate(apiKey: string, req: ImageGenerationRequest, model: ImageModel): Promise<ImageGenerationResponse>
}

export function providerHttpError(res: Response, message: string): Error {
  const err = new Error(message) as Error & { status?: number; retryAfterMs?: number }
  err.status = res.status
  const ra = res.headers?.get('retry-after')
  if (ra && /^\d+$/.test(ra.trim())) err.retryAfterMs = Number(ra) * 1000
  return err
}

export function unknownModelError(platform: ImagePlatform, model: string): never {
  throw new Error(`${platform} has no model '${model}'`)
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  platform: string,
  timeoutMs = 60_000,
): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await proxyFetch(url, { ...init, signal: controller.signal }, platform as any)
  } finally {
    clearTimeout(timeout)
  }
}
