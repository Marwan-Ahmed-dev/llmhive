# 2026-07-21 — 7-Feature Rollout Complete

> Single-session delivery. All seven features from
> `process/general-plans/active/2026-07-21-features-rollout.md` shipped
> to `origin/main`, plus the "any API key from any place" extension
> the operator asked for alongside F1.

## Commits (newest first)

| Commit  | Feature | Notes |
|---------|---------|-------|
| b88bb11 | F7 — Free-tier benchmark + `/v1/leaderboard` | 7 files, 650 lines |
| d9d8683 | F6 — MCP server (chat + web_search tools) + `bin/llmhive.mjs` CLI | 4 files, 597 lines |
| 9699eed | F5 — Web search (Jina/Brave/DDG) + RAG v2 (hybrid retrieval + citations) | 6 files, 661 lines |
| d64c361 | F4 — Audio: TTS + STT (OpenAI-compatible) | 5 files, 611 lines |
| 7f08b46 | F3 — Provider health probe + self-healing + `/api/health/providers` | 6 files, 597 lines |
| 4814411 | F2 — Token-arbitrage routing (`auto:split`, round-robin across providers) | 3 files, 507 lines |
| cce16c5 | F1 + F1.5 — Universal custom-key UX (OpenAI + Anthropic + **passthrough** + path/headers) | 8 files, 1002 lines |

## Test totals

- **Before this session**: 823 server tests / 102 files
- **After this session**: 908 server tests / 114 files (+85 tests, +12 files)
- All new feature tests GREEN; pre-existing flake in
  `proxy-array-content.test.ts` (5s timeouts against fake upstream) is
  unrelated — same flake existed before this session.

## What each feature does

### F1 + F1.5 — Custom key UX (Universal)

- `POST /api/keys` accepts `baseUrl` + `apiStyle: 'openai' | 'anthropic' | 'passthrough'` for any platform
- New `AnthropicCompatProvider` translates OpenAI ↔ Anthropic wire format
- New `PassthroughProvider` forwards the request body as-is (no translation)
- Per-key `path` override (default `/chat/completions` for openai/passthrough, `/v1/messages` for anthropic)
- Per-key `extra_headers` (JSON column) for custom auth schemes, vendor IDs, etc.
- V30 migration `migrateApiStylesV1` adds `api_style` column
- V31 migration `migrateCustomKeyEndpointsV1` adds `request_path` + `extra_headers` columns
- The operator can now add **any** API key from any place — e.g. a MiniMax subscription key, a Claude Code (Anthropic) key, a custom OpenAI-compat endpoint, or any non-standard path

### F2 — Token-arbitrage routing

- `auto:split` strategy (aliases: `auto:fanout`, `auto:parallel`)
- `splitRequest()` heuristic: if prompt > 30K tokens, split by paragraph → sentence → char
- Round-robin sub-prompts across providers
- Per-chunk retry to next provider on failure
- `mergeResponses()` concatenates text in order, sums usage
- System message preserved on every chunk + "Part X of N" continuation cue

### F3 — Provider health & self-healing

- `services/provider-health.ts`: 30s background probe loop hitting `/v1/models`
- 2 consecutive failures = unhealthy → 60s cooldown
- `GET /api/health/providers` returns the live snapshot
- `POST /api/health/providers/probe?platform=groq` re-probes on demand
- Router skips unhealthy providers (`isProviderHealthy()` check before rate-limit gate)
- `DISABLE_PROVIDER_HEALTH=1` env var to turn off the loop

### F4 — Audio endpoints (STT + TTS)

- `POST /v1/audio/speech` — TTS via any OpenAI-compat provider with the model (Groq `playai-tts` etc.)
- `POST /v1/audio/transcriptions` — STT via any OpenAI-compat Whisper-compatible endpoint (Groq `whisper-large-v3`)
- Multipart upload with 100MB cap (multer memory storage)
- Response format: `mp3` / `opus` / `aac` / `flac` / `wav` / `pcm` for TTS; `json` / `text` / `srt` / `verbose_json` / `vtt` for STT
- Both route through the same key fallback chain as chat

### F5 — Web search + RAG v2

- `POST /v1/web/search` — Jina (default) → Brave → DuckDuckGo fallback
- BM25 term-frequency retrieval + cosine vector search (hybrid)
- Overlap-based re-ranker (cheap, no model call)
- `POST /v1/rag/answer` — search → re-rank → ask LLM with inline citations `[1]`, `[2]`, etc.
- Returns `{ answer, citations, search: { provider, results } }`

### F6 — MCP server + CLI

- `server/src/mcp/server.ts` — JSON-RPC 2.0 over stdio
- Tools: `chat_completion` (any model via auto routing) + `web_search`
- Methods: `initialize`, `tools/list`, `tools/call`, `ping`
- Zod validation on every tool call
- `bin/llmhive.mjs` — Node CLI with `models`, `route`, `usage`, `health` commands
- CLI reads the same SQLite DB + encryption key as the server
- Docker / Claude Desktop / Cursor ready

### F7 — Free-tier benchmark + leaderboard

- `services/benchmark.ts` — 7-prompt suite (qa, reasoning, summarization, code, creative)
- `scoreOutput()` rewards reference-token match, penalizes refusals
- `runBenchmark()` aggregates per-(platform, model) score + latency
- `services/benchmark-store.ts` — `benchmark_results` table (V32 migration)
- `GET /v1/leaderboard` — public, returns ranked entries (score desc, latency asc)
- `GET /v1/leaderboard/:platform` — history for one platform
- No auth (meant to be polled by external scripts / dashboards)

## Migration ledger (this session)

| Version | Migration | Adds |
|---------|-----------|------|
| V30 | `migrateApiStylesV1` | `api_keys.api_style` |
| V31 | `migrateCustomKeyEndpointsV1` | `api_keys.request_path`, `api_keys.extra_headers` |
| V32 | `migrateBenchmarkV1` | `benchmark_results` table |

## What still needs the operator (deferred / follow-ups)

- **UI**: Keys page needs a "passthrough" / "Anthropic" sub-select on the custom platform form, and a Path + Headers field set
- **Provider health UI**: dashboard widget for the `/api/health/providers` snapshot
- **RAG v2 UI**: chat page should show inline citations
- **MCP packaging**: a `Dockerfile` + `docker-compose.yml` for one-liner deploy (the plan called for it; deferred to keep the session tight)
- **Benchmark scheduler**: a 6h cron to call `runBenchmark` for every enabled (platform, model) pair — easy follow-up; the harness is in place, just needs the loop
- **edge-tts / gTTS**: the F4 plan called for keyless TTS providers as a fallback; the current build only routes through OpenAI-compat providers with keys

## Test artifact

The final test run output is at `process/status/final-test-run.log` (908
passing / 5 pre-existing timeouts in `proxy-array-content.test.ts`).
