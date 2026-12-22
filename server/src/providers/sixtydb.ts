import type { ChatCompletionChunk, ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import { type CompletionOptions } from './base.js';
import { OpenAICompatProvider } from './openai-compat.js';

export const SIXTY_DB_URL = 'https://api.60db.ai';

export class SixtyDbError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * 60db free-plan provider — verifies the workspace is strictly on the free
 * plan with positive remaining credits before dispatching chat requests so
 * paid top-ups can never be charged.
 */
export class SixtyDbProvider extends OpenAICompatProvider {
  constructor() {
    super({
      platform: '60db',
      name: '60db',
      baseUrl: `${SIXTY_DB_URL}/v1`,
    });
  }

  private async verifyFreePlan(apiKey: string, signal?: AbortSignal, validationOnly = false): Promise<void> {
    if (!apiKey.trim()) throw new SixtyDbError('60db API key required', 401);
    const res = await this.fetchWithTimeout(`${SIXTY_DB_URL}/billing/current-plan`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    }, 10_000, signal);
    if (!res.ok) {
      await res.body?.cancel();
      throw new SixtyDbError(`60db plan check failed (${res.status})`, res.status);
    }
    const body = await res.json().catch(() => null) as {
      data?: { plan?: { slug?: string; next_payment_usd?: number | null }; credits?: { remaining_credits?: number } };
    } | null;
    const plan = body?.data;
    if (plan?.plan?.slug !== 'free' || plan.plan.next_payment_usd) {
      throw new SixtyDbError('A verified 60db Free workspace is required', 403);
    }
    const remaining = plan.credits?.remaining_credits;
    if (!validationOnly && !(typeof remaining === 'number' && remaining > 0)) {
      throw new SixtyDbError('No confirmed 60db credits remaining', 429);
    }
  }

  override async validateKey(apiKey: string): Promise<boolean> {
    try {
      await this.verifyFreePlan(apiKey, undefined, true);
      return true;
    } catch (err) {
      if (err instanceof SixtyDbError && (err.status === 401 || err.status === 403)) return false;
      throw err;
    }
  }

  override async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    await this.verifyFreePlan(apiKey, options?.signal, false);
    const result = await super.chatCompletion(apiKey, messages, modelId, options);
    if (result.model && result.model !== modelId) {
      throw new SixtyDbError('Unexpected 60db chat model', 502);
    }
    return result;
  }

  override async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    await this.verifyFreePlan(apiKey, options?.signal, false);
    let last: ChatCompletionChunk | undefined;
    let finished = false;
    for await (const chunk of super.streamChatCompletion(apiKey, messages, modelId, options)) {
      if (chunk.model && chunk.model !== modelId) throw new SixtyDbError('Unexpected 60db stream model', 502);
      if (Array.isArray(chunk.choices)) {
        if (chunk.choices.some(c => c.finish_reason != null)) finished = true;
        if (chunk.choices.some(c => c.delta?.content || c.delta?.tool_calls?.length)) last = chunk;
      }
      yield chunk;
    }
    if (!last) throw new SixtyDbError('Empty 60db stream', 502);
    if (!finished) {
      yield {
        id: last.id,
        created: last.created,
        model: modelId,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      };
    }
  }
}
