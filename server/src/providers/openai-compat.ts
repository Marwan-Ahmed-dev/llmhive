import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatToolCall,
  Platform,
} from '@freellmapi/shared/types.js';
import {
  BaseProvider,
  providerHttpError,
  notifyResponseHeaders,
  type CompletionOptions,
  type QuotaProbeConfig,
  type QuotaProbeResult,
} from './base.js';
import { rescueInlineToolCalls } from '../lib/tool-call-rescue.js';
import { repairToolArguments, toolSchemaMap } from '../lib/tool-args.js';

/** Extract leading/inline `<think>...</think>` blocks into reasoning_content
 *  without altering content if no tags are present. */
function extractThinkTags(text: string): { content: string; reasoning?: string } {
  const thinkRe = /<think>([\s\S]*?)<\/think>/gi;
  const parts: string[] = [];
  let stripped = text;
  let match: RegExpExecArray | null;
  while ((match = thinkRe.exec(text)) !== null) {
    const inner = match[1]?.trim();
    if (inner) parts.push(inner);
  }
  if (parts.length === 0) return { content: text };
  stripped = text.replace(thinkRe, '').trim();
  return {
    content: stripped,
    reasoning: parts.join('\n\n'),
  };
}

function readDotPath(obj: unknown, path: string): unknown {
  let cur = obj;
  for (const seg of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function firstFiniteNumber(body: unknown, fields: string[]): number | null {
  for (const f of fields) {
    const direct = readDotPath(body, f) ?? readDotPath(body, `data.${f}`);
    if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
    if (typeof direct === 'string' && direct.trim() !== '') {
      const n = Number(direct);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function isReasoningContentRejected(status: number, errBody: unknown): boolean {
  if (status !== 400) return false;
  const msg = String((errBody as { error?: { message?: unknown }; message?: unknown })?.error?.message
    ?? (errBody as { message?: unknown })?.message
    ?? '').toLowerCase();
  return msg.includes('reasoning_content')
    || (msg.includes('unknown field') && msg.includes('reasoning'))
    || (msg.includes('extra inputs') && msg.includes('reasoning'));
}

function stripReasoningContent(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(m => {
    if (!('reasoning_content' in m) || m.reasoning_content === undefined) return m;
    const copy = { ...m };
    delete copy.reasoning_content;
    return copy;
  });
}

function hasReasoningContent(messages: ChatMessage[]): boolean {
  return messages.some(m => m.reasoning_content !== undefined);
}

/**
 * Generic provider for platforms that use an OpenAI-compatible API.
 * Covers: Groq, Cerebras, NVIDIA NIM, Mistral, OpenRouter,
 * Fireworks AI, and 60+ upstream gateways.
 */
export class OpenAICompatProvider extends BaseProvider {
  readonly platform: Platform;
  readonly name: string;
  private readonly baseUrl: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly validateUrl?: string;
  private readonly timeoutMs: number;
  private readonly forceSingleToolCall: boolean;
  private readonly stripUnknownParams: boolean;

  constructor(opts: {
    platform: Platform;
    name: string;
    baseUrl: string;
    extraHeaders?: Record<string, string>;
    validateUrl?: string;
    timeoutMs?: number;
    keyless?: boolean;
    forceSingleToolCall?: boolean;
    quotaProbe?: QuotaProbeConfig;
    stripUnknownParams?: boolean;
    userAgent?: string;
  }) {
    super();
    this.platform = opts.platform;
    this.name = opts.name;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.extraHeaders = {
      ...(opts.userAgent ? { 'User-Agent': opts.userAgent } : {}),
      ...(opts.extraHeaders ?? {}),
    };
    this.validateUrl = opts.validateUrl;
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.keyless = opts.keyless ?? false;
    this.forceSingleToolCall = opts.forceSingleToolCall ?? false;
    this.quotaProbe = opts.quotaProbe;
    this.stripUnknownParams = opts.stripUnknownParams ?? false;
  }

  override get apiBaseUrl(): string {
    return this.baseUrl;
  }

  private resolveParallelToolCalls(options?: CompletionOptions): boolean | undefined {
    if (this.forceSingleToolCall && options?.tools && options.tools.length > 0) return false;
    return options?.parallel_tool_calls;
  }

  private buildBody(
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
    stream = false,
  ): Record<string, unknown> {
    let maxTokens = options?.max_tokens;
    if (this.platform === 'groq' && typeof maxTokens === 'number' && maxTokens > 16384) {
      maxTokens = 16384;
    }
    const body: Record<string, unknown> = {
      model: modelId,
      messages,
      temperature: options?.temperature,
      max_tokens: maxTokens,
      top_p: options?.top_p,
      tools: options?.tools,
      tool_choice: options?.tool_choice,
      parallel_tool_calls: this.resolveParallelToolCalls(options),
      ...(stream ? { stream: true } : {}),
    };
    if (!this.stripUnknownParams) {
      if (options?.response_format !== undefined) body.response_format = options.response_format;
      if (options?.seed !== undefined) body.seed = options.seed;
      if (options?.stop !== undefined) body.stop = options.stop;
      if (options?.presence_penalty !== undefined) body.presence_penalty = options.presence_penalty;
      if (options?.frequency_penalty !== undefined) body.frequency_penalty = options.frequency_penalty;
      if (options?.reasoning_effort !== undefined) body.reasoning_effort = options.reasoning_effort;
    }
    return body;
  }

  private rescueFailedGeneration(errBody: unknown, options?: CompletionOptions): ChatToolCall[] | null {
    const failed = (errBody as { error?: { failed_generation?: unknown } })?.error?.failed_generation;
    if (typeof failed !== 'string' || failed.length === 0) return null;
    const toolNames = new Set((options?.tools ?? []).map(t => t.function.name));
    if (toolNames.size === 0) return null;
    const rescue = rescueInlineToolCalls(failed, toolNames);
    if (!rescue.detected || !rescue.calls?.length) return null;
    const schemas = toolSchemaMap(options?.tools);
    return rescue.calls.map((c, i) => ({
      id: `call_rescued_${i + 1}`,
      type: 'function' as const,
      function: { name: c.name, arguments: repairToolArguments(c.arguments, schemas.get(c.name)) },
    }));
  }

  protected authHeader(apiKey: string): Record<string, string> {
    return this.keyless ? {} : { 'Authorization': `Bearer ${apiKey}` };
  }

  private async postChat(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options: CompletionOptions | undefined,
    stream: boolean,
  ): Promise<Response> {
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const res = await this.fetchWithTimeout(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        ...this.authHeader(apiKey),
        'Content-Type': 'application/json',
        ...this.extraHeaders,
      },
      body: JSON.stringify(this.buildBody(messages, modelId, options, stream)),
    }, timeoutMs, options?.signal);

    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });
    return res;
  }

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    let res = await this.postChat(apiKey, messages, modelId, options, false);

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      // Upstream #2395: retry once without replayed reasoning_content on 400 rejection.
      if (hasReasoningContent(messages) && isReasoningContentRejected(res.status, err)) {
        res = await this.postChat(apiKey, stripReasoningContent(messages), modelId, options, false);
        if (!res.ok) {
          const retryErr = await res.json().catch(() => ({}));
          throw providerHttpError(res, `${this.name} API error ${res.status}: ${(retryErr as any).error?.message ?? res.statusText}`, retryErr);
        }
      } else {
        const rescued = this.rescueFailedGeneration(err, options);
        if (rescued) {
          console.log(`[${this.name}] Rescued ${rescued.length} inline tool call(s) from a ${res.status} tool_use_failed (#264)`);
          const out: ChatCompletionResponse = {
            id: `chatcmpl-rescued-${Date.now()}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: modelId,
            choices: [{ index: 0, message: { role: 'assistant', content: null as unknown as string, tool_calls: rescued }, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          };
          out._routed_via = { platform: this.platform, model: modelId };
          return out;
        }
        throw providerHttpError(res, `${this.name} API error ${res.status}: ${(err as any).error?.message ?? res.statusText}`, err);
      }
    }

    let data: ChatCompletionResponse;
    try {
      data = await res.json() as ChatCompletionResponse;
    } catch {
      throw new Error(
        `${this.name} returned 200 with a non-JSON body — the endpoint is not OpenAI-compatible. ` +
        `Check the base URL (for Ollama use http://host:11434/v1, for llama.cpp/vLLM/LM Studio the /v1 path).`,
      );
    }
    normalizeChoices(data);
    data._routed_via = { platform: this.platform, model: modelId };
    return data;
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    let res = await this.postChat(apiKey, messages, modelId, options, true);

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (hasReasoningContent(messages) && isReasoningContentRejected(res.status, err)) {
        res = await this.postChat(apiKey, stripReasoningContent(messages), modelId, options, true);
        if (!res.ok) {
          const retryErr = await res.json().catch(() => ({}));
          throw providerHttpError(res, `${this.name} API error ${res.status}: ${(retryErr as any).error?.message ?? res.statusText}`, retryErr);
        }
      } else {
        const rescued = this.rescueFailedGeneration(err, options);
        if (rescued) {
          console.log(`[${this.name}] Rescued ${rescued.length} inline tool call(s) from a ${res.status} tool_use_failed (stream, #264)`);
          const base = { id: `chatcmpl-rescued-${Date.now()}`, object: 'chat.completion.chunk' as const, created: Math.floor(Date.now() / 1000), model: modelId };
          yield { ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] };
          yield { ...base, choices: [{ index: 0, delta: { tool_calls: rescued.map((c, i) => ({ index: i, ...c })) as unknown as ChatToolCall[] }, finish_reason: null }] };
          yield { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
          return;
        }
        throw providerHttpError(res, `${this.name} API error ${res.status}: ${(err as any).error?.message ?? res.statusText}`, err);
      }
    }

    yield* this.readSseStream(res);
  }

  async validateKey(apiKey: string): Promise<boolean> {
    const url = this.validateUrl ?? `${this.baseUrl}/models`;
    const res = await this.fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        ...this.authHeader(apiKey),
        ...this.extraHeaders,
      },
    }, 30000);
    return res.status !== 401 && res.status !== 403;
  }

  override async fetchQuota(apiKey: string): Promise<QuotaProbeResult | null> {
    if (!this.quotaProbe || this.keyless) return null;
    const res = await this.fetchWithTimeout(this.quotaProbe.url, {
      method: 'GET',
      headers: {
        ...this.authHeader(apiKey),
        ...this.extraHeaders,
      },
    }, 15000);
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    if (!body) return null;
    const limit = firstFiniteNumber(body, this.quotaProbe.limitFields);
    const remaining = firstFiniteNumber(body, this.quotaProbe.remainingFields);
    if (limit === null && remaining === null) return null;
    return {
      metric: this.quotaProbe.metric,
      limit,
      remaining,
      notes: this.quotaProbe.notes,
    };
  }
}

