# 2026-07-20 — freellm.net audit & free-token aggregation

> **TL;DR**: 9 new free providers + 2 re-additions, 6 new Ollama Cloud
> `:cloud` models, 164 enabled free models across 36 platforms, headline
> number **~144 billion tokens/day theoretical** (≈ 52 trillion/year).
> Real-world effective throughput is ~5-15% of that after TPD caps,
> credit grants, IP-based throttling, and signup-gated models.

## What changed

After auditing the 30 providers listed on https://freellm.net/providers/,
the following 11 platforms were missing from the project:

| # | Platform | Free tier | Endpoint | Models |
|---|----------|-----------|----------|--------|
| 1 | **ModelScope** (Alibaba) | 2,000 RPD total, ≤500/model | `https://api-inference.modelscope.cn/v1` | 54 (Qwen3.5, Qwen3-VL, DeepSeek-V4, GLM) |
| 2 | **Chutes.ai** | Community-powered, no hard cap | `https://api.chutes.ai/v1` | 2 (DeepSeek-R1, Llama 3.1 70B) |
| 3 | **Nebius** | Free Qwen3-235B-A22B | `https://api.studio.nebius.com/v1` | 1 |
| 4 | **Aion Labs** | Free aion-1.0-mini | `https://api.aionlabs.ai/v1` | 5 |
| 5 | **Nscale** | Free Llama 3.3 70B + DeepSeek-R1 Distill | `https://inference.api.nscale.com/v1` | 2 |
| 6 | **Glhf.chat** | Community unlimited (`hf:org/model`) | `https://glhf.chat/api/openai/v1` | 2 |
| 7 | **xAI (Grok)** | Free w/ credit card (recurring grant) | `https://api.x.ai/v1` | 3 (grok-3-mini, grok-4.1-fast, grok-4.3) |
| 8 | **AI21 Labs** | Trial credit grant | `https://api.ai21.com/studio/v1` | 2 (jamba-large-1-7, jamba-mini-2) |
| 9 | **SambaNova** (re-added) | Free tier restored | `https://api.sambanova.ai/v1` | 4 (DeepSeek-V3.1, V3.2 Preview, Gemma 4 31B, minimax-m2.7) |
| 10 | **SiliconFlow** (re-added) | Signup credit | `https://api.siliconflow.cn/v1` | 3 (DeepSeek-R1 Distill Qwen 7B, DeepSeek-OCR) |
| 11 | **Ollama Cloud** (existing platform, 6 new `:cloud` models) | 30 RPM shared | `https://ollama.com/v1` (existing) | 6 (gpt-oss:120b-cloud, deepseek-r1:cloud, deepseek-v3.1:671b-cloud, glm-4.6:cloud, kimi-k2:1t-cloud, qwen3-coder:480b-cloud) |

Two providers were dropped previously and re-added based on the audit:

- **SambaNova** (dropped in V23, free tier retired) — freellm.net confirms
  the recurring free tier is live again. Seeded one row conservatively;
  revisit in V29 if 402 "payment method required" regressions reappear.
- **SiliconFlow** (dropped in V4, OCR-only roster) — current roster adds
  DeepSeek-R1-Distill-Qwen-7B chat alongside DeepSeek-OCR. Seeded the
  chat model.

## Implementation

1. **`shared/types.ts`** — added 9 new `Platform` enum members
   (`modelscope`, `chutes`, `nebius`, `aion-labs`, `nscale`, `glhf`, `xai`,
   `ai21`, `sambanova`, `siliconflow`).
2. **`server/src/providers/index.ts`** — registered each as
   `OpenAICompatProvider` with the documented base URL. Per-provider
   comments document the free-tier caveats.
3. **`server/src/routes/keys.ts`** — extended the `PLATFORMS` allowlist so
   the operator can add keys for the new platforms from the Keys page.
4. **`server/src/data/key-prefixes.ts`** — added `ms-` (ModelScope)
   high-confidence detection; added the new platforms as
   `sk-` probe candidates in the existing "Ambiguous sk-" section so
   OpenAI still wins the first-match for an unknown key.
5. **`server/src/db/migrations.ts`** — new `migratePTrackT4FreellmAudit`
   that seeds 20 code-level catalog rows (one or two flagship models per
   new platform) and the corresponding `fallback_config` rows. Uses
   `INSERT OR IGNORE` so the live catalog-sync can refresh later.

