# 2026-07-24 — Streaming + Transport Layer

> Continuation of the post-F7 work. The session before shipped
> UI/scheduler/edge-tts. This session closes the remaining
> streaming and transport gaps.

## Commits (newest first)

| Commit  | Feature | Notes |
|---------|---------|-------|
| a5d28da | MCP HTTP transport (POST /mcp) + Dockerfile ships the CLI | 4 files, 245 lines |
| 3a472b9 | F2 token-arbitrage streaming — round-robin sub-prompt streams merged in order | 2 files, 307 lines |
| e672900 | Anthropic streaming via SSE translator (text + tool_use + reasoning) | 2 files, 364 lines |

## Test totals

- **Before this session**: 923 server tests / 117 files
- **After this session**: 939 server tests / 120 files (+16 tests, +3 files)
- All new tests GREEN; one transient pre-existing flake
  (`body-limit.test.ts` timed out once in the full run, passes in
  isolation — not related to these changes).

## What each feature does

### D. Anthropic streaming (F1 follow-up)

- Replaces the placeholder `throw new Error(...)` in
  `AnthropicCompatProvider.streamChatCompletion` with a real SSE
  translator
- Walks the Anthropic event stream (`message_start` →
  `content_block_start` → `content_block_delta`+ → `content_block_stop`
  → `message_delta` → `message_stop`) and emits OpenAI-shaped
  `chat.completion.chunk` deltas
- Supports three content types:
  - `text_delta` → `delta.content`
  - `input_json_delta` → `delta.tool_calls[].function.arguments`
    (concatenates partial JSON across frames)
  - `thinking_delta` → `delta.reasoning` (forward-compat for
    future Anthropic reasoning content)
- `message_delta.stop_reason` → terminal `finish_reason` (mapped
  to OpenAI's `stop` / `length` / `tool_calls`)
- Each chunk carries a stable per-stream `id` so consumers can
  group chunks by stream
- Usage tokens attached to the terminal chunk when the upstream
  provides them

### E. F2 token-arbitrage streaming

- New `arbitrageChatStream()` function — same round-robin
  semantics as the non-streaming version, but yields
  `ChatCompletionChunk` deltas in order
- Each provider may expose `chatStream(apiKey, messages)` as an
  `AsyncGenerator<ChatCompletionChunk>`. When present, the
  streaming loop uses it directly; when absent, it falls back to
  the non-streaming `chat()` and synthesizes a single-chunk
  stream from the response
- Sub-prompts run in parallel via `Promise.all`; chunks from
  sub-prompt i are drained in full before sub-prompt i+1
  starts, so the user sees per-sub-prompt output in real time,
  just ordered by index rather than byte-arrival
- Stable per-sub-prompt `id` so consumers can split the stream
  by sub-prompt

### F. MCP HTTP transport

- `POST /mcp` accepts JSON-RPC 2.0 (single object or batch array)
  and returns the standard JSON-RPC response envelope
- CORS preflight (OPTIONS) returns the wildcard `Access-Control-
  Allow-Origin: *` (scoped to /mcp only — doesn't clobber the
  dashboard's `http://localhost:5173` policy)
- Notifications (no `id`) return 200 with an empty body per
  JSON-RPC 2.0 + the MCP spec
- `GET /mcp` returns 405 — streamable-HTTP SSE (server-initiated
  notifications + long-lived stream subscriptions) is a
  follow-up; the test suite locks this in
- Content-Type negotiation: only `application/json` accepted
  (the test verifies 415 for other types)
- Malformed JSON-RPC returns 400 with a -32600 error
- Mounted in `app.ts` so it ships with the standard server; no
  extra setup

### G. Dockerfile

- The Dockerfile already existed (commit `1da10bf`) — kept it
  intact, added a single line to copy the `bin/` CLI into the
  runtime image so operators can `docker exec` into the
  container and run `node bin/llmhive.mjs models` / `usage` etc.
- One-liner deploy unchanged:
  `docker run --rm -p 3001:3001 -v llmhive-data:/app/server/data llmhive:latest`

## Migration / schema notes

- No new migrations for this batch (all changes are wire-format
  and middleware; no schema touched)

## Memory lessons captured (agent-level)

- **`vi.stubGlobal('fetch', mock)` intercepts the test's own
  fetches** — see MEMORY.md. The fix is to use
  `mockImplementation` that delegates to the real `fetch` for
  loopback URLs.
- **Per-route CORS middleware clobbers app-level CORS** — when
  adding a new router, scope the wildcard `*` to the router's
  specific paths (`router.options('/mcp', ...)`,
  `router.post('/mcp', (req, res, next) => { res.setHeader(...); next(); })`),
  not via a global `router.use(...)`. Otherwise the app's
  dashboard-aware CORS breaks for unrelated endpoints.

## Still open

- Streamable-HTTP SSE variant of `/mcp` (the GET path; currently
  405). Needed for full MCP spec compliance but not blocking
  any current client.
- RAG v2 cross-encoder re-ranker (overlap-based for now)
- Live free-token calculation (static 723B/day headline)
- Pre-existing flake in `proxy-array-content.test.ts`
