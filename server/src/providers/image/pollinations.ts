// Pollinations image generation -- anonymous, free, no key.
//
// Pollinations (https://pollinations.ai) is a free public service
// that proxies several open image models. The free tier is
// rate-limited per IP but works without any signup or API key. The
// proxy sends a GET to https://image.pollinations.ai/prompt/{prompt}
// with a model query param and gets back the image bytes directly.
//
// The catch: we can't use OpenAI's `url` response format because
// Pollinations returns the image inline, not a hosted URL. We
// either (a) re-host the bytes (expensive) or (b) build a synthetic
// data: URL (small, ephemeral, but works for the playground +
// RAG-style use cases where the caller is going to download it
// immediately). We pick (b) and document the gotcha.

import type { ImageGenerationRequest, ImageGenerationResponse, ImageModel } from '@freellmapi/shared/types.js'
import { ImageProvider, fetchWithTimeout, unknownModelError } from './image-base.js'

interface ModelSpec {
  param: string
  /** Approximate width x height Pollinations renders at. */
  width: number
  height: number
  /** Whether to send n=1 (Pollinations only returns one image per call). */
}

const MODELS: Record<string, ModelSpec> = {
  'pollinations-flux': { param: 'flux', width: 1024, height: 1024 },
  'pollinations-turbo': { param: 'turbo', width: 1024, height: 1024 },
}

export class PollinationsImageProvider implements ImageProvider {
  readonly platform = 'pollinations' as const
  readonly name = 'Pollinations'

  async validateKey(_apiKey: string): Promise<boolean> {
    // Pollinations doesn't use a key; any non-empty sentinel is OK.
    return true
  }

  async generate(_apiKey: string, req: ImageGenerationRequest, model: ImageModel): Promise<ImageGenerationResponse> {
    const spec = MODELS[model] ?? unknownModelError(this.platform, model)
    const size = parseSize(req.size)
    const w = size?.w ?? spec.width
    const h = size?.h ?? spec.height
    const n = clampN(req.n ?? 1)
    const seed = Math.floor(Math.random() * 1_000_000)
    const encoded = encodeURIComponent(req.prompt)
    // Pollinations returns the image bytes directly. We fetch the
    // first n URLs in parallel and build synthetic data: URLs.
    const urls = Array.from({ length: n }, (_, i) =>
      `https://image.pollinations.ai/prompt/${encoded}?model=${spec.param}&width=${w}&height=${h}&seed=${seed + i}&nologo=true`,
    )
    const results = await Promise.all(
      urls.map(async (u) => {
        const res = await fetchWithTimeout(u, { method: 'GET' }, this.platform)
        if (!res.ok) throw providerHttpError(res, `pollinations ${res.status}: ${(await res.text()).slice(0, 200)}`)
        const buf = Buffer.from(await res.arrayBuffer())
        // PNG header check; otherwise we got HTML.
        const isPng = buf[0] === 0x89 && buf[1] === 0x50
        const isJpg = buf[0] === 0xff && buf[1] === 0xd8
        const mime = isPng ? 'image/png' : isJpg ? 'image/jpeg' : 'application/octet-stream'
        return `data:${mime};base64,${buf.toString('base64')}`
      }),
    )
    return {
      created: Math.floor(Date.now() / 1000),
      data: results.map((b64_json) => ({ b64_json })),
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
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64 || w > 2048 || h > 2048) return null
  return { w, h }
}

import { providerHttpError } from './image-base.js'
