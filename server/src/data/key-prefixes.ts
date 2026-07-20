import type { Platform } from '@freellmapi/shared/types.js';

/**
 * Phase A.1 (2026-07-12) — Smart Key Detection.
 *
 * Curated table that maps an API key prefix (or other fingerprint) to the
 * provider that issued it. The Keys page pastes a token; the detector walks
 * this table top-to-bottom, picks the first match, and the UI uses that to
 * pre-fill the platform dropdown.
 *
 * Sources for the prefixes (current as of mid-2026):
 *  - Each provider's published API key docs / account dashboard.
 *  - Live-probed 401/403/200 responses from `GET /v1/models` with a
 *    candidate Bearer token (see services/key-detector.ts).
 *
 * Confidence levels:
 *  - `high`    — the prefix is unique to this provider (e.g. `gsk_` is only
 *                Groq). The match is reliable even on a malformed/wrong key.
 *  - `medium`  — the prefix is shared with another provider, but the length
 *                or character class narrows it. Probe `/v1/models` to confirm.
 *  - `low`     — too short or too generic. The match is a guess; user override
 *                is required before the key is saved.
 *
 * The order in the array is the priority: a more specific (high-confidence)
 * rule that appears later in the table WINS over a less specific one that
 * appears earlier. `detectProvider()` walks the list and short-circuits on
 * the first match, so put the most specific rules first.
 */
export type Confidence = 'high' | 'medium' | 'low';

export interface KeyPrefixRule {
  /** The literal string (or regex source) at the start of the key. */
  prefix: string;
  /** Optional exact-length band, in chars. Skips the rule if the key length is outside. */
  minLength?: number;
  maxLength?: number;
  /** The Platform this prefix identifies. */
  platform: Platform;
  /** Human label, e.g. for the "Detected: Groq" line in the UI. */
  label: string;
  /** How confident we are. UI uses this to color the badge. */
  confidence: Confidence;
  /** Short reason that explains the match — "starts with 'gsk_'". */
  reason: string;
  /** Where the user gets a key — used for the "Get API key" link. */
  signupUrl: string;
  /** True for providers that store a sentinel (Kilo, Pollinations, OVH). */
  keyless?: boolean;
  /** Cloudflare-style "account_id:token" pair. */
  requiresAccountId?: boolean;
}

/**
 * Static table of known providers. Each rule's prefix is tested in order;
 * the first match wins. Keep the most specific (longest, unique) prefixes at
 * the top so they short-circuit before any generic `sk-` fallback.
 */
