// HuggingFace Inference API image generation -- free tier with HF token.
//
// The HF Inference API (https://api-inference.huggingface.co) serves
// many image models. The free tier is gated by a per-account rate
// limit and slow-load times on cold models, but it works without
// a credit card. The operator pastes a HuggingFace token (read scope
// is enough) into the dashboard; the proxy sends it as
// `Authorization: Bearer <token>`.
//
// We support two popular models out of the box:
//   - stabilityai/stable-diffusion-xl-base-1.0  (SDXL)
//   - black-forest-labs/FLUX.1-schnell          (FLUX schnell)
//
// HF returns the image as raw bytes in the response body, not a
// URL. We base64-encode and return as a data: URL the same way
// Pollinations does -- the alternative (re-hosting) is out of
// scope for the proxy.

import type { ImageGenerationRequest, ImageGenerationResponse, ImageModel } from '@freellmapi/shared/types.js'
import { ImageProvider, fetchWithTimeout, providerHttpError, unknownModelError } from './image-base.js'

interface ModelSpec {
  url: string
  width: number
  height: number
  /** Some HF models want a `parameters` field, others want `inputs` */
  useParameters: boolean
}

const MODELS: Record<string, ModelSpec> = {
  'huggingface-sdxl': {
    url: 'https://api-inference.huggingface.co/models/stabilityai/stable-diffusion-xl-base-1.0',
    width: 1024,
    height: 1024,
    useParameters: true,
  },
  'huggingface-flux-schnell': {
    // FLUX.1-schnell is the smaller, faster sibling of FLUX.1-dev. Free
    // on the HF Inference API. URL is per-model.
    url: 'https://api-inference.huggingface.co/models/black-forest-labs/FLUX.1-schnell',
    width: 1024,
    height: 1024,
    useParameters: true,
  },
}

export class HuggingFaceImageProvider implements ImageProvider {
  readonly platform = 'huggingface' as const
  readonly name = 'HuggingFace'

  async validateKey(apiKey: string): Promise<boolean> {
    // HF uses a free read-scope token. /whoami-v2 returns 200 with
    // valid; 401 otherwise. We also accept non-empty keys without
    // network round-trip if HF is unreachable (offline dev).
    if (!apiKey || apiKey.length < 8) return false
    try {
      const res = await fetchWithTimeout(
        'https://huggingface.co/api/whoami-v2',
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
    const n = clampN(req.n ?? 1)
    const body = spec.useParameters
      ? { inputs: req.prompt, parameters: { width: w, height: h, num_inference_steps: 4 } }
      : { inputs: req.prompt }
    // HF returns one image per call; we run n calls in parallel.
    const dataUrls = await Promise.all(
      Array.from({ length: n }, async () => {
        const res = await fetchWithTimeout(
          spec.url,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          },
          this.platform,
          60_000, // HF cold loads can be 30s+
        )
        if (!res.ok) {
          const err = await res.text().catch(() => '')
          throw providerHttpError(res, `huggingface ${res.status}: ${err.slice(0, 200)}`)
        }
        const ct = res.headers.get('content-type') || 'image/jpeg'
        const buf = Buffer.from(await res.arrayBuffer())
        return `data:${ct};base64,${buf.toString('base64')}`
      }),
    )
    return {
      created: Math.floor(Date.now() / 1000),
      data: dataUrls.map((b64_json) => ({ b64_json })),
      model,
      platform: this.platform,
    }
  }
}

function clampN(n: number): number {
  if (!Number.isFinite(n) || n < 1) return 1
  if (n > 2) return 2 // HF free tier is rate-limited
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
