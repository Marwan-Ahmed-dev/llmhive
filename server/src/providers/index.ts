import type { Platform } from '@freellmapi/shared/types.js';
import type { BaseProvider } from './base.js';
import { GoogleProvider } from './google.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { AnthropicCompatProvider } from './anthropic-compat.js';
import { PassthroughProvider } from './passthrough.js';
import { CohereProvider } from './cohere.js';
import { CloudflareProvider } from './cloudflare.js';

const providers = new Map<Platform, BaseProvider>();

function register(provider: BaseProvider) {
  providers.set(provider.platform, provider);
}

// Google - unique Gemini API format
register(new GoogleProvider());

// Groq - OpenAI-compatible
register(new OpenAICompatProvider({
  platform: 'groq',
  name: 'Groq',
  baseUrl: 'https://api.groq.com/openai/v1',
}));

// Cerebras - OpenAI-compatible
register(new OpenAICompatProvider({
  platform: 'cerebras',
  name: 'Cerebras',
  baseUrl: 'https://api.cerebras.ai/v1',
}));

// SambaNova was dropped in V23 (June 2026): the free tier is permanently gone.
// The always-free tier was retired in early 2025 for a one-time $5 trial
// credit (expires in 3 months); once it lapses, every chat call 402s
// "payment method required" with no recurring no-card path back.

// NVIDIA NIM - OpenAI-compatible. Several NIM models reject parallel tool calls
// ("This model only supports single tool-calls at once!"), so pin
// parallel_tool_calls to false when tools are present. See issue #255.
register(new OpenAICompatProvider({
  platform: 'nvidia',
  name: 'NVIDIA NIM',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  forceSingleToolCall: true,
}));

// Mistral - OpenAI-compatible
register(new OpenAICompatProvider({
  platform: 'mistral',
  name: 'Mistral',
  baseUrl: 'https://api.mistral.ai/v1',
}));

// OpenRouter - OpenAI-compatible with extra headers
register(new OpenAICompatProvider({
  platform: 'openrouter',
  name: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  extraHeaders: {
    'HTTP-Referer': 'http://localhost:3001',
    'X-Title': 'FreeLLMAPI',
  },
}));

// GitHub Models — OpenAI-compatible. Catalog uses `<publisher>/<model>` ids
// (e.g. `openai/gpt-4.1`); the old Azure endpoint rejects that prefix with
// "Unknown model", so route to the current models.github.ai endpoint.
register(new OpenAICompatProvider({
  platform: 'github',
  name: 'GitHub Models',
  baseUrl: 'https://models.github.ai/inference',
}));

// Cohere - OpenAI-compatible via Cohere compatibility endpoint
register(new CohereProvider());

// Cloudflare Workers AI - OpenAI-compatible endpoint (key = "account_id:token")
register(new CloudflareProvider());

// Zhipu (Z.ai / bigmodel.cn) - OpenAI-compatible
register(new OpenAICompatProvider({
  platform: 'zhipu',
  name: 'Zhipu AI',
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
}));

// Hugging Face Inference Providers router — re-added in V13. The V4 removal
// reason ("tool-call format issues") was the legacy serverless route that
// emitted tool calls as text; the new router.huggingface.co meta-router
// uses each backend's native protocol then normalizes the response.
// Recurring $0.10/mo router credit on the free tier, no card required.
register(new OpenAICompatProvider({
  platform: 'huggingface',
  name: 'HuggingFace Router',
  baseUrl: 'https://router.huggingface.co/v1',
}));

// Moonshot direct integration was dropped in V4 (paid-only); MiniMax direct
// was dropped in V4 (superseded by the OpenRouter route).

// Ollama Cloud — OpenAI-compatible. Free plan: 1 concurrent model, 5h session
// caps, GPU-time-based quota (not per-token). Many catalog models on the
// /v1/models list are subscription-only — Free returns 403 with an explicit
// "this model requires a subscription" message. Catalog rows are filtered to
// confirmed-Free entries.
//
// Frontier reasoning models (glm-4.7, kimi-k2-thinking, cogito-2.1:671b)
// regularly take 30-90s on Ollama Cloud Free, so the timeout is bumped from
// the default 15s. Ollama returns reasoning in `message.reasoning` (not
// `reasoning_content`) — handled by normalizeChoices.
register(new OpenAICompatProvider({
  platform: 'ollama',
  name: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/v1',
  timeoutMs: 120000,
}));

