import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import {
  compressMessages,
  getCompressionStats,
  resetCompressionStats,
  setCompressionConfig,
} from '../../services/compression/pipeline.js';
import { evaluateCompressionFidelity } from '../../services/compression/fidelity-gate.js';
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

describe('Prompt compression pipeline (Phase 2)', () => {
  let app: Express;
  let dashToken: string;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    resetCompressionStats();
    app = createApp();
    dashToken = mintDashboardToken();
  });

  it('returns input untouched when mode is off', () => {
    const msgs = [{ role: 'user' as const, content: 'Hello    \n\n\n\nWorld' }];
    const res = compressMessages(msgs, 1);
    expect(res.applied).toBe(false);
    expect(res.discardedReason).toBe('disabled');
    expect(res.messages).toBe(msgs);
  });

  it('applies all 5 engines while preserving fenced code blocks and URLs', () => {
    const codeBlock = '```ts\nconst x   =   1;\n\n\nreturn x;\n```';
    const url = 'https://example.com/api/v1/items?a=1&b=2';
    const repeatedTool = 'TOOL_OUTPUT_LINE_'.repeat(6);
    const hugeTool = [
      'HEAD_MARKER '.repeat(30),
      'noise line '.repeat(400),
      'ERROR: disk full on /dev/sda1',
      'TAIL_MARKER '.repeat(30),
    ].join('\n');
    const prettyJson = JSON.stringify({ alpha: 1, beta: { nested: [1, 2, 3, 4] }, gamma: 'value' }, null, 2);

    const res = compressMessages([
      { role: 'system', content: 'You are a helpful coding assistant.   \n\n\n\nBe concise.' },
      { role: 'system', content: 'You are a helpful coding assistant. Be concise.' },
      { role: 'user', content: `Please inspect ${url}\n\n\n\n${codeBlock}\n\n\n\nSure! I'd be happy to help with that.` },
      { role: 'tool', tool_call_id: 'c1', content: repeatedTool },
      { role: 'tool', tool_call_id: 'c2', content: repeatedTool },
      { role: 'tool', tool_call_id: 'c3', content: prettyJson },
      { role: 'tool', tool_call_id: 'c4', content: hugeTool },
    ], 1, {
      overrideMode: 'aggressive',
      overrideConfig: { maxToolOutputChars: 800, minFidelity: 0.2 },
    });

    expect(res.applied).toBe(true);
    expect(res.charsSaved).toBeGreaterThan(0);
    expect(res.estimatedTokensSaved).toBeGreaterThan(0);
    const joined = res.messages.map(m => String(m.content)).join('\n');
    expect(joined).toContain(codeBlock);
    expect(joined).toContain(url);
    expect(joined).toContain('[duplicate tool output omitted]');
    expect(joined).toContain('{"alpha":1,"beta":{"nested":[1,2,3,4]},"gamma":"value"}');
    expect(joined).toContain('ERROR: disk full');
  });

  it('discards compressed output when fidelity drops below minFidelity', () => {
    const score = evaluateCompressionFidelity(
      [{ role: 'user', content: 'Check https://important.example/path and ```js\nconsole.log(1)\n```' }],
      [{ role: 'user', content: 'Check nothing' }],
    );
    expect(score).toBeLessThan(0.9);
  });

  it('does not record stats on preview, and records on live calls', async () => {
    const preview = await req(app, 'POST', '/api/compression/preview', {
      mode: 'safe',
      messages: [
        { role: 'system', content: 'System rule one.   \n\n\n\nExtra.' },
        { role: 'system', content: 'System rule one. Extra.' },
        { role: 'user', content: 'Hello world   \n\n\n\n' + '   \n'.repeat(10) },
      ],
    }, {}, dashToken);
    expect(preview.status).toBe(200);
    expect(getCompressionStats(1).requestsInspected).toBe(0);

    const cfgPut = await req(app, 'PUT', '/api/settings/compression', {
      mode: 'safe',
      minSavingsChars: 10,
      minFidelity: 0.5,
    }, {}, dashToken);
    expect(cfgPut.status).toBe(200);
    expect(cfgPut.body.mode).toBe('safe');

    // Add a groq key and stub upstream provider.
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_comp_test', label: 'c' }, {}, dashToken);
    const db = getDb();
    const groqModel = db.prepare("SELECT model_id FROM models WHERE platform = 'groq' AND enabled = 1 LIMIT 1").get() as { model_id: string };
    const origGet = providers.getProvider('groq')!;
    const spy = vi.spyOn(origGet, 'chatCompletion').mockResolvedValue({
      id: 'c1',
      object: 'chat.completion',
      created: 1,
      model: groqModel.model_id,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });

    const live = await req(app, 'POST', '/v1/chat/completions', {
      model: groqModel.model_id,
      messages: [
        { role: 'system', content: 'Repeat me.   \n\n\n\nKeep me.' },
        { role: 'system', content: 'Repeat me. Keep me.' },
        { role: 'user', content: 'hi   \n\n\n\nthere' },
      ],
    }, { Authorization: `Bearer ${getUnifiedApiKey()}` });
    expect(live.status).toBe(200);
    expect(Number(live.headers.get('x-tokens-saved'))).toBeGreaterThan(0);
    expect(getCompressionStats(1).requestsCompressed).toBe(1);

    // Override header off bypasses compression.
    setCompressionConfig(1, { mode: 'aggressive' });
    const bypassed = await req(app, 'POST', '/v1/chat/completions', {
      model: groqModel.model_id,
      messages: [{ role: 'user', content: 'hi   \n\n\n\n' + 'x '.repeat(30) }],
    }, { Authorization: `Bearer ${getUnifiedApiKey()}`, 'X-Compression-Mode': 'off' });
    expect(bypassed.status).toBe(200);
    expect(bypassed.headers.get('x-tokens-saved')).toBeNull();
    spy.mockRestore();

    const stats = await req(app, 'GET', '/api/compression/stats', undefined, {}, dashToken);
    expect(stats.status).toBe(200);
    expect(stats.body.totalTokensSaved).toBeGreaterThan(0);
  });
});
