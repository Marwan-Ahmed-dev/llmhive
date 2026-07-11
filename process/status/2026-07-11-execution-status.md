# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (multi-phase late-night grind). See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- This session shipped **13 phase items**: 1.4 WIP, 1.5 → 1.9, 2.1-2.3,
  2.7, 2.8, P-Track Tier 2, 6.1 (Anthropic /v1/messages), 6.2 (semantic
  cache), 3.4 (benchmark data), **4.1 (command-K palette)**.
- **672/672 server tests passing across 79 files**, 0 tsc errors.
- Phase 1 (multi-user) — **complete**.
- Phase 2.1-2.3, 2.7, 2.8 — **complete**.
- P-Track Tier 1+1.5+2 (10 providers) — **complete**.
- Phase 6.1 (Anthropic compat — Claude Code unlock) — **complete**.
- Phase 6.2 (semantic cache) — **complete**.
- Phase 3.4 (benchmark data seeding) — **complete**.
- Phase 4.1 (command-K palette) — **complete**.
- Remaining: **Phase 4.2 (render the new API endpoints) and 4.3
  (toasts, mobile, live stats)** — both frontend.

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Prior session WIP — org-scoped queries, typecheck, 46 silent TS errors, cross-org leak regression suite. |
| `741ab42` | 1.5 | Per-org rate-limit ledger. `getSharedKeyContention` for shared-key warning. `setUnifiedRequestOrg(req)` resolves the unified key's org. |
| `1316be9` | 1.6 | Role-based authorization. `services/roles.ts` + `routes/orgs.ts` (read endpoints). |
| `57a9c10` | 1.7 | Invitation flow. `org_invitations` table, 7-day hashed tokens, public accept endpoint. |
| `b49e4d0` | 1.8 + 1.9 | Audit log + migration tool. `audit_log` table with before/after JSON. |
| `f5671c9` | 2.1-2.3 | Named `custom_providers` table with per-provider rate limits. |
| `6e8fa1d` | P-Track Tier 2 | DashScope, DeepSeek, Moonshot CN, aihubmix, Friendli.ai. |
| `a5052d3` | 6.1 | **Anthropic /v1/messages compat.** Claude Code unlock. |
| `6de2b68` | 6.2 | **Semantic cache.** Cosine ≥ 0.97, per-org, pluggable embedder. |
| `af559d9` | 2.8 | **Provider-level parallel request gating.** In-flight counters per (org, provider, key). |
| `54100e4` | 3.4 | **Benchmark data snapshot (May 2026).** ~40 rows of swe_bench / mmlu / aa_intelligence. |
| `bd76f57` | 4.1 | **Command-K palette.** Cmd/Ctrl+K modal with fuzzy search across pages + actions, arrow-key navigation, Enter to select. |

## How to use the Anthropic compat
```bash
export ANTHROPIC_BASE_URL=http://localhost:PORT
export ANTHROPIC_API_KEY=<your freellmapi unified key>
# Then point Claude Code at any model id the operator has a key for.
```

## How to apply the benchmark data
```ts
import { seedBenchmarkScores } from './services/benchmarks.js';
seedBenchmarkScores();   // updates the catalog in place
```
The composite recompute is wired through the existing
`recomputeIntelligenceComposites(db)` helper (Phase 3.4 work).

## Phases remaining
- **Phase 4.2** — Render the new API endpoints (orgs, members,
  invitations, audit, custom_providers) as dashboard pages. Each
  page is self-contained; the existing KeysPage is a good template.
- **Phase 4.3** — Toast notifications on every async action (key
  added, model archived, invite sent), live stats indicator, mobile
  responsive polish.

Both are frontend-only and deferrable to the next session.

## Open follow-ups
- `populateDefaultOrgId` migration seeds the FIRST `personal` org as id 1.
  `createUser` adds a NEW `personal` org every time. Worked around via
  `setUnifiedRequestOrg` heuristic. Proper fix: make `createUser` reuse
  the default org.
- Dashboard still doesn't render the new endpoints.
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set. Either tighten the type or keep the `!` assertions.
- Per-provider rate limits on `custom_providers` are stored but **not
  yet composed** with per-model limits at routing time. Follow-up.
- The 5 P-Track Tier 2 providers are registered but their model
  catalog rows haven't been seeded yet (operators add via the existing
  catalog-sync / premium flow or manually).
- Phase 6.1 (Anthropic) is text-only. Tools + vision + streaming are
  follow-up slices.
- Phase 6.2 (semantic cache) is the SERVICE layer; the proxy still
  doesn't call it on read or write. Bypass when the request has tools
  or asks for streaming.
- Phase 2.8 (parallel gate) is the SERVICE layer; the proxy still
  doesn't tryAcquire before dispatching. Call from routes/proxy.ts
  + routes/responses.ts + routes/anthropic.ts.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on
  radar for future sessions.

## Notes for the next session
- New zod pattern: don't pass TypeScript type guards to `.refine()`
  directly — wrap in an arrow.
- Re-export password helpers from `services/auth.ts` so other
  services have a single import point.
- The proxy's /v1/* routes need `setUnifiedRequestOrg(req)` AFTER
  the unified key check. Forgetting it = 500s at runtime.
- P-Track Tier 2 providers were added to `providers/index.ts` and
  `shared/types.ts` + `routes/keys.ts` PLATFORMS. They use the
  existing `OpenAICompatProvider` shim.
- New endpoints for the dashboard (Phase 4 work) to render:
  - `GET /api/orgs` (list user's orgs with role)
  - `GET /api/orgs/:id/members` (admin/owner actions)
  - `GET /api/orgs/:id/invitations` (admin/owner actions)
  - `GET /api/orgs/:id/audit` (admin+)
  - `GET /api/custom-providers` (viewer+)
  - `POST /api/custom-providers` (admin+)
- Existing services with the data but not yet wired into the
  request path: semantic-cache (Phase 6.2), parallel-gate (Phase 2.8).
