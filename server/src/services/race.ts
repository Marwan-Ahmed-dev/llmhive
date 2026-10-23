/**
 * C7 (2026-07-12) — `auto:race` strategy.
 *
 * Speculative parallel calls: fire a small set of healthy models at once,
 * return the first non-empty completion, soft-cancel the losers. Reuses
 * `parallel-gate.ts` so a race cannot stampede a provider's concurrency
 * cap the way a naive Promise.all would.
 *
 * Activation: `model: "auto:race"` (aliases: `auto:speculative`, `auto:first`).
 *
 * Soft cancel: providers do not yet accept an AbortSignal on chatCompletion,
 * so losers keep running to completion on the wire; we ignore their result,
 * invoke `onCancel`, and still release the gate slot. Hard cancel can land
 * later without changing this API.
 */

import type { ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import type { CompletionOptions } from '../providers/base.js';
import {
  getOrderedFusionChain,
  resolveRoutingChain,
  routePinnedModel,
  recordSuccess,
  recordRateLimitHit,
  type RouteResult,
} from './router.js';
import { tryAcquire, release, type InflightToken } from './parallel-gate.js';
import {
  recordRequest,
  recordTokens,
  setCooldown,
  getCooldownDurationForLimit,
  PAYMENT_REQUIRED_COOLDOWN_MS,
  MODEL_FORBIDDEN_COOLDOWN_MS,
} from './ratelimit.js';
import { logRequest } from '../lib/request-log.js';
import { contentToString } from '../lib/content.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';
import {
  isRetryableError,
  isPaymentRequiredError,
  isModelNotFoundError,
  isModelAccessForbiddenError,
} from '../lib/error-classify.js';
import { getProviderLimitsForKey } from './custom-provider-limits.js';

export const RACE_DEFAULT_K = 3;
export const RACE_HARD_MAX_K = 5;

const RACE_TAG = 'auto:race';

export class RaceError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

export interface RaceContestant {
  platform: string;
  model: string;
  keyId: number;
  orgId: number;
  chat: () => Promise<ChatCompletionResponse>;
  /** Soft-cancel hook when another contestant already won. */
  onCancel?: () => void;
}

export interface RaceOptions {
  contestants: RaceContestant[];
  /** Acquire a parallel-gate slot before each chat() (default true). */
  useParallelGate?: boolean;
  /** Cap override for tryAcquire; omit to use per-provider defaults. */
  gateCap?: number;
}

export interface RaceSettled {
  response: ChatCompletionResponse;
  winner: { platform: string; model: string; keyId: number };
  cancelled: Array<{ platform: string; model: string; keyId: number }>;
  failed: Array<{ platform: string; model: string; keyId: number; error: string }>;
}

interface RaceCandidateLite {
  platform: string;
  modelId: string;
  modelDbId: number;
  displayName: string;
}

/**
 * Diversity-first contestant pick: one model per platform in chain order,
 * then fill remaining slots from the rest. Clamps k to [1, RACE_HARD_MAX_K].
 */
export function selectRaceContestants(
  chain: RaceCandidateLite[],
  k: number = RACE_DEFAULT_K,
): RaceCandidateLite[] {
  const n = Math.min(Math.max(Math.floor(k) || 1, 1), RACE_HARD_MAX_K);
  const seen = new Set<string>();
  const diverse: RaceCandidateLite[] = [];
  const rest: RaceCandidateLite[] = [];
  for (const c of chain) {
    if (seen.has(c.platform)) rest.push(c);
    else {
      seen.add(c.platform);
      diverse.push(c);
    }
  }
  return [...diverse, ...rest].slice(0, n);
}

function isValidCompletion(resp: ChatCompletionResponse): boolean {
  const text = contentToString(resp.choices?.[0]?.message?.content ?? '');
  return text.length > 0;
}

/**
 * Race a set of injected contestants. First valid completion wins; losers
 * get onCancel and are listed under `cancelled`. Failures (throw or empty)
 * land in `failed`. Throws RaceError when nobody produces a valid answer.
 */
export async function raceChat(opts: RaceOptions): Promise<RaceSettled> {
  const { contestants, useParallelGate = true, gateCap } = opts;
  if (contestants.length === 0) {
    throw new RaceError('auto:race: no contestants available', 503);
  }

  type Outcome =
    | { kind: 'ok'; idx: number; response: ChatCompletionResponse }
    | { kind: 'empty'; idx: number }
    | { kind: 'error'; idx: number; error: string }
    | { kind: 'skipped'; idx: number; error: string };

  let settled = false;
  const cancelled: RaceSettled['cancelled'] = [];
  const failed: RaceSettled['failed'] = [];

  const promises = contestants.map(async (c, idx): Promise<Outcome> => {
    let token: InflightToken | null = null;
    if (useParallelGate) {
      token = tryAcquire({
        orgId: c.orgId,
        provider: c.platform,
        keyId: c.keyId,
        cap: gateCap,
      });
      if (!token) {
        return { kind: 'skipped', idx, error: 'parallel gate full' };
      }
    }
    try {
      const response = await c.chat();
      if (settled) {
        c.onCancel?.();
        cancelled.push({ platform: c.platform, model: c.model, keyId: c.keyId });
        // Treat as cancelled, not a competing ok — the race already has a winner.
        return { kind: 'empty', idx };
      }
      if (!isValidCompletion(response)) {
        return { kind: 'empty', idx };
      }
      return { kind: 'ok', idx, response };
    } catch (err: unknown) {
      if (settled) {
        c.onCancel?.();
        cancelled.push({ platform: c.platform, model: c.model, keyId: c.keyId });
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { kind: 'error', idx, error: msg };
    } finally {
      if (token) {
        release({ orgId: c.orgId, provider: c.platform, keyId: c.keyId, token });
      }
    }
  });

  // Drain settlements in arrival order. Attach a single .then per promise so
  // a multi-settle tick cannot drop outcomes (a bare Promise.race over a
  // freshly-mapped .then set loses every sibling that resolves in the same
  // microtask).
  const queue: Outcome[] = [];
  let notify: (() => void) | null = null;
  let remaining = promises.length;
  for (const p of promises) {
    p.then((o) => {
      queue.push(o);
      remaining -= 1;
      notify?.();
    });
  }

  const nextOutcome = (): Promise<Outcome> => {
    if (queue.length > 0) return Promise.resolve(queue.shift()!);
    return new Promise<Outcome>((resolve) => {
      notify = () => {
        notify = null;
        resolve(queue.shift()!);
      };
    });
  };

  let winner: RaceSettled | null = null;
  while (remaining > 0 || queue.length > 0) {
    if (remaining === 0 && queue.length === 0) break;
    const outcome = await nextOutcome();

    if (outcome.kind === 'ok' && !settled) {
      settled = true;
      const c = contestants[outcome.idx]!;
      winner = {
        response: outcome.response,
        winner: { platform: c.platform, model: c.model, keyId: c.keyId },
        cancelled,
        failed,
      };
      // Soft-cancel anyone still in flight: their onCancel path runs when
      // they settle and notice `settled`. Keep draining so gate slots free.
    } else if (outcome.kind === 'empty' || outcome.kind === 'error' || outcome.kind === 'skipped') {
      if (!settled || outcome.kind !== 'empty') {
        const c = contestants[outcome.idx]!;
        if (outcome.kind === 'empty') {
          failed.push({
            platform: c.platform,
            model: c.model,
            keyId: c.keyId,
            error: 'empty completion',
          });
        } else {
          failed.push({
            platform: c.platform,
            model: c.model,
            keyId: c.keyId,
            error: outcome.error,
          });
        }
      }
    }
  }

  if (!winner) {
    const detail = failed.map((f) => `${f.platform}/${f.model}: ${f.error}`).join('; ') || 'no valid completion';
    throw new RaceError(`auto:race: all contestants failed (${detail})`, 503);
  }
  return winner;
}

export interface RaceRunResult {
  response: ChatCompletionResponse;
  routedVia: string;
  winner: { platform: string; model: string; keyId: number; modelDbId: number };
  meta: { raced: number; cancelled: number; failed: number };
}

/**
 * End-to-end race for the proxy: pick up to K diverse, currently-servable
 * models (preferring the strategy-ordered fusion chain), acquire parallel-gate
 * slots, race chatCompletion, record analytics for the winner (and best-effort
 * cooldown on retryable losers).
 */
export async function runRace(params: {
  messages: ChatMessage[];
  options: CompletionOptions;
  estimatedTokens: number;
  orgId: number;
  k?: number;
}): Promise<RaceRunResult> {
  const { messages, options, estimatedTokens, orgId } = params;
  const k = params.k ?? RACE_DEFAULT_K;

  // Prefer the auto:race chain (fastest-first) but only models that are
  // currently servable for this org — same gate fusion uses.
  const servableIds = new Set(getOrderedFusionChain(orgId).map((c) => c.modelDbId));
  const { chain } = resolveRoutingChain('auto:race');
  const ordered = chain
    .filter((e) => e.enabled && servableIds.has(e.model_db_id))
    .map((e) => ({
      platform: e.platform,
      modelId: e.model_id,
      modelDbId: e.model_db_id,
      displayName: e.display_name,
    }));
  const picks = selectRaceContestants(ordered, k);

  if (picks.length === 0) {
    throw new RaceError('auto:race: no servable models available', 503);
  }

  // Resolve a RouteResult per pick. Skip picks that have no usable key right now.
  const routes: RouteResult[] = [];
  for (const pick of picks) {
    const route = routePinnedModel(pick.modelDbId, estimatedTokens, undefined, orgId);
    if (route) routes.push(route);
  }
  if (routes.length === 0) {
    throw new RaceError('auto:race: no available key for any contestant', 503);
  }

  const contestants: RaceContestant[] = routes.map((route) => ({
    platform: route.platform,
    model: route.modelId,
    keyId: route.keyId,
    orgId,
    chat: async () => {
      const startedAt = Date.now();
      try {
        const result = await route.provider.chatCompletion(
          route.apiKey,
          messages,
          route.modelId,
          options,
        );
        // Only the eventual winner books success analytics. Losers still
        // burned an upstream request — counted for rate limits after settle,
        // but not bandit-rewarded.
        if (!isValidCompletion(result)) {
          logRequest(
            route.platform, route.modelId, route.keyId, 'error',
            0, 0, Date.now() - startedAt, 'empty completion (race)', null, RACE_TAG, null, orgId,
          );
          throw new Error('empty completion');
        }
        return result;
      } catch (err: any) {
        const safe = sanitizeProviderErrorMessage(err?.message);
        logRequest(
          route.platform, route.modelId, route.keyId, 'error',
          0, 0, Date.now() - startedAt, safe, null, RACE_TAG, null, orgId,
        );
        if (isRetryableError(err)) {
          setCooldown(
            route.platform, route.modelId, route.keyId,
            isPaymentRequiredError(err)
              ? PAYMENT_REQUIRED_COOLDOWN_MS
              : isModelAccessForbiddenError(err)
              ? MODEL_FORBIDDEN_COOLDOWN_MS
              : getCooldownDurationForLimit(
                route.platform, route.modelId, route.keyId, orgId,
                { rpd: route.rpdLimit, tpd: route.tpdLimit }, err.retryAfterMs,
              ),
          );
          recordRateLimitHit(route.modelDbId);
        }
        throw err;
      }
    },
    onCancel: () => {
      // Soft cancel: providers do not yet accept AbortSignal on chatCompletion.
      // Losers finish on the wire; we ignore their result.
    },
  }));

  // Per-contestant gate caps: wrap each chat so tryAcquire uses that key's
  // custom max_parallel when set. raceChat's shared gateCap can't express
  // per-key caps, so we disable its gate and acquire here.
  const gatedContestants: RaceContestant[] = contestants.map((c, i) => {
    const route = routes[i]!;
    const providerLimits = getProviderLimitsForKey(route.keyId);
    const cap = providerLimits?.maxParallel ?? undefined;
    return {
      ...c,
      chat: async () => {
        const token = tryAcquire({
          orgId,
          provider: route.platform,
          keyId: route.keyId,
          cap,
        });
        if (!token) {
          throw new Error('parallel gate full');
        }
        try {
          return await c.chat();
        } finally {
          release({ orgId, provider: route.platform, keyId: route.keyId, token });
        }
      },
    };
  });

  const settled = await raceChat({
    contestants: gatedContestants,
    useParallelGate: false, // acquired per-contestant above
  });

  const winnerRoute = routes.find(
    (r) =>
      r.platform === settled.winner.platform &&
      r.modelId === settled.winner.model &&
      r.keyId === settled.winner.keyId,
  );
  if (!winnerRoute) {
    throw new RaceError('auto:race: winner route missing after settle', 500);
  }

  const usage = settled.response.usage ?? {
    prompt_tokens: estimatedTokens,
    completion_tokens: Math.ceil(
      contentToString(settled.response.choices[0]?.message?.content ?? '').length / 4,
    ),
    total_tokens: 0,
  };
  if (!usage.total_tokens) {
    usage.total_tokens = (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
  }

  recordRequest(winnerRoute.platform, winnerRoute.modelId, winnerRoute.keyId, orgId);
  recordTokens(winnerRoute.platform, winnerRoute.modelId, winnerRoute.keyId, orgId, usage.total_tokens);
  recordSuccess(winnerRoute.modelDbId);
  logRequest(
    winnerRoute.platform, winnerRoute.modelId, winnerRoute.keyId, 'success',
    usage.prompt_tokens ?? 0, usage.completion_tokens ?? 0, 0, null, null, RACE_TAG, null, orgId,
  );

  // Losers also consumed a request slot upstream — count them for RPM/TPM so
  // the rate-limit ledger stays honest, but do not bandit-reward them.
  for (const loser of [...settled.cancelled, ...settled.failed]) {
    const route = routes.find(
      (r) => r.platform === loser.platform && r.modelId === loser.model && r.keyId === loser.keyId,
    );
    if (!route) continue;
    recordRequest(route.platform, route.modelId, route.keyId, orgId);
  }

  return {
    response: settled.response,
    routedVia: `${winnerRoute.platform}/${winnerRoute.modelId}`,
    winner: {
      platform: winnerRoute.platform,
      model: winnerRoute.modelId,
      keyId: winnerRoute.keyId,
      modelDbId: winnerRoute.modelDbId,
    },
    meta: {
      raced: routes.length,
      cancelled: settled.cancelled.length,
      failed: settled.failed.length,
    },
  };
}
