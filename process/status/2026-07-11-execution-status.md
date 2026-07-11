# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (extended multi-phase late-night grind). See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- 16 phase items shipped this session, all on GitHub main.
- **676/676 tests passing across 80 files**, 0 tsc errors.
- Phase 1 (multi-user) — **complete at API level**.
- Phase 2.1-2.3, 2.7, 2.8 — **complete** (the parallel gate is wired
  into the proxy hot path).
- P-Track Tier 1+1.5+2 (10 providers) — **complete**.
- Phase 3.4 (benchmark data) — **complete**.
- Phase 4.1 (command-K palette) + 4.2 (Orgs + CustomProviders pages + toast) — **complete**.
- Phase 6.1 (Anthropic /v1/messages) — **complete (text-only slice)**.
- Phase 6.2 (semantic cache) — **complete; wired into /v1/chat/completions**.
- Phase 4.3 (live stats), Phase 6.1 follow-ups (tools/vision/streaming),
  cache wire-in for /v1/responses + /v1/messages, custom_providers
  rate-limit composition — next-session work.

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
- **Phase 4.3** — live stats indicator (small frontend)
- **Phase 6.1 follow-ups** — Anthropic tools + vision + streaming translation
- Wire the semantic cache into /v1/responses and /v1/messages (same
  pattern, different handlers)
- Compose `custom_providers` rate limits with model limits at
  routing time (the data is captured; just needs the union logic)
- Phase 5 (SaaS) is gated on real-user validation per the plan
- Phase 4 dashboard polish follow-ups (mobile responsive depth,
  bottom-tab nav on small screens)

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
- `inflightCount()` from parallel-gate isn't yet exposed on
  /api/health for the dashboard's live stats.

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
- The cache is bypassed for streaming + tool-bearing + auto-routed
  requests. Cache failures are fire-and-forget; they must never break
  a successful response.
- The parallel-gate finally block must wrap the entire upstream try,
  not just the success path — failures and 502s need to release too.
- The new dashboard pages (Orgs, CustomProviders) need real
  cross-browser testing; the toast system uses Tailwind tokens that
  should be present in the existing design system.
