import type { Platform } from '@freellmapi/shared/types.js';
import { getAllProviders } from '../providers/index.js';

export type PlatformCategory = 'keyless' | 'chat' | 'gateway' | 'embeddings' | 'search' | 'audio' | 'decision';

export interface PlatformMetadata {
  value: Platform;
  label: string;
  category: PlatformCategory;
  url: string;
  keyless: boolean;
  freeTierSummary: string;
  envVars: string[];
}

const KNOWN_META: Partial<Record<Platform, Omit<PlatformMetadata, 'value' | 'keyless' | 'label'>>> = {
  google: { category: 'chat', url: 'https://aistudio.google.com/apikey', freeTierSummary: 'Gemini free tier (RPM/RPD)', envVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
  groq: { category: 'chat', url: 'https://console.groq.com/keys', freeTierSummary: 'Fast inference free tier', envVars: ['GROQ_API_KEY'] },
  cerebras: { category: 'chat', url: 'https://cloud.cerebras.ai', freeTierSummary: '1M+ tokens/day free', envVars: ['CEREBRAS_API_KEY'] },
  nvidia: { category: 'chat', url: 'https://build.nvidia.com/settings/api-keys', freeTierSummary: '40 RPM trial endpoints', envVars: ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'] },
  mistral: { category: 'chat', url: 'https://console.mistral.ai/api-keys/', freeTierSummary: 'Free experiment tier', envVars: ['MISTRAL_API_KEY'] },
  openrouter: { category: 'gateway', url: 'https://openrouter.ai/keys', freeTierSummary: ':free models pool', envVars: ['OPENROUTER_API_KEY'] },
  github: { category: 'chat', url: 'https://github.com/settings/tokens', freeTierSummary: 'Legacy GitHub Models', envVars: ['GITHUB_MODELS_TOKEN'] },
  cohere: { category: 'chat', url: 'https://dashboard.cohere.com/api-keys', freeTierSummary: 'Trial API key', envVars: ['COHERE_API_KEY'] },
  cloudflare: { category: 'chat', url: 'https://dash.cloudflare.com', freeTierSummary: '10k neurons/day free (account:token)', envVars: ['CLOUDFLARE_API_KEY', 'CF_AI_TOKEN'] },
  zhipu: { category: 'chat', url: 'https://z.ai/manage-apikey/apikey-list', freeTierSummary: 'GLM Flash free models (CN/Global)', envVars: ['ZHIPU_API_KEY', 'ZAI_API_KEY'] },
  ollama: { category: 'chat', url: 'https://ollama.com/settings/keys', freeTierSummary: 'Ollama Cloud free session caps', envVars: ['OLLAMA_API_KEY'] },
  kilo: { category: 'keyless', url: 'https://app.kilo.ai', freeTierSummary: '200 req/hr anonymous :free', envVars: ['KILO_API_KEY'] },
  pollinations: { category: 'keyless', url: 'https://pollinations.ai', freeTierSummary: 'Anonymous + keyed pollen tier', envVars: ['POLLINATIONS_API_KEY'] },
  ovh: { category: 'keyless', url: 'https://endpoints.ai.cloud.ovh.net', freeTierSummary: 'Anonymous ~2 RPM/model', envVars: ['OVH_AI_KEY'] },
  aihorde: { category: 'keyless', url: 'https://aihorde.net', freeTierSummary: 'Community volunteer cluster (no key)', envVars: ['AIHORDE_API_KEY'] },
  llm7: { category: 'gateway', url: 'https://llm7.io', freeTierSummary: '100 req/hr free tier', envVars: ['LLM7_API_KEY'] },
  huggingface: { category: 'gateway', url: 'https://huggingface.co/settings/tokens', freeTierSummary: '$0.10/mo router credit', envVars: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'] },
  opencode: { category: 'gateway', url: 'https://opencode.ai/auth', freeTierSummary: 'Promo free models', envVars: ['OPENCODE_API_KEY'] },
  agnes: { category: 'chat', url: 'https://platform.agnes-ai.com', freeTierSummary: 'Promotional $0 Agnes models', envVars: ['AGNES_API_KEY'] },
  reka: { category: 'chat', url: 'https://platform.reka.ai', freeTierSummary: 'Reka multimodal API', envVars: ['REKA_API_KEY'] },
  puter: { category: 'gateway', url: 'https://puter.com', freeTierSummary: 'Puter free chat routes', envVars: ['PUTER_API_KEY'] },
  meldport: { category: 'gateway', url: 'https://meldport.com', freeTierSummary: 'Promo-funded :free routes', envVars: ['MELDPORT_API_KEY'] },
  '60db': { category: 'gateway', url: 'https://60db.ai', freeTierSummary: 'Verified Free workspace credits', envVars: ['SIXTYDB_API_KEY'] },
  together: { category: 'gateway', url: 'https://api.together.xyz/settings/api-keys', freeTierSummary: 'Signup credits / free serverless', envVars: ['TOGETHER_API_KEY'] },
  fireworks: { category: 'gateway', url: 'https://fireworks.ai/account/api-keys', freeTierSummary: 'Signup credits', envVars: ['FIREWORKS_API_KEY'] },
  deepinfra: { category: 'gateway', url: 'https://deepinfra.com/dash/api_keys', freeTierSummary: 'Free credits', envVars: ['DEEPINFRA_API_KEY'] },
  vercel: { category: 'gateway', url: 'https://vercel.com/dashboard/ai-gateway', freeTierSummary: '$5/mo free credit', envVars: ['VERCEL_AI_GATEWAY_KEY', 'AI_GATEWAY_API_KEY'] },
  perplexity: { category: 'chat', url: 'https://www.perplexity.ai/settings/api', freeTierSummary: 'Search-grounded Sonar API', envVars: ['PERPLEXITY_API_KEY', 'PPLX_API_KEY'] },
  dashscope: { category: 'chat', url: 'https://dashscope.console.aliyun.com/apiKey', freeTierSummary: 'Qwen free tier quota', envVars: ['DASHSCOPE_API_KEY'] },
  deepseek: { category: 'chat', url: 'https://platform.deepseek.com/api_keys', freeTierSummary: 'DeepSeek API', envVars: ['DEEPSEEK_API_KEY'] },
  'moonshot-cn': { category: 'chat', url: 'https://platform.moonshot.cn/console/api-keys', freeTierSummary: 'Kimi CN API', envVars: ['MOONSHOT_API_KEY'] },
  aihubmix: { category: 'gateway', url: 'https://aihubmix.com/dashboard', freeTierSummary: 'Free credits aggregator', envVars: ['AIHUBMIX_API_KEY'] },
  friendli: { category: 'gateway', url: 'https://friendli.ai/dashboard', freeTierSummary: 'Signup credits', envVars: ['FRIENDLI_TOKEN', 'FRIENDLI_API_KEY'] },
  novita: { category: 'gateway', url: 'https://novita.ai/settings', freeTierSummary: 'Free credits', envVars: ['NOVITA_API_KEY'] },
  hyperbolic: { category: 'gateway', url: 'https://app.hyperbolic.xyz/settings', freeTierSummary: 'Signup credits', envVars: ['HYPERBOLIC_API_KEY'] },
  awanllm: { category: 'gateway', url: 'https://awanllm.com', freeTierSummary: 'Monthly token grant', envVars: ['AWANLLM_API_KEY'] },
  glama: { category: 'gateway', url: 'https://glama.ai', freeTierSummary: 'Rate-limited free tier', envVars: ['GLAMA_API_KEY'] },
  targon: { category: 'gateway', url: 'https://targon.com', freeTierSummary: 'Free credits', envVars: ['TARGON_API_KEY'] },
  featherless: { category: 'gateway', url: 'https://featherless.ai', freeTierSummary: 'Token grants', envVars: ['FEATHERLESS_API_KEY'] },
  cometapi: { category: 'gateway', url: 'https://cometapi.com/dashboard', freeTierSummary: 'Signup credits', envVars: ['COMETAPI_API_KEY'] },
  burn: { category: 'gateway', url: 'https://burn.cloud', freeTierSummary: 'Token grants', envVars: ['BURN_API_KEY'] },
  deepbricks: { category: 'gateway', url: 'https://deepbricks.ai', freeTierSummary: 'Free credits', envVars: ['DEEPBRICKS_API_KEY'] },
  aimlapi: { category: 'gateway', url: 'https://aimlapi.com/app', freeTierSummary: 'Free credits', envVars: ['AIMLAPI_KEY'] },
  modelscope: { category: 'chat', url: 'https://modelscope.cn/my/myaccesstoken', freeTierSummary: 'Daily magic-grain quota (CN bind)', envVars: ['MODELSCOPE_API_KEY'] },
  chutes: { category: 'gateway', url: 'https://chutes.ai', freeTierSummary: 'Community serverless', envVars: ['CHUTES_API_KEY'] },
  nebius: { category: 'chat', url: 'https://studio.nebius.com/settings/api-keys', freeTierSummary: 'Free credits / Qwen3', envVars: ['NEBIUS_API_KEY'] },
  'aion-labs': { category: 'chat', url: 'https://www.aionlabs.ai', freeTierSummary: 'Free Aion models', envVars: ['AION_LABS_API_KEY'] },
  nscale: { category: 'chat', url: 'https://console.nscale.com', freeTierSummary: 'EU free tier', envVars: ['NSCALE_API_KEY'] },
  glhf: { category: 'gateway', url: 'https://glhf.chat', freeTierSummary: 'Community HF models', envVars: ['GLHF_API_KEY'] },
  xai: { category: 'chat', url: 'https://console.x.ai', freeTierSummary: 'Grok API monthly credit', envVars: ['XAI_API_KEY'] },
  ai21: { category: 'chat', url: 'https://studio.ai21.com/account/api-key', freeTierSummary: 'Trial credit grant', envVars: ['AI21_API_KEY'] },
  sambanova: { category: 'chat', url: 'https://cloud.sambanova.ai/apis', freeTierSummary: 'Fast Llama/DeepSeek tier', envVars: ['SAMBANOVA_API_KEY'] },
  siliconflow: { category: 'gateway', url: 'https://cloud.siliconflow.cn/account/ak', freeTierSummary: 'Free chat & media credits', envVars: ['SILICONFLOW_API_KEY'] },
  routeway: { category: 'gateway', url: 'https://routeway.ai', freeTierSummary: 'Free :free pool (~5 RPM)', envVars: ['ROUTEWAY_API_KEY'] },
  bazaarlink: { category: 'gateway', url: 'https://bazaarlink.ai', freeTierSummary: 'Free auto:free route', envVars: ['BAZAARLINK_API_KEY'] },
  requesty: { category: 'gateway', url: 'https://requesty.ai', freeTierSummary: '200 req/day free pool', envVars: ['REQUESTY_API_KEY'] },
  navy: { category: 'gateway', url: 'https://api.navy', freeTierSummary: '150K tokens/day, 20 RPM', envVars: ['NAVY_API_KEY'] },
  nara: { category: 'gateway', url: 'https://router.bynara.id', freeTierSummary: 'Daily free plan routes', envVars: ['NARA_API_KEY'] },
  sealion: { category: 'chat', url: 'https://sea-lion.ai', freeTierSummary: '10 RPM free tier', envVars: ['SEALION_API_KEY'] },
  orcarouter: { category: 'gateway', url: 'https://orcarouter.ai', freeTierSummary: 'Recurring $0 aliases', envVars: ['ORCAROUTER_API_KEY'] },
  unorouter: { category: 'gateway', url: 'https://unorouter.com', freeTierSummary: ':free models', envVars: ['UNOROUTER_API_KEY'] },
  xkiro: { category: 'gateway', url: 'https://xkiro.com', freeTierSummary: '5M tokens/day free models', envVars: ['XKIRO_API_KEY'] },
  anyapi: { category: 'gateway', url: 'https://anyapi.ai', freeTierSummary: '100K tokens/day free tier', envVars: ['ANYAPI_API_KEY'] },
  powertokens: { category: 'gateway', url: 'https://powertokens.ai', freeTierSummary: 'Free glm-4.7-flash', envVars: ['POWERTOKENS_API_KEY'] },
  cheapllm: { category: 'gateway', url: 'https://cheapllm.shop', freeTierSummary: 'Permanent free hourly quota', envVars: ['CHEAPLLM_API_KEY'] },
  llmkiwi: { category: 'gateway', url: 'https://llm.kiwi', freeTierSummary: '20 RPM free auto/hrllm', envVars: ['LLMKIWI_API_KEY'] },
  tokenreply: { category: 'gateway', url: 'https://tokenreply.com', freeTierSummary: 'Mixed free relay', envVars: ['TOKENREPLY_API_KEY'] },
  radeon: { category: 'chat', url: 'https://developer.amd.com.cn', freeTierSummary: 'AMD Radeon Cloud free public API', envVars: ['RADEON_API_KEY'] },
  qianfan: { category: 'chat', url: 'https://qianfan.baidubce.com', freeTierSummary: 'ERNIE Speed/Lite/Tiny free (CN)', envVars: ['QIANFAN_API_KEY'] },
  volcengine: { category: 'chat', url: 'https://console.volcengine.com', freeTierSummary: '2M tokens/day/model (CN)', envVars: ['VOLCENGINE_API_KEY', 'ARK_API_KEY'] },
  longcat: { category: 'chat', url: 'https://longcat.chat', freeTierSummary: 'Daily free quota (global email)', envVars: ['LONGCAT_API_KEY'] },
  xfyun: { category: 'chat', url: 'https://console.xfyun.cn', freeTierSummary: 'Spark Lite free (CN)', envVars: ['XFYUN_API_KEY'] },
  voyage: { category: 'embeddings', url: 'https://dash.voyageai.com', freeTierSummary: '200M free tokens/mo', envVars: ['VOYAGE_API_KEY'] },
  jina: { category: 'embeddings', url: 'https://jina.ai/embeddings', freeTierSummary: '1M free tokens/mo + Rerank', envVars: ['JINA_API_KEY'] },
  nomic: { category: 'embeddings', url: 'https://atlas.nomic.ai', freeTierSummary: '1M free tokens/mo', envVars: ['NOMIC_API_KEY'] },
  tavily: { category: 'search', url: 'https://tavily.com', freeTierSummary: '1k free searches/mo', envVars: ['TAVILY_API_KEY'] },
  exa: { category: 'search', url: 'https://exa.ai', freeTierSummary: 'Free search credits', envVars: ['EXA_API_KEY'] },
  firecrawl: { category: 'search', url: 'https://firecrawl.dev', freeTierSummary: 'Free crawl credits', envVars: ['FIRECRAWL_API_KEY'] },
  linkup: { category: 'search', url: 'https://linkup.so', freeTierSummary: 'Free search tier', envVars: ['LINKUP_API_KEY'] },
  parallel: { category: 'keyless', url: 'https://parallel.ai', freeTierSummary: 'Keyless MCP web search', envVars: ['PARALLEL_API_KEY'] },
  keenable: { category: 'keyless', url: 'https://keenable.ai', freeTierSummary: 'Keyless public search', envVars: ['KEENABLE_API_KEY'] },
  brave: { category: 'search', url: 'https://brave.com/search/api/', freeTierSummary: 'Free Brave Search API', envVars: ['BRAVE_API_KEY', 'BRAVE_SEARCH_API_KEY'] },
  speechify: { category: 'audio', url: 'https://speechify.ai', freeTierSummary: 'TTS API', envVars: ['SPEECHIFY_API_KEY'] },
  rime: { category: 'audio', url: 'https://rime.ai', freeTierSummary: 'Voice API', envVars: ['RIME_API_KEY'] },
  sttai: { category: 'keyless', url: 'https://stt.ai', freeTierSummary: 'Opt-in keyless transcription', envVars: ['STTAI_API_KEY'] },
  halx: { category: 'decision', url: 'https://freellmapi.co', freeTierSummary: 'Keyless decision model', envVars: [] },
  aisense: { category: 'decision', url: 'https://freellmapi.co', freeTierSummary: 'Keyless decision model', envVars: [] },
  classifierdev: { category: 'decision', url: 'https://freellmapi.co', freeTierSummary: 'Keyless decision model', envVars: [] },
  tanod: { category: 'decision', url: 'https://tanod.dev', freeTierSummary: 'Keyless decision model', envVars: [] },
};

const SEARCH_SET = new Set(['tavily', 'exa', 'firecrawl', 'linkup', 'parallel', 'serpsearch', 'keenable', 'brave', 'outcrawl', 'tinyfish']);
const AUDIO_SET = new Set(['speechify', 'rime', 'speechflow', 'sttai', 'freetts', 'varosity', 'typecast', 'cartesia', 'cloudinary', 'nyckel', 'replicavox']);
const DECISION_SET = new Set(['halx', 'aisense', 'classifierdev', 'tanod', 'nutrient']);
const EMBEDDING_PLATFORMS: readonly { platform: Platform; name: string }[] = [
  { platform: 'voyage', name: 'Voyage AI' },
  { platform: 'jina', name: 'Jina AI' },
  { platform: 'nomic', name: 'Nomic Atlas' },
];

export function getSupportedPlatforms(): PlatformMetadata[] {
  const seen = new Set<string>();
  const out: PlatformMetadata[] = [];

  for (const p of getAllProviders()) {
    if (p.platform === 'custom' || seen.has(p.platform)) continue;
    seen.add(p.platform);
    const known = KNOWN_META[p.platform];
    const defaultCategory: PlatformCategory = p.keyless
      ? (DECISION_SET.has(p.platform) ? 'decision' : 'keyless')
      : SEARCH_SET.has(p.platform)
        ? 'search'
        : AUDIO_SET.has(p.platform)
          ? 'audio'
          : DECISION_SET.has(p.platform)
            ? 'decision'
            : 'gateway';
    out.push({
      value: p.platform,
      label: p.name,
      category: known?.category ?? defaultCategory,
      url: known?.url ?? '',
      keyless: p.keyless,
      freeTierSummary: known?.freeTierSummary ?? (p.keyless ? 'No API key required' : 'Upstream free-tier catalog'),
      envVars: known?.envVars ?? [`${p.platform.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`],
    });
  }

  for (const e of EMBEDDING_PLATFORMS) {
    if (seen.has(e.platform)) continue;
    seen.add(e.platform);
    const known = KNOWN_META[e.platform];
    out.push({
      value: e.platform,
      label: e.name,
      category: 'embeddings',
      url: known?.url ?? '',
      keyless: false,
      freeTierSummary: known?.freeTierSummary ?? 'Free embeddings tier',
      envVars: known?.envVars ?? [],
    });
  }

  return out;
}

export function getSupportedPlatformIds(): Platform[] {
  return [...getSupportedPlatforms().map(p => p.value), 'custom'];
}

export function getEnvVarToPlatformMap(): Map<string, Platform> {
  const map = new Map<string, Platform>();
  for (const p of getSupportedPlatforms()) {
    for (const envName of p.envVars) {
      map.set(envName.toUpperCase(), p.value);
    }
  }
  return map;
}

export function parseEnvKeys(envText: string): Array<{ envVar: string; platform: Platform | null; value: string }> {
  const map = getEnvVarToPlatformMap();
  const entries: Array<{ envVar: string; platform: Platform | null; value: string }> = [];
  for (const rawLine of envText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/i, '').trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!key || !val) continue;
    const platform = map.get(key.toUpperCase()) ?? null;
    entries.push({ envVar: key, platform, value: val });
  }
  return entries;
}
