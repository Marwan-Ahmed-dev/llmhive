import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { createApp } from '../../app.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';
import { isRaceModel, runRace } from '../../services/race.js';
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
  return { status: res.status, body: json, headers: res.headers, raw: text };
}

describe('Speculative auto:race (Phase 3)', () => {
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

  it('recognizes race aliases and lists auto:race in /v1/models', async () => {
    expect(isRaceModel('auto:race')).toBe(true);
    expect(isRaceModel('auto:speculative')).toBe(true);
    expect(isRaceModel('auto:first')).toBe(true);
    expect(isRaceModel('auto:fast')).toBe(false);

    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_race_m', label: 'g' }, {}, dashToken);
    const list = await req(app, 'GET', '/v1/models?available=true', undefined, { Authorization: `Bearer ${getUnifiedApiKey()}` });
    expect(list.status).toBe(200);
    expect(list.body.data.some((m: any) => m.id === 'auto:race' && m.available === true)).toBe(true);
  });

  it('resolves fastest valid contestant, aborts losers, and supports SSE replay', async () => {
    await req(app, 'POST', '/api/keys', { platform: 'groq', key: 'gsk_race_1', label: 'g' }, {}, dashToken);
    await req(app, 'POST', '/api/keys', { platform: 'google', key: 'AIzaSyRaceTestKey1234567890', label: 'gg' }, {}, dashToken);

    let loserAborted = false;
    vi.spyOn(providers.getProvider('groq')!, 'chatCompletion').mockImplementation(async (_k, _m, modelId, opts) => {
      await new Promise((r) => setTimeout(r, 15));
      if (opts?.signal?.aborted) throw new Error('aborted');
      return {
        id: 'groq-win',
        object: 'chat.completion',
        created: 1,
        model: modelId,
        choices: [{ index: 0, message: { role: 'assistant', content: 'fast-groq' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      };
    });
    vi.spyOn(providers.getProvider('google')!, 'chatCompletion').mockImplementation(async (_k, _m, modelId, opts) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 250);
        opts?.signal?.addEventListener('abort', () => {
          loserAborted = true;
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      });
      return {
        id: 'google-slow',
        object: 'chat.completion',
        created: 1,
        model: modelId,
        choices: [{ index: 0, message: { role: 'assistant', content: 'slow-google' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      };
    });

    const jsonRes = await req(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      messages: [{ role: 'user', content: 'speed test' }],
    }, { Authorization: `Bearer ${getUnifiedApiKey()}` });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.choices[0].message.content).toBe('fast-groq');
    expect(jsonRes.headers.get('x-race-winner')).toContain('groq/');
    expect(loserAborted).toBe(true);

    // Streaming replay preserves winner output and DONE terminator.
    const sseRes = await req(app, 'POST', '/v1/chat/completions', {
      model: 'auto:race',
      stream: true,
      messages: [{ role: 'user', content: 'stream race' }],
    }, { Authorization: `Bearer ${getUnifiedApiKey()}` });
    expect(sseRes.status).toBe(200);
    expect(sseRes.raw).toContain('fast-groq');
    expect(sseRes.raw).toContain('[DONE]');
  });

  it('throws 429 when no models can serve a race', async () => {
    getDb().prepare('DELETE FROM api_keys').run();
    await expect(runRace({
      messages: [{ role: 'user', content: 'hi' }],
      options: {},
      estimatedTokens: 10,
      orgId: 1,
    })).rejects.toThrow(/no usable models/i);
  });
});
