# 2026-07-21 — Features Rollout Plan

> **Goal**: turn llmhive from "the best free-LLM aggregator" into "the
> ultimate token user" — 6 new feature areas + the universal custom-key
> UX. Each feature lands in its own commit, with TDD coverage. Multi-
> session rollout (cron self-reminder set to 0 0 * * *).

## Status tracker

| # | Feature | Priority | Status | Commit |
|---|---------|----------|--------|--------|
| F1 | Custom key UX (any baseUrl + Anthropic adapter) | High | ✅ Done | cce16c5 |
| F1.5 | Passthrough adapter + per-key path/headers ("any API key from any place") | High | ✅ Done | cce16c5 |
| F2 | Token-arbitrage routing (2-5x effective throughput) | High | ✅ Done | 4814411 |
| F3 | Provider health & self-healing | High | ✅ Done | 7f08b46 |
| F4 | Audio endpoints (STT + TTS) | Medium | ✅ Done | d64c361 |
| F5 | Web search + RAG upgrade | Medium | ✅ Done | 9699eed |
| F6 | MCP server + CLI | Medium | ✅ Done | d9d8683 |
| F7 | Free tier score benchmark harness | Low | ✅ Done | b88bb11 |

## F1 — Custom key UX (any baseUrl + Anthropic adapter)

**Problem**: today `custom` keys require a separate `POST /api/keys/custom`
modal. Anthropic-format keys (Claude Code) need a different adapter.

**Implementation**:
- `addKeySchema` accepts `baseUrl` (optional) + `apiStyle`
  (`'openai' | 'anthropic'`, default `'openai'`)
- New `AnthropicCompatProvider` class mirroring `OpenAICompatProvider`
  but calling `/v1/messages` with `x-api-key` header + `anthropic-version`
- Keys page: "Custom" appears inline as a platform option with
  baseUrl + name fields; sub-select "Anthropic" or "OpenAI" style
- The 3-clause change: schema + provider registry + UI

**Test**: keys.test.ts covers the new fields; an Anthropic-style
provider routing test with `vi.mock` on `fetch`.

## F2 — Token-arbitrage routing (THE big one)

**Problem**: 723B tokens/day theoretical is wasted because we route
one request = one provider. Most prompts are <2K tokens, but TPM caps
limit a single provider to ~5B/day practical.

**Implementation**:
- `splitRequest()` heuristic: if the total prompt + expected output
  > 30K tokens, split into N sub-prompts by paragraph/sentence boundary
- Route each sub-prompt to a different provider in round-robin (with
  model-fallback if the preferred model is unavailable)
- Stream-merge the responses in order, deduplicating overlapping tokens
- New strategy: `auto:split` (alongside existing `auto:cheap` /
  `auto:cost`) — opt-in via the same `model` field that picks
  strategies
- Token-bucket ledger per provider; back off when a provider
  reports 429

**Test**: split-merge test (deterministic with vi.mocked providers);
round-robin test (10 sub-prompts → 3 different providers hit).

## F3 — Provider health & self-healing

**Problem**: today when a provider returns 429 or 5xx, the proxy
retries blindly without checking the provider's actual health.

**Implementation**:
- New `services/provider-health.ts`: 30s probe loop hitting each
  provider's `/v1/models` endpoint, records latency + status
- Mark provider `unhealthy` after 2 consecutive failures; back off
  for 60s before retrying
- New endpoint `GET /v1/health` returns the live health snapshot
- Update `sticky-router.ts` to skip unhealthy providers in the
  fallback chain

**Test**: probe test (mock fetch to return 503 twice → provider
marked unhealthy); recovery test (after 60s the provider is retried).

## F4 — Audio endpoints (STT + TTS)

**Problem**: llmhive is text + image. Adding audio makes it a true
multimodal gateway.

**Implementation**:
- `POST /v1/audio/transcriptions` — Whisper-large-v3 on Groq (free),
  Whisper on HF Router, Deepgram-free
- `POST /v1/audio/speech` — edge-tts (no key), gTTS, OpenAI-TTS-1
  via any OpenAI-compat provider
- Files are stored temporarily; results stream back

**Test**: tts round-trip with vi.mock; stt with sample file.

## F5 — Web search + RAG upgrade

**Problem**: RAG today is single-vector cosine; no web search endpoint.

