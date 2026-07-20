// fal.ai image generation -- free credits, then pay-as-you-go.
//
// fal.ai is a serverless inference platform with a `fal-ai/...`
// model family. They give every new account a small free credit
// grant, then bill by the second. The proxy sends a POST to
// https://fal.run/<model> with { input: {...} } and an API key in
// `Authorization: Key <key>`. The response is a hosted URL the
// caller can fetch.
//
// We support the two flagship models:
//   - fal-ai/flux/schnell   (FLUX schnell)
//   - fal-ai/flux/dev       (FLUX dev, higher quality)

import type { ImageGenerationRequest, ImageGenerationResponse, ImageModel } from '@freellmapi/shared/types.js'
import { ImageProvider, fetchWithTimeout, providerHttpError, unknownModelError } from './image-base.js'

interface ModelSpec {
  endpoint: string
  width: number
  height: number
  /** fal's response shape -- some endpoints return { images: [{url}, ...] },
   *  others return { image: { url } }. */
  imageUrlPath: ('images' | 'image')[]
}

const MODELS: Record<string, ModelSpec> = {
  'fal-flux-schnell': {
    endpoint: 'https://fal.run/fal-ai/flux/schnell',
    width: 1024,
    height: 1024,
    imageUrlPath: ['images'],
  },
  'fal-flux-dev': {
    endpoint: 'https://fal.run/fal-ai/flux/dev',
    width: 1024,
    height: 1024,
    imageUrlPath: ['images'],
  },
}

export class FalImageProvider implements ImageProvider {
  readonly platform = 'fal' as const
  readonly name = 'fal.ai'

  async validateKey(apiKey: string): Promise<boolean> {
    // fal's /rest endpoints are authed with `Key <key>`. /rest/usage
    // is a cheap probe that 401s on bad keys.
    if (!apiKey || apiKey.length < 8) return false
    try {
      const res = await fetchWithTimeout(
        'https://rest.fal.ai/usage',
        { method: 'GET', headers: { Authorization: `Key ${apiKey}` } },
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
    const res = await fetchWithTimeout(
      spec.endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          prompt: req.prompt,
          image_size: { width: w, height: h },
          num_images: n,
          enable_safety_checker: true,
        }),
      },
      this.platform,
      120_000,
    )
    if (!res.ok) {
      const err = await res.text().catch(() => '')
      throw providerHttpError(res, `fal ${res.status}: ${err.slice(0, 200)}`)
    }
    const body = await res.json() as Record<string, unknown>
    // Walk the path until we find a string URL.
    let url: string | undefined
    for (const key of spec.imageUrlPath) {
      const v = body[key] as any
      if (typeof v === 'string') { url = v; break }
      if (Array.isArray(v) && v.length > 0) {
        const first = v[0]
        if (typeof first === 'string') { url = first; break }
        if (first && typeof first === 'object' && 'url' in first && typeof (first as any).url === 'string') {
          url = (first as any).url; break
        }
      }
    }
    if (!url) throw new Error('fal returned no image url')
    return {
      created: Math.floor(Date.now() / 1000),
      data: [{ url, revised_prompt: req.prompt }],
      model,
      platform: this.platform,
    }
  }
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
