import crypto from 'node:crypto';
import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatMessage,
  Platform,
} from '@freellmapi/shared/types.js';
import { BaseProvider, notifyResponseHeaders, providerHttpError, type CompletionOptions } from './base.js';

const PUTER_ORIGIN = 'https://api.puter.com';

// Wire ID mappings for verified free Puter chat routes.
const PUTER_PINNED: Record<string, string> = {
  'gpt-6.2-sol': 'infron:openai/gpt-6.2-sol',
  'kimi-k3.1-pro': 'infron:moonshotai/kimi-k3.1-pro',
  'grok-4.7': 'infron:x-ai/grok-4.7',
  'mimo-v2.6-flash': 'infron:xiaomi/mimo-v2.6-flash',
  'longcat-2.0': 'infron:meituan/longcat-2.0',
  'gemma-4-31b-it': 'infron:google/gemma-4-31b-it',
  'gemma-4-26b-a4b': 'infron:google/gemma-4-26b-a4b',
  'step-3.7-flash': 'infron:stepfun/step-3.7-flash',
  'claude-haiku-5.5': 'infron:anthropic/claude-haiku-5.5',
  'gpt-5.6-luna': 'infron:openai/gpt-5.6-luna',
  'nemotron-3-super-120b-a12b': 'infron:nvidia/nemotron-3-super-120b-a12b',
  'gpt-4.1-nano': 'infron:openai/gpt-4.1-nano',
  'qwen3-coder-next': 'infron:qwen/qwen3-coder-next',
  'qwen4-35b-a3b': 'infron:qwen/qwen4-35b-a3b',
  'deepseek-v4.1-flash-1214': 'mistralai:mistralai/deepseek-v4-1-flash-1017',
  'gemini-2.5-flash': 'google:google/gemini-2.5-flash',
  'gemini-3-flash-preview': 'google:google/gemini-3-flash-preview',
  'codestral-2508': 'mistralai:mistralai/codestral-2508',
  'glm-4.7': 'z-ai:z-ai/glm-4.7',
};

function safeCount(v: unknown): number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
}

interface PuterNativeResult {
  message?: {
    role?: string;
    content?: string | Array<{ text?: string }>;
  };
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  finish_reason?: string;
  result?: PuterNativeResult;
}

/**
 * Puter AI provider — routes through api.puter.com/drivers/call using a Puter
 * auth token (validated via /metering/usage). Supports both non-streaming JSON
 * and newline-delimited streaming responses.
 */
export class PuterProvider extends BaseProvider {
  readonly platform: Platform = 'puter';
  readonly name = 'Puter';

  override get apiBaseUrl(): string {
    return PUTER_ORIGIN;
  }

  private async callDriver(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options: CompletionOptions | undefined,
    stream: boolean,
  ): Promise<Response> {
    const driverModel = PUTER_PINNED[modelId] ?? modelId;
    const args: Record<string, unknown> = {
      model: driverModel,
      messages,
      stream,
    };
    if (options?.temperature !== undefined) args.temperature = options.temperature;
    if (options?.max_tokens !== undefined) args.max_tokens = options.max_tokens;
    if (options?.top_p !== undefined) args.top_p = options.top_p;

    const res = await this.fetchWithTimeout(`${PUTER_ORIGIN}/drivers/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        interface: 'puter-chat-completion',
        driver: 'ai-chat',
        method: 'complete',
        args,
      }),
    }, options?.timeoutMs ?? 90_000, options?.signal);

    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as { message?: string; error?: { message?: string } };
      throw providerHttpError(res, `Puter API error ${res.status}: ${err.error?.message ?? err.message ?? res.statusText}`, err);
    }
    return res;
  }

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const res = await this.callDriver(apiKey, messages, modelId, options, false);
    const json = await res.json() as PuterNativeResult;
    const v = json.result ?? json;
    const raw = v.message?.content;
    const content = Array.isArray(raw)
      ? raw.map(x => (typeof x?.text === 'string' ? x.text : '')).join('')
      : (typeof raw === 'string' ? raw : '');
    const promptTokens = safeCount(v.usage?.prompt_tokens);
    const completionTokens = safeCount(v.usage?.completion_tokens);

    return {
      id: `chatcmpl-${crypto.randomUUID()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [{
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: v.finish_reason ?? 'stop',
      }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
      _routed_via: { platform: this.platform, model: modelId },
    };
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    const res = await this.callDriver(apiKey, messages, modelId, options, true);
    const reader = res.body?.getReader();
    if (!reader) throw new Error('Puter: empty stream body');
    const decoder = new TextDecoder();
    const id = `chatcmpl-${crypto.randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    let buf = '';
    let finished = false;
    try {
      yield { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] };
      while (true) {
        const { done, value } = await reader.read();
        buf += decoder.decode(value, { stream: !done });
        const lines = buf.split('\n');
        buf = done ? '' : (lines.pop() ?? '');
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          try {
            const e = JSON.parse(line) as { text?: string; done?: boolean; finish_reason?: string };
            if (typeof e.text === 'string' && e.text.length > 0) {
              yield { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: e.text }, finish_reason: null }] };
            }
            if (e.done || e.finish_reason) {
              finished = true;
              yield { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: e.finish_reason ?? 'stop' }] };
            }
          } catch {
            // Skip malformed NDJSON fragments.
          }
        }
        if (done) break;
      }
      if (!finished) {
        yield { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async validateKey(apiKey: string): Promise<boolean> {
    const res = await this.fetchWithTimeout(`${PUTER_ORIGIN}/metering/usage`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    }, 15_000);
    return res.status !== 401 && res.status !== 403;
  }
}
