// Sliding window rate limit tracker with SQLite persistence.
//
// Phase 0.1: writes are batched off the hot path.
// Phase 1.5: ledger is per-org so org A's quota burn does not leak into
//   org B's dashboard, and canMakeRequest(orgId) only counts THIS org's
//   usage on the key. Shared-upstream-key contention (one key, many orgs)
//   is surfaced via getSharedKeyContention — the dashboard can warn an
//   operator "other orgs are using 80% of this key's daily cap".
//
// recordRequest/recordTokens push to an in-memory queue (zero DB I/O on the
// caller's tick). A debounced flush worker drains the queue into a single
// batched INSERT, plus one DELETE-pruning sweep per minute. Reads remain
// consistent by UNION-ing the queue into persisted counts — so the router
// never under-counts a write that hasn't hit SQLite yet.

import { getDb } from '../db/index.js';

interface Window {
  timestamps: number[];
  tokenCount: number;
  tokenTimestamps: { ts: number; tokens: number }[];
}

// In-memory window keys: include orgId so two orgs sharing a key get
// independent rolling counts. Format: "platform:modelId:keyId:orgId:type".
const windows = new Map<string, Window>();
type RateLimitDb = ReturnType<typeof getDb>;
type UsageKind = 'request' | 'tokens';

function getWindow(key: string): Window {
  let w = windows.get(key);
  if (!w) {
    w = { timestamps: [], tokenCount: 0, tokenTimestamps: [] };
    windows.set(key, w);
  }
  return w;
}

function pruneTimestamps(timestamps: number[], windowMs: number, now: number): number[] {
  const cutoff = now - windowMs;
  return timestamps.filter(ts => ts > cutoff);
}

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

function withDb<T>(fn: (db: RateLimitDb) => T): T | undefined {
  try {
    return fn(getDb());
  } catch {
    return undefined;
  }
}

// ── Async write queue ─────────────────────────────────────────────────────
//
// Why: previously every recordRequest/recordTokens ran a synchronous INSERT
// plus a DELETE on SQLite. That puts a floor on tail latency. Now writes
// queue in memory and a debounced worker flushes them as a batched
// transaction. The in-memory `windows` map is still updated synchronously by
// the callers, so RPM/TPM math stays correct without the queue.

interface PendingUsageEvent {
  platform: string;
  modelId: string;
  /**
   * `null` for keyless providers / image-gen calls that have no per-key
   * quota (pollinations, fal, replicate etc.). Stored as a nullable column
   * in `usage_events`; rolled up to the org-level counter.
   */
  keyId: number | null;
  orgId: number;
  kind: UsageKind;
  tokens: number;
  createdAtMs: number;
}

const pendingUsage: PendingUsageEvent[] = [];
const FLUSH_INTERVAL_MS = 250;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastPruneAtMs = 0;
const PRUNE_INTERVAL_MS = MINUTE;
let usagePruneCountForTests = 0;

function queueUsage(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  kind: UsageKind,
  tokens: number,
  now: number,
) {
  pendingUsage.push({ platform, modelId, keyId, orgId, kind, tokens, createdAtMs: now });
  scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushPendingUsageWrites();
  }, FLUSH_INTERVAL_MS);
  // Don't keep the Node process alive just for the flush worker.
  flushTimer?.unref?.();
}

