import { OpenAICompatProvider } from './openai-compat.js';

const ANON_BASE_URL = 'https://text.pollinations.ai/openai/v1';
const KEYED_BASE_URL = 'https://gen.pollinations.ai/v1';
const ACCOUNT_KEY_URL = 'https://gen.pollinations.ai/account/key';

/**
 * Pollinations provider supporting BOTH keyless anonymous access (using the
 * sentinel `'no-key'` against `text.pollinations.ai/openai/v1` with NO auth
 * header) and real API keys (against `gen.pollinations.ai/v1` validated via
 * `GET /account/key`, upstream #608).
 */
export class PollinationsProvider extends OpenAICompatProvider {
  constructor() {
    super({
      platform: 'pollinations',
      name: 'Pollinations',
      baseUrl: ANON_BASE_URL,
      keyless: true,
    });
  }

  private static isRealKey(apiKey: string): boolean {
    const k = apiKey?.trim();
    return Boolean(k && k !== 'no-key' && k !== '__keyless__');
  }

  protected override fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs?: number,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    if (url.startsWith(ANON_BASE_URL) && init.headers) {
      const h = init.headers as Record<string, string>;
      if (h['Authorization']?.startsWith('Bearer ')) {
        const key = h['Authorization'].slice(7);
        if (PollinationsProvider.isRealKey(key)) {
          return super.fetchWithTimeout(
            KEYED_BASE_URL + url.slice(ANON_BASE_URL.length),
            init,
            timeoutMs,
            externalSignal,
          );
        }
      }
    }
    return super.fetchWithTimeout(url, init, timeoutMs, externalSignal);
  }

  protected override authHeader(apiKey: string): Record<string, string> {
    return PollinationsProvider.isRealKey(apiKey)
      ? { Authorization: `Bearer ${apiKey.trim()}` }
      : {};
  }

  override async validateKey(apiKey: string): Promise<boolean> {
    if (!PollinationsProvider.isRealKey(apiKey)) {
      const res = await this.fetchWithTimeout(`${ANON_BASE_URL}/models`, { method: 'GET' }, 15_000);
      return res.status !== 401 && res.status !== 403;
    }
    const res = await this.fetchWithTimeout(ACCOUNT_KEY_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    }, 30_000);
    if (res.status === 401) return false;
    if (res.ok || res.status === 402) return true;
    throw new Error(`Pollinations /account/key returned HTTP ${res.status} — key validity inconclusive`);
  }
}
