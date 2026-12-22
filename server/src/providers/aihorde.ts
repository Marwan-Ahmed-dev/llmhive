import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatContent,
  ChatMessage,
  Platform,
} from '@freellmapi/shared/types.js';
import { BaseProvider, notifyResponseHeaders, providerHttpError, type CompletionOptions } from './base.js';

const ANON_KEY = '0000000000';
const MIN_MAX_TOKENS = 16;
const DEFAULT_MAX_TOKENS = 512;
const HORDE_BASE_URL = 'https://oai.aihorde.net/v1';

function estimateTokens(content: ChatContent | undefined): number {
  if (content == null) return 0;
  const text = typeof content === 'string'
    ? content
    : content.map(b => (typeof b === 'string' ? b : (b?.text ?? ''))).join(' ');
  return Math.ceil(text.length / 4);
}

/**
 * AI Horde — free, community-powered volunteer cluster via OpenAI-compat proxy.
 * Keyless by default (uses documented anonymous bearer `0000000000`); a real
 * registered key improves queue priority.
 */
export class AIHordeProvider extends BaseProvider {
  readonly platform: Platform = 'aihorde';
  readonly name = 'AI Horde';
  override keyless = true;

  override get apiBaseUrl(): string {
    return HORDE_BASE_URL;
  }

  private resolveBearer(apiKey: string): string {
    const k = apiKey?.trim();
    if (!k || k === 'no-key' || k === '__keyless__' || k === ANON_KEY) return ANON_KEY;
    return k;
  }

  private synthesizeUsage(messages: ChatMessage[], data: ChatCompletionResponse): void {
    const prompt = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const completion = (data.choices ?? []).reduce((sum, c) => sum + estimateTokens(c.message?.content), 0);
    data.usage = {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
    };
  }

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const body: Record<string, unknown> = {
      model: modelId,
      messages,
      max_tokens: Math.max(MIN_MAX_TOKENS, options?.max_tokens ?? DEFAULT_MAX_TOKENS),
    };
    if (options?.temperature != null) body.temperature = options.temperature;
    if (options?.top_p != null) body.top_p = options.top_p;
    if (options?.stop != null) body.stop = Array.isArray(options.stop) ? options.stop : [options.stop];

    const res = await this.fetchWithTimeout(`${HORDE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.resolveBearer(apiKey)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }, options?.timeoutMs ?? 120_000, options?.signal);

    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as { detail?: string; error?: { message?: string } };
      const msg = err.detail || err.error?.message || res.statusText || `HTTP ${res.status}`;
      throw providerHttpError(res, `${this.name} API error ${res.status}: ${msg}`, err);
    }

    const data = await res.json() as ChatCompletionResponse;
    this.synthesizeUsage(messages, data);
    data._routed_via = { platform: this.platform, model: modelId };
    return data;
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    const data = await this.chatCompletion(apiKey, messages, modelId, options);
    const choice = data.choices?.[0];
    const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
    const base = {
      id: data.id ?? this.makeId(),
      object: 'chat.completion.chunk' as const,
      created: data.created ?? Math.floor(Date.now() / 1000),
      model: modelId,
    };
    yield { ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] };
    if (content) yield { ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] };
    yield { ...base, choices: [{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? 'stop' }] };
  }

  async validateKey(apiKey: string): Promise<boolean> {
    const res = await this.fetchWithTimeout(`${HORDE_BASE_URL}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.resolveBearer(apiKey)}` },
    }, 30_000);
    return res.status !== 401 && res.status !== 403;
  }
}
