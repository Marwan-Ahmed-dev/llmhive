import { getSetting } from '../db/index.js';
import { sanitizeProviderErrorMessage } from './error-redaction.js';

export interface FallbackHopRecord {
  platform: string;
  model: string;
  keyId: number;
  outcome: string;
  startOffsetMs: number;
  durationMs: number;
  message?: string;
}

export class HedgeAbortError extends Error {
  readonly isHedgeAbort = true;
  constructor(message = 'Aborted by retry time budget') {
    super(message);
    this.name = 'HedgeAbortError';
  }
}

export function getFallbackTimeBudgetMs(): number {
  const fromSetting = getSetting('fallback_time_budget_ms');
  const raw = fromSetting ?? process.env.FALLBACK_TIME_BUDGET_MS;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 45_000;
}

export function getFallbackMaxAttempts(): number {
  const fromSetting = getSetting('fallback_max_attempts');
  const raw = fromSetting ?? process.env.FALLBACK_MAX_ATTEMPTS;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Math.round(Number(raw));
    if (Number.isFinite(n)) return Math.max(1, Math.min(100, n));
  }
  return 20;
}

export function getMaxConsecutiveUpstreamFails(): number {
  const fromSetting = getSetting('max_consecutive_upstream_fails');
  const raw = fromSetting ?? process.env.MAX_CONSECUTIVE_UPSTREAM_FAILS;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Math.round(Number(raw));
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0; // disabled unless configured
}

export function shouldExposeFallbackDetail(): boolean {
  const fromSetting = getSetting('expose_fallback_detail_header');
  if (fromSetting === '1' || fromSetting === 'true') return true;
  if (fromSetting === '0' || fromSetting === 'false') return false;
  return process.env.FALLBACK_DETAIL_HEADER === '1';
}

export function shouldGracefulMidstreamClose(): boolean {
  const fromSetting = getSetting('graceful_midstream_close');
  if (fromSetting === '1' || fromSetting === 'true') return true;
  if (fromSetting === '0' || fromSetting === 'false') return false;
  return process.env.GRACEFUL_MIDSTREAM_CLOSE === '1';
}

const MAX_HEADER_LEN = 2048;
const MAX_HOPS_SHOWN = 10;
const MAX_MSG_LEN = 120;

export function formatFallbackDetailHeader(hops: FallbackHopRecord[]): string {
  if (hops.length === 0) return '';
  const shown = hops.slice(0, MAX_HOPS_SHOWN).map(h => {
    const msg = h.message
      ? sanitizeProviderErrorMessage(h.message).replace(/[\r\n;]+/g, ' ').slice(0, MAX_MSG_LEN)
      : '';
    return `${h.platform}/${h.model} key${h.keyId}=${h.outcome} t=${h.startOffsetMs}+${h.durationMs}ms${msg ? ` msg=${msg}` : ''}`;
  });
  let out = shown.join('; ');
  if (hops.length > MAX_HOPS_SHOWN) out += `; +${hops.length - MAX_HOPS_SHOWN} more`;
  return out.length > MAX_HEADER_LEN ? out.slice(0, MAX_HEADER_LEN) : out;
}

export interface RetryBudget {
  signal: globalThis.AbortSignal;
  budgetMs: number;
  remainingMs: () => number;
  isExceeded: () => boolean;
  disarm: () => void;
  dispose: () => void;
}

export function createRetryBudget(startedAt = Date.now(), budgetMs = getFallbackTimeBudgetMs()): RetryBudget {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disarmed = false;

  const remainingMs = () => (budgetMs <= 0 ? Infinity : Math.max(0, budgetMs - (Date.now() - startedAt)));
  const isExceeded = () => budgetMs > 0 && Date.now() - startedAt >= budgetMs;

  if (budgetMs > 0) {
    timer = setTimeout(() => {
      if (!disarmed && !controller.signal.aborted) {
        controller.abort(new HedgeAbortError(`Retry time budget ${Math.round(budgetMs / 1000)}s exceeded`));
      }
    }, budgetMs);
    timer.unref?.();
  }

  return {
    signal: controller.signal,
    budgetMs,
    remainingMs,
    isExceeded,
    disarm() {
      disarmed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    dispose() {
      disarmed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
