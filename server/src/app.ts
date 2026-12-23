import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import { keysRouter } from './routes/keys.js';
import { modelsRouter } from './routes/models.js';
import { proxyRouter } from './routes/proxy.js';
import { responsesRouter } from './routes/responses.js';
import { fallbackRouter } from './routes/fallback.js';
import { profilesRouter } from './routes/profiles.js';
import { embeddingsRouter } from './routes/embeddings.js';
import { analyticsRouter } from './routes/analytics.js';
import { healthRouter } from './routes/health.js';
import { settingsRouter } from './routes/settings.js';
import { authRouter } from './routes/auth.js';
import { apiTokensRouter } from './routes/api-tokens.js';
import { orgsRouter } from './routes/orgs.js';
import { orgInvitationsRouter, invitationsRouter } from './routes/invitations.js';
import { customProvidersRouter } from './routes/custom-providers.js';
import { paidKeysRouter } from './routes/paid-keys.js';
import { metricsRouter } from './routes/metrics.js';
import { anthropicRouter } from './routes/anthropic.js';
import { ollamaRouter } from './routes/ollama.js';
import { evalRouter } from './routes/eval.js';
import { ragRouter } from './services/rag.js';
import { filesRouter } from './routes/files.js';
import { openapiRouter } from './routes/openapi.js';
import { imageGenRouter } from './routes/image-gen.js';
import { licenseRouter } from './routes/license.js';
import { audioRouter } from './routes/audio.js';
import { webSearchRouter } from './routes/web-search.js';
import { leaderboardRouter } from './routes/leaderboard.js';
import { compressionRouter } from './routes/compression.js';
import { cacheRouter } from './routes/cache.js';
import { freeTierRouter } from './routes/free-tier.js';
import { statusRouter } from './routes/status.js';
import { urlTokensRouter } from './routes/url-tokens.js';
import { logsRouter } from './routes/logs.js';
import { backupsRouter } from './routes/backups.js';
import { updatesRouter } from './routes/updates.js';
import { moderationRouter } from './routes/moderation.js';
import { geminiRouter } from './routes/gemini.js';
import { resolveUrlToken } from './services/url-tokens.js';
import { mcpHttpRouter } from './mcp/http.js';
import { requireAuth } from './middleware/requireAuth.js';
import { mountUnifiedKeyAuth } from './middleware/unifiedKey.js';
import { createProxyRateLimiter } from './middleware/rateLimit.js';
import { errorHandler } from './middleware/errorHandler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_DASHBOARD_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://[::1]:5173',
];