// Kilo AI Gateway — OpenAI-compatible aggregator. Kilo documents anonymous
// (keyless) access for `:free` routes, rate-limited 200 req/hr per IP — so this
// is registered `keyless: true`: the provider omits the Authorization header and
// the Keys page stores a sentinel row so routing treats it as configured. Free
// prompts/outputs are logged for training. validateUrl points at the gateway's
// real model list (`/api/gateway/models`, no `/v1`) which answers GET keyless;
// the `/v1/models` path only accepts POST (405). Probe before adding catalog
// rows — most named "free" routes eventually transition to paid.
register(new OpenAICompatProvider({
  platform: 'kilo',
  name: 'Kilo Gateway',
  baseUrl: 'https://api.kilo.ai/api/gateway/v1',
  validateUrl: 'https://api.kilo.ai/api/gateway/models',
  keyless: true,
}));

// Pollinations — OpenAI-compatible, anonymous tier. The chat completions
// endpoint lives at `/openai/v1/chat/completions` (NOT `/v1/...` — the
// `/openai` prefix is mandatory). Public model list returns one anonymous
// model (`openai-fast` = GPT-OSS 20B on OVH, tools=true).
// Registered keyless (June 2026): the legacy text API is deprecated for
// AUTHENTICATED users (replacement enter.pollinations.ai is pay-as-you-go
// "pollen"), while anonymous access is explicitly unaffected — so the anon
// path is the only recurring-free one left. Anon is queue-limited to 1
// concurrent request per IP (429 "Queue full" on overlap; live-probed
// 2026-06-10).
register(new OpenAICompatProvider({
  platform: 'pollinations',
  name: 'Pollinations',
  baseUrl: 'https://text.pollinations.ai/openai/v1',
  keyless: true,
}));

// LLM7.io — OpenAI-compatible aggregator. 100 req/hr free; anonymous access
// also works for basic models. Wraps a handful of upstream models behind one
// token (GPT-OSS, Llama 3.1 Turbo via Meta, Codestral via Mistral, Ministral,
// GLM-4.6V-Flash).
register(new OpenAICompatProvider({
  platform: 'llm7',
  name: 'LLM7',
  baseUrl: 'https://api.llm7.io/v1',
}));

// OpenCode Zen — OpenAI-compatible gateway (https://opencode.ai/zen/v1), same
// adapter as Groq/OpenRouter. A handful of promotional models are free for a
// limited time; they need a free account key from https://opencode.ai/auth
// (no card required — billing only applies to paid models). The free roster is
// trial-only and prompts/outputs may be used to improve the models, so we seed
// just the docs-confirmed free IDs (migrateModelsV18) with conservative limits.
register(new OpenAICompatProvider({
  platform: 'opencode',
  name: 'OpenCode Zen',
  baseUrl: 'https://opencode.ai/zen/v1',
}));

// OVHcloud AI Endpoints — OpenAI-compatible. Two free modes: anonymous
// (documented 2 req/min per IP per model — observed even stricter across
// models in practice) and authenticated (400 req/min), but an API key
// requires a Public Cloud project with a payment method on file, so the
// keyless row is the no-card path this catalog ships. Live-probed keyless
// 2026-06-10: structured tool_calls on gpt-oss-120b and
// Meta-Llama-3_3-70B-Instruct. OVH reserves the right to add token caps;
// individual models get deprecated on notice. See migrateModelsV26.
register(new OpenAICompatProvider({
  platform: 'ovh',
  name: 'OVH AI Endpoints',
  baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
  keyless: true,
}));

// Agnes AI (Sapiens AI) — OpenAI-compatible, backed by LiteLLM + vLLM. Its
// proprietary Agnes models are currently served at $0/token: live-probed
// 2026-06-15, the LiteLLM cost headers (x-litellm-response-cost-original) come
// back 0.0 with no credit drain, so usage is genuinely free rather than a
// one-time signup-credit grant. The $0 is promotional ("previously $X" /
// "during this period"), and there is a paid Token/Unlimited subscription
// underneath, so watch for reversion to paid. ~30 concurrent requests succeed
// before 429s (no documented RPM/RPD). Free key from platform.agnes-ai.com,
// no card. Catalog rows live in the catalog (premium → age into free); not
// shipped as freeapi model migrations.
register(new OpenAICompatProvider({
  platform: 'agnes',
  name: 'Agnes AI',
  baseUrl: 'https://apihub.agnes-ai.com/v1',
}));

