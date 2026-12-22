import { OpenAICompatProvider } from './openai-compat.js';
import { providerHttpError } from './base.js';

const DOMESTIC_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';
const GLOBAL_BASE_URL = 'https://api.z.ai/api/paas/v4';

/**
 * Zhipu AI / Z.ai provider with domestic/global console auto-detection.
 * Keys from open.bigmodel.cn and api.z.ai live in separate namespaces;
 * when the domestic endpoint rejects a key with 401/403 during validation,
 * we re-probe api.z.ai and cache global keys in memory for subsequent calls.
 */
export class ZhipuProvider extends OpenAICompatProvider {
  private readonly globalKeys = new Set<string>();

  constructor(opts: { timeoutMs?: number } = {}) {
    super({
      platform: 'zhipu',
      name: 'Zhipu AI',
      baseUrl: DOMESTIC_BASE_URL,
      timeoutMs: opts.timeoutMs ?? 60_000,
    });
  }

  getResolvedBaseUrl(apiKey?: string): string {
    return apiKey && this.globalKeys.has(apiKey) ? GLOBAL_BASE_URL : DOMESTIC_BASE_URL;
  }

  private static apiKeyOf(init: RequestInit): string | undefined {
    const raw = init.headers;
    const auth = raw instanceof Headers
      ? raw.get('authorization')
      : (raw as Record<string, string> | undefined)?.['Authorization']
        ?? (raw as Record<string, string> | undefined)?.['authorization'];
    return auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : undefined;
  }

  private resolveUrl(url: string, init: RequestInit): string {
    if (!url.startsWith(DOMESTIC_BASE_URL)) return url;
    const apiKey = ZhipuProvider.apiKeyOf(init);
    if (!apiKey || !this.globalKeys.has(apiKey)) return url;
    return GLOBAL_BASE_URL + url.slice(DOMESTIC_BASE_URL.length);
  }

  protected override fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs?: number,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    return super.fetchWithTimeout(this.resolveUrl(url, init), init, timeoutMs, externalSignal);
  }

  override async validateKey(apiKey: string): Promise<boolean> {
    this.globalKeys.delete(apiKey);
    const domesticRes = await this.fetchWithTimeout(`${DOMESTIC_BASE_URL}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    }, 30_000);
    if (domesticRes.status !== 401 && domesticRes.status !== 403) {
      return true;
    }

    let globalRes: Response;
    try {
      globalRes = await this.fetchWithTimeout(`${GLOBAL_BASE_URL}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      }, 30_000);
    } catch {
      return false;
    }

    if (globalRes.ok) {
      this.globalKeys.add(apiKey);
      return true;
    }
    if (globalRes.status !== 401 && globalRes.status !== 403) {
      throw providerHttpError(globalRes, `Zhipu global key validation inconclusive (HTTP ${globalRes.status})`);
    }
    return false;
  }
}
