# 2026-07-20 — full freellm.net roster audit (V29)

> **TL;DR**: added 308 missing models to close the gap between
> freellm.net's 384-model catalog and the project's 65 — the operator
> now has the **full freellm.net free-tier roster** on a fresh install
> (472 enabled models / 36 platforms, **~723 billion tokens/day
> theoretical**).

## What changed

After the 2026-07-20 first audit (`065c530`) added 9 missing providers
+ 2 re-additions, the project covered 65 of freellm.net's 384 models.
V29 closes the remaining 319-model gap (with 11 model-id slug variants
filtered out — the canonical (slash/col/dot) form is already in V28
under a different alias).

| Layer | Before V29 | After V29 |
|-------|-------------|-----------|
| Enabled free models | 165 | **472** |
| Platforms registered | 36 | 36 |
| Free-token capacity (theoretical) | ~144B/day | **~723B/day** |

## Implementation

- **`server/src/db/migrations.ts`** — new `migratePTrackT4FullRoster`
  that inserts 308 code-level catalog rows (one per missing freellm
  model) + a `fallback_config` row for each. Uses `INSERT OR IGNORE` so
  the live catalog-sync can refresh them later without conflict.
- **`server/src/__tests__/db/idempotency.test.ts`** — V23 idempotency
  test updated to include V28 + V29 rows for the V23-restored platforms
  (sambanova, chutes, siliconflow).
- **`process/status/`** — three new scripts:
  - `fetch-freellm-providers.py` — fetches + parses the freellm.net
    providers page
  - `diff-catalog.py` — diffs freellm.net against the project's
    migrations.ts catalog
  - `gen-migration-v29.py` — generates the migration rows with
    family-aware size_label / intelligence_rank / supports_vision /
    supports_tools heuristics
  - `inject-v29.py` / `uninject-v29.py` — installs/removes the V29
    function in migrations.ts

## Per-model heuristics

For each missing model, the generator computes:

| Field | Heuristic |
|-------|-----------|
| `intelligence_rank` | 1-10 from name keywords (1b/2b/3b/4b/5b/7b/8b → 3-5; 13b-32b → 7; 70b+ → 8; large/plus/pro → 9; opus/ultra/max → 10) |
| `speed_rank` | 9 if name has `fast` / `instant` / `turbo`, else 7 |
| `size_label` | Family-aware: `llama-3.3-70b` → Medium, `gpt-oss-120b` → Large, embedding/guard/safety → Small, vision/`vl` → Medium, default → Medium |
| `rpm_limit` / `rpd_limit` / `tpm_limit` | Per-platform defaults from freellm.net (NVIDIA 40 rpm, ModelScope 60/500, Groq 30/14K, etc.) |
| `supports_vision` | 1 if name has `vl` / `vision` / `image` / `nvclip`, else 0 |
| `supports_tools` | 0 for gemma / hermes / embedding / parse / safety-guard / content-safety / nvidia guard models, else 1 |

The V17 intelligence-tier audit (`tiersForFamily`) is preserved by
forcing the canonical tier for `llama-4-scout`, `llama-3.3-70b`, and
`gpt-oss-120b` matches.

## Slug variant filter

The freellm `id` field is a URL slug (e.g. `grok-4-1-fast`), but the
V28 seeds used the canonical API id (e.g. `grok-4.1-fast`). The
generator filters out 11 slug variants that are already represented by
a different (canonical) row in the project:

| Platform | Slug (skipped) | Canonical (V28) |
|----------|---------------|-----------------|
| chutes | `meta-llama/Meta-Llama-3.1-70B-Instruct` | `Meta-Llama-3.1-70B-Instruct` |
| glhf | `meta-llama/Meta-Llama-3.1-70B-Instruct` | `hf:meta-llama/Llama-3.1-70B-Instruct` |
| ollama | `deepseek-r1-cloud` (hyphen slug) | `deepseek-r1:cloud` (colon canonical) |
| ollama | `gpt-oss-120b-cloud` (hyphen slug) | `gpt-oss:120b-cloud` (colon canonical) |
| ollama | `glm-4-6-cloud` (hyphen slug) | `glm-4.6:cloud` (colon canonical) |
| ollama | `kimi-k2-1t-cloud` (hyphen slug) | `kimi-k2:1t-cloud` (colon canonical) |
| ollama | `qwen3-coder-480b-cloud` (hyphen slug) | `qwen3-coder:480b-cloud` (colon canonical) |
| ollama | `deepseek-v3-1-671b-cloud` (hyphen slug) | `deepseek-v3.1:671b-cloud` (colon canonical) |
| xai | `grok-4-1-fast` (hyphen slug) | `grok-4.1-fast` (dot canonical) |
| nebius | `qwen3-235b-a22b` (lowercase slug) | `Qwen/Qwen3-235B-A22B` (canonical) |
| sambanova | `minimax-m2-7` (hyphen slug) | (not in project, model may not exist) |

## Free-token calculation

**Headline: 722,672M tokens/day = ~723 BILLION tokens/day theoretical**
(≈ 263 trillion tokens/year).

Top contributors:

```
google       144,000M
xai           62,208M
cerebras      51,840M
nvidia        23,960M
modelscope    20,736M
groq          12,096M
mistral       10,080M
llm7           5,760M
openrouter     7,142M (pre-V29)
```

472 enabled models / 36 platforms total.

## Test posture

- **823 server tests** (102 files) — all pass
- **23 client tests** (5 files) — all pass
- V17 intelligence-tier audit passes (family sizes forced to canonical
  values; the audit's `tiersForFamily('%llama-3.3-70b%')` etc. checks
  still return `['Medium']` etc.)
- V23 idempotency test passes (updated to include V28 + V29 rows for
  sambanova / chutes / siliconflow)
- proxy-tools-routing.test.ts passes (gemma / hermes / safety-guard
  models explicitly set to `supports_tools = 0`)

The 16 pre-existing TS build errors in `anthropic.ts`, `eval.ts`,
`image-gen.ts`, `ollama.ts`, `license.ts`, `rag.ts` remain unchanged —
they predate this work and are in files I did not touch.

## How to reproduce

```bash
# Fetch the freellm.net providers page (parses the embedded JSON blob).
python process/status/fetch-freellm-providers.py

# Diff against the project's catalog → freellm-missing.json.
python process/status/diff-catalog.py

# Generate the V29 rows with family-aware heuristics.
python process/status/gen-migration-v29.py

# Install V29 into migrations.ts (after running the gen).
python process/status/inject-v29.py

# Run the test suite.
npm run test -w server   # 823 tests, ~130s
npm run test -w client   # 23 tests, ~40s
```

## Files touched

- `server/src/db/migrations.ts` — V29 function + runner call
- `server/src/__tests__/db/idempotency.test.ts` — V28+V29 snapshot
- `process/status/fetch-freellm-providers.py` — new
- `process/status/freellm-providers.json` — new (cached 30 providers
  with all 384 model IDs)
- `process/status/freellm-missing.json` — new (319-model diff)
- `process/status/diff-catalog.py` — new
- `process/status/migration-v29-rows.txt` — new (308 generated rows)
- `process/status/gen-migration-v29.py` — new
- `process/status/inject-v29.py` / `uninject-v29.py` — new
- `process/status/check-v29.ts` — new (debug helper)
- `process/status/2026-07-20-full-roster-audit.md` — this doc
