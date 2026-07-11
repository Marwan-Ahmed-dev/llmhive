// Phase 6.2 — Semantic cache embedder helper.
//
// Wraps runEmbeddings() with the configured default family so the
// semantic cache can embed prompts without a per-call family argument.
// Returns null when no embedding model is configured (operator hasn't
// set one up yet) — the cache falls back to the exact-hash fast path
// only.

import { runEmbeddings, EmbeddingsError } from './embeddings.js';
import type { EmbedderFn } from './semantic-cache.js';

let cachedDefaultFamily: string | null;

function getDefaultFamilyCached(): string | null {
  if (cachedDefaultFamily !== undefined) return cachedDefaultFamily;
  try {
    // `import` lazily to avoid a circular dep at module load.
    // The default family is set by the catalog-sync / premium flow; if
    // none is configured yet, the cache falls back to exact-hash only.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getDefaultFamily } = require('./embeddings.js');
    cachedDefaultFamily = getDefaultFamily() ?? null;
  } catch {
    cachedDefaultFamily = null;
  }
  return cachedDefaultFamily;
}

/**
 * Returns an EmbedderFn suitable for passing into cacheGet/cacheSet.
 * The embedder encodes the prompt via the configured default embedding
 * family; on failure (no configured model, transient error) it
 * returns null so the cache falls back to exact-hash only.
 *
 * LRU-cached per process: subsequent calls reuse the resolved family.
 */
export function getDefaultEmbedder(): EmbedderFn | null {
  const family = getDefaultFamilyCached();
  if (!family) return null;
  return async (text: string): Promise<number[]> => {
    try {
      const result = await runEmbeddings(family, [text]);
      return result.vectors?.[0] ?? [];
    } catch (err) {
      // Don't let an embeddings failure break the cache call — just
      // return an empty embedding so the call falls back to the
      // exact-hash path.
      if (!(err instanceof EmbeddingsError)) {
        // unexpected — log and swallow
        // eslint-disable-next-line no-console
        console.warn('[semantic-cache] default embedder failed:', (err as Error).message);
      }
      return [];
    }
  };
}
