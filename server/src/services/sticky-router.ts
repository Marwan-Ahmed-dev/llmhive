// Phase C1 (2026-07-12) -- Sticky-by-prefix routing.
//
// A client that calls `model: "gpt-4o-mini"` should usually land on the
// SAME (platform, key) as the previous call. Sticky caching means
//   - the upstream's per-key token bucket / session affinity stays warm
//   - cache locality for the proxy's own semantic cache is much higher
//   - sessions the user thought were "the same model" don't suddenly
//     fail over to a different provider mid-conversation
//
// This is intentionally a thin layer on top of the main router: we
// record the (model_id, platform, key_id) every time a request
// succeeds, and on the next request for the same model_id we PREPEND
// that entry to the chain so the router tries it first (still subject
// to the same rate-limit + cooldown checks).
//
// The cache is in-memory and bounded; on a 50-model operator install
// that's < 1kB. We do not persist it -- a server restart is exactly
// the moment you want a clean re-route, not a stuck-on-broken-key.

interface StickyEntry {
  platform: string
  keyId: number
  modelDbId: number
  lastUsed: number
}

const MAX_ENTRIES = 512
const TTL_MS = 30 * 60 * 1000 // 30 minutes

const sticky = new Map<string, StickyEntry>()

function keyFor(modelId: string, orgId: number): string {
  // orgId-scoped so two tenants asking for the same model name don't
  // share a sticky decision. The cost is negligible (Map key hashing).
  return `${orgId}:${modelId}`
}

/** Record a successful route decision for a model. Future requests
 *  for the same model will prefer this (platform, key). */
export function rememberRoute(modelId: string, orgId: number, platform: string, keyId: number, modelDbId: number): void {
  const k = keyFor(modelId, orgId)
  sticky.set(k, { platform, keyId, modelDbId, lastUsed: Date.now() })
  // Simple LRU-ish eviction when we exceed the cap: drop the oldest.
  if (sticky.size > MAX_ENTRIES) {
    let oldest: string | null = null
    let oldestT = Infinity
    for (const [key, entry] of sticky) {
      if (entry.lastUsed < oldestT) {
        oldestT = entry.lastUsed
        oldest = key
      }
    }
    if (oldest) sticky.delete(oldest)
  }
}

/** Look up a previous route for a (model, org). Returns null if none
 *  is fresh; entries older than TTL_MS are treated as misses and
 *  pruned on read. */
export function recallRoute(modelId: string, orgId: number): StickyEntry | null {
  const k = keyFor(modelId, orgId)
  const entry = sticky.get(k)
  if (!entry) return null
  if (Date.now() - entry.lastUsed > TTL_MS) {
    sticky.delete(k)
    return null
  }
  return entry
}

/** Drop a sticky entry -- called when a (platform, key) hits a 429
 *  or 5xx so the next request to the same model name doesn't keep
 *  trying the broken endpoint. */
export function forgetRoute(modelId: string, orgId: number): void {
  sticky.delete(keyFor(modelId, orgId))
}

/** Test helpers. */
export function __clearStickyForTests(): void { sticky.clear() }
export function __stickySizeForTests(): number { return sticky.size }
