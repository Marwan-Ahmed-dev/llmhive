# Session Status — 2026-07-29 — Phase 1.4a (org-scoped `/v1/models`)

## TL;DR
Closed the last unfixed gap in **Phase 1.4** (auth-middleware repo filter).
`/v1/models` now reports the `available` flag per org — a model only shows
`available: true` when the current org actually has a key for its platform.
Previously the subquery was global, so org B's catalog was polluted with
"available" models only org A could serve, and `auto`'s advertised context
window could be inflated beyond what was reachable.

**963/963 server tests pass** (was 961 after L1; +2 for 1.4a) in 133.40s clean.

## What landed

### Phase 1.4a — `/v1/models` `available` flag is org-scoped (this commit)
- `server/src/routes/proxy.ts` — the `available` subquery in
  `GET /v1/models` now filters `api_keys` by `k.org_id = ?` (was: global).
  The query is parameterized with `req.orgId ?? 1` (the fallback covers
  single-user installs that haven't been migrated to an org-aware
  operator flow).
- `server/src/__tests__/routes/proxy-models-org-scoped.test.ts` —
  **2 new tests** (RED-first):
  - Two orgs: A has 1 groq key, B has 2 cerebras keys (B wins the
    unified-key resolution as "most keys"). Hit `/v1/models`. Assert
    every cerebras model is `available: true` AND every groq model is
    `available: false` with `unavailable_reason: 'no_key'` (not 'disabled'
    — the model is enabled, just unreachable for org B).
  - `auto.context_window` is the max window among `available` models —
    guards against the window being inflated by other orgs' keys.

## Why this matters
The actual routing in `services/router.ts` already correctly filters by
`org_id` (lines 722-727, 887-895), so requests for unreachable models
fail at routing. But the `/v1/models` UI hint was wrong:

- A model only org A can serve shows up as "available" to org B
- `auto`'s advertised `context_window` (the `OpenAI-compat ceiling
  for clients like opencode / Continue — see #282) could be inflated
  beyond what the current org can actually reach
- Clients reading the catalog to pick a model could pick something
  unreachable

This was a "soft" bug (UI/UX misleading) rather than a security leak,
but the fix is small and the test is a permanent regression guard.

## Decision log
- **`req.orgId ?? 1` fallback in the route** — `mountUnifiedKeyAuth` always
  sets `req.orgId`, but defensive `?? 1` keeps the query safe in case a
  future router is mounted without the middleware. Single-user installs
  where `org_id=1` is the operator's personal org continue to work
  unchanged.
- **Parametrize the `available` subquery with two `?` slots** — the
  `availableExpr` string is embedded in TWO places in the outer query
  (the `available` column and the `ROW_NUMBER` ORDER BY). Both get
  bound to the same `orgId` (`.all(orgId, orgId)`). This keeps the
  ranking consistent — a model's "available" score and its
  `ROW_NUMBER` rank both use the same org scope.
- **Don't change the response shape** — the catalog still lists every
  model (enabled OR disabled), just with a more honest `available` flag.
  The `?available=true` filter (`?connected=true` alias) still works;
  it just narrows to fewer models now.

## Test results
- 2/2 in `proxy-models-org-scoped.test.ts` (new) — both pass
- 963/963 full server suite (was 961; +2 for 1.4a) — all pass in 133.40s
- The existing `proxy-auto-model.test.ts` still passes (its single-org
  setup is equivalent to "all keys are in the current org", which the
  new filter trivially handles)

## What's left in Phase 1
- 1.5 — Per-org rate-limit ledger
- 1.6 — Roles: `owner`, `admin`, `member`, `viewer`
- 1.7 — Email invitation flow
- 1.8 — Audit log
- 1.9 — Migration tool: single-user → default org
- 1.10 — Cross-org leak test suite (DONE — `cross-org-leak.test.ts` already
  covers 7 endpoints; this 1.4a slice adds 2 more for `/v1/models`)

1.4 is now effectively done from the cross-org-leak perspective. 1.5
(per-org rate limits) is the natural next slice.
