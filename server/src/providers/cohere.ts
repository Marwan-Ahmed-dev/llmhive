import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
} from '@freellmapi/shared/types.js';
import { BaseProvider, providerHttpError, notifyResponseHeaders, type CompletionOptions } from './base.js';
import { flattenMessageContent } from '../lib/content.js';

const API_BASE = 'https://api.cohere.ai/compatibility/v1';

function sanitizeCohereMessages(messages: ChatMessage[], modelId: string): ChatMessage[] {
  const flat = flattenMessageContent(messages);
  const isReasoning = modelId.toLowerCase().includes('reasoning');
  if (isReasoning) return flat;
  return flat.map((m) => {
    const copy = { ...(m as unknown as Record<string, unknown>) };
    delete copy.thinking;
    delete copy.reasoning_content;
    delete copy.reasoning;
    if (Array.isArray(copy.content)) {
      const kept = (copy.content as Array<Record<string, unknown>>).filter(
        (b) => !(b && typeof b === 'object' && (b.type === 'thinking' || b.type === 'redacted_thinking')),
      );
      copy.content = kept.length > 0 ? kept : '';
    }
    return copy as unknown as ChatMessage;
  });
}

function clampCohereMaxTokens(maxTokens: number | undefined, modelId: string): number | undefined {
  if (maxTokens === undefined || maxTokens === null) return undefined;
  const lower = modelId.toLowerCase();
  const limit = lower.includes('command-a') ? 8192 : 4096;
  return Math.min(maxTokens, limit);
}

function normalizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeSchemaNode);
  if (!node || typeof node !== 'object') return node;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.find((t) => typeof t === 'string' && t !== 'null');
      copy[k] = typeof nonNull === 'string' ? nonNull : 'string';
    } else {
      copy[k] = normalizeSchemaNode(v);
    }
  }
  return copy;
}

function sanitizeCohereTools(tools: CompletionOptions['tools']): CompletionOptions['tools'] {
  if (!Array.isArray(tools) || tools.length === 0) return tools;
  return tools.map((t) => {
    const fn = t?.function;
    if (!fn || !fn.parameters) return t;
    return {
      ...t,
      function: {
        ...fn,
        parameters: normalizeSchemaNode(fn.parameters) as Record<string, unknown>,
      },
    };
  });
}

export class CohereProvider extends BaseProvider {
  readonly platform = 'cohere' as const;
  readonly name = 'Cohere';

  override get apiBaseUrl(): string {
    return API_BASE;
  }

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const body: Record<string, unknown> = {
      model: modelId,
      messages: sanitizeCohereMessages(messages, modelId),
      temperature: options?.temperature,
      max_tokens: clampCohereMaxTokens(options?.max_tokens, modelId),
      top_p: options?.top_p,
      tools: sanitizeCohereTools(options?.tools),
      tool_choice: options?.tool_choice,
    };

    const res = await this.fetchWithTimeout(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }, options?.timeoutMs ?? 15000, options?.signal);

    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw providerHttpError(res, `Cohere API error ${res.status}: ${(err as any).error?.message ?? res.statusText}`, err);
    }

    const data = await res.json() as ChatCompletionResponse;
    data._routed_via = { platform: 'cohere', model: modelId };
    return data;
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    const body: Record<string, unknown> = {
      model: modelId,
      messages: sanitizeCohereMessages(messages, modelId),
      temperature: options?.temperature,
      max_tokens: clampCohereMaxTokens(options?.max_tokens, modelId),
      top_p: options?.top_p,
      tools: sanitizeCohereTools(options?.tools),
      tool_choice: options?.tool_choice,
      stream: true,
    };

    const res = await this.fetchWithTimeout(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }, options?.timeoutMs ?? 15000, options?.signal);

    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw providerHttpError(res, `Cohere API error ${res.status}: ${(err as any).error?.message ?? res.statusText}`, err);
    }

    yield* this.readSseStream(res);
  }

  async validateKey(apiKey: string): Promise<boolean> {
    // Transport errors propagate — health.ts marks status='error' without
    // counting toward auto-disable. Only confirmed 401/403 disables a key.
    const res = await this.fetchWithTimeout(`${API_BASE}/models`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${apiKey}` },
    }, 10000);
    return res.status !== 401 && res.status !== 403;
  }
}
