// Phase 2.1-2.3 — custom_providers as a first-class concept.
//
// The existing /api/keys/custom flow already creates per-endpoint
// `api_keys` rows with platform='custom' and a base_url. Phase 2.1-2.3
// adds a `custom_providers` TABLE that stores the NAMED provider
// (display name, slug, rate limits) so the dashboard can manage
// multiple custom endpoints cleanly. Custom providers link to api_keys
// via custom_provider_id (nullable; old keys still work without it).
//
// Scope:
//   POST   /api/custom-providers   — admin+ creates a named provider
//   GET    /api/custom-providers   — viewer+ lists the org's providers
//   GET    /api/custom-providers/:id — viewer+ reads one
//   PATCH  /api/custom-providers/:id — admin+ updates display name / rate limits
//   DELETE /api/custom-providers/:id — admin+ archives (soft delete)
//
// Per-provider rate limits (Phase 2.2) live on the custom_providers row:
//   rpm_limit / rpd_limit / tpm_limit / tpd_limit
// — applied as a UNION with the model-level rate limits during routing.

import { describe, it, expect, beforeAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { createUser, createSession } from '../../services/auth.js';

let app: Express;
let ownerToken = '';
let adminToken = '';
let memberToken = '';
let ownerUserId = 0;
let orgId = 0;

async function call(method: string, path: string, body?: any, token?: string) {
  const server = app.listen(0);
  const addr = server.address() as any;
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

describe('Phase 2.1-2.3 — custom_providers', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();

    const owner = createUser('owner@phase2.test', 'password123');
    const admin = createUser('admin@phase2.test', 'password123');
    const member = createUser('member@phase2.test', 'password123');
    ownerUserId = owner.userId;
    ownerToken = createSession(ownerUserId);
    adminToken = createSession(admin.userId);
    memberToken = createSession(member.userId);

    const ownerOrgId = (getDb().prepare(
      "SELECT org_id FROM org_members WHERE user_id = ? AND role = 'owner'"
    ).get(ownerUserId) as { org_id: number }).org_id;
    orgId = ownerOrgId;
    getDb().prepare(
      "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, 'admin')"
    ).run(admin.userId, orgId);
    getDb().prepare(
      "INSERT INTO org_members (user_id, org_id, role) VALUES (?, ?, 'member')"
    ).run(member.userId, orgId);
  });

  describe('POST /api/custom-providers (create)', () => {
    it('admin can create a named custom provider with per-provider rate limits', async () => {
      const { status, body } = await call('POST', '/api/custom-providers', {
        slug: 'my-vllm',
        displayName: 'My vLLM Box',
        baseUrl: 'http://localhost:8000',
        maxParallel: 4,
        rpmLimit: 60,
        rpdLimit: 1000,
        tpmLimit: 100000,
      }, adminToken);
      expect(status).toBe(201);
      expect(body.provider.slug).toBe('my-vllm');
      expect(body.provider.displayName).toBe('My vLLM Box');
      expect(body.provider.baseUrl).toBe('http://localhost:8000');
      expect(body.provider.maxParallel).toBe(4);
      expect(body.provider.rpmLimit).toBe(60);
      expect(body.provider.rpdLimit).toBe(1000);
      expect(body.provider.tpmLimit).toBe(100000);
    });

    it('rejects a duplicate slug within the same org', async () => {
      const { status } = await call('POST', '/api/custom-providers', {
        slug: 'my-vllm',
        displayName: 'Another vLLM',
        baseUrl: 'http://localhost:8001',
      }, adminToken);
      expect(status).toBe(409);
    });

    it('rejects an invalid base URL', async () => {
      const { status } = await call('POST', '/api/custom-providers', {
        slug: 'broken',
        displayName: 'Broken',
        baseUrl: 'not a url',
      }, adminToken);
      expect(status).toBe(400);
    });

    it('member (not admin) is rejected with 403', async () => {
      const { status } = await call('POST', '/api/custom-providers', {
        slug: 'member-tries',
        displayName: 'Should not work',
        baseUrl: 'http://localhost:9000',
      }, memberToken);
      expect(status).toBe(403);
    });

    it('owner can also create custom providers', async () => {
      const { status } = await call('POST', '/api/custom-providers', {
        slug: 'owner-created',
        displayName: 'Owner Created',
        baseUrl: 'http://localhost:9001',
      }, ownerToken);
      expect(status).toBe(201);
    });
  });

  describe('GET /api/custom-providers (list)', () => {
    it('viewer can list the org\'s custom providers', async () => {
      const { status, body } = await call('GET', '/api/custom-providers', undefined, memberToken);
      expect(status).toBe(200);
      const slugs = (body.providers as Array<{ slug: string }>).map((p) => p.slug);
      expect(slugs).toContain('my-vllm');
      expect(slugs).toContain('owner-created');
    });

    it('rejects unauthenticated requests with 401', async () => {
      const { status } = await call('GET', '/api/custom-providers');
      expect(status).toBe(401);
    });
  });

  describe('PATCH /api/custom-providers/:id (update)', () => {
    it('admin can update display name and rate limits', async () => {
      // Find the my-vllm provider.
      const list = await call('GET', '/api/custom-providers', undefined, adminToken);
      const provider = (list.body.providers as Array<{ id: number; slug: string }>).find((p) => p.slug === 'my-vllm')!;
      const { status, body } = await call(
        'PATCH', `/api/custom-providers/${provider.id}`,
        { displayName: 'My vLLM Box v2', rpdLimit: 2000 },
        adminToken,
      );
      expect(status).toBe(200);
      expect(body.provider.displayName).toBe('My vLLM Box v2');
      expect(body.provider.rpdLimit).toBe(2000);
    });

    it('member is rejected with 403', async () => {
      const list = await call('GET', '/api/custom-providers', undefined, memberToken);
      const provider = (list.body.providers as Array<{ id: number }>)[0];
      const { status } = await call(
        'PATCH', `/api/custom-providers/${provider.id}`,
        { displayName: 'Nope' },
        memberToken,
      );
      expect(status).toBe(403);
    });
  });

  describe('DELETE /api/custom-providers/:id (archive)', () => {
    it('admin can archive a custom provider (soft delete)', async () => {
      const create = await call('POST', '/api/custom-providers', {
        slug: 'to-archive',
        displayName: 'To Archive',
        baseUrl: 'http://localhost:9100',
      }, adminToken);
      const id = create.body.provider.id;
      const del = await call('DELETE', `/api/custom-providers/${id}`, undefined, adminToken);
      expect(del.status).toBe(200);

      // After archive, the provider is not in the default list.
      const list = await call('GET', '/api/custom-providers', undefined, adminToken);
      const slugs = (list.body.providers as Array<{ slug: string }>).map((p) => p.slug);
      expect(slugs).not.toContain('to-archive');

      // But the row still exists (soft delete).
      const row = getDb().prepare(
        "SELECT archived FROM custom_providers WHERE id = ?"
      ).get(id) as { archived: number };
      expect(row.archived).toBe(1);
    });
  });
});
