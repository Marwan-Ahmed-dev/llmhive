import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { AnthropicCompatProvider } from '../../providers/anthropic-compat.js';
import type { ChatMessage } from '@freellmapi/shared/types.js';

describe('AnthropicCompatProvider.streamChatCompletion (post-F1)', () => {
  const fetchMock = vi.fn();

  beforeAll(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  beforeEach(() => {
    fetchMock.mockReset();
  });

  function makeSseStream(events: Array<{ event: string; data: string }>): Response {
    const body = events.map(e => `event: ${e.event}\ndata: ${e.data}\n\n`).join('');
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }

  it('translates text_delta events into OpenAI chunk deltas', async () => {
    fetchMock.mockResolvedValueOnce(makeSseStream([
      { event: 'message_start', data: JSON.stringify({
        type: 'message_start', message: { id: 'msg_1', model: 'claude-3-5-sonnet-latest', role: 'assistant' },
      }) },
      { event: 'content_block_start', data: JSON.stringify({
        type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' },
      }) },
      { event: 'ping', data: JSON.stringify({ type: 'ping' }) },
      { event: 'content_block_delta', data: JSON.stringify({
        type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello ' },
      }) },
      { event: 'content_block_delta', data: JSON.stringify({
        type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' },
      }) },
      { event: 'content_block_stop', data: JSON.stringify({ type: 'content_block_stop', index: 0 }) },
      { event: 'message_delta', data: JSON.stringify({
        type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 5 },
      }) },
      { event: 'message_stop', data: JSON.stringify({ type: 'message_stop' }) },
    ]));

    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    const chunks: Array<{ content?: string; finish_reason?: string | null }> = [];
    for await (const c of p.streamChatCompletion('sk-test',
      [{ role: 'user', content: 'hi' }], 'claude-3-5-sonnet-latest')) {
      const choice = c.choices?.[0];
      if (choice) {
        const delta = choice.delta as { content?: string };
        chunks.push({ content: delta?.content, finish_reason: choice.finish_reason as string | null | undefined });
      }
    }
    // The text comes through two deltas.
    const text = chunks.map(c => c.content ?? '').join('');
    expect(text).toBe('hello world');
    // Last chunk carries the finish_reason.
    const last = chunks[chunks.length - 1]!;
    expect(last.finish_reason).toBe('stop');
  });

  it('translates input_json_delta tool-use events into OpenAI tool_calls deltas', async () => {
    fetchMock.mockResolvedValueOnce(makeSseStream([
      { event: 'message_start', data: JSON.stringify({
        type: 'message_start', message: { id: 'msg_2', model: 'claude-3-5-sonnet-latest', role: 'assistant' },
      }) },
      { event: 'content_block_start', data: JSON.stringify({
        type: 'content_block_start', index: 0,
        content_block: { type: 'tool_use', id: 'tu_1', name: 'get_weather', input: {} },
      }) },
      { event: 'content_block_delta', data: JSON.stringify({
        type: 'content_block_delta', index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"city":' },
      }) },
      { event: 'content_block_delta', data: JSON.stringify({
        type: 'content_block_delta', index: 0,
        delta: { type: 'input_json_delta', partial_json: '"Cairo"}' },
      }) },
      { event: 'content_block_stop', data: JSON.stringify({ type: 'content_block_stop', index: 0 }) },
      { event: 'message_delta', data: JSON.stringify({
        type: 'message_delta', delta: { stop_reason: 'tool_use' },
      }) },
      { event: 'message_stop', data: JSON.stringify({ type: 'message_stop' }) },
    ]));

    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    const toolCallDeltas: Array<{ id?: string; name?: string; arguments?: string }> = [];
    let finish: string | null | undefined = undefined;
    for await (const c of p.streamChatCompletion('sk-test',
      [{ role: 'user', content: 'weather?' }], 'claude-3-5-sonnet-latest')) {
      const choice = c.choices?.[0];
      if (!choice) continue;
      const tcs = (choice.delta as { tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }).tool_calls;
      if (tcs) for (const tc of tcs) {
        toolCallDeltas.push({ id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments });
      }
      if (choice.finish_reason) finish = choice.finish_reason as string;
    }
    // Anthropic emits one input_json_delta per content-block-delta
    // event; we translate each one into its own tool_calls chunk. The
    // proxy's downstream code accumulates the arguments. The id and
    // name are stable across all deltas for the same tool call.
    expect(toolCallDeltas.length).toBe(2);
    for (const d of toolCallDeltas) {
      expect(d.id).toBe('tu_1');
      expect(d.name).toBe('get_weather');
    }
    // The arguments accumulate across the two deltas; the final one
    // is the complete JSON.
    const lastArgs = toolCallDeltas[toolCallDeltas.length - 1]!.arguments!;
    expect(JSON.parse(lastArgs)).toEqual({ city: 'Cairo' });
    expect(finish).toBe('tool_calls');
  });

  it('throws on a non-OK upstream response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('bad', { status: 401, statusText: 'Unauthorized' }));
    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    // Consume one chunk to trigger the throw; expect it from the iterator.
    const iter = p.streamChatCompletion('sk-test',
      [{ role: 'user', content: 'hi' }], 'claude-3-5-sonnet-latest');
    await expect(iter.next()).rejects.toThrow(/401/);
  });

  it('includes the Anthropic auth headers on the outbound request', async () => {
    fetchMock.mockResolvedValueOnce(makeSseStream([
      { event: 'message_start', data: JSON.stringify({ type: 'message_start', message: { id: 'm', model: 'c', role: 'assistant' } }) },
      { event: 'message_stop', data: JSON.stringify({ type: 'message_stop' }) },
    ]));
    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    const iter = p.streamChatCompletion('sk-test',
      [{ role: 'user', content: 'hi' }], 'claude-3-5-sonnet-latest');
    await iter.next().catch(() => { /* EOF */ });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['Content-Type']).toBe('application/json');
  });
});
