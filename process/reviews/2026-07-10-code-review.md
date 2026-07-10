# Code Review — llmhive fork

**Scope:** 18 commits ahead of `origin/main` (Phases 1.4 / 2.4 / 2.5 / 2.6 / 3.1–3.6, P-Track Tier 1+1.5, upstream sync system)
**Baseline:** `npm run test -w server` → **581 / 581 tests pass** (103s)
**TypeScript:** `npx tsc -p server/tsconfig.json --noEmit` → **46 errors** (none blocked CI because vitest doesn't run tsc)

---

## TL;DR

The fork has solid fundamentals — clear architecture, TDD discipline, comprehensive multi-tenant regression tests in `cross-org-leak.test.ts`, and the scoring/router refactor (Phases 3.1–3.5) is mathematically clean.

But there's one **production-blocking bug**, several **security/correctness holes** in the org-id threading the recent work was supposed to plug, and **46 silent TypeScript errors** that hide exactly these kinds of bugs. The dashboard's masked-key display is broken right now.

---

## Severity 1 — CRITICAL (production broken)

### 🔴 1. `GET /api/keys` returns `[decrypt failed]` for every key

`server/src/routes/keys.ts:52`

```ts
const realKey = decrypt(row.encrypted_key, row.iv, row.auth_tag);
```

`decrypt()` requires 4 args (Phase 1.3 added `orgId`). This call passes 3 → `getOrgKey(undefined)` → `undefined.toString()` throws `TypeError`. The `try/catch` on line 54-56 swallows it and stamps every maskedKey as `"[decrypt failed]"`.

**Why tests miss it:** `cross-org-leak.test.ts:122` only asserts `ids` doesn't contain the foreign key — it never reads `maskedKey`. So the regression suite says "green" while the dashboard is broken.

**Fix:**
```ts
const realKey = decrypt(row.encrypted_key, row.iv, row.auth_tag, req.orgId!);
```

Also add a test that asserts `maskedKey` matches `maskKey(decrypt(...))`, not `[decrypt failed]`.

---

## Severity 2 — HIGH (security / correctness, fix before next multi-tenant customer)

### 🟠 2. `requireAuth` lets through requests when `req.orgId` is undefined

`server/src/middleware/requireAuth.ts:18-23`

```ts
const orgId = orgRow?.org_id;  // can be undefined for legacy users
(req as Request & { orgId?: number }).orgId = orgId;
```

If a user somehow has no `org_members` row (legacy import, deleted org, manual SQL), `req.orgId` is `undefined`. Every route does `req.orgId!` which TypeScript happily accepts, then runs `WHERE org_id = ?` with `undefined` as the bound param. SQLite treats `col = NULL` as `NULL` (falsy) → no rows match → user sees an empty dashboard and silently cannot do anything.

Worse: writes like `INSERT INTO api_keys (... org_id ...) VALUES (..., undefined, ...)` will hit the `org_id INTEGER NOT NULL REFERENCES organizations(id)` constraint (added in Phase 1.2) and throw — but the error message is "FOREIGN KEY constraint failed", not "your account has no org".

**Fix:** reject the request:
```ts
if (orgId === undefined) {
  res.status(403).json({ error: { message: 'Account not associated with an organization' } });
  return;
}
```

### 🟠 3. `request-log.ts` never sets `org_id` on new rows

`server/src/lib/request-log.ts:38-41`

```ts
INSERT INTO requests (platform, model_id, key_id, status, input_tokens, output_tokens, reasoning_tokens, latency_ms, error, ttfb_ms, requested_model)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
```

The `requests` table got `org_id` in Phase 1.4 (see `migrations.ts:226-234`), but `logRequest` was never updated to take or write it. Every new request lands with `org_id = NULL`. `populateDefaultOrgId` runs at next startup and backfills to the "personal" org — so until then, any analytics query that filters by `org_id` will miss the last few minutes of traffic, and after restart everything gets attributed to one org.

**Fix:** add `orgId: number | null` to `logRequest`'s signature and pass it from the callers in `proxy.ts:1031,1127` (they have `req.orgId` in scope). If `orgId` is null, leave it null — don't fake it with a default.

### 🟠 4. Proxy `/v1/models` doesn't org-scope custom models

`server/src/routes/proxy.ts:149-156`

```ts
(CASE WHEN m.enabled = 1 AND m.archived = 0 AND EXISTS (
    SELECT 1 FROM api_keys k
    WHERE k.platform = m.platform
      AND k.enabled = 1
      AND k.archived = 0
      AND (m.key_id IS NULL OR k.id = m.key_id)
  ) THEN 1 ELSE 0 END)
```

For custom models (where `m.key_id` is set), the `EXISTS` check finds the endpoint key by ID but **does not verify the requesting org owns it**. Since `/v1/*` uses a deployment-wide unified API key (no per-org auth), this is currently "by design" — but it means the moment multi-tenancy is wired into the proxy, every other org's custom models will appear in this list.

The docstring on `routes/models.ts:12-16` calls out exactly this leak for `/api/models` and correctly filters it. The proxy version doesn't.

**Fix:** add `AND k.org_id = <current org>` once the proxy gets org auth. Until then, document the limitation. Add a regression test to `cross-org-leak.test.ts` even if it just asserts "single-tenant currently" — that test becomes the safety net when you do split this.

### 🟠 5. `selectKeyForModel` picks ANY platform key across all orgs

`server/src/services/router.ts:632-634`

```ts
const keys = db.prepare(
  "SELECT * FROM api_keys WHERE platform = ? AND enabled = 1 AND status IN ('healthy', 'unknown')"
).all(entry.platform) as KeyRow[];
```

No `AND org_id = ?`. So when Org A's groq model is being routed, the router will happily pick Org B's groq key to send the request with. Decryption at line 674 happens to work because `row.org_id` from `SELECT *` carries the correct org, but **Org A's request is now billed against Org B's groq quota** — and worse, Org B's key is now in the round-robin for Org A's traffic, so the round-robin index map (`router.ts:644`) becomes org-bleed state.

**This is the same bug pattern the cross-org-leak suite catches for `/api/keys`. It just doesn't cover the routing path.** Add a regression test that mints two groq keys in different orgs, calls `routeRequest()`, and asserts the returned `keyId` belongs to the calling org.

**Fix:**
```ts
const keys = db.prepare(
  "SELECT * FROM api_keys WHERE platform = ? AND org_id = ? AND enabled = 1 AND status IN ('healthy', 'unknown')"
).all(entry.platform, req.orgId ?? 0) as KeyRow[];
```

(Same in `getOrderedFusionChain` at line 771-779 — also unscoped.)

### 🟠 6. 46 silent TypeScript errors mask exactly the bugs above

`npx tsc -p server/tsconfig.json --noEmit` shows 46 errors. Most are `Property 'orgId' does not exist on type 'Request'` — every route uses `req.orgId!` to bypass a missing type augmentation. That hides bugs like #1 (the 3-arg `decrypt` call) and #5 (the `KeyRow` org_id gap).

The CLAUDE.md says "Strict TDD" and "Vitest stays serial" but doesn't say "and run tsc as a CI step". Vitest uses esbuild via vite, which doesn't type-check.

**Fix:** add `"typecheck": "tsc --noEmit"` and `"pretest": "npm run typecheck -w server"` (or run it in CI separately). Same package.json pattern that's already in `package.json` for `dev`/`build`. Low-effort, catches a whole class of regression.

---

## Severity 3 — MEDIUM (worth fixing before shipping these features)

### 🟡 7. `getOrderedFusionChain` (Phase 3.5) has the same unscoped query

`server/src/services/router.ts:771-779` — picks all enabled keys globally to compute which models are "servable now". Same fix as #5.

### 🟡 8. `recordSuccess` decay is unconditional

`server/src/services/router.ts:130-138`

```ts
existing.penalty = Math.max(0, existing.penalty - 1);
```

Subtracts 1 per call regardless of time elapsed. So a model that's hit with one 429 (penalty = 3) and gets 1000 successes in 1 second drops to penalty = 0. Compared with `recordRateLimitHit` which uses time-based decay (`intervalMs` / `decayAmount`), this means success-decay is wildly faster than failure-decay — bursty traffic erases penalties.

Probably fine in practice, but the asymmetry is a code smell. Either apply time-based decay here too, or rename `recordSuccess` to `recordSuccessTick` and document that one success = one decay tick.

### 🟡 9. `keyCountMap` in `GET /api/models` counts keys globally

`server/src/routes/models.ts:35-40`

```ts
const keyCounts = db.prepare(`
  SELECT platform, COUNT(*) as count
  FROM api_keys
  WHERE enabled = 1
  GROUP BY platform
`).all() as ...
```

Returns platform-wide enabled-key counts, not "how many keys of this platform MY org has". For built-in catalog models that's probably fine (the dashboard wants to show "1 groq key, 0 cerebras keys" to nudge the operator). But for custom-platform models, it's a tiny cross-org info leak — Org A sees "custom: 3 keys exist" when only their own is visible in the list.

**Fix:** group by `(platform, org_id)` for the custom case, or count only keys where `org_id = req.orgId`. Pick one and document it.

### 🟡 10. `parseInt(req.params.id)` allows negative numbers through

Everywhere (e.g. `keys.ts:266`, `models.ts:104`, `keys.ts:366`). `parseInt("-5", 10)` returns `-5`, `isNaN(-5)` is `false`, then the prepared statement does `WHERE id = -5` which returns no rows → 404. So no actual exploit, but the input validation is sloppy. `Number.isFinite(id) && id > 0` or similar is cleaner.

### 🟡 11. The seed `INSERT INTO models` in `seedModels` doesn't include benchmark columns

`server/src/db/migrations.ts:402-405` (initial seed) doesn't populate `swe_bench_score` / `mmlu_score` / `aa_intelligence`. `ensureIntelligenceColumns` runs `recomputeIntelligenceComposites(db)` after the column add, so a fresh install does end up with the composite computed — but with NULL benchmarks → NULL composite. The first `/api/models` request triggers another recompute (line 23 of `models.ts`), but until then, every model has `intelligence_composite = NULL`, which the router interprets as "unknown intelligence → use intelligence_rank fallback" — the fallback that's supposed to be an exception becomes the default.

Probably fine but worth verifying the seed script populates benchmark data, or document that operators need to call `POST /api/models/recompute-benchmarks` after seeding.

---

## Severity 4 — LOW (test hygiene, dead code)

### 🔵 12. `models-edit.test.ts:45-50` has a dead helper

```ts
function dashboardOrgId(): number {
  const session = (getDb().prepare(
    "SELECT s.user_id FROM sessions s WHERE s.token_hash = ?"
  ).get as any);
  return 0; // placeholder; helper below resolves it
}
```

Unused. Returns 0. Delete it.

### 🔵 13. `free-only-enforcement.test.ts` mutates `globalThis.fetch` without try/finally

Lines 78-92, 96-120, 131-146 — if any assertion fails between `globalThis.fetch = mock` and `globalThis.fetch = realFetch`, the mock leaks into the next test. The companion test `custom-provider-sync.test.ts` already uses the right pattern: `vi.stubGlobal` + `vi.unstubAllGlobals()` in `afterEach`. Refactor to match.

### 🔵 14. Tests use `require('crypto')` inside helper functions

`free-only-enforcement.test.ts:39`, `models-edit.test.ts:53`, `cross-org-leak.test.ts` (passed as `import crypto from 'crypto'` ✓ — so this one is fine actually, scratch that). The first two do `const crypto = require('crypto')` mid-function. Works in Node but inconsistent with the rest of the TS codebase. Top-level `import crypto from 'crypto'` is cleaner.

### 🔵 15. `middleware/validate.ts` lacks trailing newline

Minor. Linters will whine.

### 🔵 16. `populateDefaultOrgId` runs `UPDATE {table}` without confirming the column exists

`server/src/db/migrations.ts:262-268` — wrapped in `try/catch`, but a column-missing error swallows silently with a console.warn. If a table ever lacks `org_id` after the `ensureOrgIdColumn` calls (e.g., migration order changed), this becomes a quiet bug. Either fail fast or drop the try/catch.

---

## Things that look good (no action needed)

- ✅ **Phase 3.4 scoring math** — `combineScore`, `intelligenceComposite`, `speedScore` are all correctly bounded and gracefully handle missing data. The Beta sampler (Marsaglia-Tsang) is correctly implemented.
- ✅ **Phase 3.6 free-only enforcement** — clean fail-fast behavior, no partial-success. Test coverage is good (3 cases).
- ✅ **`recomputeIntelligenceComposites`** — runs in a transaction, returns touched count for observability.
- ✅ **`getNextCooldownDuration`** — escalating cooldown logic is well-thought-out, well-commented.
- ✅ **`cross-org-leak.test.ts`** — exactly the right defense-in-depth. Add `/v1/models` and the routing path to it (see #4, #5).
- ✅ **P-Track Tier 1 provider registrations** — all OpenAI-compatible, no new code surface to review, ToS concerns noted in comments.
- ✅ **`upstream sync system`** (`scripts/sync-upstream/*.mjs` + workflow) — well-scoped, well-tested logically, proper risky-file guard rails.

---

## Recommended priority order

1. **#1 (CRITICAL):** Fix the 3-arg `decrypt` call in `keys.ts:52`. Ship a regression test that asserts `maskedKey` is NOT `[decrypt failed]` for a freshly-encrypted key.
2. **#6 (HIGH, low-effort):** Add `tsc --noEmit` to CI. Will catch #5 and a dozen others automatically on the next PR.
3. **#5 + #7 (HIGH):** Add `org_id` filter to `selectKeyForModel` and `getOrderedFusionChain`. Cross-org key borrowing is the worst class of multi-tenant bug to ship.
4. **#2 + #3 (HIGH):** Make `requireAuth` reject on missing org; make `logRequest` take and write `org_id`. Both are quick fixes that close correctness gaps the Phase 1.4 work was supposed to plug.
5. **#4 (HIGH, design):** Decide proxy multi-tenancy strategy — either scope `/v1/models` per-org (requires proxy auth to be org-aware) or document the single-tenant assumption. Don't ship this as "we'll fix it later" without a test in `cross-org-leak.test.ts` that pins current behavior.
6. Cleanup: #8, #9, #11, #12–#15 in a single PR.

Total scope: roughly **1 critical fix, 5 high-priority fixes that touch ~15 lines each, and a tsc-CI addition**. All Phase 1.4–3.6 work otherwise holds up well.

---

*Generated by reading the 18 commits ahead of `origin/main`, running `tsc --noEmit` (46 errors), and running the test suite (581/581 pass). 46 silent type errors + 1 wrong-arg-count decrypt call together explain why 581 passing tests can hide a broken dashboard.*