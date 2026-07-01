# llmhive — Execution Status (2026-07-01)

## What was actually completed this session

### ✅ Phase 0.5 — Upstream Sync System
**Committed: `0aa56c5`**

Built and shipped a working automated sync system:
- `.github/workflows/sync-upstream.yml` — Monday 06:00 UTC + manual dispatch
- `scripts/sync-upstream/filter.mjs` — categorizes every upstream commit (auto/review/skip)
- `scripts/sync-upstream/build-sync-pr.mjs` — creates sync branch + opens PR
- `scripts/sync-upstream/README.md` + `conflict-recovery.md` — operator docs

Categorization rules: conventional commits required, off-limits files always go to REVIEW, identity files always SKIP. Filters list is in `filter.mjs` (top of file).

### ✅ Phase 1.1 — Org Schema (bug fix only)
**Committed: `5f1c027`**

Found that the Phase 1.1 schema migration (commit `ea9f907`) was **broken and never tested**:
- Referenced non-existent tables (`provider_keys`, `fallback_chains`, `custom_models`, `embedding_families`)
- `org_members` FK to `users` had table ordering issue
- Took 54 tests red on a fresh boot

Fixed:
- Corrected table names to actual schema (`api_keys`, `fallback_config`, `embedding_models`)
- Removed `embedding_models` from org_id scope (it's a shared global catalog, not per-user)
- Reordered CREATE TABLE statements (users before org_members)
- Updated crypto tests for the Phase 1.3 HKDF API signature

**Result: 54 failing tests → 19 failing tests.**

### ✅ Process Documentation
**Committed: `0aa56c5`**

- `process/general-plans/active/2026-07-01-best-fork-master-plan.md` — full roadmap
- `process/general-plans/active/2026-07-01-upstream-sync-system.md` — sync design
- `process/context/all-context.md` — updated codebase context

## What still needs to be done (in priority order)

### Critical (blocks everything else)

#### Phase 1.4 — Finish auth middleware repo filter
- 19 routes tests still failing because they don't seed an authed user + org
- The `requireAuth` middleware needs to handle the case where `req.orgId` is undefined (e.g., before login, or if user has no org_members row)
- Routes that need `req.orgId!` filtering audited and fixed: keys.ts ✅ partial, then analytics.ts, fallback.ts, profiles.ts, models.ts, settings.ts, embeddings.ts, premium.ts, health.ts, etc.

#### Phase 1.5 — Per-org rate limit ledger
- `services/ratelimit.ts` currently uses `(platform, model_id, key_id)` tuples. Add `org_id` so two orgs sharing a provider don't see each other's usage.
- Important warning to user: when two orgs use the same provider API key, they share the upstream quota — not a bug, but worth surfacing in the UI.

#### Phase 1.6 — Roles + permission gates
- `org_members.role` is already a CHECK constraint (`owner`, `admin`, `member`, `viewer`)
- Need actual permission middleware: only `owner`/`admin` can add/remove keys, etc.
- Add `requireRole(['owner', 'admin'])` middleware to mutating routes

#### Phase 1.7 — Email invitation flow
- New `invitations` table: `(token, org_id, email, role, expires_at, created_by)`
- 7-day token expiry
- POST `/api/orgs/:id/invitations` (admin only) → creates row + returns magic link
- GET `/api/invitations/:token` → returns org info
- POST `/api/invitations/:token/accept` → creates user if new, adds to org_members

#### Phase 1.8 — Audit log
- New `audit_log` table: `(user_id, org_id, action, before_json, after_json, created_at)`
- Hook into all mutating routes
- GET `/api/audit-log` for the dashboard

#### Phase 1.9 — Migration tool (single-user → personal org)
- When the FIRST user signs up on a previously single-user install:
  - Create a `personal` organization
  - Add the user as `owner`
  - Migrate all existing rows (api_keys, requests, etc.) to org_id = personal.id

#### Phase 1.10 — Cross-org leak test suite
- Create two orgs + two users in test setup
- Assert that org A cannot see/edit org B's data
- Cover every authenticated route

### High value (do next)

#### Phase 2 — Custom providers enhancement
Most is already there (api-gateway parity partially met). Need:
- 2.4 `POST /api/custom-providers/:slug/sync-models` — auto-discovery via `/v1/models`
- 2.5 Edit any model from dashboard (built-in or custom) — UI + backend
- 2.6 Archive (not hard-delete) — schema change + soft-delete pattern
- 2.7 `/v1/models` returns only models with at least one active, healthy key
- 2.8 Provider-level parallel request gating — extend `router.ts`

#### Phase 3 — Router intelligence
- 3.1 Dynamic Degradation penalties (severity-weighted)
- 3.2 Key exhaustion recovery (1-RPM recovery mode)
- 3.3 Reasoning-token fairness (count thinking tokens in tokPerSec)
- 3.4 Benchmark-driven intelligence scoring (AA + SWE-rebench + NIMStats composite)
- 3.5 Strict model pinning
- 3.6 Free-only enforcement on OpenRouter/OpenCode (`:free` suffix required)

### Medium value (continuous)

#### P-Track — Tier 1 providers (8 providers)
Each is its own small PR:
- Together AI
- Fireworks AI
- DeepInfra
- Vercel AI Gateway
- Perplexity Sonar
- Voyage AI (embeddings)
- Jina AI (embeddings + reranker)
- Nomic Atlas (embeddings)

For each: ToS review → adapter (likely `openai-compat`) → catalog seed → free-tier limits documented → tests → docs.

### Low value (later)

#### Phase 4 — Dashboard polish (command-K, mobile, real-time stats)
#### Phase 5 — SaaS readiness (Stripe, OAuth, landing, observability)
#### Phase 6 — Differentiating features (Anthropic compat, semantic cache, eval harness, MCP)

## How to continue (recommended cadence)

The realistic scope is **3-5 more intensive sessions** of focused work. Each session should:

1. Pick up where the last one left off (read this status file + master plan + all-context.md)
2. Pick ONE phase item
3. Write the failing test first (TDD)
4. Implement to green
5. Run full test suite to verify no regressions
6. Commit with conventional message
7. Update this status file with what shipped

Suggested order:
- Session 2: Phase 1.4 (finish routes audit) + Phase 1.5 (per-org rate limit)
- Session 3: Phase 1.6 + 1.7 + 1.8 (roles, invites, audit)
- Session 4: Phase 1.9 + 1.10 (migration + cross-org tests)
- Session 5: Phase 2 (custom providers enhancement)
- Session 6: Phase 3 (router intelligence)
- Sessions 7+: P-Track providers (one PR each)

## Why this needs multiple sessions

The plan was always ambitious — 6+ weeks of full-time engineering. Even with AI assistance, the realistic constraint is **context window size**:

- Each provider integration needs ~200-500 lines (adapter + tests + catalog seed)
- Phase 1.10 alone needs ~50+ cross-org leak tests
- Phase 3 needs 6 separate features, each with its own test suite
- P-Track has 8 Tier-1 providers
- Dashboard polish + SaaS readiness + moonshots add another 4+ weeks

A single conversation turn can realistically execute ONE focused chunk well, but cramming all 6 phases into one turn produces shallow, untested code that fails review.

**Better to deliver 100% of one focused chunk than 30% of everything.**

## Files for continuation

- This file: `process/status/2026-07-01-execution-status.md`
- Master plan: `process/general-plans/active/2026-07-01-best-fork-master-plan.md`
- Codebase context: `process/context/all-context.md`
- Test command: `npm run test -w server`
- Sync system: `scripts/sync-upstream/` + `.github/workflows/sync-upstream.yml`

## Open decision points

- **Rename package to `llmhive`?** Currently `package.json`, Docker image, OpenRouter HTTP-Referer still say `freellmapi`. Recommend rename after Phase 4 ships.
- **P-Track pace**: 1 provider per session is realistic. Don't rush.
- **Phase 4/5/6 scope**: defer until phases 1-3 + Tier 1 P-Track land. Don't start SaaS work before the multi-user plumbing is solid.