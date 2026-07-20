import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  probeProvider,
  startHealthLoop,
  getHealthSnapshot,
  isProviderHealthy,
  recordFailure,
  recordSuccess,
  HEALTH_PROBE_TIMEOUT_MS,
  HEALTH_FAILURE_THRESHOLD,
  HEALTH_COOLDOWN_MS,
  type ProviderHealth,
} from '../../services/provider-health.js';

describe('provider-health service (F3)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    // Seed one row so the probe loop has a target.
    const db = getDb();
    db.prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, enabled)
      VALUES (?, ?, ?, 50, 50, 'Medium', 1)
    `).run('groq', 'llama-3.3-70b', 'Groq Llama 3.3 70B');
  });

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('probeProvider', () => {
    it('returns healthy:true with latency on 200 OK from /v1/models', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
        JSON.stringify({ data: [{ id: 'm1' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ));
      vi.stubGlobal('fetch', fetchMock);

      const result = await probeProvider({
        platform: 'groq',
        name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        timeoutMs: 5000,
      });
      expect(result.healthy).toBe(true);
      expect(result.lastLatencyMs).toBeGreaterThanOrEqual(0);
      expect(result.status).toBe(200);
      // The probe hit /v1/models (not /chat/completions).
      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.groq.com/openai/v1/models');
    });

    it('returns healthy:false on 5xx', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(
        'service unavailable', { status: 503 },
      )));
      const result = await probeProvider({
        platform: 'groq', name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        timeoutMs: 1000,
      });
      expect(result.healthy).toBe(false);
      expect(result.status).toBe(503);
    });

    it('returns healthy:false on network error / timeout', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')));
      const result = await probeProvider({
        platform: 'groq', name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        timeoutMs: 500,
      });
      expect(result.healthy).toBe(false);
      expect(result.error).toMatch(/ECONNREFUSED/);
    });

    it('uses a validateUrl override when the platform defines one (e.g. Kilo)', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      await probeProvider({
        platform: 'kilo', name: 'Kilo',
        baseUrl: 'https://api.kilo.ai/api/gateway/v1',
        validateUrl: 'https://api.kilo.ai/api/gateway/models',
        timeoutMs: 1000,
      });
      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.kilo.ai/api/gateway/models');
    });
  });

  describe('recordSuccess / recordFailure / isProviderHealthy', () => {
    it('marks a provider unhealthy after HEALTH_FAILURE_THRESHOLD consecutive failures', () => {
      recordSuccess('groq'); // baseline
      expect(isProviderHealthy('groq')).toBe(true);
      for (let i = 0; i < HEALTH_FAILURE_THRESHOLD; i++) {
        recordFailure('groq', 500);
      }
      expect(isProviderHealthy('groq')).toBe(false);
    });

    it('a single success resets the failure counter', () => {
      for (let i = 0; i < HEALTH_FAILURE_THRESHOLD - 1; i++) {
        recordFailure('groq', 500);
      }
      recordSuccess('groq');
      for (let i = 0; i < HEALTH_FAILURE_THRESHOLD - 1; i++) {
        recordFailure('groq', 500);
      }
      // Still healthy — counter was reset by the success in the middle.
      expect(isProviderHealthy('groq')).toBe(true);
    });

    it('a failed provider becomes healthy again after the cooldown elapses', () => {
      // Force a stale cooldown so we can deterministically test the recovery.
      const health: ProviderHealth = {
        platform: 'test-recovery',
        healthy: false,
        consecutiveFailures: HEALTH_FAILURE_THRESHOLD,
        cooldownUntilMs: Date.now() - 1, // already expired
        lastCheckedAtMs: Date.now() - 1000,
        lastLatencyMs: 0,
      };
      getHealthSnapshot().set('test-recovery', health);
      expect(isProviderHealthy('test-recovery')).toBe(true);
    });

    it('a healthy provider inside the cooldown window reports unhealthy', () => {
      const health: ProviderHealth = {
        platform: 'test-cooldown',
        healthy: true,
        consecutiveFailures: 0,
        cooldownUntilMs: Date.now() + 60_000, // 60s in the future
        lastCheckedAtMs: Date.now(),
        lastLatencyMs: 0,
      };
      getHealthSnapshot().set('test-cooldown', health);
      expect(isProviderHealthy('test-cooldown')).toBe(false);
    });
  });

  describe('startHealthLoop', () => {
    it('probes every registered provider on a tick and records the result', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const stop = startHealthLoop({
        intervalMs: 50, // tight loop for the test
        providers: [
          { platform: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
          { platform: 'cerebras', name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1' },
        ],
      });
      // Wait a few ticks.
      await new Promise(r => setTimeout(r, 200));
      stop();
      // Both providers should have been probed at least once.
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      // And both should be in the health snapshot as healthy.
      expect(isProviderHealthy('groq')).toBe(true);
      expect(isProviderHealthy('cerebras')).toBe(true);
    });
  });

  describe('tunables sanity', () => {
    it('uses reasonable defaults', () => {
      // The probe should be fast enough that a 30s loop can comfortably fit.
      expect(HEALTH_PROBE_TIMEOUT_MS).toBeLessThan(10_000);
      expect(HEALTH_FAILURE_THRESHOLD).toBeGreaterThanOrEqual(2);
      expect(HEALTH_COOLDOWN_MS).toBeGreaterThanOrEqual(30_000);
    });
  });
});
