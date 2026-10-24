# ROADMAP

## Goal

FreeLLMAPI (this llmhive fork) is an OpenAI-compatible proxy that stacks free LLM providers behind one endpoint. Keys stay encrypted, a bandit router fails over when a provider is capped, and a multi-user dashboard operates the proxy. Keep that architecture. Finish the operator-facing surface for APIs that already shipped, then the routing and privacy gaps that are still missing from the code.

## Prioritized backlog

1. **Web answers dashboard** — `POST /v1/rag/answer` is shipped; operators still need a `/rag` page (search provider, re-ranker, citations). Open as PR #2 (`cursor/rag-dashboard-page-44be`); do not duplicate.
2. **Opt-in PII redaction** — chat, responses, and Anthropic requests are forwarded as written. Add an org-level switch that redacts common PII before a prompt leaves the proxy. Open as PR #3 (`cursor/pii-redaction-middleware-c172`); do not duplicate.
3. **Per-key routing weight** — `api_keys` has no weight, so the router cannot prefer one key for a provider over another.
4. **TPM/RPM forecast** — request analytics are stored, and nothing estimates when a key will hit its cap.
5. **Per-route loading and error states** — dashboard pages have no route-level skeleton or error boundary, so a failed query looks like an empty page.
6. **Shell component tests** — client tests cover the keys widgets. AuthGate, Sidebar, CommandPalette, LiveStats, and Toast still have none.
7. **Android/Termux install guide** — the README covers Docker and Node 20+. A Termux install path is still missing.

Held back on purpose: Stripe billing, one-click host templates, CI bundle gates, production config, and any change to `server/src/lib/crypto.ts`.

Note: Docker `Build (linux/amd64|arm64)` and `Sync upstream` checks already fail on `main`; leave CI/deploy config alone.

## Done

- **`auto:race` strategy** — `model: "auto:race"` (aliases `auto:speculative`, `auto:first`) races a small diverse set of healthy models through the parallel gate and returns the first valid completion (text or tool calls). Losers are aborted so they do not run out their timeouts; token usage is recorded only when a call actually produced it. Listed in `GET /v1/models`. Streaming replays the winner, including tool calls and the real finish_reason. The race forwards the normalized prompt (redacted when org PII redaction is on) and skips context handoff, sticky routing, and the semantic cache.
- Foundation already in tree: async rate-limit writes, sticky-session TTL, off-thread health checks, scored-chain cache, priority-mode failover, configurable body limit and 429 decay, context-handoff redaction, Node 20 and 22.
- Multi-user already in tree: organizations, hashed API tokens, per-org encryption, org-scoped queries, roles, invitations, audit log, and cross-org leak tests.
- Proxy surfaces already in tree: `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, Ollama chat, embeddings, audio, image generation, MCP JSON-RPC plus SSE, document RAG, web search, and the leaderboard.
- Dashboard already in tree: command palette, keys page with smart key detection, paid keys, orgs, analytics, playground, 404 page, CORS coverage, and reuse of the default org for the first user.
