import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { AnthropicCompatProvider } from '../../providers/anthropic-compat.js';
import { resolveProvider } from '../../providers/index.js';
import type { ChatMessage } from '@freellmapi/shared/types.js';

describe('AnthropicCompatProvider (F1 — universal custom keys)', () => {
  const fetchMock = vi.fn();

  beforeAll(() => {
    // Force the global fetch used by fetchWithTimeout → proxyFetch.
    vi.stubGlobal('fetch', fetchMock);
  });

  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('builds an Anthropic /v1/messages body from OpenAI-style messages', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-3-5-sonnet-latest',
      content: [{ type: 'text', text: 'hi back' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, output_tokens: 5 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are concise.' },
      { role: 'user', content: 'hi' },
    ];
    const out = await p.chatCompletion('sk-test', messages, 'claude-3-5-sonnet-latest', { max_tokens: 64 });
    expect(out.choices[0].message.content).toBe('hi back');
    expect(out.choices[0].finish_reason).toBe('stop');
    expect(out.usage?.prompt_tokens).toBe(12);
    expect(out.usage?.completion_tokens).toBe(5);

    // Verify the outbound request: x-api-key header, anthropic-version, body shape.
    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const [url, init] = call;
    expect(url).toBe('https://api.example.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(init.body as string);
    expect(body.system).toBe('You are concise.');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_tokens).toBe(64);
    expect(body.model).toBe('claude-3-5-sonnet-latest');
  });

  it('translates OpenAI assistant tool_calls into Anthropic tool_use blocks', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_2', type: 'message', role: 'assistant', model: 'claude-3-5-sonnet-latest',
      content: [{ type: 'tool_use', id: 'tu_1', name: 'get_weather', input: { city: 'Cairo' } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 20, output_tokens: 8 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    const messages: ChatMessage[] = [
      { role: 'user', content: 'weather in Cairo?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'tu_1', type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"Cairo"}' },
        }],
      },
    ];
    const out = await p.chatCompletion('sk-test', messages, 'claude-3-5-sonnet-latest');
    expect(out.choices[0].message.tool_calls).toEqual([{
      id: 'tu_1', type: 'function',
      function: { name: 'get_weather', arguments: '{"city":"Cairo"}' },
    }]);
    expect(out.choices[0].finish_reason).toBe('tool_calls');

    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.messages[0]).toEqual({ role: 'user', content: 'weather in Cairo?' });
    expect(body.messages[1].content).toEqual([
      { type: 'tool_use', id: 'tu_1', name: 'get_weather', input: { city: 'Cairo' } },
    ]);
  });

  it('throws on 401/403 from the upstream (rejected as providerHttpError)', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' },
    }), { status: 401, statusText: 'Unauthorized', headers: { 'content-type': 'application/json' } }));

    const p = new AnthropicCompatProvider({
      platform: 'custom', name: 'Test', baseUrl: 'https://api.example.com',
    });
    await expect(p.chatCompletion('bad-key', [{ role: 'user', content: 'hi' }], 'claude-3-5-sonnet-latest'))
      .rejects.toThrow(/401/);
  });
});

describe('resolveProvider (F1 — universal custom keys)', () => {
  it('returns an OpenAICompatProvider for custom + openai (default)', () => {
    const p = resolveProvider('custom', 'https://api.example.com/v1');
    expect(p).toBeDefined();
    expect(p!.platform).toBe('custom');
    expect(p!.name).toBe('Custom (OpenAI-compatible)');
  });

  it('returns an AnthropicCompatProvider when apiStyle="anthropic"', () => {
    const p = resolveProvider('custom', 'https://api.anthropic.com', 'anthropic');
    expect(p).toBeDefined();
    expect(p!.platform).toBe('custom');
    expect(p!.name).toBe('Custom (Anthropic-compatible)');
    expect(p!.constructor.name).toBe('AnthropicCompatProvider');
  });

  it('returns undefined for custom without a baseUrl regardless of apiStyle', () => {
    expect(resolveProvider('custom', null, 'openai')).toBeUndefined();
    expect(resolveProvider('custom', null, 'anthropic')).toBeUndefined();
    expect(resolveProvider('custom', '   ', 'anthropic')).toBeUndefined();
  });

  it('returns the registered singleton for built-in platforms (unchanged)', () => {
    const p = resolveProvider('groq');
    expect(p).toBeDefined();
    expect(p!.platform).toBe('groq');
  });
});
