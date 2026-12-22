import type { Platform } from '@freellmapi/shared/types.js';
import type { BaseProvider } from './base.js';
import { GoogleProvider } from './google.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { AnthropicCompatProvider } from './anthropic-compat.js';
import { PassthroughProvider } from './passthrough.js';
import { CohereProvider } from './cohere.js';
import { CloudflareProvider } from './cloudflare.js';
import { ZhipuProvider } from './zhipu.js';
import { PollinationsProvider } from './pollinations.js';
import { ModelScopeProvider } from './modelscope.js';
import { AIHordeProvider } from './aihorde.js';
import { PuterProvider } from './puter.js';
import { MeldportProvider } from './meldport.js';
import { SixtyDbProvider } from './sixtydb.js';
import { DailyGateway } from './daily-gateways.js';
import { createUpstreamProviders } from './upstream-gateways.js';

const providers = new Map<Platform, BaseProvider>();

function register(provider: BaseProvider) {
  providers.set(provider.platform, provider);
}

// Google - unique Gemini API format (60s default for Gemma reasoning cold starts)
register(new GoogleProvider({ timeoutMs: 60_000 }));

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

// NVIDIA NIM - OpenAI-compatible (180s timeout for cold starts & reasoning models; single tool call pin).
register(new OpenAICompatProvider({
  platform: 'nvidia',
  name: 'NVIDIA NIM',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  forceSingleToolCall: true,
  timeoutMs: 180_000,
}));

// Mistral - OpenAI-compatible
register(new OpenAICompatProvider({
  platform: 'mistral',
  name: 'Mistral',
  baseUrl: 'https://api.mistral.ai/v1',
}));

// OpenRouter - OpenAI-compatible with quota probe
register(new OpenAICompatProvider({
  platform: 'openrouter',
  name: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  extraHeaders: {
    'HTTP-Referer': 'http://localhost:3001',
    'X-Title': 'FreeLLMAPI',
  },
  quotaProbe: {
    url: 'https://openrouter.ai/api/v1/key',
    metric: 'credits',
    limitFields: ['limit'],
    remainingFields: ['limit_remaining'],
    notes: 'openrouter key-info: USD credit (limit/limit_remaining)',
  },
}));

// GitHub Models (retained for legacy catalog compatibility)
register(new OpenAICompatProvider({
  platform: 'github',
  name: 'GitHub Models',
  baseUrl: 'https://models.github.ai/inference',
}));

// Cohere - OpenAI-compatible via Cohere compatibility endpoint
register(new CohereProvider());

// Cloudflare Workers AI - OpenAI-compatible endpoint (key = "account_id:token")
register(new CloudflareProvider());

// Zhipu (Z.ai / bigmodel.cn) - domestic/global console auto-detect + 60s timeout
register(new ZhipuProvider({ timeoutMs: 60_000 }));

// Hugging Face Inference Providers router
register(new OpenAICompatProvider({
  platform: 'huggingface',
  name: 'HuggingFace Router',
  baseUrl: 'https://router.huggingface.co/v1',
}));

// Ollama Cloud
register(new OpenAICompatProvider({
  platform: 'ollama',
  name: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/v1',
  timeoutMs: 120000,
}));

// Kilo AI Gateway — keyless anonymous access
register(new OpenAICompatProvider({
  platform: 'kilo',
  name: 'Kilo Gateway',
  baseUrl: 'https://api.kilo.ai/api/gateway/v1',
  validateUrl: 'https://api.kilo.ai/api/gateway/models',
  keyless: true,
}));

// Pollinations — keyless anonymous tier AND keyed gen.pollinations.ai support
register(new PollinationsProvider());

// LLM7.io
register(new OpenAICompatProvider({
  platform: 'llm7',
  name: 'LLM7',
  baseUrl: 'https://api.llm7.io/v1',
}));

// OpenCode Zen
register(new OpenAICompatProvider({
  platform: 'opencode',
  name: 'OpenCode Zen',
  baseUrl: 'https://opencode.ai/zen/v1',
}));

// OVHcloud AI Endpoints — keyless anonymous tier
register(new OpenAICompatProvider({
  platform: 'ovh',
  name: 'OVH AI Endpoints',
  baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
  keyless: true,
}));

// Agnes AI (60s timeout for reasoning TTFB)
register(new OpenAICompatProvider({
  platform: 'agnes',
  name: 'Agnes AI',
  baseUrl: 'https://apihub.agnes-ai.com/v1',
  timeoutMs: 60_000,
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

// ModelScope (Alibaba's model hub) — 24h cached 1-token chat validation probe.
register(new ModelScopeProvider());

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
register(new OpenAICompatProvider({
  platform: 'xai',
  name: 'xAI (Grok)',
  baseUrl: 'https://api.x.ai/v1',
}));

// AI21 Labs — https://api.ai21.com/studio/v1. Jamba Large 1.7 + Jamba Mini 2.
register(new OpenAICompatProvider({
  platform: 'ai21',
  name: 'AI21 Labs',
  baseUrl: 'https://api.ai21.com/studio/v1',
}));

// SambaNova — https://api.sambanova.ai/v1.
register(new OpenAICompatProvider({
  platform: 'sambanova',
  name: 'SambaNova',
  baseUrl: 'https://api.sambanova.ai/v1',
}));

// SiliconFlow — global endpoint with /v1/user/info balance quotaProbe (upstream #1403).
register(new OpenAICompatProvider({
  platform: 'siliconflow',
  name: 'SiliconFlow',
  baseUrl: 'https://api.siliconflow.com/v1',
  quotaProbe: {
    url: 'https://api.siliconflow.com/v1/user/info',
    metric: 'credits',
    limitFields: ['totalBalance', 'total_balance'],
    remainingFields: ['totalBalance', 'balance'],
    notes: 'siliconflow /v1/user/info balance',
  },
}));

// ── Upstream v0.16.80 dedicated adapters ────────────────────────────────────
register(new AIHordeProvider());
register(new PuterProvider());
register(new MeldportProvider());
register(new SixtyDbProvider());
register(new DailyGateway('meganova'));
register(new DailyGateway('voidai'));
register(new DailyGateway('munito'));
register(new DailyGateway('kado'));

// ── Upstream v0.16.80 OpenAI-compat gateways & specialist providers ─────────
for (const p of createUpstreamProviders()) {
  if (!providers.has(p.platform)) register(p);
}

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
