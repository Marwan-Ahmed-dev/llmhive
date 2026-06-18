# FreeLLMAPI (Forked) — Claude Context

**Session start:** At the beginning of every new conversation in this project, silently read
`process/context/all-context.md` and `process/general-plans/active/2026-06-18-fork-master-plan.md`
before responding. Check the master plan's Phase 0 checklist to see what's next.

> Full architecture, conventions, and active context:
> **`process/context/all-context.md`** — read this before any non-trivial task.
> **`process/general-plans/active/2026-06-18-fork-master-plan.md`** — the fork's roadmap.

## Quick Reference

| | |
|---|---|
| **Type** | OpenAI-compatible LLM aggregation proxy (Node monorepo) |
| **Stack** | TypeScript, Express 5, React 19, Vite, SQLite + Drizzle, vitest |
| **Test command** | `npm run test -w server` |
| **Run command** | `npm run dev` (server + client) |
| **Upstream** | https://github.com/tashfeenahmed/freellmapi |

## Key Conventions

- **Strict TDD** — failing test before any production line. RED → GREEN → REFACTOR.
- **Conventional commits**, stage by name, never `git add .`
- New providers extend `BaseProvider` (`server/src/providers/base.ts`) — usually via the `openai-compat` shim
- Streaming SSE must use the hardened `readSseStream()` helper
- Tool-call rescue logic lives in `lib/tool-call-rescue.ts` — extend there, not in adapters
- Vitest stays serial (`fileParallelism=false`) — global router state breaks under parallel
- Catalog updates require Ed25519 signature verification — never bypass

## Off-Limits / Ask First

- `server/src/lib/crypto.ts` — encryption code; ask before modifying
- `server/src/db/migrations/` — already-applied migrations; never edit, only add new ones
- ToS-sensitive provider auth flows — confirm before integrating any new provider that proxies free-tier accounts

## Useful Commands

```bash
# Dev (server + client)
npm run dev

# Server tests
npm run test -w server

# Server tests, watch mode
npm run test:watch -w server

# Build everything
npm run build

# Export catalog (debugging routing)
npm run export-catalog -w server
```

---
*Update context: say "refresh context" — Updates all-context.md with codebase changes.*
*Plan a feature: say "plan feature [name]" — Writes a spec to process/features/.*
