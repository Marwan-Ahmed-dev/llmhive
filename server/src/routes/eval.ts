// Phase 9 (2026-07-12) -- Eval harness.
//
// A small, well-scoped eval runner. Operators can:
//   1. POST a list of {id, prompt, system?, expect?} cases with a model
//   2. We run them through the same /v1/chat/completions path a real
//      request would take
//   3. We store the results (per-case latency, output, token count,
//      pass/fail when `expect` is set as a substring or JSON match)
//   4. GET /api/eval/runs to list past runs, /api/eval/runs/:id to
//      inspect one
//
// This is deliberately the smallest useful shape -- not a multi-armed
// bandit or a benchmark suite. The point is to give operators a
// reproducible "does this model work for my workload" button. Use the
// CLI to run a YAML/JSON file, or POST cases ad-hoc.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { routeRequest, recordRateLimitHit, recordSuccess, type RouteResult } from '../services/router.js';
import { recordRequest, recordTokens, setCooldown, getCooldownDurationForLimit } from '../services/ratelimit.js';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';

export const evalRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

const CaseSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  system: z.string().optional(),
  // Optional expectation. If set, we mark the case pass/fail based on
  // a substring match (case-insensitive) on the model's output.
  expect: z.string().optional(),
  // Or a JSON path matcher: { contains: 'foo' } is the same as expect: 'foo';
  // { equals: '42' } is exact; { matches: '^\\d+$' } is regex.
  expectMode: z.enum(['substring', 'equals', 'regex']).default('substring'),
});

const CreateRunSchema = z.object({
  name: z.string().min(1).max(120),
  model: z.string().min(1),
  cases: z.array(CaseSchema).min(1).max(200),
});

interface EvalCaseResult {
  caseId: string
  prompt: string
  system?: string
  output: string | null
  passed: boolean | null
  latencyMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  error: string | null
}

