import { Router } from 'express';
import type { Request, Response } from 'express';
import type { ParamsDictionary as _ParamsDictionary } from 'express-serve-static-core';

import { z } from 'zod';
import type { Platform } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';
import { resolveProvider } from '../providers/index.js';
import { encrypt, decrypt, maskKey } from '../lib/crypto.js';
import { detectProvider, probeAmbiguousOpenAICompat } from '../services/key-detector.js';
import { getSupportedPlatforms, getSupportedPlatformIds, parseEnvKeys } from '../data/platform-catalog.js';
import { ensureKeylessDefaults, DEFAULT_KEYLESS_CHAT_PLATFORMS } from '../services/keyless-defaults.js';
import { discoverModelsForKey } from '../services/model-discovery.js';

export const keysRouter = Router();

/** F1.5 (2026-07-21) — parse the JSON-encoded `extra_headers` column from
 *  an api_keys row, returning a plain Record on success and null on bad
 *  input. Mirrors the helper in services/router.ts but kept local so the
 *  routes file has no provider-service import cycle. */
function safeJsonParse(json: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch {
    // Bad JSON in the DB is operator error; don't break the GET.
  }
  return null;
}

// Dynamically derived from providers/index.ts + embeddings-only platforms so
// the keys allowlist can never drift out of sync with registered providers.
const PLATFORMS = getSupportedPlatformIds() as [Platform, ...Platform[]];

const addKeySchema = z.object({
  platform: z.enum(PLATFORMS),
  key: z.string().optional(),
  label: z.string().optional(),
  weight: z.number().int().min(1).max(100).optional(),
  monthlyTokenBudget: z.number().int().nonnegative().nullable().optional(),
  groupLabel: z.string().max(64).nullable().optional(),
  baseUrl: z.string().url('baseUrl must be a valid URL').optional(),
  apiStyle: z.enum(['openai', 'anthropic', 'passthrough']).optional(),
  path: z.string().optional(),
  headers: z.record(z.string()).optional(),
}).refine(
  (data) => data.platform !== 'custom' || (data.baseUrl && data.baseUrl.trim().length > 0),
  { message: 'baseUrl is required for custom platform', path: ['baseUrl'] },
).refine(
  (data) => data.platform === 'custom' || (!data.baseUrl && !data.apiStyle && !data.path && !data.headers),
  { message: 'baseUrl / apiStyle / path / headers are only valid for platform="custom"', path: ['platform'] },
);

const updateKeySchema = z.object({
  enabled: z.boolean().optional(),
  label: z.string().optional(),
  weight: z.number().int().min(1).max(100).optional(),
  monthlyTokenBudget: z.number().int().nonnegative().nullable().optional(),
  groupLabel: z.string().max(64).nullable().optional(),
}).refine(
  data =>
    data.enabled !== undefined ||
    data.label !== undefined ||
    data.weight !== undefined ||
    data.monthlyTokenBudget !== undefined ||
    data.groupLabel !== undefined,
  { message: 'At least one of enabled, label, weight, monthlyTokenBudget, or groupLabel must be provided' },
);

// GET /api/keys/platforms — dynamic catalog of all supported providers
keysRouter.get('/platforms', (_req: Request, res: Response) => {
  res.json({ platforms: getSupportedPlatforms() });
});

// POST /api/keys/enable-keyless — idempotently enable free anonymous providers for this org
keysRouter.post('/enable-keyless', (req: Request, res: Response) => {
  const orgId = req.orgId!;
  const body = req.body as { platforms?: string[] } | undefined;
  const targets = Array.isArray(body?.platforms) && body.platforms.length > 0
    ? body.platforms
    : DEFAULT_KEYLESS_CHAT_PLATFORMS;
  const enabled = ensureKeylessDefaults(getDb(), orgId, targets);
  res.json({ enabled, count: enabled.length });
});

// POST /api/keys/import-env — bulk import keys from pasted .env text (supports dryRun preview)
const importEnvSchema = z.object({
  envText: z.string().min(1),
  dryRun: z.boolean().optional(),
  only: z.array(z.string()).optional(),
});