export async function flushPendingUsageWrites(): Promise<void> {
  if (pendingUsage.length === 0) return;
  const batch = pendingUsage.splice(0, pendingUsage.length);
  withDb(db => {
    const insert = db.prepare(`
      INSERT INTO rate_limit_usage (platform, model_id, key_id, org_id, kind, tokens, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const tx = db.transaction((events: PendingUsageEvent[]) => {
      for (const e of events) {
        insert.run(e.platform, e.modelId, e.keyId, e.orgId, e.kind, e.tokens, e.createdAtMs);
      }
    });
    tx(batch);

    const now = Date.now();
    if (now - lastPruneAtMs >= PRUNE_INTERVAL_MS) {
      db.prepare('DELETE FROM rate_limit_usage WHERE created_at_ms <= ?').run(now - DAY);
      lastPruneAtMs = now;
      usagePruneCountForTests++;
    }
  });
}

// ── Test-only helpers ─────────────────────────────────────────────────────
// Exported with `__` prefix to mark them as not part of the public API.
// Production code must never import these.

export function __resetUsageQueueForTests(): void {
  pendingUsage.length = 0;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

export function __getUsageQueueSizeForTests(): number {
  return pendingUsage.length;
}

export function __getUsagePruneCountForTests(): number {
  return usagePruneCountForTests;
}

export function __resetUsagePruneCountForTests(): void {
  usagePruneCountForTests = 0;
  lastPruneAtMs = 0;
}

function queuedCount(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  kind: UsageKind,
  windowMs: number,
  now: number,
): number {
  const cutoff = now - windowMs;
  let n = 0;
  for (const e of pendingUsage) {
    if (
      e.platform === platform &&
      e.modelId === modelId &&
      e.keyId === keyId &&
      e.orgId === orgId &&
      e.kind === kind &&
      e.createdAtMs > cutoff
    ) {
      n += kind === 'tokens' ? e.tokens : 1;
    }
  }
  return n;
}

function queuedProviderRequestCount(
  platform: string,
  keyId: number,
  windowMs: number,
  now: number,
): number {
  // Provider-wide count is the SUM across every org sharing the key — that
  // is what the upstream provider sees. Per-org breakdown is exposed via
  // getSharedKeyContention.
  const cutoff = now - windowMs;
  let n = 0;
  for (const e of pendingUsage) {
    if (
      e.platform === platform &&
      e.keyId === keyId &&
      e.kind === 'request' &&
      e.createdAtMs > cutoff
    ) {
      n++;
    }
  }
  return n;
}

function countPersistedRequests(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  windowMs: number,
  now: number,
): number | undefined {
  const persisted = withDb(db => {
    const row = db.prepare(`
      SELECT COUNT(*) AS used
        FROM rate_limit_usage
       WHERE platform = ?
         AND model_id = ?
         AND key_id = ?
         AND org_id = ?
         AND kind = 'request'
         AND created_at_ms > ?
    `).get(platform, modelId, keyId, orgId, now - windowMs) as { used: number };
    return row.used;
  });
  if (persisted === undefined) return undefined;
  return persisted + queuedCount(platform, modelId, keyId, orgId, 'request', windowMs, now);
}

function sumPersistedTokens(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  windowMs: number,
  now: number,
): number | undefined {
  const persisted = withDb(db => {
    const row = db.prepare(`
      SELECT COALESCE(SUM(tokens), 0) AS used
        FROM rate_limit_usage
       WHERE platform = ?
         AND model_id = ?
         AND key_id = ?
         AND org_id = ?
         AND kind = 'tokens'
         AND created_at_ms > ?
    `).get(platform, modelId, keyId, orgId, now - windowMs) as { used: number };
    return row.used;
  });
  if (persisted === undefined) return undefined;
  return persisted + queuedCount(platform, modelId, keyId, orgId, 'tokens', windowMs, now);
}

function memoryRequestCount(key: string, windowMs: number, now: number): number {
  const w = getWindow(key);
  w.timestamps = pruneTimestamps(w.timestamps, windowMs, now);
  return w.timestamps.length;
}

function memoryTokenCount(key: string, windowMs: number, now: number): number {
  const w = getWindow(key);
  w.tokenTimestamps = w.tokenTimestamps.filter(t => t.ts > now - windowMs);
  return w.tokenTimestamps.reduce((sum, t) => sum + t.tokens, 0);
}

function requestCount(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  windowMs: number,
  now: number,
): number {
  const persisted = countPersistedRequests(platform, modelId, keyId, orgId, windowMs, now);
  if (persisted !== undefined) return persisted;
  const type = windowMs === MINUTE ? 'rpm' : 'rpd';
  return memoryRequestCount(`${platform}:${modelId}:${keyId}:${orgId}:${type}`, windowMs, now);
}

function tokenCount(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  windowMs: number,
  now: number,
): number {
  const persisted = sumPersistedTokens(platform, modelId, keyId, orgId, windowMs, now);
  if (persisted !== undefined) return persisted;
  const type = windowMs === MINUTE ? 'tpm' : 'tpd';
  return memoryTokenCount(`${platform}:${modelId}:${keyId}:${orgId}:${type}`, windowMs, now);
}

export function canMakeRequest(
  platform: string,
  modelId: string,
  keyId: number,
  orgId: number,
  limits: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null },
): boolean {
  const now = Date.now();

  if (limits.rpm !== null) {
    if (requestCount(platform, modelId, keyId, orgId, MINUTE, now) >= limits.rpm) return false;
  }

  if (limits.rpd !== null) {
    if (requestCount(platform, modelId, keyId, orgId, DAY, now) >= limits.rpd) return false;
  }

  return true;
}

export function canUseTokens(
  platform: string,
  modelId: string,
  keyId: number,
  orgId: number,
  estimatedTokens: number,
  limits: { tpm: number | null; tpd: number | null },
): boolean {
  const now = Date.now();

  if (limits.tpm !== null) {
    const used = tokenCount(platform, modelId, keyId, orgId, MINUTE, now);
    if (used + estimatedTokens > limits.tpm) return false;
  }

  if (limits.tpd !== null) {
    const used = tokenCount(platform, modelId, keyId, orgId, DAY, now);
    if (used + estimatedTokens > limits.tpd) return false;
  }

  return true;
}

// ── Provider-wide daily request caps (#162) ──
// Some providers enforce one daily REQUEST quota across the WHOLE account,
// shared by every model — not per model. OpenRouter's free tier is the classic
// case: ~1000 requests/day total (50/day if you've bought <10 credits) no
// matter how many different free models you spread them across. The
// per-(platform,model,key,org) rpd ledger can't see that, so without a
// provider-wide gate the router happily fires (models × rpd) requests and
// earns surprise 429s.
//
// Phase 1.5: provider-wide count remains the SUM across all orgs sharing
// the key — that is what the upstream provider sees. Per-org breakdown is
// exposed separately via getSharedKeyContention.
//
// Defaults below; override per provider with an env var, e.g.
//   PROVIDER_DAILY_REQUEST_CAP_OPENROUTER=50   (set 0 to disable the cap)
const DEFAULT_PROVIDER_DAILY_REQUEST_CAPS: Record<string, number> = {
  openrouter: 1000,
};

export function getProviderDailyRequestCap(platform: string): number | null {
  const raw = process.env[`PROVIDER_DAILY_REQUEST_CAP_${platform.toUpperCase()}`];
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n === 0 ? null : n;
  }
  return DEFAULT_PROVIDER_DAILY_REQUEST_CAPS[platform] ?? null;
}

function countPersistedProviderRequests(
  platform: string,
  keyId: number,
  windowMs: number,
  now: number,
): number | undefined {
  const persisted = withDb(db => {
    const row = db.prepare(`
      SELECT COUNT(*) AS used
        FROM rate_limit_usage
       WHERE platform = ?
         AND key_id = ?
         AND kind = 'request'
         AND created_at_ms > ?
    `).get(platform, keyId, now - windowMs) as { used: number };
    return row.used;
  });
  if (persisted === undefined) return undefined;
  return persisted + queuedProviderRequestCount(platform, keyId, windowMs, now);
}

// Total requests today for a provider account+key, summed across every model
// AND every org (provider-wide is intentionally unscoped by org — the
// upstream provider sees one account).
export function providerDailyRequestCount(platform: string, keyId: number, now = Date.now()): number {
  const persisted = countPersistedProviderRequests(platform, keyId, DAY, now);
  if (persisted !== undefined) return persisted;
  // DB-unavailable fallback: sum the per-model rpd windows for this platform+key.
  // Window key format is "platform:modelId:keyId:orgId:rpd" (modelId may contain
  // ':' — e.g. "deepseek/deepseek-v3.1:free" — so we match the trailing
  // segments rather than endsWith the whole tail).
  //   parts[parts.length - 1] === 'rpd'
  //   parts[parts.length - 3] === String(keyId)
  let total = 0;
  for (const [key, w] of windows) {
    if (!key.startsWith(`${platform}:`)) continue;
    const parts = key.split(':');
    if (parts.length < 5) continue;
    if (parts[parts.length - 1] !== 'rpd') continue;
    if (Number(parts[parts.length - 3]) !== keyId) continue;
    total += pruneTimestamps(w.timestamps, DAY, now).length;
  }
  return total;
}

// False when this provider account+key has hit its shared daily request cap, so
// the router skips every model on that provider for this key until UTC-ish reset.
export function canUseProvider(platform: string, keyId: number, now = Date.now()): boolean {
  const cap = getProviderDailyRequestCap(platform);
  if (cap === null) return true;
  return providerDailyRequestCount(platform, keyId, now) < cap;
}

// ── Shared-upstream-key contention (Phase 1.5) ──
//
// When multiple orgs share the same upstream API key (a common pattern: a
// friend group runs their own orgs but pools one free-tier key), the
// per-org ledger alone hides the upstream-side reality. This helper
// decomposes the day's usage on a (platform, keyId) into "this org" vs
// "other orgs" so the dashboard can warn operators they're sharing a
// saturating key.
//
// Returns null when no other orgs share the key (no contention to surface).
// Otherwise returns counts in the day window. The router does NOT block on
// contention — this is a reporting/UI concern; the operator can choose to
// rotate the key or split the pool.
export interface SharedKeyContention {
  thisOrg: number;
  others: number;
  total: number;
  /** Number of distinct other orgs sharing the key. */
  otherOrgCount: number;
}
export function getSharedKeyContention(
  platform: string,
  keyId: number,
  orgId: number,
  now: number = Date.now(),
): SharedKeyContention | null {
  // Persisted + queued counts per org for the day window.
  const withDbRow = withDb(db => {
    return db.prepare(`
      SELECT org_id, COUNT(*) AS used
        FROM rate_limit_usage
       WHERE platform = ?
         AND key_id = ?
         AND kind = 'request'
         AND created_at_ms > ?
       GROUP BY org_id
    `).all(platform, keyId, now - DAY) as { org_id: number; used: number }[];
  });
  const byOrg: Map<number, number> = new Map();
  if (withDbRow) {
    for (const r of withDbRow) byOrg.set(r.org_id, r.used);
  } else {
    // DB unavailable — sum from the in-memory windows keyed by orgId.
    for (const [key, w] of windows) {
      // Window key: "platform:modelId:keyId:orgId:rpd"
      // modelId may contain ':', so use endsWith + a manual prefix match.
      if (!key.startsWith(`${platform}:`)) continue;
      if (!key.endsWith(`:${keyId}:rpd`)) continue;
      const parts = key.split(':');
      // parts = [platform, ...modelId, keyId, orgId, 'rpd'] — modelId may be multi-segment
      const orgIdStr = parts[parts.length - 2];
      const o = Number(orgIdStr);
      if (!Number.isFinite(o)) continue;
      byOrg.set(o, (byOrg.get(o) ?? 0) + pruneTimestamps(w.timestamps, DAY, now).length);
    }
  }
  // Include any queued events that haven't flushed yet.
  for (const e of pendingUsage) {
    if (
      e.platform === platform &&
      e.keyId === keyId &&
      e.kind === 'request' &&
      e.createdAtMs > now - DAY
    ) {
      byOrg.set(e.orgId, (byOrg.get(e.orgId) ?? 0) + 1);
    }
  }

  const thisOrg = byOrg.get(orgId) ?? 0;
  let others = 0;
  let otherOrgCount = 0;
  for (const [o, n] of byOrg) {
    if (o === orgId) continue;
    others += n;
    otherOrgCount += 1;
  }
  if (otherOrgCount === 0) return null;
  return { thisOrg, others, total: thisOrg + others, otherOrgCount };
}

export function recordRequest(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
) {
  const now = Date.now();

  const rpmKey = `${platform}:${modelId}:${keyId}:${orgId}:rpm`;
  getWindow(rpmKey).timestamps.push(now);

  const rpdKey = `${platform}:${modelId}:${keyId}:${orgId}:rpd`;
  getWindow(rpdKey).timestamps.push(now);

  queueUsage(platform, modelId, keyId, orgId, 'request', 0, now);
}

export function recordTokens(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  tokens: number,
) {
  const now = Date.now();

  const tpmKey = `${platform}:${modelId}:${keyId}:${orgId}:tpm`;
  getWindow(tpmKey).tokenTimestamps.push({ ts: now, tokens });

  const tpdKey = `${platform}:${modelId}:${keyId}:${orgId}:tpd`;
  getWindow(tpdKey).tokenTimestamps.push({ ts: now, tokens });

  queueUsage(platform, modelId, keyId, orgId, 'tokens', tokens, now);
}

// Cooldown: when a provider returns 429, block that model+key for a period
const cooldowns = new Map<string, number>(); // key -> expiry timestamp

// Escalating cooldown: track hits per key over a rolling 24h window so a
// daily-quota exhaustion (OpenRouter free: 50/day, Cohere free: 33/day, etc.)
// quarantines the key for the rest of the day instead of looping through
// the 2-minute cooldown 20 times per request and consuming every fallback slot.
// In-memory only — state resets on restart, which is fine (a clean restart
// will re-escalate on the next 429 if the quota is genuinely exhausted).
const cooldownHits = new Map<string, number[]>(); // key -> timestamps of recent cooldown set events
const HOUR = 60 * MINUTE;
const COOLDOWN_DURATIONS = [
  2 * MINUTE,   // 1st hit in 24h
  10 * MINUTE,  // 2nd
  HOUR,         // 3rd
  DAY,          // 4th and beyond
];

export function getNextCooldownDuration(platform: string, modelId: string, keyId: number | null): number {
  const key = `${platform}:${modelId}:${keyId}`;
  const now = Date.now();
  const hits = (cooldownHits.get(key) ?? []).filter(t => t > now - DAY);
  hits.push(now);
  cooldownHits.set(key, hits);
  const idx = Math.min(hits.length - 1, COOLDOWN_DURATIONS.length - 1);
  return COOLDOWN_DURATIONS[idx]!;
}

// ── Recovery probe (Phase 3.2) ──────────────────────────────────────────────
// When every key for a model is on cooldown, the router would normally surface
// a "no usable keys" error to the client. Instead, we drop to a 1-RPM
// recovery probe: each minute, try ONE previously-cooled key. If the probe
// succeeds (provider returns 2xx), drop the cooldown so the model becomes
// routable again immediately. If it fails, leave the cooldown in place and
// try the next key next minute.
//
// This is implemented here as a tiny probe gate that selectKeyForModel
// checks before declaring a model exhausted. State is in-memory (per-process)
// — a restart resets to fresh state, which is the correct behavior (a fresh
// process shouldn't inherit stale "all keys exhausted" assumptions).
const RECOVERY_INTERVAL_MS = 60 * 1000; // 1 minute between probes per model
const lastProbeAt = new Map<string, number>(); // `${platform}:${modelId}` -> ts

export function shouldRecoveryProbe(platform: string, modelId: string): boolean {
  const key = `${platform}:${modelId}`;
  const now = Date.now();
  const last = lastProbeAt.get(key) ?? 0;
  if (now - last < RECOVERY_INTERVAL_MS) return false;
  lastProbeAt.set(key, now);
  return true;
}

export function __resetRecoveryProbeForTests(): void {
  lastProbeAt.clear();
}

// Short cooldown for a transient (per-minute) 429 — recovers within ~one window.
const TRANSIENT_COOLDOWN_MS = 90 * 1000;

// Long cooldown for a 402 Payment Required (provider/key out of credits). Unlike
// a 429, this won't clear on the next minute/day window — it needs a top-up or
// billing reset. Bench the model+key for a full day so the router fails over to
// other providers instead of re-hammering a dead key every retry. Re-escalates
// on the next 402 after expiry if still unpaid; a restart re-benches on first hit.
export const PAYMENT_REQUIRED_COOLDOWN_MS = DAY;

// Long cooldown for a 403 Forbidden on a key that already passed validateKey
// (so it is not a dead key — the health checker disables those). A request-time
// 403 means this key's tier can't reach this specific model (e.g. gpt-4o on
// GitHub Models' free tier, subscription-only models on Cloudflare). That won't
// change within a minute window, so bench this model+key for a full day and let
// the router fail over to a model the key can actually serve. See issue #256.
export const MODEL_FORBIDDEN_COOLDOWN_MS = DAY;

// Decide how long to bench a model+key after an upstream 429. Escalate to the
// long quarantine (getNextCooldownDuration, up to 24h) ONLY when the model is
// genuinely at its DAILY limit (RPD or TPD) — that won't recover until the
// provider's daily reset, so a long bench avoids hammering a truly-dead key.
//
// A transient RPM/TPM 429 gets a short fixed cooldown and does NOT count toward
// escalation. This is the common case for providers with a tight per-minute
// token budget but a large daily quota — e.g. groq gpt-oss-120b has rpd=1000
// yet tpm=8000, so a single burst of large prompts 429s on TPM while the daily
// quota is barely touched. Without this split, those transient bursts escalated
// (2m → 10m → 1h → 24h) and quarantined a perfectly healthy provider for the
// rest of the day. Daily counters are persisted (countPersistedRequests /
// sumPersistedTokens), so this verdict is stable across restarts.
export function getCooldownDurationForLimit(
  platform: string,
  modelId: string,
  keyId: number | null,
  orgId: number,
  limits: { rpd: number | null; tpd: number | null },
  retryAfterMs?: number | null,
): number {
  const now = Date.now();
  const rpdExhausted =
    limits.rpd !== null && requestCount(platform, modelId, keyId, orgId, DAY, now) >= limits.rpd;
  const tpdExhausted =
    limits.tpd !== null && tokenCount(platform, modelId, keyId, orgId, DAY, now) >= limits.tpd;
  const base = (rpdExhausted || tpdExhausted)
    ? getNextCooldownDuration(platform, modelId, keyId)
    : TRANSIENT_COOLDOWN_MS;
  // Honor an upstream Retry-After as a floor: never bench shorter than our own
  // heuristic, but extend (capped at a day) when the provider explicitly asks
  // to wait longer than we otherwise would.
  if (retryAfterMs != null && retryAfterMs > base) return Math.min(retryAfterMs, DAY);
  return base;
}

function persistedCooldownExpiry(
  platform: string,
  modelId: string,
  keyId: number,
): number | null | undefined {
  return withDb(db => {
    const row = db.prepare(`
      SELECT expires_at_ms
        FROM rate_limit_cooldowns
       WHERE platform = ?
         AND model_id = ?
         AND key_id = ?
    `).get(platform, modelId, keyId) as { expires_at_ms: number } | undefined;
    return row?.expires_at_ms ?? null;
  });
}

function persistCooldown(platform: string, modelId: string, keyId: number | null, expiresAtMs: number) {
  withDb(db => {
    db.prepare(`
      INSERT INTO rate_limit_cooldowns (platform, model_id, key_id, expires_at_ms)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(platform, model_id, key_id)
      DO UPDATE SET expires_at_ms = excluded.expires_at_ms
    `).run(platform, modelId, keyId, expiresAtMs);
  });
}

function clearPersistedCooldown(platform: string, modelId: string, keyId: number) {
  withDb(db => {
    db.prepare(`
      DELETE FROM rate_limit_cooldowns
       WHERE platform = ?
         AND model_id = ?
         AND key_id = ?
    `).run(platform, modelId, keyId);
  });
}

export function setCooldown(platform: string, modelId: string, keyId: number | null, durationMs = 60_000) {
  const key = `${platform}:${modelId}:${keyId}:cooldown`;
  const expiresAtMs = Date.now() + durationMs;
  cooldowns.set(key, expiresAtMs);
  persistCooldown(platform, modelId, keyId, expiresAtMs);
}

export function isOnCooldown(platform: string, modelId: string, keyId: number): boolean {
  const key = `${platform}:${modelId}:${keyId}:cooldown`;
  const now = Date.now();
  const persistedExpiry = persistedCooldownExpiry(platform, modelId, keyId);
  if (persistedExpiry !== undefined && persistedExpiry !== null) {
    if (now > persistedExpiry) {
      cooldowns.delete(key);
      clearPersistedCooldown(platform, modelId, keyId);
      return false;
    }
    cooldowns.set(key, persistedExpiry);
    return true;
  }

  const expiry = cooldowns.get(key);
  if (!expiry) return false;
  if (now > expiry) {
    cooldowns.delete(key);
    return false;
  }
  return true;
}

export function getRateLimitStatus(
  platform: string,
  modelId: string,
  keyId: number,
  orgId: number,
  limits: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null },
) {
  const now = Date.now();

  const status: {
    rpm: { used: number; limit: number | null };
    rpd: { used: number; limit: number | null };
    tpm: { used: number; limit: number | null };
    tpd: { used: number; limit: number | null };
    sharedContention?: SharedKeyContention;
  } = {
    rpm: { used: requestCount(platform, modelId, keyId, orgId, MINUTE, now), limit: limits.rpm },
    rpd: { used: requestCount(platform, modelId, keyId, orgId, DAY, now), limit: limits.rpd },
    tpm: { used: tokenCount(platform, modelId, keyId, orgId, MINUTE, now), limit: limits.tpm },
    tpd: { used: tokenCount(platform, modelId, keyId, orgId, DAY, now), limit: limits.tpd },
  };
  // Surface the shared-key warning so the dashboard can render it. We always
  // attach the field when there ARE other orgs sharing the key (even if
  // others is small) so the UI has the data to decide its own threshold.
  const contention = getSharedKeyContention(platform, keyId, orgId, now);
  if (contention !== null) status.sharedContention = contention;
  return status;
}

/** Lightweight synchronous check of live in-memory RPM/RPD/TPM/TPD window
 *  utilization [0..1] for headroom scoring (zero DB I/O). Returns the highest
 *  utilization fraction across active keys and configured limits, or 0 when
 *  unused or no limits are defined. */
export function getMaxRateWindowUtilization(
  platform: string,
  modelId: string,
  limits: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null },
): number {
  const hasAny = (limits.rpm != null && limits.rpm > 0)
    || (limits.rpd != null && limits.rpd > 0)
    || (limits.tpm != null && limits.tpm > 0)
    || (limits.tpd != null && limits.tpd > 0);
  if (!hasAny) return 0;

  const prefix = `${platform}:${modelId}:`;
  const now = Date.now();
  const minCutoff = now - MINUTE;
  const dayCutoff = now - DAY;
  let peak = 0;

  for (const [k, w] of windows) {
    if (!k.startsWith(prefix)) continue;
    if (k.endsWith(':request')) {
      if (limits.rpm != null && limits.rpm > 0) {
        let cnt = 0;
        for (const ts of w.timestamps) if (ts > minCutoff) cnt++;
        peak = Math.max(peak, Math.min(1, cnt / limits.rpm));
      }
      if (limits.rpd != null && limits.rpd > 0) {
        let cnt = 0;
        for (const ts of w.timestamps) if (ts > dayCutoff) cnt++;
        peak = Math.max(peak, Math.min(1, cnt / limits.rpd));
      }
    } else if (k.endsWith(':tokens')) {
      if (limits.tpm != null && limits.tpm > 0) {
        let sum = 0;
        for (const entry of w.tokenTimestamps) if (entry.ts > minCutoff) sum += entry.tokens;
        peak = Math.max(peak, Math.min(1, sum / limits.tpm));
      }
      if (limits.tpd != null && limits.tpd > 0) {
        let sum = 0;
        for (const entry of w.tokenTimestamps) if (entry.ts > dayCutoff) sum += entry.tokens;
        peak = Math.max(peak, Math.min(1, sum / limits.tpd));
      }
    }
  }
  return peak;
}

// ── Upstream #2497: 402-streak 24h key benching ─────────────────────────────
const KEY_402_STREAK_THRESHOLD = 2;
const KEY_402_BENCH_MS = DAY;
const key402Streaks = new Map<string, number>();
const key402BenchUntil = new Map<string, number>();

export function recordKey402Streak(platform: string, keyId: number, now = Date.now()): boolean {
  const k = `${platform}:${keyId}`;
  const next = (key402Streaks.get(k) ?? 0) + 1;
  key402Streaks.set(k, next);
  if (next >= KEY_402_STREAK_THRESHOLD) {
    key402BenchUntil.set(k, now + KEY_402_BENCH_MS);
    return true;
  }
  return false;
}

export function resetKey402Streak(platform: string, keyId: number): void {
  const k = `${platform}:${keyId}`;
  key402Streaks.delete(k);
  key402BenchUntil.delete(k);
}

export function isKeyBenched402(platform: string, keyId: number, now = Date.now()): boolean {
  const k = `${platform}:${keyId}`;
  const until = key402BenchUntil.get(k);
  if (!until) return false;
  if (now >= until) {
    key402BenchUntil.delete(k);
    key402Streaks.delete(k);
    return false;
  }
  return true;
}

// ── Upstream #2435: repeated 404 24h route benching ─────────────────────────
const MODEL_404_THRESHOLD = 2;
const MODEL_404_BENCH_MS = DAY;
const model404Hits = new Map<string, number>();
const model404BenchUntil = new Map<string, number>();

export function recordModel404Hit(platform: string, modelId: string, now = Date.now()): boolean {
  const k = `${platform}:${modelId}`;
  const next = (model404Hits.get(k) ?? 0) + 1;
  model404Hits.set(k, next);
  if (next >= MODEL_404_THRESHOLD) {
    model404BenchUntil.set(k, now + MODEL_404_BENCH_MS);
    return true;
  }
  return false;
}

export function isModel404Benched(platform: string, modelId: string, now = Date.now()): boolean {
  const k = `${platform}:${modelId}`;
  const until = model404BenchUntil.get(k);
  if (!until) return false;
  if (now >= until) {
    model404BenchUntil.delete(k);
    model404Hits.delete(k);
    return false;
  }
  return true;
}

export function __resetBenchStateForTests(): void {
  key402Streaks.clear();
  key402BenchUntil.clear();
  model404Hits.clear();
  model404BenchUntil.clear();
}
