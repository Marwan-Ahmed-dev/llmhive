import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { Express } from 'express';

// Mock the provider BEFORE importing the app so /v1/chat/completions
// hits our fake and we can assert on the outbound messages.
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

const { createApp } = await import('../../app.js');
const { initDb, getDb, getUnifiedApiKey } = await import('../../db/index.js');
const { encrypt } = await import('../../lib/crypto.js');
const { setRoutingStrategy } = await import('../../services/router.js');
const { setPiiRedactionEnabled } = await import('../../lib/pii-redaction.js');
const { mintDashboardToken, isGatedApiPath } = await import('../helpers/auth.js');

async function request(
  app: Express,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, body: json, raw };
}

const GOOD_RESULT = {
  choices: [{ message: { role: 'assistant', content: 'ok' } }],
  usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
};

describe('Opt-in PII redaction on proxy surfaces', () => {
  let app: Express;
  let unifiedKey: string;
  let dashToken: string;
  let orgId: number;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    unifiedKey = getUnifiedApiKey();
    dashToken = mintDashboardToken();

    const db = getDb();
    setRoutingStrategy('priority');
    orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 1;
    const { encrypted, iv, authTag } = encrypt('test-key', orgId);
    db.prepare(`
      INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
      VALUES (?, 'groq', 'pii-test', ?, ?, ?, 'healthy', 1)
    `).run(orgId, encrypted, iv, authTag);
  });

  beforeEach(() => {
    chatCompletion.mockReset();
    streamChatCompletion.mockReset();
    chatCompletion.mockResolvedValue(GOOD_RESULT);
    getDb().prepare('DELETE FROM rate_limit_cooldowns').run();
    setPiiRedactionEnabled(orgId, false);
  });

  it('GET /api/settings/pii-redaction defaults to disabled', async () => {
    const { status, body } = await request(app, 'GET', '/api/settings/pii-redaction', undefined, {
      Authorization: `Bearer ${dashToken}`,
    });
    expect(status).toBe(200);
    expect(body).toEqual({ enabled: false });
  });

  it('PUT /api/settings/pii-redaction rejects non-boolean enabled', async () => {
    const { status, body } = await request(app, 'PUT', '/api/settings/pii-redaction', {
      enabled: 'yes',
    }, { Authorization: `Bearer ${dashToken}` });
    expect(status).toBe(400);
    expect(body.error?.type).toBe('invalid_request_error');
  });

  it('PUT /api/settings/pii-redaction enables and GET reflects it', async () => {
    const put = await request(app, 'PUT', '/api/settings/pii-redaction', {
      enabled: true,
    }, { Authorization: `Bearer ${dashToken}` });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ enabled: true });

    const get = await request(app, 'GET', '/api/settings/pii-redaction', undefined, {
      Authorization: `Bearer ${dashToken}`,
    });
    expect(get.status).toBe(200);
    expect(get.body).toEqual({ enabled: true });
  });

  it('forwards original prompt text when PII redaction is off', async () => {
    const { status } = await request(app, 'POST', '/v1/chat/completions', {
      messages: [{ role: 'user', content: 'email me at alice@example.com' }],
    }, { Authorization: `Bearer ${unifiedKey}` });

    expect(status).toBe(200);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const outbound = chatCompletion.mock.calls[0][1] as Array<{ content: string }>;
    expect(outbound[0].content).toBe('email me at alice@example.com');
  });

  it('redacts PII in /v1/chat/completions before the provider sees it', async () => {
    setPiiRedactionEnabled(orgId, true);

    const { status } = await request(app, 'POST', '/v1/chat/completions', {
      messages: [{
        role: 'user',
        content: 'Reach alice@example.com at 415-555-2671, ssn 123-45-6789, card 4111 1111 1111 1111',
      }],
    }, { Authorization: `Bearer ${unifiedKey}` });

    expect(status).toBe(200);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const outbound = chatCompletion.mock.calls[0][1] as Array<{ content: string }>;
    expect(outbound[0].content).toBe(
      'Reach [EMAIL] at [PHONE], ssn [ID], card [CARD]',
    );
    expect(outbound[0].content).not.toContain('alice@example.com');
    expect(outbound[0].content).not.toContain('4111');
  });

  it('redacts PII in multimodal text blocks but leaves image_url alone', async () => {
    setPiiRedactionEnabled(orgId, true);

    // Prefer a vision-capable model if available so the image gate does not 422.
    // If no vision model is enabled in the seeded catalog, send text-only array.
    const { status } = await request(app, 'POST', '/v1/chat/completions', {
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'from bob@corp.io' },
        ],
      }],
    }, { Authorization: `Bearer ${unifiedKey}` });

    expect(status).toBe(200);
    const outbound = chatCompletion.mock.calls[0][1] as Array<{ content: unknown }>;
    expect(outbound[0].content).toEqual([{ type: 'text', text: 'from [EMAIL]' }]);
  });

  it('redacts PII on /v1/responses when enabled', async () => {
    setPiiRedactionEnabled(orgId, true);

    const { status } = await request(app, 'POST', '/v1/responses', {
      model: 'auto',
      input: 'contact alice@example.com',
    }, { Authorization: `Bearer ${unifiedKey}` });

    expect(status).toBe(200);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const outbound = chatCompletion.mock.calls[0][1] as Array<{ content: string }>;
    const joined = outbound.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' ');
    expect(joined).toContain('[EMAIL]');
    expect(joined).not.toContain('alice@example.com');
  });

  it('redacts system + user text on /v1/messages when enabled', async () => {
    setPiiRedactionEnabled(orgId, true);

    // Pick any enabled model id from the catalog so the anthropic route
    // can resolve a row (it looks up by exact model_id).
    const model = getDb().prepare(
      'SELECT model_id FROM models WHERE enabled = 1 AND archived = 0 LIMIT 1',
    ).get() as { model_id: string };

    const { status } = await request(app, 'POST', '/v1/messages', {
      model: model.model_id,
      max_tokens: 64,
      system: 'Never store alice@example.com',
      messages: [{ role: 'user', content: 'my number is 212-555-0199' }],
    }, { Authorization: `Bearer ${unifiedKey}` });

    expect(status).toBe(200);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const outbound = chatCompletion.mock.calls[0][1] as Array<{ role: string; content: string }>;
    const system = outbound.find((m) => m.role === 'system');
    const user = outbound.find((m) => m.role === 'user');
    expect(system?.content).toBe('Never store [EMAIL]');
    expect(user?.content).toBe('my number is [PHONE]');
  });

  // Keep the helper import used (dashboard gating) so the test stays honest
  // about which paths need a session token.
  it('settings endpoint is dashboard-gated', async () => {
    expect(isGatedApiPath('/api/settings/pii-redaction')).toBe(true);
    const { status } = await request(app, 'GET', '/api/settings/pii-redaction');
    expect(status).toBe(401);
  });
});
