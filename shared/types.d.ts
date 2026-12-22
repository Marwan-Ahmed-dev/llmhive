// ---- Platform & Model Types ----

// Active platforms — must match server/src/providers/index.ts and
// server/src/routes/keys.ts PLATFORMS allowlist.
// Moonshot and MiniMax direct integrations were dropped in migrateModelsV4
// (see server/src/db/index.ts). HuggingFace was dropped in V4 and re-added
// in V13 via the router.huggingface.co Inference Providers meta-router.
// SambaNova was dropped in V23 (free tier permanently retired — 402
// "payment method required" once the one-time $5 trial credit lapses).
// It was re-added in V28 after the freellm.net audit confirmed a recurring
// free tier is live again. SiliconFlow was re-added in V28 for the same
// reason.
export type Platform =
  | 'google'
  | 'groq'
  | 'cerebras'
  | 'nvidia'
  | 'mistral'
  | 'openrouter'
  | 'github'
  | 'cohere'
  | 'cloudflare'
  | 'zhipu'
  | 'ollama'
  | 'kilo'
  | 'pollinations'
  | 'llm7'
  | 'huggingface'
  // OpenCode Zen — OpenAI-compatible gateway. Free promotional models require a
  // free (no-card) account key from opencode.ai/auth; see migrateModelsV18.
  | 'opencode'
  // OVHcloud AI Endpoints — OpenAI-compatible, keyless anonymous tier
  // (2 req/min per IP per model); see migrateModelsV26.
  | 'ovh'
  // Agnes AI (Sapiens AI) — OpenAI-compatible (LiteLLM + vLLM backend). Serves
  // its own proprietary Agnes models; the free key comes from
  // platform.agnes-ai.com (no card).
  | 'agnes'
  // Reka — OpenAI-compatible. Native multimodal models (reka-edge takes
  // image/video); free via a recurring monthly credit grant, key from
  // platform.reka.ai (no card).
  | 'reka'
  // P-Track Tier 1 — Together AI, Fireworks AI, DeepInfra. OpenAI-compatible
  // with signup credits and recurring free tiers. See providers/index.ts.
  | 'together'
  | 'fireworks'
  | 'deepinfra'
  // P-Track Tier 1.5 — Vercel AI Gateway (meta-router, free tier credit)
  // and Perplexity Sonar (grounded chat with live web search).
  | 'vercel'
  | 'perplexity'
  // P-Track Tier 2 — DashScope (Alibaba Qwen), DeepSeek, Moonshot CN (Kimi),
  // aihubmix, Friendli.ai. OpenAI-compatible; free tier via signup credit
  // or recurring grant. ToS reviewed per provider; see server/src/providers/
  // index.ts for the per-provider free-tier notes.
  | 'dashscope'
  | 'deepseek'
  | 'moonshot-cn'
  | 'aihubmix'
  | 'friendli'
  // P-Track Tier 3 (2026-07-19) — additional free / credit-grant aggregators.
  // Each is OpenAI-compatible. ToS reviewed per provider; see the per-provider
  // comments in server/src/providers/index.ts. ToS permissiveness and free-tier
  // quality varies; check the catalog seed in db/migrations.ts for live
  // limits and revisit quarterly.
  | 'novita'
  | 'hyperbolic'
  | 'awanllm'
  | 'glama'
  | 'targon'
  | 'featherless'
  | 'cometapi'
  | 'burn'
  | 'deepbricks'
  | 'aimlapi'
  // P-Track Tier 1.5 — embeddings-only providers with recurring free
  // monthly token grants. Routed through /v1/embeddings only.
  | 'voyage'
  | 'jina'
  | 'nomic'
  // P-Track Tier 4 (2026-07-20) — providers from the freellm.net audit that
  // were not yet in the project. Each is OpenAI-compatible; see
  // server/src/providers/index.ts for the per-provider free-tier notes.
  // ModelScope (Alibaba's model hub) — Qwen / DeepSeek / GLM flagship.
  // Signup requires an Alibaba account or Chinese phone for international
  // users. 2,000 RPD total; <= 500 RPD/model (dynamic).
  | 'modelscope'
  // Chutes.ai — community-powered serverless inference (DeepSeek-R1,
  // Llama 3.1 70B). No hard cap, but availability depends on volunteer
  // capacity. Email-only signup, no card.
  | 'chutes'
  // Nebius — single free Qwen3-235B-A22B model on the free tier.
  | 'nebius'
  // Aion Labs — OpenAI-compatible meta-router for aion-1.0-mini and friends.
  | 'aion-labs'
  // Nscale — European inference provider; Llama 3.3 70B + DeepSeek-R1
  // Distill Llama 70B on the free tier.
  | 'nscale'
  // Glhf.chat — community-supported; serves any HF model by `hf:org/model`
  // id. Models are unlimited (subject to community capacity).
  | 'glhf'
  // xAI (Grok) — official Grok API. Free tier requires a credit card but
  // ships a monthly free token grant. ToS: personal/development use OK.
  | 'xai'
  // AI21 Labs — Jamba Large 1.7 + Jamba Mini 2. Trial credit on signup.
  | 'ai21'
  // Re-added 2026-07-20 after freellm.net audit. SambaNova had its free tier
  // retired in V23 (one-time $5 trial credit lapsed to 402 "payment method
  // required"); the freellm.net listing now shows recurring free model
  // access again. Re-introduce with conservative seed-only catalog; revisit
  // if 402s reappear in V29 audit.
  | 'sambanova'
  // Re-added 2026-07-20 after freellm.net audit. SiliconFlow was dropped in
  // V4 — the only model at the time was an OCR endpoint, not chat. The
  // current roster adds DeepSeek-R1-Distill-Qwen-7B chat + DeepSeek-OCR.
  | 'siliconflow'
  // ── Upstream v0.16.80 chat / gateway / community platforms ──────────────────
  | 'aihorde'
  | 'puter'
  | 'routeway'
  | 'bazaarlink'
  | 'ainative'
  | 'aion'
  | 'requesty'
  | 'navy'
  | 'nara'
  | 'sealion'
  | 'orcarouter'
  | 'unorouter'
  | 'xkiro'
  | 'bai'
  | 'anyapi'
  | 'powertokens'
  | 'cheapllm'
  | 'llmkiwi'
  | 'tokenreply'
  | 'radeon'
  | 'qianfan'
  | 'volcengine'
  | 'longcat'
  | 'xfyun'
  | 'meldport'
  | '60db'
  | 'meganova'
  | 'voidai'
  | 'munito'
  | 'kado'
  | 'lucidity'
  | 'airforce'
  | 'dreamprompting'
  | 'waterfall'
  | 'logfare'
  | 'router9'
  | 'septor'
  | 'clod'
  | 'electronhub'
  | 'experiential'
  | 'freeai'
  | 'freemodel'
  | 'freeinference'
  | 'inferbase'
  | 'simplellm'
  | 'llmtr'
  | 'gizmo'
  | 'blockrun'
  | 'plugsky'
  | 'typhoon'
  | 'iteracompute'
  | 'sail'
  | 'aclide'
  | 'speka'
  | 'kenari'
  | 'kiosapi'
  | 'beatapi'
  | 'apinex'
  | 'onomeo'
  | 'nabh'
  | 'zro'
  | 'novai'
  | 'jamai'
  | 'moondream'
  | 'blaze'
  | 'roboflow'
  | 'silvr'
  | 'apify'
  | 'hfspaces'
  // ── Upstream search APIs ──────────────────────────────────────────────────
  | 'tavily'
  | 'exa'
  | 'firecrawl'
  | 'linkup'
  | 'parallel'
  | 'serpsearch'
  | 'keenable'
  | 'brave'
  | 'outcrawl'
  | 'tinyfish'
  // ── Upstream audio / voice / specialist APIs ──────────────────────────────
  | 'speechify'
  | 'rime'
  | 'speechflow'
  | 'sttai'
  | 'freetts'
  | 'varosity'
  | 'typecast'
  | 'cartesia'
  | 'cloudinary'
  | 'nyckel'
  | 'replicavox'
  // ── Upstream decision-only APIs ───────────────────────────────────────────
  | 'halx'
  | 'aisense'
  | 'classifierdev'
  | 'tanod'
  | 'nutrient'
  // User-configured OpenAI-compatible endpoint (llama.cpp, LM Studio, vLLM,
  // Ollama, any base_url). The endpoint URL lives on the api_keys row; see #117.
  | 'custom';

