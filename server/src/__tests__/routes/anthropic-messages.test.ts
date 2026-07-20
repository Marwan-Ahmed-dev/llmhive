// Phase 6.1 — Anthropic /v1/messages compat.
//
// The Anthropic Messages API uses a different envelope than OpenAI chat
// completions. This route accepts the Anthropic shape, translates to
// OpenAI for the underlying provider call, then translates the response
// back. The goal is to unlock Claude Code + the Anthropic SDK against
// any provider that the proxy already supports (e.g. Moonshot's Kimi,
// DeepSeek, DashScope's Qwen, OpenRouter).
//
// Scope: basic non-streaming path with text content only. Tools, vision,
// and streaming are out of scope for this slice — they can be layered
// on top once the basic round-trip works.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

const chatCompletion = vi.fn();
const streamChatCompletion = vi.fn();
const fakeProvider = { name: 'fake', chatCompletion, streamChatCompletion } as any;

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    getProvider: () => fakeProvider,
    resolveProvider: () => fakeProvider,
  };
});

const GOOD_RESULT = {
  choices: [{ message: { role: 'assistant', content: 'a real answer' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
};

async function post(app: Express, path: string, body: any) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Anthropic /v1/messages compat (Phase 6.1)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();

    const db = getDb();
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted, iv, authTag } = encrypt('test-key', orgId);
    db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, 'groq', 'test', ?, ?, ?, 'healthy', 1)
    `).run(orgId, encrypted, iv, authTag);
  });

  beforeEach(() => {
    chatCompletion.mockReset();
    streamChatCompletion.mockReset();
  });

  it('translates an Anthropic request to OpenAI and back', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD_RESULT);

    // Use a real groq model id (the test setup seeds a groq key). The
    // route looks up the model in the catalog; the model id format is
    // what Anthropic would send.
    const { status, body } = await post(app, '/v1/messages', {
      model: 'llama-3.3-70b-versatile',
      max_tokens: 1024,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello!' }],
    });

    expect(status).toBe(200);
    expect(body.type).toBe('message');
    expect(body.role).toBe('assistant');
    expect(body.content).toEqual([{ type: 'text', text: 'a real answer' }]);
    expect(body.stop_reason).toBe('end_turn');
    expect(body.usage.input_tokens).toBe(10);
    expect(body.usage.output_tokens).toBe(3);

    // Verify the request was actually translated to OpenAI format.
    const callArgs = chatCompletion.mock.calls[0];
    expect(callArgs[2]).toBe('llama-3.3-70b-versatile'); // model
    const messages = callArgs[1];
    expect(messages[0]).toEqual({ role: 'system', content: 'You are helpful.' });
    expect(messages[1]).toEqual({ role: 'user', content: 'Hello!' });
  });

  it('rejects when max_tokens is missing (Anthropic requires it)', async () => {
    const { status, body } = await post(app, '/v1/messages', {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
  });

  it('rejects when model is missing', async () => {
    const { status } = await post(app, '/v1/messages', {
      max_tokens: 100,
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(status).toBe(400);
  });

  it('accepts user messages with content as a string', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD_RESULT);
    const { status, body } = await post(app, '/v1/messages', {
      model: 'llama-3.3-70b-versatile',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'plain string content' }],
    });
    expect(status).toBe(200);
    const messages = chatCompletion.mock.calls[0][1];
    expect(messages[0]).toEqual({ role: 'user', content: 'plain string content' });
  });

  it('flattens Anthropic content blocks (text only) to a plain string', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD_RESULT);
    const { status } = await post(app, '/v1/messages', {
      model: 'llama-3.3-70b-versatile',
      max_tokens: 100,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello world' }] }],
    });
    expect(status).toBe(200);
    const messages = chatCompletion.mock.calls[0][1];
    expect(messages[0].content).toBe('hello world');
  });

  it('rejects unauthenticated requests with 401', async () => {
    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'm', max_tokens: 100, messages: [] }),
    });
    server.close();
    expect(res.status).toBe(401);
  });

  // Phase 6.4 (2026-07-12) — streaming variant. When the client sends
  // stream: true, the route returns Anthropic-format SSE events so the
  // Anthropic SDK (and Claude Code) can use the proxy.
  it('streams Anthropic-format SSE events when stream: true', async () => {
    async function* fakeStream() {
      yield { choices: [{ delta: { role: 'assistant', content: 'Hello' } }] };
      yield { choices: [{ delta: { content: ' world' } }] };
      yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
    }
    streamChatCompletion.mockImplementationOnce(() => fakeStream() as any);

    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    });
    if (res.status !== 200) {
      const t = await res.text();
      throw new Error(`unexpected status ${res.status}: ${t}`);
    }
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const text = await res.text();
    server.close();

    // Every Anthropic SSE event we promise should be present.
    const expectEvents = [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ];
    for (const ev of expectEvents) {
      expect(text).toContain(`event: ${ev}`);
    }
    // The text deltas should be there too.
    expect(text).toContain('Hello');
    expect(text).toContain(' world');
    // stop_reason should be end_turn in the message_delta
    expect(text).toContain('"stop_reason":"end_turn"');
  });

  it('translates finish_reason length -> max_tokens when streaming', async () => {
    async function* fakeStream() {
      yield { choices: [{ delta: { role: 'assistant', content: 'partial' } }] };
      yield { choices: [{ delta: {}, finish_reason: 'length' }] };
    }
    streamChatCompletion.mockImplementationOnce(() => fakeStream() as any);

    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        max_tokens: 5,
        messages: [{ role: 'user', content: 'cut me off' }],
        stream: true,
      }),
    });
    const text = await res.text();
    server.close();
    expect(res.status).toBe(200);
    expect(text).toContain('"stop_reason":"max_tokens"');
  });
});
