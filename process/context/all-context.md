# FreeLLMAPI (Forked) — Codebase Context
**Last updated:** 2026-06-18

## Stack
Language: TypeScript (ESM, Node 20+)
Server framework: Express 5
Client framework: React 19 + Vite 8
Desktop: Electron (separate workspace)
State mgmt: TanStack Query (client)
Router: react-router-dom 7 (client)
Database: SQLite via better-sqlite3 + Drizzle ORM 0.44
Auth: Dashboard = email/password + opaque session tokens; Proxy = unified bearer key (single-user upstream — will change in Phase 1)
Crypto: AES-256-GCM (32-byte key from `ENCRYPTION_KEY`)
HTTP client: undici
Validation: zod
Test cmd (server): `npm run test -w server`
Test runner: vitest 3.1 (pool=forks, fileParallelism=false)
Run cmd (dev): `npm run dev` (server + client concurrently)
Build cmd: `npm run build`
Package mgr: npm workspaces
Env vars: ENCRYPTION_KEY (req), PORT, HOST_BIND, PROXY_RATE_LIMIT_RPM, REQUEST_ANALYTICS_RETENTION_DAYS, REQUEST_ANALYTICS_MAX_ROWS, FREELLMAPI_CONTEXT_HANDOFF, DASHBOARD_ORIGINS

## Structure
client/         — React 19 + Vite dashboard (Keys, Playground, Fallback, Embeddings, Analytics, Premium, Fusion)
desktop/        — Electron wrapper (separate workspace, kept but not active focus)
docker/         — Docker compose runtime
docs/           — Install page + landing HTML (sparse — to be expanded)
repo-assets/    — Images/banner for README
server/src/     — Express app entry
  ├── app.ts, index.ts, env.ts
  ├── db/             — Drizzle schema + migrations (25 historical, now baseline-only)
  ├── lib/            — crypto, budget, error-redaction, proxy-fetch, SSE reader helpers
  ├── middleware/     — CORS, IP rate-limit, auth gates
  ├── providers/      — base.ts + 4 native (google, cohere, cloudflare) + openai-compat shim for 15+ others
  ├── routes/         — proxy, embeddings, responses, fallback, analytics, keys, profiles, models, health, auth, settings, premium
  ├── services/       — router (bandit), scoring, ratelimit, health, context-handoff, fusion, quirks, catalog-sync, request-retention, auth, embeddings
  └── __tests__/      — 48 vitest files: db, providers, routes, services, lib, integration, helpers
shared/         — types.ts shared between server + client
process/        — vibecode workflow scaffolding (this folder)

## Conventions
- TypeScript strict, ESM-only (`"type": "module"`)
- Provider adapters extend `BaseProvider` in `providers/base.ts` — add new ones there
- New providers should usually route through `openai-compat.ts` unless format is non-OpenAI (Gemini-native, Cohere-native, Cloudflare-native)
- Model catalog is dual-sourced: bundled migrations (baseline) + signed remote catalog (Ed25519-verified, 12h refresh)
- Rate-limit signals tracked per `(platform, model_id, key_id)` in sliding windows
- Bandit router: Thompson sampling over Beta posteriors, 4 strategy presets (`balanced`, `smartest`, `fastest`, `reliable`)
- Tests live alongside code under `server/src/__tests__/<area>/`
- Vitest runs serially (`fileParallelism=false`) — never parallelize without checking shared-state implications
- Streaming SSE: every adapter must use the hardened `readSseStream()` helper for deadline + truncation handling
- Tool-call rescue: inline-dialect parsing (Hermes/Qwen XML) lives in `lib/tool-call-rescue.ts` — extend there, not in adapters
- No `git add .` — stage specific files only
- Conventional commits: `type(scope): description`
- Strict TDD (this fork) — failing test before any production line
- Off-limits without explicit ask: `lib/crypto.ts`, already-applied migrations in `db/migrations/`, ToS-sensitive provider auth flows

## Focus
Currently working on: **Phase 0 — Foundation & quick wins**
Master plan: `process/general-plans/active/2026-06-18-fork-master-plan.md`
Done so far: 0.1 — Async rate-limit writes (queue + 250ms debounced flush). Reads UNION the queue; graceful-shutdown drains it.
Next step: 0.2 — TTL sweep for sticky-session + 429 penalty maps in `server/src/services/router.ts`.

## Watch out for
- ~~Synchronous SQLite writes on every request in `services/ratelimit.ts`~~ — fixed in 0.1; writes are queued + flushed every 250ms. Reads UNION the in-flight queue. Production drains on SIGINT/SIGTERM via `server/src/index.ts`.
- Sticky-session + 429-penalty maps in `services/router.ts` never evict — slow memory leak; Phase 0 adds TTL sweep
- Health checker blocks event loop ~2s every 5 min — Phase 0 moves it off-thread
- `express.json({ limit: '10mb' })` is too generous — Phase 0 tightens to 1MB
- Context-handoff message includes old model name in plaintext — could leak in logs; Phase 0 redacts
- Provider keyless paths (Kilo, Pollinations, OVH) must never have auth headers attached — verify in tests
- Catalog sync requires Ed25519 signature match — never bypass even in dev
- Single-user assumption is baked deep — Phase 1 multi-user touches schema, auth, every query; expect breakage during refactor
- Vitest must remain serial — SQLite handles + in-memory router state share global maps

## Pending & Orphans
*Cleared at start of fork. Will accumulate as work begins.*
