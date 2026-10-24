/**
 * C7 (2026-07-12) — `auto:race` strategy.
 *
 * Speculative parallel calls: fire a small set of healthy models at once
 * and return as soon as the first valid completion arrives. Reuses
 * `parallel-gate.ts` so a race cannot stampede a provider's concurrency
 * cap the way a naive Promise.all would.
 *
 * Cost: a race fans out to up to RACE_DEFAULT_K upstream calls (hard max
 * RACE_HARD_MAX_K, default 3). Losers are aborted with AbortSignal the
 * moment a valid answer wins, so they should not run out a timeout or burn
 * a full generation. If a loser already produced a body, that token usage
 * is recorded on the TPM ledger. An abort that never returned a body is
 * not charged.
 *
 * Activation: `model: "auto:race"` (aliases: `auto:speculative`, `auto:first`).
 *
 * The proxy runs this after message normalization. When org PII redaction
 * is enabled, that normalization binding is already redacted, and the race
 * forwards it. The short-circuit is intentional: auto:race does not use
 * context handoff, sticky routing, or the semantic cache.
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
  chat: (signal: AbortSignal) => Promise<ChatCompletionResponse>;
  /** Invoked immediately when this contestant is aborted because another won. */
  onCancel?: () => void;
  /**
   * Invoked when this contestant produced a response that did not win,
   * including a body that arrived after abort. Callers record token usage
   * from that response — it was already consumed upstream.
   */
  onLose?: (response: ChatCompletionResponse) => void;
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
  /** Wall time of the winning chat() call, in milliseconds. */
  winnerLatencyMs: number;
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
  const message = resp.choices?.[0]?.message;
  if (!message) return false;
  // Tool-call-only turns are valid. OpenAI uses content: null with tool_calls.
  if ((message.tool_calls?.length ?? 0) > 0) return true;
  const text = contentToString(message.content ?? '');
  return text.length > 0;
}

/**
 * Replay a non-streaming winner as OpenAI SSE chunks. Tool calls are emitted
 * as deltas and the final frame keeps the winner's finish_reason.
 */
