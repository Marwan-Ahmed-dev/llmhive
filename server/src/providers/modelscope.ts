import crypto from 'node:crypto';
import { OpenAICompatProvider } from './openai-compat.js';

const MODELSCOPE_BASE_URL = 'https://api-inference.modelscope.cn/v1';
const DEFAULT_VALIDATE_CACHE_MS = 24 * 60 * 60 * 1000;

function validateCacheMs(): number {
  const raw = process.env.MODELSCOPE_VALIDATE_CACHE_MS;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return DEFAULT_VALIDATE_CACHE_MS;
}

/**
 * ModelScope (Alibaba) provider.
 * GET /v1/models returns 200 even for garbage tokens, so validation sends a
 * 1-token chat completion probe and caches successful checks per key hash
 * for 24h (MODELSCOPE_VALIDATE_CACHE_MS) to avoid burning magic-grain quota.
 */
export class ModelScopeProvider extends OpenAICompatProvider {
  private readonly lastValidatedAt = new Map<string, number>();

  constructor() {
    super({
      platform: 'modelscope',
      name: 'ModelScope',
      baseUrl: MODELSCOPE_BASE_URL,
      timeoutMs: 90_000,
    });
  }

  override async validateKey(apiKey: string): Promise<boolean> {
    const cacheMs = validateCacheMs();
    const fp = crypto.createHash('sha256').update(apiKey).digest('hex');
    if (cacheMs > 0) {
      const last = this.lastValidatedAt.get(fp);
      if (last !== undefined && Date.now() - last < cacheMs) return true;
    }

    let modelId = 'Qwen/Qwen2.5-7B-Instruct';
    try {
      const modelsRes = await this.fetchWithTimeout(`${MODELSCOPE_BASE_URL}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      }, 15_000);
      if (modelsRes.ok) {
        const body = await modelsRes.json().catch(() => null) as { data?: Array<{ id?: string }> } | null;
        const first = body?.data?.[0]?.id;
        if (first) modelId = first;
      }
    } catch {
      // Fall back to default model id for the auth check.
    }

    const res = await this.fetchWithTimeout(`${MODELSCOPE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      }),
    }, 30_000);

    if (res.status === 401 || res.status === 403) return false;
    if (res.ok) {
      this.lastValidatedAt.set(fp, Date.now());
      return true;
    }
    // Rate limit / model error still proves auth wasn't rejected.
    return res.status < 500;
  }
}