keysRouter.post('/import-env', (req: Request, res: Response) => {
  const parsed = importEnvSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const orgId = req.orgId!;
  const entries = parseEnvKeys(parsed.data.envText);
  const onlySet = parsed.data.only && parsed.data.only.length > 0
    ? new Set(parsed.data.only.map(s => s.toUpperCase()))
    : null;

  const preview = entries.map(e => ({
    envVar: e.envVar,
    platform: e.platform,
    maskedKey: maskKey(e.value),
    selected: e.platform !== null && (!onlySet || onlySet.has(e.envVar.toUpperCase())),
  }));

  if (parsed.data.dryRun) {
    res.json({
      dryRun: true,
      detected: preview.length,
      importable: preview.filter(p => p.selected).length,
      entries: preview,
    });
    return;
  }

  const db = getDb();
  const insert = db.prepare(`
    INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, ?, ?, ?, ?, ?, 'unknown', 1)
  `);
  const imported: Array<{ id: number; platform: Platform; envVar: string; maskedKey: string }> = [];
  const skipped: Array<{ envVar: string; reason: string }> = [];

  const tx = db.transaction(() => {
    for (const e of entries) {
      if (!e.platform) {
        skipped.push({ envVar: e.envVar, reason: 'unrecognized env variable' });
        continue;
      }
      if (onlySet && !onlySet.has(e.envVar.toUpperCase())) {
        skipped.push({ envVar: e.envVar, reason: 'not selected' });
        continue;
      }
      const { encrypted, iv, authTag } = encrypt(e.value, orgId);
      const info = insert.run(orgId, e.platform, e.envVar, encrypted, iv, authTag);
      imported.push({
        id: Number(info.lastInsertRowid),
        platform: e.platform,
        envVar: e.envVar,
        maskedKey: maskKey(e.value),
      });
    }
  });
  tx();

  res.status(201).json({ dryRun: false, importedCount: imported.length, imported, skipped });
});

