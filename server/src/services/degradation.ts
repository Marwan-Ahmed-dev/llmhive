import { getDb } from '../db/index.js';

export type DegradationMode = 'normal' | 'degraded';

export interface DegradationStatus {
  healthyProviders: number;
  totalProviders: number;
  ratio: number;
  state: DegradationMode;
  degradedAt: string | null;
}

function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

let state: DegradationMode = 'normal';
let degradedAtMs: number | null = null;
let belowSinceMs: number | null = null;
let aboveSinceMs: number | null = null;
let lastSnapshot = { healthyProviders: 0, totalProviders: 0, ratio: 1 };

export function computeHealthSnapshot(): { healthyProviders: number; totalProviders: number; ratio: number } {
  try {
    const rows = getDb().prepare(`
      SELECT platform,
             MAX(CASE WHEN status IN ('healthy', 'unknown') THEN 1 ELSE 0 END) AS has_healthy
        FROM api_keys
       WHERE enabled = 1 AND archived = 0
       GROUP BY platform
    `).all() as Array<{ platform: string; has_healthy: number }>;
    const totalProviders = rows.length;
    const healthyProviders = rows.filter(r => r.has_healthy === 1).length;
    const ratio = totalProviders === 0 ? 1 : healthyProviders / totalProviders;
    return { healthyProviders, totalProviders, ratio };
  } catch {
    return { healthyProviders: 0, totalProviders: 0, ratio: 1 };
  }
}

export function updateDegradationState(now = Date.now()): DegradationStatus {
  const threshold = envNum('DEGRADED_HEALTHY_RATIO', 0.5);
  const minProviders = envNum('DEGRADED_MIN_PROVIDERS', 3);
  const entryGraceMs = envNum('DEGRADED_ENTRY_GRACE_MS', 60_000);
  const exitGraceMs = envNum('DEGRADED_EXIT_GRACE_MS', 120_000);

  const snap = computeHealthSnapshot();
  lastSnapshot = snap;

  if (snap.totalProviders < minProviders) {
    belowSinceMs = null;
    aboveSinceMs = null;
    if (state === 'degraded') {
      state = 'normal';
      degradedAtMs = null;
    }
    return getDegradationStatus();
  }

  if (snap.ratio < threshold) {
    aboveSinceMs = null;
    if (state === 'normal') {
      if (belowSinceMs === null) belowSinceMs = now;
      if (now - belowSinceMs >= entryGraceMs) {
        state = 'degraded';
        degradedAtMs = now;
        console.warn(`[degradation] ENTERED degraded mode (${snap.healthyProviders}/${snap.totalProviders} healthy)`);
      }
    }
  } else {
    belowSinceMs = null;
    if (state === 'degraded') {
      if (aboveSinceMs === null) aboveSinceMs = now;
      if (now - aboveSinceMs >= exitGraceMs) {
        state = 'normal';
        degradedAtMs = null;
        console.log(`[degradation] EXITED degraded mode (${snap.healthyProviders}/${snap.totalProviders} healthy)`);
      }
    }
  }

  return getDegradationStatus();
}

export function isDegraded(): boolean {
  return state === 'degraded';
}

export function getDegradationStatus(): DegradationStatus {
  return {
    ...lastSnapshot,
    state,
    degradedAt: degradedAtMs !== null ? new Date(degradedAtMs).toISOString() : null,
  };
}

export function resetDegradationState(): void {
  state = 'normal';
  degradedAtMs = null;
  belowSinceMs = null;
  aboveSinceMs = null;
  lastSnapshot = { healthyProviders: 0, totalProviders: 0, ratio: 1 };
}
