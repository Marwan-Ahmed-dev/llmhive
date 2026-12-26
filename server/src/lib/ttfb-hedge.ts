/**
 * Slow-TTFB first-byte failover guard.
 *
 * When streaming from an upstream provider, a stalled TCP socket can hang for
 * minutes before returning byte 1 — delaying fallback until the full retry
 * budget is exhausted. This guard arms a short pre-header deadline and aborts
 * ONLY if no first real byte arrives before the deadline. Once byte 1 flows
 * (headers flushed), `disarm()` clears the timer so long generations proceed
 * without interruption.
 */

export const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 25_000;
export const REASONING_FIRST_BYTE_TIMEOUT_MS = 45_000;

const REASONING_MODEL_RE = /r1|qwq|thinking|o1|o3|reasoner/i;

export function getFirstByteTimeoutMs(modelId?: string | null): number {
  const envOverride = Number(process.env.FIRST_BYTE_TIMEOUT_MS);
  if (Number.isFinite(envOverride) && envOverride > 0) return envOverride;
  if (modelId && REASONING_MODEL_RE.test(modelId)) {
    return REASONING_FIRST_BYTE_TIMEOUT_MS;
  }
  return DEFAULT_FIRST_BYTE_TIMEOUT_MS;
}

export interface FirstByteGuard {
  signal: AbortSignal;
  timeoutMs: number;
  timedOut: () => boolean;
  disarm: () => void;
}

export function createFirstByteGuard(modelId?: string | null, overrideMs?: number): FirstByteGuard {
  const timeoutMs =
    typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0
      ? overrideMs
      : getFirstByteTimeoutMs(modelId);
  const controller = new AbortController();
  let didTimeout = false;
  let disarmed = false;

  const timer = setTimeout(() => {
    if (disarmed) return;
    didTimeout = true;
    const err = new Error(`first-byte timeout after ${timeoutMs}ms`);
    err.name = 'FirstByteTimeoutError';
    controller.abort(err);
  }, timeoutMs);
  timer.unref?.();

  return {
    signal: controller.signal,
    timeoutMs,
    timedOut: () => didTimeout,
    disarm: () => {
      if (disarmed) return;
      disarmed = true;
      clearTimeout(timer);
    },
  };
}