**Implementation**:
- `POST /v1/web/search` — Jina Reader + Brave Search + DuckDuckGo
  fallback
- RAG v2: hybrid BM25+vector + cross-encoder re-ranking; chunk
  metadata (source, position) in citations
- `/v1/rag/answer` returns the answer + inline citations

**Test**: search with mock; hybrid retrieval test (BM25 + vector
both contribute); citation format check.

## F6 — MCP server + CLI

**Problem**: today llmhive is HTTP-only. Claude Desktop / Cursor /
Continue can't use it directly.

**Implementation**:
- `server/src/mcp/server.ts` — Model Context Protocol server
  exposing `chat_completion` and `web_search` as MCP tools
- `bin/llmhive.mjs` — Node CLI: `add-key`, `route <prompt>`,
  `usage`, `models`; reads from the same SQLite DB
- Dockerfile + docker-compose for the one-liner `docker run`
  experience

**Test**: MCP protocol test (initialize → tools/list → tools/call);
CLI integration test (exec `node bin/llmhive.mjs models` against
test DB).

## F7 — Free tier score benchmark harness

**Problem**: freellm.net data is best-effort; the operator needs to
know "is this provider actually working right now, and how does
output quality compare?"

**Implementation**:
- Continuous eval: every 6h, run a 20-prompt suite against every
  enabled provider, score (latency, success rate, output length,
  refusal rate)
- New table `provider_health_snapshots` (provider, latency_p50,
  success_rate, score, taken_at)
- `GET /v1/leaderboard` returns the public-facing summary
- The leaderboard feeds back into the auto-routing: a provider
  with score <0.5 for a model family is downranked

**Test**: leaderboard row insert; ranking algorithm test.

## Implementation order

This is a multi-session rollout. The cron self-reminder fires daily
to keep the work moving. Per-session focus:

- **Session A** (now): F1 + start F2
- **Session B**: Finish F2 + F3
- **Session C**: F4 + F5
- **Session D**: F6
- **Session E**: F7 (continuous-eval infra)

Per-feature checklist (every feature):
- RED test first
- GREEN implementation
- Commit with conventional message
- Push to origin/main
- Update this doc's status row

## File touchpoints (expected)

- `server/src/routes/keys.ts` — F1 schema + addKeySchema
- `server/src/providers/anthropic-compat.ts` — F1 new provider
- `server/src/providers/index.ts` — F1 register
- `client/src/components/keys-page.tsx` — F1 UI
- `server/src/services/token-arbitrage.ts` — F2 new service
- `server/src/services/router.ts` — F2 wire
- `server/src/services/provider-health.ts` — F3 new service
- `server/src/routes/health.ts` — F3 endpoint
- `server/src/routes/audio.ts` — F4 new
- `server/src/services/web-search.ts` — F5 new
- `server/src/services/rag.ts` — F5 upgrade
- `server/src/mcp/server.ts` — F6 new
- `bin/llmhive.mjs` — F6 new
- `server/src/services/benchmark.ts` — F7 new
- `server/src/routes/leaderboard.ts` — F7 new

## Out of scope (intentionally)

- Multi-tenant billing (the SaaS gate already covers tier limits)
- Mobile apps
- Web IDE (already have PlaygroundPage)
- Voice-agent realtime stack (WebRTC etc.) — defer

## Follow-up (post-7-feature)

| # | Item | Status | Commit | Notes |
|---|------|--------|--------|-------|
| L1 | RAG v2 cross-encoder re-ranker (Jina Rerank API) | ✅ Done | 20f43d8 | opt-in via `reRanker: 'cross-encoder'` + `jinaApiKey`; overlap stays default; never throws (falls through to overlap on any failure). Status doc: `process/status/2026-07-29-l1-reranker.md`. |
| K1 | Flake fix in proxy-array-content test | ✅ Done | 1ee46ea | loopback-aware `global.fetch` mock; 18 tests 1.29s (was 8.6s); full suite 47.88s clean. |
| 1.4a | `/v1/models` available flag is org-scoped | ✅ Done | (this session) | Subquery now filters `api_keys` by `k.org_id`; auto's advertised context window no longer inflated by other orgs' keys. Status doc: `process/status/2026-07-29-phase-1-4a-org-scoped-models.md`. |
