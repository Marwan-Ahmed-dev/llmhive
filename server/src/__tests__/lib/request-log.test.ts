import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { logRequest } from '../../lib/request-log.js';

describe('Reasoning-token fairness (Phase 3.3)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  it('aggregates visible + reasoning tokens into the stored output_tokens', () => {
    logRequest('groq', 'openai/gpt-oss-120b', 1, 'success', 100, 30, 1000, null, 200, null, 80);
    const row = getDb().prepare(
      "SELECT output_tokens, reasoning_tokens FROM requests WHERE platform = 'groq' ORDER BY id DESC LIMIT 1"
    ).get() as { output_tokens: number; reasoning_tokens: number };
    expect(row.output_tokens).toBe(30 + 80); // visible + reasoning aggregated
    expect(row.reasoning_tokens).toBe(80);
  });

  it('records reasoning_tokens = NULL when not provided', () => {
    logRequest('google', 'gemini-2.5-flash', 1, 'success', 50, 25, 800, null, 100);
    const row = getDb().prepare(
      "SELECT reasoning_tokens FROM requests WHERE platform = 'google' ORDER BY id DESC LIMIT 1"
    ).get() as { reasoning_tokens: number | null };
    expect(row.reasoning_tokens).toBeNull();
  });

  it('a thinking model with no visible output but lots of reasoning still logs non-zero tokens', () => {
    // A model that emits 200 reasoning tokens and 0 visible tokens — common for
    // o1-mini summarizing tools. With Phase 3.3 we record output_tokens=200,
    // not 0, so the speed axis sees the work the model actually did.
    logRequest('openrouter', 'openai/o1-mini', 1, 'success', 50, 0, 4000, null, 500, null, 200);
    const row = getDb().prepare(
      "SELECT output_tokens, reasoning_tokens FROM requests WHERE platform = 'openrouter' AND model_id = 'openai/o1-mini' ORDER BY id DESC LIMIT 1"
    ).get() as { output_tokens: number; reasoning_tokens: number };
    expect(row.output_tokens).toBe(200);
    expect(row.reasoning_tokens).toBe(200);
  });

  it('records org_id when provided (Phase 1.10)', () => {
    // Phase 1.10 — the requests table has an org_id column so multi-tenant
    // analytics can attribute usage. Before this, every new row landed with
    // org_id = NULL until the next migration backfill, which made the column
    // useless for per-org dashboards. This test pins the new contract.
    logRequest('groq', 'org-scoped-test', 1, 'success', 10, 20, 100, null, null, null, null, 42);
    const row = getDb().prepare(
      "SELECT org_id FROM requests WHERE model_id = 'org-scoped-test' ORDER BY id DESC LIMIT 1"
    ).get() as { org_id: number | null };
    expect(row.org_id).toBe(42);
  });
});