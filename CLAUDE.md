# llmhive — Developer & Agent Context

**Session start:** At the beginning of every new conversation in this project, silently read
`process/context/all-context.md` and `ROADMAP.md` before responding.

> Full architecture, conventions, and active context:
> **`process/context/all-context.md`** — read this before any non-trivial task.
> **`ROADMAP.md`** — shipped milestones and remaining backlog.

## Quick Reference

| | |
|---|---|
| **Type** | Multi-org OpenAI/Anthropic/Gemini/Ollama-compatible LLM aggregation proxy (Node monorepo) |
| **Stack** | TypeScript, Express 5, React 19, Vite, Tailwind v4, Astro (`www/`), SQLite (`better-sqlite3` + `node:sqlite` fallback), Vitest, Playwright |
| **Providers & Models** | 147 registered provider adapters (12 keyless), 467 enabled / 478 pre-seeded models |
| **i18n** | 6 locales (`en`, `ar`, `zh-CN`, `fr`, `es`, `pt-BR`), 573 keys, 100% parity + Arabic RTL |
| **Test commands** | `npm run test -w server` (156 files / 1,109 tests), `npm run test -w client` (10 files / 63 tests) |
| **Run command** | `npm run dev` (server `:3001`, client `:5173`, `www/`) |
| **Upstream** | https://github.com/tashfeenahmed/freellmapi (synced up to `v0.16.80`) |

## Key Conventions

- **Conventional commits**, stage explicitly by path, never `git add .`
- New providers extend `BaseProvider` (`server/src/providers/base.ts`) — usually via the `openai-compat` shim
- Streaming SSE must use the hardened `readSseStream()` helper
- Tool-call rescue logic lives in `lib/tool-call-rescue.ts` — extend there, not in adapters
- Vitest stays serial (`fileParallelism=false`) on the server — global router state breaks under parallel
- Catalog updates require Ed25519 signature verification — never bypass
- Keep 100% flattened key & placeholder parity across all 6 locales (`client/src/i18n/__tests__/locale-parity.test.tsx`)
- Use RTL-safe logical CSS classes (`start-*`, `end-*`, `ms-*`, `me-*`, `border-s`, `border-e`) in dashboard UI components

## Off-Limits / Ask First

- `server/src/lib/crypto.ts` — HKDF per-org encryption code; ask before modifying
- `server/src/db/migrations.ts` — already-applied migrations; never edit, only append new migrations
- ToS-sensitive provider auth flows — confirm before integrating any new provider that proxies free-tier accounts

## Useful Commands

```bash
# Dev (server + client + www)
npm run dev

# Typecheck & tests
npm run typecheck -w server
npm run test -w server
npm run test -w client

# Build everything (server + client + www Astro site)
npm run build

# Client bundle size guard
npm run check:bundle

# Playwright E2E against built app
npm run test:e2e
```
