# ROADMAP

## Goal

FreeLLMAPI (this llmhive fork) is an OpenAI-compatible proxy that stacks free LLM providers behind one endpoint. Keys stay encrypted, a bandit router fails over when a provider is capped, and a multi-user dashboard operates the proxy. Keep that architecture. Finish the operator-facing surface for APIs that already shipped, then the routing and privacy gaps that are still missing from the code.

## Prioritized backlog

1. **Android/Termux install guide** — the README covers Docker and Node 20+. A Termux install path is still missing.

Held back on purpose: Stripe billing, one-click host templates, CI bundle gates, production config, and any change to `server/src/lib/crypto.ts`.

Note: Docker `Build (linux/amd64|arm64)` and `Sync upstream` checks already fail on `main`; leave CI/deploy config alone.

## Done

- **Upstream `tashfeenahmed/freellmapi` sync (up to `v0.16.80`)** — 130+ provider adapters, keyless defaults, dynamic model discovery, `.env` bulk import/export, Ed25519 catalog sync preserved, Gemini `/v1beta`, `/v1/moderations`, Ollama `/api/generate` + `/api/version`, fallback retry budget & graceful mid-stream closing, degradation mode, keyword routing rules, revocable `/v1/t/:token/*` URL tokens, redacted server logs (`/api/logs`), encrypted backups (`/api/backups`), `/livez` + `/readyz` probes, `node:sqlite` fallback, and 6 new read-only MCP tools.
- **Token-saving & routing upgrades** — fidelity-gated prompt compression pipeline (`/api/compression/*`, `/compression`), exact response cache (`/api/cache/*`), `Idempotency-Key` replay, provider quota header learning (`/api/free-tier`), configurable headroom ramp guardrails (`/api/settings/headroom`), and `auto:race` speculative first-valid-wins strategy.
- **Per-key routing weight & strategies** — `weight`, `monthly_token_budget`, and `group_label` on `api_keys` plus `auto | weighted | least-remaining | round-robin` key selection strategies.
- **TPM/RPM quota forecast** — org-scoped `/api/analytics/quota-forecast` rendered on both Dashboard and Analytics.
- **Web answers & document RAG dashboard (`/rag`)** — UI wired to `/v1/rag/answer`, `/v1/rag/documents`, `/v1/rag/search`, and `/v1/rag/ask`.
- **Arabic RTL & 6-locale parity** — full `ar.json` with automatic `<html dir="rtl" lang="ar">` plus 100% key parity across `en`, `ar`, `zh-CN`, `fr`, `es`, and `pt-BR`.
- **Per-route loading and error states** — `RouteBoundary` and `ErrorBoundary` wrap every dashboard route, with lazy-loaded `/rag`, `/compression`, and `/logs`.
- **Shell component tests** — covered in `client/src/components/__tests__/shell-components.test.tsx`.
- **Opt-in PII redaction** — org setting `GET`/`PUT /api/settings/pii-redaction` (default off). When enabled, emails, phone numbers, national IDs (`###-##-####`), and payment card numbers in prompt text are replaced with `[EMAIL]` / `[PHONE]` / `[ID]` / `[CARD]` before `/v1/chat/completions`, `/v1/responses`, and `/v1/messages` forward to a provider. Multimodal text blocks are rewritten; image blocks are left alone.
- Foundation already in tree: async rate-limit writes, sticky-session TTL, off-thread health checks, scored-chain cache, priority-mode failover, configurable body limit and 429 decay, context-handoff redaction, Node 20 and 22.
- Multi-user already in tree: organizations, hashed API tokens, per-org encryption, org-scoped queries, roles, invitations, audit log, and cross-org leak tests.
- Proxy surfaces already in tree: `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1beta/*`, Ollama chat/generate/tags/version, embeddings, audio, image generation, moderations, MCP JSON-RPC plus SSE, document RAG, web search, and the leaderboard.
- Dashboard already in tree: command palette, keys page with smart key detection and 130+ provider catalog, paid keys, orgs, analytics, playground, RAG, compression, logs/backups, and 404 page.