// Chutes was evaluated for V11 and dropped: probe with a free-tier key
// returned 402 on every model — "Quota exceeded and account balance is
// $0.0, please pay with fiat or send tao". The "free" tier requires a
// non-zero balance, which conflicts with the project's no-card criterion.

// Reka — OpenAI-compatible (api.reka.ai/v1). Live-probed 2026-06-17: free via a
// recurring monthly credit grant (no card; key from platform.reka.ai), billed
// calls succeed with no 402. The OpenAI-compatible /v1/models lists two models:
// reka-flash-3 (text reasoning) and reka-edge-2603 (natively multimodal —
// accepts image/video input). Balance is dashboard-only (no credits API).
// Catalog rows live in the catalog (premium → age into free); they are NOT
// shipped as freeapi model migrations.
register(new OpenAICompatProvider({
  platform: 'reka',
  name: 'Reka',
  baseUrl: 'https://api.reka.ai/v1',
}));

// ── P-Track Tier 1: Together AI, Fireworks AI, DeepInfra (June 2026) ─────────
// All three are OpenAI-compatible aggregators with a free tier. The exact
// free-tier quotas rotate frequently; conservative caps below are derived from
// each provider's docs as of June 2026. ToS reviewed: each prohibits
// reselling / commercial redistribution of inference, which the proxy
// explicitly does not do (it serves the operator's own requests only).

// Together AI — https://api.together.xyz/v1. Free $5 credit on signup,
// rotating free serverless inference on a small set of models (Llama-3,
// Qwen, DeepSeek). 60 RPM shared across the free tier.
register(new OpenAICompatProvider({
  platform: 'together',
  name: 'Together AI',
  baseUrl: 'https://api.together.xyz/v1',
}));

// Fireworks AI — https://api.fireworks.ai/inference/v1. Free $1 credit on
// signup; recurring free tier on a small set of small models. 60 RPM.
register(new OpenAICompatProvider({
  platform: 'fireworks',
  name: 'Fireworks AI',
  baseUrl: 'https://api.fireworks.ai/inference/v1',
}));

// DeepInfra — https://api.deepinfra.com/v1/openai. Free $1.80/hour credit on
// signup (recurring monthly grant); widely supported model roster.
register(new OpenAICompatProvider({
  platform: 'deepinfra',
  name: 'DeepInfra',
  baseUrl: 'https://api.deepinfra.com/v1/openai',
}));

// Vercel AI Gateway — https://ai-gateway.vercel.sh/v1. OpenAI-compatible
// meta-router that fronts 100+ providers through one key. Free tier: $5/month
// of inference credit, no card required (Vercel account only). ToS permits
// personal/development use; reselling is forbidden. Same proxy model we
// already use.
register(new OpenAICompatProvider({
  platform: 'vercel',
  name: 'Vercel AI Gateway',
  baseUrl: 'https://ai-gateway.vercel.sh/v1',
}));

// Perplexity Sonar — https://api.perplexity.ai. OpenAI-compatible chat with
// grounding in live web search built into the model output. Free tier: $5
// credit on signup via api.perplexity.ai (no card). 50 req/day post-credit
// is documented, treat the credit grant as the recurring-free component.
register(new OpenAICompatProvider({
  platform: 'perplexity',
  name: 'Perplexity Sonar',
  baseUrl: 'https://api.perplexity.ai',
}));

// ── P-Track Tier 2: DashScope, DeepSeek, Moonshot, aihubmix, Friendli ─────────
// Free-tier / credit-grant providers that broaden the catalog past the
// upstream's existing roster. Each is OpenAI-compatible so the existing
// OpenAICompatProvider shim is reused. ToS reviewed: each permits the
// operator's own personal use; reselling is forbidden (the proxy does not
// do that — it serves the operator's requests only).