evalRouter.post('/runs', handle(async (req, res) => {
  const parsed = CreateRunSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') });
    return;
  }
  const { name, model, cases } = parsed.data;
  const orgId = req.orgId ?? 1;
  const db = getDb();
  const startedAt = new Date().toISOString();
  // Insert a runs row up front so we can FK to it from case results.
  const runInsert = db.prepare(`INSERT INTO eval_runs (org_id, name, model, started_at, status) VALUES (?, ?, ?, ?, 'running')`);
  const runRes = runInsert.run(orgId, name, model, startedAt);
  const runId = Number(runRes.lastInsertRowid);
  const caseInsert = db.prepare(`INSERT INTO eval_cases (run_id, case_id, prompt, system, expect, expect_mode, status, output, latency_ms, input_tokens, output_tokens, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const results: EvalCaseResult[] = [];
  let passedCount = 0;
  let failedCount = 0;
  let errorCount = 0;

  for (const c of cases) {
    const start = Date.now();
    let route: RouteResult;
    try {
      route = routeRequest(
        Math.ceil(c.prompt.length / 4),
        undefined,
        // Pin the model the operator asked for (look up by model_id first
        // and pass as preferredModelDbId so the router prefers it).
        lookupModelDbId(model, db),
        false, false, undefined, undefined, false, orgId,
      );
    } catch (err: any) {
      errorCount++;
      const r: EvalCaseResult = {
        caseId: c.id, prompt: c.prompt, system: c.system, output: null,
        passed: null, latencyMs: Date.now() - start, inputTokens: null, outputTokens: null,
        error: sanitizeProviderErrorMessage(err?.message) ?? 'no available key',
      };
      results.push(r);
      caseInsert.run(runId, c.id, c.prompt, c.system ?? null, c.expect ?? null, c.expectMode, 'error', null, r.latencyMs, null, null, r.error);
      continue;
    }
    const messages: { role: 'system' | 'user'; content: string }[] = [];
    if (c.system) messages.push({ role: 'system', content: c.system });
    messages.push({ role: 'user', content: c.prompt });
    try {
      const out = await route.provider.chatCompletion(
        route.apiKey, messages, route.modelId, {},
      );
      const choice = out.choices?.[0];
      const text = typeof choice?.message?.content === 'string'
        ? choice.message.content
        : Array.isArray(choice?.message?.content)
          ? choice.message.content.map((b: any) => b?.text ?? '').join('')
          : '';
      const latency = Date.now() - start;
      const inT = out.usage?.prompt_tokens ?? 0;
      const outT = out.usage?.completion_tokens ?? 0;
      recordRequest(route.platform, route.modelId, route.keyId, orgId!);
      recordTokens(route.platform, route.modelId, route.keyId, orgId!, inT + outT);
      recordSuccess(route.modelDbId);
      const passed = evaluateExpectation(text, c.expect, c.expectMode);
      if (passed === true) passedCount++;
      else if (passed === false) failedCount++;
      const r: EvalCaseResult = {
        caseId: c.id, prompt: c.prompt, system: c.system, output: text, passed,
        latencyMs: latency, inputTokens: inT, outputTokens: outT, error: null,
      };
      results.push(r);
      caseInsert.run(runId, c.id, c.prompt, c.system ?? null, c.expect ?? null, c.expectMode, passed === true ? 'pass' : passed === false ? 'fail' : 'ok', text, latency, inT, outT, null);
    } catch (err: any) {
      const safe = sanitizeProviderErrorMessage(err?.message);
      errorCount++;
      setCooldown(route.platform, route.modelId, route.keyId,
        getCooldownDurationForLimit(route.platform, route.modelId, route.keyId, orgId!, {
          rpd: route.rpdLimit, tpd: route.tpdLimit,
        }, err?.retryAfterMs));
      recordRateLimitHit(route.modelDbId);
      const r: EvalCaseResult = {
        caseId: c.id, prompt: c.prompt, system: c.system, output: null,
        passed: null, latencyMs: Date.now() - start, inputTokens: null, outputTokens: null,
        error: safe,
      };
      results.push(r);
      caseInsert.run(runId, c.id, c.prompt, c.system ?? null, c.expect ?? null, c.expectMode, 'error', null, r.latencyMs, null, null, safe);
    }
  }

  db.prepare(`UPDATE eval_runs SET finished_at = ?, status = 'done', total_cases = ?, passed = ?, failed = ?, errored = ? WHERE id = ?`)
    .run(new Date().toISOString(), cases.length, passedCount, failedCount, errorCount, runId);

  res.status(201).json({
    runId,
    name,
    model,
    startedAt,
    total: cases.length,
    passed: passedCount,
    failed: failedCount,
    errored: errorCount,
    results,
  });
}));

function lookupModelDbId(modelId: string, db: ReturnType<typeof getDb>): number | undefined {
  const row = db.prepare('SELECT id FROM models WHERE model_id = ? AND enabled = 1 LIMIT 1').get(modelId) as { id: number } | undefined;
  return row?.id;
}

function evaluateExpectation(output: string, expect: string | undefined, mode: 'substring' | 'equals' | 'regex'): boolean | null {
  if (!expect) return null;
  if (mode === 'equals') return output.trim() === expect.trim();
  if (mode === 'regex') {
    try { return new RegExp(expect).test(output); } catch { return null; }
  }
  return output.toLowerCase().includes(expect.toLowerCase());
}

evalRouter.get('/runs', handle(async (req, res) => {
  const orgId = req.orgId ?? 1;
  const rows = getDb().prepare(`
    SELECT id, name, model, started_at, finished_at, status, total_cases, passed, failed, errored
      FROM eval_runs WHERE org_id = ?
     ORDER BY id DESC LIMIT 50
  `).all(orgId);
  res.json({ runs: rows });
}));

evalRouter.get('/runs/:id', handle(async (req, res) => {
  const id = parseInt(String(req.params.id ?? ''), 10);
  if (isNaN(id)) { res.status(400).json({ error: 'invalid id' }); return; }
  const orgId = req.orgId ?? 1;
  const run = getDb().prepare(`
    SELECT id, name, model, started_at, finished_at, status, total_cases, passed, failed, errored
      FROM eval_runs WHERE id = ? AND org_id = ?
  `).get(id, orgId);
  if (!run) { res.status(404).json({ error: 'run not found' }); return; }
  const cases = getDb().prepare(`
    SELECT case_id, prompt, system, expect, expect_mode, status, output, latency_ms, input_tokens, output_tokens, error
      FROM eval_cases WHERE run_id = ? ORDER BY id ASC
  `).all(id);
  res.json({ run, cases });
}));
