# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (live session). Maintained by autonomous coding
> agent during the multi-phase grind. See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- This session shipped **Phase 1.5 through 1.9 + Phase 2.1-2.3** in one go:
  per-org rate-limit ledger, roles, invitations, audit log, migration
  tool, named custom_providers.
- Committed the prior session's WIP (Phase 1.4 + 1.10) first.
- **633/633 tests passing across 74 files**, 0 tsc errors. Phase 1
  (multi-user) is **structurally complete**; Phase 2.1-2.3 (named custom
  providers) is **complete**.
- Remaining: Phase 2.8 (parallel gating), Phase 3.4 (benchmark data
  seeding), P-Track Tier 2 (5 providers), Phase 4 (dashboard polish),
  Phase 6.x (moonshots). Deferred per the cron pattern.

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Org-scoped queries, typecheck script, 46 silent TS errors → 0, cross-org leak regression suite. (Committed first thing this session from previous session's WIP.) |
| `741ab42` | 1.5 | Per-org rate-limit ledger. `recordRequest` / `recordTokens` / `canMakeRequest` / `getRateLimitStatus` / `getCooldownDurationForLimit` all take `orgId`. `getSharedKeyContention(platform, keyId, orgId)` for the shared-key warning. `setUnifiedRequestOrg(req)` resolves the unified key's org for /v1/* routes that don't go through requireAuth. Fixed the in-memory fallback in `providerDailyRequestCount` to match the new 5-segment window key format. |
| `1316be9` | 1.6 | Role-based authorization. `services/roles.ts` centralizes the role hierarchy (viewer < member < admin < owner) + the `OrgAction` union + `canPerform` helper. `routes/orgs.ts` exposes `GET /api/orgs`, `GET /api/orgs/:id`, `GET /api/orgs/:id/members`. Write paths (member mgmt) deferred to invitations flow. |
| `57a9c10` | 1.7 | Invitation flow. `org_invitations` table with hashed-at-rest 32-byte tokens, 7-day TTL. `services/invitations.ts` with `createInvite`, `acceptInvite` (creates user if needed, returns session token), `cancelInvite`, `listInvites`. `POST /api/orgs/:id/invitations` (admin+), `GET /api/orgs/:id/invitations` (viewer+), `DELETE` (admin+), `POST /api/invitations/:token/accept` (public — token is the credential). No SMTP yet; dashboard renders the invite URL for the operator to share out of band. |
| `b49e4d0` | 1.8 + 1.9 | Audit log + migration tool. `audit_log` table with before/after JSON for diff display. `recordAudit` called automatically from `createInvite` / `cancelInvite` / `acceptInvite`. `GET /api/orgs/:id/audit` (admin+). `ensureSingleUserHasOwnerRole()` migrates pre-Phase-1 single-user installs to the multi-user model — idempotent, safe to call on every server start. |
| `f5671c9` | 2.1-2.3 | Named `custom_providers` table. `(id, org_id, slug, display_name, base_url, max_parallel, rpm_limit, rpd_limit, tpm_limit, tpd_limit, archived)` with `UNIQUE(org_id, slug)`. `api_keys.custom_provider_id` nullable FK so the existing /api/keys/custom flow continues to work. CRUD endpoints: `POST/GET/PATCH/DELETE /api/custom-providers[/:id]`. Per-provider rate limit columns captured (Phase 2.2) — wiring into the routing layer is a follow-up. |

## Phases remaining
- **Phase 1**: structurally complete at the API level. Cross-org leak
  regression suite (c9cd87b) covers the read paths. Roles + audit +
  invitations give the dashboard the data it needs.
- **Phase 2.7** (`/v1/models` returns only active-healthy models):
  partially landed as `?available=true` (returns "available" field per
  model). Per-org filtering deferred to SaaS phase.
- **Phase 2.8** (provider-level parallel request gating): skip until we
  measure inflight saturation in real traffic. Phase 0.4 chain caching
  already de-bottlenecks the hot path.
- **Phase 3.4** (benchmark-driven intelligence scoring): schema columns
  are in place (`swe_bench_score`, `mmlu_score`, `aa_intelligence`,
  `intelligence_composite`). The composite recompute is wired up
  (`POST /api/models/recompute-benchmarks` + `intelligenceComposite()` in
  services/scoring.ts). What's missing is the **data** — need to seed
  from public leaderboards. A research task, not a code task.
- **P-Track Tier 2** (DashScope, DeepSeek, Moonshot, aihubmix, Friendli):
  per-provider ToS check + `openai-compat` shim + catalog seed. Each is
  ~half a day. Run in parallel with other work.
- **Phase 4** (dashboard polish): mostly client-side. Command-K, mobile,
  live stats, toasts. Lower-risk to delegate to a worker session.
- **Phase 6** (moonshots): gated on Phase 4 (UX) finishing first.

## Open follow-ups
- The `populateDefaultOrgId` migration seeds the FIRST `personal` org as
  id 1. `createUser` adds a NEW `personal` org (id 2+) every time. This
  is the upstream "two systems" bug. Worked around in tests via
  `setUnifiedRequestOrg` (prefers the org with the most api_keys). A
  proper fix would be to make `createUser` reuse the default org.
- Dashboard still doesn't render the new endpoints (`/api/orgs`,
  `/api/orgs/:id/members`, `/api/orgs/:id/audit`, `/api/orgs/:id/invitations`,
  `/api/custom-providers`). Phase 4 work.
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set, but the type system doesn't know. Either tighten
  the type or keep the `!` assertions.
- `setUnifiedRequestOrg` uses a heuristic ("org with the most keys") to
  resolve the unified key's org. The cleaner long-term fix is to store
  the org_id in the `unified_api_key` setting itself.
- The per-provider rate limits on `custom_providers` are stored but
  **not yet composed** with the per-model limits at routing time. A
  follow-up phase needs to: read the custom_provider_id on the
  selected key, fetch the provider's limits, and apply the UNION in
  `canMakeRequest` / `canUseTokens`.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on radar
  for future sessions.

## Notes for the next session
- Strict TDD still pays: ~30s for failing→passing test, ~5min for
  implementation+commit when the change is narrow.
- New zod schema pattern: don't pass a TypeScript type guard to
  `.refine()` directly. Wrap it in an arrow: `.refine((r) =>
  isInvitableRole(r), ...)`. The direct call fails with
  "check is not a function" in some zod versions.
- Re-export password helpers from `services/auth.ts` so other services
  have a single import point.
- `OR GIN` sql in migrations: backticks in SQL comments confuse the
  parser. Use plain prose.
- The proxy's /v1/* routes need `setUnifiedRequestOrg(req)` AFTER the
  unified key check (3 in proxy.ts, 1 in responses.ts). Forgetting
  it = 500s at runtime.
- New endpoints for the dashboard (Phase 4 work) to render:
  - `GET /api/orgs` (list user's orgs with role)
  - `GET /api/orgs/:id/members` (admin/owner actions)
  - `GET /api/orgs/:id/invitations` (admin/owner actions)
  - `GET /api/orgs/:id/audit` (admin+)
  - `GET /api/custom-providers` (viewer+)
  - `POST /api/custom-providers` (admin+)
