import type {
  ChatMessage,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatToolCall,
  Platform,
} from '@freellmapi/shared/types.js';
import { BaseProvider, providerHttpError, type CompletionOptions } from './base.js';

/**
 * Generic provider for platforms that use an Anthropic-compatible API.
 *
 * Anthropic wire format differs from OpenAI in three ways the proxy has to
 * bridge:
 *   1. The `system` prompt is a top-level field, not a messages[0] entry.
 *   2. Message `content` is an array of typed blocks
 *      ({type: "text"} / {type: "image"} / {type: "tool_use"} / {type: "tool_result"})
 *      rather than a plain string.
 *   3. Auth is `x-api-key: <key>` + `anthropic-version: 2023-06-01`,
 *      not `Authorization: Bearer <key>`.
 *
 * We translate OpenAI-style messages into the Anthropic shape on the
 * way in and synthesize a `ChatCompletionResponse` on the way out so the
 * rest of the proxy stays OpenAI-shaped. Streaming is emitted as a
 * single terminal chunk (Anthropic SSE translation is a follow-up;
 * see the TODO in streamChatCompletion).
 *
 * Used by F1 (custom-key UX) so the operator can add an Anthropic-format
 * endpoint (Claude Code, Anthropic direct, a third-party Claude mirror)
 * via the same form as an OpenAI-compat one.
 */
export class AnthropicCompatProvider extends BaseProvider {
  readonly platform: Platform;
  readonly name: string;
  private readonly baseUrl: string;
  /** Per-provider HTTP timeout. Anthropic streaming can take a while on long
   * prompts (the API's `ping` events keep the connection alive for 60s+). */
  private readonly timeoutMs: number;
  /** Anthropic API version header. 2023-06-01 is the oldest still accepted
   * and matches what Claude Code sends. */
  private readonly apiVersion: string;

  constructor(opts: {
    platform: Platform;
    name: string;
    baseUrl: string;
    timeoutMs?: number;
    apiVersion?: string;
  }) {
    super();
    this.platform = opts.platform;
    this.name = opts.name;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.apiVersion = opts.apiVersion ?? '2023-06-01';
  }

