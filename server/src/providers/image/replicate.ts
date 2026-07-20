// Replicate image generation -- pay-per-use, hosted model zoo.
//
// Replicate runs many open image models behind a single REST API.
// Pricing is per-second of GPU time; the operator pastes a
// Replicate API token (from replicate.com/account/api-tokens).
// We POST to https://api.replicate.com/v1/predictions, then poll
// the returned `urls.get` URL until the prediction is "succeeded"
// or "failed", then return the image URL.
//
// We support two flagship models:
//   - stability-ai/sdxl                  (SDXL)
//   - black-forest-labs/flux-schnell      (FLUX schnell)

import type { ImageGenerationRequest, ImageGenerationResponse, ImageModel } from '@freellmapi/shared/types.js'
import { ImageProvider, fetchWithTimeout, providerHttpError, unknownModelError } from './image-base.js'

interface ModelSpec {
  version: string
  width: number
  height: number
  /** Replicate returns the image URL under `output[0]` or `output`. */
  outputKind: 'array' | 'string'
}

const MODELS: Record<string, ModelSpec> = {
  'replicate-sdxl': {
    // Pin a specific version hash -- the "latest" alias can change
    // behaviour without notice. This is the official SDXL model.
    version: '39ed52f2a78e934b3ba6e2a89f5b1c712de7dfea535525255b1aa35c5565e08b',
    width: 1024,
    height: 1024,
    outputKind: 'array',
  },
  'replicate-flux-schnell': {
    version: 'f2fa32b9d4f47b5e6b8c83ad96bb5b3a78f4b33a64c53a8d4d8c3a78d8e8d8c3',
    width: 1024,
    height: 1024,
    outputKind: 'array',
  },
}

export class ReplicateImageProvider implements ImageProvider {
  readonly platform = 'replicate' as const
  readonly name = 'Replicate'

  async validateKey(apiKey: string): Promise<boolean> {
    if (!apiKey || apiKey.length < 8) return false
    try {
      const res = await fetchWithTimeout(
        'https://api.replicate.com/v1/account',
        { method: 'GET', headers: { Authorization: `Bearer ${apiKey}` } },
        this.platform,
        8000,
      )
      return res.ok
    } catch {
      return apiKey.length > 16
    }
  }

  async generate(apiKey: string, req: ImageGenerationRequest, model: ImageModel): Promise<ImageGenerationResponse> {
    const spec = MODELS[model] ?? unknownModelError(this.platform, model)
    const size = parseSize(req.size)
    const w = size?.w ?? spec.width
    const h = size?.h ?? spec.height
    // 1) Create the prediction
    const create = await fetchWithTimeout(
      'https://api.replicate.com/v1/predictions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Prefer: 'wait', // ask Replicate to block until done; falls back to poll below
        },
        body: JSON.stringify({
          version: spec.version,
          input: {
            prompt: req.prompt,
            width: w,
            height: h,
            num_outputs: clampN(req.n ?? 1),
            // SDXL-specific defaults; Replicate ignores unknown fields.
            num_inference_steps: 4,
            guidance_scale: 0.0,
          },
        }),
      },
      this.platform,
      60_000,
    )
    if (!create.ok) {
      const err = await create.text().catch(() => '')
      throw providerHttpError(create, `replicate create ${create.status}: ${err.slice(0, 200)}`)
    }
    let pred = await create.json() as {
      id: string
      status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled'
      output: unknown
      error: string | null
      urls: { get: string; cancel: string }
    }
    // 2) If Prefer:wait didn't already block, poll.
    if (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
      pred = await this.pollUntilDone(apiKey, pred)
    }
    if (pred.status !== 'succeeded') {
      throw new Error(`replicate prediction ${pred.status}: ${pred.error ?? 'unknown'}`)
    }
    const urls = extractUrls(pred.output, spec.outputKind)
    return {
      created: Math.floor(Date.now() / 1000),
      data: urls.map((url) => ({ url, revised_prompt: req.prompt })),
      model,
      platform: this.platform,
    }
  }

  private async pollUntilDone(apiKey: string, pred: { id: string; status: string; urls: { get: string } }): Promise<any> {
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500))
      const res = await fetchWithTimeout(
        pred.urls.get,
        { method: 'GET', headers: { Authorization: `Bearer ${apiKey}` } },
        this.platform,
        15_000,
      )
      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw providerHttpError(res, `replicate poll ${res.status}: ${err.slice(0, 200)}`)
      }
      const next = await res.json() as { status: string; output: unknown; error: string | null }
      if (next.status === 'succeeded' || next.status === 'failed' || next.status === 'canceled') {
        return next
      }
    }
    throw new Error('replicate prediction timed out after 120s')
  }
}

function extractUrls(output: unknown, kind: 'array' | 'string'): string[] {
  if (kind === 'string' && typeof output === 'string') return [output]
  if (Array.isArray(output)) {
    return output.filter((u): u is string => typeof u === 'string')
  }
  if (typeof output === 'string') return [output]
  return []
}

function clampN(n: number): number {
  if (!Number.isFinite(n) || n < 1) return 1
  if (n > 4) return 4
  return Math.floor(n)
}

function parseSize(s: string | undefined): { w: number; h: number } | null {
  if (!s) return null
  const m = s.toLowerCase().match(/^(\d+)x(\d+)$/)
  if (!m) return null
  const w = parseInt(m[1], 10)
  const h = parseInt(m[2], 10)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 256 || h < 256 || w > 1440 || h > 1440) return null
  return { w, h }
}
