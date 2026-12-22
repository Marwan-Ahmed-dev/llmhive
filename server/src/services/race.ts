import crypto from 'node:crypto';
import type { ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import type { CompletionOptions } from '../providers/base.js';
import { contentToString, normalizeOutboundContent } from '../lib/content.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import { logRequest } from '../lib/request-log.js';
import { tryAcquire as acquireParallelSlot, release as releaseParallelSlot } from './parallel-gate.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from './ratelimit.js';
import { getProviderLimitsForKey } from './custom-provider-limits.js';
import {
  resolveRoutingChain,
  routePinnedModel,
  recordRateLimitHit,
  recordSuccess,
  type ChainRow,
  type RouteResult,
} from './router.js';

export const RACE_MODEL_ID = 'auto:race';
const DEFAULT_CONTESTANTS = 3;
const MAX_CONTESTANTS = 5;

export function isRaceModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  const lower = modelId.toLowerCase().trim();
  return lower === 'auto:race' || lower === 'auto:speculative' || lower === 'auto:first';
}

export class RaceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface RaceResult {
  response: ChatCompletionResponse;
  winner: { platform: string; modelId: string; displayName: string; keyId: number; latencyMs: number };
  contestants: string[];
  latencyMs: number;
}

function selectContestantRoutes(
  chain: ChainRow[],
  estimatedTokens: number,
  maxContestants: number,
  orgId: number,
  requireVision: boolean,
  requireTools: boolean,
): RouteResult[] {
  const cap = Math.max(1, Math.min(MAX_CONTESTANTS, maxContestants));
  const picked: RouteResult[] = [];
  const usedPlatforms = new Set<string>();
  const usedModels = new Set<number>();

  const tryPick = (distinctPlatformOnly: boolean) => {
    for (const entry of chain) {
      if (picked.length >= cap) break;
      if (!entry.enabled) continue;
      if (usedModels.has(entry.model_db_id)) continue;
      if (distinctPlatformOnly && usedPlatforms.has(entry.platform)) continue;
      if (requireVision && !entry.supports_vision) continue;
      if (requireTools && !entry.supports_tools) continue;
      if (entry.context_window != null && estimatedTokens > entry.context_window) continue;
      if (entry.tpm_limit != null && estimatedTokens > entry.tpm_limit) continue;
      const route = routePinnedModel(entry.model_db_id, estimatedTokens, undefined, orgId);
      if (!route) continue;
      picked.push(route);
      usedModels.add(entry.model_db_id);
      usedPlatforms.add(entry.platform);
    }
  };

  // Distinct platforms first for maximum uncorrelated tail-latency reduction.
  tryPick(true);
  if (picked.length < cap) tryPick(false);
  return picked;
}

function isUsableResponse(res: ChatCompletionResponse): boolean {
  const msg = res.choices?.[0]?.message;
  if (!msg) return false;
  const text = contentToString(msg.content ?? '');
  if (text.trim().length > 0) return true;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) return true;
  return false;
}

/**
 * Speculative racing (`auto:race`): fires up to 3 (max 5) diverse contestants
 * concurrently, resolves on the first valid completion (non-empty content or
 * valid tool_calls), immediately aborts losers, and releases all parallel-gate
 * slots in finally.
 */
