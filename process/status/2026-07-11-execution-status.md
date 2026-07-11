# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (live session, multi-phase grind). See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- This session shipped **9 phase items**: 1.5 → 1.9, 2.1-2.3, P-Track
  Tier 2, on top of committing the prior session's WIP.
- **643/643 tests passing across 75 files**, 0 tsc errors.
- Phase 1 (multi-user) is **complete** at the API level.
- Phase 2.1-2.3 (named custom providers) is **complete**.
- P-Track Tier 1+1.5+2 is **complete** (Together, Fireworks, DeepInfra,
  Vercel, Perplexity, DashScope, DeepSeek, Moonshot, aihubmix, Friendli).
- Remaining: 2.8 (parallel gating — small), 3.4 (benchmark data — research),
  4 (dashboard polish — frontend), 6.1 (Anthropic compat), 6.2 (semantic cache).

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Prior session WIP — org-scoped queries, typecheck, 46 silent TS errors, cross-org leak regression suite. |
| `741ab42` | 1.5 | Per-org rate-limit ledger. `recordRequest` / `recordTokens` / `canMakeRequest` / `getRateLimitStatus` / `getCooldownDurationForLimit` all take `orgId`. `getSharedKeyContention` for the shared-key warning. `setUnifiedRequestOrg(req)` resolves the unified key's org for /v1/* routes that don't go through requireAuth. |
| `1316be9` | 1.6 | Role-based authorization. `services/roles.ts` centralizes viewer < member < admin < owner + `OrgAction` union + `canPerform`. `routes/orgs.ts` exposes `GET /api/orgs`, `GET /api/orgs/:id`, `GET /api/orgs/:id/members`. |
| `57a9c10` | 1.7 | Invitation flow. `org_invitations` table with hashed-at-rest 32-byte tokens, 7-day TTL. `POST /api/orgs/:id/invitations` (admin+), `GET /api/orgs/:id/invitations`, `DELETE`, `POST /api/invitations/:token/accept` (public). No SMTP — dashboard renders the URL. |
| `b49e4d0` | 1.8 + 1.9 | Audit log + migration tool. `audit_log` table with before/after JSON. `recordAudit` called automatically from `createInvite` / `cancelInvite` / `acceptInvite`. `GET /api/orgs/:id/audit` (admin+). `ensureSingleUserHasOwnerRole()` migrates pre-Phase-1 single-user installs. |
| `f5671c9` | 2.1-2.3 | Named `custom_providers` table with per-provider rate limits + max_parallel. `api_keys.custom_provider_id` nullable FK. CRUD endpoints: `POST/GET/PATCH/DELETE /api/custom-providers[/:id]`. Per-provider rate limits captured; routing-layer composition is a follow-up. |
| `6e8fa1d` | P-Track Tier 2 | DashScope, DeepSeek, Moonshot CN, aihubmix, Friendli.ai — 5 new OpenAI-compatible providers. `shared/types.ts` + `routes/keys.ts` PLATFORMS allowlist extended. |

## Phases remaining
- **Phase 2.8** (provider-level parallel request gating): small. Add an
  in-flight counter per (org, provider) and a 429 when at cap. Phase 0.4
  chain caching already de-bottlenecks the hot path; defer until
  measured.
- **Phase 3.4** (benchmark data seeding): schema columns exist
  (`swe_bench_score`, `mmlu_score`, `aa_intelligence`, `intelligence_composite`).
  Composite recompute is wired. What's missing is the **data** — seed
  from Artificial Analysis, SWE-rebench leaderboards. Research task.
- **Phase 4** (dashboard polish): mostly client-side. Command-K palette,
  mobile responsive, live stats, toast notifications. The new API
  endpoints (orgs, members, invitations, audit, custom_providers) all
  need UI work.
- **Phase 6.1** (Anthropic /v1/messages compat): bidirectional translation
  between Anthropic Messages API and OpenAI chat completions. Unlocks
  Claude Code + the Anthropic SDK. Translation is the main work.
- **Phase 6.2** (semantic cache): embed incoming prompts, cosine ≥ 0.97
  → return cached. Per-org cache, configurable TTL. Requires the
  embeddings service (already exists from Phase 0).

## Open follow-ups
- `populateDefaultOrgId` migration seeds the FIRST `personal` org as id 1.
  `createUser` adds a NEW `personal` org (id 2+) every time. Worked
  around via `setUnifiedRequestOrg` heuristic. Proper fix: make
  `createUser` reuse the default org.
- Dashboard still doesn't render the new endpoints
  (`/api/orgs`, `/api/orgs/:id/members`, `/api/orgs/:id/audit`,
  `/api/orgs/:id/invitations`, `/api/custom-providers`).
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set. Either tighten the type or keep the `!` assertions.
- `setUnifiedRequestOrg` uses a heuristic to resolve the unified key's
  org. Cleaner long-term fix: store the org_id in the `unified_api_key`
  setting itself.
- Per-provider rate limits on `custom_providers` are stored but **not
  yet composed** with per-model limits at routing time. Follow-up.
- The 5 P-Track Tier 2 providers are registered but their model catalog
  rows haven't been seeded yet — operators add models via the existing
  catalog-sync / premium flow or manually.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on radar
  for future sessions.

## Notes for the next session
- New zod pattern: don't pass TypeScript type guards to `.refine()`
  directly — wrap in an arrow: `.refine((r) => isInvitableRole(r), ...)`.
  Direct calls fail with "check is not a function" in some zod versions.
- Re-export password helpers from `services/auth.ts` so other services
  have a single import point.
- `OR GIN` sql in migrations: backticks in SQL comments confuse the
  parser. Use plain prose.
- The proxy's /v1/* routes need `setUnifiedRequestOrg(req)` AFTER the
  unified key check (3 in proxy.ts, 1 in responses.ts). Forgetting it
  = 500s at runtime.
- P-Track Tier 2 providers were added to `providers/index.ts` and
  `shared/types.ts` + `routes/keys.ts` PLATFORMS. They use the existing
  `OpenAICompatProvider` shim — no new code needed beyond registration.
- New endpoints for the dashboard (Phase 4 work) to render:
  - `GET /api/orgs` (list user's orgs with role)
  - `GET /api/orgs/:id/members` (admin/owner actions)
  - `GET /api/orgs/:id/invitations` (admin/owner actions)
  - `GET /api/orgs/:id/audit` (admin+)
  - `GET /api/custom-providers` (viewer+)
  - `POST /api/custom-providers` (admin+)
