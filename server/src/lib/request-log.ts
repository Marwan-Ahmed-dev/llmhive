import { getDb } from '../db/index.js';
import { pruneRequestAnalytics } from '../services/request-retention.js';

// Append a row to the request analytics table. Shared by the chat proxy, the
// responses path, and the fusion panel so every served (or failed) sub-request
// is logged identically. Lives in a neutral lib module to avoid an import cycle
// between the fusion service and the proxy route that both call it.
//
// `reasoningTokens` (Phase 3.3 — reasoning-token fairness): for thinking
// models the reasoning trace counts as work the model did even though it's
// not user-visible output. Including it in output_tokens for the
// tokPerSec computation prevents reasoning models from being unfairly
// penalized as "slow" — a model that emits 100 tok/s of reasoning + 30 tok/s
// of visible text is faster than a 40 tok/s non-reasoning model that emits
// the same visible content.
//
// `orgId` (Phase 1.10 — multi-tenant analytics): the request's org id, so
// analytics can attribute usage to the right org. Nullable for legacy callers
// (the /v1/* proxy uses a deployment-wide unified API key today); the migration
// backfill maps NULL to the seeded "personal" org.
export function logRequest(
  platform: string,
  modelId: string,
  keyId: number,
  status: string,
  inputTokens: number,
  outputTokens: number,
  latencyMs: number,
  error: string | null,
  ttfbMs: number | null = null,
  // The model id the client pinned; null for auto-routed requests. Lets
  // analytics split pinned vs auto traffic and detect failover overrides
  // (requested_model set but != model_id).
  requestedModel: string | null = null,
  reasoningTokens: number | null = null,
  orgId: number | null = null,
) {
  try {
    const db = getDb();
    // Aggregate output_tokens = visible + reasoning so the speed-axis math
    // sees the model's actual generation rate. reasoning_tokens is kept as a
    // separate column for analytics / dashboards that want to surface it.
    const totalOutput = outputTokens + (reasoningTokens ?? 0);
    db.prepare(`
      INSERT INTO requests (platform, model_id, key_id, status, input_tokens, output_tokens, reasoning_tokens, latency_ms, error, ttfb_ms, requested_model, org_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(platform, modelId, keyId, status, inputTokens, totalOutput, reasoningTokens, latencyMs, error, ttfbMs, requestedModel, orgId);
    pruneRequestAnalytics({ db });
  } catch (e) {
    console.error('Failed to log request:', e);
  }
}
