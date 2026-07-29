# llmhive — Master Plan (refreshed 2026-07-29)

**Status:** Active
**Owner:** Marwan-Ahmed-dev
**Created:** 2026-07-01 (this revision: 2026-07-29 — plan files had drifted from
reality; this file is now a thin executive summary that points to the
detailed comprehensive roadmap for design and exit criteria)
**Upstream:** https://github.com/tashfeenahmed/freellmapi
**Fork:** https://github.com/Marwan-Ahmed-dev/llmhive

> **Reading order** (start of a session):
> 1. This file — current state + what's left
> 2. `2026-07-12-comprehensive-roadmap.md` — design details for any phase you
>    want to work on
> 3. `process/status/<DATE>-*.md` — most recent session notes for context

---

## 0. Current state (verified 2026-07-29)

**Tests:** 963/963 passing across 124 files. ~2h to full suite, 47s on the hot
loop after cache.

**Features shipped (one-line each):**
- Multi-user (orgs, members, roles, invites, audit, cross-org leak guard)
- Per-org encryption (HKDF, off-limits `lib/crypto.ts` exception documented)
- Universal custom-key UX (OpenAI / Anthropic / passthrough adapter)
- Token-arbitrage routing (auto:split, round-robin)
- Provider health probe + self-healing
- OpenAI `/v1/chat`, OpenAI `/v1/responses`, Anthropic `/v1/messages`
  (streaming + tools), Ollama `/api/chat`
- Audio TTS + STT (with keyless edge-tts fallback)
- Web search + RAG v2 (BM25 + vector hybrid + cross-encoder re-ranker)
- MCP server + HTTP transport + CLI
- Free-tier benchmark harness + 6h scheduler + `/v1/leaderboard`
- 472 enabled free models / 36 platforms / ~723B tokens/day theoretical
- Full dashboard shell (command-K, 5 locales, page-level skeletons, 404)
- Paid Keys / BYOK page + spend tracking + spend caps
- Semantic cache (per-org, cosine ≥ 0.97)
- Parallel request gating (per-provider caps, env-overridable)
- OpenAPI 3.1 spec + `npx create-llmhive init` (DX)
- License-key SaaS gate (Phase 12)

**Quality bars met:**
- 0 cross-org leak (Phase 1.10 regression suite passes)
- 0 silent TS errors in hot path (pre-existing legacy errors remain
  unrelated to new code; all 3 new commits this session were tsc-clean)
