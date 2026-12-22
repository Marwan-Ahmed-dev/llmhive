import crypto from 'node:crypto';
import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getDb, getSetting, setSetting } from '../db/index.js';

export interface ResponseCacheConfig {
  enabled: boolean;
  ttlSeconds: number;
  maxEntries: number;
}

const DEFAULT_CACHE_CONFIG: ResponseCacheConfig = {
  enabled: false,
  ttlSeconds: 3600,
  maxEntries: 1000,
};

function cfgKey(orgId: number): string {
  return `response_cache_config_org_${orgId}`;
}

export function getResponseCacheConfig(orgId = 1): ResponseCacheConfig {
  const envEnabled = process.env.RESPONSE_CACHE_ENABLED === '1';
  try {
    const raw = getSetting(cfgKey(orgId));
    if (raw) {
      const p = JSON.parse(raw) as Partial<ResponseCacheConfig>;
      return {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : envEnabled,
        ttlSeconds: typeof p.ttlSeconds === 'number' && p.ttlSeconds > 0 ? Math.round(p.ttlSeconds) : DEFAULT_CACHE_CONFIG.ttlSeconds,
        maxEntries: typeof p.maxEntries === 'number' && p.maxEntries >= 10 ? Math.round(p.maxEntries) : DEFAULT_CACHE_CONFIG.maxEntries,
      };
    }
  } catch {
    // Fall back to defaults.
  }
  return { ...DEFAULT_CACHE_CONFIG, enabled: envEnabled };
}

export function setResponseCacheConfig(orgId: number, patch: Partial<ResponseCacheConfig>): ResponseCacheConfig {
  const cur = getResponseCacheConfig(orgId);
  const next: ResponseCacheConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    ttlSeconds: patch.ttlSeconds !== undefined ? Math.max(10, Math.round(patch.ttlSeconds)) : cur.ttlSeconds,
    maxEntries: patch.maxEntries !== undefined ? Math.max(10, Math.round(patch.maxEntries)) : cur.maxEntries,
  };
  setSetting(cfgKey(orgId), JSON.stringify(next));
  return next;
}

export function computeResponseCacheKey(input: {
  orgId: number;
  model?: string;
  messages: ChatMessage[];
  temperature?: number | null;
  top_p?: number | null;
  tools?: unknown;
  tool_choice?: unknown;
  response_format?: unknown;
}): string {
  const canonical = JSON.stringify({
    orgId: input.orgId,
    model: input.model ?? 'auto',
    messages: input.messages,
    temperature: input.temperature ?? null,
    top_p: input.top_p ?? null,
    tools: input.tools ?? null,
    tool_choice: input.tool_choice ?? null,
    response_format: input.response_format ?? null,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function isCacheableTemperature(temperature: number | undefined): boolean {
  return temperature === undefined || temperature <= 0.2;
}

export function getCachedResponse(
  orgId: number,
  cacheKey: string,
  now = Date.now(),
): { body: unknown; hits: number; savedPromptTokens: number; savedCompletionTokens: number } | null {
  try {
    const db = getDb();
    const row = db.prepare(`
      SELECT response_json, hits, prompt_tokens, completion_tokens, expires_at_ms
        FROM response_cache
       WHERE org_id = ? AND cache_key = ?
    `).get(orgId, cacheKey) as {
      response_json: string;
      hits: number;
      prompt_tokens: number;
      completion_tokens: number;
      expires_at_ms: number;
    } | undefined;
    if (!row) return null;
    if (row.expires_at_ms <= now) {
      db.prepare('DELETE FROM response_cache WHERE org_id = ? AND cache_key = ?').run(orgId, cacheKey);
      return null;
    }
    db.prepare('UPDATE response_cache SET hits = hits + 1 WHERE org_id = ? AND cache_key = ?').run(orgId, cacheKey);
    return {
      body: JSON.parse(row.response_json),
      hits: row.hits + 1,
      savedPromptTokens: row.prompt_tokens,
      savedCompletionTokens: row.completion_tokens,
    };
  } catch {
    return null;
  }
}

export function setCachedResponse(
  orgId: number,
  cacheKey: string,
  modelId: string,
  body: unknown,
  promptTokens = 0,
  completionTokens = 0,
  now = Date.now(),
): void {
  const cfg = getResponseCacheConfig(orgId);
  if (!cfg.enabled) return;
  try {
    const db = getDb();
    const expiresAt = now + cfg.ttlSeconds * 1000;
    db.prepare(`
      INSERT INTO response_cache (cache_key, org_id, model_id, response_json, prompt_tokens, completion_tokens, hits, created_at_ms, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(cache_key, org_id) DO UPDATE SET
        response_json = excluded.response_json,
        model_id = excluded.model_id,
        prompt_tokens = excluded.prompt_tokens,
        completion_tokens = excluded.completion_tokens,
        created_at_ms = excluded.created_at_ms,
        expires_at_ms = excluded.expires_at_ms
    `).run(cacheKey, orgId, modelId, JSON.stringify(body), promptTokens, completionTokens, now, expiresAt);

    // Prune expired & oldest entries if over maxEntries.
    db.prepare('DELETE FROM response_cache WHERE org_id = ? AND expires_at_ms <= ?').run(orgId, now);
    const cnt = (db.prepare('SELECT COUNT(*) AS n FROM response_cache WHERE org_id = ?').get(orgId) as { n: number }).n;
    if (cnt > cfg.maxEntries) {
      const drop = cnt - cfg.maxEntries;
      db.prepare(`
        DELETE FROM response_cache WHERE org_id = ? AND cache_key IN (
          SELECT cache_key FROM response_cache WHERE org_id = ? ORDER BY created_at_ms ASC LIMIT ?
        )
      `).run(orgId, orgId, drop);
    }
  } catch {
    // Fail-open cache.
  }
}

export function getResponseCacheStats(orgId = 1): {
  entries: number;
  totalHits: number;
  estimatedTokensSaved: number;
  config: ResponseCacheConfig;
} {
  const config = getResponseCacheConfig(orgId);
  try {
    const row = getDb().prepare(`
      SELECT COUNT(*) AS entries,
             COALESCE(SUM(hits), 0) AS total_hits,
             COALESCE(SUM(hits * (prompt_tokens + completion_tokens)), 0) AS saved_tokens
        FROM response_cache
       WHERE org_id = ? AND expires_at_ms > ?
    `).get(orgId, Date.now()) as { entries: number; total_hits: number; saved_tokens: number };
    return {
      entries: row.entries ?? 0,
      totalHits: row.total_hits ?? 0,
      estimatedTokensSaved: row.saved_tokens ?? 0,
      config,
    };
  } catch {
    return { entries: 0, totalHits: 0, estimatedTokensSaved: 0, config };
  }
}

export function clearResponseCache(orgId = 1): number {
  try {
    return getDb().prepare('DELETE FROM response_cache WHERE org_id = ?').run(orgId).changes;
  } catch {
    return 0;
  }
}
