import type { ChatCompletionChunk, ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import { contentToString } from '../lib/content.js';
import { providerHttpError, type CompletionOptions } from './base.js';
import { OpenAICompatProvider } from './openai-compat.js';

export const MELDPORT_FREE_CHAT = 'gpt-5.6-luna:free';
const FREE_ROUTES = new Set([
  MELDPORT_FREE_CHAT,
  'mistral-medium-3.5:free',
  'gpt-6-luna:free',
  'deepseek-v4.1-flash-1017:free',
]);

function checkRoute(modelId: string): void {
  if (!FREE_ROUTES.has(modelId)) {
    const err = new Error(`Unsupported free Meldport route: ${modelId}`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
}

function checkIdentity(got: unknown, requested: string): void {
  if (got !== requested && got !== requested.replace(/:free$/, '')) {
    const err = new Error('Meldport returned an unexpected model') as Error & { status?: number };
    err.status = 502;
    throw err;
  }
}

/**
 * Meldport provider — enforces `X-Meldport-Funding: promo` so calls never
 * accidentally spill onto paid balance, and guards free-route identity.
 */
export class MeldportProvider extends OpenAICompatProvider {
  constructor() {
    super({
      platform: 'meldport',
      name: 'Meldport',
      baseUrl: 'https://api.meldport.com/v1',
      extraHeaders: { 'X-Meldport-Funding': 'promo' },
    });
  }

  protected override async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs?: number,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const res = await super.fetchWithTimeout(url, { ...init, redirect: 'error' }, timeoutMs, externalSignal);
    if (!res.ok && init.method === 'POST') {
      await res.body?.cancel();
      throw providerHttpError(res, `Meldport declined the allowance-funded request (${res.status})`);
    }
    if (res.ok && init.method === 'POST' && res.headers.get('x-meldport-funding') !== 'promo') {
      await res.body?.cancel();
      const err = new Error('Meldport did not confirm allowance funding') as Error & { status?: number };
      err.status = 502;
      throw err;
    }
    return res;
  }

  override async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    checkRoute(modelId);
    const result = await super.chatCompletion(apiKey, messages, modelId, options);
    checkIdentity(result.model, modelId);
    if (!result.choices?.some(c => contentToString(c.message?.content).trim() || c.message?.tool_calls?.length)) {
      const err = new Error('Empty Meldport completion') as Error & { status?: number };
      err.status = 502;
      throw err;
    }
    return result;
  }

  override async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    checkRoute(modelId);
    let sawContent = false;
    for await (const chunk of super.streamChatCompletion(apiKey, messages, modelId, options)) {
      if (chunk.model) checkIdentity(chunk.model, modelId);
      if (chunk.choices?.some(c => c.delta?.content || c.delta?.tool_calls?.length)) sawContent = true;
      yield chunk;
    }
    if (!sawContent) {
      const err = new Error('Empty Meldport stream') as Error & { status?: number };
      err.status = 502;
      throw err;
    }
  }
}
