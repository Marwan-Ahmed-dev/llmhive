# FreeLLMAPI Fork — Master Plan

**Status:** Active
**Owner:** Marwan-Ahmed-dev
**Created:** 2026-06-18
**Upstream:** https://github.com/tashfeenahmed/freellmapi

---

## Vision

Take the upstream single-user free-LLM aggregator and turn it into:

1. A **multi-user / multi-org** platform — shareable with friends, teams, or self-hosted as a small community service.
2. The aggregator with the **largest free token pool in the ecosystem** — wire in every reasonable free provider, not just the upstream's 18.
3. A **better-quality router** — semantic cache, eval-driven model scoring, Anthropic API compat, MCP server.
4. A **redesigned dashboard** that's modern, fast, mobile-friendly, and built around the multi-user model.

Non-goals: paid SaaS resale, frontier-model access, evading provider ToS.

---

## Direction confirmed (2026-06-18)

| | |
|---|---|
| Multi-user / shareable | ✅ Yes — core direction |
| Dashboard | Redesign after Phase 1 lands |
| Focus | Proxy quality + token pool size |
| TDD | Strict — failing test first, every change |
| Touch scope | Only what's needed per feature |
| Upstream sync | Undecided (revisit after Phase 0) |

---

## Codebase snapshot (verified by exploration)

- 18 native provider adapters + custom OpenAI-compat endpoints
- Bandit router (Thompson sampling, 4 strategy presets)
- AES-256-GCM key storage, Ed25519-signed catalog updates
- 48 vitest files (router, providers, rate-limit, tool-call rescue, streaming)
- React 19 + Vite + shadcn dashboard: Keys, Playground, Fallback, Embeddings, Analytics, Premium, Fusion
- **Hard single-user assumption** — no `org_id` anywhere
- Sync SQLite writes on every request (latency floor)

---

## Problems found in upstream code

| # | Issue | File | Severity | Phase |
|---|---|---|---|---|
| P1 | Sync SQLite writes per request → latency floor | `services/ratelimit.ts:49-54` | 🔴 | 0 |
| P2 | Sticky-session & penalty maps never evict → slow leak | `services/router.ts:72-80` | 🟡 | 0 |
| P3 | Health checker blocks event loop ~2s/5min | `services/health.ts` | 🟡 | 0 |
| P4 | Fallback chain rescored per request, no cache | `services/router.ts` | 🟡 | 0 |
| P5 | `express.json({limit:'10mb'})` too generous | `app.ts:58` | 🟡 | 0 |
| P6 | Context-handoff message includes model name in logs | `services/context-handoff.ts` | 🟢 | 0 |
| P7 | 429 penalty decay rate not configurable | `services/router.ts` | 🟢 | 0 |
| P8 | Priority mode aborts chain on non-retryable errors | `services/router.ts` | 🟡 | 0 |

---

## GitHub issues to absorb