export function raceReplayFrames(
  response: ChatCompletionResponse,
  model: string,
): Array<Record<string, unknown>> {
  const choice = response.choices?.[0];
  const base = {
    id: response.id || `race-${Date.now()}`,
    object: 'chat.completion.chunk',
    created: response.created ?? Math.floor(Date.now() / 1000),
    model,
  };
  const frames: Array<Record<string, unknown>> = [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
  ];
  const text = contentToString(choice?.message?.content ?? '');
  if (text) {
    frames.push({ ...base, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
  }
  const toolCalls = choice?.message?.tool_calls ?? [];
  if (toolCalls.length > 0) {
    frames.push({
      ...base,
      choices: [{
        index: 0,
        delta: {
          tool_calls: toolCalls.map((tc, index) => ({
            index,
            id: tc.id,
            type: tc.type ?? 'function',
            function: { name: tc.function.name, arguments: tc.function.arguments },
            ...(tc.thought_signature ? { thought_signature: tc.thought_signature } : {}),
          })),
        },
        finish_reason: null,
      }],
    });
  }
  const finishReason = choice && 'finish_reason' in choice ? choice.finish_reason : 'stop';
  frames.push({
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: response.usage,
  });
  return frames;
}

/**
 * Race a set of injected contestants. Resolves on the first valid completion
 * and aborts everyone still in flight. Failures (throw or empty) land in
 * `failed`. Throws RaceError when nobody produces a valid answer.
 *
 * Losers keep running only long enough to notice the abort and release their
 * gate slot. A body that arrives anyway is reported through `onLose`.
 */
export async function raceChat(opts: RaceOptions): Promise<RaceSettled> {
  const { contestants, useParallelGate = true, gateCap } = opts;
  if (contestants.length === 0) {
    throw new RaceError('auto:race: no contestants available', 503);
  }

  type Outcome =
    | { kind: 'ok'; idx: number; response: ChatCompletionResponse; latencyMs: number }
    | { kind: 'empty'; idx: number; response: ChatCompletionResponse }
    | { kind: 'error'; idx: number; error: string }
    | { kind: 'skipped'; idx: number; error: string };

  const controllers = contestants.map(() => new AbortController());
  let settled = false;
  const cancelled: RaceSettled['cancelled'] = [];
  const failed: RaceSettled['failed'] = [];
  const aborted = new Set<number>();
  const handled = new Set<number>();

  let resolveWinner!: (value: RaceSettled) => void;
  let rejectWinner!: (err: unknown) => void;
  const winnerPromise = new Promise<RaceSettled>((resolve, reject) => {
    resolveWinner = resolve;
    rejectWinner = reject;
  });
  let closed = false;
  const succeed = (value: RaceSettled) => {
    if (closed) return;
    closed = true;
    resolveWinner(value);
  };
  const fail = (err: unknown) => {
    if (closed) return;
    closed = true;
    rejectWinner(err);
  };

  const abortOthers = (winnerIdx: number) => {
    contestants.forEach((c, idx) => {
      if (idx === winnerIdx || handled.has(idx) || aborted.has(idx)) return;
      aborted.add(idx);
      controllers[idx]!.abort();
      c.onCancel?.();
      cancelled.push({ platform: c.platform, model: c.model, keyId: c.keyId });
    });
  };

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
    const startedAt = Date.now();
    try {
      const response = await c.chat(controllers[idx]!.signal);
      const latencyMs = Date.now() - startedAt;
      if (!isValidCompletion(response)) {
        return { kind: 'empty', idx, response };
      }
      return { kind: 'ok', idx, response, latencyMs };
    } catch (err: unknown) {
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
  // microtask). The winner resolves immediately; later outcomes are bookkeeping.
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

  const handle = (outcome: Outcome) => {
    if (outcome.idx < 0 || handled.has(outcome.idx)) return;
    const c = contestants[outcome.idx]!;

    if (outcome.kind === 'ok' && !settled) {
      settled = true;
      handled.add(outcome.idx);
      abortOthers(outcome.idx);
      succeed({
        response: outcome.response,
        winner: { platform: c.platform, model: c.model, keyId: c.keyId },
        winnerLatencyMs: outcome.latencyMs,
        cancelled,
        failed,
      });
      return;
    }

    if (outcome.kind === 'ok') {
      handled.add(outcome.idx);
      c.onLose?.(outcome.response);
      return;
    }

    if (outcome.kind === 'empty') {
      handled.add(outcome.idx);
      // The body was produced, even if it cannot win. Record it as consumed.
      c.onLose?.(outcome.response);
      if (!settled && !aborted.has(outcome.idx)) {
        failed.push({
          platform: c.platform,
          model: c.model,
          keyId: c.keyId,
          error: 'empty completion',
        });
      }
      return;
    }

    if (aborted.has(outcome.idx)) {
      // Abort with no body: nothing was consumed.
      handled.add(outcome.idx);
      return;
    }

    handled.add(outcome.idx);
    if (!settled) {
      failed.push({
        platform: c.platform,
        model: c.model,
        keyId: c.keyId,
        error: outcome.error,
      });
    }
  };

  void (async () => {
    try {
      while (remaining > 0 || queue.length > 0) {
        if (remaining === 0 && queue.length === 0) break;
        handle(await nextOutcome());
      }
      if (!settled) {
        const detail = failed.map((f) => `${f.platform}/${f.model}: ${f.error}`).join('; ') || 'no valid completion';
        fail(new RaceError(`auto:race: all contestants failed (${detail})`, 503));
      }
    } catch (err) {
      fail(err);
    }
  })();

  return winnerPromise;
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
 * slots, race chatCompletion, and abort losers. The winner is bandit-rewarded.
 * A loser that already returned a body has its token usage recorded; an abort
 * with no body does not. Retryable upstream errors still set a cooldown.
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

  const contestants: RaceContestant[] = routes.map((route) => {
    let latencyMs = 0;
    const benchIfRetryable = (err: { message?: string; retryAfterMs?: number }) => {
      if (!isRetryableError(err)) return;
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
    };
    return {
      platform: route.platform,
      model: route.modelId,
      keyId: route.keyId,
      orgId,
      chat: async (signal: AbortSignal) => {
        const startedAt = Date.now();
        try {
          const result = await route.provider.chatCompletion(
            route.apiKey,
            messages,
            route.modelId,
            { ...options, signal },
          );
          latencyMs = Date.now() - startedAt;
          return result;
        } catch (err: any) {
          latencyMs = Date.now() - startedAt;
          // Race cancel only. A timeout also rejects with AbortError, but that
          // signal is still live — those stay on the retryable path below so
          // the model is benched. 'aborted' would otherwise look retryable.
          if (signal.aborted) {
            logRequest(
              route.platform, route.modelId, route.keyId, 'error',
              0, 0, latencyMs, 'aborted (race loser)', null, RACE_TAG, null, orgId,
            );
            throw err;
          }
          const safe = sanitizeProviderErrorMessage(err?.message);
          logRequest(
            route.platform, route.modelId, route.keyId, 'error',
            0, 0, latencyMs, safe, null, RACE_TAG, null, orgId,
          );
          // The upstream saw the request (429, 5xx, ...) even though it
          // produced no completion body.
          recordRequest(route.platform, route.modelId, route.keyId, orgId);
          benchIfRetryable(err);
          throw err;
        }
      },
      onLose: (response) => {
        const usage = response.usage ?? {
          prompt_tokens: estimatedTokens,
          completion_tokens: Math.ceil(
            contentToString(response.choices?.[0]?.message?.content ?? '').length / 4,
          ),
          total_tokens: 0,
        };
        const prompt = usage.prompt_tokens ?? 0;
        const completion = usage.completion_tokens ?? 0;
        const total = usage.total_tokens || prompt + completion;
        recordRequest(route.platform, route.modelId, route.keyId, orgId);
        if (total > 0) {
          recordTokens(route.platform, route.modelId, route.keyId, orgId, total);
        }
        const empty = !isValidCompletion(response);
        logRequest(
          route.platform, route.modelId, route.keyId, 'error',
          prompt, completion, latencyMs,
          empty ? 'empty completion (race)' : 'cancelled (race loser)',
          null, RACE_TAG, null, orgId,
        );
        if (empty) benchIfRetryable(new Error('empty completion'));
      },
    };
  });

  // Per-contestant gate caps: wrap each chat so tryAcquire uses that key's
  // custom max_parallel when set. raceChat's shared gateCap can't express
  // per-key caps, so we disable its gate and acquire here.
  const gatedContestants: RaceContestant[] = contestants.map((c, i) => {
    const route = routes[i]!;
    const providerLimits = getProviderLimitsForKey(route.keyId);
    const cap = providerLimits?.maxParallel ?? undefined;
    return {
      ...c,
      chat: async (signal: AbortSignal) => {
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
          return await c.chat(signal);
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
    usage.prompt_tokens ?? 0, usage.completion_tokens ?? 0,
    settled.winnerLatencyMs, null, null, RACE_TAG, null, orgId,
  );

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