export const KEY_PREFIX_RULES: readonly KeyPrefixRule[] = [
  // ── Unique, high-confidence prefixes ─────────────────────────────────
  { prefix: 'gsk_',                platform: 'groq',       label: 'Groq',                       confidence: 'high',   reason: 'starts with "gsk_"',  signupUrl: 'https://console.groq.com/keys', minLength: 50, maxLength: 60 },
  { prefix: 'sk-or-',              platform: 'openrouter', label: 'OpenRouter',                 confidence: 'high',   reason: 'starts with "sk-or-"', signupUrl: 'https://openrouter.ai/keys',  minLength: 60 },
  { prefix: 'sk-or-v1-',           platform: 'openrouter', label: 'OpenRouter',                 confidence: 'high',   reason: 'starts with "sk-or-v1-"', signupUrl: 'https://openrouter.ai/keys', minLength: 70 },
  { prefix: 'sk-ant-',             platform: 'custom',     label: 'Anthropic (Claude)',         confidence: 'high',   reason: 'starts with "sk-ant-"', signupUrl: 'https://console.anthropic.com/settings/keys', minLength: 90 }, // routed through the Anthropic-compat surface
  { prefix: 'sk-mistral',          platform: 'mistral',    label: 'Mistral',                    confidence: 'high',   reason: 'starts with "sk-mistral-"', signupUrl: 'https://console.mistral.ai/api-keys/', minLength: 35 },
  { prefix: 'Msk-',                platform: 'mistral',    label: 'Mistral (legacy)',           confidence: 'high',   reason: 'starts with "Msk-"',  signupUrl: 'https://console.mistral.ai/api-keys/', minLength: 30 },
  { prefix: 'co-',                 platform: 'cohere',     label: 'Cohere',                     confidence: 'high',   reason: 'starts with "co-"',   signupUrl: 'https://dashboard.cohere.com/api-keys', minLength: 38, maxLength: 42 },
  { prefix: 'csk-',                platform: 'cerebras',   label: 'Cerebras',                   confidence: 'high',   reason: 'starts with "csk-"',  signupUrl: 'https://cloud.cerebras.ai', minLength: 35, maxLength: 40 },
  { prefix: 'nvapi-',              platform: 'nvidia',     label: 'NVIDIA NIM',                 confidence: 'high',   reason: 'starts with "nvapi-"', signupUrl: 'https://build.nvidia.com/settings/api-keys', minLength: 60 },
  { prefix: 'AIza',                platform: 'google',     label: 'Google AI Studio',           confidence: 'high',   reason: 'starts with "AIza"',  signupUrl: 'https://aistudio.google.com/apikey', minLength: 35, maxLength: 40 },
  { prefix: 'xai-',                platform: 'xai',        label: 'xAI (Grok)',                 confidence: 'high',   reason: 'starts with "xai-"',  signupUrl: 'https://console.x.ai', minLength: 50 }, // P-Track T4 (2026-07-20) — re-aimed at the dedicated xai platform
  { prefix: 'gho_',                platform: 'github',     label: 'GitHub Models',              confidence: 'high',   reason: 'starts with "gho_"',  signupUrl: 'https://github.com/settings/tokens?type=beta', minLength: 40 },
  { prefix: 'ghu_',                platform: 'github',     label: 'GitHub Models',              confidence: 'high',   reason: 'starts with "ghu_"',  signupUrl: 'https://github.com/settings/tokens?type=beta', minLength: 40 },
  { prefix: 'ghp_',                platform: 'github',     label: 'GitHub Models (classic PAT)', confidence: 'medium', reason: 'classic GitHub PAT — works for Models on the public endpoint', signupUrl: 'https://github.com/settings/tokens', minLength: 40 },
  { prefix: 'hf_',                 platform: 'huggingface', label: 'HuggingFace Router',         confidence: 'high',   reason: 'starts with "hf_"',   signupUrl: 'https://huggingface.co/settings/tokens', minLength: 35, maxLength: 40 },
  { prefix: 'pplx-',               platform: 'perplexity', label: 'Perplexity Sonar',           confidence: 'high',   reason: 'starts with "pplx-"', signupUrl: 'https://www.perplexity.ai/settings/api', minLength: 45, maxLength: 55 },
  { prefix: 'reka-',               platform: 'reka',      label: 'Reka',                       confidence: 'high',   reason: 'starts with "reka-"', signupUrl: 'https://platform.reka.ai', minLength: 40 },
  { prefix: 'oc-',                 platform: 'opencode',   label: 'OpenCode Zen',               confidence: 'high',   reason: 'starts with "oc-"',   signupUrl: 'https://opencode.ai/auth', minLength: 40 },
  { prefix: 'llm7-',               platform: 'llm7',       label: 'LLM7',                       confidence: 'high',   reason: 'starts with "llm7-"', signupUrl: 'https://llm7.io', minLength: 30 },

  // ── P-Track Tier 3 (2026-07-19) — prefix table for the new providers ─
  // Most of these don't have distinctive prefixes — they use a generic
  // "sk-…" token — so the smart detector falls through to the probe path
  // for them. We add a few well-known prefixes where we have them.
  { prefix: 'nvapi-',              platform: 'nvidia',     label: 'NVIDIA NIM',                 confidence: 'high',   reason: 'starts with "nvapi-"', signupUrl: 'https://build.nvidia.com/settings/api-keys', minLength: 60 }, // (already above; kept here as a safety net)
  { prefix: 'glama-',              platform: 'glama',      label: 'Glama',                      confidence: 'high',   reason: 'starts with "glama-"', signupUrl: 'https://glama.ai', minLength: 30 },
  { prefix: 'featherless-',        platform: 'featherless', label: 'Featherless',               confidence: 'high',   reason: 'starts with "featherless-"', signupUrl: 'https://featherless.ai', minLength: 30 },
  { prefix: 'voyage-',             platform: 'voyage',     label: 'Voyage AI',                  confidence: 'high',   reason: 'starts with "voyage-"', signupUrl: 'https://dash.voyageai.com', minLength: 30 },
  { prefix: 'jina_',               platform: 'jina',       label: 'Jina AI',                    confidence: 'high',   reason: 'starts with "jina_"',   signupUrl: 'https://jina.ai', minLength: 30 },
  { prefix: 'nk-',                 platform: 'nomic',      label: 'Nomic Atlas',                confidence: 'medium', reason: 'starts with "nk-"',     signupUrl: 'https://atlas.nomic.ai', minLength: 30 },

  // ── P-Track Tier 4 (2026-07-20) — prefix table for the freellm.net audit
  // additions. ModelScope publishes a known "ms-" prefix; the rest fall
  // through to the OpenAI-compat probe path (see the "Ambiguous sk- prefix"
  // section below where the new providers are listed as additional probe
  // targets AFTER the existing traffic-ranked providers).
  { prefix: 'ms-',                 platform: 'modelscope', label: 'ModelScope',                 confidence: 'medium', reason: 'starts with "ms-"',     signupUrl: 'https://modelscope.cn/my/myaccesstoken', minLength: 30 },

  // ── Ambiguous "sk-" prefix — needs OpenAI-compat probe to disambiguate ─
  // Listed with decreasing priority by traffic. The detector probes
  // /v1/models on the candidate baseUrl(s) in this order; first 200 wins.
  { prefix: 'sk-',                 platform: 'openai' as Platform,    label: 'OpenAI',                     confidence: 'low', reason: 'OpenAI-style "sk-…" — will probe to confirm', signupUrl: 'https://platform.openai.com/api-keys', minLength: 40, maxLength: 60 },
  { prefix: 'sk-',                 platform: 'together',  label: 'Together AI',                confidence: 'low', reason: 'OpenAI-compat — will probe api.together.xyz', signupUrl: 'https://api.together.xyz/settings/api-keys', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'fireworks', label: 'Fireworks AI',               confidence: 'low', reason: 'OpenAI-compat — will probe api.fireworks.ai', signupUrl: 'https://fireworks.ai/account/api-keys', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'deepinfra', label: 'DeepInfra',                  confidence: 'low', reason: 'OpenAI-compat — will probe api.deepinfra.com', signupUrl: 'https://deepinfra.com/dash/api_keys', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'deepseek',  label: 'DeepSeek',                   confidence: 'low', reason: 'OpenAI-compat — will probe api.deepseek.com', signupUrl: 'https://platform.deepseek.com/api_keys', minLength: 40, maxLength: 60 },
  { prefix: 'sk-',                 platform: 'dashscope', label: 'DashScope (Alibaba Qwen)',   confidence: 'low', reason: 'OpenAI-compat — will probe dashscope.aliyuncs.com', signupUrl: 'https://dashscope.console.aliyun.com/apiKey', minLength: 30, maxLength: 50 },
  { prefix: 'sk-',                 platform: 'aihubmix',  label: 'aihubmix',                   confidence: 'low', reason: 'OpenAI-compat — will probe aihubmix.com', signupUrl: 'https://aihubmix.com/dashboard', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'moonshot-cn', label: 'Moonshot (Kimi, CN)',      confidence: 'low', reason: 'OpenAI-compat — will probe api.moonshot.cn', signupUrl: 'https://platform.moonshot.cn/console/api-keys', minLength: 40, maxLength: 60 },
  { prefix: 'sk-',                 platform: 'friendli',  label: 'Friendli.ai',                confidence: 'low', reason: 'OpenAI-compat — will probe api.friendli.ai', signupUrl: 'https://friendli.ai/dashboard', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'vercel',    label: 'Vercel AI Gateway',          confidence: 'low', reason: 'OpenAI-compat — will probe ai-gateway.vercel.sh', signupUrl: 'https://vercel.com/dashboard/ai-gateway', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'llm7',      label: 'LLM7',                       confidence: 'low', reason: 'OpenAI-compat — will probe api.llm7.io', signupUrl: 'https://llm7.io', minLength: 40, maxLength: 80 },
  // P-Track Tier 4 (2026-07-20) — freellm.net audit additions, listed
  // AFTER the existing traffic-ranked providers so the existing test
  // expectations hold (top match for a generic `sk-` key is still
  // openai/together/…). They show up as alternates in the result list.
  { prefix: 'sk-',                 platform: 'chutes',     label: 'Chutes.ai',                  confidence: 'low', reason: 'OpenAI-compat — will probe api.chutes.ai',     signupUrl: 'https://chutes.ai/',     minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'nebius',     label: 'Nebius',                     confidence: 'low', reason: 'OpenAI-compat — will probe api.studio.nebius.com', signupUrl: 'https://studio.nebius.com/settings/api-keys', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'aion-labs',  label: 'Aion Labs',                  confidence: 'low', reason: 'OpenAI-compat — will probe api.aionlabs.ai',  signupUrl: 'https://www.aionlabs.ai/',     minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'nscale',     label: 'Nscale',                     confidence: 'low', reason: 'OpenAI-compat — will probe inference.api.nscale.com', signupUrl: 'https://console.nscale.com/', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'glhf',       label: 'Glhf.chat',                  confidence: 'low', reason: 'OpenAI-compat — will probe glhf.chat',         signupUrl: 'https://glhf.chat/',          minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'ai21',       label: 'AI21 Labs',                  confidence: 'low', reason: 'OpenAI-compat — will probe api.ai21.com',     signupUrl: 'https://studio.ai21.com/account/api-key', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'sambanova',  label: 'SambaNova (re-added)',       confidence: 'low', reason: 'OpenAI-compat — will probe api.sambanova.ai', signupUrl: 'https://cloud.sambanova.ai/apis', minLength: 40, maxLength: 80 },
  { prefix: 'sk-',                 platform: 'siliconflow', label: 'SiliconFlow (re-added)',     confidence: 'low', reason: 'OpenAI-compat — will probe api.siliconflow.cn', signupUrl: 'https://cloud.siliconflow.cn/account/ak', minLength: 40, maxLength: 80 },
] as const;