| Issue | Title | Phase |
|---|---|---|
| [#267](https://github.com/tashfeenahmed/freellmapi/issues/267), [#292](https://github.com/tashfeenahmed/freellmapi/issues/292) | Multi-user / workspaces | 1 |
| [#337](https://github.com/tashfeenahmed/freellmapi/issues/337) | Priority mode stops chain on non-retryable errors | 0 |
| [#335](https://github.com/tashfeenahmed/freellmapi/issues/335) | Per-model fallback toggle + observability | 2 |
| [#324](https://github.com/tashfeenahmed/freellmapi/issues/324) | Multiple keys per provider + force "auto" per provider | 2 |
| [#287](https://github.com/tashfeenahmed/freellmapi/issues/287) | `/v1/models` returns full catalog + availability | 0 |
| [#293](https://github.com/tashfeenahmed/freellmapi/issues/293) | 13s latency complaint | 0 |
| [#234](https://github.com/tashfeenahmed/freellmapi/issues/234), [#292](https://github.com/tashfeenahmed/freellmapi/issues/292) | Auto-fetch model catalog from providers | 2 |
| [#305](https://github.com/tashfeenahmed/freellmapi/issues/305), [#313](https://github.com/tashfeenahmed/freellmapi/issues/313) | Chronological per-request logging | 2 |
| [#122](https://github.com/tashfeenahmed/freellmapi/issues/122) | `auto:smart` / `auto:fast` per-request strategy | 2 |
| [#296](https://github.com/tashfeenahmed/freellmapi/issues/296) | Vercel AI Gateway as a provider | P-Track |
| [#338](https://github.com/tashfeenahmed/freellmapi/issues/338) | aihubmix.com provider | P-Track |
| [#58](https://github.com/tashfeenahmed/freellmapi/issues/58) | Memory + RAG | 4 |
| [#325](https://github.com/tashfeenahmed/freellmapi/issues/325) | File upload (PDF/CSV/Excel) | 4 |
| [#295](https://github.com/tashfeenahmed/freellmapi/issues/295) | Multi-modal (image, audio, video) | 4 |

---

## Phase 0 — Foundation & quick wins (2-3 days)

Pure refactor + fixes. Behavior preserved. TDD throughout.

- [x] **0.1** Async rate-limit writes (queue + 250ms debounced flush) — fixes P1 ✓ 2026-06-18
- [ ] **0.2** TTL sweep for sticky sessions + penalties — fixes P2
- [ ] **0.3** Move health checks off main loop — fixes P3
- [ ] **0.4** Cache scored chain 30s per `(strategy, vision, embedding-family)` — fixes P4, [#293](https://github.com/tashfeenahmed/freellmapi/issues/293)
- [ ] **0.5** Fix priority-mode chain break — fixes P8, [#337](https://github.com/tashfeenahmed/freellmapi/issues/337)
- [ ] **0.6** Tighten `express.json` limit to 1MB, env-configurable — fixes P5
- [ ] **0.7** `/v1/models` returns full catalog with `available` field — [#287](https://github.com/tashfeenahmed/freellmapi/issues/287)
- [ ] **0.8** Configurable 429 penalty decay + structured routing logs — fixes P7
- [ ] **0.9** Redact context-handoff details from logs — fixes P6
- [ ] **0.10** Update Node engine matrix in CI

**Exit:** all upstream tests still pass + new tests for each fix. Commit + push.

---

## Phase 1 — Multi-user / multi-tenant (~2 weeks)

The big architectural shift. Single-user mode must continue to work via a default "personal" org.

- [ ] **1.1** Schema migration — `organizations`, `org_members(user_id, org_id, role)`, add `org_id` to `provider_keys`, `requests`, `fallback_chains`, `settings`, `custom_models`, `embedding_families`
- [ ] **1.2** Per-user API tokens (`fla_<scope>_<hex>`), hashed at rest, org-scoped, revocable
- [ ] **1.3** Per-org encryption via HKDF from master `ENCRYPTION_KEY`
- [ ] **1.4** Auth middleware refactor — resolve `(user, org, role)` per request; repository layer with mandatory `org_id` param
- [ ] **1.5** Org-scoped rate-limit keys + shared-upstream-key warning
- [ ] **1.6** Roles: `owner`, `admin`, `member`, `viewer`
- [ ] **1.7** Email invitation flow (7-day token expiry)
- [ ] **1.8** Audit log (`user_id, org_id, action, before, after`)
- [ ] **1.9** Migration tool: existing single-user → default org owner
- [ ] **1.10** Cross-org leak test suite (every query must filter by org_id)

**Exit:** two orgs, isolation verified end-to-end. Commit + push.

---

## Phase 2 — Routing & observability (1 week)

- [ ] **2.1** Per-request strategy: `auto:smart`, `auto:fast`, `auto:cheap`, `auto:reliable` — [#122](https://github.com/tashfeenahmed/freellmapi/issues/122)
- [ ] **2.2** Per-model `fallback: false` toggle — [#335](https://github.com/tashfeenahmed/freellmapi/issues/335)
- [ ] **2.3** Multiple keys per provider, round-robin or quota-aware — [#324](https://github.com/tashfeenahmed/freellmapi/issues/324)
- [ ] **2.4** Chronological request log endpoint + UI — [#305](https://github.com/tashfeenahmed/freellmapi/issues/305), [#313](https://github.com/tashfeenahmed/freellmapi/issues/313)
- [ ] **2.5** Auto-fetch model lists from `/models` endpoints (Groq, OpenRouter, Cerebras, Mistral, OVH, Cohere) — [#234](https://github.com/tashfeenahmed/freellmapi/issues/234), [#292](https://github.com/tashfeenahmed/freellmapi/issues/292)
- [ ] **2.6** Prometheus `/metrics` + Grafana dashboard JSON

---

## Phase 3 — Differentiating features (~2 weeks)

- [ ] **3.1** Anthropic-compatible `/v1/messages` (bidirectional translation) — picks up Claude SDK + Claude Code
- [ ] **3.2** Semantic cache (embed → cosine ≥ 0.97 → return cached) per-org, configurable TTL
- [ ] **3.3** Eval harness — YAML eval sets, nightly runs, per-model leaderboard in dashboard
- [ ] **3.4** MCP server wrapper — the proxy itself is an MCP tool
- [ ] **3.5** Ollama-compatible `/api/generate`
- [ ] **3.6** PII redaction middleware (opt-in)
- [ ] **3.7** `auto:race` strategy — speculative parallel calls, return first valid, cancel loser

---

## P-Track — Maximize the free token pool (parallel, ongoing)

This is your top priority addition. Run in parallel with Phase 0/1/2 as a continuous integration track. Goal: be the aggregator with **the largest free-token pool in the world**.

### Approach
1. Maintain `process/general-plans/active/provider-pool.md` — living checklist of every provider candidate.
2. For each: ToS check → adapter (or extend `openai-compat`) → catalog entry → free-tier limits documented → tests.
3. Each provider lands as its own small PR for reviewability.
4. Auto-fetch their `/models` where possible (Phase 2.5 helps).

### Provider candidates to evaluate
*Free or has a meaningful free tier. ToS reviewed per integration. Some may be rejected — list is for triage, not commitment.*

**Already integrated upstream (verify + extend models):**
Google Gemini, Groq, Cerebras, NVIDIA NIM, Mistral, OpenRouter, GitHub Models, Cohere, Cloudflare Workers AI, Zhipu (Z.ai), HuggingFace Router, Ollama Cloud, Kilo, Pollinations, LLM7, OpenCode Zen, OVH AI Endpoints, Agnes AI, Reka.

**New free / free-tier candidates to add:**
- **SambaNova Cloud** — fast Llama 4 free tier
- **Together AI** — free serverless models (small)
- **Fireworks AI** — limited free credits + serverless free models
- **DeepInfra** — free tier on select models
- **Perplexity Sonar** — free API tier (rate-limited)
- **DeepSeek Platform** — free tier (recent)
- **MoonshotAI Kimi** — Kimi K2 free preview
- **Alibaba DashScope (Qwen)** — free tier for Qwen models
- **Baidu Qianfan** — Ernie free tier
- **MiniMax** — abab free tier
- **01.AI Yi** — free tier
- **Stepfun** — free tier
- **Anyscale Endpoints** — free credits at signup
- **Replicate** — free credits monthly
- **AI21 Labs (Jamba)** — free tier
- **Lepton AI** — free tier
- **Recraft / RecraftAI** — image gen free tier
- **Stability AI** — limited free image gen
- **fal.ai** — free tier for fast inference
- **Modal Labs** — free credits, run any HF model
- **Vercel AI Gateway** — [#296](https://github.com/tashfeenahmed/freellmapi/issues/296)
- **aihubmix.com** — [#338](https://github.com/tashfeenahmed/freellmapi/issues/338)
- **Friendli.ai** — free tier
- **Novita AI** — free credits
- **Featherless.ai** — free tier
- **InferenceNet** — free tier
- **DeepBricks** — free tier
- **Glama** — free tier
- **AwanLLM** — free tier
- **Hyperbolic** — free credits
- **Crusoe Cloud** — free credits
- **Lambda Labs (inference API)** — free credits
- **NLP Cloud** — free tier
- **Aimlapi** — free tier
- **CometAPI** — free tier
- **Chutes.ai** — free tier
- **Targon** — free tier
- **GMI Cloud** — free credits
- **Burn Cloud** — free tier
- **AI/ML API** — free tier
- **Codestral via Mistral** — verify already covered
- **Voyage AI** — free embedding tier
- **Jina AI Embeddings** — free tier
- **Nomic Atlas embeddings** — free tier
- **Local fallback:** Ollama (local), LM Studio, vLLM via custom endpoint

**Image / audio / video (Phase 4 prep):**
- Pollinations (already there, extend) — image
- HuggingFace Inference API — image gen free
- Cloudflare AI Whisper / Deepgram free tier — audio
- ElevenLabs free tier — audio
- Replicate free tier — image / video
- fal.ai free tier — image / video

### Per-provider checklist (template)
For each new provider integration:
- [ ] ToS review — automated proxying allowed? rate-pooling allowed?
- [ ] Adapter (likely extend `openai-compat.ts`, otherwise dedicated)
- [ ] Catalog seed (model IDs, context window, vision/tools/streaming flags, free-tier limits)
- [ ] Auth flow (API key, OAuth, anonymous)
- [ ] Rate-limit signal mapping (RPM/RPD/TPM/TPD where known)
- [ ] Streaming SSE format compatibility
- [ ] Tool-call format compatibility
- [ ] Tests: happy path, 429 handling, malformed response
- [ ] Documentation entry

---

## Phase 4 — Big bets (research-heavy)

- [ ] **4.1** Conversational memory + RAG — per-org vector store (sqlite-vss), opt-in `memory: true`, [#58](https://github.com/tashfeenahmed/freellmapi/issues/58), draws from PR [#222](https://github.com/tashfeenahmed/freellmapi/pull/222)
- [ ] **4.2** File upload → chunk → embed → context injection — [#325](https://github.com/tashfeenahmed/freellmapi/issues/325)
- [ ] **4.3** Image/audio/video providers — [#295](https://github.com/tashfeenahmed/freellmapi/issues/295), reuse PR [#328](https://github.com/tashfeenahmed/freellmapi/pull/328)
- [ ] **4.4** Dashboard redesign — sidebar nav, command-K palette, org switcher, command-line aesthetic, mobile-first

---

## Phase 5 — DX & distribution

- [ ] Railway / Fly.io / Render one-click templates
- [ ] `npx freellmapi init`
- [ ] Cloudflare Workers / Deno Deploy edge build
- [ ] Real docs site (current `docs/` is install page only)
- [ ] Android/Termux install guide — [#308](https://github.com/tashfeenahmed/freellmapi/issues/308)

---

## Execution order

```
Phase 0 → commit → push → Phase 1 → commit → push → P-Track + Phase 2 (parallel)
  → commit → push → Phase 3 → Phase 4 dashboard → Phase 4 RAG/files
```

P-Track runs continuously in parallel — every new provider integration is its own small commit.

After each numbered phase: commit → push → mark phase done in this file.

---

## Conventions for this fork

- **TDD strict.** Failing test before any production line.
- **Conventional commits.** `feat(router): cache scored chain by strategy`
- **Touch scope minimal.** Don't refactor unrelated code in the same PR.
- **Off-limits without ask:** `lib/crypto.ts`, anything in `db/migrations/` already applied upstream, ToS-sensitive provider auth flows.
- **No `git add .`** — always stage by name.
- **Every provider integration documents its free-tier limits** in code + catalog.

---

## Open decisions (revisit later)

- [ ] Upstream sync cadence (rebase vs. cherry-pick vs. hard-fork)
- [ ] Rename project? (current `freellmapi` may conflict with upstream identity)
- [ ] License — keep MIT (likely yes)
- [ ] Public roadmap visibility (this file as a GitHub Project board?)