  /**
   * Translate an OpenAI-style messages array + optional tools into the
   * Anthropic /v1/messages body shape.
   *
   * The system prompt is hoisted out of messages[]. User/assistant turns
   * become Anthropic content blocks. Tool definitions are passed through
   * (Anthropic's tool schema is a subset of OpenAI's — function names +
   * descriptions + input_schema; the subset we forward is what the
   * Anthropic SDK emits).
   */
  private buildRequest(
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Record<string, unknown> {
    let system: string | null = null;
    const conv: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    for (const m of messages) {
      if (m.role === 'system') {
        // Concatenate any system messages; Anthropic has a single string.
        system = system ? `${system}\n\n${String(m.content ?? '')}` : String(m.content ?? '');
        continue;
      }
      // Anthropic only accepts 'user' and 'assistant' turns.
      const role = m.role === 'tool' ? 'user' : (m.role as 'user' | 'assistant');
      // If the assistant turn has tool_calls, render them as tool_use
      // content blocks alongside any text content.
      if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
        const blocks: unknown[] = [];
        if (m.content) blocks.push({ type: 'text', text: String(m.content) });
        for (const tc of m.tool_calls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: safeJsonParse(tc.function.arguments),
          });
        }
        conv.push({ role, content: blocks });
        continue;
      }
      // Tool results come back as a 'user' turn with tool_result blocks.
      if (m.role === 'tool') {
        conv.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.tool_call_id ?? '',
              content: String(m.content ?? ''),
            },
          ],
        });
        continue;
      }
      conv.push({ role, content: String(m.content ?? '') });
    }

    const body: Record<string, unknown> = {
      model: modelId,
      messages: conv,
      max_tokens: options?.max_tokens ?? 4096,
    };
    if (system) body.system = system;
    if (options?.temperature !== undefined) body.temperature = options.temperature;
    if (options?.top_p !== undefined) body.top_p = options.top_p;
    if (options?.tools && options.tools.length > 0) {
      body.tools = options.tools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters ?? { type: 'object', properties: {} },
      }));
    }
    return body;
  }

  /** Synthesize the OpenAI-shape `ChatCompletionResponse` from an
   * Anthropic /v1/messages response. The response is rewritten so the
   * proxy's downstream code (telemetry, sticky router, response-shape
   * lint, etc.) sees a familiar envelope.
   *
   * Content shape: OpenAI's `message.content` is conventionally a plain
   * string for text-only completions. We concatenate consecutive text
   * blocks into a single string so the proxy doesn't surprise clients
   * with an array of blocks they didn't ask for. Tool calls (when
   * present) move to the separate `tool_calls` field, which is the
   * OpenAI convention. If the response is mixed-content (text + tool_use),
   * the text portion is still flattened to a string and tool calls are
   * appended alongside. */
  private toOpenAIResponse(data: AnthropicMessagesResponse, modelId: string): ChatCompletionResponse {
    const textParts: string[] = [];
    const toolCalls: ChatToolCall[] = [];
    for (const block of data.content) {
      if (block.type === 'text') textParts.push(block.text);
      else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        });
      }
      // 'image' and 'tool_result' blocks aren't part of the OpenAI
      // ChatCompletionResponse; we silently drop them here. (The
      // tool_result path lives on the request side; the proxy never
      // surfaces one back to the client.)
    }
    const text = textParts.length > 0 ? textParts.join('') : null;
    const message: ChatMessage = {
      role: 'assistant',
      content: text,
    };
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    // Anthropic stop_reason → OpenAI finish_reason. Mapping is
    // intentionally narrow: 'end_turn' / 'stop_sequence' / 'max_tokens'
    // are the documented terminal states; 'tool_use' maps to
    // 'tool_calls' so the client's tool dispatcher runs.
    const finishReason = mapStopReason(data.stop_reason, toolCalls.length > 0);
    return {
      id: data.id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: {
        prompt_tokens: data.usage?.input_tokens ?? 0,
        completion_tokens: data.usage?.output_tokens ?? 0,
        total_tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
      },
    } as ChatCompletionResponse;
  }

  // Note: 'text' parts in the request body (buildRequest) stay as plain
  // strings to match Anthropic's documented request shape; the flattening
  // on the response side (toOpenAIResponse) is what makes the proxy
  // OpenAI-compatible on the way out.

  async chatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): Promise<ChatCompletionResponse> {
    const body = this.buildRequest(messages, modelId, options);
    const res = await this.fetchWithTimeout(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': this.apiVersion,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: options?.signal,
    }, options?.timeoutMs ?? this.timeoutMs);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw providerHttpError(
        res,
        `${this.name} API error ${res.status}: ${(err as { error?: { message?: string } }).error?.message ?? res.statusText}`,
      );
    }
    const data = (await res.json()) as AnthropicMessagesResponse;
    const out = this.toOpenAIResponse(data, modelId);
    (out as ChatCompletionResponse & { _routed_via?: unknown })._routed_via = {
      platform: this.platform,
      model: modelId,
    };
    return out;
  }

  async *streamChatCompletion(
    apiKey: string,
    messages: ChatMessage[],
    modelId: string,
    options?: CompletionOptions,
  ): AsyncGenerator<ChatCompletionChunk> {
    // F1 follow-up (2026-07-24) — Anthropic SSE → OpenAI chunk stream.
    //
    // Anthropic's /v1/messages streams an event-based protocol:
    //   message_start → (content_block_start → content_block_delta+ → content_block_stop)+
    //                → message_delta → message_stop
    // The proxy's downstream code (telemetry, sticky-router, client SSE)
    // expects OpenAI's {choices: [{delta: {...}, finish_reason}]} shape.
    // We translate event-by-event as the stream arrives.
    //
    // Tool calls: Anthropic streams `input_json_delta` chunks that we
    // concatenate into a single tool_calls[0].function.arguments string,
    // matching what `chatCompletion` already emits for non-streaming
    // tool use.
    const body = this.buildRequest(messages, modelId, options);
    const res = await this.fetchWithTimeout(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': this.apiVersion,
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
      },
      body: JSON.stringify({ ...body, stream: true }),
    }, options?.timeoutMs ?? this.timeoutMs);
    if (!res.ok) {
      const err = await res.text().catch(() => res.statusText);
      throw providerHttpError(res, `${this.name} stream error ${res.status}: ${err.slice(0, 500)}`);
    }
    if (!res.body) {
      throw new Error(`${this.name}: no response body for streaming`);
    }

    // Walk the SSE bytes once and emit OpenAI-shaped chunks as the
    // events arrive. We use the base provider's readSseStream to do
    // the byte-level reading + activity timeout; the per-event parsing
    // is the Anthropic-specific bit.
    yield* this.translateAnthropicSse(res.body, modelId, options?.timeoutMs ?? this.timeoutMs);
  }

  /** Parse the Anthropic event stream into OpenAI chunks. Extracted
   *  from streamChatCompletion so it's easy to unit-test in isolation. */
  private async *translateAnthropicSse(
    body: ReadableStream<Uint8Array>,
    modelId: string,
    inactivityTimeoutMs: number,
  ): AsyncGenerator<ChatCompletionChunk> {
    const reader = body.getReader();
    if (!reader) throw new Error('No response body');
    const decoder = new TextDecoder();
    let buffer = '';
    // Per-message state. The Anthropic spec says content blocks are
    // ordered; we track index → (id, name, accumulated args) so partial
    // input_json_delta frames concatenate into a single tool call.
    const toolBlocks = new Map<number, { id: string; name: string; args: string }>();
    // Stable per-stream id so the OpenAI-shape chunks share it.
    const chunkId = `chatcmpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const created = Math.floor(Date.now() / 1000);
    const baseChunk = (): ChatCompletionChunk => ({
      id: chunkId,
      object: 'chat.completion.chunk',
      created,
      model: modelId,
      choices: [{ index: 0, delta: {}, finish_reason: null }],
    });

    try {
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${this.name} stream stalled: no data for ${inactivityTimeoutMs}ms`)),
              inactivityTimeoutMs,
            );
          }),
        ]).finally(() => clearTimeout(timer));
        const { done, value } = result;
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        // SSE frames are separated by blank lines (\n\n). Split into
        // complete frames; the trailing partial frame stays in the buffer.
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const event = this.parseSseFrame(frame);
          if (!event) continue;
          if (event.event === 'ping') continue;
          if (event.event === 'message_start') continue;
          if (event.event === 'message_stop') return;
          if (event.event === 'content_block_start') {
            const data = safeJson<AnthropicContentBlockStart>(event.data);
            if (data?.content_block?.type === 'tool_use') {
              toolBlocks.set(data.index, {
                id: data.content_block.id,
                name: data.content_block.name,
                args: '',
              });
            }
            continue;
          }
          if (event.event === 'content_block_delta') {
            const data = safeJson<AnthropicContentBlockDelta>(event.data);
            if (!data) continue;
            if (data.delta?.type === 'text_delta') {
              const chunk = baseChunk();
              (chunk.choices![0]!.delta as { content?: string }).content = data.delta.text;
              yield chunk;
            } else if (data.delta?.type === 'input_json_delta') {
              const block = toolBlocks.get(data.index);
              if (block) {
                block.args += data.delta.partial_json ?? '';
                // Emit one tool_calls chunk per input_json_delta; the
                // proxy's downstream code handles the accumulation.
                const chunk = baseChunk();
                (chunk.choices![0]!.delta as { tool_calls?: unknown[] }).tool_calls = [{
                  index: data.index,
                  id: block.id,
                  type: 'function',
                  function: { name: block.name, arguments: block.args },
                }];
                yield chunk;
              }
            } else if (data.delta?.type === 'thinking_delta') {
              // Future-proofing: emit reasoning content under the
              // OpenAI `reasoning` delta field. Downstream clients
              // that don't know about it will just ignore the field.
              const chunk = baseChunk();
              (chunk.choices![0]!.delta as { reasoning?: string }).reasoning = data.delta.thinking ?? '';
              yield chunk;
            }
            continue;
          }
          if (event.event === 'content_block_stop') continue;
          if (event.event === 'message_delta') {
            const data = safeJson<AnthropicMessageDelta>(event.data);
            const reason = data?.delta?.stop_reason;
            if (reason) {
              const chunk = baseChunk();
              chunk.choices![0]!.finish_reason = mapStopReason(reason, toolBlocks.size > 0);
              // Attach usage on the terminal chunk when the upstream
              // provides it.
              if (data?.usage) {
                chunk.usage = {
                  prompt_tokens: 0, // Anthropic reports input_tokens on message_start; we don't carry it through
                  completion_tokens: data.usage.output_tokens ?? 0,
                  total_tokens: data.usage.output_tokens ?? 0,
                };
              }
              yield chunk;
            }
            continue;
          }
          // Unknown event type — skip silently. Anthropic may add new
          // events in the future; this is forward-compatible.
        }
      }
    } finally {
      reader.cancel().catch(() => { /* upstream already gone */ });
    }
  }

  /** Parse one SSE frame into `{event, data}`. Returns null for
   *  empty / malformed frames. The Anthropic wire format puts `event:`
   *  on its own line and `data:` on the next; lines within `data:` may
   *  span multiple lines but our usage keeps each data payload to a
   *  single line (one JSON object). */
  private parseSseFrame(frame: string): { event: string; data: string } | null {
    const lines = frame.split('\n');
    let event: string | undefined;
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
      // Other lines (`:comment`, id, retry) are ignored.
    }
    if (!event) return null;
    if (dataLines.length === 0) return null;
    return { event, data: dataLines.join('\n') };
  }

  async validateKey(apiKey: string): Promise<boolean> {
    // Anthropic doesn't have a free /models endpoint; the cheapest
    // probe is a tiny messages request and check the status.
    const res = await this.fetchWithTimeout(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': this.apiVersion,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-3-5-haiku-latest',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    }, 8000);
    // 200 = OK, 400 = auth OK but request bad, 401/403 = bad key.
    return res.status !== 401 && res.status !== 403;
  }
}

