import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import * as providers from '../../providers/index.js';

async function req(app: Express, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, dashToken = '') {
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) && !('Authorization' in headers) && dashToken ? { Authorization: `Bearer ${dashToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, headers: res.headers };
}

describe('Named chain keyword rules (Phase 3)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('supports CRUD, rejects bad regex, and emits X-Matched-Rule-Profile on auto requests', async () => {
    const prof = await req(app, 'POST', '/api/profiles', { name: 'coding', emoji: '💻', color: '#3b82f6' }, {}, dashToken);
    expect(prof.status).toBe(201);
    const profId = Number(prof.body.id);

    const db = getDb();
    const groqModel = db.prepare("SELECT id, model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { id: number; model_id: string };
    db.prepare('INSERT OR REPLACE INTO profile_models (profile_id, model_db_id, priority, enabled) VALUES (?, ?, 1, 1)').run(profId, groqModel.id);

    const badRegex = await req(app, 'POST', `/api/profiles/${profId}/rules`, { pattern: '[unclosed', isRegex: true }, {}, dashToken);
    expect(badRegex.status).toBe(400);

    const rule = await req(app, 'POST', `/api/profiles/${profId}/rules`, { pattern: 'typescript', isRegex: false, priority: 10 }, {}, dashToken);
    expect(rule.status).toBe(201);

    const list = await req(app, 'GET', `/api/profiles/${profId}/rules`, undefined, {}, dashToken);
    expect(list.status).toBe(200);
    expect(list.body.rules).toHaveLength(1);

    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_rule_test', label: 'r' }, {}, dashToken);
    vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockResolvedValue({
      id: 'kr-1',
      object: 'chat.completion',
      created: 1,
      model: groqModel.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ts answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    });

    const chat = await req(app, 'POST', '/v1/chat/completions', {
      model: 'auto',
      messages: [{ role: 'user', content: 'Help me debug this TypeScript generic' }],
    }, { Authorization: `Bearer ${getUnifiedApiKey()}` });
    expect(chat.status).toBe(200);
    expect(chat.headers.get('x-matched-rule-profile')).toBe('coding');

    const del = await req(app, 'DELETE', `/api/profiles/${profId}/rules/${rule.body.id}`, undefined, {}, dashToken);
    expect(del.status).toBe(200);
  });
});