// DashScope (Alibaba Cloud) — https://dashscope.aliyuncs.com/compatible-mode/v1.
// Qwen family free tier via OpenAI-compat shim. Sign-up grants recurring
// free-tier Qwen models (qwen-turbo, qwen-plus, qwen-max-long). ToS: personal
// use OK, no commercial resale.
register(new OpenAICompatProvider({
  platform: 'dashscope',
  name: 'DashScope (Alibaba)',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
}));

// DeepSeek — https://api.deepseek.com. OpenAI-compatible, free credit grant
// on signup (~$5 historically). ToS: developer use OK; rate limits at the
// free tier are tight (a few RPM). Catalog rows are gated behind
// free-only enforcement so accidental paid-tier routing fails fast.
register(new OpenAICompatProvider({
  platform: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
}));

// Moonshot AI (Kimi) — https://api.moonshot.cn/v1. OpenAI-compatible, recurring
// free credit grant on signup. The Kimi K2 series is the headline model. ToS:
// Chinese developers only per the public docs; we ship it as a key-required
// platform (operator is responsible for ToS compliance with their account).
register(new OpenAICompatProvider({
  platform: 'moonshot-cn',
  name: 'Moonshot (Kimi, CN)',
  baseUrl: 'https://api.moonshot.cn/v1',
}));

// aihubmix.com — https://aihubmix.com/v1. OpenAI-compatible aggregator
// offering free credits on signup. Roster includes many open models plus
// the upstream OpenAI/Anthropic/Gemini proxies at non-zero cost. Catalog
// rows are gated behind free-only enforcement (Phase 3.6) so accidental
// paid-tier routing fails fast.
register(new OpenAICompatProvider({
  platform: 'aihubmix',
  name: 'aihubmix',
  baseUrl: 'https://aihubmix.com/v1',
}));

// Friendli.ai — https://api.friendli.ai/serverless/v1. OpenAI-compatible
// serverless inference, free credit grant on signup. ToS: personal/team use
// OK, no card required for the free credit. Model roster is curated.
register(new OpenAICompatProvider({
  platform: 'friendli',
  name: 'Friendli.ai',
  baseUrl: 'https://api.friendli.ai/serverless/v1',
}));

// ── P-Track Tier 3 (2026-07-19) ────────────────────────────────────────
// Each provider is OpenAI-compatible with a free tier (signup credits,
// recurring grants, or rate-limited anonymous access). The hand-curated
// roster from upstream is replaced by /v1/models discovery (Phase B2,
// not yet wired) once enough providers publish a stable model list.

// Novita AI — https://api.novita.ai/v3/openai. OpenAI-compatible serverless
// inference. Free credit grant on signup; the "Free" model set is
// rate-limited. ToS: developer use OK, no commercial resale.
register(new OpenAICompatProvider({
  platform: 'novita',
  name: 'Novita AI',
  baseUrl: 'https://api.novita.ai/v3/openai',
}));

// Hyperbolic — https://api.hyperbolic.xyz/v1. OpenAI-compatible; free
// signup credits, popular for Llama / Qwen / DeepSeek access.
register(new OpenAICompatProvider({
  platform: 'hyperbolic',
  name: 'Hyperbolic',
  baseUrl: 'https://api.hyperbolic.xyz/v1',
}));

// AwanLLM — https://api.awanllm.com/v1. OpenAI-compatible; free tier
// with token-based monthly grants. Smaller provider; model roster is
// curated (mostly Mistral + Llama).
register(new OpenAICompatProvider({
  platform: 'awanllm',
  name: 'AwanLLM',
  baseUrl: 'https://api.awanllm.com/v1',
}));

// Glama — https://glama.ai/api/openai/v1. OpenAI-compatible meta-router
// for many open models. Free tier rate-limited; signup recommended.
register(new OpenAICompatProvider({
  platform: 'glama',
  name: 'Glama',
  baseUrl: 'https://glama.ai/api/openai/v1',
}));

// Targon — https://targon.com/v1. OpenAI-compatible; free credit grant.
register(new OpenAICompatProvider({
  platform: 'targon',
  name: 'Targon',
  baseUrl: 'https://api.targon.com/v1',
}));

// Featherless — https://api.featherless.ai/v1. OpenAI-compatible; free
// tier with token-based grants, large model zoo.
register(new OpenAICompatProvider({
  platform: 'featherless',
  name: 'Featherless',
  baseUrl: 'https://api.featherless.ai/v1',
}));

