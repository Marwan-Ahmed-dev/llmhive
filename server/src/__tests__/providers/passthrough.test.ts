import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { PassthroughProvider } from '../../providers/passthrough.js';
import { resolveProvider } from '../../providers/index.js';

describe('PassthroughProvider (F1.5 — any API key from any place)', () => {
  const fetchMock = vi.fn();

  beforeAll(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('forwards the OpenAI-shaped body as-is to {baseUrl}/chat/completions', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'passthru-1', object: 'chat.completion', created: 1700000000,
      model: 'anything-7b',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new PassthroughProvider({
      platform: 'custom', name: 'TestPassthrough',
      baseUrl: 'https://api.example.com',
    });
    const out = await p.chatCompletion('sk-test',
      [{ role: 'user', content: 'hi' }],
      'anything-7b',
    );
    expect(out.choices[0].message.content).toBe('ok');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer sk-test');
    expect(headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('anything-7b');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('honors a custom request path when one is configured', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'p2', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
      path: '/v1/api/chat',
    });
    await p.chatCompletion('sk', [{ role: 'user', content: 'hi' }], 'm');
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/api/chat');
  });

  it('merges extra headers into every outgoing request', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'p3', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
      headers: { 'X-Org-Id': 'org-42', 'X-Vendor': 'llmhive' },
    });
    await p.chatCompletion('sk', [{ role: 'user', content: 'hi' }], 'm');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Org-Id']).toBe('org-42');
    expect(headers['X-Vendor']).toBe('llmhive');
  });

  it('supports a non-Bearer auth scheme (e.g. x-api-key for Anthropic-style)', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'p4', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
      authHeader: 'x-api-key',
      authPrefix: '',
    });
    await p.chatCompletion('sk-raw', [{ role: 'user', content: 'hi' }], 'm');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-raw');
    expect(headers['Authorization']).toBeUndefined();
  });

  it('sets stream:true and Accept: text/event-stream for streaming calls', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not used', { status: 200 }));

    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
    });
    // We just need the request to be sent with the right shape; consume
    // one chunk (the reader will throw on the synthetic body, which is
    // fine — we only care about the outbound request).
    const iter = p.streamChatCompletion('sk', [{ role: 'user', content: 'hi' }], 'm');
    await iter.next().catch(() => { /* body isn't a real stream */ });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['Accept']).toBe('text/event-stream');
    const body = JSON.parse(init.body as string);
    expect(body.stream).toBe(true);
  });

  it('throws on non-OK upstream with a status-tagged error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('upstream says no', {
      status: 502, statusText: 'Bad Gateway',
    }));
    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
    });
    await expect(p.chatCompletion('sk', [{ role: 'user', content: 'hi' }], 'm'))
      .rejects.toThrow(/502/);
  });

  it('treats 401/403 as an invalid key but 400 as a valid one', async () => {
    const p = new PassthroughProvider({
      platform: 'custom', name: 'Test',
      baseUrl: 'https://api.example.com',
    });
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 401 }));
    expect(await p.validateKey('bad')).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response('bad model', { status: 400 }));
    expect(await p.validateKey('good')).toBe(true);
  });
});

describe('resolveProvider (F1.5 — passthrough apiStyle)', () => {
  it('returns a PassthroughProvider for custom + passthrough', () => {
    const p = resolveProvider('custom', 'https://api.example.com', 'passthrough');
    expect(p).toBeDefined();
    expect(p!.platform).toBe('custom');
    expect(p!.name).toBe('Custom (Passthrough)');
    expect(p!.constructor.name).toBe('PassthroughProvider');
  });

  it('forwards per-key path and extra headers through resolveProvider', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'x', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const p = resolveProvider('custom', 'https://api.example.com', 'passthrough', {
      path: '/v1/inference',
      extraHeaders: { 'X-Vendor': 'llmhive' },
    });
    expect(p).toBeDefined();
    await p!.chatCompletion('sk', [{ role: 'user', content: 'hi' }], 'm');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/inference');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Vendor']).toBe('llmhive');
  });
});