// GET /api/keys/export?format=json|env|csv&reveal=0|1 — org-scoped export (masked by default)
keysRouter.get('/export', (req: Request, res: Response) => {
  const format = String(req.query.format ?? 'json').toLowerCase();
  const reveal = req.query.reveal === '1' || req.query.reveal === 'true';
  const orgId = req.orgId!;
  const db = getDb();

  if (reveal && req.user?.userId) {
    const member = db.prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
      .get(orgId, req.user.userId) as { role: string } | undefined;
    if (member && member.role !== 'owner' && member.role !== 'admin') {
      res.status(403).json({ error: { message: 'Only org owners or admins can export unmasked keys' } });
      return;
    }
  }

  const rows = db.prepare(
    'SELECT id, platform, label, encrypted_key, iv, auth_tag, base_url, enabled, status FROM api_keys WHERE org_id = ? AND archived = 0 ORDER BY platform ASC, id ASC',
  ).all(orgId) as Array<{
    id: number; platform: string; label: string; encrypted_key: string; iv: string; auth_tag: string;
    base_url: string | null; enabled: number; status: string;
  }>;

  const items = rows.map(r => {
    let keyVal = '****';
    try {
      const dec = decrypt(r.encrypted_key, r.iv, r.auth_tag, orgId);
      keyVal = reveal ? dec : maskKey(dec);
    } catch {
      keyVal = '[decrypt failed]';
    }
    return {
      id: r.id,
      platform: r.platform,
      label: r.label,
      key: keyVal,
      baseUrl: r.base_url,
      enabled: r.enabled === 1,
      status: r.status,
    };
  });

  if (format === 'env') {
    const lines = items.map(it => {
      const varName = `${it.platform.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
      return `${varName}=${it.key}`;
    });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(lines.join('\n') + (lines.length ? '\n' : ''));
    return;
  }

  if (format === 'csv') {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      'id,platform,label,key,base_url,enabled,status',
      ...items.map(it => [it.id, it.platform, it.label, it.key, it.baseUrl ?? '', it.enabled, it.status].map(esc).join(',')),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(lines.join('\n') + '\n');
    return;
  }

  res.json({ format: 'json', revealed: reveal, keys: items });
});

// ── Smart Key Detection (Phase A.1, 2026-07-12) ────────────────────────
keysRouter.get('/detect', async (req: Request, res: Response) => {
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  const wantProbe = req.query.probe === '1' || req.query.probe === 'true';
  if (!key) {
    res.status(400).json({ error: { message: 'key query parameter is required' } });
    return;
  }
  const prefixMatches = detectProvider(key);
  if (!wantProbe || prefixMatches[0]?.confidence === 'high' || prefixMatches[0]?.platform === 'unknown') {
    res.json({ matches: prefixMatches, probed: false });
    return;
  }
  try {
    const top = await probeAmbiguousOpenAICompat(key, prefixMatches, {
      signal: (req as unknown as { signal?: AbortSignal }).signal,
      timeoutMs: 3000,
      maxAttempts: 3,
    });
    res.json({ matches: [top, ...prefixMatches.slice(1)], probed: true });
  } catch (err) {
    res.json({ matches: prefixMatches, probed: false, probeError: err instanceof Error ? err.message : String(err) });
  }
});

// List all keys (masked)
keysRouter.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const orgId = req.orgId!;
  // Filter out archived keys (Phase 2.6) — they remain in the table so the
  // operator can un-archive them via POST /api/keys/:id/unarchive, but they
  // don't pollute the dashboard list.
  const rows = db.prepare(
    "SELECT * FROM api_keys WHERE org_id = ? AND archived = 0 ORDER BY created_at DESC"
  ).all(orgId) as any[];

  const keys = rows.map(row => {
    let maskedKey = '****';
    try {
      // Phase 1.3: org-scoped HKDF — pass req.orgId so the dashboard's
      // masked display matches what was stored at POST time. Without it,
      // getOrgKey(undefined).toString() throws and the catch block stamps
      // every row as '[decrypt failed]'.
      const realKey = decrypt(row.encrypted_key, row.iv, row.auth_tag, req.orgId!);
      maskedKey = maskKey(realKey);
    } catch {
      maskedKey = '[decrypt failed]';
    }
    return {
      id: row.id,
      platform: row.platform,
      label: row.label,
      maskedKey,
      baseUrl: row.base_url ?? null,
      apiStyle: row.api_style ?? 'openai',
      path: row.request_path ?? null,
      headers: row.extra_headers ? safeJsonParse(row.extra_headers) : null,
      status: row.status,
      enabled: row.enabled === 1,
      weight: row.weight ?? 1,
      monthlyTokenBudget: row.monthly_token_budget ?? null,
      groupLabel: row.group_label ?? null,
      createdAt: row.created_at,
      lastCheckedAt: row.last_checked_at,
    };
  });

  res.json(keys);
});

// Add a key
keysRouter.post('/', (req: Request, res: Response) => {
  const parsed = addKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }

  const { platform, label } = parsed.data;
  const weight = parsed.data.weight ?? 1;
  const monthlyTokenBudget = parsed.data.monthlyTokenBudget ?? null;
  const groupLabel = parsed.data.groupLabel ?? null;
  const isKeyless = resolveProvider(platform)?.keyless === true;
  const rawKey = parsed.data.key?.trim() ?? '';

  if (!isKeyless && !rawKey) {
    res.status(400).json({ error: { message: 'key is required' } });
    return;
  }

  // Keyless providers (Kilo anon) store a sentinel so routing sees the platform
  // as configured; the provider omits the auth header on outgoing calls.
  const keyToStore = isKeyless ? (rawKey || 'no-key') : rawKey;

  const db = getDb();

  // F1.5 (2026-07-21) — for `platform === 'custom'`, accept the new baseUrl +
  // apiStyle + path + headers fields. Re-route to the Anthropic adapter when
  // the operator asks for it, or the PassthroughProvider when apiStyle is
  // 'passthrough'. This is the universal-key path: the operator can add a
  // MiniMax key against their subscription baseUrl, an Anthropic direct
  // key, a Claude Code OAuth token, or any other OpenAI-compat endpoint
  // with a custom path or auth header — all from the same form, all routing
  // through one proxy.
  const isCustom = platform === 'custom';
  const baseUrl = isCustom ? parsed.data.baseUrl!.trim().replace(/\/+$/, '') : null;
  const apiStyle = isCustom ? (parsed.data.apiStyle ?? 'openai') : 'openai';
  const requestPath = isCustom && parsed.data.path && parsed.data.path.trim().length > 0
    ? (parsed.data.path.trim().startsWith('/') ? parsed.data.path.trim() : `/${parsed.data.path.trim()}`)
    : null;
  const extraHeadersJson = isCustom && parsed.data.headers && Object.keys(parsed.data.headers).length > 0
    ? JSON.stringify(parsed.data.headers)
    : null;

  // A keyless provider needs only one sentinel row — re-enable an existing one
  // instead of piling up duplicates each time the user clicks "Add".
  if (isKeyless) {
    const existing = db.prepare('SELECT id FROM api_keys WHERE platform = ? AND org_id = ? LIMIT 1').get(platform, req.orgId!) as { id: number } | undefined;
    if (existing) {
      db.prepare("UPDATE api_keys SET enabled = 1, status = 'unknown', weight = ?, monthly_token_budget = ?, group_label = ? WHERE id = ?")
        .run(weight, monthlyTokenBudget, groupLabel, existing.id);
      res.status(200).json({
        id: existing.id,
        platform,
        label: label ?? '',
        maskedKey: maskKey(keyToStore),
        status: 'unknown',
        enabled: true,
        weight,
        monthlyTokenBudget,
        groupLabel,
      });
      return;
    }
  }

  // For custom providers, also check for an existing row with the same
  // baseUrl+apiStyle pair so re-adding the same endpoint updates the
  // key/label rather than piling up duplicates. F1.5 also factors in
  // request_path so a single baseUrl with two different paths (e.g. one
  // for chat, one for embeddings) stays as two distinct rows.
  if (isCustom) {
    const existing = db.prepare(
      "SELECT id FROM api_keys WHERE platform = 'custom' AND base_url = ? AND api_style = ? AND COALESCE(request_path, '') = ? AND org_id = ? LIMIT 1",
    ).get(baseUrl, apiStyle, requestPath ?? '', req.orgId!) as { id: number } | undefined;
    if (existing) {
      const { encrypted, iv, authTag } = encrypt(keyToStore, req.orgId!);
      db.prepare(
        "UPDATE api_keys SET label = ?, encrypted_key = ?, iv = ?, auth_tag = ?, status = 'unknown', enabled = 1, extra_headers = ?, weight = ?, monthly_token_budget = ?, group_label = ? WHERE id = ?",
      ).run(label ?? '', encrypted, iv, authTag, extraHeadersJson, weight, monthlyTokenBudget, groupLabel, existing.id);
      res.status(200).json({
        id: existing.id,
        platform,
        label: label ?? '',
        maskedKey: maskKey(keyToStore),
        status: 'unknown',
        enabled: true,
        weight,
        monthlyTokenBudget,
        groupLabel,
        baseUrl,
        apiStyle,
        path: requestPath,
        headers: parsed.data.headers ?? null,
      });
      return;
    }
  }

  const { encrypted, iv, authTag } = encrypt(keyToStore, req.orgId!);
  const result = isCustom
    ? db.prepare(`
        INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url, api_style, request_path, extra_headers, weight, monthly_token_budget, group_label)
        VALUES (?, ?, ?, ?, ?, ?, 'unknown', 1, ?, ?, ?, ?, ?, ?, ?)
      `).run(req.orgId!, platform, label ?? '', encrypted, iv, authTag, baseUrl, apiStyle, requestPath, extraHeadersJson, weight, monthlyTokenBudget, groupLabel)
    : db.prepare(`
        INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, weight, monthly_token_budget, group_label)
        VALUES (?, ?, ?, ?, ?, ?, 'unknown', 1, ?, ?, ?)
      `).run(req.orgId!, platform, label ?? '', encrypted, iv, authTag, weight, monthlyTokenBudget, groupLabel);

  res.status(201).json({
    id: result.lastInsertRowid,
    platform,
    label: label ?? '',
    maskedKey: maskKey(keyToStore),
    status: 'unknown',
    enabled: true,
    weight,
    monthlyTokenBudget,
    groupLabel,
    ...(isCustom ? { baseUrl, apiStyle, path: requestPath, headers: parsed.data.headers ?? null } : {}),
  });
});

// ── Custom OpenAI-compatible providers (#117, #212) ───────────────────────
// User-configured endpoints (llama.cpp / LM Studio / vLLM / Ollama / any
// OpenAI-compatible base_url). Each DISTINCT base_url gets its own 'custom'
// api_keys row, and every registered model binds to its endpoint's key via
// models.key_id — so several custom providers coexist without overwriting
// each other (#212). Re-submitting an existing base_url updates its key/label;
// re-registering an existing model id re-binds it to the submitted endpoint.
// A model can be given as a bare id ("qwen3:4b") or as {model, displayName}.
// `model`/`displayName` (singular) stay supported for older clients; `models`
// (plural) lets one submit bind several model ids to the same endpoint. (#281)
const modelEntrySchema = z.union([
  z.string().min(1),
  z.object({ model: z.string().min(1), displayName: z.string().optional() }),
]);
const customProviderSchema = z.object({
  baseUrl: z.string().url('baseUrl must be a valid URL'),
  model: z.string().optional(),
  models: z.array(modelEntrySchema).optional(),
  displayName: z.string().optional(),
  apiKey: z.string().optional(),
  label: z.string().optional(),
}).refine(
  d => (d.model && d.model.trim().length > 0) || (d.models && d.models.length > 0),
  { message: 'model or models is required' },
);

keysRouter.post('/custom', (req: Request, res: Response) => {
  const parsed = customProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }

  const baseUrl = parsed.data.baseUrl.trim().replace(/\/+$/, '');
  // Local servers often need no key; keep a sentinel so there's always a bearer.
  const rawKey = parsed.data.apiKey?.trim() || 'no-key';
  const label = parsed.data.label ?? 'Custom';

  // Flatten singular + plural inputs into one list, dedupe by model id, drop
  // blanks. The singular `displayName` only applies to a lone `model` (it can't
  // sensibly fan out across many ids).
  const entries: { modelId: string; displayName: string }[] = [];
  const seen = new Set<string>();
  const addEntry = (rawId: string, rawDisplay?: string) => {
    const modelId = rawId.trim();
    if (!modelId || seen.has(modelId)) return;
    seen.add(modelId);
    entries.push({ modelId, displayName: (rawDisplay?.trim() || modelId) });
  };
  if (parsed.data.model?.trim()) addEntry(parsed.data.model, parsed.data.displayName);
  for (const m of parsed.data.models ?? []) {
    if (typeof m === 'string') addEntry(m);
    else addEntry(m.model, m.displayName);
  }

  if (entries.length === 0) {
    res.status(400).json({ error: { message: 'model or models is required' } });
    return;
  }

  const db = getDb();
  const upsert = db.transaction(() => {
    // One 'custom' key row PER ENDPOINT (matched on base_url). Re-submitting
    // the same endpoint updates its key/label; a new base_url gets its own
    // row instead of clobbering the previous provider. (#212)
    const existing = db.prepare("SELECT id FROM api_keys WHERE platform = 'custom' AND base_url = ? AND org_id = ? LIMIT 1")
      .get(baseUrl, req.orgId!) as { id: number } | undefined;
    let keyId: number;
    if (existing) {
      const { encrypted, iv, authTag } = encrypt(rawKey, req.orgId!);
      db.prepare("UPDATE api_keys SET label = ?, encrypted_key = ?, iv = ?, auth_tag = ?, status = 'unknown', enabled = 1 WHERE id = ?")
        .run(label, encrypted, iv, authTag, existing.id);
      keyId = existing.id;
    } else {
      const { encrypted, iv, authTag } = encrypt(rawKey, req.orgId!);
      const r = db.prepare(`
        INSERT INTO api_keys (org_id, platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
        VALUES (?, 'custom', ?, ?, ?, ?, 'unknown', 1, ?)
      `).run(req.orgId!, label, encrypted, iv, authTag, baseUrl);
      keyId = Number(r.lastInsertRowid);
    }

    const registered: { modelDbId: number; model: string; displayName: string }[] = [];
    for (const { modelId, displayName } of entries) {
      // Register each model bound to THIS endpoint's key. Custom models carry no
      // rate limits and sort last in the intelligence preset (size_label tier).
      // Re-registering an existing model id re-binds it (model ids are unique
      // per platform, so one id can't live on two endpoints at once).
      db.prepare(`
        INSERT INTO models
          (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
           rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
        VALUES ('custom', ?, ?, 50, 50, 'Custom', NULL, NULL, NULL, NULL, '', NULL, 1, ?)
        ON CONFLICT(platform, model_id)
        DO UPDATE SET display_name = excluded.display_name, key_id = excluded.key_id, enabled = 1
      `).run(modelId, displayName, keyId);

      const modelRow = db.prepare("SELECT id FROM models WHERE platform = 'custom' AND model_id = ?").get(modelId) as { id: number };

      // Append to the fallback chain if not already present.
      const inChain = db.prepare('SELECT 1 FROM fallback_config WHERE model_db_id = ?').get(modelRow.id);
      if (!inChain) {
        const max = db.prepare('SELECT COALESCE(MAX(priority), 0) AS m FROM fallback_config').get() as { m: number };
        db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)').run(modelRow.id, max.m + 1);
      }

      registered.push({ modelDbId: modelRow.id, model: modelId, displayName });
    }

    return { keyId, registered };
  });

  const { keyId, registered } = upsert();
  // `model`/`displayName`/`modelDbId` echo the first model for older clients;
  // `models` carries the full set registered in this call.
  const first = registered[0]!;
  res.status(201).json({
    success: true,
    keyId,
    modelDbId: first.modelDbId,
    platform: 'custom',
    baseUrl,
    model: first.model,
    displayName: first.displayName,
    models: registered,
    maskedKey: maskKey(rawKey),
  });
});

// Phase 2.4 — auto-discover models from a custom endpoint by calling its
// /v1/models. POST /api/keys/custom/:id/sync-models re-runs discovery and
// inserts any new model ids (existing ones are kept untouched via the
// ON CONFLICT clause). Discovered models are inserted disabled by default
// — the operator enables them in the dashboard. Matches api-gateway's
// "auto-discover on custom provider creation" behavior, but re-runnable.
keysRouter.post('/custom/:id/sync-models', async (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }

  const db = getDb();
  const row = db.prepare(
    "SELECT base_url, platform FROM api_keys WHERE id = ? AND org_id = ? AND platform IN ('custom', 'openrouter', 'opencode')"
  ).get(id, req.orgId!) as { base_url: string | null; platform: string } | undefined;
  if (!row || !row.base_url) {
    res.status(404).json({ error: { message: 'Custom provider not found' } });
    return;
  }

  // Phase 3.6 — free-only enforcement on OpenRouter / OpenCode. The whole
  // point of this fork is to ride free tiers; allowing paid models in
  // silently turns us into a credit-burner with no rate-limit tracking.
  // Reject the whole sync if any non-free model_id sneaks through.
  const isFreeOnlyPlatform = row.platform === 'openrouter' || row.platform === 'opencode';
  const freeOnly = (modelId: string) => modelId.endsWith(':free');

  // Hard timeout via AbortSignal so a dead endpoint can't hang the dashboard.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const r = await fetch(`${row.base_url.replace(/\/+$/, '')}/models`, { signal: controller.signal });
    clearTimeout(timer);
    if (!r.ok) {
      res.status(502).json({ error: { message: `Upstream returned ${r.status} on /v1/models` } });
      return;
    }
    const payload = await r.json() as { data?: { id: string }[] };
    const discovered = (payload.data ?? []).map(m => m.id).filter(Boolean);

    // Phase 3.6 enforcement — reject the whole sync if any non-free model
    // slipped through. Refuse to insert anything rather than partial success,
    // so an operator who mistakenly points a sync at a paid-tier endpoint
    // sees a clear failure instead of a half-empty catalog.
    if (isFreeOnlyPlatform && process.env.ALLOW_PAID_MODELS !== '1') {
      const paid = discovered.filter(m => !freeOnly(m));
      if (paid.length > 0) {
        res.status(400).json({
          error: {
            message: `Discovery returned ${paid.length} non-':free' model(s) for ${row.platform}; refusing to insert. Free-only is required. Set ALLOW_PAID_MODELS=1 to bypass.`,
            paid,
          },
        });
        return;
      }
    }

    if (discovered.length === 0) {
      res.status(200).json({ success: true, added: 0, message: 'No models returned by endpoint' });
      return;
    }
    const insert = db.prepare(`
      INSERT OR IGNORE INTO models
        (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
         rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, key_id)
      VALUES (?, ?, ?, 50, 50, 'Custom', NULL, NULL, NULL, NULL, '', NULL, 0, ?)
    `);
    const appendChain = db.prepare(`
      INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
      SELECT id, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), 0
      FROM models WHERE platform = ? AND model_id = ? AND key_id = ?
    `);
    let added = 0;
    const txn = db.transaction(() => {
      for (const modelId of discovered) {
        const result = insert.run(row.platform, modelId, modelId, id);
        if (result.changes > 0) {
          added++;
          // Re-fetch to get the model id for chain append (no-op on conflict).
          const modelRow = db.prepare(
            "SELECT id FROM models WHERE platform = ? AND model_id = ? AND key_id = ?"
          ).get(row.platform, modelId, id) as { id: number } | undefined;
          if (modelRow) {
            appendChain.run(row.platform, modelId, id);
          }
        }
      }
    });
    txn();
    res.status(200).json({ success: true, added, total: discovered.length, models: discovered });
  } catch (err: any) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      res.status(504).json({ error: { message: 'Discovery timed out after 10s' } });
    } else {
      res.status(502).json({ error: { message: `Discovery failed: ${err.message}` } });
    }
  }
});

// Discover models from any OpenAI-compatible provider's /models endpoint.
keysRouter.post('/:id/discover-models', async (req: Request, res: Response) => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }
  const body = (req.body ?? {}) as { freeOnly?: boolean; enableNew?: boolean };
  try {
    const result = await discoverModelsForKey(id, req.orgId!, {
      freeOnly: typeof body.freeOnly === 'boolean' ? body.freeOnly : undefined,
      enableNew: typeof body.enableNew === 'boolean' ? body.enableNew : undefined,
    });
    res.json(result);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
    res.status(status).json({ error: { message: e.message ?? 'Model discovery failed' } });
  }
});

// Phase 2.6 — Soft-delete (archive) for keys. Hides a key from the dashboard
// list and from the model's available-keys check, but keeps the row so the
// operator can un-archive later and recover any custom models that depended
// on this endpoint. Org-scoped: you can only archive your own keys.
keysRouter.post('/:id/archive', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }
  const db = getDb();
  const row = db.prepare(
    'SELECT id, org_id FROM api_keys WHERE id = ? AND org_id = ? AND archived = 0'
  ).get(id, req.orgId!) as { id: number; org_id: number } | undefined;
  if (!row) {
    // Either the key doesn't exist, belongs to a different org, or is
    // already archived. Treat all of those as 404 to avoid leaking info.
    res.status(404).json({ error: { message: 'Key not found' } });
    return;
  }
  // Mark archived + mark all models tied to this key archived too, so they
  // drop out of /v1/models and the dashboard's model list. Re-discovering
  // (via sync-models) on an unarchived key will restore the models.
  const txn = db.transaction(() => {
    db.prepare('UPDATE api_keys SET archived = 1 WHERE id = ?').run(id);
    db.prepare('UPDATE models SET archived = 1 WHERE key_id = ?').run(id);
  });
  txn();
  res.status(200).json({ success: true, archived: true });
});

keysRouter.post('/:id/unarchive', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }
  const db = getDb();
  const row = db.prepare(
    'SELECT id, org_id FROM api_keys WHERE id = ? AND org_id = ? AND archived = 1'
  ).get(id, req.orgId!) as { id: number; org_id: number } | undefined;
  if (!row) {
    res.status(404).json({ error: { message: 'Archived key not found' } });
    return;
  }
  const txn = db.transaction(() => {
    db.prepare('UPDATE api_keys SET archived = 0 WHERE id = ?').run(id);
    db.prepare('UPDATE models SET archived = 0 WHERE key_id = ?').run(id);
  });
  txn();
  res.status(200).json({ success: true, archived: false });
});

// Delete a key
keysRouter.delete('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }

  const db = getDb();
  // Phase 1.4: scope by org_id so a request from org A cannot delete org B's key.
  const row = db.prepare('SELECT platform FROM api_keys WHERE id = ? AND org_id = ?').get(id, req.orgId!) as { platform: string } | undefined;
  if (!row) {
    res.status(404).json({ error: { message: 'Key not found' } });
    return;
  }

  const remove = db.transaction(() => {
    db.prepare('DELETE FROM api_keys WHERE id = ? AND org_id = ?').run(id, req.orgId!);
    // Custom models exist only because POST /custom registered them alongside
    // their endpoint key (#117) — they can't route without it. Cascade away
    // the models bound to THIS endpoint (#212); other custom providers keep
    // theirs. Legacy rows (key_id NULL) are swept once no custom keys remain,
    // so they never linger in the fallback chain forever (#189).
    if (row.platform === 'custom') {
      db.prepare("DELETE FROM fallback_config WHERE model_db_id IN (SELECT id FROM models WHERE platform = 'custom' AND key_id = ?)").run(id);
      db.prepare("DELETE FROM models WHERE platform = 'custom' AND key_id = ?").run(id);
      const remaining = db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE platform = 'custom'").get() as { n: number };
      if (remaining.n === 0) {
        db.prepare("DELETE FROM fallback_config WHERE model_db_id IN (SELECT id FROM models WHERE platform = 'custom')").run();
        db.prepare("DELETE FROM models WHERE platform = 'custom'").run();
      }
    }
  });
  remove();

  res.json({ success: true });
});

// Toggle all keys for a platform
keysRouter.patch('/platform/:platform', (req: Request, res: Response) => {
  const platform = req.params.platform as string;
  if (!(PLATFORMS as readonly string[]).includes(platform)) {
    res.status(400).json({ error: { message: `Invalid platform '${platform}'` } });
    return;
  }

  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: { message: 'enabled must be a boolean' } });
    return;
  }

  const db = getDb();
  // Phase 1.4: scope platform-toggle by org_id.
  const result = db.prepare('UPDATE api_keys SET enabled = ? WHERE platform = ? AND org_id = ?').run(enabled ? 1 : 0, platform, req.orgId!);

  res.json({ success: true, enabled, updatedKeys: result.changes });
});

// Update key (toggle enable/disable or edit label)
keysRouter.patch('/:id', (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: { message: 'Invalid key ID' } });
    return;
  }

  const parsed = updateKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }

  const { enabled, label, weight, monthlyTokenBudget, groupLabel } = parsed.data;
  const updates: string[] = [];
  const values: (string | number | null)[] = [];

  if (enabled !== undefined) {
    updates.push('enabled = ?');
    values.push(enabled ? 1 : 0);
  }
  if (label !== undefined) {
    updates.push('label = ?');
    values.push(label);
  }
  if (weight !== undefined) {
    updates.push('weight = ?');
    values.push(weight);
  }
  if (monthlyTokenBudget !== undefined) {
    updates.push('monthly_token_budget = ?');
    values.push(monthlyTokenBudget);
  }
  if (groupLabel !== undefined) {
    updates.push('group_label = ?');
    values.push(groupLabel);
  }

  values.push(id);

  const db = getDb();
  // Phase 1.4: scope by org_id so updates cannot leak across orgs.
  const result = db.prepare(`UPDATE api_keys SET ${updates.join(', ')} WHERE id = ? AND org_id = ?`).run(...values, req.orgId!);

  if (result.changes === 0) {
    res.status(404).json({ error: { message: 'Key not found' } });
    return;
  }

  const response: Record<string, unknown> = { success: true };
  if (enabled !== undefined) response.enabled = enabled;
  if (label !== undefined) response.label = label;
  if (weight !== undefined) response.weight = weight;
  if (monthlyTokenBudget !== undefined) response.monthlyTokenBudget = monthlyTokenBudget;
  if (groupLabel !== undefined) response.groupLabel = groupLabel;
  res.json(response);
});
