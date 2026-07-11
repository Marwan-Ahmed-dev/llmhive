# llmhive Fork — Execution Status

> Last updated: 2026-07-12 (multi-phase session extension). See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- 19 phase items shipped across two sessions, all on GitHub main.
- **689/689 tests passing across 83 files**, 0 tsc errors.
- Phase 1 (multi-user) — **complete at API level**.
- Phase 2.1-2.3, 2.7, 2.8 — **complete** (parallel gate + custom_providers
  rate-limit composition wired into the proxy hot path).
- P-Track Tier 1+1.5+2 (10 providers) — **complete**.
- Phase 3.4 (benchmark data) — **complete**.
- Phase 4.1 (command-K palette) + 4.2 (Orgs + CustomProviders pages + toast)
  + 4.3 (live stats indicator) — **complete**.
- Phase 6.1 (Anthropic /v1/messages) — **complete (text-only slice)**.
- Phase 6.2 (semantic cache) — **complete; wired into all three proxy
  surfaces** (/v1/chat/completions, /v1/responses, /v1/messages).
- Phase 6.1 follow-ups (tools + vision + streaming) — next-session work.

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Prior session WIP — org-scoped queries, typecheck, 46 silent TS errors, cross-org leak regression suite. |
| `741ab42` | 1.5 | Per-org rate-limit ledger + shared-key contention. |
| `1316be9` | 1.6 | Role-based authorization. |
| `57a9c10` | 1.7 | Invitation flow (7-day tokens, public accept). |
| `b49e4d0` | 1.8 + 1.9 | Audit log + single-user migration tool. |
| `f5671c9` | 2.1-2.3 | Named `custom_providers` + per-provider rate limits. |
| `6e8fa1d` | P-Track Tier 2 | DashScope, DeepSeek, Moonshot, aihubmix, Friendli. |
| `a5052d3` | 6.1 | Anthropic /v1/messages — Claude Code unlock. |
| `6de2b68` | 6.2 | Semantic cache service (cosine ≥ 0.97, per-org). |
| `af559d9` | 2.8 | Parallel request gating service. |
| `54100e4` | 3.4 | Benchmark data snapshot (May 2026). |
| `bd76f57` | 4.1 | Command-K palette. |
| `3aba794` | 4.2 | Orgs + CustomProviders pages + toast. |
| `50683c6` | 2.8 wire-in | Parallel gate into /v1/chat/completions. |
| `bcf2b2b` | 6.2 wire-in | Semantic cache into /v1/chat/completions. |
| `23c049c` | 6.2 wire-in | Semantic cache into /v1/responses + /v1/messages. |
| `0e6dacb` | 6.2 tests + 6.1 tool bypass | Cache wire-in tests for /v1/responses + /v1/messages; add tool bypass to /v1/messages. |
| `3a09419` | 4.3 | Live stats indicator (navbar pill, polls /api/health/live every 5s). |
| `94b1e65` | 2.1-2.3 composition | Compose custom_providers rate limits with model limits at routing time (tighter-of-two). |
## How to use the Anthropic compat
```bash
export ANTHROPIC_BASE_URL=http://localhost:PORT
export ANTHROPIC_API_KEY=<your freellmapi unified key>
```

## How to use the semantic cache
The cache is on by default. It kicks in for non-streaming, non-tool,
pinned-model requests — repeat queries to the same model on a similar
prompt get a cache hit (cosine ≥ 0.97) and skip the upstream call.
Tune the threshold with `SEMANTIC_CACHE_TTL_MS` (default 1h) and
`SEMANTIC_CACHE_MAX_ROWS` (default 1000).

## How to apply the benchmark data
```ts
import { seedBenchmarkScores } from './services/benchmarks.js';
seedBenchmarkScores();
```
The composite is recomputed via the existing `recomputeIntelligenceComposites(db)`
helper after the seed.

## Phases remaining
- **Phase 6.1 follow-ups** — Anthropic tools + vision + streaming translation
- Phase 5 (SaaS) is gated on real-user validation per the plan
- Phase 4 dashboard polish follow-ups (mobile responsive depth,
  bottom-tab nav on small screens)
- Phase 2.4-2.6 (auto-discovery via /v1/models, edit any model,
  archive) — deferred until custom_providers adoption shows demand

## Open follow-ups
- `populateDefaultOrgId` migration seeds the FIRST `personal` org as id 1;
  `createUser` adds a NEW `personal` org every time. Worked around via
  `setUnifiedRequestOrg` heuristic. Proper fix: make `createUser` reuse
  the default org.
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set. Either tighten the type or keep the `!` assertions.
- The 5 P-Track Tier 2 providers are registered but their model
  catalog rows haven't been seeded yet (operators add via the existing
  catalog-sync / premium flow or manually).
- Phase 6.1 (Anthropic) is text-only. Tools + vision + streaming are
  follow-up slices.
- The /v1/responses and /v1/messages surfaces auto-route, so the router
  is non-deterministic across calls. Cache-hit testing for those surfaces
  verifies the wire-in contract (lookup attempted, write happens, bypass
  respected) rather than a deterministic hit. Pinning the model via
  `req.body.model` on the responses surface is a future gap.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on
  radar for future sessions.

## Notes for the next session
- New zod pattern: don't pass TypeScript type guards to `.refine()`
  directly — wrap in an arrow.
- The proxy's /v1/* routes need `setUnifiedRequestOrg(req)` AFTER
  the unified key check.
- Semantic cache key: simple text representation
  (`role:content|role:content|...`) — NOT JSON.stringify(messages).
  The test pre-seeds with the same format.
- The cache is bypassed for streaming + tool-bearing requests. On
  /v1/chat/completions it's also bypassed for auto-routed requests
  (the resolved model is unknown until routeRequest returns). On
  /v1/responses and /v1/messages, the cache key uses the routed model
  (auto-route is the only mode there). Cache failures are
  fire-and-forget; they must never break a successful response.
- The parallel-gate finally block must wrap the entire upstream try,
  not just the success path — failures and 502s need to release too.
- The new dashboard pages (Orgs, CustomProviders) need real
  cross-browser testing; the toast system uses Tailwind tokens that
  should be present in the existing design system.
- `custom_providers` rate-limit composition: `getProviderLimitsForKey(keyId)`
  JOINs api_keys to custom_providers (skips archived). `composeLimits`
  takes the MIN per field. The parallel-gate cap override is
  `provider.maxParallel` when set. The route's `rpdLimit`/`tpdLimit`
  are mutated in-place after routeRequest returns, so the rest of the
  iteration (cooldown, rate-limit checks) sees the effective limit.