/**
 * Normalize assistant choices across OpenAI-compatible providers:
 *  - Flatten array content (Mistral magistral) → string
 *  - Extract inline `<think>...</think>` blocks into `reasoning_content`
 *  - Fold `reasoning_content`/`reasoning` into empty content when no tool_calls
 */
function normalizeChoices(data: ChatCompletionResponse): void {
  for (const choice of data.choices ?? []) {
    const msg = choice.message as ChatMessage & {
      reasoning_content?: string;
      reasoning?: string;
      content: unknown;
    };
    if (Array.isArray(msg.content)) {
      msg.content = (msg.content as Array<{ text?: string; type?: string }>)
        .map(seg => (typeof seg === 'string' ? seg : (seg.text ?? '')))
        .join('');
    }
    if (typeof msg.content === 'string' && msg.content.includes('<think>')) {
      const extracted = extractThinkTags(msg.content);
      if (extracted.reasoning) {
        if (!msg.reasoning_content) msg.reasoning_content = extracted.reasoning;
        msg.content = extracted.content;
      }
    }
    const hasToolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0;
    if (!hasToolCalls && (msg.content === '' || msg.content == null)) {
      const fold = (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0)
        ? msg.reasoning_content
        : (typeof msg.reasoning === 'string' && msg.reasoning.length > 0 ? msg.reasoning : null);
      if (fold !== null) msg.content = fold;
    }
  }
}