/**
 * The order in which the detector probes `/v1/models` to disambiguate an
 * ambiguous `sk-…` token. First baseUrl to return HTTP 200 with a `data`
 * array wins. The probe is bounded: 3 attempts, 3s timeout, fire-and-forget.
 */
export const OPENAI_COMPAT_PROBE_TARGETS: readonly { platform: Platform; baseUrl: string }[] = [
  { platform: 'openai' as Platform,     baseUrl: 'https://api.openai.com/v1' },
  { platform: 'together',   baseUrl: 'https://api.together.xyz/v1' },
  { platform: 'fireworks',  baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { platform: 'deepinfra',  baseUrl: 'https://api.deepinfra.com/v1/openai' },
  { platform: 'deepseek',   baseUrl: 'https://api.deepseek.com' },
  { platform: 'dashscope',  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { platform: 'aihubmix',   baseUrl: 'https://aihubmix.com/v1' },
  { platform: 'moonshot-cn', baseUrl: 'https://api.moonshot.cn/v1' },
  { platform: 'friendli',   baseUrl: 'https://api.friendli.ai/serverless/v1' },
  { platform: 'vercel',     baseUrl: 'https://ai-gateway.vercel.sh/v1' },
  { platform: 'llm7',       baseUrl: 'https://api.llm7.io/v1' },
  // P-Track Tier 4 (2026-07-20) — freellm.net audit additions. Order is
  // least-specific first so the most-trafficked / lowest-cost provider wins
  // for an ambiguous "sk-…".
  { platform: 'modelscope',  baseUrl: 'https://api-inference.modelscope.cn/v1' },
  { platform: 'chutes',      baseUrl: 'https://api.chutes.ai/v1' },
  { platform: 'nebius',      baseUrl: 'https://api.studio.nebius.com/v1' },
  { platform: 'aion-labs',   baseUrl: 'https://api.aionlabs.ai/v1' },
  { platform: 'nscale',      baseUrl: 'https://inference.api.nscale.com/v1' },
  { platform: 'glhf',        baseUrl: 'https://glhf.chat/api/openai/v1' },
  { platform: 'xai',         baseUrl: 'https://api.x.ai/v1' },
  { platform: 'ai21',        baseUrl: 'https://api.ai21.com/studio/v1' },
  { platform: 'sambanova',   baseUrl: 'https://api.sambanova.ai/v1' },
  { platform: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1' },
] as const;
