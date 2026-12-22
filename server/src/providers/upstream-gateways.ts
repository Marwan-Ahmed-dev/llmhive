import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatMessage,
  Platform,
} from '@freellmapi/shared/types.js';
import { BaseProvider, type CompletionOptions } from './base.js';
import { OpenAICompatProvider } from './openai-compat.js';

/**
 * Lightweight registration stub for non-chat upstream platforms (search, audio,
 * voice, decision, specialist) so `hasProvider()` returns true for every
 * platform in the signed catalog and their API keys can be stored, managed,
 * and health-checked uniformly from `/api/keys`.
 */
export class SpecialistStubProvider extends BaseProvider {
  readonly platform: Platform;
  readonly name: string;
  private readonly validateUrl?: string;

  constructor(opts: { platform: Platform; name: string; keyless?: boolean; validateUrl?: string }) {
    super();
    this.platform = opts.platform;
    this.name = opts.name;
    this.keyless = opts.keyless ?? false;
    this.validateUrl = opts.validateUrl;
  }

  async chatCompletion(
    _apiKey: string,
    _messages: ChatMessage[],
    _modelId: string,
    _options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const err = new Error(`${this.name} is a specialist (non-chat) platform`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  // eslint-disable-next-line require-yield
  async *streamChatCompletion(): AsyncGenerator<ChatCompletionChunk> {
    const err = new Error(`${this.name} is a specialist (non-chat) platform`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  async validateKey(apiKey: string): Promise<boolean> {
    if (this.keyless) return true;
    if (!this.validateUrl) return apiKey.trim().length > 0;
    const res = await this.fetchWithTimeout(this.validateUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    }, 15_000);
    return res.status !== 401 && res.status !== 403;
  }
}

export interface UpstreamGatewaySpec {
  platform: Platform;
  name: string;
  baseUrl: string;
  timeoutMs?: number;
  validateUrl?: string;
  keyless?: boolean;
  forceSingleToolCall?: boolean;
  userAgent?: string;
}

/** OpenAI-compatible gateways imported from upstream freellmapi v0.16.80. */
export const UPSTREAM_OPENAI_GATEWAYS: readonly UpstreamGatewaySpec[] = [
  { platform: 'routeway', name: 'Routeway', baseUrl: 'https://api.routeway.ai/v1', userAgent: 'Mozilla/5.0 FreeLLMAPI/1.0' },
  { platform: 'bazaarlink', name: 'BazaarLink', baseUrl: 'https://bazaarlink.ai/api/v1' },
  { platform: 'ainative', name: 'AINative Studio', baseUrl: 'https://api.ainative.studio/api/v1' },
  { platform: 'aion', name: 'Aion Labs', baseUrl: 'https://api.aionlabs.ai/v1' },
  { platform: 'requesty', name: 'Requesty', baseUrl: 'https://router.requesty.ai/v1' },
  { platform: 'navy', name: 'NavyAI', baseUrl: 'https://api.navy/v1', userAgent: 'FreeLLMAPI/1.0' },
  { platform: 'nara', name: 'NaraRouter', baseUrl: 'https://router.bynara.id/v1' },
  { platform: 'sealion', name: 'SEA-LION', baseUrl: 'https://api.sea-lion.ai/v1' },
  { platform: 'orcarouter', name: 'OrcaRouter', baseUrl: 'https://api.orcarouter.ai/v1' },
  { platform: 'unorouter', name: 'UnoRouter', baseUrl: 'https://api.unorouter.com/v1' },
  { platform: 'xkiro', name: 'xKiro', baseUrl: 'https://api.xkiro.com/v1', validateUrl: 'https://api.xkiro.com/v1/usage' },
  { platform: 'bai', name: 'B.AI', baseUrl: 'https://api.b.ai/v1' },
  { platform: 'anyapi', name: 'AnyAPI', baseUrl: 'https://api.anyapi.ai/v1' },
  { platform: 'powertokens', name: 'PowerTokens', baseUrl: 'https://api.powertokens.ai/v1' },
  { platform: 'cheapllm', name: 'cheapllm.shop', baseUrl: 'https://cheapllm.shop/v1', timeoutMs: 180_000 },
  { platform: 'llmkiwi', name: 'LLM.kiwi', baseUrl: 'https://api.llm.kiwi/v1' },
  { platform: 'tokenreply', name: 'TokenReply', baseUrl: 'https://api.tokenreply.com/v1', timeoutMs: 60_000 },
  { platform: 'radeon', name: 'AMD Radeon Cloud', baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', forceSingleToolCall: true, timeoutMs: 600_000 },
  { platform: 'qianfan', name: 'Baidu Qianfan', baseUrl: 'https://qianfan.baidubce.com/v2' },
  { platform: 'volcengine', name: 'Volcengine Ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
  { platform: 'longcat', name: 'LongCat', baseUrl: 'https://api.longcat.chat/openai/v1' },
  { platform: 'xfyun', name: 'iFlytek Spark', baseUrl: 'https://spark-api-open.xf-yun.com/v1' },
  { platform: 'lucidity', name: 'Lucidity Composite', baseUrl: 'https://composite.lucidity.sh/v1' },
  { platform: 'airforce', name: 'Api.Airforce', baseUrl: 'https://api.airforce/v1' },
  { platform: 'dreamprompting', name: 'DreamPrompting', baseUrl: 'https://dreamprompting.com/api/v1' },
  { platform: 'waterfall', name: 'Waterfall', baseUrl: 'https://api.getwaterfall.org/v1' },
  { platform: 'logfare', name: 'Logfare', baseUrl: 'https://logfare.ai/v1' },
  { platform: 'router9', name: 'Router9', baseUrl: 'https://api.router9.com/v1' },
  { platform: 'septor', name: 'Septor Labs', baseUrl: 'https://api.septorlabs.com/v1' },
  { platform: 'clod', name: 'CLōD', baseUrl: 'https://api.clod.io/v1' },
  { platform: 'electronhub', name: 'ElectronHub', baseUrl: 'https://api.electronhub.ai/v1' },
  { platform: 'experiential', name: 'Experiential Labs', baseUrl: 'https://api.experientiallabs.ai/v1' },
  { platform: 'freeinference', name: 'FreeInference', baseUrl: 'https://freeinference.org/v1' },
  { platform: 'freemodel', name: 'FreeModel', baseUrl: 'https://freemodel.in/v1' },
  { platform: 'inferbase', name: 'Inferbase', baseUrl: 'https://api.inferbase.ai/v1', validateUrl: 'https://api.inferbase.ai/api/v1/inference/credits' },
  { platform: 'simplellm', name: 'SimpleLLM', baseUrl: 'https://api.simplellm.eu/v1' },
  { platform: 'llmtr', name: 'LLMTR', baseUrl: 'https://llmtr.com/v1' },
  { platform: 'gizmo', name: 'Gizmo', baseUrl: 'https://api.gizmoplatforms.com/api/v1' },
  { platform: 'blockrun', name: 'BlockRun', baseUrl: 'https://api.blockrun.ai/v1' },
  { platform: 'plugsky', name: 'Plugsky', baseUrl: 'https://plugsky.com/v1' },
  { platform: 'typhoon', name: 'Typhoon', baseUrl: 'https://api.opentyphoon.ai/v1' },
  { platform: 'iteracompute', name: 'IteraCompute', baseUrl: 'https://api.iteracompute.com/v1', timeoutMs: 120_000 },
  { platform: 'sail', name: 'Sail Research', baseUrl: 'https://api.sailresearch.com/v1', timeoutMs: 120_000 },
  { platform: 'aclide', name: 'Aclide', baseUrl: 'https://aclide.com/v1' },
  { platform: 'speka', name: 'Speka', baseUrl: 'https://speka.me/v1' },
  { platform: 'kenari', name: 'Kenari', baseUrl: 'https://kenari.id/v1' },
  { platform: 'kiosapi', name: 'KiosAPI', baseUrl: 'https://api.kiosapi.id/v1', timeoutMs: 90_000 },
  { platform: 'beatapi', name: 'BeatAPI', baseUrl: 'https://api.beatapi.io/v1' },
  { platform: 'apinex', name: 'APINex', baseUrl: 'https://api.apinex.bond/v1', validateUrl: 'https://api.apinex.bond/v1/balance' },
  { platform: 'onomeo', name: 'onomeo', baseUrl: 'https://onomeo.com/v1' },
  { platform: 'nabh', name: 'nabh.cloud', baseUrl: 'https://api.nabh.cloud/v1' },
  { platform: 'zro', name: 'Zro (MoonMath.ai)', baseUrl: 'https://zro.moonmath.ai/v1' },
  { platform: 'novai', name: 'NovAI', baseUrl: 'https://aiapi-pro.com/v1' },
  { platform: 'jamai', name: 'JamAI Base', baseUrl: 'https://api.jamaibase.com/api/v1' },
  { platform: 'moondream', name: 'Moondream', baseUrl: 'https://api.moondream.ai/v1' },
  { platform: 'blaze', name: 'BlazeAPI', baseUrl: 'https://api.blazeapi.org/paid/v1', validateUrl: 'https://api.blazeapi.org/paid/v1/usage' },
  { platform: 'silvr', name: 'SilvR AI', baseUrl: 'https://api.silvrai.net/v1' },
  { platform: 'nutrient', name: 'Nutrient', baseUrl: 'https://api.nutrient.io/ai/v1' },
];

/** Non-chat specialist platforms (search, audio, media, decision) for catalog compatibility. */
export const UPSTREAM_SPECIALIST_PROVIDERS: readonly {
  platform: Platform;
  name: string;
  keyless?: boolean;
  validateUrl?: string;
}[] = [
  // Search
  { platform: 'tavily', name: 'Tavily' },
  { platform: 'exa', name: 'Exa' },
  { platform: 'firecrawl', name: 'Firecrawl' },
  { platform: 'linkup', name: 'Linkup' },
  { platform: 'parallel', name: 'Parallel', keyless: true },
  { platform: 'serpsearch', name: 'SerpSearch' },
  { platform: 'keenable', name: 'Keenable', keyless: true },
  { platform: 'brave', name: 'Brave Search' },
  { platform: 'outcrawl', name: 'Outcrawl' },
  { platform: 'tinyfish', name: 'TinyFish' },
  // Audio / Voice / Media / Specialist
  { platform: 'freeai', name: 'Free.ai' },
  { platform: 'roboflow', name: 'Roboflow' },
  { platform: 'apify', name: 'Apify' },
  { platform: 'hfspaces', name: 'HuggingFace Spaces', keyless: true },
  { platform: 'speechify', name: 'Speechify', validateUrl: 'https://api.speechify.ai/v1/workspaces/current/entitlements' },
  { platform: 'rime', name: 'Rime' },
  { platform: 'speechflow', name: 'SpeechFlow' },
  { platform: 'sttai', name: 'STT.ai', keyless: true },
  { platform: 'freetts', name: 'FreeTTS' },
  { platform: 'varosity', name: 'Varosity', validateUrl: 'https://varosity.ai/api/v1/credits/balance' },
  { platform: 'typecast', name: 'Typecast' },
  { platform: 'cartesia', name: 'Cartesia' },
  { platform: 'cloudinary', name: 'Cloudinary' },
  { platform: 'nyckel', name: 'Nyckel' },
  { platform: 'replicavox', name: 'Replicavox' },
  // Decision-only (keyless)
  { platform: 'halx', name: 'HAL-X', keyless: true },
  { platform: 'aisense', name: 'AI SENSE', keyless: true },
  { platform: 'classifierdev', name: 'classifier.dev', keyless: true },
  { platform: 'tanod', name: 'Tanod', keyless: true },
];

export function createUpstreamProviders(): BaseProvider[] {
  return [
    ...UPSTREAM_OPENAI_GATEWAYS.map(spec => new OpenAICompatProvider(spec)),
    ...UPSTREAM_SPECIALIST_PROVIDERS.map(spec => new SpecialistStubProvider(spec)),
  ];
}
