// Image provider registry.
//
// Returns the matching provider for a given model id, or null
// when the model is not recognized. The /v1/images/generations
// route uses this to dispatch.

import type { ImageModel, ImagePlatform } from '@freellmapi/shared/types.js'
import { PollinationsImageProvider } from './pollinations.js'
import { HuggingFaceImageProvider } from './huggingface.js'
import { FalImageProvider } from './fal.js'
import { ReplicateImageProvider } from './replicate.js'
import type { ImageProvider } from './image-base.js'

const providers: Record<ImagePlatform, ImageProvider> = {
  pollinations: new PollinationsImageProvider(),
  huggingface: new HuggingFaceImageProvider(),
  fal: new FalImageProvider(),
  replicate: new ReplicateImageProvider(),
}

export function getImageProvider(platform: ImagePlatform): ImageProvider | null {
  return providers[platform] ?? null
}

export function listImageProviders(): ImageProvider[] {
  return Object.values(providers)
}

/** Map a model id like 'pollinations-flux' to the right platform. */
export function platformForModel(model: ImageModel): ImagePlatform | null {
  if (model.startsWith('pollinations-')) return 'pollinations'
  if (model.startsWith('huggingface-')) return 'huggingface'
  if (model.startsWith('fal-')) return 'fal'
  if (model.startsWith('replicate-')) return 'replicate'
  return null
}