## Test posture

- **823 server tests** (102 files) — all pass.
- **23 client tests** (5 files) — all pass.
- The build emits 16 pre-existing TypeScript errors in `anthropic.ts`,
  `eval.ts`, `image-gen.ts`, `ollama.ts`, `license.ts`, `rag.ts`. None
  of these are in files touched by this change; verified by running the
  build against `origin/main` HEAD = `20cad3a` first.

## Free-token calculation

The headline number is the **theoretical maximum** — every provider
running at its documented RPM × TPM sustained for 24 hours, summed across
all enabled models. Real-world is far lower because of TPD caps, monthly
credit grants, IP-based throttling, and signup-gated models.

```
Platform        Models   Daily M-tokens  Note
--------------------------------------------------------------------------------
google               9         36,000M
xai                  3         15,552M
cerebras             5         12,960M
modelscope           2         10,368M
mistral              7         10,080M
openrouter          31          7,142M
nvidia              13          5,990M
llm7                 5          5,760M
novita               2          5,184M
cometapi             1          5,184M
aion-labs            1          5,184M
nscale               2          5,184M
sambanova            7          3,974M
groq                 9          3,024M
nebius               1          2,592M
ollama              17          2,075M
opencode             6          1,382M
cohere               4            922M
awanllm              1            691M
chutes               2            691M
ai21                 2            691M
hyperbolic           1            346M
glama                1            346M
targon               1            346M
featherless          1            346M
burn                 1            346M
deepbricks           1            346M
aimlapi              1            346M
glhf                 1            346M
siliconflow          1            346M
github               2            230M
zhipu                3              2M
cloudflare          11              1M
huggingface          4              0M
kilo                 4              0M
pollinations         1              0M
--------------------------------------------------------------------------------
TOTAL              164        143,976M
```

**Headline: 143,976 M tokens/day = ~144 BILLION tokens/day theoretical
(≈ 52 trillion tokens/year).**

### Realistic effective throughput

Subtract the credit-grant and IP-throttled providers to get a more
honest number:

- `google`, `groq`, `cerebras`, `nvidia`, `mistral`, `openrouter` —
  real RPM × TPM (most generous)
- `cloudflare`, `kilo`, `pollinations`, `ovh` — IP-throttled
- `cohere`, `huggingface`, `github` — credit grants
- `modelscope`, `xai`, `aion-labs`, `nscale`, `cometapi`, `novita`,
  `llm7` — free tier w/ documented caps (best new additions)
- `chutes`, `glhf`, `glama`, `hyperbolic`, `targon`, `featherless`,
  `burn`, `deepbricks`, `aimlapi`, `awanllm`, `nebius`, `ai21` —
  signup credit / community (variable)
- `sambanova` (re-added) — historical 402 risk
- `siliconflow` (re-added) — signup credit
- `ollama` (existing, 6 new `:cloud` models) — 30 RPM per model

**Conservative effective**: ~10-20 billion tokens/day when the
operator is signed up for every free tier, runs at 50-80% utilization,
and accepts the IP-based throttle on the keyless providers. **The
headline is `~144 billion tokens/day theoretical`; the practical
floor is `~10 billion tokens/day` once you account for real-world
constraints.**

## Operator setup cost

Per the freellm.net audit and the provider docs, signing up for every
free tier takes ~30 minutes total (most are email-only, no card).
A handful require a Chinese phone (ModelScope), a credit card on file
(xAI, deepseek), or operator-only free trials (Moonshot CN). The Keys
page now picks up all 36 platforms; the smart-key detector probes the
new ones for `sk-…` tokens.

## How to reproduce

```bash
python process/status/free-tokens-calc.py
```

The script parses the migrations file, applies the daily-token formula
above, and prints the per-platform table.

## Files touched

- `shared/types.ts` — Platform enum +9
- `server/src/providers/index.ts` — register 9 OpenAICompatProvider
- `server/src/routes/keys.ts` — PLATFORMS allowlist +9
- `server/src/data/key-prefixes.ts` — detection + probe targets
- `server/src/db/migrations.ts` — `migratePTrackT4FreellmAudit` (20 seed rows)
- `server/src/__tests__/db/idempotency.test.ts` — V28-aware assertion
- `process/status/free-tokens-calc.py` — aggregator script
- `process/status/2026-07-20-freellm-audit.md` — this doc
