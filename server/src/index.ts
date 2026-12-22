import './env.js';
import { createApp } from './app.js';
import { initDb, getDb, getSetting } from './db/index.js';
import { ensureKeylessDefaults } from './services/keyless-defaults.js';
import { startHealthChecker } from './services/health.js';
import { startHealthLoop } from './services/provider-health.js';
import { startBenchmarkScheduler } from './services/benchmark-scheduler.js';
import { applyProxyUrl, applyProxyEnabled, applyProxyBypass } from './lib/proxy.js';
import { startCatalogSync } from './services/catalog-sync.js';
import { flushPendingUsageWrites } from './services/ratelimit.js';

const PORT = process.env.PORT ?? 3001;
// Dual-stack ('::') by default so the dashboard is reachable over both IPv4
// and IPv6 (e.g. IPv6-enabled Docker networks — #180). Hosts with IPv6
// disabled fall back to IPv4-only below; HOST overrides the default outright.
const HOST = process.env.HOST ?? '::';

async function main() {
  initDb();
  if (process.env.DISABLE_KEYLESS_DEFAULTS !== '1') {
    const enabled = ensureKeylessDefaults(getDb(), 1);
    if (enabled.length > 0) {
      console.log(`[keyless-defaults] auto-enabled keyless free providers: ${enabled.join(', ')}`);
    }
  }

  // Load the persisted proxy settings from the DB (env var wins if set).
  // Must happen after initDb so the settings table is ready.
  applyProxyUrl(getSetting('proxy_url') ?? '');
  applyProxyEnabled(getSetting('proxy_enabled') !== '0'); // default: enabled
  applyProxyBypass(getSetting('proxy_bypass') ?? '');

  const app = createApp();

  const onReady = (host: string) => () => {
    const display = host.includes(':') ? `[${host}]` : host;
    console.log(`Server running on http://${display}:${PORT}`);
    console.log(`Proxy endpoint: http://${display}:${PORT}/v1/chat/completions`);
    startHealthChecker();
    // F3 (2026-07-21) — background probe loop. Runs alongside the
    // per-key health checker; this one watches the upstream providers
    // (not the operator's API key rows). The router skips a provider
    // while it's in cooldown. Disable with DISABLE_PROVIDER_HEALTH=1.
    if (process.env.DISABLE_PROVIDER_HEALTH !== '1') startHealthLoop();
    // Post-F7 (2026-07-23) — benchmark scheduler. Runs the leaderboard
    // prompt suite against every enabled (platform, model) pair every
    // 6h, so /v1/leaderboard is alive within seconds of server start.
    // Disable with DISABLE_BENCHMARK_SCHEDULER=1.
    if (process.env.DISABLE_BENCHMARK_SCHEDULER !== '1') startBenchmarkScheduler();
    startCatalogSync();
  };

  // Graceful shutdown: drain queued rate-limit writes before the process
  // exits, so persisted RPD/TPD counters survive a restart.
  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received — flushing pending writes...`);
    try {
      await flushPendingUsageWrites();
    } catch (err) {
      console.error('[server] flushPendingUsageWrites failed:', err);
    }
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  const server = app.listen(Number(PORT), HOST, onReady(HOST));
  server.on('error', (err: NodeJS.ErrnoException) => {
    // The default '::' bind fails where IPv6 is disabled (kernel
    // ipv6.disable=1 and the like) — retry IPv4-only rather than dying.
    // Anything else (EADDRINUSE, an explicit HOST that can't bind) keeps the
    // fail-fast posture documented in main().catch below.
    if (!process.env.HOST && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) {
      console.warn('[server] IPv6 unavailable on this host — falling back to 0.0.0.0 (IPv4-only)');
      app.listen(Number(PORT), '0.0.0.0', onReady('0.0.0.0'));
      return;
    }
    console.error('\n[server] Failed to start:\n  ' + (err?.message ?? err) + '\n');
    process.exit(1);
  });
}

main().catch((err) => {
  // A boot failure (e.g. a missing production ENCRYPTION_KEY) must exit
  // non-zero rather than leaving a half-initialized process that never starts
  // listening — that silent state is what surfaces in the client as
  // "Can't reach the server".
  console.error('\n[server] Failed to start:\n  ' + (err?.message ?? err) + '\n');
  process.exit(1);
});