// CometAPI — https://api.cometapi.com/v1. OpenAI-compatible meta-router.
// Free credit grant on signup; includes a variety of open and closed
// models. ToS: developer use OK, no commercial resale.
register(new OpenAICompatProvider({
  platform: 'cometapi',
  name: 'CometAPI',
  baseUrl: 'https://api.cometapi.com/v1',
}));

// Burn Cloud — https://api.burn.cloud/v1. OpenAI-compatible; free tier
// with token grants, growing model roster.
register(new OpenAICompatProvider({
  platform: 'burn',
  name: 'Burn Cloud',
  baseUrl: 'https://api.burn.cloud/v1',
}));

// DeepBricks — https://api.deepbricks.ai/v1. OpenAI-compatible; free
// credit grant.
register(new OpenAICompatProvider({
  platform: 'deepbricks',
  name: 'DeepBricks',
  baseUrl: 'https://api.deepbricks.ai/v1',
}));

// AI/ML API — https://api.aimlapi.com/v1. OpenAI-compatible; free
// credit grant; large model zoo (Llama, Qwen, Mistral, plus a few
// closed models).
register(new OpenAICompatProvider({
  platform: 'aimlapi',
  name: 'AI/ML API',
  baseUrl: 'https://api.aimlapi.com/v1',
}));

// P-Track Tier 4 (2026-07-20) — providers added after the freellm.net
// audit. Each is OpenAI-compatible; per-provider free-tier notes below.

// ModelScope (Alibaba's model hub) — https://api-inference.modelscope.cn/v1.
// OpenAI-compatible; 2,000 RPD total cap, <= 500 RPD per model (dynamic).
// Signup requires an Alibaba account or Chinese phone; the proxy works
// without card for international users who can get an account. Flagship:
// Qwen3.5-27B + Qwen3-VL + DeepSeek-V4 family.
register(new OpenAICompatProvider({
  platform: 'modelscope',
  name: 'ModelScope',
  baseUrl: 'https://api-inference.modelscope.cn/v1',
}));

// Chutes.ai — https://api.chutes.ai/v1. OpenAI-compatible. Community-powered
// serverless inference on DeepSeek-R1 + Llama 3.1 70B. No hard rate cap but
// availability depends on volunteer capacity. Email-only signup, no card.
register(new OpenAICompatProvider({
  platform: 'chutes',
  name: 'Chutes.ai',
  baseUrl: 'https://api.chutes.ai/v1',
}));

// Nebius — https://api.studio.nebius.com/v1. OpenAI-compatible. Single
// free model: Qwen3-235B-A22B. Email signup, no card.
register(new OpenAICompatProvider({
  platform: 'nebius',
  name: 'Nebius',
  baseUrl: 'https://api.studio.nebius.com/v1',
}));

// Aion Labs — https://api.aionlabs.ai/v1. OpenAI-compatible. Serves the
// aion-1.0 family of models (aion-1.0-mini, etc.). Free tier, email signup,
// no card.
register(new OpenAICompatProvider({
  platform: 'aion-labs',
  name: 'Aion Labs',
  baseUrl: 'https://api.aionlabs.ai/v1',
}));

// Nscale — https://inference.api.nscale.com/v1. OpenAI-compatible. Free
// tier: Llama-3.3-70B-Instruct + DeepSeek-R1-Distill-Llama-70B. Email
// signup, no card.
register(new OpenAICompatProvider({
  platform: 'nscale',
  name: 'Nscale',
  baseUrl: 'https://inference.api.nscale.com/v1',
}));

// Glhf.chat — https://glhf.chat/api/openai/v1. OpenAI-compatible. Model
// IDs use the `hf:org/model` shape (e.g. `hf:meta-llama/Llama-3.1-70B-Instruct`).
// Community-supported; free models are unlimited (subject to volunteer
// capacity). Email signup, no card.
register(new OpenAICompatProvider({
  platform: 'glhf',
  name: 'Glhf.chat',
  baseUrl: 'https://glhf.chat/api/openai/v1',
}));

