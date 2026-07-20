import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';

// Phase 9 (2026-07-12) -- eval harness end-to-end.

const chatCompletion = vi.fn();
const fakeProvider = { name: 'fake', chatCompletion } as any;

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    getProvider: () => fakeProvider,
    resolveProvider: () => fakeProvider,
  };
});

async function post(app: Express, path: string, body: any, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}`, ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Eval harness (Phase 9)', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    const db = getDb();
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0;
    const { encrypted, iv, authTag } = encrypt('test-key', orgId);
    db.prepare(`INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled) VALUES (?, 'groq', 'test', ?, ?, ?, 'healthy', 1)`)
      .run(orgId, encrypted, iv, authTag);
  });

  beforeEach(() => { chatCompletion.mockReset(); });

  it('runs an eval batch and records pass/fail per case', async () => {
    chatCompletion
      .mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: 'Paris' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } })
      .mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: 'Mars' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } });
    const { status, body } = await post(app, '/v1/eval/runs', {
      name: 'capitals-smoke',
      model: 'llama-3.3-70b-versatile',
      cases: [
        { id: 'q1', prompt: 'Capital of France?', expect: 'Paris' },
        { id: 'q2', prompt: 'Capital of Mars?', expect: 'Paris' }, // wrong
      ],
    });
    expect(status).toBe(201);
    expect(body.total).toBe(2);
    expect(body.passed).toBe(1);
    expect(body.failed).toBe(1);
    expect(body.results[0].passed).toBe(true);
    expect(body.results[1].passed).toBe(false);
    expect(body.runId).toBeGreaterThan(0);
  });

  it('supports expectMode: equals for exact match', async () => {
    chatCompletion.mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: '42' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const { body } = await post(app, '/v1/eval/runs', {
      name: 'exact-equals',
      model: 'llama-3.3-70b-versatile',
      cases: [{ id: 'q1', prompt: 'The answer?', expect: '42', expectMode: 'equals' }],
    });
    expect(body.passed).toBe(1);
  });

  it('returns null pass/fail when no expect is set', async () => {
    chatCompletion.mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: 'something' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const { body } = await post(app, '/v1/eval/runs', {
      name: 'no-expect',
      model: 'llama-3.3-70b-versatile',
      cases: [{ id: 'q1', prompt: 'hi' }],
    });
    expect(body.passed).toBe(0);
    expect(body.failed).toBe(0);
    expect(body.results[0].passed).toBeNull();
  });

  it('rejects when name is missing', async () => {
    const { status } = await post(app, '/v1/eval/runs', {
      model: 'llama-3.3-70b-versatile',
      cases: [{ id: 'q1', prompt: 'hi' }],
    });
    expect(status).toBe(400);
  });

  it('GET /v1/eval/runs lists past runs newest-first', async () => {
    chatCompletion.mockResolvedValue({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    await post(app, '/v1/eval/runs', { name: 'first', model: 'llama-3.3-70b-versatile', cases: [{ id: 'q', prompt: 'hi' }] });
    await post(app, '/v1/eval/runs', { name: 'second', model: 'llama-3.3-70b-versatile', cases: [{ id: 'q', prompt: 'hi' }] });
    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/eval/runs`, { headers: { Authorization: `Bearer ${getUnifiedApiKey()}` } });
    const body = await res.json();
    server.close();
    expect(res.status).toBe(200);
    expect(body.runs.length).toBeGreaterThanOrEqual(2);
    // Newest first: the most recent run must come before the oldest.
    const ids = body.runs.map((r: any) => r.id);
    expect(ids[0]).toBeGreaterThan(ids[ids.length - 1]);
  });

  it('GET /v1/eval/runs/:id returns cases for that run', async () => {
    chatCompletion.mockResolvedValue({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const created = await post(app, '/v1/eval/runs', {
      name: 'detail-check', model: 'llama-3.3-70b-versatile',
      cases: [{ id: 'q', prompt: 'hello' }],
    });
    const runId = created.body.runId;
    const server = app.listen(0);
    const addr = server.address() as any;
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/eval/runs/${runId}`, { headers: { Authorization: `Bearer ${getUnifiedApiKey()}` } });
    const body = await res.json();
    server.close();
    expect(res.status).toBe(200);
    expect(body.run.id).toBe(runId);
    expect(body.cases.length).toBe(1);
    expect(body.cases[0].output).toBe('ok');
  });
});