export async function runRace(params: {
  messages: ChatMessage[];
  options: CompletionOptions;
  estimatedTokens: number;
  orgId?: number;
  maxContestants?: number;
  requireVision?: boolean;
  requireTools?: boolean;
  prefetchedChain?: ChainRow[];
  pinnedModelId?: string | null;
}): Promise<RaceResult> {
  const orgId = params.orgId ?? 1;
  const startedAt = Date.now();
  const chain = params.prefetchedChain ?? resolveRoutingChain(RACE_MODEL_ID).chain;
  const desired = params.maxContestants ?? DEFAULT_CONTESTANTS;
  const candidates = selectContestantRoutes(
    chain,
    params.estimatedTokens,
    desired,
    orgId,
    params.requireVision ?? false,
    params.requireTools ?? false,
  );

  if (candidates.length === 0) {
    throw new RaceError('auto:race: no usable models available right now. Add API keys or wait for rate limits to reset.', 429);
  }

  // Acquire parallel-gate slots upfront for contestants; skip saturated slots.
  const active: Array<{ route: RouteResult; controller: AbortController }> = [];
  for (const route of candidates) {
    const providerLimits = getProviderLimitsForKey(route.keyId);
    const token = acquireParallelSlot({
      orgId,
      provider: route.platform,
      keyId: route.keyId,
      cap: providerLimits?.maxParallel ?? undefined,
    });
    if (!token) continue;
    active.push({ route, controller: new AbortController() });
  }

  if (active.length === 0) {
    throw new RaceError('auto:race: all candidate providers are at their concurrency cap.', 429);
  }

  const contestantLabels = active.map(a => `${a.route.platform}/${a.route.modelId}`);
  const estimatedInput = params.messages.reduce((sum, m) => sum + Math.ceil(contentToString(m.content).length / 4), 0);
  const errors: string[] = [];

  try {
    const winner = await new Promise<{
      route: RouteResult;
      response: ChatCompletionResponse;
      latencyMs: number;
    }>((resolve, reject) => {
      let settled = false;
      let remaining = active.length;

      for (const item of active) {
        const { route, controller } = item;
        const attemptStart = Date.now();
        const combinedSignal = params.options.signal
          ? (typeof AbortSignal.any === 'function'
              ? AbortSignal.any([controller.signal, params.options.signal])
              : controller.signal)
          : controller.signal;

        void route.provider
          .chatCompletion(route.apiKey, params.messages, route.modelId, {
            ...params.options,
            signal: combinedSignal,
            quotaContext: { keyId: route.keyId, orgId },
          })
          .then((raw) => {
            const latencyMs = Date.now() - attemptStart;
            const totalTokens = raw.usage?.total_tokens ?? 0;

            if (settled) {
              // Loser returned a body after abort race — still charge its tokens.
              if (totalTokens > 0) {
                recordTokens(route.platform, route.modelId, route.keyId, orgId, totalTokens);
              }
              return;
            }

            if (!isUsableResponse(raw)) {
              errors.push(`${route.platform}/${route.modelId}: empty completion`);
              remaining--;
              if (remaining === 0) {
                reject(new RaceError(`auto:race: all ${active.length} contestants failed (${errors.join('; ')})`, 429));
              }
              return;
            }

            settled = true;
            // Immediately abort every losing contestant.
            for (const other of active) {
              if (other !== item) other.controller.abort();
            }

            const outbound = normalizeOutboundContent(raw) as ChatCompletionResponse;
            if (!outbound.id) outbound.id = `race-${crypto.randomBytes(4).toString('hex')}`;
            recordRequest(route.platform, route.modelId, route.keyId, orgId);
            recordTokens(route.platform, route.modelId, route.keyId, orgId, totalTokens);
            recordSuccess(route.modelDbId);
            logRequest(
              route.platform,
              route.modelId,
              route.keyId,
              'success',
              raw.usage?.prompt_tokens ?? estimatedInput,
              raw.usage?.completion_tokens ?? 0,
              latencyMs,
              null,
              null,
              params.pinnedModelId ?? RACE_MODEL_ID,
              null,
              orgId,
            );
            resolve({ route, response: outbound, latencyMs });
          })
          .catch((err: unknown) => {
            const msg = sanitizeProviderErrorMessage(err instanceof Error ? err.message : String(err));
            if (settled) return; // Aborted loser — ignore silently.
            errors.push(`${route.platform}/${route.modelId}: ${msg}`);
            setCooldown(
              route.platform,
              route.modelId,
              route.keyId,
              getCooldownDurationForLimit(
                route.platform,
                route.modelId,
                route.keyId,
                orgId,
                { rpd: route.rpdLimit, tpd: route.tpdLimit },
                (err as { retryAfterMs?: number })?.retryAfterMs,
              ),
            );
            recordRateLimitHit(route.modelDbId);
            logRequest(
              route.platform,
              route.modelId,
              route.keyId,
              'error',
              estimatedInput,
              0,
              Date.now() - attemptStart,
              msg,
              null,
              params.pinnedModelId ?? RACE_MODEL_ID,
              null,
              orgId,
            );
            remaining--;
            if (remaining === 0) {
              reject(new RaceError(`auto:race: all ${active.length} contestants failed (${errors.join('; ')})`, 429));
            }
          });
      }
    });

    return {
      response: winner.response,
      winner: {
        platform: winner.route.platform,
        modelId: winner.route.modelId,
        displayName: winner.route.displayName,
        keyId: winner.route.keyId,
        latencyMs: winner.latencyMs,
      },
      contestants: contestantLabels,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    for (const item of active) {
      item.controller.abort();
      releaseParallelSlot({ orgId, provider: item.route.platform, keyId: item.route.keyId });
    }
  }
}
