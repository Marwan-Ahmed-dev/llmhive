import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatToolDefinition,
  ChatToolChoice,
  Platform,
} from '@freellmapi/shared/types.js';
import { proxyFetch } from '../lib/proxy.js';

/** A provider HTTP error carrying the upstream status and, when the response
 *  included a Retry-After header or stated delay in its body, the parsed delay
 *  so the router can bench the key for at least that long. */
export interface ProviderHttpError extends Error {
  status?: number;
  retryAfterMs?: number;
  providerRejection?: 'upstream' | 'request' | 'model';
  /** Explicit daily-window violation from structured upstream quota details. */
  dailyQuotaExhausted?: boolean;
  /** A 403 whose response gave a specific reason (not a bare "Forbidden"). */
  forbiddenReason?: boolean;
}

/** Upper bound on a provider-supplied back-off (24h). */
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

const PROTOBUF_DURATION = /^(\d+(?:\.\d+)?)s$/;
const PROSE_RETRY = /(?:try again|retry)\s+(?:in|after)\s+(\d+(?:\.\d+)?\s*[a-z]+(?:\s*\d+(?:\.\d+)?\s*[a-z]+)*)/i;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*([a-z]+)/gi;
const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hour: 3_600_000, hours: 3_600_000,
};

function clampRetryMs(ms: number): number | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

function safeStringify(value: unknown): string {
  try { return JSON.stringify(value); } catch { return ''; }
}

function findStatedDelayMs(node: unknown, depth = 0): number | undefined {
  if (depth > 6 || node === null || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findStatedDelayMs(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, '');
    if (normalized === 'retrydelay' || normalized === 'retryafter' || normalized === 'retryafterseconds') {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        const duration = PROTOBUF_DURATION.exec(trimmed);
        if (duration) return clampRetryMs(Number(duration[1]) * 1000);
        if (/^\d+(?:\.\d+)?$/.test(trimmed)) return clampRetryMs(Number(trimmed) * 1000);
      }
      if (typeof value === 'number') return clampRetryMs(value * 1000);
    }
    const found = findStatedDelayMs(value, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Parse a back-off stated inside a provider error body (e.g. google.rpc.RetryInfo
 *  `retryDelay: "17s"`, `retry_after`, or prose `"try again in 1m26s"`). */
export function parseStatedRetryMs(body: unknown): number | undefined {
  if (body == null) return undefined;
  if (typeof body !== 'string') {
    const structured = findStatedDelayMs(body);
    if (structured !== undefined) return structured;
  }
  const text = typeof body === 'string' ? body : safeStringify(body);
  const prose = text ? PROSE_RETRY.exec(text) : null;
  if (prose) {
    let total: number | undefined;
    for (const [, amount, unitName] of prose[1].matchAll(DURATION_PART)) {
      const unit = UNIT_MS[unitName.toLowerCase()];
      if (!unit) break;
      total = (total ?? 0) + Number(amount) * unit;
    }
    if (total !== undefined) return clampRetryMs(total);
  }
  return undefined;
}

/** Parse an HTTP `Retry-After` header (delta-seconds or an HTTP-date) into a
 *  millisecond delay, clamped to 24h. Returns undefined when absent or unparseable. */
export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Math.min(Math.round(Number(trimmed) * 1000), MAX_RETRY_AFTER_MS);
  const when = Date.parse(trimmed);
  if (!Number.isNaN(when)) return Math.min(Math.max(0, when - Date.now()), MAX_RETRY_AFTER_MS);
  return undefined;
}

function detectDailyQuotaInBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const text = safeStringify(body).toLowerCase();
  return text.includes('perday') || text.includes('per_day') || text.includes('daily quota')
    || text.includes('tokens per day') || text.includes('requests per day');
}

/** Build an error for a non-OK upstream response, capturing status, Retry-After
 *  header, and optional body retry delay / daily quota signals. */
export function providerHttpError(res: Response, message: string, body?: unknown): ProviderHttpError {
  const err = new Error(message) as ProviderHttpError;
  err.status = res.status;
  const headerDelay = parseRetryAfterMs(res.headers?.get('retry-after'));
  const bodyDelay = body !== undefined ? parseStatedRetryMs(body) : parseStatedRetryMs(message);
  const retryAfterMs = headerDelay ?? bodyDelay;
  if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
  if (detectDailyQuotaInBody(body)) err.dailyQuotaExhausted = true;
  if (res.status === 403 && message && !/^\s*(?:.*\s)?403(?::|\s+)?forbidden\s*$/i.test(message)) {
    err.forbiddenReason = true;
  }
  return err;
}

export interface QuotaProbeConfig {
  url: string;
  metric: string;
  limitFields: string[];
  remainingFields: string[];
  notes?: string;
}

export interface QuotaProbeResult {
  metric: string;
  limit: number | null;
  remaining: number | null;
  notes?: string;
}

