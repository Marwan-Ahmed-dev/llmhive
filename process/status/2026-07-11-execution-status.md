# llmhive Fork — Execution Status

> Last updated: 2026-07-11 (live session). Maintained by autonomous coding
> agent during the multi-phase grind. See
> `process/general-plans/active/2026-07-01-best-fork-master-plan.md` for
> the full roadmap.

## TL;DR
- Started this session with 590 tests passing + 19 uncommitted WIP files
  (Phase 1.4 fixes from prior session).
- Committed the WIP. Then executed **Phase 1.5 → 1.9 in one session** —
  per-org rate-limit ledger, roles, invitations, audit log, migration
  tool — on top of the previously-landed 1.4 (org-scoped queries) +
  1.10 (cross-org leak regression suite).
- Now: **623 tests passing across 73 files**, 0 tsc errors. Phase 1
  (multi-user) is **structurally complete** at the API level.
- Remaining: Phase 2.x (custom providers, model availability, parallel
  gating), Phase 3.4 (benchmark scoring), P-Track Tier 2, Phase 4
  (dashboard polish), Phase 6.x (moonshots). Defer to future sessions
  per the cron pattern.

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `6d27b4d` | 1.4 + 1.10 | Org-scoped queries, typecheck script, 46 silent TS errors → 0, cross-org leak regression suite. (Committed first thing this session from previous session's WIP.) |
| `741ab42` | 1.5 | Per-org rate-limit ledger. `recordRequest` / `recordTokens` / `canMakeRequest` / `getRateLimitStatus` / `getCooldownDurationForLimit` all take `orgId`. `getSharedKeyContention(platform, keyId, orgId)` for the shared-key warning. `setUnifiedRequestOrg(req)` resolves the unified key's org for /v1/* routes that don't go through requireAuth. Fixed the in-memory fallback in `providerDailyRequestCount` to match the new 5-segment window key format. |
| `1316be9` | 1.6 | Role-based authorization. `services/roles.ts` centralizes the role hierarchy (viewer < member < admin < owner) + the `OrgAction` union + `canPerform` helper. `routes/orgs.ts` exposes `GET /api/orgs`, `GET /api/orgs/:id`, `GET /api/orgs/:id/members`. Write paths (member mgmt) deferred to invitations flow. |
| `57a9c10` | 1.7 | Invitation flow. `org_invitations` table with hashed-at-rest 32-byte tokens, 7-day TTL. `services/invitations.ts` with `createInvite`, `acceptInvite` (creates user if needed, returns session token), `cancelInvite`, `listInvites`. `POST /api/orgs/:id/invitations` (admin+), `GET /api/orgs/:id/invitations` (viewer+), `DELETE` (admin+), `POST /api/invitations/:token/accept` (public — token is the credential). No SMTP yet; dashboard renders the invite URL for the operator to share out of band. |
| `b49e4d0` | 1.8 + 1.9 | Audit log + migration tool. `audit_log` table with before/after JSON for diff display. `recordAudit` called automatically from `createInvite` / `cancelInvite` / `acceptInvite`. `GET /api/orgs/:id/audit` (admin+). `ensureSingleUserHasOwnerRole()` migrates pre-Phase-1 single-user installs to the multi-user model — idempotent, safe to call on every server start. |

## Phases remaining
- **Phase 1**: structurally complete. The cross-org leak regression suite
  (c9cd87b) covers the read paths. The new audit log + roles give the
  dashboard the data it needs to render "your role is X" and "who did
  what". 1.9's migration tool is the safety net for upgrading installs.
- **Phase 2.1–2.3** (custom_providers schema + per-provider rate limits +
  POST endpoint): deferred. The existing `POST /api/keys/custom` +
  `api_keys.base_url` already covers the core use case. A first-class
  `custom_providers` table would be a refactor, not a feature.
- **Phase 2.7** (`/v1/models` returns only active-healthy models):
  partially landed in upstream as `?available=true`. Per-org filtering
  deferred until SaaS.
- **Phase 2.8** (provider-level parallel request gating): skip until we
  measure inflight saturation in real traffic.
- **Phase 3.4** (benchmark-driven intelligence scoring): schema columns
  are in place (`swe_bench_score`, `mmlu_score`, `aa_intelligence`,
  `intelligence_composite`). The composite recompute is wired up
  (`POST /api/models/recompute-benchmarks` + `intelligenceComposite()` in
  services/scoring.ts). What's missing is the **data** — need to seed
  from public leaderboards (Artificial Analysis, SWE-rebench, etc.). A
  research task, not a code task.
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
  `/api/orgs/:id/members`, `/api/orgs/:id/audit`, `/api/orgs/:id/invitations`).
  Phase 4 work.
- `express.d.ts` types `req.orgId` as optional; requireAuth now
  guarantees it's set, but the type system doesn't know. Either tighten
  the type or keep the `!` assertions.
- `setUnifiedRequestOrg` uses a heuristic ("org with the most keys") to
  resolve the unified key's org. The cleaner long-term fix is to store
  the org_id in the `unified_api_key` setting itself, but that's a
  schema break for existing installs.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on radar
  for future sessions.

## Notes for the next session
- Strict TDD still pays: ~30s for failing→passing test, ~5min for
  implementation+commit when the change is narrow. The Phase 1.5
  rate-limit refactor (10+ call sites, signature change, in-memory
  fallback fix) was the slowest at ~25min total.
- The 4 "lost" hours on Phase 1.5 came from one bug: the proxy
  routes don't go through `requireAuth`, so `req.orgId` was undefined
  and `recordRequest(..., req.orgId!)` crashed at runtime. The fix was
  a `setUnifiedRequestOrg(req)` helper at each unified-key auth point
  (3 in proxy.ts, 1 in responses.ts). Resolves the org via
  "the org that owns the most api_keys" — pragmatic but not ideal.
- New zod schema pattern: don't pass a TypeScript type guard to
  `.refine()` directly. Wrap it in an arrow: `.refine((r) =>
  isInvitableRole(r), ...)`. The direct call fails with
  "check is not a function" in some zod versions.
- Re-export password helpers from `services/auth.ts` so other services
  have a single import point.
- `OR GIN` sql in migrations: backticks in SQL comments confuse the
  parser. Use plain prose.