function getAllowedCorsOrigins() {
  const configuredOrigins = (process.env.DASHBOARD_ORIGINS ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

  return new Set([...DEFAULT_DASHBOARD_ORIGINS, ...configuredOrigins]);
}

export function createApp() {
  const app = express();
  const allowedCorsOrigins = getAllowedCorsOrigins();

  // CSP intentionally disabled — the SPA bundles inline styles and the OG
  // image is loaded from the same origin; enabling helmet's default CSP
  // breaks the React build's hashed-asset loader. HSTS off because this is
  // a single-user local proxy, served over HTTP on localhost. Both should
  // stay disabled unless someone serves the proxy over HTTPS publicly
  // (which is also not a supported deployment — see README).
  app.use(helmet({ contentSecurityPolicy: false, hsts: false }));
  app.use(cors({
    origin(origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) {
      callback(null, !origin || allowedCorsOrigins.has(origin));
    },
  }));
  // Code agents (OpenCode, AionUI, Qwen Code) ship very large system prompts +
  // tool schemas + repo context — 1 MB was too small (#200). Default is 10 MB;
  // override with BODY_LIMIT_MB (integer megabytes) for memory-constrained
  // deployments that don't host code-agent sessions.
  const bodyLimitMb = Number(process.env.BODY_LIMIT_MB) || 10;
  app.use(express.json({ limit: `${bodyLimitMb}mb` }));

  // Public liveness / readiness probes (Kubernetes / Docker / load balancers).
  app.use(statusRouter);

  // Dashboard auth (#35): /api/auth/{status,setup,login} bootstrap without a
  // session; everything else under /api/* requires a logged-in dashboard user.
  // The /v1 proxy keeps its own unified-API-key auth and is NOT gated here.
  app.use('/api/auth', authRouter);

  // API routes — all admin endpoints sit behind requireAuth.
  app.use('/api/keys', requireAuth, keysRouter);
  app.use('/api/models', requireAuth, modelsRouter);
  app.use('/api/profiles', requireAuth, profilesRouter);
  app.use('/api/fallback', requireAuth, fallbackRouter);
  app.use('/api/embeddings', requireAuth, embeddingsRouter);
  app.use('/api/analytics', requireAuth, analyticsRouter);
  app.use('/api/health', requireAuth, healthRouter);
  app.use('/api/settings', requireAuth, settingsRouter);
  app.use('/api/api-tokens', requireAuth, apiTokensRouter);
  app.use('/api/orgs', requireAuth, orgsRouter);
  app.use('/api/orgs/:id/invitations', requireAuth, orgInvitationsRouter);
  // /api/invitations/:token/accept is public (the token IS the credential).
  // It must NOT go through requireAuth.
  app.use('/api/invitations', invitationsRouter);
  // Phase 2.1-2.3 — named custom providers (admin+ for write, viewer+ for read).
  app.use('/api/custom-providers', requireAuth, customProvidersRouter);
  // Phase A.3 — paid keys (BYOK). All roles can manage their own keys.
  app.use('/api/paid-keys', requireAuth, paidKeysRouter);
  app.use('/api/compression', requireAuth, compressionRouter);
  app.use('/api/cache', requireAuth, cacheRouter);
  app.use('/api/free-tier', requireAuth, freeTierRouter);
  app.use('/api/url-tokens', requireAuth, urlTokensRouter);
  app.use('/api/logs', requireAuth, logsRouter);
  app.use('/api/backups', requireAuth, backupsRouter);
  app.use('/api/updates', requireAuth, updatesRouter);
  // OpenAI-compatible proxy. Per-IP rate limiting (#35 item #6) runs first so
  // it throttles unauthenticated brute-force / flood attempts before any
  // routing work. Tune via PROXY_RATE_LIMIT_RPM; 0 disables it.
  app.use('/v1', createProxyRateLimiter());

  // Revocable URL-token auth for clients that cannot send Authorization headers
  // (e.g. `/v1/t/<token>/chat/completions`). Runs before mountUnifiedKeyAuth.
  app.use('/v1', (req, res, next) => {
    const match = /^\/t\/([^/]+)(\/.*|$)/.exec(req.url);
    if (!match) return next();
    let rawToken = '';
    try { rawToken = decodeURIComponent(match[1]!); } catch { rawToken = match[1]!; }
    const resolved = resolveUrlToken(rawToken);
    if (!resolved) {
      res.status(401).json({ error: { message: 'Invalid or revoked URL token', type: 'authentication_error' } });
      return;
    }
    req.orgId = resolved.orgId;
    (req as unknown as { __urlTokenAuth?: boolean }).__urlTokenAuth = true;
    req.url = match[2] || '/';
    next();
  });

  // Phase 6.1 — Anthropic /v1/messages compat (uses its own unified-key
  // auth, not requireAuth). The unified-key middleware runs after the rate
  // limiter so the routers never see unauthenticated traffic; it picks the
  // Anthropic error shape for /v1/messages and the OpenAI shape for
  // everything else under /v1, then sets req.orgId for the routers to use.
  app.use('/v1', mountUnifiedKeyAuth());

  app.use('/v1', proxyRouter);
  app.use('/v1', moderationRouter);
  // OpenAI Responses API shim (Codex CLI requires wire_api="responses"; see #96)
  app.use('/v1', responsesRouter);
  // Anthropic compat — must be mounted AFTER the proxy/responses routers
  // so the unified-key middleware's path check (/v1/messages) is what
  // controls the 401 shape.
  app.use('/v1', anthropicRouter);

  // Native Google Gemini wire protocol (`/v1beta/models`, `:generateContent`,
  // `:streamGenerateContent`, `:countTokens`). Uses its own Bearer /
  // x-goog-api-key / ?key= unified-key check.
  app.use('/v1beta', createProxyRateLimiter(), geminiRouter);

  // Phase 6.5 (2026-07-12) -- Ollama HTTP API compat. Mounted under
  // /api (not /v1) so local Ollama clients can hit it without any
  // auth dance; the same unified-key auth applies if a Bearer is
  // present, otherwise we serve keyless catalog entries.
  app.use('/api', ollamaRouter);
  // Phase 9 (2026-07-12) -- eval harness. Mounted under /v1/eval so
  // the unified-key middleware (which is already mounted on /v1)
  // handles auth the same way as /v1/messages or /v1/chat/completions.
  // CI scripts with the unified key can push runs; the dashboard
  // has the unified key too.
  app.use('/v1/eval', evalRouter);
  // Phase 10 (2026-07-12) -- minimal RAG. Endpoints: POST /v1/rag/documents
  // (index a text body), GET /v1/rag/search (top-k cosine),
  // POST /v1/rag/ask (RAG-augmented chat), plus list/delete.
  app.use('/v1/rag', ragRouter);
  // Phase 11 Files (2026-07-12) -- file extraction. POST /v1/files/extract
  // takes a JSON { name, contentBase64 } envelope and returns the
  // extracted text. CSV is parsed in-house; PDF/XLSX need the operator
  // to install `pdf-parse` / `xlsx` (we surface a 501 with the install
  // command if missing).
  app.use('/v1/files', filesRouter);
  // Phase 12 (2026-07-12) -- OpenAPI spec + a tiny Swagger UI page.
  // Mounted at the root, no auth (the spec is intentionally public so
  // operators can hand it to clients, SDK generators, etc.).
  app.use(openapiRouter);
  // Phase 11 multi-modal (2026-07-20) -- image generation. Mounted
  // under /v1 so it shares the unified-key auth, just like chat
  // completions and embeddings.
  app.use('/v1', imageGenRouter);
  // Phase 12 SaaS gate (2026-07-20) -- license status + activation.
  // Mounted under /v1/license so it shares the unified-key auth
  // (the dashboard already has the unified key). Avoids dragging
  // the dashboard session middleware into a route that may also
  // be called from a CI script with the unified key.
  app.use('/v1/license', licenseRouter);
  // F4 (2026-07-21) -- audio endpoints. /v1/audio/speech + /v1/audio/
  // transcriptions. OpenAI-compatible surface; the proxy routes to any
  // OpenAI-compat provider that has the requested TTS/STT model (Groq
  // for whisper-large-v3, etc.).
  app.use('/v1/audio', audioRouter);
  // F5 (2026-07-21) -- web search + RAG answer. /v1/web/search (Jina/
  // Brave/DuckDuckGo) + /v1/rag/answer (search → re-rank → ask the
  // LLM with inline citations).
  app.use('/v1', webSearchRouter);
  // F7 (2026-07-21) -- public benchmark leaderboard. GET /v1/leaderboard
  // returns the latest per-(platform,model) score; no auth so external
  // scripts can poll it for a "is provider X alive right now?" check.
  app.use('/v1', leaderboardRouter);
  // Post-F6 (2026-07-24) -- MCP HTTP transport. POST /mcp is the
  // streamable-HTTP-shaped entry point for web-based MCP clients.
  // The stdio transport (server/src/mcp/server.ts) remains the
  // primary surface for Claude Desktop; this is a convenience for
  // browser-based agents.
  app.use(mcpHttpRouter);

  // Health check
  app.get('/api/ping', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Phase B3 (2026-07-12) — Prometheus /metrics. Mounted unauthenticated,
  // outside /v1/* so it doesn't share the unified-key middleware. Operators
  // who want network isolation should firewall this path.
  app.use('/metrics', metricsRouter);

  // JSON 404 handler for unmatched API proxy paths before SPA fallback.
  app.use((req, res, next) => {
    if (req.path.startsWith('/v1/') || req.path.startsWith('/v1beta/')) {
      res.status(404).json({
        error: {
          message: `Not found: ${req.method} ${req.path}`,
          type: 'invalid_request_error',
        },
      });
      return;
    }
    next();
  });

  // Error handler (for API routes)
  app.use(errorHandler);

  // Serve client static files (after API error handler). CLIENT_DIST lets
  // embedders relocate the built dashboard (e.g. the desktop app ships it in
  // extraResources, where the __dirname-relative path can't reach).
  const clientDist = process.env.CLIENT_DIST
    ? path.resolve(process.env.CLIENT_DIST)
    : path.resolve(__dirname, '../../client/dist');
  app.use(express.static(clientDist));
  // SPA fallback — serve index.html for non-API routes
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/v1/') || req.path.startsWith('/v1beta/')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });

  return app;
}
