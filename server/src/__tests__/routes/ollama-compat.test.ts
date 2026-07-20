import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

// Phase 6.5 (2026-07-12) -- Ollama /api/chat compat.
//
// A local Ollama client (Open WebUI, LibreChat, AnythingLLM, ...) calls
// POST /api/chat with a { model, messages, stream } envelope. The
// proxy translates to OpenAI chat completions, then maps the
// response (or stream) back to Ollama's wire format.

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

async function post(app: Express, path: string, body: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text };
}

describe('Ollama /api/chat compat (Phase 6.5)', () => {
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

  it('translates an Ollama chat request to OpenAI and back', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD_RESULT);
    const { status, body } = await post(app, '/api/chat', {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'Hello!' }],
      stream: false,
    });
    expect(status).toBe(200);
    expect(body.message.role).toBe('assistant');
    expect(body.message.content).toBe('a real answer');
    expect(body.done).toBe(true);
    expect(body.done_reason).toBe('stop');
    expect(body.prompt_eval_count).toBe(10);
    expect(body.eval_count).toBe(3);
    expect(body.model).toBe('llama-3.3-70b-versatile');
  });

  it('maps Ollama options.temperature / top_p / num_predict to OpenAI', async () => {
    chatCompletion.mockResolvedValueOnce(GOOD_RESULT);
    await post(app, '/api/chat', {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'hi' }],
      options: { temperature: 0.7, top_p: 0.9, num_predict: 256 },
    });
    const args = chatCompletion.mock.calls[0][3];
    expect(args.temperature).toBe(0.7);
    expect(args.top_p).toBe(0.9);
    expect(args.max_tokens).toBe(256);
  });

  it('rejects when model is missing', async () => {
    const { status, body } = await post(app, '/api/chat', {
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(status).toBe(400);
    expect(body.error).toBeTruthy();
  });

  it('rejects when messages is empty', async () => {
    const { status } = await post(app, '/api/chat', {
      model: 'llama-3.3-70b-versatile',
      messages: [],
    });
    expect(status).toBe(400);
  });

  it('streams Ollama NDJSON when stream: true', async () => {
    async function* fakeStream() {
      yield { choices: [{ delta: { role: 'assistant', content: 'Hello' } }] };
      yield { choices: [{ delta: { content: ' world' } }] };
      yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
    }
    streamChatCompletion.mockImplementationOnce(() => fakeStream() as any);

    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/ndjson/);
    const text = await res.text();
    server.close();
    // Ollama NDJSON: one JSON object per line, last has done:true.
    const lines = text.trim().split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const objs = lines.map((l) => JSON.parse(l));
    expect(objs[0].message.content).toBe('Hello');
    expect(objs[1].message.content).toBe(' world');
    expect(objs[objs.length - 1].done).toBe(true);
  });

  it('GET /api/tags returns the enabled model catalog', async () => {
    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/tags`);
    const body = await res.json();
    server.close();
    expect(res.status).toBe(200);
    expect(Array.isArray(body.models)).toBe(true);
    expect(body.models.length).toBeGreaterThan(0);
    expect(body.models[0]).toHaveProperty('name');
    expect(body.models[0]).toHaveProperty('details.family');
  });
});
