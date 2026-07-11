// Phase 2.8 — Provider-level parallel request gating.
//
// Some providers throttle HARD on concurrent requests. The proxy's
// per-minute rate-limit ledger catches the resulting 429s AFTER the
// damage is done — by the time the gate fires, the first N requests
// are already in flight and the provider's burst capacity is spent.
// Phase 2.8 adds an IN-FLIGHT counter per (org, provider, key) and
// rejects the N+1th request immediately, before any upstream work.
//
// This is a local-process gate. For a single-server proxy (the only
// supported topology today) that's correct — no distributed lock needed.
// State resets on restart, which is fine: a fresh process gets a fresh
// inflight budget.

interface Slot {
  orgId: number;
  provider: string;
  keyId: number;
}

interface AcquireInput extends Slot {
  /** Optional cap override; otherwise the per-provider default. */
  cap?: number;
}

export interface InflightToken {
  slot: Slot;
  id: number;
}

interface ReleaseInput extends Slot {
  token?: InflightToken;
}

const DEFAULT_CAP = Number(process.env.PARALLEL_GATE_DEFAULT) || 8;

/**
 * Per-provider default caps. Built-in providers with known concurrency
 * limits land here. Unknown providers get DEFAULT_CAP.
 */
export const DEFAULT_GATE_LIMITS: Record<string, number> = {
  // Ollama Cloud Free explicitly documents "1 concurrent model" (so
  // we cap at 1 per key to stay well inside the limit).
  ollama: 1,
  // Vercel AI Gateway free tier has tight concurrency on the shared
  // upstream. Cap at 4 per key.
  vercel: 4,
  // OVH keyless anonymous tier is "2 req/min per IP per model" — cap
  // at 1 concurrent to avoid burning both slots on overlap.
  ovh: 1,
  // Pollinations anonymous tier is "1 concurrent per IP". Cap at 1.
  pollinations: 1,
  // Kilo keyless anonymous is "200 req/hr per IP" — generous on rate
  // but no documented concurrency cap. Default is fine.
};

const inflight = new Map<string, number>();
const TOKEN_ID = { next: 1 };

function keyFor(slot: Slot): string {
  return `${slot.orgId}:${slot.provider}:${slot.keyId}`;
}

function capFor(input: AcquireInput): number {
  if (input.cap !== undefined) return input.cap;
  return DEFAULT_GATE_LIMITS[input.provider] ?? DEFAULT_CAP;
}

/**
 * Try to acquire a slot for an outgoing request. Returns a token on
 * success (must be passed to release() when the request finishes) or
 * null when the cap is hit. The caller should map null to a 429.
 */
export function tryAcquire(input: AcquireInput): InflightToken | null {
  const cap = capFor(input);
  const k = keyFor(input);
  const current = inflight.get(k) ?? 0;
  if (current >= cap) return null;
  inflight.set(k, current + 1);
  const token: InflightToken = { slot: { ...input }, id: TOKEN_ID.next++ };
  return token;
}

/** Release a previously-acquired slot. Safe to call without a token
 *  (looks up the slot by orgId/provider/keyId). Idempotent on
 *  repeated calls — second call is a no-op since the count would go
 *  negative. */
export function release(input: ReleaseInput): void {
  const k = keyFor(input);
  const current = inflight.get(k) ?? 0;
  if (current <= 0) return;
  inflight.set(k, current - 1);
}

export function getInflight(slot: Slot): number {
  return inflight.get(keyFor(slot)) ?? 0;
}

/** Total tracked slots — exposed for /api/health and the dashboard. */
export function inflightCount(): number {
  let total = 0;
  for (const v of inflight.values()) total += v;
  return total;
}

export function __resetParallelGateForTests(): void {
  inflight.clear();
}
