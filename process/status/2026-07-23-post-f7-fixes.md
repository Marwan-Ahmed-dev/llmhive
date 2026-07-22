# 2026-07-23 — Post-F7 Improvements

> Single-session delivery. Three follow-up features the operator asked
> for after the 7-feature rollout: UI for F1.5, benchmark scheduler,
> edge-tts keyless TTS.

## Commits (newest first)

| Commit  | Feature | Notes |
|---------|---------|-------|
| b44a7df | edge-tts keyless TTS fallback | 4 files, 428 lines |
| 196a6dd | benchmark scheduler (6h interval) | 3 files, 243 lines |
| c6c9d8b | UI for F1.5 (apiStyle + path + extra headers) | 6 files, 161 lines |

## Test totals

- **Before this session**: 908 server tests / 114 files
- **After this session**: 923 server tests / 117 files (+15 tests, +3 files)
- All new tests GREEN; full suite re-runs cleanly (one transient
  proxy-test flake on a long-run retry — unrelated, the test depends
  on a real HTTP proxy and times out occasionally).

## What each feature does

### A. UI for F1.5 (`c6c9d8b`)

- When the operator picks "custom" in the platform dropdown, the form
  grows new fields:
  - **API style**: OpenAI-compatible / Anthropic-compatible / Passthrough
  - **Request path**: defaults to `/chat/completions` (OpenAI) or
    `/v1/messages` (Anthropic) — overridable
  - **Extra headers**: key/value editor for auth tokens, vendor IDs, etc.
- i18n strings added to all 5 locales (en, zh-CN, fr, es, pt-BR)
- POST body now sends `baseUrl`, `apiStyle`, `path`, `headers` when
  platform === 'custom'
- The "any API key from any place" feature is now usable end-to-end

### B. Benchmark scheduler (`196a6dd`)

- New `services/benchmark-scheduler.ts` runs the benchmark suite every
  6h against every enabled (platform, model) pair with a configured
  api_key
- First tick fires immediately on server start, so `/v1/leaderboard`
  is populated within seconds (not 6h after boot)
- Concurrency-capped at 2 by default (configurable via
  `maxConcurrent`) so a 36-pair catalog doesn't hammer the upstreams
- Per-target failures are logged but don't kill the whole tick —
  the next 6h tick retries
- Disable with `DISABLE_BENCHMARK_SCHEDULER=1`

### C. edge-tts keyless TTS (`b44a7df`)

- New `services/edge-tts.ts` wraps the public StreamElements TTS
  endpoint (`https://api.streamelements.com/kappa/v2/speech`) — a
  Microsoft "Neural" voice backend exposed over plain HTTP. No key
  required.
- 14 voices available: Brian, Amy, Joanna, Matthew, Ivy, Justin, Kendra,
  Kimberly, Salli, Joey, Nicole, Russell, Emma, Geraint
- 200-character per-request cap (StreamElements rejects longer
  text); `splitForEdgeTts()` packs by sentence boundary, falls back
  to word, then hard-split for pathological cases. Multi-chunk
  responses are concatenated into a single MP3.
- `/v1/audio/speech` now has an `ttsProvider: 'edge-tts'` request
  field. The endpoint:
  - Tries configured OpenAI-compat providers first (existing F4 path)
  - Falls back to edge-tts when no provider is configured OR the
    operator explicitly asked for `ttsProvider: 'edge-tts'`
  - Returns 502 only when both paths fail (or `DISABLE_EDGE_TTS=1`
    is set and no provider is configured)
- Same OpenAI-shaped response body, same MP3 audio bytes
- Pure HTTP, no WebSocket, no `edge-tts` Python dep

## Migration / schema notes

- No new migrations for this batch (no schema changes; benchmark
  uses the V32 `benchmark_results` table; edge-tts is in-memory only;
  UI just changes the request shape the client sends)

## Still open (from the original 11-item list)

- F2 streaming (currently throws on `stream: true` for split prompts)
- Anthropic streaming (TODO in `anthropic-compat.ts`)
- MCP HTTP transport (currently stdio only)
- RAG v2 cross-encoder re-ranker (overlap-based for now)
- MCP Dockerfile
- CLI `add-key` (currently prints a "use the dashboard" message)
- Live free-token calculation (static 723B/day headline)
- Pre-existing flake in `proxy-array-content.test.ts`
