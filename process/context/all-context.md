# llmhive — Codebase Context
**Last updated:** 2026-07-01

## Stack
Language: TypeScript (ESM, Node 20+)
Server framework: Express 5
Client framework: React 19 + Vite 8
Desktop: Electron (separate workspace)
State mgmt: TanStack Query (client)
Router: react-router-dom 7 (client)
Database: SQLite via better-sqlite3 + Drizzle ORM 0.44
Auth: Dashboard = email/password + opaque session tokens; Proxy = unified bearer key
Crypto: AES-256-GCM (32-byte key from `ENCRYPTION_KEY`) + HKDF per-org derived keys (Phase 1.3)
HTTP client: undici
Validation: zod
Test cmd (server): `npm run test -w server`
Test runner: vitest 3.1 (pool=forks, fileParallelism=false)
Run cmd (dev): `npm run dev` (server + client concurrently)
Build cmd: `npm run build`
Package mgr: npm workspaces
Env vars: ENCRYPTION_KEY (req), PORT, HOST_BIND, PROXY_RATE_LIMIT_RPM,
  REQUEST_ANALYTICS_RETENTION_DAYS, REQUEST_ANALYTICS_MAX_ROWS,
  FREELLMAPI_CONTEXT_HANDOFF, DASHBOARD_ORIGINS, BODY_LIMIT_MB,
  PENALTY_PER_429, MAX_PENALTY, DECAY_INTERVAL_MINUTES, DECAY_AMOUNT

## Structure
client/         — React 19 + Vite dashboard
desktop/        — Electron wrapper (separate workspace)
docker/         — Docker compose runtime
docs/           — Install page + landing HTML (sparse)
repo-assets/    — Images/banner for README
server/src/     — Express app entry
  ├── app.ts, index.ts, env.ts
  ├── db/             — Drizzle schema + migrations
  ├── lib/            — crypto (now HKDF-aware), budget, error-redaction, proxy-fetch, SSE, tool-args, tool-call-rescue
  ├── middleware/     — CORS, IP rate-limit, auth (now org-scoped), error handler
  ├── providers/      — base.ts + 3 native + openai-compat shim (still 18 registered)
  ├── routes/         — proxy, embeddings, responses, fallback, analytics, keys (mid-refactor for orgId), profiles, models, health, auth, settings, premium, api-tokens
  ├── services/       — router (bandit), scoring, ratelimit, health, context-handoff, fusion, quirks, catalog-sync, request-retention, auth
  └── __tests__/      — vitest files covering all the above
shared/         — types.ts shared between server + client
process/        — vibecode workflow scaffolding
scripts/        — sync-upstream/ (NEW — automated upstream sync system)

## Conventions
- TypeScript strict, ESM-only (`"type": "module"`)
- Provider adapters extend `BaseProvider` in `providers/base.ts`
- New providers route through `openai-compat.ts` unless non-OpenAI format
- Model catalog is dual-sourced: bundled migrations + signed remote catalog (Ed25519)
- Rate-limit signals tracked per `(platform, model_id, key_id)` in sliding windows
- Bandit router: Thompson sampling, strategies: `priority`, `balanced`, `smartest`, `fastest`, `reliable`, `custom`
- Tests live alongside code under `server/src/__tests__/<area>/`
- Vitest runs serially (`fileParallelism=false`)
- Streaming SSE: every adapter uses hardened `readSseStream()` helper
- Tool-call rescue: inline-dialect parsing in `lib/tool-call-rescue.ts`
- No `git add .` — stage by name
- Conventional commits: `type(scope): description`
- Strict TDD — failing test before any production line
- Off-limits without explicit ask: `lib/crypto.ts` (Phase 1.3 was the documented exception), already-applied migrations in `db/migrations/`, ToS-sensitive provider auth flows

