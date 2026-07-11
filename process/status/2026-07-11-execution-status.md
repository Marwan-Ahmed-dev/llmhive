# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (late-night multi-phase grind). See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- This session shipped **10 phase items**: 1.4 WIP, 1.5 → 1.9, 2.1-2.3,
  P-Track Tier 2, **6.1 (Anthropic /v1/messages — Claude Code unlock)**.
- **649/649 tests passing across 76 files**, 0 tsc errors.
- Phase 1 (multi-user) — **complete**.
- Phase 2.1-2.3 (named custom providers) — **complete**.
- P-Track Tier 1+1.5+2 (10 providers) — **complete**.
- Phase 6.1 (Anthropic compat) — **complete (basic slice)**.
- Remaining: 2.8 (parallel gating — small), 3.4 (benchmark data — research),
  4 (dashboard polish — frontend), 6.2 (semantic cache).

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Prior session WIP — org-scoped queries, typecheck, 46 silent TS errors, cross-org leak regression suite. |
| `741ab42` | 1.5 | Per-org rate-limit ledger. `recordRequest` / `recordTokens` / `canMakeRequest` / `getRateLimitStatus` / `getCooldownDurationForLimit` all take `orgId`. `getSharedKeyContention` for the shared-key warning. `setUnifiedRequestOrg(req)` resolves the unified key's org for /v1/* routes. |
| `1316be9` | 1.6 | Role-based authorization. `services/roles.ts` centralizes viewer < member < admin < owner + `OrgAction` union + `canPerform`. `routes/orgs.ts` exposes `GET /api/orgs`, `GET /api/orgs/:id`, `GET /api/orgs/:id/members`. |
| `57a9c10` | 1.7 | Invitation flow. `org_invitations` table with hashed-at-rest 32-byte tokens, 7-day TTL. `POST /api/orgs/:id/invitations` (admin+), `GET /api/orgs/:id/invitations`, `DELETE`, `POST /api/invitations/:token/accept` (public). |
| `b49e4d0` | 1.8 + 1.9 | Audit log + migration tool. `audit_log` table with before/after JSON. `recordAudit` auto-called from `createInvite` / `cancelInvite` / `acceptInvite`. `GET /api/orgs/:id/audit` (admin+). `ensureSingleUserHasOwnerRole()` migrates pre-Phase-1 single-user installs. |
| `f5671c9` | 2.1-2.3 | Named `custom_providers` table with per-provider rate limits + max_parallel. `api_keys.custom_provider_id` nullable FK. CRUD endpoints: `POST/GET/PATCH/DELETE /api/custom-providers[/:id]`. |
| `6e8fa1d` | P-Track Tier 2 | DashScope, DeepSeek, Moonshot CN, aihubmix, Friendli.ai — 5 new OpenAI-compatible providers. `shared/types.ts` + `routes/keys.ts` PLATFORMS extended. |
| `a5052d3` | 6.1 | **Anthropic /v1/messages compat.** Bidirectional translation between Anthropic Messages API and OpenAI chat completions. Unlocks Claude Code + the Anthropic SDK against any provider (Kimi, DeepSeek, DashScope Qwen, OpenRouter :free, etc.). Text-only, non-streaming slice; tools + vision are follow-up. |

## How to use the Anthropic compat
```bash
# Point Claude Code at the proxy
export ANTHROPIC_BASE_URL=http://localhost:PORT
export ANTHROPIC_API_KEY=<your freellmapi unified key>

# Then in Claude Code, request any model id the operator has a key for.
# The proxy translates to the underlying provider's chat-completions format.
```

## Phases remaining
- **Phase 2.8** (provider-level parallel request gating): small. Add an
  in-flight counter per (org, provider) and a 429 when at cap. Phase 0.4
  chain caching already de-bottlenecks the hot path; defer until
  measured.
- **Phase 3.4** (benchmark data seeding): schema columns exist
  (`swe_bench_score`, `mmlu_score`, `aa_intelligence`, `intelligence_composite`).
  Composite recompute is wired. Missing: data from Artificial Analysis,
  SWE-rebench leaderboards. Research task.
- **Phase 4** (dashboard polish): mostly client-side. Command-K palette,
  mobile responsive, live stats, toast notifications. The new API
  endpoints (orgs, members, invitations, audit, custom_providers) all
  need UI work.
- **Phase 6.2** (semantic cache): embed incoming prompts, cosine ≥ 0.97
  → return cached. Per-org cache, configurable TTL. Requires the
  embeddings service (already exists).

## Open follow-ups
- `populateDefaultOrgId` migration seeds the FIRST `personal` org as id 1.
  `createUser` adds a NEW `personal` org (id 2+) every time. Worked
  around via `setUnifiedRequestOrg` heuristic. Proper fix: make
  `createUser` reuse the default org.
- Dashboard still doesn't render the new endpoints.
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set. Either tighten the type or keep the `!` assertions.
- Per-provider rate limits on `custom_providers` are stored but **not
  yet composed** with per-model limits at routing time. Follow-up.
- The 5 P-Track Tier 2 providers are registered but their model catalog
  rows haven't been seeded yet. Operators add models via the existing
  catalog-sync / premium flow or manually.
- Phase 6.1 (Anthropic) is text-only. Tools + vision + streaming are
  follow-up slices.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on radar
  for future sessions.

## Notes for the next session
- New zod pattern: don't pass TypeScript type guards to `.refine()`
  directly — wrap in an arrow: `.refine((r) => isInvitableRole(r), ...)`.
- Re-export password helpers from `services/auth.ts` so other services
  have a single import point.
- The proxy's /v1/* routes need `setUnifiedRequestOrg(req)` AFTER the
  unified key check (3 in proxy.ts, 1 in responses.ts, 1 in anthropic.ts).
  Forgetting it = 500s at runtime.
- P-Track Tier 2 providers were added to `providers/index.ts` and
  `shared/types.ts` + `routes/keys.ts` PLATFORMS. They use the existing
  `OpenAICompatProvider` shim — no new code needed beyond registration.
- Anthropic compat route lives at `routes/anthropic.ts`. It uses
  `routeRequest` from the existing router (with orgId for the per-org
  rate-limit ledger) and the standard provider shim. The response
  shape mapping is in `mapStopReason`; content block flattening is in
  `flattenContent`.
- New endpoints for the dashboard (Phase 4 work) to render:
  - `GET /api/orgs` (list user's orgs with role)
  - `GET /api/orgs/:id/members` (admin/owner actions)
  - `GET /api/orgs/:id/invitations` (admin/owner actions)
  - `GET /api/orgs/:id/audit` (admin+)
  - `GET /api/custom-providers` (viewer+)
  - `POST /api/custom-providers` (admin+)
