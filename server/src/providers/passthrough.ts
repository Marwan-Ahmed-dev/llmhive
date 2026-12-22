import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
  Platform,
} from '@freellmapi/shared/types.js';
import { BaseProvider, providerHttpError, notifyResponseHeaders, type CompletionOptions } from './base.js';

/**
 * Passthrough provider — forwards an OpenAI-shaped request body to a
 * user-supplied endpoint and returns the response as-is.
 *
 * F1.5 (2026-07-21) — the "any API key from any place" feature. Where
 * `OpenAICompatProvider` normalizes (strips non-spec fields, forces
 * `stream: false` defaults, etc.) and `AnthropicCompatProvider`
 * translates the OpenAI wire shape to Anthropic, this provider does
 * neither: the operator's body is sent verbatim and the upstream's
 * response is passed through unchanged. That makes it the right pick
 * for any OpenAI-compatible endpoint with quirks the OpenAI shim
 * would break, or for any provider that already accepts the exact
 * OpenAI wire shape (MiniMax subscription, Claude Code's OpenAI-compat
 * gateway, an internal inference box, etc.).
 *
 * Configurable bits:
 *  - `path`: the request path appended to `baseUrl` (default
 *    `/chat/completions`).
 *  - `headers`: extra headers merged into every outgoing request — e.g.
 *    `{'X-Org-Id': 'abc'}` or a custom auth scheme.
 *  - `authHeader`: which header carries the API key. Defaults to
 *    `Authorization: Bearer <key>`; set to `'x-api-key'` (or anything
 *    else) for Anthropic-style or custom auth.
 */
export class PassthroughProvider extends BaseProvider {
  readonly platform: Platform;
  readonly name: string;
  private readonly baseUrl: string;
  private readonly path: string;
  private readonly extraHeaders: Record<string, string>;
  /** The header name that carries the API key. Default 'Authorization' (Bearer). */
  private readonly authHeader: string;
  /** Optional auth-scheme prefix on the auth header (e.g. 'Bearer '). Empty for raw value. */
  private readonly authPrefix: string;
  private readonly timeoutMs: number;

  constructor(opts: {
    platform: Platform;
    name: string;
    baseUrl: string;
    path?: string;
    headers?: Record<string, string>;
    /** Header name for the API key. Default 'Authorization'. */
    authHeader?: string;
    /** Prefix prepended to the key (default 'Bearer '). Set '' for raw. */
    authPrefix?: string;
    timeoutMs?: number;
  }) {
    super();
    this.platform = opts.platform;
    this.name = opts.name;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.path = opts.path && opts.path.startsWith('/') ? opts.path : `/${opts.path ?? 'chat/completions'}`;
    this.extraHeaders = opts.headers ?? {};
    this.authHeader = opts.authHeader ?? 'Authorization';
    this.authPrefix = opts.authPrefix ?? 'Bearer ';
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** Build the request body. By default we just spread the OpenAI shape;
   * `options` overrides the few that map cleanly. The full OpenAI spec is
   * not enumerated here — providers that need exotic fields (e.g. Google
   * `safetySettings`) should subclass or use the `openai` style with a
   * translation shim. */
  private buildBody(
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
    stream = false,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: modelId,
      messages,
      ...(stream ? { stream: true } : {}),
    };
    if (options?.temperature !== undefined) body.temperature = options.temperature;
    if (options?.max_tokens !== undefined) body.max_tokens = options.max_tokens;
    if (options?.top_p !== undefined) body.top_p = options.top_p;
    if (options?.tools) body.tools = options.tools;
    if (options?.tool_choice) body.tool_choice = options.tool_choice;
    if (options?.parallel_tool_calls !== undefined) body.parallel_tool_calls = options.parallel_tool_calls;
    return body;
  }

  private buildHeaders(apiKey: string): Record<string, string> {
    return {
      [this.authHeader]: `${this.authPrefix}${apiKey}`,
      'Content-Type': 'application/json',
      ...this.extraHeaders,
    };
  }

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const body = this.buildBody(messages, modelId, options, false);
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}${this.path}`,
      {
        method: 'POST',
        headers: this.buildHeaders(apiKey),
        body: JSON.stringify(body),
      },
      options?.timeoutMs ?? this.timeoutMs,
      options?.signal,
    );
    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw providerHttpError(
        res,
        `${this.name} API error ${res.status}: ${text.slice(0, 500)}`,
        text,
      );
    }
    const data = (await res.json()) as ChatCompletionResponse;
    (data as ChatCompletionResponse & { _routed_via?: unknown })._routed_via = {
      platform: this.platform,
      model: modelId,
    };
    return data;
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    const body = this.buildBody(messages, modelId, options, true);
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}${this.path}`,
      {
        method: 'POST',
        headers: { ...this.buildHeaders(apiKey), Accept: 'text/event-stream' },
        body: JSON.stringify(body),
      },
      options?.timeoutMs ?? this.timeoutMs,
      options?.signal,
    );
    notifyResponseHeaders(res, {
      platform: this.platform,
      modelId,
      keyId: options?.quotaContext?.keyId,
      orgId: options?.quotaContext?.orgId,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw providerHttpError(
        res,
        `${this.name} stream error ${res.status}: ${text.slice(0, 500)}`,
        text,
      );
    }
    if (!res.body) {
      throw new Error(`${this.name}: no response body for streaming`);
    }
    yield* this.readSseStream(res, options?.timeoutMs ?? this.timeoutMs + 30_000);
  }

  /** A key-validity probe that's as cheap as the provider allows. We
   * deliberately send a real (tiny) chat request because there's no
   * universal "validate" endpoint; the status code is the truth. */
  async validateKey(apiKey: string): Promise<boolean> {
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}${this.path}`,
      {
        method: 'POST',
        headers: this.buildHeaders(apiKey),
        body: JSON.stringify({
          model: 'validate',
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        }),
      },
      8000,
    );
    // 200 = OK, 400 = auth OK but request bad (e.g. unknown model — still
    // means the key is good), 401/403 = bad key.
    if (res.status === 401 || res.status === 403) return false;
    // Drain the body so the connection can be reused.
    await res.text().catch(() => {});
    return true;
  }
}