// ── Anthropic wire-format types (subset we care about) ────────────────
type AnthropicMessagesResponse = {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: unknown }
    | { type: 'image'; source: unknown }
  >;
  stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | null;
  usage?: { input_tokens: number; output_tokens: number };
};

// Subset of Anthropic streaming event payloads we translate.
type AnthropicContentBlockStart = {
  type: 'content_block_start';
  index: number;
  content_block:
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: unknown };
};
type AnthropicContentBlockDelta = {
  type: 'content_block_delta';
  index: number;
  delta:
    | { type: 'text_delta'; text: string }
    | { type: 'input_json_delta'; partial_json: string }
    | { type: 'thinking_delta'; thinking: string };
};
type AnthropicMessageDelta = {
  type: 'message_delta';
  delta: { stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | null; stop_sequence?: string | null };
  usage?: { output_tokens: number };
};

function safeJson<T>(s: string): T | null {
  try { return JSON.parse(s) as T; } catch { return null; }
}

function mapStopReason(reason: AnthropicMessagesResponse['stop_reason'], hasToolCalls: boolean): string {
  if (reason === 'tool_use' || hasToolCalls) return 'tool_calls';
  if (reason === 'max_tokens') return 'length';
  // 'end_turn' and 'stop_sequence' both map to 'stop' on the OpenAI side.
  return 'stop';
}

function safeJsonParse(s: string | undefined): unknown {
  if (!s) return {};
  try { return JSON.parse(s); } catch { return {}; }
}
