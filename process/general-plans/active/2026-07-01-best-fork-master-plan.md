# llmhive — Best-Ever Fork Master Plan

**Status:** Active
**Owner:** Marwan-Ahmed-dev
**Created:** 2026-07-01 (supersedes 2026-06-18 master plan)
**Upstream:** https://github.com/tashfeenahmed/freellmapi
**Fork:** https://github.com/Marwan-Ahmed-dev/llmhive

---

## Vision

Make **llmhive** the **definitive open-source free-LLM aggregator** on the internet.

Five things make us the best:

1. **Multi-user** (no other fork has it) — share with friends, teams, small communities
2. **Largest provider pool** (P-Track) — every free provider worth wiring in
3. **Smartest router** — bandit + dynamic degradation + benchmark-driven scoring
4. **Best UX** — mobile-first, command-K, modern dashboard, real-time stats
5. **Auto-sync** — never fall behind upstream; weekly PR with curated commits

**Non-goals:** paid SaaS resale, frontier-model access, evading provider ToS.

---

## Competitive landscape (verified 2026-07-01)

| Fork | Stars | Custom providers | Multi-user | Dynamic degradation | Benchmark scoring | Auto-sync |
|---|---|---|---|---|---|---|
| **Upstream** `tashfeenahmed/freellmapi` | 14.2k | ❌ | ❌ | ❌ | ❌ | n/a |
| `MLuqmanBR/api-gateway` | 10 | ✅ | ❌ | ❌ | ❌ | weekly manual |
| `animaios/animarouter` | 17 | ✅ | ❌ | ✅ | ✅ | weekly manual |
| `Naster17/freellmapi-pro` | 1 | ❌ | ❌ | ❌ | ❌ | none |
| **`llmhive` (us)** | — | ❌ → ✅ planned | ✅ in progress | planned | planned | ✅ this plan |

**Our edge:** we're the only fork with multi-user + per-org encryption. Once we finish the router improvements and add custom providers, we'll match AnimaRouter feature-for-feature on infra + beat them on architecture.

---

## What's already done (verified in repo)