export interface Model {
  id: number;
  platform: Platform;
  modelId: string;
  displayName: string;
  intelligenceRank: number;
  speedRank: number;
  sizeLabel: string;
  rpmLimit: number | null;
  rpdLimit: number | null;
  tpmLimit: number | null;
  tpdLimit: number | null;
  monthlyTokenBudget: string;
  contextWindow: number | null;
  enabled: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
}

// ---- Quirks ----
// Structured, reusable notes about catalog models. One quirk is applied to many
// models via selector parameters (see quirk_targets / services/quirks.ts).
export type QuirkSeverity = 'info' | 'warning' | 'blocker';

export interface Quirk {
  slug: string;
  title: string;
  body: string;
  severity: QuirkSeverity;
}

export interface QuirkTarget {
  platform: Platform | null;
  modelGlob: string | null;
}

export interface ModelListRow {
  platform: string;
  model_id: string;
  display_name: string;
  context_window: number | null;
  // 1 when the catalog row is enabled. 1 when an enabled key can serve it
  // (enabled AND a matching enabled api_key exists). SQLite returns 0/1.
  enabled: number;
  available: number;
}

export type KeyStatus = 'healthy' | 'rate_limited' | 'invalid' | 'error' | 'unknown';

export interface ApiKey {
  id: number;
  platform: Platform;
  label: string;
  maskedKey: string;
  status: KeyStatus;
  enabled: boolean;
  createdAt: string;
  lastCheckedAt: string | null;
  weight?: number;
  monthlyTokenBudget?: number | null;
  groupLabel?: string | null;
}

