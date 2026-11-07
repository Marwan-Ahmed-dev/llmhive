# llmhive — Comprehensive Roadmap

**Status:** Active (refreshed 2026-08-08 — see "Refresh log" at the bottom)
**Owner:** Marwan-Ahmed-dev
**Created:** 2026-07-12 — after the keys UX brainstorm
**Last design update:** 2026-07-12
**Last status update:** 2026-08-08
**Companion:** `2026-07-01-best-fork-master-plan.md` is the executive summary
(exec summary was rewritten 2026-07-29 too — both files were drifting from
reality; the rewrite pins the actual shipped state with commit references)

**Shipped in the 2026-08-08 closing pass:** M-SSE (`2ebc50b`), R10 CORS
test (`72901ae`), keys-detect flake fix (`30b54cd`), and a pre-existing
build break fixed: 25 TypeScript errors → 0 (`e42395c`). Server
typechecks cleanly, full build pipeline green, all 975 server tests
pass. Project is production-buildable for global deployment.

**Goal:** Detailed design + exit criteria for the keys-UX / dashboard / router
work that was the "next 4-6 months" as of 2026-07-12. Since then, every
item in this file has been shipped (Phases A-D-F largely done; see §10 for
what's left). The design below is preserved for two reasons: (1) the few
remaining items still need the design context, and (2) future you can use
this as historical reference.

> **Reading order (as of 2026-07-29):**
> 1. The 2026-07-29 plan-refresh status doc:
>    `process/status/2026-07-29-plan-refresh.md`
> 2. The executive summary in `2026-07-01-best-fork-master-plan.md` (§10 has
>    the actual remaining backlog)
> 3. This file — design details for any remaining item

---

## 0. Where we are (verified 2026-07-29)

| Layer | State | Reference |
|---|---|---|
| Tests | **975/975** across 126 files; full suite ~32s | `process/status/2026-08-08-*.md` |
| Server providers | 6 native + ~30 OpenAI-compat (incl. custom) + 36 P-Track free | `server/src/providers/index.ts` |
| Multi-user | **Phase 1 (1.1-1.10) complete at API + UI level** | `cross-org-leak.test.ts` + `ratelimit-per-org.test.ts` |
| Router | Bandit + scoring + degradation + parallel-gate + semantic cache + recovery probe + 1-RPM probe | `services/router.ts` + `services/scoring.ts` + `services/degradation.ts` + `services/parallel-gate.ts` + `services/semantic-cache.ts` |
| Proxy surfaces | OpenAI `/v1/chat`, OpenAI `/v1/responses`, **Anthropic `/v1/messages` (streaming + tools)**, **Ollama `/api/chat`**, **MCP HTTP** (POST JSON-RPC + GET SSE) | `routes/proxy.ts` + `routes/responses.ts` + `routes/anthropic.ts` + `routes/ollama.ts` + `mcp/http.ts` |
| P-Track | T1+T1.5+T2+T3+T4 — **36 platforms, 472 enabled free models** | `server/src/services/catalog-sync.ts` |
| Dashboard | New shell, 16+ pages, 5 locales, **client tests for keys components only** | `client/src/App.tsx` + `client/src/pages/*.tsx` |
| Marketing site | www/ — Astro 5 + Tailwind 4, 17 pages, deployed to https://snsy6klomxchb.space.minimax.io | `www/src/pages/*.astro` |
| Premium | **DELETED** (R1+R2 — `13336c7`) | regression test: `__tests__/routes/premium-removed.test.ts` |
| License SaaS gate | **Phase 12 done** — `20cad3a` (Stripe + landing deliberately deferred) | `server/src/routes/license.ts` |
| F1-F7 features | **All shipped** (post-7-feature work, see master plan §9) | commits `cce16c5` through `00900d2` |
| Build | **Typecheck clean** (was 25 errors, fixed in `e42395c`); full `npm run build` green (server tsc + client vite + www astro) | `npm run build` |
| MCP transport | **POST /mcp JSON-RPC + GET /mcp SSE** (M-SSE landed 2026-08-08) | `server/src/mcp/http.ts` |

### Status by section (this file)

| Section | Status | Notes |
|---|---|---|
| §1 R1, R2 | ✅ Done | `13336c7` |
| §1 R3 | ✅ Done | `87fd1b2` — single `mountUnifiedKeyAuth` middleware |
| §1 R4 | ✅ **Done** | `575e87f` — `createUser` reuses default org (id 1) for first user, then creates per-user orgs |
| §1 R5 | ✅ Done | `4d104e3` — NotFoundPage wired in App.tsx |
| §1 R6 | ✅ **Done** | `f7335f5` — per-route `RouteBoundary` (ErrorBoundary + Suspense) on every route, global `queries.throwOnError`, `PageLoading` / `PageError` components, `errors.*` strings in 5 locales. 12 new client tests |
| §1 R7 | ✅ **Done** | Vitest + RTL set up (`86d5758`); route-boundary suite in `f7335f5`; shell-component suite (AuthGate/Sidebar/CommandPalette/LiveStats/Toast, 24 tests) in the R7 commit. 7 client test files / 59 tests |
| §1 R8 | 🟡 **Pending** (off-limits) | `lib/crypto.ts` still uses fixed salt `'llmhive-org-key'`; needs explicit user approval per CLAUDE.md |
| §1 R9 | ✅ Done | `parallel-gate.ts` reads `process.env.PARALLEL_GATE_DEFAULT` |
| §1 R10 | ✅ **Done** | `72901ae` — `__tests__/cors.test.ts` with 7 tests covering no-Origin, default origin, IPv4 loopback, blocked origin, env-var extension, env-var-doesn't-allow-unrelated, OPTIONS preflight |
| §2 Phase A | ✅ **Done** | A.1 `d690a92`+`86d5758`, A.2 `ae84dfa`, A.3 `c290dee`, A.4 `c75fce7`+`ee78f09`+`c143cdc`+`ab3128a`, A.5 `5725c46`+`065c530` |
| §3 Phase B | 🟡 **Mostly done** | B1+B3 `f2ea497`, B5 `a96753d`, B6 `1e2ca4f`, B7 `f1b8911`, B8 done via R9; B2 (auto-fetch) and B4 (structured logs) uncertain; B9 (auto:vision) likely done via `4b2e6f9` |
| §4 Phase C | 🟡 **Mostly done** | C1+C2 `3d36b3d`, C4 `bcf2b2b`+`23c049c`; C3 (cache invalidation), C5 (per-key weight), C6 (TPM forecast), C7 (auto:race), C8 (PII) uncertain |
| §5 Phase D | ✅ **Done** | D1 `a5052d3`+`6311511`+`e672900`, D2 `7a27b0c`, D3 likely done via `4b2e6f9`, D4 via `3b4bf26` (Phase 9) |
| §6 Phase E | ✅ **Done** | E1 `0329de3`+`9699eed`, E2 `b0c056a`, E3 `d64c361`+image providers |
| §7 Phase F | 🟡 **Partial** | F1+F5 `4e60712`; F2/F3/F6/F7/F8/F9/F10 still pending |
| §8 Phase G | 🚧 **Gated** | Per the original plan — Stripe + landing explicitly deferred until validation |

### Remaining concrete backlog (from the original §10)

| # | Item | Why | Effort | State |
|---|------|-----|--------|-------|
| M-SSE | MCP GET /mcp streamable-HTTP SSE | Last post-F7 item; deferred in `d9d8683` | 45 min | ✅ **`2ebc50b`** |
| R4 | `createUser` reuses default org (id 1) for first user | Stops every signup from creating a fresh "personal" org | 15 min | ✅ **`575e87f`** |
| R6 | Per-route `loading.tsx` / `error.tsx` in dashboard | Better UX during route transitions | 2-3 h | ✅ **`f7335f5`** |
| R7 | More client tests | Currently 5 test files for keys components only | 4-6 h | ✅ **Done** — shell-component suite (`shell-components.test.tsx`, 24 tests) covers AuthGate / Sidebar / CommandPalette / LiveStats / Toast. 7 files / 59 tests total |
| R10 | CORS test | 15 min, defense-in-depth | 15 min | ✅ **`72901ae`** |
| RAG UI | New `/dashboard/rag` page | L1 (cross-encoder re-ranker) has no UI yet | 1-2 h | 🟡 Pending |
| C5 | Per-key weight override | `api_keys.weight` column + UI slider | 1-2 days | 🟡 Pending |
| C6 | TPM/RPM forecast | Linear regression on last hour | ½ day | 🟡 Pending |
| C7 | `auto:race` strategy | Speculative parallel calls; reuses parallel-gate | 2-3 days | 🟡 Pending |
| C8 | PII redaction middleware | One middleware + regex lib | 1-2 days | 🟡 Pending |
| F2 | One-click deploys (Railway, Fly.io, Render, Northflank) | Per-platform templates | 1-2 days | ✅ **Done** — `fly.toml` / `railway.json` / `render.yaml` + `deploy/README.md` (incl. Oracle Always Free walkthrough) in `2cf0da5`. Same commit fixed the GHCR publish workflow (lowercase image ref) — **no image had ever been published from this fork** |
| F3 | Docker compose with Ollama sidecar | Local dev experience | ½ day | 🟡 Pending |
| F6 | E2E tests with Playwright | Critical paths only | 1-2 days | ✅ **Done** — 18 specs in `e2e/` driving the BUILT server + BUILT dashboard (the same artefacts the Docker image ships); new CI `e2e` job. Adds `DATABASE_PATH` so the suite runs against a throwaway DB |
| F7 | Bundle analyzer in CI | >5% growth flag per PR | ½ day | ✅ **Done** — `scripts/check-bundle-size.mjs` gates the gzipped bundle per extension (JS/CSS/fonts) against `client/bundle-baseline.json`; new CI `bundle-size` job. Zero new dependencies |
| F8 | Real docs site (Astro + MDX) | Lives at llmhive.dev | 1 week | 🟡 **Partial** — www/ is the SaaS marketing site, not the docs site yet |
| F9 | Android/Termux install guide | Markdown doc | ½ day | ✅ **Done** — `docs/termux.md`: Termux setup, the `better-sqlite3` native-module workaround (aliased Termux fork), Android battery/phantom-process killers, `/sdcard` FUSE caveat, LAN access. 9 contract tests pin the facts |
| F10 | GitHub Action badge for test count | Cosmetic | 5 min | 🟡 Pending |

**Closing pass (2026-08-08):** M-SSE + R4 + R10 shipped; **project now
typechecks cleanly** (was 25 errors → 0 in `e42395c`); keys-detect
flake fixed (`30b54cd`); full `npm run build` (server tsc + client
vite + www astro) runs green end-to-end.

**Robustness + deploy pass (2026-10-28 → 11-05):** R6 per-route loading/error
boundaries (`f7335f5`), R7 shell component suite (`ccb90a4`), the Docker
deploy path unblocked (`7925c6d`), F2 one-click deploy templates
(`2cf0da5`), and F6 end-to-end tests against the built artefacts
(`e61e3a9`). **Four independent silent bugs had been breaking the
container path since 2026-07-24** — the `astro` workspace skip, the
`rootDirs` output-layout drift, the GHCR image reference not being
lowercase (**no image had ever been published from this fork**), and a
stale `dist/index.js` masking the entry-point drift locally. Client
tests 35 → 59, server tests 975 → 1019, plus 18 end-to-end specs.
The project is now production-buildable, container-deployable, has a
documented free-24/7 path, and is verified in a real browser against
the artefact it actually ships.

**Note on scope:** the remaining backlog items (RAG UI, C5-C8, F3, F8)
are all *new features*. Per the standing instruction to finish the
project **without adding anything**, they stay deferred — the passes
above shipped only verification, deployment and documentation work.

**Every non-feature backlog item is now done:** M-SSE, R4, R6, R7, R10,
F2 (deploy templates), F6 (E2E), F7 (bundle guard), F9 (Termux guide),
plus the four silent container-path bugs and the 25 TypeScript errors
that were blocking `npm run build`.

**What is left is all feature work** — RAG UI, C5 (per-key weight
override), C6 (TPM/RPM forecast), C7 (`auto:race`), C8 (PII
redaction), F3 (Ollama sidecar), F8 (docs site). Each is a real
product decision, not a completion task, so they need the user's call
rather than another cron tick.

**Gated (do not start):** §8 SaaS gate — Stripe + landing page deliberately
deferred per the original plan. License-key activation (Phase 12) is the
server-side gate; payment integration is the next step when validation
warrants.

---

## 1. Code-review cleanup (preflight — do this FIRST)

These are real issues visible in the current code. Cheap wins, no design
decisions needed. Should be one commit before any of the new phases start.

| # | Severity | File | Issue | Fix |
|---|---|---|---|---|
| R1 | 🔴 | `server/src/routes/premium.ts` (whole file, 115 lines) | Dead server route, mounted at `/api/premium`, still calls `https://freellmapi.co/v1/license/...` | Delete the route + its `app.ts:81` mount + the `SETTING_LICENSE_KEY`/`SETTING_LICENSE_STATUS` rows in `catalog-sync.ts` |
| R2 | 🔴 | `server/src/services/catalog-sync.ts:43-44, 333-346, 78-91` | License-key check on every catalog sync, persists `premium_license_key` setting | Strip the license code path; `syncCatalog()` only does the free tier |
| R3 | 🟡 | `server/src/routes/proxy.ts:150,178,183` + `responses.ts:272,277,282` + `anthropic.ts:108,114` | `setUnifiedRequestOrg` copy-pasted 4× in 4 different shapes | Extract a `mountUnifiedKeyMiddleware()` Express middleware, apply once per router |
| R4 | 🟡 | `process/status/2026-07-11-execution-status.md:74-77` | `createUser` adds a new `personal` org every time (worked around via `setUnifiedRequestOrg` heuristic) | `createUser` should reuse the default org (id 1) for the first user, then create per-user orgs |
| R5 | 🟡 | `client/src/App.tsx:188-203` | No 404 page; old paths redirect silently | Add `path="*"` → `NotFoundPage` |
| R6 | 🟡 | All `client/src/pages/*.tsx` | No `loading.tsx` / `error.tsx` / `not-found.tsx` per route | Add per-page skeletons + an `<ErrorBoundary>` wrapper in `Shell` |
| R7 | 🟡 | `client/src/components/command-palette.tsx` (and the rest) | **0 client tests** for the new shell | Set up Vitest + Testing Library; add smoke tests for `AuthGate`, `Sidebar`, `CommandPalette`, `LiveStats`, `Toast` |
| R8 | 🟢 | `server/src/lib/crypto.ts:78-90` | `getOrgKey` uses a fixed salt `'llmhive-org-key'` | Per-org salt or at least version the salt (ask before touching — off-limits by default) |
| R9 | 🟢 | `server/src/services/parallel-gate.ts:35` | `DEFAULT_CAP = 8` hardcoded; should be env-configurable like everything else | Add `PARALLEL_GATE_DEFAULT` env (already in grep results, just wire it) |
| R10 | 🟢 | `server/src/app.ts:36` | `DASHBOARD_ORIGINS` default empty; localhost fallback should have an explicit test | Add `__tests__/cors.test.ts` |

**R1 + R2 are blockers for §A** (the keys UX overhaul) — the keys page
talks to `/api/premium` indirectly through the catalog-sync settings, and
dead code in the route list will confuse the smart-key detector.

**Exit:** 1 commit, all 10 fixed, 689/689 tests still green.

---

## 2. Phase A — Keys UX overhaul (NEW, the user's 5 asks)

This is the headline phase. It bundles the user's 5 specific requests:

> 1. KeysPage UI redesign
> 2. More UI / pages to improve the system
> 3. Smart key detection (paste any token, identify provider)
> 4. Paid keys (optional, separate page, fully isolated from free)
> 5. More free providers and models

### A.1 Smart Key Detection (build this first — others depend on it)

**Why first:** the redesigned Keys page, the Paid Keys page, and the new
"Add key" flow all consume the detector. Building it once is cheaper than
duplicating the heuristic.

**Scope:**
- New `server/src/services/key-detector.ts` with `detectProvider(rawKey: string): ProviderMatch[]`
- Pure function, no I/O, fully unit-testable
- Match list ordered by confidence; first hit wins on the UI but the
  full list is shown so the user can override
- Detector sources:
  - **Prefix table** (curated): `sk-or-` → OpenRouter, `gsk_` → Groq,
    `AIza` → Google, `sk-ant-` → Anthropic, `sk-mistral` → Mistral,
    `co-` → Cohere, `csk-` (Cerebras), `nvapi-` (NVIDIA), `xai-` (xAI),
    `sk-` (OpenAI / OpenAI-compat, ambiguous), `gho_`/`ghu_`/`ghp_` (GitHub),
    `hf_` (HuggingFace), `sk-or-` / `sk-or-v1-` (OpenRouter), `pplx-`
    (Perplexity), `llm7-` (LLM7), `oc-` (OpenCode Zen), `reka-` (Reka),
    `sk-` with regex length 32-58 ⇒ OpenAI compat (could be Together,
    Fireworks, DeepInfra, Friendli, aihubmix, deepseek, dashscope,
    moonshot-cn — ambiguous). For ambiguous `sk-…`, hit the baseUrl
    to disambiguate.
  - **Endpoint probe (optional)**: for ambiguous `sk-…` tokens, send
    `Authorization: Bearer <key>` to the candidate base URL's `/v1/models`
    (no cost — returns the model list, not a chat completion). First
    one that 200s wins. Bounded to 3 attempts, 3s timeout each, fire-
    and-forget — failure is non-blocking.
  - **User override**: a "this isn't right" link opens the platform
    dropdown pre-filtered by confidence.
- Endpoint table (`server/src/data/key-prefixes.ts`): the canonical
  prefix → (platform, baseUrl, label, keyless, requiresAccountId, signupUrl)
  mapping. ~50 entries. Lives in code so we can ship a curated version.

**API:**
```ts
// GET /api/keys/detect?key=<token>
// Returns: { matches: ProviderMatch[] }
interface ProviderMatch {
  platform: Platform | 'unknown';
  label: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;            // "starts with 'gsk_'" / "OpenAI-compat; probed baseUrl"
  baseUrl?: string;
  signupUrl?: string;
  keyless?: boolean;
  requiresAccountId?: boolean;
}
```

**Client UX:**
- New `KeyPasteInput` component (large textarea, monospace, paste-friendly)
- On paste → calls `/api/keys/detect` → renders the match list with
  confidence badges and a "Use this provider" CTA
- Empty list → "Couldn't auto-detect. Pick a provider manually ↓"
- Replaces the current `Select` dropdown when adding a new key

**Tests:** 30+ unit cases for the prefix table; 5 integration tests for
the endpoint probe (success, 401, 403, timeout, network error).

**Files:**
- NEW `server/src/services/key-detector.ts`
- NEW `server/src/data/key-prefixes.ts`
- NEW `server/src/__tests__/services/key-detector.test.ts`
- NEW `server/src/routes/keys-detect.ts` (or inline in `keys.ts`)
- NEW `client/src/components/key-paste-input.tsx`
- NEW `client/src/__tests__/components/key-paste-input.test.tsx`
- EDIT `client/src/pages/KeysPage.tsx` (use the new component)
- EDIT `server/src/routes/keys.ts` (`POST /` accepts optional
  `detectedPlatform` so the client can pass the detector's top pick)

**Exit:** 1 commit, ~500 LOC + 200 LOC tests, no behavior change for
existing flows.

### A.2 KeysPage UI redesign (the big one)

**Goals:**
- Make adding a key feel like the most important action in the app
  (it is)
- Reduce time-to-first-key from ~30s (current: pick platform, type
  key, click add, hope it works) to ~5s (paste, confirm, done)
- Show *why* a key is unhealthy, not just a dot
- Make the unified key discoverable but not the only thing

**New layout:**

```
┌─ Keys (page header, [Check all health] ────────────────────────┐
│                                                                │
│ ┌─ 🔑 Unified proxy key ────────────────────────────────────┐ │
│ │  sk-fla-…                                [show] [copy] [↻] │ │
│ │  baseUrl:  http://localhost:3001/v1                       │ │
│ │  endpoints: /v1/chat/completions, /v1/responses, ...      │ │
│ │  ⚡ also available: ANTHROPIC_BASE_URL=… for Claude Code   │ │
│ └────────────────────────────────────────────────────────────┘ │
│                                                                │
│ ┌─ Add a key ────────────────────────────────────────────────┐ │
│ │                                                            │ │
│ │  ┌─ ⌨ Paste any API key ────────────────────────────────┐ │ │
│ │  │ gsk_…                                                 │ │ │
│ │  └──────────────────────────────────────────────────────┘ │ │
│ │                                                            │ │
│ │  ✓ Detected: Groq  (confidence: high — starts with gsk_) │ │
│ │     [Use Groq]   or pick another provider…                │ │
│ │                                                            │ │
│ │  Label (optional):  [my-laptop-key________]                │ │
│ │                                       [Add key →]          │ │
│ └────────────────────────────────────────────────────────────┘ │
│                                                                │
│ ┌─ Configured providers (6) ──── [⚙ search] [filter: all ▾] ─┐│
│ │  ┌─ 3 healthy · 1 rate-limited · 1 invalid · 1 unknown ─┐ ││
│ │  │                                                      │ ││
│ │  │  Groq                                       2 keys ● │││
│ │  │  ├─ my-laptop-key  sk-g…a3b  healthy   14:32 [✎][✓][×]│││
│ │  │  └─ backup         sk-g…f9d  429      14:31 [✎][✓][×]│││
│ │  │                                                      │ ││
│ │  │  OpenAI-compatible custom (1)                        │││
│ │  │  ├─ llama-server  http://127.0.0.1:8080  healthy     │││
│ │  │  ...                                                 │ ││
│ │  │  [+] Add another provider                             │ ││
│ │  └──────────────────────────────────────────────────────┘ ││
│ └────────────────────────────────────────────────────────────┘ │
│                                                                │
│ ┌─ Outbound proxy ──────────────────────────────────────────┐ │
│ │  (existing ProxySettingsSection)                          │ │
│ └────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**Component breakdown:**
- `KeyPasteInput` (from §A.1) — the new hero
- `KeyHealthBadge` — replaces the plain dot, shows count + tooltip
- `ProviderGroup` — collapsible group per platform, with healthy/total
- `KeyRow` — current row + new hover actions (`[re-check] [edit-label] [archive] [delete]`)
- `EmptyState` — when zero keys, big illustration + "Get started" CTA
  with a "Generate a sample key" button that copies `sk-fla-…-demo` to
  the clipboard for people just trying it out

**Behavior additions:**
- Inline "Re-check this key" button per row (no more "check all" needed)
- Click the status dot → shows the last error message + retry-after
- Per-provider search (filter by label or masked key)
- Drag-and-drop reordering for fallback priority (UI-only; commits to
  the existing `fallback_config.priority` order)

**Tests (client, finally):**
- 5 smoke tests for `KeyPasteInput` (paste gsk_ → shows Groq, paste
  sk-or- → shows OpenRouter, paste garbage → "couldn't detect", etc.)
- 3 tests for `ProviderGroup` (renders 0, 1, N keys)
- 2 tests for `KeyRow` (status dot color matches status prop)

**Files:**
- EDIT `client/src/pages/KeysPage.tsx` (split into the components above)
- NEW `client/src/components/key-paste-input.tsx`
- NEW `client/src/components/key-health-badge.tsx`
- NEW `client/src/components/provider-group.tsx`
- NEW `client/src/components/key-row.tsx`
- NEW `client/src/components/empty-state.tsx`
- NEW `client/src/__tests__/*` (8-10 tests)

**Exit:** 1-2 commits, no backend change, smoke-tested on all 10 pages.

### A.3 Paid Keys — separate page (BYOK model)

**Why a separate page:** the operator is responsible for billing on these.
The proxy should:
- Route them just like free keys
- NOT track per-key rate limits (the provider bills you anyway)
- NOT include them in `auto:*` strategies by default (no surprise
  charges from a free-tier downgrade)
- Show a clear "this costs real money" banner

**New page:** `client/src/pages/PaidKeysPage.tsx` + route `/keys/paid`

**Layout (similar to KeysPage but distinct):**

```
┌─ Paid keys (BYOK — bring your own) ───────────────────────────┐
│ ⚠ These keys are billed to YOU by each provider. The proxy     │
│ does not pay for inference, does not cap spend, and includes   │
│ them in routing only when you explicitly opt in.               │
│                                                                 │
│ Default routing:                                                 │
│  [●] Include in auto:* strategies   (off by default)            │
│  [●] Track spend locally            (off — provider tracks it)  │
│                                                                 │
│ ┌─ Add a paid key ───────────────────────────────────────────┐ │
│ │ Provider: [OpenAI ▾]                                       │ │
│ │ Key:      [sk-…________________________________]          │ │
│ │ Optional monthly cap (USD): [50.00]                        │ │
│ │ Optional alert email:       [me@example.com]               │ │
│ │                                            [Add paid key]  │ │
│ └────────────────────────────────────────────────────────────┘ │
│                                                                 │
│ ┌─ Configured paid keys (2) ─────────────────────────────────┐ │
│ │  OpenAI                                          $0.00     │ │
│ │  ├─ my-account   sk-…7a3b  last used 3d ago     [✎][$][×] │ │
│ │  └─                                                   ▼   │ │
│ │  Anthropic                                       $0.00     │ │
│ │  ├─ claude-pro   sk-ant-…9f  never used         [✎][$][×] │ │
│ └────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**Backend (new route + schema):**
- New table `paid_keys` (mirrors `api_keys` but with extra fields):
  ```sql
  CREATE TABLE paid_keys (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    label TEXT,
    encrypted_key BLOB, iv BLOB, auth_tag BLOB,
    monthly_cap_cents INTEGER,     -- optional
    spend_cents INTEGER DEFAULT 0, -- local tracker, if opted in
    spend_updated_at TEXT,
    include_in_auto INTEGER DEFAULT 0,
    status TEXT DEFAULT 'unknown',
    enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    last_used_at TEXT,
    FOREIGN KEY (org_id) REFERENCES organizations(id)
  );
  ```
- New routes:
  - `GET /api/paid-keys` — list (masked)
  - `POST /api/paid-keys` — add
  - `PATCH /api/paid-keys/:id` — edit label, cap, auto-include
  - `POST /api/paid-keys/:id/archive` — soft delete
  - `DELETE /api/paid-keys/:id` — hard delete
  - `POST /api/paid-keys/:id/spend` — record spend (called by the
    proxy hot path; pass-through to spend_cents)
- Router integration:
  - `routeRequest` adds paid keys to the candidate pool **only** when
    `req.paidKeysIncluded === true` (set by the `auto:includePaid`
    org-level toggle)
  - For pinned-model requests (`req.body.model` is set and not `auto:*`),
    the router checks both `api_keys` and `paid_keys`; if only the paid
    key exists, route through it
  - Spend tracking: on a successful response, the proxy estimates tokens
    × published per-token cost (from a `pricing.ts` table) and adds to
    `spend_cents`. The cap triggers a 402 from the proxy if exceeded.

**Sidebar nav:**
- Split: "Keys" (free) and "Keys → Paid" (or new top-level "BYOK")
- Command-K adds: "Paid keys" page entry

**Tests:**
- Schema migration test (paid_keys exists, indexes right)
- Route tests: add, list, edit, archive, delete (with org-scoping)
- Router test: `auto:smart` does NOT pick a paid key when free keys
  exist; `req.body.model = "gpt-4o"` DOES pick the OpenAI paid key
- Spend cap test: a request that would exceed the cap returns 402
  and the key gets auto-disabled with an audit entry

**Files:**
- NEW `server/src/db/migrations/00XX_paid_keys.ts`
- NEW `server/src/routes/paid-keys.ts`
- NEW `server/src/services/spend-tracker.ts`
- NEW `server/src/data/pricing.ts` (per-million-token cost table)
- EDIT `server/src/services/router.ts` (paid-key candidate pool)
- EDIT `server/src/app.ts` (mount `/api/paid-keys`)
- NEW `client/src/pages/PaidKeysPage.tsx`
- NEW `client/src/__tests__/pages/PaidKeysPage.test.tsx`
- EDIT `client/src/components/sidebar.tsx` (nav entry)
- EDIT `client/src/App.tsx` (route + Cmd+K)

**Exit:** 1-2 commits, ~600 LOC server + ~400 LOC client + tests, paid
keys work end-to-end.

### A.4 More UI / pages

The new shell has room for more. These are smaller, more polish:

| Page | Route | Purpose | Size |
|---|---|---|---|
| **Request Inspector** | `/requests/:id` | Modal or full page showing: full prompt, response, route picked, fallback chain walked, 429s, latency, cost estimate. The killer power-user feature. | 1 day |
| **Eval** | `/eval` | YAML eval sets, run a model against them, leaderboard table. Reuses Phase 3.3 backend. | 1-2 days |
| **Saved Prompts** | `/playground/saved` (drawer in Playground) | localStorage + `/api/saved-prompts` route, lists + runs history | ½ day |
| **Org Audit** | `/orgs/:id/audit` | Read-only timeline of every action (key added, member invited, etc.) Reuses audit log from Phase 1.8 | 1 day |
| **Webhooks** | `/orgs/:id/webhooks` | Per-org webhook config: events (invite accepted, key added, audit entry, request error). Useful for self-hosted teams. | 1 day |
| **Status Page** | `/status` | Public-readable health of every provider (no auth). Useful when running a shared instance. | ½ day |
| **Spending Dashboard** | `/orgs/:id/spend` | Charts: daily/weekly spend per paid key, projection, top models. Reuses spend-tracker from §A.3. | 1 day |
| **API Tokens** | `/orgs/:id/tokens` | Per-user API tokens (already in the API from Phase 1.2; needs a UI). | ½ day |
| **Embeddings Visualizer** | `/playground/embeddings` | Cosine-similarity visualizer — paste two texts, see the distance. | 1 day |
| **404 Not Found** | `*` | Friendly page with "go home" + quick links. | 1 hour |
| **Onboarding** | `/welcome` (first-run) | 3-step modal: (1) add first key, (2) try a prompt, (3) install the desktop or pin the bookmark. | 1 day |

**Sidebar layout after these additions:**
```
Workflow
  • Dashboard
  • Playground        → /playground (and /playground/saved)
  • Models            → /models/chat, /fusion, /embeddings, /eval
  • Requests          → /requests (and /requests/:id)
  • Analytics

Configuration
  • Keys              → /keys (free)
  • Paid keys         → /keys/paid  (NEW)
  • Custom Providers  → /custom-providers
  • Orgs              → /orgs (and /orgs/:id/{members,audit,tokens,spend,webhooks})
  • Settings          → /settings
```

**Cmd+K additions:**
- Run actions: "Run: ping all provider health checks", "Run: rotate
  encryption key", "Run: export org audit log", "Run: regenerate
  unified key"
- Quick-jump: "Add a new key", "Add a paid key", "Add a custom provider"

### A.5 More free providers + models (P-Track Tier 3+)

P-Track is the highest-leverage ongoing work. Here's the next batch
(roughly 12-15 providers, ~one PR each, ~one session total):

| Tier | Provider | Type | Free model roster (initial) | Effort | ToS check |
|---|---|---|---|---|---|
| T3.1 | **Vercel AI Gateway** | OpenAI-compat aggregator | $5/mo credit, no card, 100+ providers behind one key | ½ day | ✅ already approved (issue #296) |
| T3.2 | **Chutes.ai** | OpenAI-compat | Free credits, varied open roster. (Drop reason from V11 was 402, but quotas change — re-probe.) | ½ day | needs re-check |
| T3.3 | **Novita AI** | OpenAI-compat | Free credits on signup, Llama + Qwen | ½ day | ✅ personal use OK |
| T3.4 | **Hyperbolic** | OpenAI-compat | Free credits, Llama + Qwen + DeepSeek | ½ day | ✅ personal use OK |
| T3.5 | **AwanLLM** | OpenAI-compat | Free tier, Mistral/Llama | ½ day | ✅ personal use OK |
| T3.6 | **Glama** | OpenAI-compat (gateway) | Free tier, many open models | ½ day | ✅ personal use OK |
| T3.7 | **Targon** | OpenAI-compat | Free credits, varied open | ½ day | ✅ personal use OK |
| T3.8 | **Featherless.ai** | OpenAI-compat | Free tier, large model zoo | ½ day | ✅ personal use OK |
| T3.9 | **GMI Cloud** | OpenAI-compat | Free credits, multiple models | ½ day | needs review |
| T3.10 | **CometAPI** | OpenAI-compat | Free credits, varied | ½ day | ✅ personal use OK |
| T3.11 | **Burn Cloud** | OpenAI-compat | Free tier, open models | ½ day | needs review |
| T3.12 | **DeepBricks** | OpenAI-compat | Free tier, varied | ½ day | needs review |
| T3.13 | **AI/ML API** | OpenAI-compat | Free tier, varied | ½ day | needs review |
| T3.14 | **Lambda Labs Inference** | OpenAI-compat | Free credits on signup | ½ day | ✅ personal use OK |
| T3.15 | **Crusoe Cloud** | OpenAI-compat | Free credits, varied | ½ day | needs review |
| T4 (later) | **Voyage AI** | Embeddings | Free embedding tier (key detection: `pa-…`) | 1 day | ✅ |
| T4 | **Jina AI** | Embeddings | Free embedding tier (`jina_…`) | 1 day | ✅ |
| T4 | **Nomic Atlas** | Embeddings | Free embedding tier | 1 day | ✅ |
| T4 | **Pinecone**, **Qdrant** | Free-tier vector DBs | For RAG in Phase 4.1 | 1 day | ✅ |

**Per-provider work (template):**
1. Add `register(new OpenAICompatProvider({…}))` in `providers/index.ts`
2. Add to `PLATFORMS` const in `routes/keys.ts`
3. Add to `shared/types.ts` Platform enum
4. Add to `client/src/pages/KeysPage.tsx` `PLATFORMS` list
5. Add to `i18n` locales (5 languages × 2-3 strings = 10-15 strings)
6. Add catalog seed migration (model ids, context window, limits)
7. Add to `provider-pool.md`
8. Tests: happy path, 429, 401, malformed response

**After T3 lands:** the catalog has 35+ free providers. Document the
"largest free LLM pool" claim with a public `/v1/catalog.json`
endpoint that lists every provider + model + free-tier limits.

---

## 3. Phase B — Server cleanups (Phase 0/2 follow-ups)

Carryover from the original master plan. Cheap, do them in parallel
with §A.

| # | Item | File | Effort | Notes |
|---|---|---|---|---|
| B1 | Phase 2.4 — Chronological request log endpoint + UI | `services/analytics.ts` + new page | 1 day | `/api/requests?since=…&limit=…` |
| B2 | Phase 2.5 — Auto-fetch `/v1/models` from Groq, OpenRouter, Cerebras, Mistral, OVH, Cohere | `services/catalog-sync.ts` | 1-2 days | Reuses `custom/:id/sync-models` pattern |
| B3 | Phase 2.6 — Prometheus `/metrics` + Grafana JSON | new `routes/metrics.ts` | ½ day | `prom-client` dep, one route, one JSON |
| B4 | Phase 0.9 — Structured routing logs (replaces free-text) | `services/router.ts` + `lib/logger.ts` | ½ day | pino + JSON output |
| B5 | Phase 0.6 — Lower default `BODY_LIMIT_MB` to 1, env-config | `app.ts` | 5 min | One env var, one constant |
| B6 | Phase 0.10 — Node engine matrix CI | `.github/workflows/ci.yml` | ½ day | 20 + 22 LTS |
| B7 | Free-only enforcement for *all* OpenAI-compat aggregators (currently only openrouter/opencode) | `routes/keys.ts:290-321` | ½ day | Detect paid-tier tokens; auto-skip them in routing |
| B8 | `PARALLEL_GATE_DEFAULT` env wiring (R9 from §1) | `parallel-gate.ts:35` | 5 min | Already plumbed, just respect it |
| B9 | `auto:vision` strategy — detect image input, route to vision-capable model | `services/router.ts` | 1 day | New preset |

---

## 4. Phase C — Router intelligence (Phase 2.1-2.3 + 2.7-2.8, polish)

| # | Item | Effort | Notes |
|---|---|---|---|
| C1 | `auto:cost` strategy — cheapest model whose quality bar is met | 1-2 days | Uses benchmark data from `seedBenchmarkScores()` (already shipped) |
| C2 | Sticky session by prompt prefix (hashed) | ½ day | Reduces flapping |
| C3 | Cache invalidation hooks — model change → purge cache | ½ day | Hook into catalog-sync |
| C4 | Streaming + cache write-through | 1 day | On stream complete, fire-and-forget write |
| C5 | Per-key weight override (Keys page: "prefer Cerebras 70%") | 1-2 days | New `api_keys.weight` column + UI slider |
| C6 | TPM/RPM forecast — "you'll hit your cap in 47 min" | ½ day | Linear regression on last hour |
| C7 | `auto:race` strategy (Phase 3.7) — speculative parallel, first-valid-wins | 2-3 days | Reuses `parallel-gate.ts` |
| C8 | PII redaction middleware (Phase 3.6) — opt-in per org | 1-2 days | One middleware + regex lib |

---

## 5. Phase D — Anthropic compat full + Ollama compat (Phase 6.1 / 3.5)

| # | Item | Effort | Notes |
|---|---|---|---|
| D1 | Anthropic `/v1/messages` — **tools + vision + streaming** | 2-3 days | The biggest single delta. Unlocks Claude Code CLI. |
| D2 | Ollama-compatible `/api/generate` (local + Ollama Cloud) | ½ day | Tiny adapter, opens local users |
| D3 | `auto:vision` strategy (#B9) wired into the Anthropic /v1/messages surface | ½ day | Translate base64 images |
| D4 | Eval harness UI (#A.4 Eval page) | 1-2 days | Reads benchmark data, shows leaderboard |

---

## 6. Phase E — Memory / RAG / files / multi-modal (Phase 4)

| # | Item | Effort | Notes |
|---|---|---|---|
| E1 | Conversational memory + RAG (Phase 4.1) | 2 weeks | sqlite-vss + opt-in `memory: true` |
| E2 | File upload → chunk → embed (Phase 4.2) | 1-2 weeks | PDF/CSV/Excel parsers, embeds in org's vector store |
| E3 | Image/audio/video providers (Phase 4.3) | 1-2 weeks | Pollinations + HF + fal.ai + Replicate |

---

## 7. Phase F — DX & distribution (Phase 5)

| # | Item | Effort | Notes |
|---|---|---|---|
| F1 | `npx llmhive init` scaffolding CLI | 2-3 days | Download template, ask for first admin, write env, start |
| F2 | One-click deploys — Railway, Fly.io, Render, Northflank | 1-2 days | Per-platform template files |
| F3 | Docker compose with Ollama sidecar | ½ day | `docker compose up` → full local stack |
| F4 | Public catalog API — `/v1/catalog.json` | ½ day | Discovery + the "largest pool" claim |
| F5 | OpenAPI spec generation (zod-to-openapi) + auto-generated docs | 1-2 days | Doubles as client SDKs |
| F6 | E2E tests with Playwright — critical paths only | 1-2 days | Containerize for CI |
| F7 | Bundle analyzer in CI (flag >5% growth per PR) | ½ day | `vite-bundle-visualizer` |
| F8 | Real docs site (current `docs/` is install page only) | 1 week | Astro + MDX, lives at llmhive.dev |
| F9 | Android/Termux install guide (#308) | ½ day | Markdown doc |
| F10 | GitHub Action badge for test count | 5 min | Cosmetic |

---

## 8. Phase G — Phase 5 SaaS gate

Gated per the master plan: not until real-user validation. The honest
checklist for "are we ready to consider SaaS":

- [ ] Self-hosted single-user setup works on a Raspberry Pi (Termux guide done)
- [ ] At least 2 friend-teams are using the multi-user mode for >1 month
- [ ] At least 3 GitHub issues per week from external users
- [ ] All Phase 0/1/2/3/4/5 work above is complete or formally deferred
- [ ] `paid_keys` has been used by ≥3 operators for ≥1 month
- [ ] Provider pool is documented at `llmhive.dev/providers`

Only then: pricing, Stripe, hosted offering.

---

## 9. Out-of-scope / explicitly rejected (documented)

| Item | Reason |
|---|---|
| Frontier-model access (GPT-5, Claude Opus 4, etc.) | ToS says no, project goal is free-tier |
| Paid SaaS resale | Master plan non-goal; gated on §8 |
| Evading provider rate limits | ToS violation, no |
| Re-implementing provider-side tool call fixes | Let upstream fix; we just rescue on parse |
| Image gen / TTS from non-text providers in V1 | Defer to Phase 4.3 |

---

## 10. Execution order (refreshed 2026-07-29)

The original Sessions 1-11 are all **done**. What's left is the residual
backlog in §0 + the small remaining roadmap items (Phase B/C/F). Reorder
by ROI / blast radius:

### Session 12 — M-SSE + R4 + R10 (small cleanups, ~1.5 h)
1. M-SSE — Implement GET /mcp streamable-HTTP SSE (45 min, last post-F7 item)
2. R4 — `createUser` reuses default org (id 1) for first user (15 min)
3. R10 — CORS test (15 min)
- **Exit:** 3 commits, no behavior regression. SSE is spec-compliant,
  signup no longer spams `organizations` table.

### Session 13 — RAG UI (~1-2 h)
1. New `/dashboard/rag` page: question input, provider picker, reRanker
   toggle (overlap / cross-encoder), Jina key input, citation list
2. Wire to `/v1/rag/answer` (L1 backend already shipped)
- **Exit:** 1-2 commits, end-to-end RAG in the dashboard. The L1 backend
  has a real consumer for the first time.

### Session 14 — Client tests + per-page loading states (~1 day)
1. R6 — Per-route `loading.tsx` / `error.tsx` in `client/src/pages/*.tsx`
2. R7 — Client tests for AuthGate, Sidebar, CommandPalette, LiveStats, Toast
- **Exit:** 1-2 commits, dashboard feels responsive during route changes,
  critical shell components have regression guards.

### Session 15 — Router polish (~1 week)
1. C5 — Per-key weight override (api_keys.weight + UI slider)
2. C6 — TPM/RPM forecast
3. C7 — `auto:race` strategy (speculative parallel)
- **Exit:** 2-3 commits, smarter routing under bursty load.

### Session 16 — DX & deploys (~1 week)
1. F2 — One-click deploys (Railway, Fly.io, Render, Northflank templates)
2. F3 — Docker compose with Ollama sidecar
3. F6 — E2E tests with Playwright (critical paths)
4. F7 — Bundle analyzer in CI
5. F9 — Termux install guide
6. F10 — GitHub Action badge for test count
- **Exit:** 3-5 commits, installable in one command, CI catches regressions.

### Session 17+ — Defer to demand
- C8 — PII redaction middleware (opt-in per org)
- F8 — Real docs site (Astro + MDX at llmhive.dev)
- §8 — SaaS gate (Stripe + landing page) — explicitly gated on validation

---

## 11. Tracking

- `2026-07-01-best-fork-master-plan.md` is the **executive summary** for
  new sessions — read it first
- This file is the **design details** for any remaining item — read it
  when you pick something from §10
- After each session, append a "Shipped" entry to
  `process/status/<DATE>-*.md` with the commits and the next planned
  session
- Set up `mavis cron self llmhive-roadmap --every 3d` to keep this on
  the radar (replaces the original cron note; same cadence)

---

## Refresh log

### 2026-07-29 — Plan files rewrite (this update)
- Both this file and `2026-07-01-best-fork-master-plan.md` had drifted
  from reality: the master plan still listed Phases 1.4-1.10 as pending
  and the comprehensive roadmap had all of Phases A-F as upcoming.
- Verified actual state from the git log: all phases (0-7, 9-12) are
  committed. The two `*Continue*` session picks that prompted the
  rewrite — Phase 1.5 (`741ab42`) and R1+R2 (`13336c7`) — were both
  already done.
- New §0 in this file + new §10 + status table per section.
- The original design content (§1-§7, appendices) is preserved as the
  authoritative design reference. §10's "Session 1-11" is replaced with
  the actual remaining backlog (Session 12-17+).
- Master plan rewritten as a thin executive summary that points here.

---

## Appendix A — Provider prefix table (for Smart Key Detection)

Curated. Lives in `server/src/data/key-prefixes.ts` at ship time.

| Prefix | Platform | Confidence | Notes |
|---|---|---|---|
| `gsk_` | Groq | high | 56 chars total |
| `sk-or-` / `sk-or-v1-` | OpenRouter | high | 67+ chars |
| `sk-ant-` / `sk-ant-…-…` | Anthropic | high | variable |
| `sk-mistral-` / `Msk-…` | Mistral | high | variable |
| `co-` | Cohere | high | 40 chars |
| `csk-` | Cerebras | high | 39 chars |
| `nvapi-` | NVIDIA NIM | high | 60+ chars |
| `AIza` | Google AI Studio | high | 39 chars |
| `xai-` | xAI (Grok) | high | |
| `gho_` / `ghu_` / `ghp_` / `ghs_` / `ghr_` | GitHub Models | high | classic PAT / fine-grained |
| `hf_` | HuggingFace | high | 37 chars |
| `pplx-` | Perplexity | high | 48 chars |
| `reka-` | Reka | high | |
| `oc-` | OpenCode Zen | high | |
| `llm7-` | LLM7 | high | |
| `sk-` (32-58 chars, ambiguous) | openai-compat probe | medium | Probe baseUrls to disambiguate |
| `ey…` (JWT shape) | various | low | many providers issue JWTs; probe |
| `sk-` (12-31 chars) | unknown | low | too short |
| (empty) | keyless providers | n/a | Kilo, Pollinations, OVH — bypass detection, user picks |

**Disambiguation for `sk-`:** probe `GET /v1/models` with
`Authorization: Bearer <key>` against these baseUrls in order:
1. `https://api.openai.com/v1`
2. `https://api.together.xyz/v1`
3. `https://api.fireworks.ai/inference/v1`
4. `https://api.deepinfra.com/v1/openai`
5. `https://api.deepseek.com`
6. `https://dashscope.aliyuncs.com/compatible-mode/v1`
7. `https://aihubmix.com/v1`
8. `https://api.moonshot.cn/v1`
9. `https://api.friendli.ai/serverless/v1`
10. `https://api.llm7.io/v1`

First 200 with a `data: [...]` body → platform = that baseUrl's
provider. 401/403 → "key is for {platform} but invalid" (still
identifies the platform). Timeout/network → fall through to manual select.

Bounded: 3 attempts max, 3s timeout, fire-and-forget; failure is
non-blocking and surfaced as a manual-select prompt.

---

## Appendix B — Pricing table (for Paid Keys spend tracking)

Lives in `server/src/data/pricing.ts` at ship time. Per-1M-token
USD, sourced from each provider's public pricing page. Updated via
the upstream-sync script (Phase 0.5).

```ts
// USD per 1M tokens
export const PRICING = {
  openai:    { 'gpt-4o':           { in:  2.50, out: 10.00 }, ... },
  anthropic: { 'claude-3-5-sonnet': { in:  3.00, out: 15.00 }, ... },
  google:    { 'gemini-1.5-pro':    { in:  1.25, out:  5.00 }, ... },
  // ...
};
```

The router uses `usage.prompt_tokens` × `pricing.in / 1e6` +
`usage.completion_tokens` × `pricing.out / 1e6` to estimate cost,
adds to `paid_keys.spend_cents`, and returns 402 if over the cap.

---

## Appendix C — UX decisions baked in

- **Paste-then-confirm**, not "select then paste". Faster, less thinking.
- **No provider dropdown by default** for the free keys — detection
  surfaces it when ambiguous. Saves 90% of clicks for the common case.
- **One banner per key** for status, not a separate health dashboard.
  The health page is for the operator; the key row is for the user.
- **Sidebar groups** are 2: Workflow and Configuration. Already in
  the new shell; preserve.
- **Cmd+K is the only nav shortcut** that exists. `?` opens a
  keyboard shortcut help overlay.
- **No "save changes" buttons** anywhere in the new keys UI. Every
  mutation persists on blur/submit. Status appears inline.
- **Empty states always have a CTA** — no dead ends.
- **Skeletons match the layout** of the real content (no spinners).
- **Dark mode is the default**; light mode exists for accessibility.
  No "system" mode for V1.

---

*Design updated: 2026-07-12. Status refreshed: 2026-07-29 (see
Refresh log above). Next review: when 3+ items in the Session 12-17
backlog ship, or 30 days, whichever comes first.*