### Phase 0 — Foundation & quick wins ✅ 100%
- [x] **0.1** Async rate-limit writes (queue + 250ms debounced flush) — commit `b2f0bd1`
- [x] **0.2** TTL sweep for sticky sessions + penalties — commit `582bd96`
- [x] **0.3** Health checks off main thread — commit `0dbcac7`
- [x] **0.4** 30s chain-order cache — commit `849202a`
- [x] **0.5** Fix priority mode chain break (#337) — commit `c739f4c`
- [x] **0.6** Configurable body limit via `BODY_LIMIT_MB` — commit `a96753d`
- [x] **0.7** Configurable 429 penalty decay via env — commit `17028f0`
- [x] **0.9** Redact context-handoff model keys — commit `5c5197e`
- [x] **0.10** Node engine matrix CI (20 + 22 LTS) — commit `1e2ca4f`

### Phase 1 — Multi-user (in progress)
- [x] **1.1** Organizations schema + `org_id` columns + personal org + auth middleware — commit `ea9f907`
- [x] **1.2** Per-user API tokens (prefix lookup, hashed, revocable) — commit `ad886ad`
- [x] **1.3** Per-org encryption via HKDF from master key — commit `3639abe`
  - **Convention exception:** modifies `lib/crypto.ts` (off-limits by default). Acceptable — required for the architectural shift. Documented here.
- [ ] **1.4** Auth middleware refactor — repo-level org filter — **IN PROGRESS** (WIP on `routes/keys.ts`)
- [ ] **1.5** Per-org rate-limit ledger (shared-upstream-key warning)
- [ ] **1.6** Roles: `owner`, `admin`, `member`, `viewer`
- [ ] **1.7** Email invitation flow (7-day token expiry)
- [ ] **1.8** Audit log (`user_id, org_id, action, before, after`)
- [ ] **1.9** Migration tool: existing single-user → default org owner
- [ ] **1.10** Cross-org leak test suite (every query must filter by org_id)

---

## Phase 0.5 — Upstream Sync System (BLOCKER, ~1 day)

**Why first:** Upstream ships ~10-20 commits/week. Without sync, every fix/feature they ship is friction we either miss or re-implement. This is the highest-leverage thing to build.

See [`2026-07-01-upstream-sync-system.md`](./2026-07-01-upstream-sync-system.md) for full design.

**Deliverables:**
- `.github/workflows/sync-upstream.yml` — weekly scheduled + manual trigger
- `scripts/sync-upstream/filter.mjs` — commit categorizer
- `scripts/sync-upstream/build-sync-pr.mjs` — opens categorized sync PR
- `scripts/sync-upstream/README.md` — operator docs

**Exit:** every Monday morning, a sync PR appears with categorized upstream commits. Safe ones auto-merged after tests pass; risky ones listed for your review.

---

## Phase 1 — Finish Multi-User (~1 week, in progress)

Continue from current WIP.

- [ ] **1.4** Auth middleware repo filter (continue WIP — every query needs `org_id`)
- [ ] **1.5** Per-org rate-limit ledger (extend `services/ratelimit.ts` to be org-scoped)
- [ ] **1.6** Roles + permission gates
- [ ] **1.7** Invite flow (email + token)
- [ ] **1.8** Audit log
- [ ] **1.9** Migration tool
- [ ] **1.10** Cross-org leak test suite

**Exit:** Two real orgs in the DB, isolation verified by automated tests. Existing single-user setup auto-migrates to "personal" org.

---

## Phase 2 — Custom Providers + Model Auto-Discovery (~1 week)

Brings us to api-gateway parity on infra. Without this, the project feels incomplete vs the competition.

- [ ] **2.1** `custom_providers` table (slug, base_url, display_name, keyless, api_format, max_parallel)
- [ ] **2.2** Per-provider rate limit columns on `custom_providers`
- [ ] **2.3** `POST /api/custom-providers` — create with auto-discovery
- [ ] **2.4** `POST /api/custom-providers/:slug/sync-models` — re-discover via `/v1/models`
- [ ] **2.5** Edit any model from dashboard (built-in or custom)
- [ ] **2.6** Archive (not hard-delete) for custom providers + models
- [ ] **2.7** `/v1/models` returns only models with at least one active, healthy key
- [ ] **2.8** Provider-level parallel request gating (in `router.ts`)

**Exit:** Adding a new provider from the dashboard in under 60 seconds, no code changes, no restarts.

---

## Phase 3 — Router Intelligence (~1 week)

Brings us to AnimaRouter parity on routing smarts.

- [ ] **3.1** Dynamic Degradation — severity-weighted penalties (2-min for 429, 15-min for 5xx, 60-min for repeated hard failures, sigmoid degradation)
- [ ] **3.2** Key exhaustion recovery (3 retries → key cycling → 1-RPM recovery mode)
- [ ] **3.3** Reasoning-token fairness (count thinking tokens in tokPerSec)
- [ ] **3.4** Benchmark-driven intelligence scoring
  - Merge Artificial Analysis + SWE-rebench + NIMStats into composite
  - Per-source columns in dashboard, canonical model keys
  - Incremental recomputation
- [ ] **3.5** Strict model pinning (pinned model stays pinned even on error)
- [ ] **3.6** Free-only enforcement on OpenRouter/OpenCode (`:free` suffix required)

**Exit:** Router learns from real traffic. Decisions are explainable per-axis (reliability / speed / intelligence / headroom / rate-limit).

---

## P-Track — Maximize the free token pool (continuous, parallel)

This runs in parallel with all other phases. Goal: be the aggregator with the **largest free-token pool in the world**.

### Provider candidates (priority order)

**TIER 1 — high value, well-documented free tier, ship first**
- [ ] **Together AI** — serverless free models, OpenAI-compat
- [ ] **Fireworks AI** — limited free credits + serverless free models
- [ ] **DeepInfra** — free tier on select models
- [ ] **Vercel AI Gateway** — already requested (#296)
- [ ] **Perplexity Sonar** — small free tier with grounding
- [ ] **Voyage AI** — free embedding tier
- [ ] **Jina AI** — embeddings + reranker free tier
- [ ] **Nomic Atlas** — free embeddings

**TIER 2 — medium value, may need ToS review**
- [ ] **Alibaba DashScope (Qwen)** — free Qwen tier
- [ ] **DeepSeek Platform** — recent free tier
- [ ] **Moonshot Kimi** — K2 preview (verify still free)
- [ ] **aihubmix** — requested (#338)
- [ ] **Friendli.ai** — free tier

**TIER 3 — long tail**
- [ ] Anyscale, Replicate, Modal, AI21, Lepton, Novita, Featherless, Hyperbolic,
      Crusoe, Lambda, NLP Cloud, AI/ML API, GMI, Comfy (image), Stepfun,
      01.AI, Baidu Qianfan

### Per-provider checklist (template)
For each: ToS review → adapter (likely `openai-compat` extension) → catalog seed → free-tier limits documented → tests → docs.

Each provider lands as its own small PR for reviewability.

---

## Phase 4 — Dashboard Polish (~1 week)

Daily-driver UX matters. Stare at this thing every day.

- [ ] **4.1** Command-K palette (jump to any model, key, page, action)
- [ ] **4.2** Mobile responsive (test on iPhone SE viewport)
- [ ] **4.3** Org switcher in header (from Phase 1)
- [ ] **4.4** Live stats on dashboard (token burn rate, p50/p99 latency)
- [ ] **4.5** Toast notifications on async events (model added, key exhausted)
- [ ] **4.6** Live model filter with punctuation normalisation (kimi k2.6 → kimi-k2.6)
- [ ] **4.7** Enabled rows float to top of fallback chain
- [ ] **4.8** Config export/import (api-gateway parity, with passphrase protection)

---

## Phase 5 — SaaS Readiness (~2-3 weeks, after validation)

**Don't start until:** you've used llmhive yourself for 30 days + 5 friends for 30 days. Validate the product before validating the business.

- [ ] **5.1** Real auth — OAuth (Google + GitHub), email verification
- [ ] **5.2** Stripe billing — 3 tiers (Free / Pro / Team)
- [ ] **5.3** Landing page + signup flow
- [ ] **5.4** Per-tenant fair-share quotas (one user can't drain the pool)
- [ ] **5.5** Admin panel (super-admin sees all orgs, can suspend abusers)
- [ ] **5.6** Observability stack (Sentry for errors, PostHog for product analytics)
- [ ] **5.7** Status page (free tier with Better Uptime)
- [ ] **5.8** ToS / Privacy Policy (legally reviewed)

---

## Phase 6 — Differentiating Features (research-heavy)

Once core is solid, the moonshots.

- [ ] **6.1** Anthropic `/v1/messages` compat (bidirectional translation) — picks up Claude Code + SDK
- [ ] **6.2** Semantic cache (embed → cosine ≥ 0.97 → cached response) per-org, configurable TTL
- [ ] **6.3** Eval harness — YAML eval sets, nightly runs, per-model leaderboard
- [ ] **6.4** MCP server wrapper — llmhive itself is an MCP tool
- [ ] **6.5** `auto:race` strategy — speculative parallel calls, return first valid, cancel loser
- [ ] **6.6** Ollama-compatible `/api/generate`
- [ ] **6.7** PII redaction middleware (opt-in)

---

## Execution order

```
SYNC SYSTEM (1d, BLOCKER)
  ↓
Phase 1.4 → 1.10 (multi-user finish, ~1 week)
  ↓
Phase 2 (custom providers, ~1 week)
  ↓
Phase 3 (router intelligence, ~1 week)
  ↓
P-Track (parallel, continuous)
  ↓
Phase 4 (dashboard polish, ~1 week)
  ↓
[Validate 30d personal + 30d friend use]
  ↓
Phase 5 (SaaS, ~2-3 weeks)
  ↓
Phase 6 (moonshots, ongoing)
```

---

## Conventions (inherited, plus)

- **TDD strict** — failing test before any production line
- **Conventional commits** — `type(scope): description`
- **Off-limits** — `lib/crypto.ts` (Phase 1.3 was the documented exception), applied migrations, ToS-sensitive provider auth flows
- **Stage by name** — never `git add .`
- **PR for every commit that changes behavior** — even solo work, you review your own diff
- **Sync commits tagged** — every upstream-merged commit gets a `[sync]` prefix in its message
- **No direct push to main** — feature branches + PRs (this fork has been direct-pushing; let's keep that for solo work, but feature branches for anything >50 lines)

---

## Risk register

| Risk | Mitigation |
|---|---|
| Upstream makes breaking schema changes | Sync system flags it, we review carefully |
| Upstream changes `lib/crypto.ts` | Sync system auto-skips, you merge manually |
| P-Track provider has hidden costs | Live-probe each provider with $0 keys before integration |
| Multi-user refactor breaks existing queries | Phase 1.10 cross-org leak test suite catches |
| Custom provider users hit unintended providers | Default to disabled-on-add, require manual enable |
| Fork drifts from upstream | Weekly sync PR keeps the gap visible |

---

## Open decisions (revisit)

- [ ] Rename project? (still `freellmapi` in `package.json`, Docker image, OpenRouter HTTP-Referer) — recommend rename to `llmhive` after Phase 4 ships
- [ ] License — keep MIT (yes, free)
- [ ] Public roadmap visibility — keep this file as the source of truth
- [ ] Hosted SaaS — only after Phase 5 ships and validates

---

## How to work this plan

1. **Sync system first.** It's a 1-day build that saves weeks of divergence.
2. **Phase 1.4 first.** You're mid-flight, just finish it.
3. **One PR per phase item.** Atomic, reviewable, revertable.
4. **Sync runs Mondays.** Read the PR, merge what's good, skip what isn't.
5. **P-Track is background work.** When you have a free afternoon, pick a Tier 1 provider.

The plan is a living document. Update it as phases complete and priorities shift.