export interface ApiKeyCreate {
  platform: Platform;
  key: string;
  label?: string;
}

// ---- Fallback Config ----

export interface FallbackEntry {
  modelId: number;
  platform: Platform;
  displayName: string;
  intelligenceRank: number;
  speedRank: number;
  priority: number;
  enabled: boolean;
}

// ---- OpenAI-Compatible Types ----

export interface ChatToolCallFunction {
  name: string;
  arguments: string;
}

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: ChatToolCallFunction;
  thought_signature?: string;
}

export interface ChatToolFunctionDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: boolean;
}

export interface ChatToolDefinition {
  type: 'function';
  function: ChatToolFunctionDefinition;
}

export type ChatToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | {
    type: 'function';
    function: {
      name: string;
    };
  };

// OpenAI's multimodal envelope: clients like opencode / continue.dev send
// content as an array of typed blocks even for text-only messages, and
// Gemini-lineage agents (Qwen Code, AionUI) send part-style `{ text }` blocks
// with no `type` — plus bare strings inside arrays. We accept all of it on
// the wire and flatten to string for providers that don't support arrays
// (Cohere, Cloudflare). See server/src/lib/content.ts. (#200)
export type ChatContentBlock = string | { type?: string; text?: string; [key: string]: unknown };
export type ChatContent = string | null | ChatContentBlock[];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ChatContent;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
  // The model's thinking trace on an assistant turn. Some thinking models
  // (DeepSeek on OpenCode Zen) require it to be replayed verbatim on the next
  // turn or they 400; the proxy preserves and forwards it. See issue #255.
  reasoning_content?: string;
}

