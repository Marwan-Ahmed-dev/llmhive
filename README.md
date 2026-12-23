<div align="center">

# llmhive

**One OpenAI-compatible endpoint. 147 provider adapters. 467 pre-seeded models. Built-in compression, caching, racing, RAG, multi-org security & Arabic RTL.**

Aggregate free-tier and custom LLM providers behind a single unified endpoint — with fidelity-gated prompt compression, exact + semantic caching, `auto:race` speculative racing, `auto:split` token arbitrage, per-key weights, multi-org HKDF encryption, and a full Arabic/English dashboard. Originally forked from [`tashfeenahmed/freellmapi`](https://github.com/tashfeenahmed/freellmapi) and synced up to **`v0.16.80`**.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)
[![Node](https://img.shields.io/badge/Node-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Est. Tokens](https://img.shields.io/badge/est.%20tokens-~25B%2B%2Fmonth-7c3aed)](#estimated-free-tier-token-capacity)
[![Tests](https://img.shields.io/badge/tests-1%2C172%20passing-0d9488)](#contributing)
[![Locales](https://img.shields.io/badge/i18n-6%20locales%20%2B%20Arabic%20RTL-0ea5e9)](#screenshots)

![llmhive Dashboard](repo-assets/dashboard.png)

</div>

---

## Contents

- [Why llmhive](#why-llmhive)
- [Estimated free-tier token capacity](#estimated-free-tier-token-capacity)
- [Supported providers](#supported-providers)
- [Features](#features)
- [Not yet supported](#not-yet-supported)
- [Quick start](#quick-start)
- [Docker & cloud deployment](#docker)
- [Free cloud hosting (2026)](#free-cloud-hosting-2026)
- [Automatic update notifications](#automatic-update-notifications)
- [Desktop app](#desktop-app)
- [Live catalog (Ed25519-signed)](#live-catalog)
- [Using the API](#using-the-api)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Context Handoff](#context-handoff)
- [Limitations](#limitations)
- [Contributing](#contributing)
- [Terms of Service review](#terms-of-service-review)
- [Disclaimer](#disclaimer)

## Why llmhive

Every major AI provider offers a free tier or trial quota — a few million tokens a month, a few thousand requests a day. Stacking them manually means dozens of SDKs, mismatched schemas, inconsistent rate limits, and wasted prompt tokens.

**llmhive** collapses that into one self-hosted, multi-org gateway:
- **147 registered provider adapters** across 7 categories (including **12 keyless** anonymous providers that work immediately).
- **467 enabled / 478 total pre-seeded models** with live Ed25519-signed catalog sync and per-key dynamic model discovery.
- **More effective tokens from every quota** via fidelity-gated prompt compression, exact + semantic response caching, `Idempotency-Key` replay, `auto:split` token arbitrage, and quota-header headroom routing.
- **Full operator dashboard** with RAG & web answers, compression/cache controls, redacted server logs, encrypted backups, revocable URL tokens, and **Arabic RTL** alongside 5 other locales.

## Estimated free-tier token capacity

Measured directly from the pre-seeded catalog (**467 enabled models** across **147 registered provider adapters**) using `min(rpm × tokensPerReq × 1440, rpd × tokensPerReq, tpd) × 30`:

| Assumption | Daily estimate | Monthly estimate | Notes |
| --- | --- | --- | --- |
| **Conservative** (`60 tok/req`, matches `GET /api/analytics/free-tokens`) | **~835M tokens/day** | **~25.05B tokens/month** | Exact sum: `835,132,720 / day`, `25,053,981,600 / mo` |
| **Typical chat** (`500 tok/req`) | **~6.81B tokens/day** | **~204.33B tokens/month** | Realistic midpoint for short–medium prompts & replies |
| **Documented budget labels only** (`monthly_token_budget`, 136/467 models set) | — | **~1.96B tokens/month** | Only counts models with explicit vendor monthly token strings |

Top contributors (conservative `60 tok/req`, 30-day total):

| Platform | Est. tokens / month |
| --- | --- |
| `nvidia` | ~12,545.3M |
| `cloudflare` | ~2,255.0M |
| `llm7` | ~1,503.4M |
| `aion-labs` | ~933.1M |
| `xai` | ~777.6M |
| `dashscope` | ~777.6M |
| `zhipu` | ~682.1M |
| `ollama` | ~466.6M |
| `agnes` | ~388.8M |
| `google` | ~314.8M |
| `github` | ~311.2M |
| `siliconflow` | ~311.0M |

> Real usable capacity depends on which provider keys you connect, per-account rate limits, and daily UTC resets. Prompt compression, exact + semantic caching, and `Idempotency-Key` replay stretch that allowance further. Inspect live numbers anytime via **`GET /api/free-tier`** and **`GET /api/analytics/free-tokens`**.

## Supported providers

llmhive ships **147 registered provider adapters** (29 chat, 84 gateways, 8 keyless, 10 audio, 8 search, 5 decision, 3 embeddings) plus **universal custom providers** (OpenAI-compatible, Anthropic-compatible, or raw passthrough with custom request paths and headers).

Highlights:

| Category | Representative providers |
| --- | --- |
| **Chat Labs** | Google AI Studio (Gemini), Groq, Cerebras, Mistral, Cohere, Cloudflare Workers AI, Z.ai (Zhipu), NVIDIA NIM, Ollama Cloud, GitHub Models, DeepSeek, DashScope, Moonshot CN, xAI, AI21, SambaNova, Reka, Perplexity Sonar, ModelScope |
| **Keyless (no API key needed)** | Kilo Gateway, Pollinations, OVH AI Endpoints, AI Horde, Parallel, Keenable, HF Spaces, STT AI, Halx, AI Sense, ClassifierDev, Tanod *(12 keyless platforms total)* |
| **Multi-Model Gateways** | OpenRouter, HuggingFace Router, OpenCode Zen, Puter, Meldport, 60db, Together, Fireworks, DeepInfra, Vercel AI Gateway, Novita, Hyperbolic, AwanLLM, Glama, Targon, Featherless, CometAPI, Burn Cloud, DeepBricks, AI/ML API, Requesty, Routeway, Chutes, Nebius, SiliconFlow, and 59+ more |
| **Embeddings / Audio / Search** | Voyage AI, Jina AI, Nomic Atlas, Whisper STT, keyless `edge-tts`, Jina/Brave/DuckDuckGo web search |
| **Custom (BYO endpoint)** | Any OpenAI-compat, Anthropic-compat, or passthrough endpoint (llama.cpp, LM Studio, vLLM, local Ollama, internal gateways) |

Use **`GET /api/keys/platforms`** (or the **Keys** page catalog browser) to search all 147 platforms, one-click enable keyless defaults (**`POST /api/keys/enable-keyless`**), bulk import/export `.env` or `JSON` (**`POST /api/keys/import-env`**, **`GET /api/keys/export`**), and discover upstream models per key (**`POST /api/keys/:id/discover-models`**).

## Features

### Multi-protocol proxy
- **OpenAI-compatible** — `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/embeddings`, `POST /v1/moderations`, `POST /v1/images/generations`, `POST /v1/audio/{speech,transcriptions}`, and `GET /v1/models` (org-scoped `available` flag). Supports `response_format`, `seed`, `stop`, `presence_penalty`, `frequency_penalty`, `reasoning_effort`, streaming SSE, tools, and vision.
- **Anthropic Messages** — `POST /v1/messages` with streaming SSE translation (`text`, `tool_use`, `thinking`) and `fusion` support.
- **Gemini `v1beta`** — `GET /v1beta/models`, `:generateContent`, `:streamGenerateContent` (SSE or JSON array), and `:countTokens` accepting `Bearer`, `x-goog-api-key`, or `?key=` auth.
- **Ollama-compatible** — `POST /api/chat`, `POST /api/generate` (JSON + NDJSON), `GET /api/tags`, and `GET /api/version`.
- **MCP server + CLI** — `POST /mcp` JSON-RPC + SSE exposing `chat_completion`, `web_search`, and 6 read-only ops tools (`list_models`, `provider_health`, `free_tier_status`, `quota_forecast`, `compression_stats`, `routing_strategy`), plus `bin/llmhive.mjs`.

### Token-saving pipeline
- **Fidelity-gated prompt compression** — 5 toggleable engines (`whitespace-normalizer`, `message-dedup`, `json-compactor`, `tool-output-trimmer`, `boilerplate-stripper`) guarded by minimum fidelity and savings thresholds, with live preview (`/compression`, `/api/compression/{stats,preview}`, `X-Compression-Mode`, `X-Tokens-Saved`).
- **Exact + semantic response caching** — exact response cache (`/api/cache/*`, `X-Cache: HIT`) plus per-org semantic cache (`cosine ≥ 0.97`). Respects `Cache-Control: no-cache` / `no-store` / `X-No-Cache: 1`.
- **Idempotency replay** — non-streaming `Idempotency-Key` deduplication prevents duplicate upstream calls and returns `409` on payload conflict.
- **Token arbitrage (`auto:split`)** — splits oversized prompts (>30K tokens) across multiple providers round-robin and merges streaming chunks in index order.
- **Quota header learning & forecast** — captures provider quota headers globally into `provider_quota_observations`, surfaces monthly/daily capacity (`/api/free-tier`), and computes org-scoped burn-rate alerts (`/api/analytics/quota-forecast`).

### Routing & resilience
- **Routing strategies** — `auto` (balanced), `auto:smart`, `auto:fast`, `auto:reliable`, `auto:cheap`, `auto:race` (speculative parallel first-valid-wins that cancels slower peers), `auto:split`, `fusion` (multi-model panel + judge synthesis), and manual drag-to-order fallback chain.
- **Per-key weights & strategies** — `weight`, `monthly_token_budget`, and `group_label` per key with `auto | weighted | least-remaining | round-robin` key selection.
- **Headroom guardrails & degradation mode** — configurable ramp/floor throttling (`/api/settings/headroom`), fallback retry budgets, graceful mid-stream closing, `402`/`404` benching streaks, and automatic degradation fallback when healthy provider ratio drops.
- **Keyword routing rules** — route prompts matching literal or regex rules directly to named profiles (`/api/profiles/:id/rules`).
- **Sticky sessions & context handoff** — keeps multi-turn threads on one model for 30 minutes and optionally injects compact handoff context on failover.

### Security, multi-org & operations
- **Multi-user / multi-org isolation** — organizations, roles (`owner`/`admin`/`member`/`viewer`), email invitations, hashed API tokens, audit log, and cross-org leak regression tests.
- **HKDF per-org encryption** — API keys are encrypted at rest with AES-256-GCM and org-derived keys (`server/src/lib/crypto.ts`).
- **Opt-in PII redaction** — masks emails, phone numbers, national IDs, and payment cards before forwarding upstream (`GET`/`PUT /api/settings/pii-redaction`).
- **Revocable URL tokens** — mint scoped `/v1/t/:token/*` proxy URLs for clients that cannot set custom headers (`/api/url-tokens`).
- **Redacted server logs & encrypted backups** — secret-redacted log viewer (`/api/logs`) and org-scoped encrypted backup/restore envelopes (`/api/backups`, owner/admin RBAC).
- **Observability & storage** — OpenAPI 3.1 (`GET /openapi.json` — **48 paths**, `GET /docs`), Prometheus `GET /metrics`, probes (`GET /livez`, `GET /readyz`, `GET /api/ping`), Request Inspector, free-tier benchmark & `/v1/leaderboard`, and automatic `node:sqlite` fallback (`USE_NODE_SQLITE=1`).

### RAG, evals & dashboard
- **RAG v2 & web answers** — `/v1/rag/{documents,search,ask,answer}` with hybrid BM25 + cosine search, Jina/Brave/DuckDuckGo fallback, optional Jina cross-encoder re-ranker, and inline numbered citations — all operable from `/rag`.
- **Eval harness** — batch eval runs (`/v1/eval/runs`) and 6-hour benchmark scheduler.
- **Modern React + Vite dashboard** — lazy-loaded `/rag`, `/compression`, and `/logs` routes, command palette (`⌘K`), per-route error boundaries, dark/light themes, **Arabic RTL (`dir="rtl"`)**, and 100% key parity (`573` keys) across `en`, `ar`, `zh-CN`, `fr`, `es`, and `pt-BR`.

## Not yet supported

- **Legacy completions** (`/v1/completions`) — use chat, responses, Anthropic messages, Gemini `v1beta`, or Ollama endpoints instead.
- **`n > 1`** (multiple completions per request).

## Quick start

### One-command download & update (recommended)

**Linux / macOS / WSL** (auto-picks Node.js 20+ or Docker Compose, generates `.env` + `ENCRYPTION_KEY`, and preserves them when re-run to update):

```bash
curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash
# Or install/update and start immediately:
curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash -s -- --start
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.ps1 | iex
# Or install/update and start immediately:
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.ps1))) -Start
```

> Re-run the exact same command anytime to pull the latest code and rebuild without losing your `.env` or SQLite database. Legacy `docs/install.sh` links also forward here.

### Local development

**Prerequisites:** Node.js 20+ (Node 22 recommended), npm.

```bash
git clone https://github.com/Marwan-Ahmed-dev/llmhive.git
cd llmhive
npm install
cp .env.example .env
ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
npm run dev          # server :3001, dashboard :5173, www docs site
```

Open `http://localhost:5173`, create your owner account, enable keyless providers or add keys on **Keys**, and copy your unified API key (`freellmapi-…`).

> **Reaching the dev UI from your LAN?** Use `npm run dev:lan` so Vite binds `--host`.

### Production build without Docker

```bash
npm run build
node server/dist/index.js     # API + built dashboard served on :3001
```

Request analytics are retained for 90 days or 100,000 request rows by default (`REQUEST_ANALYTICS_RETENTION_DAYS=0` or `REQUEST_ANALYTICS_MAX_ROWS=0` to disable).

## Docker

`docker-compose.yml` runs the server and built dashboard on port `3001` with SQLite persisted at `/app/server/data`:

```bash
git clone https://github.com/Marwan-Ahmed-dev/llmhive.git
cd llmhive
ENCRYPTION_KEY="$(openssl rand -hex 32)"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" > .env
docker compose up -d
docker compose logs -f
```

By default the container binds `127.0.0.1`. On a trusted LAN, pass `HOST_BIND=0.0.0.0 docker compose up -d`. More Docker recipes live in [docker/README.md](./docker/README.md).

## Free cloud hosting (2026)

llmhive idles at **~40 MB RAM** and needs a **persistent disk** for its SQLite database (`/app/server/data/freeapi.db`). Current free options verified in December 2026:

| Host | Free tier | Card? | Persistent disk? | 24/7? | Notes |
| --- | --- | --- | --- | --- | --- |
| **Oracle Cloud Always Free** | Arm Ampere A1 (up to 4 OCPU / 24 GB RAM), 200 GB storage | Yes (verify) | ✅ Yes | ✅ Yes | Best genuinely free 24/7 forever option (watch regional capacity & idle reclamation) |
| **Google Cloud `e2-micro`** | 2 shared vCPU / 1 GB RAM, 30 GB disk (`us-west1`/`us-central1`/`us-east1`) | Yes (verify) | ✅ Yes | ✅ Yes | Always-on free VM inside Always Free quota |
| **Fly.io Free plan** | `$1` (7d) no card / **`$5/mo` usage credit w/ card** | Optional | ✅ 1 GB volume fits | ✅ Yes | Updated Nov 2026; `shared-cpu-1x` 256 MB (~`$2.19/mo`) + volume stays free |
| **Railway free** | `$5` trial / `$1–$5/mo` credit | Varies | ✅ Paid volume | ⚠️ Credit-limited | Easiest UI; check current trial terms |
| **Render free** | 750 hrs/mo, 512 MB RAM | No | ❌ Ephemeral | ❌ Sleeps after 15m | Cold starts 30–60s; SQLite wiped on redeploy/restart (testing only) |
| **Koyeb free** | 1× 512 MB RAM, 2 GB SSD | Varies | ❌ No volumes | ❌ Sleeps after 1h | Stateless tests only |
| **Android (Termux) / Raspberry Pi** | `$0` on your own hardware + Cloudflare Tunnel | No | ✅ Local | ✅ Yes | Best zero-card 24/7 setup |

> Hugging Face Docker/Gradio Spaces require a paid plan as of December 2026.

Full templates and step-by-step walkthroughs live in **[deploy/README.md](./deploy/README.md)**.

**On a phone or tablet?** [docs/termux.md](docs/termux.md) covers running llmhive natively on Android via Termux (no Docker on Android, the `better-sqlite3` native-module workaround, `/sdcard` warning, and battery/phantom-process settings).

## Automatic update notifications

When logged into the dashboard, llmhive calls **`GET /api/updates/check`** (cached in memory for 6 hours, offline-safe) against GitHub Releases (with automatic fallback to `/tags` when no release is published yet).

- When a newer semver version is released, an RTL-safe banner appears at the top of the dashboard with the release link, a one-click copy button for the update command, and a persistent **Dismiss** button (re-appears automatically when an even newer version ships).
- Set `DISABLE_UPDATE_CHECK=1` to disable outbound version checks completely.
- Override the checked repository with `UPDATE_CHECK_REPO=<owner/repo>` (default `Marwan-Ahmed-dev/llmhive`), or force a fresh lookup via `GET /api/updates/check?force=1`.

## Desktop app

A native menu-bar app lives in [`desktop/`](./desktop) with a local tray popover showing live request stats:

![llmhive desktop app](repo-assets/desktop.png)

```bash
npm install
npm run desktop:dist        # macOS DMG
npm run desktop:dist:win    # Windows installer
```

Full instructions live in [desktop/README.md](./desktop/README.md).

## Live catalog

The router keeps its model catalog fresh by fetching a signed catalog twice daily and verifying every download against a pinned **Ed25519** public key before applying new models, quota changes, or provider quirk fixes. Your local enable/disable toggles and custom providers are never overwritten. Set `CATALOG_SYNC_DISABLED=1` to run completely offline.

## Using the API

### OpenAI SDK (Python) & routing modes

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3001/v1",
    api_key="freellmapi-your-unified-key",
)

# Standard auto routing (or auto:smart, auto:fast, auto:reliable, auto:cheap, auto:race, auto:split, fusion)
resp = client.chat.completions.create(
    model="auto:race",  # races top healthy models in parallel, cancels slower losers
    messages=[{"role": "user", "content": "Summarise SQLite WAL mode in one sentence."}],
    extra_headers={"Idempotency-Key": "req-demo-001"},
)
print(resp.choices[0].message.content)
print("Routed via:", resp.headers.get("x-routed-via"))
print("Compression:", resp.headers.get("x-compression-mode"), "saved:", resp.headers.get("x-tokens-saved"))
print("Cache:", resp.headers.get("x-cache"))
```

### Gemini `v1beta` compatibility

```bash
curl "http://localhost:3001/v1beta/models/gemini-2.5-flash:generateContent" \
  -H "x-goog-api-key: freellmapi-your-unified-key" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Hello from Gemini wire format"}]}]}'
```

### Revocable URL token (no custom auth header needed)

```bash
# Mint via dashboard (/logs) or POST /api/url-tokens, then point any client at:
curl "http://localhost:3001/v1/t/<minted-token>/chat/completions" \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"hi"}]}'
```

### Useful response headers

| Header | Meaning |
| --- | --- |
| `X-Routed-Via` | `<platform>/<model>` that served the request |
| `X-Fallback-Attempts` | Number of failover attempts before success |
| `X-Fallback-Detail` | Opt-in compact trace of attempted providers |
| `X-Compression-Mode` | Compression mode applied (`off`, `safe`, `aggressive`) |
| `X-Tokens-Saved` | Estimated input tokens saved by prompt compression |
| `X-Cache` | `HIT` when served from the exact response cache |
| `X-Matched-Rule-Profile` | Profile selected by keyword routing rules |

### Embeddings

`/v1/embeddings` fails over **within the same model family only** so vector spaces never mix (`gemini-embedding-001`, `text-embedding-3-{large,small}`, `embed-v4.0`, `bge-m3`, `qwen3-embedding-0.6b`, `nv-embedqa-e5-v5`, `llama-nemotron-embed-1b-v2`, `embeddinggemma-300m`).

```bash
curl http://localhost:3001/v1/embeddings \
  -H "Authorization: Bearer freellmapi-your-unified-key" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "input": "hello world"}'
```

## Screenshots

All screenshots below are captured directly from the live built `llmhive` dashboard (`1440×900` @ `1.5×`).

### Dashboard (English LTR)

Live 24h traffic stats, per-platform key health rollup, and real-time in-flight/cache counters.

![Dashboard page](repo-assets/dashboard.png)

### Dashboard (Arabic RTL)

Full right-to-left Arabic interface (`dir="rtl" lang="ar"`) with localized navigation, hero, KPIs, and status labels.

![Arabic RTL Dashboard](repo-assets/dashboard-ar-rtl.png)

### Models & Routing Strategy

Monthly token budget breakdown, live routing presets (`Manual`, `Balanced`, `Smartest`, `Fastest`, `Most reliable`, `Custom`), key selection strategies (`auto`, `weighted`, `least-remaining`, `round-robin`), `auto:race`, headroom guardrails, and regex keyword rules.

![Models and routing strategy page](repo-assets/fallback-chain.png)

### Keys & 147-Provider Catalog

Unified API key, outbound proxy controls, searchable 147-provider catalog, one-click keyless provider activation, `.env` bulk import/export, per-key weights, and model discovery.

![Keys page](repo-assets/keys.png)

### Compression & Cache

Fidelity-gated prompt compression with 5 toggleable engines, live savings preview, exact response cache hit tracking, and cache controls.

![Compression and cache page](repo-assets/compression.png)

### RAG & Web Search

Web-grounded cited answers (`/v1/rag/answer`), document indexing (`/v1/rag/documents`), semantic search, and corpus Q&A.

![RAG and web search page](repo-assets/rag.png)

### Analytics & Quota Forecast

Request volume, success rate, token consumption, latency distributions, multi-day traffic trends, and org-scoped quota forecasts.

![Analytics page](repo-assets/analytics.png)

### Playground

Interactive chat tester with streaming output, model selector, saved prompts, and live routing metadata.

![Playground page](repo-assets/playground.png)

### Logs, Encrypted Backups & URL Tokens

Secret-redacted server logs, org-scoped encrypted backup/restore envelopes, and revocable `/v1/t/:token/*` proxy URL tokens.

![Logs and encrypted backups page](repo-assets/logs-backups.png)

## How it works

```
┌────────────────────┐    Bearer / x-goog-api-key    ┌──────────────────────────┐
│ OpenAI / Anthropic │ ────────────────────────────▶ │ Express Proxy (:3001)    │
│ Gemini / Ollama /  │                               │ Idempotency → PII Redact │
│ MCP / URL Token    │ ◀──────────────────────────── │ Compression → Cache      │
└────────────────────┘    SSE / NDJSON / JSON        └────────────┬─────────────┘
                                                                  │
                                                                  ▼
                              ┌───────────────────────────────────────────────────┐
                              │ Router (server/src/services/router.ts)            │
                              │  • Keyword rules & profile selection              │
                              │  • Weighted / headroom / degradation scoring      │
                              │  • auto:race parallel racing & auto:split arbitrage│
                              │  • Cooldowns, retry budgets & quota header capture│
                              └───────────────────────────────────────────────────┘
                                                                  │
      ┌────────────┬────────────┬─────────────┬────────────┬──────┴─────┬───────────┐
      ▼            ▼            ▼             ▼            ▼            ▼           ▼
   Google        Groq       Cerebras     OpenRouter      NVIDIA     Keyless (12)  Custom/147+
```

- **Router** (`server/src/services/router.ts`, `race.ts`, `keyword-rules.ts`, `degradation.ts`)
- **Token-saving pipeline** (`server/src/services/compression/*`, `response-cache.ts`, `semantic-cache.ts`, `idempotency.ts`)
- **Quota & health** (`server/src/services/ratelimit.ts`, `provider-quota.ts`, `quota-forecast.ts`, `health.ts`)
- **Security & storage** (`server/src/lib/crypto.ts`, `server-logs.ts`, `services/backups.ts`, `services/url-tokens.ts`, `db/node-sqlite.ts`)
- **Dashboard & docs** (`client/` React 19 + Vite + Tailwind v4, `www/` Astro docs site)

## Context Handoff

When llmhive falls over to a different model mid-conversation, **Context Handoff** can inject one compact system message so the replacement model knows it is continuing an active task. Enable with:

```env
FREELLMAPI_CONTEXT_HANDOFF=on_model_switch
```

Session history is kept in memory only (TTL: 3 hours) and keyed by `X-Session-Id` or the SHA-1 of the first user message.

## Limitations

- **Free-tier models are not frontier reasoning models.** For demanding production workloads, attach paid keys (BYOK with spend caps) or call a paid API directly.
- **Daily caps tighten later in the day.** Top free models reset around UTC midnight; traffic automatically spills over to the next healthy provider.
- **Latency varies by provider.** Use `auto:fast` or `auto:race` when tail latency matters.
- **No SLA on upstream free tiers.** Providers can adjust limits without notice; dynamic model discovery and Ed25519 catalog sync help keep routes fresh.

## Contributing

Contributors are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

```bash
npm install
npm run dev                  # server :3001 + client :5173 + www
npm run typecheck -w server  # TypeScript check
npm run test -w server       # 156 files / 1,109 tests (serial SQLite)
npm run test -w client       # 10 files / 63 tests
npm run build                # server + client + www (Astro)
npm run check:bundle         # gzipped client bundle guard
npm run test:e2e             # Playwright E2E against built app
```

## Terms of Service review

Provider ToS vary widely regarding personal proxies, evaluation limits, and redistribution (for example, NVIDIA NIM trial terms are evaluation-only; Cohere trial terms restrict personal/household use; Google/OpenRouter/Groq/Cerebras have their own usage policies). Review each provider's current terms before routing traffic and keep credentials compliant. This note is informational, not legal advice.

## Disclaimer

This project is intended for experimentation, prototyping, and self-hosted personal or team evaluation. Your relationship with each upstream provider remains governed by the terms you accepted when creating your account.

## Credits & License

Originally forked from [tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi) and extended by [Marwan-Ahmed-dev](https://github.com/Marwan-Ahmed-dev/llmhive).

Released under the [MIT License](./LICENSE).