// xAI (Grok) — https://api.x.ai/v1. OpenAI-compatible. Free tier requires
// a credit card on file but ships a recurring monthly free token grant.
// ToS: personal/development use OK; commercial resale forbidden. Catalog
// seeds: grok-3-mini, grok-4.1-fast, grok-4.3.
register(new OpenAICompatProvider({
  platform: 'xai',
  name: 'xAI (Grok)',
  baseUrl: 'https://api.x.ai/v1',
}));

// AI21 Labs — https://api.ai21.com/studio/v1. Jamba Large 1.7 + Jamba
// Mini 2. Trial credit grant on signup; paid plans after. ToS: personal/
// development use OK; no card required for the trial.
register(new OpenAICompatProvider({
  platform: 'ai21',
  name: 'AI21 Labs',
  baseUrl: 'https://api.ai21.com/studio/v1',
}));

// SambaNova (re-added 2026-07-20) — https://api.sambanova.ai/v1.
// OpenAI-compatible. The free tier was retired in V23 (one-time $5
// trial credit lapsed to 402 "payment method required") but the
// freellm.net audit shows a recurring free tier is back for
// DeepSeek-V3.1 / V3.2 Preview / Gemma 4 31B / minimax-m2.7. Seed
// the catalog conservatively; revisit in V29 if 402s reappear.
register(new OpenAICompatProvider({
  platform: 'sambanova',
  name: 'SambaNova',
  baseUrl: 'https://api.sambanova.ai/v1',
}));

// SiliconFlow (re-added 2026-07-20) — https://api.siliconflow.cn/v1.
// OpenAI-compatible. The V4 drop was due to the model roster being
// OCR-only; the current roster adds DeepSeek-R1-Distill-Qwen-7B chat
// alongside DeepSeek-OCR. Free signup credit grant.
register(new OpenAICompatProvider({
  platform: 'siliconflow',
  name: 'SiliconFlow',
  baseUrl: 'https://api.siliconflow.cn/v1',
}));

// Placeholder so getProvider('custom')/hasProvider('custom')/getAllProviders()
// behave — but the real instance is built per-key by resolveProvider(), since
// a custom provider's base URL is user-supplied and lives on the api_keys row.
register(new OpenAICompatProvider({
  platform: 'custom',
  name: 'Custom (OpenAI-compatible)',
  baseUrl: '',
}));

// Locally-hosted inference (llama.cpp / vLLM / Ollama on CPU) can be slow, so
// custom providers get the same extended timeout as Ollama Cloud.
const CUSTOM_PROVIDER_TIMEOUT_MS = 120000;

export function getProvider(platform: Platform): BaseProvider | undefined {
  return providers.get(platform);
}

/**
 * Resolve the provider for a route. Built-in platforms return their registered
 * singleton; the 'custom' platform builds a fresh OpenAICompatProvider bound to
 * the caller-supplied base URL (stored per api_keys row). Returns undefined for
 * a custom provider with no base URL configured.
 */
export function resolveProvider(
  platform: Platform,
  baseUrl?: string | null,
  apiStyle?: 'openai' | 'anthropic' | 'passthrough' | null,
  options?: {
    path?: string | null;
    extraHeaders?: Record<string, string> | null;
  },
): BaseProvider | undefined {
  if (platform === 'custom') {
    const trimmed = baseUrl?.trim();
    if (!trimmed) return undefined;
    if (apiStyle === 'anthropic') {
      return new AnthropicCompatProvider({
        platform: 'custom',
        name: 'Custom (Anthropic-compatible)',
        baseUrl: trimmed,
      });
    }
    if (apiStyle === 'passthrough') {
      return new PassthroughProvider({
        platform: 'custom',
        name: 'Custom (Passthrough)',
        baseUrl: trimmed,
        path: options?.path ?? undefined,
        headers: options?.extraHeaders ?? undefined,
        timeoutMs: CUSTOM_PROVIDER_TIMEOUT_MS,
      });
    }
    return new OpenAICompatProvider({
      platform: 'custom',
      name: 'Custom (OpenAI-compatible)',
      baseUrl: trimmed,
      timeoutMs: CUSTOM_PROVIDER_TIMEOUT_MS,
    });
  }
  return providers.get(platform);
}

export function getAllProviders(): BaseProvider[] {
  return Array.from(providers.values());
}

export function hasProvider(platform: Platform): boolean {
  return providers.has(platform);
}