export interface ChatCompletionRequest {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  top_p?: number;
  tools?: ChatToolDefinition[];
  tool_choice?: ChatToolChoice;
  parallel_tool_calls?: boolean;
  response_format?: { type: 'text' | 'json_object' | 'json_schema'; json_schema?: Record<string, unknown> };
  seed?: number;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  reasoning_effort?: 'low' | 'medium' | 'high';
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finish_reason: string | null;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage: TokenUsage;
  _routed_via?: {
    platform: Platform;
    model: string;
  };
}

export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: {
    index: number;
    delta: {
      role?: 'assistant';
      content?: string;
      tool_calls?: ChatToolCall[];
    };
    finish_reason: string | null;
  }[];
  /**
   * Optional. Present on the FINAL chunk when the upstream provider is
   * called with `stream_options.include_usage: true` (OpenAI / OpenAI-compat
   * providers that respect the option). The Anthropic provider can also
   * surface a final usage block on its own message_delta event, which
   * the route adapters pass through. We read this in the streaming paths
   * to populate token accounting for the call.
   */
  usage?: TokenUsage;
}

// ---- Analytics Types ----

export interface AnalyticsSummary {
  totalRequests: number;
  successRate: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  avgLatencyMs: number;
  estimatedCostSavings: number;
}

export interface PlatformStats {
  platform: Platform;
  requests: number;
  successRate: number;
  avgLatencyMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export interface TimelinePoint {
  timestamp: string;
  requests: number;
  successCount: number;
  failureCount: number;
}

export interface RequestLog {
  id: number;
  platform: Platform;
  modelId: string;
  status: 'success' | 'error';
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  error: string | null;
  createdAt: string;
}

// ---- Rate Limit Types ----

export interface RateLimitStatus {
  platform: Platform;
  modelId: string;
  rpm: { used: number; limit: number | null };
  rpd: { used: number; limit: number | null };
  tpm: { used: number; limit: number | null };
  available: boolean;
  nextResetAt: string | null;
}

// ---- Image Generation Types (Phase 11 multi-modal) ----
//
// OpenAI DALL-E compatible shape so the existing OpenAI SDK code that
// calls .images.generate keeps working when pointed at the proxy.

export type ImageSize = '256x256' | '512x512' | '1024x1024' | '1792x1024' | '1024x1792'
export type ImageModel =
  // Pollinations -- anonymous, free, fast
  | 'pollinations-flux'
  | 'pollinations-turbo'
  // HuggingFace Inference API -- free tier with HF token
  | 'huggingface-sdxl'
  | 'huggingface-flux-schnell'
  // fal.ai -- free credits, many models
  | 'fal-flux-schnell'
  | 'fal-flux-dev'
  // Replicate -- pay-per-use, many models
  | 'replicate-sdxl'
  | 'replicate-flux-schnell'

export interface ImageGenerationRequest {
  prompt: string
  model?: ImageModel | string
  n?: number
  size?: ImageSize | string
  quality?: 'standard' | 'hd'
  response_format?: 'url' | 'b64_json'
  user?: string
  // Internal: skip routing and pin a specific platform.
  platform?: ImagePlatform
}

export type ImagePlatform = 'pollinations' | 'huggingface' | 'fal' | 'replicate'

export interface GeneratedImage {
  url?: string
  b64_json?: string
  revised_prompt?: string
}

export interface ImageGenerationResponse {
  created: number
  data: GeneratedImage[]
  model: string
  platform: ImagePlatform
}

// ---- License / Tier Types (Phase 12 SaaS gate) ----

export type LicenseTier = 'free' | 'starter' | 'pro' | 'enterprise'

export interface LicenseStatus {
  tier: LicenseTier
  activatedAt: string | null
  expiresAt: string | null
  features: {
    unlimitedKeys: boolean
    imageGeneration: boolean
    rag: boolean
    eval: boolean
    prioritySupport: boolean
  }
  limits: {
    maxApiKeys: number
    maxRagDocuments: number
    maxEvalCasesPerRun: number
  }
}