## Multi-User Status (Phase 1)
- [x] 1.1 Organizations schema + org_id columns + personal org auto-creation — commit ea9f907
- [x] 1.2 Per-user API tokens (prefix lookup, hashed, revocable) — commit ad886ad
- [x] 1.3 Per-org encryption via HKDF — commit 3639abe (modified lib/crypto.ts)
- [ ] 1.4 Auth middleware refactor — every query org-scoped — **IN PROGRESS** (WIP on routes/keys.ts)
- [ ] 1.5 Per-org rate-limit ledger
- [ ] 1.6 Roles: owner, admin, member, viewer
- [ ] 1.7 Email invitation flow
- [ ] 1.8 Audit log
- [ ] 1.9 Migration tool: existing single-user → default org
- [ ] 1.10 Cross-org leak test suite

## Sync System (Phase 0.5)
- `.github/workflows/sync-upstream.yml` — weekly Monday 06:00 UTC + manual dispatch
- `scripts/sync-upstream/filter.mjs` — categorizes commits as auto/review/skip
- `scripts/sync-upstream/build-sync-pr.mjs` — creates sync branch + opens PR
- `scripts/sync-upstream/README.md` + `conflict-recovery.md` — operator docs
- First sync will be a "full" mode run to validate the classification logic

## Focus
Currently working on: **Phase 0.5 — Upstream sync system** (just built)
Master plan: `process/general-plans/active/2026-07-01-best-fork-master-plan.md`
Done so far in fork: Phase 0 complete (all 10 items); Phase 1.1/1.2/1.3 complete; 1.4 in progress.
Next step: Phase 1.4 (finish auth middleware repo filter).

## Watch out for
- Phase 1 schema migration touches every query — cross-org leak test suite (1.10) is the safety net
- lib/crypto.ts diverged significantly from upstream in Phase 1.3 (HKDF) — sync system skips this
- Sticky-session + penalty maps TTL sweep completed in Phase 0.2 (582bd96)
- Health checker off main thread in Phase 0.3 (0dbcac7)
- Chain cache 30s in Phase 0.4 (849202a)
- Body limit configurable via BODY_LIMIT_MB in Phase 0.6 (a96753d)
- 429 penalty decay configurable via env in Phase 0.7 (17028f0)
- Context-handoff redaction in Phase 0.9 (5c5197e)
- Node engine matrix expanded in Phase 0.10 (1e2ca4f)
- Provider keyless paths (Kilo, Pollinations, OVH) must never have auth headers attached
- Catalog sync requires Ed25519 signature match — never bypass
- Vitest must remain serial — SQLite handles + in-memory router state share global maps

## Pending & Orphans
- WIP: routes/keys.ts — adding `req.orgId!` filter (Phase 1.4)
- No P-Track providers added yet
- No custom providers / model auto-discovery yet
- No dynamic degradation / benchmark scoring yet
- No dashboard polish yet (mobile, command-K)
- No SaaS readiness (auth, billing, landing)

## Upstream Sync & Token-Saving Update (2026-12-21, up to `freellmapi v0.16.80`)
- Branch: `feat/upstream-sync-tokens-and-features`
- Phase 1 (`4c9ff8e`): Synced 130+ providers, keyless defaults, dynamic model discovery, `.env` bulk import/export, `migrateV30UpstreamProviders` (Ed25519 catalog sync preserved).
- Phase 2 (`2008bea`): Added fidelity-gated prompt compression, exact response cache, `Idempotency-Key`, quota header learning + org-scoped quota forecast, headroom ramp guardrails, weighted/least-remaining/round-robin key selection, `migrateV31TokenAndRoutingFeatures`.
- Phase 3 (`be276aa`): Added `auto:race`, Gemini `/v1beta`, `/v1/moderations`, fallback retry budget, degradation mode, keyword routing rules, revocable `/v1/t/:token/*` URL tokens, `/api/logs`, `/api/backups`, `/livez`/`/readyz`, `node:sqlite` fallback, Ollama `/api/generate` + `/api/version`, Anthropic fusion, and 6 new MCP tools.
- Phase 4: Added lazy `/rag`, `/compression`, `/logs` dashboard pages, dynamic 130+ provider catalog on Keys page, Arabic RTL (`ar.json`) with 100% 6-locale parity, updated OpenAPI + docs.
- Invariant preserved: `server/src/lib/crypto.ts` untouched; existing migrations untouched (only V30 and V31 appended).