- Per-org rate-limit isolation + shared-upstream-key contention reporting
- Auto-context-window is org-scoped (no inflation from other orgs' keys)

---

## 1. Phase 0 — Foundation ✅ COMPLETE
- 0.1 Async rate-limit writes — `b2f0bd1`
- 0.2 TTL sweep for sticky sessions — `582bd96`
- 0.3 Health checks off main thread — `0dbcac7`
- 0.4 30s chain-order cache — `849202a`
- 0.5 Fix priority mode chain break (#337) — `c739f4c`
- 0.6 Configurable body limit via `BODY_LIMIT_MB` — `a96753d`
- 0.7 Configurable 429 penalty decay — `17028f0`
- 0.9 Redact context-handoff model keys — `5c5197e`
- 0.10 Node engine matrix CI (20 + 22 LTS) — `1e2ca4f`

## 2. Phase 1 — Multi-user ✅ COMPLETE
- 1.1 Organizations + auth middleware — `ea9f907`
- 1.2 Per-user API tokens — `ad886ad`
- 1.3 Per-org encryption (HKDF; documented crypto exception) — `3639abe`
- 1.4 Auth middleware repo filter + 1.4a org-scoped /v1/models available
  flag — `6d27b4d`, `c4ec1f0`, `c49eeb3`, `bb8e198` (this session)
- 1.5 Per-org rate-limit ledger + shared-key contention — `741ab42`
- 1.6 Role-based authorization (owner/admin/member/viewer) — `1316be9`
- 1.7 Email invitation flow (7-day tokens, hashed at rest) — `57a9c10`
- 1.8 Audit log + 1.9 single-user → default-org migration — `b49e4d0`
- 1.10 Cross-org leak regression suite — `c9cd87b` (7 endpoints)
- **Phase 1.4a** (this session, 2026-07-29) closed the last "soft"
  misleading-UI gap in /v1/models — see
  `process/status/2026-07-29-phase-1-4a-org-scoped-models.md`

## 3. Phase 2 — Custom Providers ✅ COMPLETE
- 2.1-2.3 Named custom_providers + per-provider rate limits — `f5671c9`
- 2.4 Manual re-discovery endpoint — `40f481e`
- 2.5 Edit catalog models from dashboard — `8215bd6`
- 2.6 Archive (soft-delete) for keys + models — `bb37e89`
- 2.7 `/v1/models` returns only models with an active, healthy, **org-scoped** key
- 2.8 Provider-level parallel request gating — `af559d9`

## 4. Phase 3 — Router Intelligence ✅ COMPLETE
- 3.1 Dynamic Degradation with severity tiers — `8bfc291`
- 3.2 1-RPM recovery probe — `48fb22b` (wired `b003b19`)
- 3.3 Reasoning-token fairness in speed score — `dc25154`
- 3.4 Benchmark-driven intelligence scoring — `ef25b45`
- 3.5 Strict model pinning — `b003b19`
- 3.6 Free-only enforcement on OpenRouter / OpenCode — `f1b8911`

## 5. Phase 4 — Dashboard Polish ✅ COMPLETE
- 4.1 Command-K palette — `bd76f57`
- 4.2 Orgs + CustomProviders pages + toast system — `3aba794`
- 4.3 Live stats indicator — `3a09419`
- Plus: A.2 KeysPage redesign — `ae84dfa`
- Plus: A.4 batch (Status page `c75fce7`, Spending+Onboarding `ee78f09`,
  Saved prompts+API tokens+Embedding visualizer `c143cdc`, Request
  Inspector `ab3128a`)

## 6. Phase 5 — SaaS Readiness 🚧 PARTIAL (gated per original plan)
- 5.x License-key activation + tier-aware limits — `20cad3a` (server
  gate shipped; Stripe + landing page deliberately deferred — see
  `2026-07-12-comprehensive-roadmap.md` §8 for the full SaaS gate)

## 7. Phase 6 — Differentiating Features ✅ COMPLETE
- 6.1 Anthropic `/v1/messages` compat — `a5052d3`
- 6.2 Semantic cache (per-org) — `6de2b68` (wired `bcf2b2b`, `23c049c`)
- 6.3 Eval harness — `3b4bf26` (Phase 9)
- 6.4 MCP server (streamable-HTTP subset) — `d9d8683` + `a5d28da`
  - **Note:** GET /mcp SSE variant NOT YET DONE (post-F7 backlog)
- 6.5 Ollama `/api/chat` compat — `7a27b0c`
- 6.6 PII redaction middleware — NOT DONE (open)
- 6.7 Vision input support with vision-aware routing — `4b2e6f9`

## 8. Phase 7+ (added during execution) ✅ COMPLETE
- Phase 9 — Eval harness — `3b4bf26`
- Phase 10 — Minimal RAG — `0329de3` (followed by F5 in `9699eed`)
- Phase 11 — File extraction — `b0c056a`
- Phase 12 — DX (OpenAPI 3.1 + npx init) + SaaS gate — `4e60712`,
  `20cad3a`

## 9. Post-7-feature follow-ups (this session 2026-07-29)
- F1+F1.5 — Universal custom-key UX — `cce16c5`
- F2 — Token-arbitrage routing — `4814411`
- F3 — Provider health probe — `7f08b46`
- F4 — Audio (TTS+STT) — `d64c361`
- F5 — Web search + RAG v2 — `9699eed`
- F6 — MCP server + CLI — `d9d8683`
- F7 — Free-tier benchmark — `b88bb11`
- F1.5 UI — `c6c9d8b`
- Benchmark scheduler (every 6h) — `196a6dd`
- edge-tts keyless TTS — `b44a7df`
- Anthropic SSE streaming — `e672900`
- F2 streaming (round-robin sub-prompt streams) — `3a472b9`
- MCP HTTP transport + CLI in Docker image — `a5d28da`
- **K1** proxy-array-content flake fix — `1ee46ea` (this session)
- CLI add-key + per-category scores + free-tokens — `00900d2`
- **L1** — Cross-encoder re-ranker (Jina Rerank API) — `20f43d8` (this session)
- **1.4a** — `/v1/models` available flag org-scoped — `bb8e198` (this session)

---

## 10. What's left (concrete backlog)

| # | Item | Why | Effort | Where |
|---|------|-----|--------|-------|
| M-SSE | MCP GET /mcp streamable-HTTP SSE | Last post-F7 item; `d9d8683` deferred | 45 min | `server/src/mcp/http.ts:104` |
| R4 | `createUser` reuses default org (id 1) for first user | Stops every user from creating a fresh "personal" org; current behavior spams the orgs table | 15 min | `server/src/services/auth.ts:34-52` |
| R6 | Per-page loading.tsx / error.tsx in the dashboard | Skeleton states during route transitions | 2-3 h | `client/src/pages/*.tsx` |
| R7 | More client tests (AuthGate, Sidebar, CommandPalette, LiveStats, Toast) | Currently 5 test files covering only key components | 4-6 h | `client/src/components/__tests__/` |
| R10 | CORS test | R10 from the 2026-07-12 roadmap | 15 min | new `server/src/__tests__/cors.test.ts` |
| **RAG UI** | New `/dashboard/rag` page: question input + provider picker + reRanker toggle + Jina key | Complements L1; the backend is shipped, no UI consumes it | 1-2 h | new `client/src/pages/RagPage.tsx` |
| 6.6 | PII redaction middleware (opt-in per org) | Roadmap §6.7; quick win | 1 day | new middleware |
| 6.6.b | C7 `auto:race` (speculative parallel) | Roadmap §4.7; reuses parallel-gate | 2-3 days | `services/router.ts` |

**Gated (do not start):**
- §5 SaaS Stripe + landing — `2026-07-12-comprehensive-roadmap.md` §8
- §F2/F3/F6-F10 — DX polish (one-click deploys, E2E tests, docs site,
  bundle analyzer, Termux guide, GitHub badge) — only after validation

---

## 11. Open decisions (revisit)

- [ ] **Project rename** — `package.json`, Docker image, OpenRouter
      HTTP-Referer still say `freellmapi`. Recommend rename to `llmhive`
      after a clean release window.
- [ ] **License** — keep MIT.
- [ ] **Public roadmap** — this file + the 2026-07-12 detailed plan stay
      as the source of truth.

---

## 12. How to work this plan

1. **Pick from the backlog in §10** — the table is the punchline.
2. **Read the design in `2026-07-12-comprehensive-roadmap.md`** for the
   item you picked — it has the design + exit criteria.
3. **Strict TDD** — failing test first, then production.
4. **One commit per item** — atomic, reviewable, revertable.
5. **Update the plan after shipping** — mark the item done with the
   commit SHA, link the status doc, push.

---

*Previous revision: 2026-07-01. Most recent update: 2026-07-29 (plan
refresh — the previous revision had drifted from reality; this file is
now an executive summary that delegates to the comprehensive roadmap
and the most recent status doc).*
