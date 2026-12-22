import type Database from 'better-sqlite3';
import type { Platform } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { resolveProvider } from '../providers/index.js';

export interface DiscoveredModelInfo {
  id: string;
  displayName: string;
  contextWindow: number | null;
  supportsVision: boolean;
  supportsTools: boolean;
  isFree: boolean;
}

export interface DiscoveryResult {
  platform: string;
  keyId: number;
  baseUrl: string;
  totalFetched: number;
  filteredCount: number;
  added: number;
  skippedExisting: number;
  models: DiscoveredModelInfo[];
}

const FREE_SUFFIX_PLATFORMS = new Set([
  'openrouter', 'opencode', 'routeway', 'unorouter', 'orcarouter', 'kilo', 'meldport',
]);

function inferIsFree(platform: string, raw: Record<string, unknown>, id: string): boolean {
  const lower = id.toLowerCase();
  if (lower.endsWith(':free') || lower.endsWith('-free') || lower.includes('/free')) return true;
  const pricing = raw.pricing as { prompt?: string | number; completion?: string | number } | undefined;
  if (pricing) {
    const p = Number(pricing.prompt);
    const c = Number(pricing.completion);
    if (Number.isFinite(p) && Number.isFinite(c) && p === 0 && c === 0) return true;
  }
  return !FREE_SUFFIX_PLATFORMS.has(platform);
}

function inferContextWindow(raw: Record<string, unknown>): number | null {
  for (const field of ['context_length', 'context_window', 'max_context_length', 'input_token_limit']) {
    const v = raw[field];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.round(v);
  }
  return null;
}

function inferVision(raw: Record<string, unknown>, id: string): boolean {
  const arch = raw.architecture as { modality?: string; input_modalities?: string[] } | undefined;
  if (arch?.input_modalities?.includes('image')) return true;
  if (typeof arch?.modality === 'string' && arch.modality.includes('image')) return true;
  return /\b(vl|vision|pixtral|gemini|gpt-4o|llava|gemma-4|qwen.*vl)\b/i.test(id);
}

function inferTools(raw: Record<string, unknown>): boolean {
  const params = raw.supported_parameters;
  if (Array.isArray(params) && params.includes('tools')) return true;
  return true; // conservative default for modern OpenAI-compat chat models
}

interface KeyRowForDiscovery {
  id: number;
  org_id: number;
  platform: string;
  base_url: string | null;
  api_style: string | null;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
}

export async function discoverModelsForKey(
  keyId: number,
  orgId: number,
  options: { freeOnly?: boolean; enableNew?: boolean; timeoutMs?: number; db?: Database.Database } = {},
): Promise<DiscoveryResult> {
  const db = options.db ?? getDb();
  const row = db.prepare(`
    SELECT id, org_id, platform, base_url, api_style, encrypted_key, iv, auth_tag
    FROM api_keys
    WHERE id = ? AND org_id = ? AND archived = 0
  `).get(keyId, orgId) as KeyRowForDiscovery | undefined;

  if (!row) {
    const err = new Error('API key not found') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const provider = resolveProvider(
    row.platform as Platform,
    row.base_url,
    (row.api_style ?? 'openai') as 'openai' | 'anthropic' | 'passthrough',
  );
  const baseUrl = (row.base_url?.trim() || provider?.apiBaseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    const err = new Error(`Platform '${row.platform}' does not expose a discoverable /models URL`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  let apiKey = '';
  if (!provider?.keyless) {
    apiKey = decrypt(row.encrypted_key, row.iv, row.auth_tag, orgId);
  }

  // Kilo's anonymous model list lives at /api/gateway/models (no /v1).
  const modelsUrl = row.platform === 'kilo'
    ? 'https://api.kilo.ai/api/gateway/models'
    : `${baseUrl}/models`;

  const headers: Record<string, string> = {};
  if (!provider?.keyless && apiKey && apiKey !== 'no-key' && apiKey !== '__keyless__') {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const timeoutMs = options.timeoutMs ?? 15_000;
  const res = await fetch(modelsUrl, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`Upstream /models returned HTTP ${res.status}`) as Error & { status?: number };
    err.status = 502;
    throw err;
  }

  const payload = await res.json() as { data?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
  const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : []);

  const freeOnly = options.freeOnly ?? (FREE_SUFFIX_PLATFORMS.has(row.platform) && process.env.ALLOW_PAID_MODELS !== '1');
  const parsedModels: DiscoveredModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const isFree = inferIsFree(row.platform, item, id);
    if (freeOnly && !isFree) continue;
    const displayName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    parsedModels.push({
      id,
      displayName,
      contextWindow: inferContextWindow(item),
      supportsVision: inferVision(item, id),
      supportsTools: inferTools(item),
      isFree,
    });
  }

  const isCustom = row.platform === 'custom';
  const enabledFlag = options.enableNew ? 1 : (FREE_SUFFIX_PLATFORMS.has(row.platform) ? 1 : 0);

  const insertModel = db.prepare(`
    INSERT OR IGNORE INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
      rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window,
      enabled, supports_vision, supports_tools, key_id
    ) VALUES (?, ?, ?, 50, 50, 'Discovered', NULL, NULL, NULL, NULL, '', ?, ?, ?, ?, ?)
  `);
  const findModel = db.prepare('SELECT id FROM models WHERE platform = ? AND model_id = ?');
  const insertFb = db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    VALUES (?, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), ?)
  `);

  let added = 0;
  let skippedExisting = 0;
  const tx = db.transaction(() => {
    for (const m of parsedModels) {
      const info = insertModel.run(
        row.platform,
        m.id,
        m.displayName,
        m.contextWindow,
        enabledFlag,
        m.supportsVision ? 1 : 0,
        m.supportsTools ? 1 : 0,
        isCustom ? keyId : null,
      );
      if (info.changes > 0) {
        added++;
        const insertedRow = findModel.get(row.platform, m.id) as { id: number } | undefined;
        if (insertedRow) insertFb.run(insertedRow.id, enabledFlag);
      } else {
        skippedExisting++;
      }
    }
  });
  tx();

  return {
    platform: row.platform,
    keyId,
    baseUrl,
    totalFetched: rawList.length,
    filteredCount: parsedModels.length,
    added,
    skippedExisting,
    models: parsedModels,
  };
}