export interface CompletionOptions {
  model?: string;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  tools?: ChatToolDefinition[];
  tool_choice?: ChatToolChoice;
  parallel_tool_calls?: boolean;
  response_format?: { type: 'text' | 'json_object' | 'json_schema'; json_schema?: Record<string, unknown> };
  seed?: number;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  reasoning_effort?: 'low' | 'medium' | 'high';
  /** Per-call HTTP timeout override (stripped before sending upstream). */
  timeoutMs?: number;
  /** External cancellation signal (used by auto:race and in-flight hedging). */
  signal?: AbortSignal;
  /** Optional quota observation context for rate-limit header learning. */
  quotaContext?: { keyId?: number | null; orgId?: number };
}

export type ResponseHeaderObserver = (
  res: Response,
  ctx: { platform: Platform; modelId: string; keyId?: number | null; orgId?: number },
) => void;

let responseHeaderObserver: ResponseHeaderObserver | null = null;

/** Register a global observer called on upstream provider responses (used by
 *  services/provider-quota.ts to learn rate-limit ceilings from headers
 *  without introducing an import cycle with providers/). */
export function setResponseHeaderObserver(fn: ResponseHeaderObserver | null): void {
  responseHeaderObserver = fn;
}

export function notifyResponseHeaders(
  res: Response,
  ctx: { platform: Platform; modelId: string; keyId?: number | null; orgId?: number },
): void {
  if (!responseHeaderObserver) return;
  try {
    responseHeaderObserver(res, ctx);
  } catch {
    // Never fail an inference call due to quota-header telemetry.
  }
}

export abstract class BaseProvider {
  abstract readonly platform: Platform;
  abstract readonly name: string;
  /** Providers whose free tier needs no API key (e.g. Kilo's anonymous gateway).
   * When true, the gateway stores a sentinel key row so routing still considers
   * the platform "configured", and the provider omits the Authorization header
   * on outgoing requests. Defaults to false; set by subclasses. */
  keyless = false;
  /** Optional metadata describing a balance/credits probe endpoint. */
  quotaProbe?: QuotaProbeConfig;
  /** Optional override for live model discovery base URL. */
  get apiBaseUrl(): string | undefined { return undefined; }

  abstract chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse>;

  abstract streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk>;

  abstract validateKey(apiKey: string): Promise<boolean>;

  /** Optional provider-balance probe (OpenRouter / SiliconFlow / etc.). */
  async fetchQuota?(apiKey: string): Promise<QuotaProbeResult | null>;

  protected async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = 15000,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const signal = externalSignal
      ? (typeof AbortSignal.any === 'function'
          ? AbortSignal.any([controller.signal, externalSignal])
          : controller.signal)
      : controller.signal;
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal && typeof AbortSignal.any !== 'function') {
      if (externalSignal.aborted) controller.abort(externalSignal.reason);
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      return await proxyFetch(url, { ...init, signal }, this.platform);
    } finally {
      clearTimeout(timeout);
      if (externalSignal && typeof AbortSignal.any !== 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  protected makeId(): string {
    return `chatcmpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Shared SSE reader for OpenAI-wire streaming endpoints (#231 audit).
   *
   * Hardened against the upstream failure modes observed live:
   *  - Inactivity timeout: fetchWithTimeout's abort timer dies the moment
   *    response HEADERS arrive, so a provider that stalls mid-body used to
   *    hang the client forever. Each read now has its own deadline.
   *  - Abrupt EOF: a stream that ends without `[DONE]` AND without any
   *    `finish_reason` is a truncated generation, not a completion. It used
   *    to end the generator silently (truncation logged as success); it now
   *    throws a retryable error so the proxy can fail over or report it.
   *    Providers that skip `[DONE]` but do send a terminal finish_reason
   *    (several compat shims) still complete normally.
   *
   * Malformed data lines are skipped, matching previous behavior.
   */
  protected async *readSseStream(
    res: Response,
    inactivityTimeoutMs = 90000,
  ): AsyncGenerator<ChatCompletionChunk> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let buffer = '';
    let sawFinishReason = false;

    try {
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${this.name} stream stalled: no data for ${inactivityTimeoutMs}ms (timeout)`)),
              inactivityTimeoutMs,
            );
          }),
        ]).finally(() => clearTimeout(timer));

        const { done, value } = result;
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6);
          if (data === '[DONE]') return;
          try {
            const chunk = JSON.parse(data) as ChatCompletionChunk;
            if (chunk.choices?.some((c: { finish_reason: string | null }) => c.finish_reason != null)) sawFinishReason = true;
            yield chunk;
          } catch {
            // Skip malformed chunks
          }
        }
      }
    } finally {
      reader.cancel().catch(() => { /* upstream already gone */ });
    }

    if (!sawFinishReason) {
      throw new Error(`${this.name} stream ended unexpectedly (no [DONE], no finish_reason) — connection reset or truncated upstream`);
    }
  }
}
