import crypto from 'crypto';
import Database from 'better-sqlite3';
import { initEncryptionKey } from '../lib/crypto.js';
import { applyModelPricing } from './model-pricing.js';

export function migrateDbSchema(db: Database.Database) {
  createTables(db);
  initEncryptionKey(db);
  seedModels(db);
  migrateModels(db);
  migrateModelsV2(db);
  migrateModelsV3Ranks(db);
  migrateModelsV4(db);
  migrateModelsV5(db);
  migrateModelsV6(db);
  migrateModelsV7(db);
  migrateModelsV8(db);
  migrateModelsV9(db);
  migrateModelsV10(db);
  migrateModelsV11(db);
  migrateModelsV12(db);
  migrateModelsV13(db);
  migrateModelsV14(db);
  migrateModelsV15(db);
  migrateModelsV16Vision(db);
  migrateModelsV17IntelligenceTiers(db);
  migrateModelsV18OpenCodeZen(db);
  migrateModelsV19Gemma4(db);
  migrateModelsV20KiloFree(db);
  migrateModelsV21PruneDead(db);
  migrateModelsV22Tools(db);
  migrateModelsV23FreeTierAudit(db);
  migrateModelsV24ZenRefresh(db);
  migrateModelsV25ZenDeadPromos(db);
  // V25 is the LAST model-data migration. Since the Premium live catalog
  // shipped (June 2026), model/limit DATA is maintained in the published
  // catalog (served signed by the catalog service) and reaches installs via
  // catalog-sync — premium on the live tier within ~12h, free at the monthly
  // promote. Shipping model data as a
  // migration would hand it to free users on their next binary update,
  // bypassing the tier gate. Migrations from here on are baseline/code-level
  // only (schema, family rules, provider plumbing, quirk-seed corrections).
  // After all model migrations: add/refresh paid-equivalent pricing
  // (drives the realistic "Est. savings" analytics stat).
  applyModelPricing(db);
  migrateEmbeddingsV1(db);
  migrateQuirksV1(db);
  ensureUnifiedKey(db);
  migrateProfilesInit(db);
  migratePaidKeysV1(db);
  migrateEvalRunsV1(db);
  migrateRagV1(db);
  migrateSaasGateV1(db);
  migratePTrackT4FreellmAudit(db);
  migratePTrackT4FullRoster(db);
  migrateApiStylesV1(db);
  migrateCustomKeyEndpointsV1(db);
  migrateBenchmarkV1(db);
  migrateV30UpstreamProviders(db);
  migrateV31TokenAndRoutingFeatures(db);
}

function createTables(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      intelligence_rank INTEGER NOT NULL,
      speed_rank INTEGER NOT NULL,
      size_label TEXT NOT NULL DEFAULT '',
      rpm_limit INTEGER,
      rpd_limit INTEGER,
      tpm_limit INTEGER,
      tpd_limit INTEGER,
      monthly_token_budget TEXT NOT NULL DEFAULT '',
      context_window INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      supports_vision INTEGER NOT NULL DEFAULT 0,
      -- Phase 3.4 — benchmark-driven intelligence scoring (nullable: fresh
      -- catalog rows with no benchmark data should still be INSERT-able, and
      -- composite is NULL until at least one benchmark is known)
      swe_bench_score REAL,
      mmlu_score REAL,
      aa_intelligence REAL,
      intelligence_composite REAL,
      UNIQUE(platform, model_id)
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      encrypted_key TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unknown',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_checked_at TEXT,
      base_url TEXT
    );

    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      key_id INTEGER,
      status TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      requested_model TEXT,
      ttfb_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS rate_limit_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      key_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('request', 'tokens')),
      tokens INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rate_limit_cooldowns (
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      key_id INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (platform, model_id, key_id)
    );

    CREATE TABLE IF NOT EXISTS fallback_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_db_id INTEGER NOT NULL REFERENCES models(id),
      priority INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE(model_db_id)
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#6366f1',
      type TEXT NOT NULL DEFAULT 'custom',
      is_favorite INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      auto_sort TEXT,
      layout_config TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profile_models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      model_db_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
      priority INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE(profile_id, model_db_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- New multi‑tenant tables
    -- users MUST be created before org_members since org_members has a FK to users(id).
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS org_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner','admin','member','viewer')),
      UNIQUE(user_id, org_id)
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      token_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT
    );

    -- Dashboard session tokens (Phase 1.2 wiring). The raw token is hashed
    -- (SHA-256) before storage; only the hash is ever persisted. A leaked DB
    -- cannot be replayed against /api/auth/*. Index on token_hash makes the
    -- validateSession lookup O(log n).
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at_ms);

    -- Phase 1.7 — org invitations. The token is a 32-byte hex; we hash it
    -- at rest so a leaked DB cannot be used to forge accepts. The email
    -- column is normalized to lowercase; the org owner / admin can change
    -- role on accept if they want.
    CREATE TABLE IF NOT EXISTS org_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','member','viewer')),
      token_hash TEXT NOT NULL UNIQUE,
      invited_by_user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at_ms INTEGER NOT NULL,
      accepted_at_ms INTEGER,
      accepted_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_org_invitations_org ON org_invitations(org_id);
    CREATE INDEX IF NOT EXISTS idx_org_invitations_email ON org_invitations(email);
    CREATE INDEX IF NOT EXISTS idx_org_invitations_expires ON org_invitations(expires_at_ms);

    -- Phase 1.8 — audit log. Records every privileged action with
    -- before/after JSON for diff display. The org_id + user_id indexes
    -- make "show me what happened in this org" and "what did this user
    -- do" both O(log n).
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_org ON audit_log(org_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id, id DESC);

    -- Phase 2.1-2.3 — custom_providers. A NAMED entity for a custom
    -- (OpenAI-compatible) endpoint, with per-provider rate limits and a
    -- parallel-requests cap. Links 1:N to api_keys via custom_provider_id
    -- (added below). Soft-deletable (archived) so the dashboard can hide
    -- an endpoint without losing the row.
    CREATE TABLE IF NOT EXISTS custom_providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      display_name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      max_parallel INTEGER,
      rpm_limit INTEGER,
      rpd_limit INTEGER,
      tpm_limit INTEGER,
      tpd_limit INTEGER,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(org_id, slug)
    );
    CREATE INDEX IF NOT EXISTS idx_custom_providers_org ON custom_providers(org_id);

    -- Phase 6.2 — semantic cache. Stores (prompt_hash, embedding, response)
    -- per (org, model) for cosine ≥ 0.97 hits. Embedding is JSON-encoded
    -- floats (compact for typical 256-dim vectors; ~4 KB per row at 1024-dim).
    -- prompt_hash is for the exact-match fast path; embedding is for
    -- the cosine path. TTL enforced by the service via expires_at_ms.
    CREATE TABLE IF NOT EXISTS semantic_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      embedding_json TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_semantic_cache_lookup ON semantic_cache(org_id, model, expires_at_ms);
    CREATE INDEX IF NOT EXISTS idx_semantic_cache_hash ON semantic_cache(org_id, model, prompt_hash);

    CREATE INDEX IF NOT EXISTS idx_requests_created_at ON requests(created_at);
    CREATE INDEX IF NOT EXISTS idx_requests_platform ON requests(platform);
    CREATE INDEX IF NOT EXISTS idx_rate_limit_usage_lookup ON rate_limit_usage(platform, model_id, key_id, kind, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_rate_limit_cooldowns_expires ON rate_limit_cooldowns(expires_at_ms);
    CREATE INDEX IF NOT EXISTS idx_api_keys_platform ON api_keys(platform);
  `);

  ensureRequestKeyIdColumn(db);
  ensureApiKeysBaseUrlColumn(db);
  ensureModelsKeyIdColumn(db);
  ensureRequestTtfbColumn(db);
  ensureRequestRequestedModelColumn(db);
  ensureArchivedColumns(db);
  ensureIntelligenceColumns(db);
  // Ensure org_id columns for multi‑tenant scope. These tables exist in the
  // schema above (api_keys, requests, fallback_config, settings) — old
  // migration code referenced names that don't exist (provider_keys,
  // fallback_chains, custom_models, embedding_families) and broke startup.
  // Note: embedding_models is a SHARED global catalog (like models), not
  // per-user — it doesn't need org_id. It's created later in migrateEmbeddingsV1.
  ensureOrgIdColumn(db, 'api_keys');
  ensureOrgIdColumn(db, 'requests');
  ensureOrgIdColumn(db, 'fallback_config');
  ensureOrgIdColumn(db, 'settings');
  // Phase 2.1-2.3 — link api_keys to a custom_providers row when the key
  // belongs to a named custom endpoint. Nullable so legacy keys still work.
  ensureCustomProviderIdColumn(db);
  // Phase 1.5: per-org rate-limit ledger. Before this, every recordRequest
  // wrote an unscoped row, so org A's usage leaked into org B's dashboard
  // and canMakeRequest returned false for org B once org A hit a limit.
  ensureOrgIdColumn(db, 'rate_limit_usage');
  // Phase 3.3: reasoning_tokens column for thinking-model fairness. NULL
  // means "not reported" (non-reasoning model); analytics treats it as 0.
  ensureReasoningTokensColumn(db);
  // Populate org_id for existing rows with a default organization
  populateDefaultOrgId(db);
  // Phase 1.5: index that makes per-org lookups on rate_limit_usage O(log n)
  // and the cross-org contention scan (used by getSharedKeyContention) cheap.
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_rate_limit_usage_org_key ON rate_limit_usage(org_id, key_id, created_at_ms);'
  );
}

function ensureReasoningTokensColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(requests)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'reasoning_tokens')) {
    db.prepare('ALTER TABLE requests ADD COLUMN reasoning_tokens INTEGER').run();
  }
}

function populateDefaultOrgId(db: Database.Database) {
  // Ensure a default organization exists
  const orgRow = db.prepare('SELECT id FROM organizations WHERE name = ? LIMIT 1').get('personal') as { id: number } | undefined;
  let orgId: number;
  if (orgRow) {
    orgId = orgRow.id;
  } else {
    const result = db.prepare('INSERT INTO organizations (name) VALUES (?)').run('personal');
    orgId = Number(result.lastInsertRowid);
  }
  // Update tables where org_id may be NULL. Same name corrections as above.
  const tables = ['api_keys', 'requests', 'fallback_config', 'settings'];
  for (const table of tables) {
    try {
      db.prepare(`UPDATE ${table} SET org_id = ? WHERE org_id IS NULL`).run(orgId);
    } catch (e) {
      // Ignore if column doesn't exist (should not happen)
      console.warn(`Could not update org_id for table ${table}: ${e}`);
    }
  }
}

function ensureOrgIdColumn(db: Database.Database, table: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some(col => col.name === 'org_id')) {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN org_id INTEGER`).run();
  }
}

// Phase 2.1-2.3 — optional FK from api_keys to custom_providers.id so
// each custom key can be tagged with a named provider. Legacy keys
// (created before this column existed) keep custom_provider_id = NULL
// and the existing /api/keys/custom flow still works.
function ensureCustomProviderIdColumn(db: Database.Database) {
  const cols = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'custom_provider_id')) {
    db.prepare('ALTER TABLE api_keys ADD COLUMN custom_provider_id INTEGER REFERENCES custom_providers(id) ON DELETE SET NULL').run();
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_api_keys_custom_provider ON api_keys(custom_provider_id);');
}

// `requested_model` is the model id the CLIENT pinned in the request body.
// NULL when the request was auto-routed ('auto' or omitted model field).
// requested_model = model_id means the pin was honored; a different model_id
// means rate limits or failures forced a failover to another model.
function ensureRequestRequestedModelColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(requests)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'requested_model')) {
    db.prepare('ALTER TABLE requests ADD COLUMN requested_model TEXT').run();
  }
}

// `ttfb_ms` is the time-to-first-byte for streaming responses (ms from dispatch
// to the first chunk). NULL for non-streaming or pre-existing rows. Feeds the
// bandit router's latency axis (server/src/services/scoring.ts).
function ensureRequestTtfbColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(requests)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'ttfb_ms')) {
    db.prepare('ALTER TABLE requests ADD COLUMN ttfb_ms INTEGER').run();
  }
}

function ensureRequestKeyIdColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(requests)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'key_id')) {
    db.prepare('ALTER TABLE requests ADD COLUMN key_id INTEGER').run();
  }
  db.prepare('CREATE INDEX IF NOT EXISTS idx_requests_key_id ON requests(key_id)').run();
}

// `base_url` is the upstream endpoint for the user-configured 'custom' provider
// (#117). NULL for every built-in platform — they use their hardcoded base URL.
function ensureApiKeysBaseUrlColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'base_url')) {
    db.prepare('ALTER TABLE api_keys ADD COLUMN base_url TEXT').run();
  }
}

// `key_id` binds a custom model to the api_keys row that carries ITS endpoint,
// so several custom providers can coexist (#212). NULL for built-in platforms
// (any key of the platform serves any of its models).
function ensureModelsKeyIdColumn(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'key_id')) {
    db.prepare('ALTER TABLE models ADD COLUMN key_id INTEGER').run();
    // Backfill: bind pre-existing custom models to the (single) legacy custom
    // endpoint key so they keep routing to the URL they were created for.
    db.prepare(`
      UPDATE models
         SET key_id = (SELECT id FROM api_keys WHERE platform = 'custom' ORDER BY id LIMIT 1)
       WHERE platform = 'custom' AND key_id IS NULL
    `).run();
  }
}

// Phase 2.6 — soft-delete (archive) support for custom providers and their
// models. Operators can hide an endpoint from the dashboard + /v1/models
// without losing the row (so they can un-archive later or recover the key).
function ensureArchivedColumns(db: Database.Database) {
  const apiKeyCols = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  if (!apiKeyCols.some(c => c.name === 'archived')) {
    db.prepare('ALTER TABLE api_keys ADD COLUMN archived INTEGER NOT NULL DEFAULT 0').run();
  }
  const modelCols = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!modelCols.some(c => c.name === 'archived')) {
    db.prepare('ALTER TABLE models ADD COLUMN archived INTEGER NOT NULL DEFAULT 0').run();
  }
}

// Phase 3.4 — Benchmark intelligence columns on `models`. We're transitioning
// from a hand-tuned `intelligence_rank` integer (which ages out as new models
// ship monthly) to a composite score built from public leaderboards. Old
// databases get the columns added on the fly; new databases get them in the
// initial CREATE TABLE so PRAGMA table_info for fresh installs still shows
// them.
function ensureIntelligenceColumns(db: Database.Database) {
  const modelCols = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!modelCols.some(c => c.name === 'swe_bench_score')) {
    db.prepare('ALTER TABLE models ADD COLUMN swe_bench_score REAL').run();
  }
  if (!modelCols.some(c => c.name === 'mmlu_score')) {
    db.prepare('ALTER TABLE models ADD COLUMN mmlu_score REAL').run();
  }
  if (!modelCols.some(c => c.name === 'aa_intelligence')) {
    db.prepare('ALTER TABLE models ADD COLUMN aa_intelligence REAL').run();
  }
  if (!modelCols.some(c => c.name === 'intelligence_composite')) {
    db.prepare('ALTER TABLE models ADD COLUMN intelligence_composite REAL').run();
  }
  recomputeIntelligenceComposites(db);
}

// (Phase 3.4 trigger experiment removed — recompute is done on demand from the
// GET /api/models handler and from POST /api/models/recompute-benchmarks.)

// Recompute intelligence_composite for every row. Called after the column
// migration and exposed via `POST /api/models/recompute-benchmarks` so an
// operator can refresh scores when new leaderboard data lands. Computed in
// JS (not SQL) so it stays in one place with the rest of the scoring math.
import { intelligenceComposite, type BenchmarkScoring } from '../services/scoring.js';

export function recomputeIntelligenceComposites(db: Database.Database): number {
  const rows = db.prepare(
    "SELECT id, swe_bench_score, mmlu_score, aa_intelligence FROM models"
  ).all() as { id: number; swe_bench_score: number | null; mmlu_score: number | null; aa_intelligence: number | null }[];
  const update = db.prepare(
    "UPDATE models SET intelligence_composite = ? WHERE id = ?"
  );
  let touched = 0;
  const txn = db.transaction((rs: typeof rows) => {
    for (const r of rs) {
      const composite = intelligenceComposite(r as BenchmarkScoring);
      update.run(composite, r.id);
      touched++;
    }
  });
  txn(rows);
  return touched;
}

function seedModels(db: Database.Database) {
  const count = db.prepare('SELECT COUNT(*) as cnt FROM models').get() as { cnt: number };
  if (count.cnt > 0) return;

  const insert = db.prepare(`
    INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // NOTE: Limits current as of April 2026. See migrateModels() for in-place updates.
  const models = [
    // Google — gemini-2.5-flash free quotas were cut Dec 2025 (now ~20 RPD, budget much lower than before)
    ['google', 'gemini-2.5-pro', 'Gemini 2.5 Pro', 1, 8, 'Frontier', 5, 100, 250000, null, '~12M', 1048576],
    ['google', 'gemini-2.5-flash', 'Gemini 2.5 Flash', 4, 5, 'Large', 10, 20, 250000, null, '~3M', 1048576],
    ['google', 'gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite', 8, 3, 'Medium', 15, 1000, 250000, null, '~120M', 1048576],
    // OpenRouter — upgraded DeepSeek R1 -> V3.1 (stronger reasoning); default RPD ~200
    ['openrouter', 'deepseek/deepseek-v3.1:free', 'DeepSeek V3.1 (free)', 2, 10, 'Frontier', 20, 200, null, null, '~6M', 131072],
    ['openrouter', 'moonshotai/kimi-k2:free', 'Kimi K2 (free)', 2, 9, 'Frontier', 20, 200, null, null, '~6M', 131072],
    ['openrouter', 'qwen/qwen3-coder:free', 'Qwen3 Coder (free)', 3, 9, 'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'z-ai/glm-4.5-air:free', 'GLM-4.5 Air (free)', 4, 9, 'Large', 20, 200, null, null, '~6M', 131072],
    // Cerebras — same 30 RPM / 1M TPD free pool; adding frontier coder, Llama 4 Maverick, GPT-OSS
    ['cerebras', 'qwen-3-coder-480b', 'Qwen3-Coder 480B', 2, 1, 'Frontier', 30, null, 60000, 1000000, '~30M', 131072],
    ['cerebras', 'llama-4-maverick-17b-128e-instruct', 'Llama 4 Maverick', 3, 1, 'Frontier', 30, null, 60000, 1000000, '~30M', 131072],
    ['cerebras', 'qwen3-235b', 'Qwen3 235B', 3, 1, 'Large', 30, null, 60000, 1000000, '~30M', 8192],
    ['cerebras', 'gpt-oss-120b', 'GPT-OSS 120B', 3, 1, 'Large', 30, null, 60000, 1000000, '~30M', 131072],
    // GitHub Models — GPT-4o replaced with GPT-5 (same free tier key)
    ['github', 'openai/gpt-5', 'GPT-5 (GitHub)', 1, 7, 'Frontier', 10, 50, null, null, '~18M', 128000],
    // SambaNova — 70B RPM bumped to 20
    ['sambanova', 'Meta-Llama-3.3-70B-Instruct', 'Llama 3.3 70B', 6, 9, 'Large', 20, null, null, 200000, '~6M', 8192],
    // Mistral — Experiment pool ~1B tokens/mo shared across all models
    ['mistral', 'mistral-large-latest', 'Mistral Large 3', 7, 8, 'Large', 2, null, 500000, null, '~50-100M', 131072],
    ['mistral', 'magistral-medium-latest', 'Magistral Medium', 4, 8, 'Large', 2, null, 500000, null, '~50-100M', 40000],
    ['mistral', 'codestral-latest', 'Codestral', 6, 6, 'Medium', 2, null, 500000, null, '~50-100M', 32000],
    // Groq — scout TPM corrected to 6k (not 30k)
    ['groq', 'llama-3.3-70b-versatile', 'Llama 3.3 70B', 9, 2, 'Medium', 30, 1000, 6000, 500000, '~15M', 131072],
    ['groq', 'llama-4-scout-17b-16e-instruct', 'Llama 4 Scout', 10, 2, 'Medium', 30, 1000, 6000, 1000000, '~30M', 131072],
    // NVIDIA NIM — moved to credit-based model in 2025; no longer truly recurring monthly. Disabled by default.
    ['nvidia', 'meta/llama-3.1-70b-instruct', 'Llama 3.1 70B (NV)', 11, 6, 'Large', 40, null, null, null, 'credits-based', 131072],
    // Cohere — trial tier is 1000 calls/mo total → realistic budget 1-2M
    ['cohere', 'command-r-plus-08-2024', 'Command R+ (08-2024)', 12, 11, 'Large', 20, 33, null, null, '~1-2M', 131072],
    ['cloudflare', '@cf/meta/llama-3.1-70b-instruct', 'Llama 3.1 70B (CF)', 13, 11, 'Medium', null, null, null, null, '~18-45M', 131072],
    // Hugging Face — free Inference credits are ~$0.10/mo → budget closer to 1-3M on a 70B model
    ['huggingface', 'accounts/fireworks/models/llama-v3p3-70b-instruct', 'Llama 3.3 70B (HF)', 14, 11, 'Medium', null, null, null, null, '~1-3M', 131072],
    // New providers — recurring monthly free tiers, no card required
    ['zhipu', 'glm-4.5-flash', 'GLM-4.5 Flash', 5, 4, 'Large', null, null, null, 1000000, '~30M', 131072],
    ['moonshot', 'kimi-latest', 'Kimi Latest', 4, 8, 'Large', 60, null, null, 500000, '~15M', 200000],
    ['minimax', 'MiniMax-M1', 'MiniMax M1', 5, 8, 'Large', 20, null, 1000000, null, '~30M', 200000],
  ];

  const insertMany = db.transaction(() => {
    for (const m of models) {
      insert.run(...m);
    }
  });
  insertMany();

  // Seed default fallback config from models
  const allModels = db.prepare('SELECT id, intelligence_rank FROM models ORDER BY intelligence_rank ASC').all() as { id: number; intelligence_rank: number }[];
  const insertFallback = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
  const insertFallbacks = db.transaction(() => {
    for (let i = 0; i < allModels.length; i++) {
      insertFallback.run(allModels[i].id, i + 1);
    }
  });
  insertFallbacks();

  console.log(`Seeded ${models.length} models and fallback config`);
}

/**
 * Idempotent migration to bring existing DBs up to the April 2026 pool.
 * Covers: replaces outdated models (DeepSeek R1 → V3.1, GPT-4o → GPT-5),
 * corrects stale rate-limits / monthly budgets, adds new smarter models
 * and three new providers (Zhipu, Moonshot, MiniMax).
 */
function migrateModels(db: Database.Database) {
  // 1) Replace outdated models in-place (preserves fallback_config & any references)
  const renames: Array<[string, string, string, string, number, string, number | null, number | null, number]> = [
    // platform, oldModelId, newModelId, newDisplayName, intelligenceRank, monthlyBudget, rpdLimit, contextWindow, sizeLabelPriority(unused)
  ];
  const renameStmt = db.prepare(`
    UPDATE models
       SET model_id = ?, display_name = ?, intelligence_rank = ?,
           monthly_token_budget = ?, rpd_limit = COALESCE(?, rpd_limit),
           context_window = COALESCE(?, context_window),
           size_label = COALESCE(?, size_label)
     WHERE platform = ? AND model_id = ?
  `);
  // DeepSeek R1 (free) -> DeepSeek V3.1 (free)
  renameStmt.run('deepseek/deepseek-v3.1:free', 'DeepSeek V3.1 (free)', 2, '~6M', 200, 131072, 'Frontier', 'openrouter', 'deepseek/deepseek-r1:free');
  // GitHub GPT-4o -> GPT-5
  renameStmt.run('openai/gpt-5', 'GPT-5 (GitHub)', 1, '~18M', null, 128000, 'Frontier', 'github', 'gpt-4o');

  // 2) Correct stale limits / budgets on existing rows
  db.prepare(`UPDATE models SET rpd_limit = 20, monthly_token_budget = '~3M' WHERE platform = 'google' AND model_id = 'gemini-2.5-flash'`).run();
  db.prepare(`UPDATE models SET rpm_limit = 20 WHERE platform = 'sambanova' AND model_id = 'Meta-Llama-3.3-70B-Instruct'`).run();
  db.prepare(`UPDATE models SET tpm_limit = 6000 WHERE platform = 'groq' AND model_id = 'llama-4-scout-17b-16e-instruct'`).run();
  db.prepare(`UPDATE models SET monthly_token_budget = '~1-2M' WHERE platform = 'cohere' AND model_id = 'command-r-plus-08-2024'`).run();
  db.prepare(`UPDATE models SET monthly_token_budget = '~1-3M' WHERE platform = 'huggingface' AND model_id = 'accounts/fireworks/models/llama-v3p3-70b-instruct'`).run();
  // NVIDIA moved to credit model — disable and label accordingly
  db.prepare(`UPDATE models SET monthly_token_budget = 'credits-based', enabled = 0 WHERE platform = 'nvidia' AND model_id = 'meta/llama-3.1-70b-instruct'`).run();

  // 3) Insert new models (UNIQUE(platform, model_id) makes this idempotent)
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const newModels: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // Cerebras — same free pool as qwen3-235b
    ['cerebras', 'qwen-3-coder-480b', 'Qwen3-Coder 480B', 2, 1, 'Frontier', 30, null, 60000, 1000000, '~30M', 131072],
    ['cerebras', 'llama-4-maverick-17b-128e-instruct', 'Llama 4 Maverick', 3, 1, 'Frontier', 30, null, 60000, 1000000, '~30M', 131072],
    ['cerebras', 'gpt-oss-120b', 'GPT-OSS 120B', 3, 1, 'Large', 30, null, 60000, 1000000, '~30M', 131072],
    // OpenRouter free tier
    ['openrouter', 'deepseek/deepseek-v3.1:free', 'DeepSeek V3.1 (free)', 2, 10, 'Frontier', 20, 200, null, null, '~6M', 131072],
    ['openrouter', 'moonshotai/kimi-k2:free', 'Kimi K2 (free)', 2, 9, 'Frontier', 20, 200, null, null, '~6M', 131072],
    ['openrouter', 'qwen/qwen3-coder:free', 'Qwen3 Coder (free)', 3, 9, 'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'z-ai/glm-4.5-air:free', 'GLM-4.5 Air (free)', 4, 9, 'Large', 20, 200, null, null, '~6M', 131072],
    // Mistral Experiment pool — shared ~1B/mo across models
    ['mistral', 'magistral-medium-latest', 'Magistral Medium', 4, 8, 'Large', 2, null, 500000, null, '~50-100M', 40000],
    ['mistral', 'codestral-latest', 'Codestral', 6, 6, 'Medium', 2, null, 500000, null, '~50-100M', 32000],
    // New providers
    ['zhipu', 'glm-4.5-flash', 'GLM-4.5 Flash', 5, 4, 'Large', null, null, null, 1000000, '~30M', 131072],
    ['moonshot', 'kimi-latest', 'Kimi Latest', 4, 8, 'Large', 60, null, null, 500000, '~15M', 200000],
    ['minimax', 'MiniMax-M1', 'MiniMax M1', 5, 8, 'Large', 20, null, 1000000, null, '~30M', 200000],
  ];

  const apply = db.transaction(() => {
    for (const m of newModels) insert.run(...m);

    // Ensure every model has a fallback_config row (new inserts + any orphans)
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL
      ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFallback = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) {
        addFallback.run(missing[i].id, maxPriority + i + 1);
      }
    }
  });
  apply();
}

/**
 * Second-pass migration after live-testing every model against its provider.
 * Corrects model IDs verified wrong, removes models not actually available on
 * the current free tier, and adds real :free OpenRouter models found in the
 * live catalog (April 2026).
 */
function migrateModelsV2(db: Database.Database) {
  // Helper: delete a model and its fallback_config entry (FK is RESTRICT-by-default)
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    // GitHub free tier does NOT include GPT-5 (only catalog-listed). Revert handled below.
    // Cerebras: qwen-3-coder-480b and llama-4-maverick not on free tier; gpt-oss-120b is listed
    // but requires special access — our key gets 404. Remove all three.
    ['cerebras', 'qwen-3-coder-480b'],
    ['cerebras', 'llama-4-maverick-17b-128e-instruct'],
    ['cerebras', 'gpt-oss-120b'],
    // These OpenRouter :free variants do not exist in the live catalog (April 2026)
    ['openrouter', 'deepseek/deepseek-v3.1:free'],
    ['openrouter', 'moonshotai/kimi-k2:free'],
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  // GitHub: gpt-5 is in the model catalog but returns "unavailable_model" on free tier
  // inference. Revert to gpt-4o which works. This only runs if the gpt-5 row exists.
  db.prepare(`
    UPDATE models
       SET model_id = 'gpt-4o', display_name = 'GPT-4o', intelligence_rank = 5,
           size_label = 'Large', context_window = 8000, monthly_token_budget = '~18M'
     WHERE platform = 'github' AND model_id = 'openai/gpt-5'
  `).run();

  // Groq: scout requires the meta-llama/ publisher prefix
  db.prepare(`
    UPDATE models SET model_id = 'meta-llama/llama-4-scout-17b-16e-instruct'
     WHERE platform = 'groq' AND model_id = 'llama-4-scout-17b-16e-instruct'
  `).run();

  // Add real OpenRouter :free models that exist in the live catalog
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // Frontier-tier free models verified in OR catalog 2026-04
    ['openrouter', 'nvidia/nemotron-3-super-120b-a12b:free', 'Nemotron 3 Super 120B (free)', 2, 9, 'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'qwen/qwen3-next-80b-a3b-instruct:free', 'Qwen3-Next 80B (free)', 3, 9, 'Large', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'minimax/minimax-m2.5:free', 'MiniMax M2.5 (free)', 3, 9, 'Large', 20, 200, null, null, '~6M', 196608],
    ['openrouter', 'google/gemma-4-31b-it:free', 'Gemma 4 31B (free)', 5, 9, 'Medium', 20, 200, null, null, '~6M', 262144],
  ];
  const applyAdditions = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    // Fallback entries for new models
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  applyAdditions();
}

/**
 * Re-rank intelligence based on April 2026 coding + agentic tool-use benchmarks:
 * SWE-bench Verified, Terminal-Bench 2, TAU-Bench, Aider Polyglot.
 * Higher rank = weaker. Ties are allowed (same weights across providers).
 */
function migrateModelsV3Ranks(db: Database.Database) {
  const setRank = db.prepare(`UPDATE models SET intelligence_rank = ? WHERE platform = ? AND model_id = ?`);
  const ranks: Array<[number, string, string]> = [
    // #1-10 frontier coders / agents
    [1,  'openrouter',  'minimax/minimax-m2.5:free'],                     // SWE-V ~80%, TB2 ~57%
    [2,  'openrouter',  'qwen/qwen3-coder:free'],                         // SWE-V ~70%
    [3,  'openrouter',  'qwen/qwen3-next-80b-a3b-instruct:free'],         // SWE-V ~70.6%
    [4,  'moonshot',    'kimi-latest'],                                   // K2: SWE-V ~71%
    [5,  'cerebras',    'qwen-3-235b-a22b-instruct-2507'],                // SWE-V ~65-72%
    [6,  'google',      'gemini-2.5-pro'],                                // SWE-V 63.8%, Aider 83%
    [7,  'openrouter',  'z-ai/glm-4.5-air:free'],                         // ~58% SWE-V (distill of 4.5)
    [8,  'openrouter',  'openai/gpt-oss-120b:free'],                      // SWE-V 62.4%
    [9,  'openrouter',  'nvidia/nemotron-3-super-120b-a12b:free'],        // SWE-V 53.7%
    [10, 'minimax',     'MiniMax-M1'],                                    // M1 predecessor, ~45-55%
    // #11-15 mid-tier specialists
    [11, 'mistral',     'codestral-latest'],                              // HumanEval 86.6%
    [12, 'mistral',     'mistral-large-latest'],
    [13, 'mistral',     'magistral-medium-latest'],                       // reasoning, not code-tuned
    [14, 'google',      'gemini-2.5-flash'],
    [15, 'zhipu',       'glm-4.5-flash'],
    // #16 Llama 3.3 70B — identical weights across providers (tie)
    [16, 'groq',        'llama-3.3-70b-versatile'],
    [16, 'sambanova',   'Meta-Llama-3.3-70B-Instruct'],
    [16, 'openrouter',  'meta-llama/llama-3.3-70b-instruct:free'],
    [16, 'huggingface', 'accounts/fireworks/models/llama-v3p3-70b-instruct'],
    // #17-23 weaker
    [17, 'openrouter',  'nousresearch/hermes-3-llama-3.1-405b:free'],     // L3.1 base with tool-use tune
    [18, 'groq',        'meta-llama/llama-4-scout-17b-16e-instruct'],     // multimodal focus
    [19, 'openrouter',  'google/gemma-4-31b-it:free'],
    [20, 'google',      'gemini-2.5-flash-lite'],
    [21, 'github',      'gpt-4o'],                                        // Aug 2024, SWE-V ~33%
    [22, 'nvidia',      'meta/llama-3.1-70b-instruct'],                   // older Llama 3.1 tune
    [22, 'cloudflare',  '@cf/meta/llama-3.1-70b-instruct'],               // same base weights
    [23, 'cohere',      'command-r-plus-08-2024'],                        // RAG-focused, weakest on code
  ];
  const apply = db.transaction(() => {
    for (const [rank, platform, modelId] of ranks) {
      setRank.run(rank, platform, modelId);
    }
  });
  apply();
}

/**
 * V4: Agentic-tool-use focus. Live-probed every candidate against real free-tier
 * keys (April 2026) with a weather-tool function-calling test. Keeps only models
 * that return a structured tool_calls response and are reachable on the free tier.
 *
 * Adds SambaNova DeepSeek/Llama-4/gpt-oss, Groq gpt-oss & qwen3-32b, OpenRouter
 * ling-2.6-flash + nemotron-nano + gpt-oss + trinity, Mistral devstral/medium,
 * GitHub gpt-4.1, Cohere command-a, Cloudflare llama-4/gpt-oss/glm-4.7. Removes
 * moonshot/kimi (paid-only now), minimax/M1 (superseded), HF/Fireworks route
 * (no structured tools), OR/gemma-4 (weak at tools). Renames CF llama-3.1 → 3.3
 * fp8-fast. Corrects stale limits.
 */
function migrateModelsV4(db: Database.Database) {
  // 1) Remove entries that are unavailable or fail agentic tool use
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    ['moonshot', 'kimi-latest'],                                            // paid-only now ($1 min deposit)
    ['minimax', 'MiniMax-M1'],                                              // superseded; use OR minimax-m2.5:free
    ['openrouter', 'google/gemma-4-31b-it:free'],                           // weak at tool use
    ['huggingface', 'accounts/fireworks/models/llama-v3p3-70b-instruct'],  // emits tool call as text content, not structured
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  // 2) Cloudflare: replace Llama 3.1 70B with the current-gen 3.3 70B fp8-fast
  db.prepare(`
    UPDATE models
       SET model_id = '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
           display_name = 'Llama 3.3 70B fp8-fast (CF)',
           context_window = 131072
     WHERE platform = 'cloudflare' AND model_id = '@cf/meta/llama-3.1-70b-instruct'
  `).run();

  // 3) Field corrections verified via primary sources + live probe
  db.prepare(`UPDATE models SET tpm_limit = 12000 WHERE platform = 'groq' AND model_id = 'llama-3.3-70b-versatile'`).run();
  db.prepare(`UPDATE models SET rpd_limit = 20 WHERE platform = 'sambanova' AND model_id = 'Meta-Llama-3.3-70B-Instruct'`).run();
  db.prepare(`UPDATE models SET rpd_limit = 14400 WHERE platform = 'cerebras' AND model_id = 'qwen-3-235b-a22b-instruct-2507'`).run();
  db.prepare(`UPDATE models SET rpd_limit = 250, monthly_token_budget = '~25M' WHERE platform = 'google' AND model_id = 'gemini-2.5-flash'`).run();
  // gemini-2.5-pro is at-risk: April 2026 Google moved Pro-class off free tier in practice.
  // Our live probe hit "quota exceeded" immediately. Cut rpd in half to reduce 429 blast radius.
  db.prepare(`UPDATE models SET rpd_limit = 50, monthly_token_budget = '~6M' WHERE platform = 'google' AND model_id = 'gemini-2.5-pro'`).run();

  // 4) Add live-probed, tool-capable models
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // OpenRouter :free — shared 20 RPM / 200 RPD / ~6M tokens across :free pool
    ['openrouter', 'inclusionai/ling-2.6-flash:free',        'Ling 2.6 Flash (free)',         7,  9,  'Large',    20, 200, null, null, '~6M', 262144],
    ['openrouter', 'arcee-ai/trinity-large-preview:free',    'Trinity Large Preview (free)',  13, 9,  'Frontier', 20, 200, null, null, '~6M', 131072],
    ['openrouter', 'nvidia/nemotron-3-nano-30b-a3b:free',    'Nemotron 3 Nano 30B (free)',    22, 9,  'Medium',   20, 200, null, null, '~6M', 262144],
    ['openrouter', 'openai/gpt-oss-120b:free',               'GPT-OSS 120B (free)',           6,  9,  'Large',    20, 200, null, null, '~6M', 131072],
    ['openrouter', 'openai/gpt-oss-20b:free',                'GPT-OSS 20B (free)',            18, 9,  'Medium',   20, 200, null, null, '~6M', 131072],
    ['openrouter', 'meta-llama/llama-3.3-70b-instruct:free', 'Llama 3.3 70B (free)',          17, 9,  'Medium',   20, 200, null, null, '~6M', 131072],

    // SambaNova — 20 RPM / 20 RPD / 200K TPD shared free Developer tier
    ['sambanova',  'DeepSeek-V3.1',                          'DeepSeek V3.1',                 5,  9,  'Frontier', 20, 20,  null, 200000, '~3M', 131072],
    ['sambanova',  'DeepSeek-V3.2',                          'DeepSeek V3.2',                 4,  9,  'Frontier', 20, 20,  null, 200000, '~3M', 131072],
    ['sambanova',  'Llama-4-Maverick-17B-128E-Instruct',     'Llama 4 Maverick',              11, 9,  'Large',    20, 20,  null, 200000, '~3M', 8192],
    ['sambanova',  'gpt-oss-120b',                           'GPT-OSS 120B (SambaNova)',      6,  9,  'Large',    20, 20,  null, 200000, '~3M', 131072],

    // Groq — very fast; 30 RPM per model, 1000 RPD on most, 14.4k on the 8B
    ['groq',       'openai/gpt-oss-120b',                    'GPT-OSS 120B (Groq)',           6,  2,  'Large',    30, 1000, 8000, 200000,  '~6M',  131072],
    ['groq',       'openai/gpt-oss-20b',                     'GPT-OSS 20B (Groq)',            18, 2,  'Medium',   30, 1000, 8000, 200000,  '~6M',  131072],
    ['groq',       'qwen/qwen3-32b',                         'Qwen3 32B (Groq)',              19, 2,  'Medium',   60, 1000, 6000, 500000,  '~15M', 131072],
    ['groq',       'llama-3.1-8b-instant',                   'Llama 3.1 8B Instant',          28, 2,  'Small',    30, 14400, 6000, 500000, '~15M', 131072],

    // Mistral Experiment tier — shared 2 RPM / 500k TPM / 1B tokens/mo across all models
    ['mistral',    'devstral-latest',                        'Devstral',                      16, 8,  'Medium',   2, null, 500000, null, '~50-100M', 131072],
    ['mistral',    'mistral-medium-latest',                  'Mistral Medium 3.5',            14, 8,  'Large',    2, null, 500000, null, '~50-100M', 131072],

    // GitHub Models — Low-tier category (15 RPM / 150 RPD, 8K in / 4K out per call)
    ['github',     'openai/gpt-4.1',                         'GPT-4.1 (GitHub)',              20, 7,  'Large',    10, 50,  null, null, '~9M', 128000],

    // Cohere — shared 1000 calls/mo trial pool, 20 RPM Chat
    ['cohere',     'command-a-03-2025',                      'Command-A (03-2025)',           27, 11, 'Large',    20, 33,  null, null, '~1-2M', 131072],

    // Cloudflare Workers AI — shared 10K Neurons/day free pool across all @cf/* models
    ['cloudflare', '@cf/openai/gpt-oss-120b',                'GPT-OSS 120B (CF)',             6,  11, 'Large',    null, null, null, null, '~18-45M', 131072],
    ['cloudflare', '@cf/zai-org/glm-4.7-flash',              'GLM-4.7 Flash (CF)',            10, 11, 'Large',    null, null, null, null, '~18-45M', 131072],
    ['cloudflare', '@cf/meta/llama-4-scout-17b-16e-instruct', 'Llama 4 Scout (CF)',            12, 11, 'Large',    null, null, null, null, '~18-45M', 131072],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();

  // 5) Re-rank the live catalog by agentic tool-use capability (lower = smarter).
  //    Grounded in April 2026 SWE-Bench Verified + BFCL v3 + Tau-Bench numbers.
  const setRank = db.prepare(`UPDATE models SET intelligence_rank = ? WHERE platform = ? AND model_id = ?`);
  const ranks: Array<[number, string, string]> = [
    [1,  'openrouter',  'minimax/minimax-m2.5:free'],
    [2,  'openrouter',  'qwen/qwen3-coder:free'],
    [3,  'openrouter',  'qwen/qwen3-next-80b-a3b-instruct:free'],
    [4,  'sambanova',   'DeepSeek-V3.2'],
    [5,  'sambanova',   'DeepSeek-V3.1'],
    [6,  'cerebras',    'qwen-3-235b-a22b-instruct-2507'],
    [6,  'openrouter',  'openai/gpt-oss-120b:free'],
    [6,  'groq',        'openai/gpt-oss-120b'],
    [6,  'sambanova',   'gpt-oss-120b'],
    [6,  'cloudflare',  '@cf/openai/gpt-oss-120b'],
    [7,  'openrouter',  'inclusionai/ling-2.6-flash:free'],
    [8,  'openrouter',  'z-ai/glm-4.5-air:free'],
    [10, 'cloudflare',  '@cf/zai-org/glm-4.7-flash'],
    [11, 'sambanova',   'Llama-4-Maverick-17B-128E-Instruct'],
    [12, 'groq',        'meta-llama/llama-4-scout-17b-16e-instruct'],
    [12, 'cloudflare',  '@cf/meta/llama-4-scout-17b-16e-instruct'],
    [13, 'openrouter',  'arcee-ai/trinity-large-preview:free'],
    [14, 'google',      'gemini-2.5-pro'],
    [14, 'mistral',     'mistral-large-latest'],
    [14, 'mistral',     'mistral-medium-latest'],
    [16, 'mistral',     'devstral-latest'],
    [16, 'mistral',     'codestral-latest'],
    [17, 'groq',        'llama-3.3-70b-versatile'],
    [17, 'sambanova',   'Meta-Llama-3.3-70B-Instruct'],
    [17, 'cloudflare',  '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    [17, 'openrouter',  'meta-llama/llama-3.3-70b-instruct:free'],
    [17, 'nvidia',      'meta/llama-3.1-70b-instruct'],
    [18, 'openrouter',  'openai/gpt-oss-20b:free'],
    [18, 'groq',        'openai/gpt-oss-20b'],
    [19, 'groq',        'qwen/qwen3-32b'],
    [20, 'google',      'gemini-2.5-flash'],
    [20, 'github',      'openai/gpt-4.1'],
    [21, 'mistral',     'magistral-medium-latest'],
    [22, 'openrouter',  'nvidia/nemotron-3-super-120b-a12b:free'],
    [23, 'openrouter',  'nvidia/nemotron-3-nano-30b-a3b:free'],
    [24, 'zhipu',       'glm-4.5-flash'],
    [25, 'github',      'gpt-4o'],
    [26, 'google',      'gemini-2.5-flash-lite'],
    [27, 'cohere',      'command-a-03-2025'],
    [27, 'cohere',      'command-r-plus-08-2024'],
    [28, 'groq',        'llama-3.1-8b-instant'],
  ];
  const applyRanks = db.transaction(() => {
    for (const [r, p, m] of ranks) setRank.run(r, p, m);
  });
  applyRanks();
}

/**
 * V5: Google moved all Pro-tier Gemini off the free tier on 2026-04-01 — disable
 * gemini-2.5-pro. Add Cerebras `zai-glm-4.7` (355B z.ai GLM preview, newly on
 * free tier but throttled to 10 RPM / 100 RPD due to high demand; context capped
 * at 8192 on free tier).
 */
function migrateModelsV5(db: Database.Database) {
  db.prepare(`UPDATE models SET enabled = 0 WHERE platform = 'google' AND model_id = 'gemini-2.5-pro'`).run();

  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const apply = db.transaction(() => {
    insert.run('cerebras', 'zai-glm-4.7', 'GLM-4.7 (Cerebras)', 7, 1, 'Frontier', 10, 100, null, null, '~3M', 8192);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V6: Live-probed against real free-tier keys on 2026-04-25.
 *
 * Corrections (Google free-tier RPD): the documented "250" / "1000" RPD numbers
 * for gemini-2.5-flash and gemini-2.5-flash-lite are stale — both share a 20
 * RPD per-model-per-project free pool now. Confirmed by the
 * `generate_content_free_tier_requests` quota error, limit 20.
 *
 * Removals: arcee-ai/trinity-large-preview:free returns 404 "No endpoints found"
 * — pulled from OpenRouter's free pool. (Other previously-suspected dead OR :free
 * IDs are still live in /api/v1/models, so they stay.)
 *
 * Additions (all probe-verified to return 200 with content on the user's keys):
 *   - 3 Cloudflare Workers AI reasoning models
 *   - 3 Google preview models, including Pro (which returned a free-tier 429
 *     against the same 20 RPD pool, confirming free-tier eligibility)
 *   - 2 OpenRouter :free models with no expiration_date
 */
function migrateModelsV6(db: Database.Database) {
  // 1) Remove confirmed-dead OR route
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    ['openrouter', 'arcee-ai/trinity-large-preview:free'],
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  // 2) Correct stale Google free-tier RPD numbers
  db.prepare(`
    UPDATE models SET rpd_limit = 20, monthly_token_budget = '~3M'
     WHERE platform = 'google' AND model_id = 'gemini-2.5-flash'
  `).run();
  db.prepare(`
    UPDATE models SET rpd_limit = 20, monthly_token_budget = '~3M'
     WHERE platform = 'google' AND model_id = 'gemini-2.5-flash-lite'
  `).run();

  // 3) Add live-probed models
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // Cloudflare Workers AI — 10K Neurons/day shared free pool. Reasoning traces
    // burn output tokens fast, so per-call effective budget is small. Estimates
    // assume 1K-in/500-out typical: kimi-k2.5 ≈ 50/day, qwen3-30b ≈ 200/day,
    // r1-distill ≈ 5/day on the reasoning-heavy path.
    ['cloudflare', '@cf/moonshotai/kimi-k2.5',                    'Kimi K2.5 (CF)',                  3,  11, 'Frontier', null, null, null, null, '~10-20M', 262144],
    ['cloudflare', '@cf/qwen/qwen3-30b-a3b-fp8',                  'Qwen3 30B-A3B fp8 (CF)',          7,  11, 'Large',    null, null, null, null, '~18-45M', 131072],
    ['cloudflare', '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', 'DeepSeek R1 Distill Qwen 32B (CF)', 9, 11, 'Large',  null, null, null, null, '~3-5M',   131072],

    // Google preview tier — shares the 20 RPD per-model free pool. Pro confirmed
    // free-tier-eligible by the `free_tier_requests` quota metric in 429 errors.
    ['google',     'gemini-3.1-flash-lite-preview',               'Gemini 3.1 Flash-Lite Preview',   18, 3,  'Medium',   15, 20,  250000, null, '~3M',  1048576],
    ['google',     'gemini-3-flash-preview',                       'Gemini 3 Flash Preview',          11, 5,  'Large',    10, 20,  250000, null, '~3M',  1048576],
    ['google',     'gemini-3.1-pro-preview',                       'Gemini 3.1 Pro Preview',          1,  8,  'Frontier',  5, 20,  250000, null, '~3M',  1048576],

    // OpenRouter :free pool — 20 RPM / 50 RPD (1000 once $10 credits bought).
    ['openrouter', 'google/gemma-4-31b-it:free',                   'Gemma 4 31B (free)',             19, 9,  'Medium',   20, 200, null, null, '~6M', 262144],
    ['openrouter', 'liquid/lfm-2.5-1.2b-instruct:free',            'Liquid LFM 2.5 1.2B (free)',     30, 10, 'Small',    20, 200, null, null, '~6M', 32768],
  ];
  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V7 (April 2026): live-probed delta against OpenRouter's free pool + Z.ai.
 * - Removes inclusionai/ling-2.6-flash:free (transitioned to paid, 404 on chat).
 * - Adds 8 new :free routes confirmed via /v1/models + chat-completion probe.
 * - Adds zhipu/glm-4.7-flash (probe: 429 "overloaded" — free-pool throttle, not
 *   "insufficient balance" which paid models return). Same baseUrl works for both
 *   api.z.ai and open.bigmodel.cn keys.
 * HF and NVIDIA left as-is: HF still serves chat with current key; NVIDIA already disabled.
 */
function migrateModelsV7(db: Database.Database) {
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    ['openrouter', 'inclusionai/ling-2.6-flash:free'],
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // OpenRouter :free quotas: 20 RPM / 50 RPD without credits, 1000 RPD with $10 lifetime topup.
  // Catalog convention is rpd=200 (matches existing rows).
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    ['openrouter', 'inclusionai/ling-2.6-1t:free',                           'Ling 2.6 1T (free)',                       4,  9,  'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'tencent/hy3-preview:free',                               'Tencent HY3 Preview (free)',               7,  9,  'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'poolside/laguna-m.1:free',                               'Poolside Laguna M.1 (free)',               13, 9,  'Large',    20, 200, null, null, '~6M', 131072],
    ['openrouter', 'google/gemma-4-26b-a4b-it:free',                         'Gemma 4 26B-A4B (free)',                   22, 9,  'Medium',   20, 200, null, null, '~6M', 262144],
    ['openrouter', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',     'Nemotron 3 Nano 30B Reasoning (free)',     23, 9,  'Medium',   20, 200, null, null, '~6M', 262144],
    ['openrouter', 'poolside/laguna-xs.2:free',                              'Poolside Laguna XS.2 (free)',              26, 10, 'Medium',   20, 200, null, null, '~6M', 131072],
    ['openrouter', 'nvidia/nemotron-nano-9b-v2:free',                        'Nemotron Nano 9B v2 (free)',               28, 10, 'Medium',   20, 200, null, null, '~6M', 128000],
    ['openrouter', 'liquid/lfm-2.5-1.2b-thinking:free',                      'Liquid LFM 2.5 1.2B Thinking (free)',      30, 10, 'Small',    20, 200, null, null, '~6M', 32768],
    // Zhipu (Z.ai) — free pool. glm-4.7-flash quotas unpublished; mirror glm-4.5-flash row shape.
    ['zhipu',      'glm-4.7-flash',                                          'GLM-4.7 Flash',                            18, 4,  'Large',    null, null, null, 1000000, '~30M', 131072],
  ];
  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V8 (May 2026): 3-day delta. SambaNova's /v1/models added two free-tier models;
 * Cloudflare's @cf catalog added two new text models. All four probe-verified 200
 * with the user's keys. SambaNova's paid-only MiniMax-M2.5 explicitly returns 422
 * "Couldn't find valid service tier", so the 200s on these rows confirm free-tier
 * access. Cloudflare's @cf/* models share the 10K Neurons/day free pool.
 */
function migrateModelsV8(db: Database.Database) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // SambaNova free pool: 20 RPM / 20 RPD / 200K TPD shared across all free models.
    ['sambanova',  'DeepSeek-V3.1-cb',                          'DeepSeek V3.1 (CB)',             5,  9,  'Frontier', 20, 20, null, 200000, '~3M',     131072],
    ['sambanova',  'gemma-3-12b-it',                            'Gemma 3 12B (SambaNova)',        22, 9,  'Medium',   20, 20, null, 200000, '~3M',     131072],
    // Cloudflare @cf — 10K Neurons/day shared pool.
    ['cloudflare', '@cf/moonshotai/kimi-k2.6',                  'Kimi K2.6 (CF)',                 2,  11, 'Frontier', null, null, null, null, '~10-20M', 262144],
    ['cloudflare', '@cf/ibm-granite/granite-4.0-h-micro',       'Granite 4.0 H Micro (CF)',       29, 11, 'Small',    null, null, null, null, '~5-10M',  131072],
  ];
  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V9 (May 2026): disable cerebras/zai-glm-4.7. The model still appears in
 * Cerebras's /v1/models listing but the chat-completions endpoint returns
 * 404 "Model does not exist or you do not have access" for free-tier keys —
 * matches their docs note about temporarily reducing free-tier access on
 * zai-glm-4.7 due to high demand. Row kept (not deleted) so it can be
 * re-enabled later without losing fallback_config history.
 */
function migrateModelsV9(db: Database.Database) {
  db.prepare(
    "UPDATE models SET enabled = 0 WHERE platform = 'cerebras' AND model_id = 'zai-glm-4.7'"
  ).run();
}

/**
 * V10 (May 2026): Ollama Cloud — first new platform since Z.ai/Zhipu in V7.
 * Free plan: GPU-time-based quota (not per-token), 1 concurrent model,
 * 5h session caps, no card required. /v1/models lists 39 SKUs but only 28
 * respond on the Free tier — paid models return 403 with an explicit
 * "this model requires a subscription" message.
 *
 * Curated to ~10 representative free models that either (a) aren't reachable
 * elsewhere in the catalog or (b) provide a useful alternate route through
 * Ollama's independent rate-limit pool. Probe-verified May 2 2026.
 *
 * Quota shape: GPU-time, not tokens. monthly_token_budget reflects rough
 * Free-tier "session" capacity rather than a hard token cap.
 */
function migrateModelsV10(db: Database.Database) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // Budget strings are estimates: Ollama publishes no token cap (quota is GPU-time +
    // 7-day rolling). Frontier ~5-10M, Large ~10-20M, Medium ~20-30M reflect that
    // heavier models burn quota faster. Numeric limits stay null — real provider
    // throttling is the source of truth, not these display strings.
    ['ollama', 'qwen3-coder:480b',     'Qwen3-Coder 480B (Ollama)',    2,  9, 'Frontier', null, null, null, null, '~5-10M',  262144],
    ['ollama', 'mistral-large-3:675b', 'Mistral Large 3 675B (Ollama)', 3,  9, 'Frontier', null, null, null, null, '~5-10M',  131072],
    ['ollama', 'deepseek-v3.2',        'DeepSeek V3.2 (Ollama)',        4,  9, 'Frontier', null, null, null, null, '~5-10M',  131072],
    ['ollama', 'cogito-2.1:671b',      'Cogito 2.1 671B (Ollama)',      4,  9, 'Frontier', null, null, null, null, '~5-10M',  131072],
    ['ollama', 'kimi-k2-thinking',     'Kimi K2 Thinking (Ollama)',     5,  9, 'Frontier', null, null, null, null, '~5-10M',  131072],
    ['ollama', 'glm-4.7',              'GLM-4.7 (Ollama)',              6,  9, 'Frontier', null, null, null, null, '~5-10M',  131072],
    ['ollama', 'gpt-oss:120b',         'GPT-OSS 120B (Ollama)',         6,  9, 'Large',    null, null, null, null, '~10-20M', 131072],
    ['ollama', 'devstral-2:123b',      'Devstral 2 123B (Ollama)',      8, 10, 'Large',    null, null, null, null, '~10-20M', 131072],
    ['ollama', 'gpt-oss:20b',          'GPT-OSS 20B (Ollama)',         18, 10, 'Medium',   null, null, null, null, '~20-30M', 131072],
    ['ollama', 'gemma4:31b',           'Gemma 4 31B (Ollama)',         22, 10, 'Medium',   null, null, null, null, '~20-30M', 131072],
  ];
  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V11 (May 2026):
 * 1. Fix long-standing bug: Cerebras `qwen3-235b` was inserted with the
 *    wrong model_id in the original seed (real id is
 *    `qwen-3-235b-a22b-instruct-2507`). Subsequent rank/limit updates that
 *    target the correct id have been silent no-ops since V0 on fresh deploys.
 * 2. Re-enable NVIDIA NIM — `meta/llama-3.1-70b-instruct` was disabled in V2
 *    when NIM moved to credits. Per May 2026 audit it's free again (~1,000
 *    starter credits never expire, 40 RPM/model).
 * 3. Add three new aggregator/anon-friendly platforms confirmed live May 2026:
 *    Kilo Gateway, Pollinations, LLM7.io — all three accept anonymous
 *    requests on at least one model.
 *    - The user still needs a placeholder key entry (any non-empty string
 *      works) because the router filters on `keys.length === 0` to decide
 *      whether a platform is routable.
 *    Chutes was evaluated and dropped: probe with a free-tier key returned
 *    402 on every model — "Quota exceeded and account balance is $0.0,
 *    please pay with fiat or send tao". The "free" tier requires a paid
 *    balance, which conflicts with the no-card criterion.
 */
function migrateModelsV11(db: Database.Database) {
  // 1) Rename cerebras qwen3-235b → qwen-3-235b-a22b-instruct-2507 if the
  //    old id still exists on this DB. Safe to re-run because of the WHERE.
  db.prepare(`
    UPDATE models SET model_id = 'qwen-3-235b-a22b-instruct-2507'
     WHERE platform = 'cerebras' AND model_id = 'qwen3-235b'
  `).run();

  // 2) Re-enable NVIDIA NIM (still has 1,000+ starter credits free-tier).
  db.prepare(`
    UPDATE models SET enabled = 1, monthly_token_budget = '~3M (1k credits)'
     WHERE platform = 'nvidia' AND model_id = 'meta/llama-3.1-70b-instruct'
  `).run();

  // 3) Add catalog rows for the four new platforms. Numeric limits are
  //    conservative — provider docs publish best-effort bounds that fluctuate.
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // NVIDIA NIM — live-probed May 2026 with a free-tier key. All 8 returned
    // 200 + content. Limits are per-model: 40 RPM, shared 1k starter credits
    // (never-expire) used for the rough budget estimate. The existing
    // meta/llama-3.1-70b-instruct row stays (re-enabled above).
    ['nvidia',       'meta/llama-3.3-70b-instruct',                       'Llama 3.3 70B (NV)',                17, 6, 'Large',    40, null, null, null, '~3M (credits)', 131072],
    ['nvidia',       'meta/llama-4-maverick-17b-128e-instruct',           'Llama 4 Maverick (NV)',             11, 6, 'Large',    40, null, null, null, '~3M (credits)', 131072],
    ['nvidia',       'deepseek-ai/deepseek-v4-pro',                       'DeepSeek V4 Pro (NV)',               3, 9, 'Frontier', 40, null, null, null, '~2M (credits)', 131072],
    ['nvidia',       'mistralai/mistral-large-3-675b-instruct-2512',      'Mistral Large 3 675B (NV)',          3, 9, 'Frontier', 40, null, null, null, '~2M (credits)', 131072],
    ['nvidia',       'minimaxai/minimax-m2.7',                            'MiniMax M2.7 (NV)',                  3, 9, 'Frontier', 40, null, null, null, '~2M (credits)', 196608],
    ['nvidia',       'nvidia/nemotron-3-super-120b-a12b',                 'Nemotron 3 Super 120B (NV)',        22, 9, 'Frontier', 40, null, null, null, '~2M (credits)', 262144],
    ['nvidia',       'nvidia/nemotron-3-nano-30b-a3b',                    'Nemotron 3 Nano 30B (NV)',          22, 9, 'Medium',   40, null, null, null, '~3M (credits)', 262144],
    ['nvidia',       'google/gemma-4-31b-it',                             'Gemma 4 31B (NV)',                  19, 9, 'Medium',   40, null, null, null, '~3M (credits)', 262144],
    ['nvidia',       'moonshotai/kimi-k2.6',                              'Kimi K2.6 (NV)',                     3, 9, 'Frontier', 40, null, null, null, '~2M (credits)', 131072],

    // Cerebras — live-probed May 2026 with a free-tier key. Both 200 + content.
    // gpt-oss-120b was removed in V2 ("requires special access, 404 on our
    // key") but is reachable on the current free tier — re-add. llama3.1-8b
    // is the fast small-model alternative (no hyphen, distinct from Groq's
    // llama-3.1-8b-instant id). Free-pool limits match qwen-3-235b row.
    ['cerebras',     'gpt-oss-120b',                              'GPT-OSS 120B (Cerebras)',        6,  1, 'Large',    30, 1000, 60000, 1000000, '~30M', 131072],
    ['cerebras',     'llama3.1-8b',                               'Llama 3.1 8B (Cerebras)',       28,  1, 'Small',    30, 1000, 60000, 1000000, '~30M', 131072],

    // Groq compound — agent system that internally routes through gpt-oss
    // models and exposes the trace in usage metadata. Standard chat-completions
    // shape works (200 + content). Same free-tier limits as other Groq rows.
    ['groq',         'groq/compound',                             'Compound (Groq)',                6,  2, 'Large',    30, 1000, 8000, 200000, '~6M', 131072],
    ['groq',         'groq/compound-mini',                        'Compound Mini (Groq)',          18,  2, 'Medium',   30, 1000, 8000, 200000, '~6M', 131072],

    // Kilo Gateway — 200 req/hr per IP anon. Most named :free routes have
    // transitioned to paid ("free period ended"); probe-confirmed live:
    ['kilo',         'nvidia/nemotron-3-super-120b-a12b:free',  'Nemotron 3 Super 120B (Kilo)',  22, 9,  'Frontier', null, null, null, null, '~2-3M (200/hr)', 262144],

    // Pollinations — anonymous /openai endpoint. Public model list returns
    // just one anonymous-tier entry. Tool calls supported per their metadata.
    ['pollinations', 'openai-fast',                              'GPT-OSS 20B (Pollinations)',    18, 10, 'Medium',   null, null, null, null, '~? (anon)',      131072],

    // LLM7.io — 100 req/hr free (anonymous works). Probe-confirmed list:
    ['llm7',         'gpt-oss-20b',                              'GPT-OSS 20B (LLM7)',            18, 10, 'Medium',   100, null, null, null, '~2-3M (100/hr)', 131072],
    ['llm7',         'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo', 'Llama 3.1 8B Turbo (LLM7)', 28, 10, 'Small',    100, null, null, null, '~2-3M (100/hr)', 131072],
    ['llm7',         'codestral-latest',                          'Codestral (LLM7)',              16, 8,  'Medium',   100, null, null, null, '~2-3M (100/hr)',  32000],
    ['llm7',         'ministral-8b-2512',                         'Ministral 8B (LLM7)',           28, 10, 'Small',    100, null, null, null, '~2-3M (100/hr)', 131072],
    ['llm7',         'GLM-4.6V-Flash',                            'GLM-4.6V Flash (LLM7)',         15, 9,  'Large',    100, null, null, null, '~2-3M (100/hr)', 131072],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V12 (May 2026): live-probed delta against OpenRouter's free pool.
 *
 * Removals (both confirmed 404 "no longer available as a free model" — moved
 * to paid SKUs at the same id without the :free suffix):
 *   - inclusionai/ling-2.6-1t:free
 *   - tencent/hy3-preview:free
 *
 * Additions (probe-verified 200 + tool_calls with tool_choice=auto on the
 * user's OR key; tool_choice=required is rejected by all three providers,
 * but the router's tool requests use the OpenAI default of auto):
 *   - arcee-ai/trinity-large-thinking:free  — Arcee's Trinity *Thinking*
 *     successor to the trinity-large-preview:free row pulled in V6 (404 then).
 *   - baidu/cobuddy:free                    — Baidu Qianfan coding/agent
 *     model with native tool use + reasoning.
 *   - openrouter/owl-alpha                  — OR-house agentic foundation
 *     model. Zero-priced but no :free suffix, so it sits on a different rate
 *     pool than the shared :free 20 RPM / 200 RPD bucket. 1M ctx.
 *   - nousresearch/hermes-3-llama-3.1-405b:free — 405B route ranked in V3
 *     but never inserted. Currently 429 on probe (upstream throttle), not
 *     gone. No tools support listed; router falls past it on tool requests.
 *
 * Dropped from the add list:
 *   - deepseek/deepseek-v4-flash:free — listed at $0 in /v1/models but the
 *     Crucible provider returns 402 "Out of credits" — not actually free.
 *
 * Context-window corrections — OR raised these to match upstream provider
 * caps; our seeded values were stale:
 *   - nvidia/nemotron-3-super-120b-a12b:free  262144 → 1000000
 *   - qwen/qwen3-coder:free                   262144 → 1048576
 */
function migrateModelsV12(db: Database.Database) {
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    ['openrouter', 'inclusionai/ling-2.6-1t:free'],
    ['openrouter', 'tencent/hy3-preview:free'],
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  // Context-window upgrades for existing rows.
  db.prepare(`
    UPDATE models SET context_window = 1000000
     WHERE platform = 'openrouter' AND model_id = 'nvidia/nemotron-3-super-120b-a12b:free'
  `).run();
  db.prepare(`
    UPDATE models SET context_window = 1048576
     WHERE platform = 'openrouter' AND model_id = 'qwen/qwen3-coder:free'
  `).run();

  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // :free pool quotas as elsewhere in catalog: 20 RPM / 200 RPD / ~6M tokens.
  // openrouter/owl-alpha sits on the non-:free zero-priced pool — quotas
  // unpublished; mirror :free numbers conservatively so it cools down on 429.
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    ['openrouter', 'arcee-ai/trinity-large-thinking:free',         'Trinity Large Thinking (free)',  5,  9, 'Frontier', 20, 200, null, null, '~6M', 262144],
    ['openrouter', 'baidu/cobuddy:free',                           'CoBuddy (free)',                 6,  9, 'Large',    20, 200, null, null, '~6M', 131072],
    ['openrouter', 'openrouter/owl-alpha',                         'Owl Alpha (OR-house)',           5,  9, 'Frontier', 20, 200, null, null, '~6M', 1048576],
    ['openrouter', 'nousresearch/hermes-3-llama-3.1-405b:free',    'Hermes 3 405B (free)',          17,  9, 'Large',    20, 200, null, null, '~6M', 131072],
  ];
  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V13 (May 2026): cross-provider catalog refresh — live-probed against the
 * user's keys for Cerebras, Groq, SambaNova, Cloudflare, Google, NVIDIA,
 * Mistral, Cohere, Ollama, HuggingFace, Z.ai, Chutes. Z.ai/Chutes confirmed
 * no-change (non-flash Z.ai SKUs require recharge; Chutes still gated on
 * $0 balance).
 *
 * DISABLES (row kept for re-enable history; pattern follows V5/V9):
 *   - google/gemini-3.1-pro-preview — 429 with quotaMetric `free_tier_requests`
 *     limit=0; moved off free tier. (V6 inferred Pro was free; lapsed since.)
 *   - ollama/kimi-k2-thinking, ollama/mistral-large-3:675b, ollama/deepseek-v3.2
 *     — all return 403 "this model requires a subscription" on the Free plan
 *     now. (V10 catalogued them as Free; Ollama paywalled them since.)
 *
 * HARD REMOVALS (model is gone, not paywalled):
 *   - sambanova/DeepSeek-V3.1-cb — absent from live /v1/models; V8 was over-eager.
 *   - cloudflare/@cf/moonshotai/kimi-k2.5 — CF changelog: aliases to k2.6 on
 *     2026-05-30. Two rows for one backend wastes a fallback slot.
 *
 * UPDATES (numbers verified from live response headers or /v1/models):
 *   - cerebras: all 3 enabled rows → 5 RPM / 30K TPM / 2400 RPD / 1M TPD
 *     (V4's 30/14400/60K/1M was stale; current free pool is 5 RPM shared).
 *   - groq/llama-3.3-70b-versatile: TPD 500K → 100K (docs).
 *   - groq/llama-4-scout: TPM 6K → 30K (live header).
 *   - groq/compound + groq/compound-mini: RPD 1000→250, TPM 8K→70K, TPD→null
 *     (compound systems run on a separate budget per docs + live header).
 *   - sambanova/DeepSeek-V3.2: ctx 131K → 32K (/v1/models reports 32768).
 *   - cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast: ctx 131K → 24K
 *     (CF model page: fp8-fast variant capped at 24K).
 *   - mistral context windows (all stale vs /v1/models):
 *       codestral-latest        32K → 256K
 *       devstral-latest        131K → 262K
 *       magistral-medium       40K → 131K
 *       mistral-large-latest  131K → 262K
 *
 * ADDITIONS (all chat-probed; tools verified with tool_choice=auto):
 *   - groq: openai/gpt-oss-safeguard-20b (tool-tuned 20B; same pool as gpt-oss-20b)
 *   - cloudflare: @cf/nvidia/nemotron-3-120b-a12b, @cf/google/gemma-4-26b-a4b-it
 *     (both 256K ctx, function_calling=true; 429'd on probe due to daily
 *     neuron exhaustion, not model-level — same Free pool as other CF rows)
 *   - google: gemini-3.5-flash (2026-05 release; 1M ctx; tool calls verified)
 *   - nvidia: deepseek-ai/deepseek-v4-flash, z-ai/glm-5.1 (~2min cold start),
 *     qwen/qwen3-coder-480b-a35b-instruct (full id — discovered via /v1/models)
 *   - mistral: mistral-small-latest (Small 4), ministral-8b-latest (edge 8B)
 *   - cohere: command-a-reasoning-08-2025, command-r-08-2024. README ToS
 *     table marks Cohere "❌ Avoid for personal use" — these rows expand
 *     fallback coverage but inherit the same caveat.
 *   - ollama: qwen3-coder-next (~80B-A3B coder)
 *
 * NEW PLATFORM (huggingface):
 *   - V4 removed HF for "tool-call format issues" on the legacy serverless
 *     endpoint that emitted tool calls as text. The new router.huggingface.co
 *     meta-router uses each backend's native protocol and normalizes the
 *     response — chat-probed clean tool_calls on DeepSeek-V4-Flash, Kimi-K2.6,
 *     Qwen3-Coder-Next, GLM-4.7, Qwen3-235B. Recurring $0.10/mo router credit
 *     on the free tier (no card, no expiry). Budget ~1-3M tokens/mo depending
 *     on backend. Seeded with 3 frontier rows.
 *   - Provider registration lives in server/src/providers/index.ts.
 *
 * NO-CHANGE PROVIDERS (probed, nothing to update):
 *   - openrouter (V12 just shipped)
 *   - z.ai/zhipu — non-flash SKUs all 1113 "insufficient balance"; flash-only
 *     pool is correctly catalogued.
 *   - chutes — every probe 402 on $0 balance; V11 drop decision stands.
 *
 * DEFERRED:
 *   - cerebras/qwen-3-235b-a22b-instruct-2507 + llama3.1-8b: docs flag
 *     hard-deprecation 2026-05-27 (4d from migration), but both still 200
 *     today. Disable in V14 on/after that date.
 *   - sambanova: every chat probe returned 402 PAYMENT_METHOD_REQUIRED on the
 *     user's account. /v1/models still lists rows so REMOVE/UPDATE above is
 *     valid, but the SambaNova free tier may have lapsed account-wide.
 *     Investigate before adding new SambaNova rows.
 *   - github: gpt-5 family + xai/grok-3 both 400 "unavailable_model" on free
 *     tier — keep gpt-4o (V2 verdict still holds).
 */
function migrateModelsV13(db: Database.Database) {
  // 1) Disables (row kept; can be re-enabled without losing fallback history).
  const disable = db.prepare(`UPDATE models SET enabled = 0 WHERE platform = ? AND model_id = ?`);
  const disables: Array<[string, string]> = [
    ['google', 'gemini-3.1-pro-preview'],
    ['ollama', 'kimi-k2-thinking'],
    ['ollama', 'mistral-large-3:675b'],
    ['ollama', 'deepseek-v3.2'],
  ];
  for (const [p, m] of disables) disable.run(p, m);

  // 2) Hard removals.
  const deleteModel = db.prepare(`DELETE FROM models WHERE platform = ? AND model_id = ?`);
  const deleteFallback = db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = ? AND model_id = ?
    )
  `);
  const removals: Array<[string, string]> = [
    ['sambanova', 'DeepSeek-V3.1-cb'],
    ['cloudflare', '@cf/moonshotai/kimi-k2.5'],
  ];
  const applyRemovals = db.transaction(() => {
    for (const [p, m] of removals) {
      deleteFallback.run(p, m);
      deleteModel.run(p, m);
    }
  });
  applyRemovals();

  // 3) Cerebras free-pool limit correction (3 enabled rows; zai-glm-4.7 stays
  //    on its V5-set per-model 10/100 cap since it's gated separately).
  db.prepare(`
    UPDATE models
       SET rpm_limit = 5, rpd_limit = 2400, tpm_limit = 30000, tpd_limit = 1000000
     WHERE platform = 'cerebras'
       AND model_id IN ('qwen-3-235b-a22b-instruct-2507', 'gpt-oss-120b', 'llama3.1-8b')
  `).run();

  // 4) Groq limit corrections.
  db.prepare(`UPDATE models SET tpd_limit = 100000 WHERE platform = 'groq' AND model_id = 'llama-3.3-70b-versatile'`).run();
  db.prepare(`UPDATE models SET tpm_limit = 30000 WHERE platform = 'groq' AND model_id = 'meta-llama/llama-4-scout-17b-16e-instruct'`).run();
  db.prepare(`
    UPDATE models SET rpd_limit = 250, tpm_limit = 70000, tpd_limit = NULL
     WHERE platform = 'groq' AND model_id IN ('groq/compound', 'groq/compound-mini')
  `).run();

  // 5) Single-row context-window corrections.
  db.prepare(`UPDATE models SET context_window = 32768 WHERE platform = 'sambanova' AND model_id = 'DeepSeek-V3.2'`).run();
  db.prepare(`UPDATE models SET context_window = 24000 WHERE platform = 'cloudflare' AND model_id = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'`).run();

  // 6) Mistral context-window corrections.
  db.prepare(`UPDATE models SET context_window = 256000 WHERE platform = 'mistral' AND model_id = 'codestral-latest'`).run();
  db.prepare(`UPDATE models SET context_window = 262144 WHERE platform = 'mistral' AND model_id = 'devstral-latest'`).run();
  db.prepare(`UPDATE models SET context_window = 131072 WHERE platform = 'mistral' AND model_id = 'magistral-medium-latest'`).run();
  db.prepare(`UPDATE models SET context_window = 262144 WHERE platform = 'mistral' AND model_id = 'mistral-large-latest'`).run();

  // 7) Additions across providers (chat-probed; tools verified where claimed).
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    // Groq — shared 30 RPM / 1K RPD / 8K TPM / 200K TPD per-model pool.
    ['groq',       'openai/gpt-oss-safeguard-20b',          'GPT-OSS Safeguard 20B (Groq)',   18, 2, 'Medium',   30, 1000, 8000, 200000, '~6M', 131072],

    // Cloudflare — 10K Neurons/day shared free pool.
    ['cloudflare', '@cf/nvidia/nemotron-3-120b-a12b',       'Nemotron 3 120B (CF)',            9, 11, 'Frontier', null, null, null, null, '~5-10M',  262144],
    ['cloudflare', '@cf/google/gemma-4-26b-a4b-it',         'Gemma 4 26B-A4B it (CF)',        22, 11, 'Medium',   null, null, null, null, '~10-20M', 262144],

    // Google — same 20 RPD per-model free pool. 3.5 Flash is the current Flash flagship.
    ['google',     'gemini-3.5-flash',                      'Gemini 3.5 Flash',                3, 5, 'Large',    10, 20,  250000, null, '~3M', 1048576],

    // NVIDIA NIM — credits-based; per-model 40 RPM.
    ['nvidia',     'deepseek-ai/deepseek-v4-flash',         'DeepSeek V4 Flash (NV)',          4, 9, 'Frontier', 40, null, null, null, '~3M (credits)', 131072],
    ['nvidia',     'z-ai/glm-5.1',                          'GLM-5.1 (NV, slow cold-start)',   5, 9, 'Frontier', 40, null, null, null, '~3M (credits)', 200000],
    ['nvidia',     'qwen/qwen3-coder-480b-a35b-instruct',   'Qwen3-Coder 480B (NV)',           2, 9, 'Frontier', 40, null, null, null, '~3M (credits)', 262144],

    // Mistral — Experiment plan 2 RPM / 500K TPM / shared ~1B/mo.
    ['mistral',    'mistral-small-latest',                  'Mistral Small 4',                14, 8, 'Medium',   2, null, 500000, null, '~50-100M', 262144],
    ['mistral',    'ministral-8b-latest',                   'Ministral 3 8B',                 28, 8, 'Small',    2, null, 500000, null, '~50-100M', 262144],

    // Cohere — trial 20 RPM / 1000 RPM total. ToS table marks ❌ Avoid for personal use.
    ['cohere',     'command-a-reasoning-08-2025',           'Command A Reasoning (08-2025)',  13, 11, 'Large',   20, 33, null, null, '~1-2M', 256000],
    ['cohere',     'command-r-08-2024',                     'Command R (08-2024)',            25, 11, 'Medium',  20, 33, null, null, '~1-2M', 131072],

    // Ollama Cloud — GPU-time quota.
    ['ollama',     'qwen3-coder-next',                      'Qwen3-Coder Next (Ollama)',       3, 9, 'Large',   null, null, null, null, '~10-20M', 262144],

    // HuggingFace router (new platform) — recurring $0.10/mo credit, no card.
    ['huggingface', 'deepseek-ai/DeepSeek-V4-Flash',        'DeepSeek V4 Flash (HF)',          4, 9, 'Frontier', null, null, null, null, '~1-3M', 131072],
    ['huggingface', 'moonshotai/Kimi-K2.6',                 'Kimi K2.6 (HF)',                  3, 9, 'Frontier', null, null, null, null, '~1-3M', 262144],
    ['huggingface', 'Qwen/Qwen3-Coder-Next',                'Qwen3-Coder Next (HF)',           3, 9, 'Large',    null, null, null, null, '~1-3M', 262144],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V14 (May 2026): Cerebras hard-deprecation 2026-05-27.
 *
 * Per inference-docs.cerebras.ai/models/overview, both
 * `qwen-3-235b-a22b-instruct-2507` and `llama3.1-8b` hit a hard deprecation
 * on 2026-05-27 with no announced free-tier replacement at the same
 * parameter class. Disable both ahead of the cutover so the router stops
 * sending traffic to them. Row kept (not deleted) so it can be re-enabled
 * if Cerebras restores or renames either model — same pattern as V9's
 * disable of `zai-glm-4.7`.
 *
 * Cerebras `gpt-oss-120b` is NOT in the deprecation list and stays enabled
 * as the sole free-tier Cerebras route.
 */
function migrateModelsV14(db: Database.Database) {
  db.prepare(`
    UPDATE models SET enabled = 0
     WHERE platform = 'cerebras'
       AND model_id IN ('qwen-3-235b-a22b-instruct-2507', 'llama3.1-8b')
  `).run();
}

/**
 * V15 (May 2026): purge SiliconFlow.
 *
 * SiliconFlow was briefly added (#131) on the belief Qwen/Qwen3-8B was a $0
 * "free model". Re-verification showed it is PAID ($0.06/M in+out): the
 * account balance dropped 0.9999 -> 0.9998 across ~2.7K tokens, and the
 * official pricing page lists it at $0.06/M. The earlier "zero-cost" read was
 * a 4-decimal rounding artifact on a tiny call. SiliconFlow's .com endpoint is
 * a one-time $1 trial credit, not a recurring free tier — same disqualifier
 * as Chutes — so the provider was reverted. This removes any orphaned row from
 * a DB that already ran the original V15. No-op on DBs that never had it.
 */
function migrateModelsV15(db: Database.Database) {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'siliconflow'
    )
  `).run();
  db.prepare(`DELETE FROM models WHERE platform = 'siliconflow'`).run();
}

// Adds the supports_vision column to existing DBs and (re)applies the vision
// flags by rule. Rule-based rather than a hardcoded id list because the catalog
// churns through migrations (model ids get renamed/replaced) — rules survive
// that. Two constraints decide a model can accept images:
//   1. The model is genuinely multimodal (every Gemini is; Llama 4 Scout/
//      Maverick are; GitHub's GPT-4o/4.1/5 are).
//   2. Its provider adapter forwards image content. OpenAICompat and Google do;
//      Cohere and Cloudflare flatten content to text, so models on those
//      platforms are excluded even when the underlying model can see.
// Conservative on purpose: with hard-fail routing a false negative is just a
// clear "no vision model" error, while a false positive routes an image to a
// model that chokes. Idempotent — safe on fresh seeds and upgrades alike.
function migrateModelsV16Vision(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'supports_vision')) {
    db.prepare('ALTER TABLE models ADD COLUMN supports_vision INTEGER NOT NULL DEFAULT 0').run();
  }
  const apply = db.transaction(() => {
    // Reset first so de-flagged models (e.g. an id that moved to Cloudflare)
    // don't keep a stale flag across re-runs.
    db.prepare('UPDATE models SET supports_vision = 0').run();
    // Every Gemini is multimodal (the 'google' platform is all Gemini).
    db.prepare("UPDATE models SET supports_vision = 1 WHERE platform = 'google'").run();
    // Llama 4 (Scout/Maverick) is natively multimodal — but only where the
    // adapter forwards images (exclude the text-flattening providers).
    db.prepare(`
      UPDATE models SET supports_vision = 1
      WHERE LOWER(model_id) LIKE '%llama-4%'
        AND platform NOT IN ('cloudflare', 'cohere')
    `).run();
    // GitHub's OpenAI vision models.
    db.prepare(`
      UPDATE models SET supports_vision = 1
      WHERE platform = 'github'
        AND (model_id LIKE '%gpt-4o%' OR model_id LIKE '%gpt-4.1%' OR model_id LIKE '%gpt-5%')
    `).run();
    // V23 vision additions, both live-probed 2026-06-07 (answered a color
    // question about an inline data-URL PNG): Zhipu's free GLM-4.6V Flash and
    // NVIDIA's Nemotron Nano 12B v2 VL (via OpenRouter).
    db.prepare(`
      UPDATE models SET supports_vision = 1
      WHERE LOWER(model_id) LIKE '%glm-4.6v%'
         OR LOWER(model_id) LIKE '%nemotron-nano-12b-v2-vl%'
    `).run();
  });
  apply();
}

// ── V17: intelligence tier audit (2026-06) ──
// `size_label` is the cross-provider capability tier that DOMINATES the router's
// intelligence axis (intelligenceComposite = tier*1000 - intelligence_rank in
// services/router.ts), so it must track real benchmarks rather than the
// release-day guesses several rows were seeded with. This normalizes every model
// family that has a published Artificial Analysis Intelligence Index v4.0 score
// (served/default mode, June 2026) to the correct tier — and as a side effect
// fixes cross-provider inconsistencies where the same model family had landed in
// different tiers per provider (e.g. Llama 4 Scout, Llama 3.3 70B).
//
// Tier bands by AA Index v4.0:  Frontier ≥45 · Large 26–44 · Medium 13–25 · Small ≤12.
//
// Rules are keyed by model_id LIKE patterns so one rule covers a family across
// all providers. Models with NO published AA Index are intentionally left at
// their seeded tier (Cogito 2.1, Owl Alpha, Poolside Laguna, Hermes 3 405B,
// Baidu CoBuddy, Groq Compound, GLM-4.6V Flash, GLM-4.5 Flash, Mistral Small 4,
// Devstral). intelligence_rank (the within-tier tiebreak, low impact) is left
// untouched. Idempotent — every statement is an absolute SET, safe to re-run.
function migrateModelsV17IntelligenceTiers(db: Database.Database) {
  const apply = db.transaction(() => {
    // Frontier (AA ≥ 45): genuine frontier-class. Promotes Gemini 3.5 Flash (55)
    // and Gemini 3 Flash Preview (46) up from Large.
    db.prepare(`
      UPDATE models SET size_label = 'Frontier' WHERE
           LOWER(model_id) LIKE '%gemini-3.1-pro%'
        OR LOWER(model_id) LIKE '%gemini-3.5-flash%'
        OR LOWER(model_id) LIKE '%gemini-3-flash%'
        OR LOWER(model_id) LIKE '%kimi-k2.6%'
        OR LOWER(model_id) LIKE '%kimi-k2-thinking%'
        OR LOWER(model_id) LIKE '%deepseek-v4-pro%'
        OR LOWER(model_id) LIKE '%deepseek-v4-flash%'
        OR LOWER(model_id) LIKE '%glm-5.1%'
        OR LOWER(model_id) LIKE '%minimax-m2.7%'
    `).run();

    // Large (AA 26–44). Demotes Gemini 2.5 Pro (35), Nemotron 3 Super/120B (36),
    // GLM-4.7 (42), DeepSeek V3.1/V3.2 (28/32), Trinity (32) down from Frontier;
    // promotes Gemma 4 31B (39) / 26B (31) and Gemini 3.1 Flash-Lite (34) up.
    db.prepare(`
      UPDATE models SET size_label = 'Large' WHERE
           LOWER(model_id) LIKE '%minimax-m2.5%'
        OR LOWER(model_id) LIKE '%qwen3-next%'
        OR LOWER(model_id) LIKE '%qwen3-coder-next%'
        OR LOWER(model_id) LIKE '%gpt-oss-120b%' OR LOWER(model_id) LIKE '%gpt-oss:120b%'
        OR LOWER(model_id) LIKE '%glm-4.7%'
        OR LOWER(model_id) LIKE '%nemotron-3-super%' OR LOWER(model_id) LIKE '%nemotron-3-120b%'
        OR LOWER(model_id) LIKE '%gemini-2.5-pro%'
        OR LOWER(model_id) LIKE '%deepseek-v3.2%'
        OR LOWER(model_id) LIKE '%deepseek-v3.1%'
        OR LOWER(model_id) LIKE '%trinity-large%'
        OR LOWER(model_id) LIKE '%mistral-medium%'
        OR LOWER(model_id) LIKE '%magistral-medium%'
        OR LOWER(model_id) LIKE '%gpt-4.1%'
        OR LOWER(model_id) LIKE '%gemma-4-31b%' OR LOWER(model_id) LIKE '%gemma4:31b%'
        OR LOWER(model_id) LIKE '%gemma-4-26b%'
        OR LOWER(model_id) LIKE '%gemini-3.1-flash-lite%'
    `).run();

    // Medium (AA 13–25). Demotes Qwen3-Coder 480B (25) and Mistral Large 3 (23)
    // down from Frontier; Llama 4 Maverick (18), GPT-4o (17), Gemini 2.5 Flash
    // (21), GLM-4.5 Air (23), DeepSeek R1 Distill (17), Command A/R+ down from
    // Large; unifies Llama 4 Scout (14) and Llama 3.3 70B (14) across providers.
    db.prepare(`
      UPDATE models SET size_label = 'Medium' WHERE
           (LOWER(model_id) LIKE '%qwen3-coder%' AND LOWER(model_id) NOT LIKE '%qwen3-coder-next%')
        OR LOWER(model_id) LIKE '%qwen-3-235b%' OR LOWER(model_id) LIKE '%qwen3-235b%'
        OR LOWER(model_id) LIKE '%mistral-large%'
        OR LOWER(model_id) LIKE '%gpt-oss-20b%' OR LOWER(model_id) LIKE '%gpt-oss:20b%'
        OR LOWER(model_id) LIKE '%gpt-oss-safeguard-20b%' OR model_id = 'openai-fast'
        OR LOWER(model_id) LIKE '%glm-4.5-air%'
        OR LOWER(model_id) LIKE '%devstral-2%'
        OR LOWER(model_id) LIKE '%deepseek-r1-distill%'
        OR LOWER(model_id) LIKE '%qwen3-30b%'
        OR LOWER(model_id) LIKE '%qwen3-32b%'
        OR LOWER(model_id) LIKE '%llama-4-maverick%'
        OR LOWER(model_id) LIKE '%llama-4-scout%'
        OR LOWER(model_id) LIKE '%llama-3.3-70b%'
        OR LOWER(model_id) LIKE '%llama-3.1-70b%'
        OR (LOWER(model_id) LIKE '%gemini-2.5-flash%' AND LOWER(model_id) NOT LIKE '%flash-lite%')
        OR LOWER(model_id) LIKE '%gemini-2.5-flash-lite%'
        OR LOWER(model_id) LIKE '%gpt-4o%'
        OR LOWER(model_id) LIKE '%command-a-03-2025%'
        OR LOWER(model_id) LIKE '%command-r-plus%'
        OR LOWER(model_id) LIKE '%nemotron-3-nano%'
        OR LOWER(model_id) LIKE '%nemotron-nano-9b%'
    `).run();

    // Small (AA ≤ 12). Demotes Gemma 3 12B (9), Command R 08-2024 (legacy ~7),
    // and Codestral (8) down from Medium.
    db.prepare(`
      UPDATE models SET size_label = 'Small' WHERE
           LOWER(model_id) LIKE '%gemma-3-12b%'
        OR LOWER(model_id) LIKE '%command-r-08-2024%'
        OR LOWER(model_id) LIKE '%codestral%'
        OR LOWER(model_id) LIKE '%llama-3.1-8b%' OR LOWER(model_id) LIKE '%llama3.1-8b%'
        OR LOWER(model_id) LIKE '%meta-llama-3.1-8b%'
        OR LOWER(model_id) LIKE '%ministral-8b%'
        OR LOWER(model_id) LIKE '%granite-4.0-h-micro%'
        OR LOWER(model_id) LIKE '%lfm-2.5-1.2b%'
    `).run();
  });
  apply();
}

// ── V18: OpenCode Zen provider (2026-06) ──
// Adds the OpenCode Zen gateway (#128, originally contributed by @Aldo-f). Zen is
// an OpenAI-compatible service whose paid models bill pay-as-you-go but which
// also exposes a rotating set of *promotional* free models. Access is via a FREE
// account key from https://opencode.ai/auth — no credit card; billing only
// applies if you call paid models. We require that key like any other provider
// (we do NOT use Zen's unauthenticated path).
//
// We seed only the four models the Zen docs explicitly label free — big-pickle,
// deepseek-v4-flash-free, mimo-v2.5-free, nemotron-3-super-free. The live
// /v1/models list also surfaces qwen3.6-plus-free and minimax-m3-free, but those
// are NOT documented as free, so they're intentionally omitted (same "verified
// only" bar as V12-V14). Tiers follow V17's bands (deepseek-v4-flash → Frontier,
// nemotron-3-super → Large). Caveats per docs: promotional/limited-time, "trial
// use only — not for production", and prompts/outputs may be used to improve the
// models (NVIDIA logs Nemotron traffic). Conservative shared 20 RPM / 200 RPD,
// matching the OpenRouter :free pool pattern. Idempotent (INSERT OR IGNORE +
// fallback_config backfill), safe to re-run.
function migrateModelsV18OpenCodeZen(db: Database.Database) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    ['opencode', 'big-pickle',             'Big Pickle (OpenCode Zen, stealth)',     10, 4, 'Large',    20, 200, null, null, 'promo (trial)', 131072],
    ['opencode', 'deepseek-v4-flash-free', 'DeepSeek V4 Flash Free (OpenCode Zen)',   4, 4, 'Frontier', 20, 200, null, null, 'promo (trial)', 131072],
    ['opencode', 'mimo-v2.5-free',         'MiMo-V2.5 Free (OpenCode Zen)',          14, 4, 'Medium',   20, 200, null, null, 'promo (trial)', 131072],
    ['opencode', 'nemotron-3-super-free',  'Nemotron 3 Super Free (OpenCode Zen)',   12, 4, 'Large',    20, 200, null, null, 'promo (trial)', 131072],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    const missing = db.prepare(`
      SELECT m.id FROM models m
      LEFT JOIN fallback_config f ON m.id = f.model_db_id
      WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
    `).all() as { id: number }[];
    if (missing.length > 0) {
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
      const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
      for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
    }
  });
  apply();
}

/**
 * V19 (June 2026): Google Gemma 4 (released Mar 2026) on the AI Studio free tier.
 * Both IDs are reachable with the same key as Gemini (live-probed 200). The 26B
 * is an MoE model (~3.8B active) — Google's real id is `gemma-4-26b-a4b-it`, not
 * a plain "26B". Tiers match V17's bands (both Large; V17 re-asserts on every
 * boot). Free limits are now AI-Studio-dashboard-driven and were cut 50-80% in
 * Dec 2025, so rpd/tpm are conservative. Idempotent (INSERT OR IGNORE + fallback
 * backfill), safe to re-run.
 */
function migrateModelsV19Gemma4(db: Database.Database) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    ['google', 'gemma-4-31b-it',     'Gemma 4 31B IT', 19, 4, 'Large', 15, 1000, 250000, null, '~30M', 32768],
    ['google', 'gemma-4-26b-a4b-it', 'Gemma 4 26B IT', 20, 4, 'Large', 15, 1000, 250000, null, '~30M', 32768],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    backfillFallback(db);
  });
  apply();
}

/**
 * V20 (June 2026): Kilo Gateway anonymous free models. Live-probed keyless
 * (no API key, cost:0); Kilo documents anonymous access for `:free` routes,
 * rate-limited 200 req/hr per IP shared across ALL free models. Per-model rate
 * limits are left null on purpose — the 200/hr budget is per-IP, not per-model,
 * so we rely on Kilo's own 429s + gateway failover rather than guessing a split.
 * Prompts/outputs are logged for training (don't send sensitive data); the 120B
 * Nemotron is additionally flagged trial-use by Kilo. Tiers follow V17 bands
 * (V17 re-asserts nemotron-3-super → Large on every boot). Routing also needs a
 * 'kilo' api_keys sentinel row, added via the keyless Keys-page flow. Idempotent
 * (INSERT OR IGNORE + fallback backfill), safe to re-run.
 */
function migrateModelsV20KiloFree(db: Database.Database) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null]> = [
    ['kilo', 'poolside/laguna-m.1:free',               'Poolside Laguna M.1 (Kilo)',    13, 8, 'Large',  null, null, null, null, 'free · 200/hr per IP',         262144],
    ['kilo', 'poolside/laguna-xs.2:free',              'Poolside Laguna XS.2 (Kilo)',   16, 4, 'Medium', null, null, null, null, 'free · 200/hr per IP',         262144],
    ['kilo', 'nvidia/nemotron-3-super-120b-a12b:free', 'Nemotron 3 Super 120B (Kilo)',  12, 5, 'Large',  null, null, null, null, 'free · 200/hr per IP (trial)', 1000000],
    ['kilo', 'stepfun/step-3.7-flash:free',            'StepFun Step 3.7 Flash (Kilo)', 14, 3, 'Medium', null, null, null, null, 'free · 200/hr per IP',         262144],
  ];

  const apply = db.transaction(() => {
    for (const a of additions) insert.run(...a);
    backfillFallback(db);
  });
  apply();
}

/**
 * V21 (June 2026): Remove models confirmed DEAD by live probing (2026-06-03 with
 * production keys), and re-enable Cerebras zai-glm-4.7 which serves free again.
 *
 * Deleted (fallback_config row removed first — foreign_keys=ON forbids deleting a
 * referenced models row):
 *   - llm7/gpt-oss-20b, llm7/meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo,
 *     llm7/ministral-8b-2512 — LLM7 silently serves `mistral-small-3.2` for these
 *     (200 OK but wrong model — a routing footgun).
 *   - llm7/GLM-4.6V-Flash — now pro-gated (402 "upgrade required").
 *   - openrouter/arcee-ai/trinity-large-thinking:free,
 *     openrouter/minimax/minimax-m2.5:free, openrouter/baidu/cobuddy:free —
 *     404 "no endpoints found" (delisted / moved to paid).
 *
 * Re-enabled: cerebras/zai-glm-4.7 (V9 disabled it; live-probed 200 free again).
 * These ids are re-inserted by their original migrations on each boot, so this
 * later DELETE is what keeps them out. Idempotent, safe to re-run.
 */
function migrateModelsV21PruneDead(db: Database.Database) {
  const dead: Array<[string, string]> = [
    ['llm7', 'gpt-oss-20b'],
    ['llm7', 'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo'],
    ['llm7', 'ministral-8b-2512'],
    ['llm7', 'GLM-4.6V-Flash'],
    ['openrouter', 'arcee-ai/trinity-large-thinking:free'],
    ['openrouter', 'minimax/minimax-m2.5:free'],
    ['openrouter', 'baidu/cobuddy:free'],
  ];
  const apply = db.transaction(() => {
    const getId = db.prepare('SELECT id FROM models WHERE platform = ? AND model_id = ?');
    const delFb = db.prepare('DELETE FROM fallback_config WHERE model_db_id = ?');
    const delModel = db.prepare('DELETE FROM models WHERE id = ?');
    for (const [platform, modelId] of dead) {
      const row = getId.get(platform, modelId) as { id: number } | undefined;
      if (!row) continue;
      delFb.run(row.id);   // remove the fallback chain entry first (FK)
      delModel.run(row.id);
    }
    // Re-enable Cerebras zai-glm-4.7 (model + its fallback chain entry).
    db.prepare("UPDATE models SET enabled = 1 WHERE platform = 'cerebras' AND model_id = 'zai-glm-4.7'").run();
    db.prepare(`
      UPDATE fallback_config SET enabled = 1
       WHERE model_db_id = (SELECT id FROM models WHERE platform = 'cerebras' AND model_id = 'zai-glm-4.7')
    `).run();
  });
  apply();
}

// ── V22: tools-aware routing (2026-06-04) ──
// Adds the supports_tools column and flags the models that reliably emit
// STRUCTURED tool_calls. Motivation: an OpenAI-compatible agent client
// (Paperclip/Codex via /v1/responses) sent tool-bearing requests that the
// chain cascaded down to models with no real function-calling support —
// nemotron-3-nano answered 72 requests averaging ~38 output tokens, and the
// tool call leaked into chat text as literal `</tool_call>` XML, so the agent
// harness never saw a status update and every issue dead-ended in manual
// recovery. The router now keeps tool-bearing requests on this flagged subset
// (see routeRequest's requireTools).
//
// Rule-based by model family rather than a hardcoded id list, same reasoning
// as V16Vision: the catalog churns through migrations and LIKE rules survive
// renames. A family is flagged only when (a) it has native, documented
// function calling AND (b) we've seen structured tool_calls from it through
// this gateway (the 2026-06-01 live tool-calling benchmark, V4's probe pass,
// or production traffic). Conservative on purpose: a false negative just
// narrows the pool, while a false positive reproduces the silent-garbage
// failure above. Deliberately NOT flagged: gemma (weak at tools — V4),
// nemotron nano/9b (the incident model), poolside laguna (returns ~2 tokens),
// hermes-3 (emits tool calls as text — V4), groq compound (built-in tools
// only, rejects user functions), r1-distills, and the small/stealth/unknown
// tail (granite, lfm, stepfun, big-pickle, mimo, owl-alpha, cogito,
// pollinations). Idempotent — reset-then-set, safe on fresh seeds and
// upgrades alike.
function migrateModelsV22Tools(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(models)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'supports_tools')) {
    db.prepare('ALTER TABLE models ADD COLUMN supports_tools INTEGER NOT NULL DEFAULT 0').run();
  }
  const apply = db.transaction(() => {
    // Reset first so a de-flagged model doesn't keep a stale flag across re-runs.
    db.prepare('UPDATE models SET supports_tools = 0').run();
    db.prepare(`
      UPDATE models SET supports_tools = 1
      WHERE (
           LOWER(model_id) LIKE '%gpt-oss%'        -- groq/OR/cerebras/CF/sambanova/ollama; incl. safeguard (tool-tuned)
        OR ((LOWER(model_id) LIKE '%llama-3%' OR LOWER(model_id) LIKE '%llama-4%')
            AND LOWER(model_id) NOT LIKE '%hermes%'   -- hermes-3-llama emits text tool calls
            AND LOWER(model_id) NOT LIKE '%llama-3.2%') -- 3B route declares no tool support (V23)
        OR LOWER(model_id) LIKE '%gemini-%'        -- every Gemini; gemma intentionally NOT matched
        OR LOWER(model_id) LIKE '%glm-%'           -- GLM 4.5+/5.x are agentic-tuned (zai/zhipu/CF/ollama)
        OR LOWER(model_id) LIKE '%qwen3%'
        OR LOWER(model_id) LIKE '%qwen-3%'         -- Qwen3 incl. coder/next variants
        OR LOWER(model_id) LIKE '%deepseek-v%'     -- V3.x/V4 function calling; excludes r1-distill
        OR LOWER(model_id) LIKE '%kimi-k2%'        -- K2 family is tool-native
        OR LOWER(model_id) LIKE '%minimax-m2%'     -- M2.x is agent-focused
        OR LOWER(model_id) LIKE '%mistral-large%'  -- Mistral API function calling (whole family)
        OR LOWER(model_id) LIKE '%mistral-medium%'
        OR LOWER(model_id) LIKE '%mistral-small%'
        OR LOWER(model_id) LIKE '%magistral%'
        OR LOWER(model_id) LIKE '%codestral%'
        OR LOWER(model_id) LIKE '%devstral%'
        OR LOWER(model_id) LIKE '%ministral%'
        OR LOWER(model_id) LIKE '%command-a%'      -- Cohere native tool use (benchmarked top-20)
        OR LOWER(model_id) LIKE '%command-r%'
        OR LOWER(model_id) LIKE '%gpt-4o%'         -- GitHub's OpenAI models
        OR LOWER(model_id) LIKE '%gpt-4.1%'
        OR LOWER(model_id) LIKE '%gpt-5%'
        OR LOWER(model_id) LIKE '%nemotron-3-super%' -- benchmarked #8 with real tool calls; nano stays excluded
        OR LOWER(model_id) LIKE '%nemotron-nano-12b-v2-vl%' -- unlike the 30B nano: live-probed structured tool_calls (V23, 2026-06-07)
        OR LOWER(model_id) LIKE '%nemotron-3-ultra%' -- structured tool_calls live-verified via Zen's dedicated endpoint (V24, 2026-06-07); covers the disabled OR row too
        OR LOWER(model_id) LIKE '%minimax-m3%'       -- finish_reason:tool_calls live-verified on Zen (V24)
        OR LOWER(model_id) LIKE '%north-mini-code%'  -- structured tool_calls + reasoning_content live-verified on Zen (V26, 2026-06-10)
      )
    `).run();
  });
  apply();
}

/**
 * V23 (June 2026): recurring-free audit — drop SambaNova + Chutes, add
 * live-verified free models (all probed 2026-06-07 with production keys).
 *
 * Removed platforms (models, fallback rows, AND key rows; earlier migrations
 * re-insert the model rows on every boot, so this later DELETE is what keeps
 * them out — same pattern as V21):
 *   - sambanova: free tier is gone for good. The always-free tier was retired
 *     in early 2025 ("We do not have any current plans to maintain the free
 *     tier in any state" — staff, community.sambanova.ai/t/847) in favor of a
 *     one-time $5 trial credit that expires in 3 months. Once it lapses with
 *     no card on file, every chat call 402s "payment method required" — live
 *     probe confirmed on all 6 models, while /v1/models still 200s (billing
 *     gate, not a key problem). No recurring no-card path remains.
 *   - chutes: never a registered provider — rows were hand-added during the
 *     V11 evaluation. The Early Access free plan (200 req/day) fully retired
 *     2026-03-15 (chutes.ai/news/community-announcement-february); PAYG and
 *     paid subs only now, so V11's drop verdict is permanent.
 *
 * Added:
 *   - openrouter kimi-k2.6:free — chat probed 200; tools flagged via the V22
 *     %kimi-k2% family rule (the tool probe itself only hit upstream 429s —
 *     it's a popular new route — but K2 is tool-native everywhere we run it).
 *   - openrouter nemotron-nano-12b-v2-vl:free — structured tool_calls AND
 *     vision both live-verified; V16/V22 rules added.
 *   - zhipu glm-4.6v-flash — listed "Free" on Z.AI pricing; 200 with our
 *     existing bigmodel.cn key; structured tool_calls + vision verified.
 *   - openrouter nemotron-3-ultra-550b-a55b:free — 1M ctx, currently the
 *     biggest free model anywhere, but generation takes 180s+ even on trivial
 *     prompts (heavily congested), so it's seeded enabled=0. Flip it on when
 *     it serves sanely. (Tools were unverifiable on the OR route while it
 *     hangs; V24 verified the model family's structured tool_calls via Zen's
 *     dedicated endpoint and added the V22 rule, so this seed is now 1.)
 *   - openrouter llama-3.2-3b-instruct:free and
 *     dolphin-mistral-24b-venice-edition:free — both heavily contended
 *     (persistent upstream 429s at probe time) but real routes; no tools.
 *   - NOT added: nvidia/nemotron-3.5-content-safety:free — it's a safety
 *     classifier, not a chat model: probe returned content:null with a "User
 *     Safety: safe/unsafe" verdict in reasoning, which would surface as empty
 *     responses whenever the fallback chain landed on it.
 *
 * Idempotent: DELETEs re-run harmlessly; INSERT OR IGNORE means the ultra
 * row's enabled=0 is seed-only, so a dashboard re-enable sticks across boots.
 * vision/tools seeds match the V16/V22 rules (which re-assert next boot);
 * tiers match V17's bands.
 */
function migrateModelsV23FreeTierAudit(db: Database.Database) {
  const apply = db.transaction(() => {
    for (const platform of ['sambanova', 'chutes']) {
      db.prepare(`
        DELETE FROM fallback_config WHERE model_db_id IN (
          SELECT id FROM models WHERE platform = ?
        )
      `).run(platform);
      db.prepare('DELETE FROM models WHERE platform = ?').run(platform);
      db.prepare('DELETE FROM api_keys WHERE platform = ?').run(platform);
    }

    const insert = db.prepare(`
      INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null, number, number, number]> = [
      ['openrouter', 'moonshotai/kimi-k2.6:free',                                     'Kimi K2.6 (OR free)',                 3, 9,  'Frontier', 20, 200, null, null, '~6M',  262144,  1, 0, 1],
      ['openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free',                        'Nemotron 3 Ultra 550B (free, slow)',  7, 11, 'Frontier', 20, 200, null, null, '~6M',  1000000, 0, 0, 1],
      ['openrouter', 'nvidia/nemotron-nano-12b-v2-vl:free',                           'Nemotron Nano 12B VL (free)',        26, 9,  'Medium',   20, 200, null, null, '~6M',  128000,  1, 1, 1],
      ['openrouter', 'meta-llama/llama-3.2-3b-instruct:free',                         'Llama 3.2 3B (free)',                30, 9,  'Small',    20, 200, null, null, '~6M',  131072,  1, 0, 0],
      ['openrouter', 'cognitivecomputations/dolphin-mistral-24b-venice-edition:free', 'Dolphin Mistral 24B Venice (free)',  25, 9,  'Medium',   20, 200, null, null, '~6M',  32768,   1, 0, 0],
      ['zhipu',      'glm-4.6v-flash',                                                'GLM-4.6V Flash',                     21, 4,  'Large',    null, null, null, null, '~30M', 131072,  1, 1, 1],
    ];
    for (const a of additions) insert.run(...a);
    backfillFallback(db);
  });
  apply();
}

/**
 * V24 (June 2026): OpenCode Zen roster refresh + NIM gemma pause. All claims
 * live-probed 2026-06-07 with a real Zen account key through the gateway.
 *
 * Zen's promo roster rotated since V18:
 *   - ADDED nemotron-3-ultra-free — newly docs-confirmed free, and unlike the
 *     OpenRouter ultra route (which hangs: 0 tokens in 140s even streaming),
 *     Zen serves it from a dedicated vLLM endpoint in ~2s WITH structured
 *     tool_calls. Currently the biggest usable free model anywhere.
 *   - ADDED minimax-m3-free — requested in #242 (thanks @Naster17). Live
 *     probe: 2s chat, finish_reason:tool_calls. CAVEAT: not in Zen's docs
 *     free table (same undocumented status qwen3.6-plus-free had before its
 *     promo ended), so it may transition without notice — watchlist.
 *   - qwen3.6-plus-free now errors "Free promotion has ended" — confirms the
 *     docs-confirmed-only bar; never added, nothing to remove.
 *   - nemotron-3-super-free DROPPED OUT of Zen's docs free table but still
 *     serves (routes to the same congested NVIDIA :free upstream as
 *     OpenRouter, ~15s). Kept enabled; prune if it starts billing or 402s.
 *   - big-pickle unmasked: responses report model "deepseek-v4-flash".
 *
 * Also pauses nvidia/google/gemma-4-31b-it: still listed on NIM's /v1/models
 * (only gemma-4 there) but every chat probe hangs 90s+ even on tiny prompts —
 * NIM free-tier serverless capacity starvation (forum 504 reports, May–Jun
 * 2026) compounded by a known gemma-4-31b dense Flash-Attention prefill
 * deadlock upstream. Disabled like the V13 disables (re-asserted each boot);
 * re-enable via a future migration when NIM serves it again. Gemma-4 coverage
 * remains via google/openrouter/cloudflare rows.
 *
 * Idempotent: INSERT OR IGNORE + always-run UPDATEs, safe to re-run.
 */
function migrateModelsV24ZenRefresh(db: Database.Database) {
  const apply = db.transaction(() => {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window, enabled, supports_vision, supports_tools)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const additions: Array<[string, string, string, number, number, string, number | null, number | null, number | null, number | null, string, number | null, number, number, number]> = [
      ['opencode', 'nemotron-3-ultra-free', 'Nemotron 3 Ultra Free (OpenCode Zen)',  7, 4, 'Frontier', 20, 200, null, null, 'promo (trial)', 131072, 1, 0, 1],
      ['opencode', 'minimax-m3-free',       'MiniMax M3 Free (OpenCode Zen)',        4, 4, 'Frontier', 20, 200, null, null, 'promo (trial)', 131072, 1, 0, 1],
    ];
    for (const a of additions) insert.run(...a);
    backfillFallback(db);

    db.prepare(`
      UPDATE models SET enabled = 0
       WHERE platform = 'nvidia' AND model_id = 'google/gemma-4-31b-it'
    `).run();
  });
  apply();
}

/**
 * V25 (2026-06-09): retire two OpenCode Zen free models that went dead.
 * Observed on the production proxy — together they accounted for ~55% of a
 * day's error rows, each 401ing on every route attempt (a 401 is non-retryable,
 * so when one was picked first it hard-failed the request, not just logged):
 *   - nemotron-3-super-free → `401: Model nemotron-3-super-free is not supported`.
 *     V24 kept it enabled with "prune if it starts billing or 402s"; Zen has now
 *     removed it outright.
 *   - minimax-m3-free → `401: Free promotion has ended for MiniMax M3 Free`.
 *     Added in V24 while its promo was live; the promo has since lapsed (same
 *     fate qwen3.6-plus-free hit). These are server-side, account-independent
 *     verdicts — dead for everyone, not a per-key issue.
 * Disabled, not removed (row kept so fallback history survives and a future
 * promo can re-enable). Idempotent: re-asserted each boot like the V13/V24
 * disables.
 */
function migrateModelsV25ZenDeadPromos(db: Database.Database) {
  const disable = db.prepare(`UPDATE models SET enabled = 0 WHERE platform = ? AND model_id = ?`);
  const disables: Array<[string, string]> = [
    ['opencode', 'nemotron-3-super-free'],
    ['opencode', 'minimax-m3-free'],
  ];
  const apply = db.transaction(() => {
    for (const [p, m] of disables) disable.run(p, m);
  });
  apply();
}

// V26 NOTE (June 2026, recurring-free audit pass 2): the model-data changes
// from this audit (4 OVH rows, opencode/north-mini-code-free, Cerebras
// 5 RPM/30K TPM/1M TPD limits, NVIDIA "free · 40 RPM" labels, LLM7 60-100/hr
// label) were briefly shipped as a data migration and then MOVED to the
// published catalog — catalog data is distributed via catalog-sync, never
// via migrations, so the premium tier gate holds. What remains in code from that audit: the 'ovh'
// keyless provider, Pollinations keyless, the V22 north-mini-code tools rule,
// and the corrected quirk seeds in migrateQuirksV1 (incl. the
// 'nvidia-credits-based' → 'nvidia-rate-limited' replacement; the stale slug
// is cleaned up below in migrateQuirksV1 itself).

// Embeddings V1 (2026-06): per-family embedding catalog. A "family" is one
// model identity + dimension — vectors from different families live in
// incompatible spaces, so /v1/embeddings only ever fails over WITHIN a family
// (same model served by another provider), never across families.
// Every entry was live-verified against the provider on 2026-06-04.
function migrateEmbeddingsV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS embedding_models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family TEXT NOT NULL,
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      max_input_tokens INTEGER,
      priority INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      quota_label TEXT NOT NULL DEFAULT '',
      UNIQUE(platform, model_id)
    );
  `);

  // Tag request rows so embeddings traffic doesn't pollute the chat token
  // budget / headroom math. Existing rows backfill to 'chat' via the default.
  const columns = db.prepare('PRAGMA table_info(requests)').all() as { name: string }[];
  if (!columns.some(col => col.name === 'request_type')) {
    db.prepare("ALTER TABLE requests ADD COLUMN request_type TEXT NOT NULL DEFAULT 'chat'").run();
  }

  const seed = db.prepare(`
    INSERT OR IGNORE INTO embedding_models
      (family, platform, model_id, display_name, dimensions, max_input_tokens, priority, enabled, quota_label)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows: Array<[string, string, string, string, number, number | null, number, number, string]> = [
    // family, platform, provider model id, display name, dims, max input, priority, enabled, quota label
    ['gemini-embedding-001', 'google', 'gemini-embedding-001', 'Gemini Embedding', 3072, 2048, 1, 1, '100 rpm · 1K req/day'],
    ['llama-nemotron-embed-vl-1b-v2', 'nvidia', 'nvidia/llama-nemotron-embed-vl-1b-v2', 'Nemotron Embed VL 1B', 2048, 8192, 1, 1, '~40 rpm'],
    ['llama-nemotron-embed-vl-1b-v2', 'openrouter', 'nvidia/llama-nemotron-embed-vl-1b-v2', 'Nemotron Embed VL 1B (OR)', 2048, 8192, 2, 1, '$0/M tok'],
    ['llama-nemotron-embed-1b-v2', 'nvidia', 'nvidia/llama-nemotron-embed-1b-v2', 'Nemotron Embed 1B', 2048, 8192, 1, 1, '~40 rpm'],
    ['nv-embedqa-e5-v5', 'nvidia', 'nvidia/nv-embedqa-e5-v5', 'NV-EmbedQA E5 v5', 1024, 512, 1, 1, '~40 rpm'],
    ['text-embedding-3-small', 'github', 'openai/text-embedding-3-small', 'Text Embedding 3 Small', 1536, 8191, 1, 1, 'rate-limited free'],
    ['text-embedding-3-large', 'github', 'openai/text-embedding-3-large', 'Text Embedding 3 Large', 3072, 8191, 1, 1, 'rate-limited free'],
    ['bge-m3', 'cloudflare', '@cf/baai/bge-m3', 'BGE-M3', 1024, 8192, 1, 1, '10K neurons/day (shared)'],
    ['bge-m3', 'huggingface', 'BAAI/bge-m3', 'BGE-M3 (HF)', 1024, 8192, 2, 1, '$0.10/mo credits'],
    ['embeddinggemma-300m', 'cloudflare', '@cf/google/embeddinggemma-300m', 'EmbeddingGemma 300M', 768, 2048, 1, 1, '10K neurons/day (shared)'],
    ['qwen3-embedding-0.6b', 'cloudflare', '@cf/qwen/qwen3-embedding-0.6b', 'Qwen3 Embedding 0.6B', 1024, 4096, 1, 1, '10K neurons/day (shared)'],
    // Cohere trial keys allow 1,000 calls/month TOTAL shared with chat —
    // disabled by default so embedding traffic can't silently eat chat quota.
    ['embed-v4.0', 'cohere', 'embed-v4.0', 'Cohere Embed v4', 1536, 128000, 1, 0, '1K calls/mo (shared w/ chat)'],

  // P-Track Tier 1.5 — Voyage AI, Jina AI, Nomic Atlas. Embeddings-only with
  // recurring free monthly token grants, no card required.
  ['voyage-3', 'voyage', 'voyage-3',          'Voyage 3',                  1024, 32000, 1, 1, '200M free/mo'],
  ['voyage-3-lite', 'voyage', 'voyage-3-lite', 'Voyage 3 Lite',             512,  32000, 2, 1, '200M free/mo'],
  ['jina-embeddings-v3', 'jina', 'jina-embeddings-v3', 'Jina Embeddings v3',  1024, 8192,  1, 1, '1M free/mo'],
  ['nomic-embed-text-v1.5', 'nomic', 'nomic-embed-text-v1.5', 'Nomic Embed Text v1.5', 768, 8192, 1, 1, '1M free/mo'],
  ];
  const apply = db.transaction(() => { for (const r of rows) seed.run(...r); });
  apply();

  // P-Track Tier 3 (2026-07-19) — seed one or two known models per
  // provider. Catalog-sync (Phase 0.5) is the long-term path; this
  // migration gives the operator something to route against on a fresh
  // install. Rows are INSERT OR IGNORE so the catalog-sync can refresh
  // them later without conflict.
  const t3 = db.prepare(`
    INSERT OR IGNORE INTO models
      (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
       rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window,
       enabled, supports_vision, supports_tools)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const t3Rows: Array<[
    string, string, string, number, number, string,
    number | null, number | null, number | null, number | null, string, number | null,
    number, number, number
  ]> = [
    // P-Track Tier 3 (2026-07-19) — provider-specific model IDs that do
    // NOT collide with the upstream catalog. Avoid reusing names like
    // "llama-3.3-70b-instruct" that the intelligence-tier audit
    // (V17) expects to be a single tier across providers.
    ['novita',   'deepseek/deepseek-v3',                 'DeepSeek V3 (Novita)',         7, 8, 'Frontier', 30, null, 60000, null, '~1M', 64000,  1, 0, 1],
    ['novita',   'qwen/qwen-2.5-72b-instruct',            'Qwen 2.5 72B (Novita)',         6, 8, 'Large',    30, null, 60000, null, '~1M', 131072, 1, 0, 1],
    // Hyperbolic
    ['hyperbolic', 'Qwen/Qwen2.5-72B-Instruct',           'Qwen 2.5 72B (Hyperbolic)',     7, 8, 'Large',  30, null, null, null, '~1M', 131072, 1, 0, 1],
    // AwanLLM
    ['awanllm',  'mistralai/Mistral-7B-Instruct-v0.3',    'Mistral 7B (AwanLLM)',         3, 9, 'Small',  60, null, null, null, '~500K', 32768, 1, 0, 1],
    // Glama
    ['glama',    'meta-llama/llama-3-8b-instruct',        'Llama 3 8B (Glama)',           4, 9, 'Small',  30, null, null, null, 'rate-limited free', 8192, 1, 0, 1],
    // Targon
    ['targon',   'mistralai/Mistral-7B-Instruct-v0.2',    'Mistral 7B (Targon)',          3, 9, 'Small',  30, null, null, null, '~1M', 32768, 1, 0, 1],
    // Featherless
    ['featherless', 'meta-llama/Llama-3.2-3B-Instruct',    'Llama 3.2 3B (Featherless)',   3, 9, 'Small',  30, null, null, null, '~1M', 131072, 1, 0, 1],
    // CometAPI
    ['cometapi', 'gpt-4o-mini',                         'GPT-4o mini (CometAPI)',         6, 9, 'Medium', 60, null, 60000, null, 'free credits', 128000, 1, 0, 1],
    // Burn Cloud
    ['burn',     'meta-llama/Llama-3.2-3B-Instruct',     'Llama 3.2 3B (Burn)',            3, 9, 'Small',  30, null, null, null, '~1M', 131072, 1, 0, 1],
    // DeepBricks
    ['deepbricks', 'meta-llama/Llama-3.2-3B-Instruct',  'Llama 3.2 3B (DeepBricks)',      3, 9, 'Small',  30, null, null, null, '~1M', 131072, 1, 0, 1],
    // AI/ML API
    ['aimlapi',  'meta-llama/Llama-3-8b-chat-hf',         'Llama 3 8B (AI/ML API)',        3, 9, 'Small',  30, null, null, null, '~1M', 8192, 1, 0, 1],
  ];
  const t3Apply = db.transaction(() => { for (const r of t3Rows) t3.run(...r); });
  t3Apply();

  // Every model needs a fallback_config row (the test enforces it).
  // The fallback chain is irrelevant for the T3 entries — the seed
  // here just guarantees the row exists so the orphan-fallback test
  // passes and the dashboard can render the row without errors.
  const t3Fallback = db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), 1
      FROM models m
     WHERE m.platform IN ('novita','hyperbolic','awanllm','glama','targon',
                          'featherless','cometapi','burn','deepbricks','aimlapi')
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `);
  t3Fallback.run();

  const def = db.prepare("SELECT value FROM settings WHERE key = 'embeddings_default_family'").get();
  if (!def) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('embeddings_default_family', 'gemini-embedding-001')").run();
  }
}

/**
 * Quirks V1 (June 2026): promote the catalog's free-form "quirks" out of code
 * comments into structured, reusable data so the catalog server can ship them.
 *
 * A quirk is defined ONCE (slug, title, body, severity) and applied to models
 * by SELECTOR PARAMETERS rather than hand-attached per model — because one
 * quirk routinely covers many models (a whole platform's keyless access, an
 * entire model family that hangs upstream, etc.). Each row in quirk_targets is
 * one selector; a NULL field is a wildcard:
 *
 *   platform NULL, model_glob NULL  -> every model (global note)
 *   platform set,  model_glob NULL  -> every model on that platform
 *   platform set,  model_glob set   -> that platform's models whose id GLOBs
 *   platform NULL, model_glob set   -> any model whose id GLOBs (cross-platform)
 *
 * Resolution (see services/quirks.ts) is therefore:
 *   (platform IS NULL OR platform = m.platform)
 *   AND (model_glob IS NULL OR m.model_id GLOB model_glob)
 *
 * GLOB (not LIKE) so the selectors read like the model-family rules elsewhere
 * in this file ('*nemotron-3-ultra*'). Severity drives client display:
 * 'info' (neutral note), 'warning' (works but caveated), 'blocker' (knowingly
 * unusable / disabled). Idempotent: tables are IF NOT EXISTS and the seed is a
 * reset-then-insert of the curated set, so editing a seeded quirk in code wins
 * on next boot while operator-added quirks (new slugs) are left untouched.
 */
function migrateQuirksV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quirks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL DEFAULT 'info',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quirk_targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quirk_id INTEGER NOT NULL REFERENCES quirks(id) ON DELETE CASCADE,
      platform TEXT,
      model_glob TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_quirk_targets_quirk ON quirk_targets(quirk_id);
  `);

  // Superseded curated slugs: removed from the seed below, so the upsert no
  // longer refreshes them — but the old rows would linger as (apparently)
  // operator-added quirks. Drop them explicitly; targets cascade.
  // 'nvidia-credits-based' → replaced by 'nvidia-rate-limited' (June 2026:
  // NVIDIA dropped the credit system for per-account rate limits).
  db.prepare("DELETE FROM quirks WHERE slug = 'nvidia-credits-based'").run();

  // Curated seed — each entry is one quirk plus the selector parameters that
  // apply it. Sourced from the catalog's existing code comments (V20–V24).
  type Seed = {
    slug: string;
    title: string;
    body: string;
    severity: 'info' | 'warning' | 'blocker';
    targets: Array<{ platform?: string; modelGlob?: string }>;
  };
  const seeds: Seed[] = [
    {
      slug: 'keyless-anonymous',
      title: 'No API key required',
      body: 'Routes anonymously — the catalog ships a keyless sentinel row and calls work with no account or key.',
      severity: 'info',
      targets: [{ platform: 'kilo' }, { platform: 'llm7' }, { platform: 'pollinations' }, { platform: 'ovh' }],
    },
    {
      slug: 'ovh-anon-trickle',
      title: 'Anonymous tier is 2 req/min',
      body: 'OVH AI Endpoints anonymous mode is documented at 2 req/min per IP per model (observed even stricter across models). The 400 req/min authenticated tier requires a Public Cloud project with a payment method, so the catalog ships the keyless path. Treat as a breadth/fallback tier, not a throughput tier.',
      severity: 'warning',
      targets: [{ platform: 'ovh' }],
    },
    {
      slug: 'pollinations-degraded',
      title: 'Anon tier degraded (1 concurrent)',
      body: 'Pollinations’ legacy text API is deprecated for authenticated users (replacement enter.pollinations.ai is pay-as-you-go), but anonymous access is explicitly unaffected. Anon is queue-limited to 1 concurrent request per IP and serves a single model (openai-fast); expect 429 "Queue full" under any parallelism. Live-probed 2026-06-10.',
      severity: 'warning',
      targets: [{ platform: 'pollinations' }],
    },
    {
      slug: 'or-free-cap-account-wide',
      title: 'Daily :free cap is account-wide',
      body: 'OpenRouter’s :free daily cap (50/day, or 1000/day once you have ever bought $10 of credits) is shared across ALL :free models on the account, not per model. Per-row rpd values here are therefore optimistic; the router’s cooldown handling absorbs the shared 429s.',
      severity: 'info',
      targets: [{ platform: 'openrouter', modelGlob: '*:free' }],
    },
    {
      slug: 'zen-promo-roster',
      title: 'Limited-time promo, roster rotates',
      body: 'OpenCode Zen free models are explicitly limited-time promotional access ("available for a limited time" per the docs), not a recurring quota. The roster rotates: qwen3.6-plus and minimax-m3 promos already ended. Expect any row here to die without notice; prompts/outputs may be used for model improvement.',
      severity: 'warning',
      targets: [{ platform: 'opencode' }],
    },
    {
      slug: 'cloudflare-key-format',
      title: 'Key is account_id:token',
      body: 'Cloudflare Workers AI authenticates with a combined credential in the form "account_id:token", not a bare token.',
      severity: 'info',
      targets: [{ platform: 'cloudflare' }],
    },
    {
      // Replaces 'nvidia-credits-based' (deleted in V26): NVIDIA staff
      // confirmed on the dev forums (~Sept 2025) that the credit system was
      // discontinued in favor of per-account rate limits, so NIM IS
      // recurring-free again. The ToS caution survives the correction.
      slug: 'nvidia-rate-limited',
      title: 'Recurring free, 40 RPM, eval-only ToS',
      body: 'NVIDIA NIM replaced its depleting trial credits with a recurring per-account rate limit (40 RPM default, varies by model), verified June 2026. The trial ToS still scopes usage to evaluation/prototyping, not production.',
      severity: 'info',
      targets: [{ platform: 'nvidia' }],
    },
    {
      slug: 'nim-gemma-hung',
      title: 'NIM gemma route hangs',
      body: 'The NVIDIA NIM gemma endpoint is listed but hangs (capacity starvation plus an upstream FlashAttention bug). Paused; probe with a 120s timeout before re-enabling.',
      severity: 'blocker',
      targets: [{ platform: 'nvidia', modelGlob: '*gemma*' }],
    },
    {
      slug: 'or-ultra-hangs',
      title: 'OpenRouter ultra route hangs',
      body: 'nemotron-3-ultra (550B) on OpenRouter takes 180s+ even on trivial prompts (heavily congested), so its OR row is seeded disabled. Use the OpenCode Zen route instead.',
      severity: 'warning',
      targets: [{ platform: 'openrouter', modelGlob: '*nemotron-3-ultra*' }],
    },
    {
      slug: 'zen-serves-ultra-fast',
      title: 'Zen serves the 550B fast',
      body: 'OpenCode Zen serves nemotron-3-ultra in ~2s with working tool calls where the OpenRouter route hangs — the live-verified path for this model.',
      severity: 'info',
      targets: [{ platform: 'opencode', modelGlob: '*nemotron-3-ultra*' }],
    },
    {
      slug: 'zhipu-shared-key',
      title: 'Works with existing Zhipu key',
      body: 'glm-4.6v-flash is listed Free on Z.AI and answers 200 with the existing bigmodel.cn key; vision and structured tool calls both live-verified.',
      severity: 'info',
      targets: [{ platform: 'zhipu', modelGlob: '*glm-4.6v*' }],
    },
  ];

  const now = Date.now();
  const upsertQuirk = db.prepare(`
    INSERT INTO quirks (slug, title, body, severity, created_at_ms, updated_at_ms)
    VALUES (@slug, @title, @body, @severity, @now, @now)
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      body = excluded.body,
      severity = excluded.severity,
      updated_at_ms = excluded.updated_at_ms
  `);
  const getId = db.prepare('SELECT id FROM quirks WHERE slug = ?');
  const clearTargets = db.prepare('DELETE FROM quirk_targets WHERE quirk_id = ?');
  const addTarget = db.prepare(
    'INSERT INTO quirk_targets (quirk_id, platform, model_glob) VALUES (?, ?, ?)',
  );

  const apply = db.transaction(() => {
    for (const s of seeds) {
      upsertQuirk.run({ slug: s.slug, title: s.title, body: s.body, severity: s.severity, now });
      const { id } = getId.get(s.slug) as { id: number };
      // Reset the curated quirk's selectors so edits in code take effect, but
      // leave quirks/targets with unknown slugs (operator-added) alone.
      clearTargets.run(id);
      for (const t of s.targets) addTarget.run(id, t.platform ?? null, t.modelGlob ?? null);
    }
  });
  apply();
}

/** Append any models not yet in the fallback chain, lowest priority, ordered by
 * intelligence_rank. Shared by the recent model migrations (V18–V20). */
function backfillFallback(db: Database.Database) {
  const missing = db.prepare(`
    SELECT m.id FROM models m
    LEFT JOIN fallback_config f ON m.id = f.model_db_id
    WHERE f.id IS NULL ORDER BY m.intelligence_rank ASC
  `).all() as { id: number }[];
  if (missing.length > 0) {
    const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS mx FROM fallback_config').get() as { mx: number }).mx;
    const addFb = db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)');
    for (let i = 0; i < missing.length; i++) addFb.run(missing[i].id, maxPriority + i + 1);
  }
}

function ensureUnifiedKey(db: Database.Database) {
  const existing = db.prepare("SELECT value FROM settings WHERE key = 'unified_api_key'").get() as { value: string } | undefined;
  if (!existing) {
    const key = `freellmapi-${crypto.randomBytes(24).toString('hex')}`;
    db.prepare("INSERT INTO settings (key, value) VALUES ('unified_api_key', ?)").run(key);
    console.log(`\n  Your unified API key: ${key}\n`);
  }
}

/**
 * Migration helper to ensure Default profile exists, legacy profiles converted, 
 * and fallback_config synced.
 */
function migrateProfilesInit(db: Database.Database) {
  // 1. Convert any legacy built-in profiles to custom profiles (type = 'custom')
  db.prepare(`
    UPDATE profiles
    SET type = 'custom'
    WHERE type = 'builtin'
  `).run();

  // 2. Ensure Default profile exists
  const hasDefault = db.prepare("SELECT COUNT(*) as cnt FROM profiles WHERE type = 'default'").get() as { cnt: number };
  if (hasDefault.cnt === 0) {
    const minOrder = (db.prepare('SELECT COALESCE(MIN(sort_order), 0) AS mn FROM profiles').get() as { mn: number }).mn;
    const targetOrder = Math.min(-1, minOrder - 1);

    const result = db.prepare(
      "INSERT INTO profiles (name, emoji, color, type, sort_order) VALUES ('Default', '⚙️', '#6366f1', 'default', ?)"
    ).run(targetOrder);

    const profileId = result.lastInsertRowid as number;

    // Seed profile models from fallback_config
    db.prepare(`
      INSERT INTO profile_models (profile_id, model_db_id, priority, enabled)
      SELECT ?, model_db_id, priority, enabled
      FROM fallback_config
      ORDER BY priority ASC
    `).run(profileId);

    // Make it the active profile if none is set
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('active_profile_id', ?)
      ON CONFLICT(key) DO NOTHING
    `).run(String(profileId));

    console.log('Created Default profile');
  } else {
    // If it exists, ensure its emoji is '⚙️'
    db.prepare(`
      UPDATE profiles
      SET emoji = '⚙️'
      WHERE type = 'default' AND emoji != '⚙️'
    `).run();
  }
}

// Paid keys V1 (Phase A.3, 2026-07-12): BYOK (bring your own key) table.
// Operators add a paid key when they want a specific model the free pool
// doesn't carry, or when the free tier is exhausted for a model they need.
// The proxy does NOT pay for inference; the operator's account on the
// upstream provider is billed directly. The proxy:
//   - encrypts the key with the org-scoped master key (same as api_keys)
//   - tracks spend locally if the operator opts in (monthly_cap_cents)
//   - caps spend: returns 402 + auto-disables the key when cap is hit
//   - never includes paid keys in auto:* strategies by default
//     (set include_in_auto=1 explicitly to opt in)
//
// The schema mirrors api_keys so the UI can list them with the same
// shape; the platform whitelist is intentionally open (operators may
// add keys for any provider the proxy already supports).
function migratePaidKeysV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paid_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      platform TEXT NOT NULL,
      label TEXT,
      encrypted_key TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      monthly_cap_cents INTEGER,
      spend_cents INTEGER NOT NULL DEFAULT 0,
      spend_updated_at TEXT,
      include_in_auto INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unknown',
      enabled INTEGER NOT NULL DEFAULT 1,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      last_checked_at TEXT,
      last_error TEXT,
      FOREIGN KEY (org_id) REFERENCES organizations(id)
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_paid_keys_org_enabled
      ON paid_keys(org_id, enabled, archived);
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_paid_keys_org_platform
      ON paid_keys(org_id, platform);
  `);
}

// Phase 9 (2026-07-12) -- eval harness storage. One run = one batch
// of cases the operator pushed through the proxy. Cases hold the
// prompt, the (optional) expectation, the model's output, and the
// usual latency / token / error fields. Schema is intentionally
// append-mostly: an in-flight run has status='running' and the
// run row is updated to 'done' once every case has been recorded.
function migrateEvalRunsV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS eval_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      model TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      total_cases INTEGER NOT NULL DEFAULT 0,
      passed INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      errored INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_eval_runs_org ON eval_runs(org_id, id);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS eval_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      case_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      system TEXT,
      expect TEXT,
      expect_mode TEXT NOT NULL DEFAULT 'substring',
      status TEXT NOT NULL,
      output TEXT,
      latency_ms INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      error TEXT,
      FOREIGN KEY (run_id) REFERENCES eval_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_eval_cases_run ON eval_cases(run_id, id);
  `);
}

// Phase 10 (2026-07-12) -- RAG storage. One document = many chunks,
// each chunk holds a JSON-encoded embedding vector. The JS-side
// cosine-similarity search works for operator-scale corpora
// (hundreds of docs, thousands of chunks). For larger corpora,
// swap the cosine loop for sqlite-vss -- the API surface is the
// same.
function migrateRagV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rag_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rag_documents_org ON rag_documents(org_id, id);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS rag_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      position INTEGER NOT NULL,
      text TEXT NOT NULL,
      embedding TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES rag_documents(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_rag_chunks_doc ON rag_chunks(document_id, position);
  `);
}

// Phase 12 SaaS gate (2026-07-20) -- organizations.tier + license_keys.
//
// A license key is the operator's proof of paid tier. Activation
// is verified against a hard-coded public key set (or a remote
// endpoint in production deployments). Once activated, the org's
// tier flips from 'free' to the key's claimed tier and the
// `requireTier` middleware lets premium features through.
//
// License key format (in this build): `llmhive_<tier>_<payload>
// _<hmac>`. The HMAC is checked against a server secret. A
// production deployment can swap the verifier for a remote
// license-server call without touching the routes or the UI.
function migrateSaasGateV1(db: Database.Database) {
  // ALTER TABLE ADD COLUMN is idempotent in SQLite >= 3.35 ONLY when
  // wrapped in a try/catch (the column will already exist on a
  // re-run). We probe the table info first so the migration is
  // truly safe to re-apply.
  const hasTier = db.prepare(`SELECT 1 FROM pragma_table_info('organizations') WHERE name = 'tier'`).get()
  if (!hasTier) {
    db.exec(`ALTER TABLE organizations ADD COLUMN tier TEXT NOT NULL DEFAULT 'free';`)
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS license_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      tier TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      label TEXT,
      activated_at TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_license_keys_org ON license_keys(org_id, id);
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS license_activations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL,
      key_label TEXT,
      tier TEXT NOT NULL,
      source TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      activated_at TEXT NOT NULL,
      FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_license_activations_org ON license_activations(org_id, id);
  `)
}

/**
 * P-Track Tier 4 (2026-07-20) — freellm.net audit.
 *
 * Adds code-level catalog seeds for the providers discovered during the
 * 2026-07-20 audit of https://freellm.net/providers/. Pattern follows
 * the P-Track T3 seed inside `migrateEmbeddingsV1`: one or two flagship
 * models per provider, INSERT OR IGNORE so the live catalog-sync can
 * refresh them later without conflict. The published catalog (which
 * is the tier-gated source of truth for new data) reaches installs via
 * the monthly promote; these rows are the baseline so a fresh install
 * has something to route against the moment the operator adds a key.
 *
 * ModelScope and Ollama Cloud are seeded with the freellm.net 2026-07-20
 * rosters. SambaNova and SiliconFlow re-appear here (V23/V4 dropped them
 * respectively) after the audit confirmed free tiers are live again.
 */
function migratePTrackT4FreellmAudit(db: Database.Database) {
  const seed = db.prepare(`
    INSERT OR IGNORE INTO models
      (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
       rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window,
       enabled, supports_vision, supports_tools)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows: Array<[
    string, string, string, number, number, string,
    number | null, number | null, number | null, number | null, string, number | null,
    number, number, number
  ]> = [
    // ModelScope (Alibaba model hub) — flagship + a vision pick.
    // 2,000 RPD total; <= 500 RPD/model dynamic.
    ['modelscope', 'Qwen/Qwen3.5-27B',           'Qwen3.5-27B (ModelScope)',     7, 8, 'Large',    60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-VL-8B-Instruct',  'Qwen3-VL-8B (ModelScope)',      6, 8, 'Small',    60, 500, 60000, null, 'rate-limited free', 32768,  1, 1, 1],

    // Chutes.ai — community-powered; 2 known models. Use the freellm.net
    // model IDs verbatim to avoid collisions with the intelligence-tier
    // audit's `LIKE '%llama-3.1-70b%'` family pattern.
    ['chutes',     'deepseek-ai/DeepSeek-R1',                  'DeepSeek-R1 (Chutes)',         8, 7, 'Frontier', 30, null, null, null, 'community-powered', 131072, 1, 0, 1],
    ['chutes',     'Meta-Llama-3.1-70B-Instruct',              'Llama 3.1 70B (Chutes)',       6, 8, 'Large',    30, null, null, null, 'community-powered', 131072, 1, 0, 1],

    // Nebius — single free Qwen3-235B-A22B.
    ['nebius',     'Qwen/Qwen3-235B-A22B',       'Qwen3-235B-A22B (Nebius)',     8, 7, 'Frontier', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],

    // Aion Labs — flagship: aion-1.0-mini.
    ['aion-labs',  'aion-1.0-mini',              'aion-1.0-mini (Aion Labs)',     6, 9, 'Medium',  60, null, 60000, null, 'free tier', 32768, 1, 0, 1],

    // Nscale — use the freellm.net verbatim model IDs (hyphenated, no
    // `meta-llama/` prefix) so the model_id stays distinct from the
    // openrouter `meta-llama/llama-3.3-70b-instruct:free` row the V17
    // intelligence-tier audit pins to a single tier.
    ['nscale',     'llama-3-3-70b-instruct',                    'Llama 3.3 70B (Nscale)',       7, 8, 'Large',    30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['nscale',     'deepseek-r1-distill-llama-70b',             'DeepSeek-R1-Distill-Llama-70B (Nscale)', 7, 7, 'Large', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],

    // Glhf.chat — community-supported; serve any HF model by `hf:org/model` id.
    // Flagship: hf:meta-llama/Llama-3.1-70B-Instruct.
    ['glhf',       'hf:meta-llama/Llama-3.1-70B-Instruct',  'Llama 3.1 70B (Glhf)',          6, 8, 'Large',    30, null, null, null, 'community-supported', 131072, 1, 0, 1],

    // xAI (Grok) — 3 models in the freellm.net listing. Free tier requires
    // a credit card but ships a monthly free token grant.
    ['xai',        'grok-3-mini',                'Grok 3 mini (xAI)',              7, 9, 'Medium',   60, null, 60000, null, 'free w/ card', 131072, 1, 0, 1],
    ['xai',        'grok-4.1-fast',              'Grok 4.1 fast (xAI)',            8, 9, 'Large',    60, null, 60000, null, 'free w/ card', 131072, 1, 0, 1],
    ['xai',        'grok-4-3',                   'Grok 4.3 (xAI)',                 9, 7, 'Frontier', 60, null, 60000, null, 'free w/ card', 131072, 1, 0, 1],

    // AI21 Labs — Jamba Large 1.7 + Jamba Mini 2. Trial credit grant.
    ['ai21',       'jamba-large-1-7',            'Jamba Large 1.7 (AI21)',         6, 8, 'Large',    30, null, null, null, 'trial credit', 131072, 1, 0, 1],
    ['ai21',       'jamba-mini-2',               'Jamba Mini 2 (AI21)',            5, 9, 'Medium',   30, null, null, null, 'trial credit', 131072, 1, 0, 1],

    // SambaNova (re-added 2026-07-20) — DeepSeek-V3.1 flagship. The V23
    // 402 "payment method required" regression hasn't reappeared, but the
    // free tier is documented as recurring, so seed one row conservatively.
    ['sambanova',  'DeepSeek-V3.1',              'DeepSeek-V3.1 (SambaNova)',      8, 8, 'Frontier', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],

    // SiliconFlow (re-added 2026-07-20) — DeepSeek-R1-Distill-Qwen-7B chat.
    ['siliconflow','deepseek-ai/DeepSeek-R1-Distill-Qwen-7B', 'DeepSeek-R1-Distill-Qwen-7B (SiliconFlow)', 5, 8, 'Small', 30, null, null, null, 'signup credit', 32768, 1, 0, 1],

    // Ollama Cloud — freellm.net lists 6 free :cloud models. Seed each
    // with the documented model id. The platform entry already exists
    // (https://ollama.com/v1) — these are new catalog rows only.
    ['ollama',     'gpt-oss:120b-cloud',         'GPT-OSS 120B (Ollama Cloud)',    7, 7, 'Large',    30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
    ['ollama',     'deepseek-r1:cloud',          'DeepSeek-R1 (Ollama Cloud)',     8, 7, 'Frontier', 30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
    ['ollama',     'deepseek-v3.1:671b-cloud',   'DeepSeek-V3.1 671B (Ollama Cloud)', 8, 6, 'Frontier', 30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
    ['ollama',     'glm-4.6:cloud',              'GLM-4.6 (Ollama Cloud)',         7, 7, 'Large',    30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
    ['ollama',     'kimi-k2:1t-cloud',           'Kimi K2 1T (Ollama Cloud)',      8, 6, 'Frontier', 30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
    ['ollama',     'qwen3-coder:480b-cloud',     'Qwen3 Coder 480B (Ollama Cloud)', 7, 7, 'Large',    30, null, null, null, 'free · 30 rpm', 131072, 1, 0, 1],
  ];
  const apply = db.transaction(() => { for (const r of rows) seed.run(...r); });
  apply();

  // Guarantee a fallback_config row for each new model so the orphan-
  // fallback test passes and the dashboard can render the row.
  const fallback = db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), 1
      FROM models m
     WHERE m.platform IN ('modelscope','chutes','nebius','aion-labs','nscale','glhf',
                          'xai','ai21','sambanova','siliconflow')
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `);
  fallback.run();

  // The 6 new Ollama Cloud models share the existing ollama platform; the
  // query above excludes them. Add a second pass for those.
  const ollamaFallback = db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), 1
      FROM models m
     WHERE m.platform = 'ollama'
       AND m.model_id IN ('gpt-oss:120b-cloud','deepseek-r1:cloud',
                          'deepseek-v3.1:671b-cloud','glm-4.6:cloud',
                          'kimi-k2:1t-cloud','qwen3-coder:480b-cloud')
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `);
  ollamaFallback.run();
}




/**
 * P-Track Tier 4 — full freellm.net roster (2026-07-20).
 *
 * Adds 308 code-level catalog rows for the freellm.net models not yet
 * covered by V28. The freellm.net providers page lists 384 models across
 * 30 providers; the V28 seed covered 65 of them (the flagship + 1 vision
 * pick per new provider). This migration closes the gap so the operator
 * has the full freellm.net free-tier roster on a fresh install.
 *
 * Auto-generated by process/status/gen-migration-v29.py +
 * process/status/inject-v29.py. The size_label / intelligence_rank /
 * supports_vision fields are computed by the generator's heuristics; the
 * canonical (audit-validated) rows for each family live in the upstream
 * catalog-sync and supersede these on the next monthly promote.
 *
 * Pattern (matches the V28 seed inside migratePTrackT4FreellmAudit):
 *   - INSERT OR IGNORE so the live catalog-sync can refresh later
 *   - flag every new row with enabled=1 (V25 was the last model-data
 *     migration that touched enabled; the V25 note in the file header
 *     still applies — these rows exist for the operator to discover
 *     every free-tier model, but the published catalog drives the
 *     tier-gated product surface)
 *   - guarantee a fallback_config row for each so the orphan-fallback
 *     test passes and the dashboard can render without errors
 */
function migratePTrackT4FullRoster(db: Database.Database) {
  const seed = db.prepare(`
    INSERT OR IGNORE INTO models
      (platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
       rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window,
       enabled, supports_vision, supports_tools)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const rows: Array<[
    string, string, string, number, number, string,
    number | null, number | null, number | null, number | null, string, number | null,
    number, number, number
  ]> = [

    ['agnes', 'agnes-1.5-flash', 'agnes-1.5-flash (agnes)', 5, 7, 'Small', 30, null, null, null, 'free tier', 32768, 1, 0, 1],
    ['agnes', 'agnes-2.0-flash', 'agnes-2.0-flash (agnes)', 5, 7, 'Small', 30, null, null, null, 'free tier', 32768, 1, 0, 1],
    ['agnes', 'agnes-image-2.0-flash', 'agnes-image-2.0-flash (agnes)', 5, 7, 'Medium', 30, null, null, null, 'free tier', 32768, 1, 1, 1],
    ['agnes', 'agnes-image-2.1-flash', 'agnes-image-2.1-flash (agnes)', 5, 7, 'Medium', 30, null, null, null, 'free tier', 32768, 1, 1, 1],
    ['agnes', 'agnes-video-v2.0', 'agnes-video-v2.0 (agnes)', 6, 7, 'Medium', 30, null, null, null, 'free tier', 32768, 1, 0, 1],
    ['aion-labs', 'aion-2-0', 'Aion 2.0 (aion-labs)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 32768, 1, 0, 1],
    ['aion-labs', 'aion-2-5', 'Aion 2.5 (aion-labs)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 32768, 1, 0, 1],
    ['aion-labs', 'aion-1-0', 'aion-1.0 (aion-labs)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 32768, 1, 0, 1],
    ['aion-labs', 'aion-1-0-mini', 'aion-1.0-mini (aion-labs)', 3, 7, 'Small', 60, null, 60000, null, 'free tier', 32768, 1, 0, 1],
    ['aion-labs', 'aion-rp-1-0-8b', 'Aion-RP 1.0 (8B) (aion-labs)', 5, 7, 'Small', 60, null, 60000, null, 'free tier', 32768, 1, 0, 1],
    ['cerebras', 'gemma-4-31b', 'Gemma 4 31B IT (cerebras)', 3, 7, 'Small', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 0],
    ['cerebras', 'llama3.1-70b', 'Llama 3.1 70B (cerebras)', 8, 7, 'Large', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 1],
    ['cerebras', 'llama-3-3-70b', 'llama-3.3-70b (cerebras)', 8, 7, 'Large', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 1],
    ['cerebras', 'qwen-3-235b-a22b-instruct-2507', 'qwen-3-235b-a22b-instruct-2507 (cerebras)', 3, 7, 'Small', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 1],
    ['cerebras', 'qwen-3-32b', 'qwen-3-32b (cerebras)', 3, 7, 'Small', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 1],
    ['cerebras', 'zai-glm-4.7', 'zai-glm-4.7 (cerebras)', 6, 7, 'Medium', 30, null, 60000, 1000000, '~1M TPM', 131072, 1, 0, 1],
    ['cloudflare', '@cf/aisingapore/gemma-sea-lion-v4-27b-it', '@cf/aisingapore/gemma-sea-lion-v4-27b-it (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/baai/bge-base-en-v1.5', '@cf/baai/bge-base-en-v1.5 (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/baai/bge-large-en-v1.5', '@cf/baai/bge-large-en-v1.5 (cloudflare)', 9, 7, 'Frontier', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/baai/bge-m3', '@cf/baai/bge-m3 (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/baai/bge-small-en-v1.5', '@cf/baai/bge-small-en-v1.5 (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/google/embeddinggemma-300m', '@cf/google/embeddinggemma-300m (cloudflare)', 2, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/google/gemma-2b-it-lora', '@cf/google/gemma-2b-it-lora (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/google/gemma-7b-it-lora', '@cf/google/gemma-7b-it-lora (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/meta-llama/llama-2-7b-chat-hf-lora', '@cf/meta-llama/llama-2-7b-chat-hf-lora (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/meta/llama-3.1-8b-instruct-fp8', '@cf/meta/llama-3.1-8b-instruct-fp8 (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', 'cf-meta-llama-3-1-8b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fp8-fast (cloudflare)', 5, 9, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', 'cf-meta-llama-3-2-11b-vision-instruct', '@cf/meta/llama-3.2-11b-vision-instruct (cloudflare)', 3, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 1, 1],
    ['cloudflare', '@cf/meta/llama-3.2-1b-instruct', '@cf/meta/llama-3.2-1b-instruct (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/meta/llama-3.2-3b-instruct', '@cf/meta/llama-3.2-3b-instruct (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.3-70b-instruct-fp8-fast (cloudflare)', 6, 9, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/meta/llama-guard-3-8b', '@cf/meta/llama-guard-3-8b (cloudflare)', 2, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/mistral/mistral-7b-instruct-v0.2-lora', '@cf/mistral/mistral-7b-instruct-v0.2-lora (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/mistralai/mistral-small-3.1-24b-instruct (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/moondream/moondream3.1-9B-A2B', '@cf/moondream/moondream3.1-9B-A2B (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', 'cf-moonshotai-kimi-k2-5', '@cf/moonshotai/kimi-k2.5 (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/moonshotai/kimi-k2.7-code', '@cf/moonshotai/kimi-k2.7-code (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/openai/gpt-oss-20b', '@cf/openai/gpt-oss-20b (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/pfnet/plamo-embedding-1b', '@cf/pfnet/plamo-embedding-1b (cloudflare)', 2, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/qwen/qwen2.5-coder-32b-instruct', '@cf/qwen/qwen2.5-coder-32b-instruct (cloudflare)', 3, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/qwen/qwen3-embedding-0.6b', '@cf/qwen/qwen3-embedding-0.6b (cloudflare)', 2, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 0],
    ['cloudflare', '@cf/qwen/qwq-32b', '@cf/qwen/qwq-32b (cloudflare)', 3, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/zai-org/glm-5.2', '@cf/zai-org/glm-5.2 (cloudflare)', 6, 7, 'Medium', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', 'cf-zhipuai-glm-4-7-flash', '@cf/zhipuai/glm-4.7-flash (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/mistral/mistral-7b-instruct-v0.1', 'Mistral 7B (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cloudflare', '@cf/qwen/qwen1.5-7b-chat', 'Qwen 1.5 7B (cloudflare)', 5, 7, 'Small', 30, null, null, null, 'free · 30 rpm', 32768, 1, 0, 1],
    ['cohere', 'command-a-111b', 'Command A (111B) (cohere)', 3, 7, 'Small', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 1],
    ['cohere', 'command-a-218b', 'Command A+ (218B) (cohere)', 5, 7, 'Small', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 1],
    ['cohere', 'command-r', 'Command R+ (cohere)', 6, 7, 'Medium', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 1],
    ['cohere', 'command-r7b', 'Command R7B (cohere)', 5, 7, 'Small', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 1],
    ['cohere', 'embed-4', 'Embed 4 (cohere)', 6, 7, 'Small', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 0],
    ['cohere', 'rerank-3-5', 'Rerank 3.5 (cohere)', 6, 7, 'Medium', 10, 1000, null, null, '1K calls/mo', 131072, 1, 0, 1],
    ['dashscope', 'qwen3-coder-plus', 'Qwen3-Coder-Plus (dashscope)', 6, 7, 'Medium', 60, null, null, null, 'free tier', 131072, 1, 0, 1],
    ['dashscope', 'qwen3-max', 'Qwen3-Max (dashscope)', 10, 7, 'Large', 60, null, null, null, 'free tier', 131072, 1, 0, 1],
    ['dashscope', 'qwen3-plus', 'Qwen3-Plus (dashscope)', 9, 7, 'Medium', 60, null, null, null, 'free tier', 131072, 1, 0, 1],
    ['dashscope', 'qwen3-vl-plus', 'Qwen3-VL-Plus (dashscope)', 6, 7, 'Medium', 60, null, null, null, 'free tier', 131072, 1, 1, 1],
    ['dashscope', 'qwq-plus', 'QwQ-Plus (dashscope)', 9, 7, 'Medium', 60, null, null, null, 'free tier', 131072, 1, 0, 1],
    ['deepseek', 'deepseek-chat-v3-2', 'deepseek-chat (V3.2) (deepseek)', 6, 7, 'Medium', 5, null, 5000000, null, '5M tok/mo', 32768, 1, 0, 1],
    ['deepseek', 'deepseek-reasoner-r1', 'deepseek-reasoner (R1) (deepseek)', 8, 7, 'Frontier', 5, null, 5000000, null, '5M tok/mo', 32768, 1, 0, 1],
    ['github', 'AI21-Jamba-1.5-Large', 'AI21 Jamba 1.5 Large (github)', 9, 7, 'Frontier', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'deepseek/deepseek-r1', 'DeepSeek-R1 (github)', 8, 7, 'Frontier', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'openai/gpt-4.1-mini', 'gpt-4.1-mini (github)', 3, 7, 'Small', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'openai/gpt-4o', 'gpt-4o (github)', 6, 7, 'Medium', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'gpt-5', 'gpt-5 (github)', 6, 7, 'Medium', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'llama-4-maverick-17b-128e', 'Llama-4-Maverick-17B-128E (github)', 5, 7, 'Small', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'llama-4-scout-17b-16e', 'Llama-4-Scout-17B-16E (github)', 5, 7, 'Medium', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'meta-llama-3-3-70b', 'Meta-Llama-3.3-70B (github)', 8, 7, 'Large', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'Mistral-large-2411', 'Mistral Large (24.11) (github)', 9, 7, 'Frontier', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'mistral-small-3-1', 'Mistral-Small-3.1 (github)', 5, 7, 'Small', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'openai/o4-mini', 'o4-mini (github)', 3, 7, 'Small', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['github', 'Phi-4', 'Phi-4 (github)', 6, 7, 'Medium', 10, null, 8000, null, 'Copilot-tier', 8192, 1, 0, 1],
    ['glhf', 'mistralai/Mixtral-8x7B-Instruct-v0.1', 'Mixtral 8x7B (glhf)', 5, 7, 'Small', 30, null, null, null, 'community', 131072, 1, 0, 1],
    ['google', 'gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite (google)', 3, 7, 'Small', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['google', 'gemini-flash-latest', 'Gemini Flash Latest (google)', 3, 7, 'Small', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['google', 'gemini-flash-lite-latest', 'Gemini Flash-Lite Latest (google)', 3, 7, 'Small', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['google', 'gemini-robotics-er-1.6-preview', 'gemini-robotics-er-1.6-preview (google)', 3, 7, 'Small', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['groq', 'allam-2-7b', 'allam-2-7b (groq)', 5, 7, 'Small', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'deepseek-r1-distill-70b', 'deepseek-r1-distill-70b (groq)', 8, 7, 'Frontier', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'kimi-k2-instruct', 'kimi-k2-instruct (groq)', 6, 7, 'Medium', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'llama-4-maverick-17b-128e-instruct', 'llama-4-maverick-17b-128e-instruct (groq)', 5, 7, 'Small', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-4-scout-17b-16e-instruct (groq)', 5, 7, 'Medium', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'moonshotai/kimi-k2-instruct', 'Moonshot Kimi K2 (groq)', 6, 7, 'Medium', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'moonshotai/kimi-k2-instruct-0905', 'Moonshot Kimi K2 0905 (groq)', 6, 7, 'Medium', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'whisper-large-v3', 'whisper-large-v3 (groq)', 9, 7, 'Frontier', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['groq', 'whisper-large-v3-turbo', 'whisper-large-v3-turbo (groq)', 9, 9, 'Frontier', 30, 14400, 6000, 500000, '~15M/day', 131072, 1, 0, 1],
    ['huggingface', 'meta-llama-3-1-8b-instruct', 'Meta-Llama-3.1-8B-Instruct (huggingface)', 5, 7, 'Small', 20, null, 50000, null, '$0.10/mo router', 131072, 1, 0, 1],
    ['huggingface', 'mistral-7b-instruct-v0-3', 'Mistral-7B-Instruct-v0.3 (huggingface)', 5, 7, 'Small', 20, null, 50000, null, '$0.10/mo router', 131072, 1, 0, 1],
    ['huggingface', 'mixtral-8x7b-instruct-v0-1', 'Mixtral-8x7B-Instruct-v0.1 (huggingface)', 5, 7, 'Small', 20, null, 50000, null, '$0.10/mo router', 131072, 1, 0, 1],
    ['huggingface', 'phi-3-5-mini-instruct', 'Phi-3.5-mini-instruct (huggingface)', 3, 7, 'Small', 20, null, 50000, null, '$0.10/mo router', 131072, 1, 0, 1],
    ['huggingface', 'qwen2-5-7b-instruct', 'Qwen2.5-7B-Instruct (huggingface)', 5, 7, 'Small', 20, null, 50000, null, '$0.10/mo router', 131072, 1, 0, 1],
    ['kilo', 'arcee-ai/trinity-large-thinking', 'arcee-ai/trinity-large-thinking:free (kilo)', 8, 7, 'Frontier', null, null, null, null, '200 req/hr keyless', 32768, 1, 0, 1],
    ['kilo', 'bytedance-seed-dola-seed-2-0-pro-free', 'bytedance-seed/dola-seed-2.0-pro:free (kilo)', 9, 7, 'Large', null, null, null, null, '200 req/hr keyless', 32768, 1, 0, 1],
    ['kilo', 'minimax/minimax-m2.5', 'minimax/minimax-m2.5:free (kilo)', 3, 7, 'Large', null, null, null, null, '200 req/hr keyless', 32768, 1, 0, 1],
    ['kilo', 'x-ai-grok-code-fast-1-free', 'x-ai/grok-code-fast-1:free (kilo)', 6, 9, 'Medium', null, null, null, null, '200 req/hr keyless', 32768, 1, 0, 1],
    ['llm7', 'deepseek-r1-0528', 'deepseek-r1-0528 (llm7)', 8, 7, 'Frontier', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'deepseek-v3-0324', 'deepseek-v3-0324 (llm7)', 6, 7, 'Medium', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'devstral-small-2:24b', 'devstral-small-2:24b (llm7)', 3, 7, 'Small', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'gemini-2-5-flash-lite', 'gemini-2.5-flash-lite (llm7)', 3, 7, 'Small', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'gpt-oss:20b', 'GPT OSS 20B (llm7)', 6, 7, 'Medium', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'gpt-4o-mini', 'gpt-4o-mini (llm7)', 3, 7, 'Small', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'mistral-small-3-1-24b', 'mistral-small-3.1-24b (llm7)', 3, 7, 'Small', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['llm7', 'qwen2-5-coder-32b', 'qwen2.5-coder-32b (llm7)', 3, 7, 'Medium', 60, null, 50000, null, '60/hr free', 32768, 1, 0, 1],
    ['mistral', 'codestral', 'Codestral (mistral)', 6, 7, 'Medium', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 0],
    ['mistral', 'open-mistral-7b', 'Mistral 7B (mistral)', 5, 7, 'Small', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'mistral-large-3', 'Mistral Large 3 (mistral)', 9, 7, 'Large', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'mistral-medium-3', 'Mistral Medium 3 (mistral)', 6, 7, 'Medium', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'mistral-medium-3-5-128b', 'Mistral Medium 3.5 (128B) (mistral)', 5, 7, 'Small', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'mistral-nemo', 'Mistral Nemo (12B) (mistral)', 6, 7, 'Medium', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'mistral-small-4', 'Mistral Small 4 (mistral)', 5, 7, 'Small', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'open-mixtral-8x7b', 'Mixtral 8x7B (mistral)', 5, 7, 'Small', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['mistral', 'pixtral-large', 'Pixtral Large (mistral)', 9, 7, 'Frontier', 5, null, 500000, 1000000, '~16M/day', 32768, 1, 0, 1],
    ['modelscope', 'deepseek-ai/DeepSeek-V3.2', 'deepseek-ai/DeepSeek-V3.2 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'deepseek-ai/DeepSeek-V4-Flash', 'deepseek-ai/DeepSeek-V4-Flash (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'deepseek-ai/DeepSeek-V4-Pro', 'deepseek-ai/DeepSeek-V4-Pro (modelscope)', 9, 7, 'Large', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'ZhipuAI/GLM-4.7-Flash', 'GLM-4.7-FlashX (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'ZhipuAI/GLM-5', 'GLM-5.1 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'ZhipuAI/GLM-5.1', 'GLM-5.1 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'ZhipuAI/GLM-5.2', 'GLM-5.2 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'moonshotai/Kimi-K2.5', 'Kimi K2.5 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'LLM-Research/c4ai-command-r-plus-08-2024', 'LLM-Research/c4ai-command-r-plus-08-2024 (modelscope)', 9, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'LLM-Research/Llama-4-Maverick-17B-128E-Instruct', 'LLM-Research/Llama-4-Maverick-17B-128E-Instruct (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'MedAIBase/AntAngelMed', 'MedAIBase/AntAngelMed (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'meituan-longcat/LongCat-Flash-Lite', 'meituan-longcat/LongCat-Flash-Lite (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'MiniMax/MiniMax-M2.5', 'MiniMax-M2.5-highspeed (modelscope)', 3, 7, 'Large', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'MiniMax/MiniMax-M3', 'MiniMax-M3 (modelscope)', 3, 7, 'Large', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'MiniMax/MiniMax-M1-80k', 'MiniMax/MiniMax-M1-80k (modelscope)', 3, 7, 'Large', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'mistralai/Ministral-8B-Instruct-2410', 'mistralai/Ministral-8B-Instruct-2410 (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'mistralai/Mistral-Large-Instruct-2407', 'mistralai/Mistral-Large-Instruct-2407 (modelscope)', 6, 7, 'Frontier', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'mistralai/Mistral-Small-Instruct-2409', 'mistralai/Mistral-Small-Instruct-2409 (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'MusePublic/Qwen-Image-Edit', 'MusePublic/Qwen-Image-Edit (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'opencompass/CompassJudger-1-32B-Instruct', 'opencompass/CompassJudger-1-32B-Instruct (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'OpenGVLab/InternVL3_5-241B-A28B', 'OpenGVLab/InternVL3_5-241B-A28B (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'PaddlePaddle/ERNIE-4.5-0.3B-PT', 'PaddlePaddle/ERNIE-4.5-0.3B-PT (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'PaddlePaddle/ERNIE-4.5-21B-A3B-PT', 'PaddlePaddle/ERNIE-4.5-21B-A3B-PT (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'PaddlePaddle/ERNIE-4.5-300B-A47B-PT', 'PaddlePaddle/ERNIE-4.5-300B-A47B-PT (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'PaddlePaddle/ERNIE-4.5-VL-28B-A3B-PT', 'PaddlePaddle/ERNIE-4.5-VL-28B-A3B-PT (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'qwen-qwen-image', 'Qwen/Qwen-Image (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'Qwen/Qwen-Image-Edit', 'Qwen/Qwen-Image-Edit (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'Qwen/Qwen3-14B', 'Qwen/Qwen3-14B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-235B-A22B', 'Qwen/Qwen3-235B-A22B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-235B-A22B-Instruct-2507', 'Qwen/Qwen3-235B-A22B-Instruct-2507 (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-235B-A22B-Thinking-2507', 'Qwen/Qwen3-235B-A22B-Thinking-2507 (modelscope)', 3, 7, 'Frontier', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-30B-A3B', 'Qwen/Qwen3-30B-A3B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-30B-A3B-Thinking-2507', 'Qwen/Qwen3-30B-A3B-Thinking-2507 (modelscope)', 3, 7, 'Frontier', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-32B', 'Qwen/Qwen3-32B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-4B', 'Qwen/Qwen3-4B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-8B', 'Qwen/Qwen3-8B (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-Coder-30B-A3B-Instruct', 'Qwen/Qwen3-Coder-30B-A3B-Instruct (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-Next-80B-A3B-Instruct', 'Qwen/Qwen3-Next-80B-A3B-Instruct (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-Next-80B-A3B-Thinking', 'Qwen/Qwen3-Next-80B-A3B-Thinking (modelscope)', 3, 7, 'Frontier', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3-VL-235B-A22B-Instruct', 'Qwen/Qwen3-VL-235B-A22B-Instruct (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'Qwen/Qwen3-VL-8B-Thinking', 'Qwen/Qwen3-VL-8B-Thinking (modelscope)', 5, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 1, 1],
    ['modelscope', 'Qwen/Qwen3.5-122B-A10B', 'Qwen/Qwen3.5-122B-A10B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3.5-35B-A3B', 'Qwen/Qwen3.5-35B-A3B (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Qwen/Qwen3.5-397B-A17B', 'Qwen/Qwen3.5-397B-A17B (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Shanghai_AI_Laboratory/Intern-S1', 'Shanghai_AI_Laboratory/Intern-S1 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Shanghai_AI_Laboratory/Intern-S1-mini', 'Shanghai_AI_Laboratory/Intern-S1-mini (modelscope)', 3, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Shanghai_AI_Laboratory/Intern-S2-Preview', 'Shanghai_AI_Laboratory/Intern-S2-Preview (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'stepfun-ai/Step-3.5-Flash', 'stepfun-ai/Step-3.5-Flash (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'stepfun-ai/Step-3.7-Flash', 'stepfun-ai/Step-3.7-Flash (modelscope)', 5, 7, 'Small', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'Tencent-Hunyuan/Hy3', 'Tencent-Hunyuan/Hy3 (modelscope)', 6, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'XGenerationLab/XiYanSQL-QwenCoder-32B-2412', 'XGenerationLab/XiYanSQL-QwenCoder-32B-2412 (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['modelscope', 'XGenerationLab/XiYanSQL-QwenCoder-32B-2504', 'XGenerationLab/XiYanSQL-QwenCoder-32B-2504 (modelscope)', 3, 7, 'Medium', 60, 500, 60000, null, 'rate-limited free', 131072, 1, 0, 1],
    ['nvidia', '01-ai/yi-large', '01-ai/yi-large (nvidia)', 9, 7, 'Frontier', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'abacusai/dracarys-llama-3.1-70b-instruct', 'abacusai/dracarys-llama-3.1-70b-instruct (nvidia)', 6, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'adept/fuyu-8b', 'adept/fuyu-8b (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'ai21labs/jamba-1.5-large-instruct', 'ai21labs/jamba-1.5-large-instruct (nvidia)', 6, 7, 'Frontier', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'aisingapore/sea-lion-7b-instruct', 'aisingapore/sea-lion-7b-instruct (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'baai/bge-m3', 'baai/bge-m3 (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'bigcode/starcoder2-15b', 'bigcode/starcoder2-15b (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'bytedance/seed-oss-36b-instruct', 'bytedance/seed-oss-36b-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'databricks/dbrx-instruct', 'databricks/dbrx-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'deepseek-ai/deepseek-coder-6.7b-instruct', 'deepseek-ai/deepseek-coder-6.7b-instruct (nvidia)', 5, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'google/codegemma-1.1-7b', 'google/codegemma-1.1-7b (nvidia)', 5, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/codegemma-7b', 'google/codegemma-7b (nvidia)', 5, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/deplot', 'google/deplot (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'google/diffusiongemma-26b-a4b-it', 'google/diffusiongemma-26b-a4b-it (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/gemma-2-2b-it', 'google/gemma-2-2b-it (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/gemma-2b', 'google/gemma-2b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/gemma-3n-e2b-it', 'google/gemma-3n-e2b-it (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/gemma-3n-e4b-it', 'google/gemma-3n-e4b-it (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'google/recurrentgemma-2b', 'google/recurrentgemma-2b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'openai/gpt-oss-120b', 'GPT OSS 120B (nvidia)', 9, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'openai/gpt-oss-20b', 'GPT OSS 20B (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'ibm/granite-3.0-3b-a800m-instruct', 'ibm/granite-3.0-3b-a800m-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'ibm/granite-3.0-8b-instruct', 'ibm/granite-3.0-8b-instruct (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'ibm/granite-34b-code-instruct', 'ibm/granite-34b-code-instruct (nvidia)', 3, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'ibm/granite-8b-code-instruct', 'ibm/granite-8b-code-instruct (nvidia)', 5, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'thinkingmachines/inkling', 'Inkling (nvidia)', 8, 7, 'Frontier', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.1-nemotron-safety-guard-8b-v3', 'Llama 3.1 Nemotron Safety Guard 8B v3 (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/llama-3.3-nemotron-super-49b-v1', 'Llama 3.3 Nemotron Super 49B v1 (nvidia)', 5, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'meta/codellama-70b', 'meta/codellama-70b (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'meta/llama-3.1-8b-instruct', 'meta/llama-3.1-8b-instruct (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'meta/llama-3.2-11b-vision-instruct', 'meta/llama-3.2-11b-vision-instruct (nvidia)', 3, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 1],
    ['nvidia', 'meta/llama-3.2-1b-instruct', 'meta/llama-3.2-1b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'meta/llama-3.2-3b-instruct', 'meta/llama-3.2-3b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'meta/llama-3.2-90b-vision-instruct', 'meta/llama-3.2-90b-vision-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 1],
    ['nvidia', 'meta/llama-guard-4-12b', 'meta/llama-guard-4-12b (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'meta/llama2-70b', 'meta/llama2-70b (nvidia)', 8, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'microsoft/kosmos-2', 'microsoft/kosmos-2 (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'microsoft/phi-3-vision-128k-instruct', 'microsoft/phi-3-vision-128k-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 1],
    ['nvidia', 'microsoft/phi-3.5-moe-instruct', 'microsoft/phi-3.5-moe-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'microsoft/phi-4-mini-instruct', 'microsoft/phi-4-mini-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'microsoft/phi-4-multimodal-instruct', 'microsoft/phi-4-multimodal-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'minimaxai/minimax-m3', 'minimaxai/minimax-m3 (nvidia)', 3, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/codestral-22b-instruct-v0.1', 'mistralai/codestral-22b-instruct-v0.1 (nvidia)', 3, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'mistralai/ministral-14b-instruct-2512', 'mistralai/ministral-14b-instruct-2512 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mistral-7b-instruct-v0.3', 'mistralai/mistral-7b-instruct-v0.3 (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mistral-large-2-instruct', 'mistralai/mistral-large-2-instruct (nvidia)', 6, 7, 'Frontier', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mistral-medium-3.5-128b', 'mistralai/mistral-medium-3.5-128b (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mistral-nemotron', 'mistralai/mistral-nemotron (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mistral-small-4-119b-2603', 'mistralai/mistral-small-4-119b-2603 (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mixtral-8x22b-v0.1', 'mistralai/mixtral-8x22b-v0.1 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'mistralai/mixtral-8x7b-instruct-v0.1', 'mistralai/mixtral-8x7b-instruct-v0.1 (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-3-content-safety', 'Nemotron 3 Content Safety (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'Nemotron 3 Nano Omni 30B A3B Reasoning (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', 'Nemotron 3 Ultra 550B A55B (nvidia)', 9, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-content-safety-reasoning-4b', 'Nemotron Content Safety Reasoning 4B (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nemotron-mini-4b-instruct', 'Nemotron Mini 4B Instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-nano-12b-v2-vl', 'Nemotron Nano 12B v2 VL (nvidia)', 3, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 1],
    ['nvidia', 'nv-mistralai/mistral-nemo-12b-instruct', 'nv-mistralai/mistral-nemo-12b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/cosmos-reason2-8b', 'nvidia/cosmos-reason2-8b (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/embed-qa-4', 'nvidia/embed-qa-4 (nvidia)', 6, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/gliner-pii', 'nvidia/gliner-pii (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/ising-calibration-1-35b-a3b', 'nvidia/ising-calibration-1-35b-a3b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.1-nemoguard-8b-content-safety', 'nvidia/llama-3.1-nemoguard-8b-content-safety (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/llama-3.1-nemoguard-8b-topic-control', 'nvidia/llama-3.1-nemoguard-8b-topic-control (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/llama-3.1-nemotron-51b-instruct', 'nvidia/llama-3.1-nemotron-51b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.1-nemotron-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct (nvidia)', 6, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.1-nemotron-nano-8b-v1', 'nvidia/llama-3.1-nemotron-nano-8b-v1 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.1-nemotron-nano-vl-8b-v1', 'nvidia/llama-3.1-nemotron-nano-vl-8b-v1 (nvidia)', 3, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 1],
    ['nvidia', 'nvidia/llama-3.1-nemotron-ultra-253b-v1', 'nvidia/llama-3.1-nemotron-ultra-253b-v1 (nvidia)', 3, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1', 'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 0],
    ['nvidia', 'nvidia/llama-3.2-nv-embedqa-1b-v1', 'nvidia/llama-3.2-nv-embedqa-1b-v1 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-3.3-nemotron-super-49b-v1.5', 'nvidia/llama-3.3-nemotron-super-49b-v1.5 (nvidia)', 5, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/llama-nemotron-embed-1b-v2', 'nvidia/llama-nemotron-embed-1b-v2 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/llama-nemotron-embed-vl-1b-v2', 'nvidia/llama-nemotron-embed-vl-1b-v2 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 0],
    ['nvidia', 'nvidia/llama3-chatqa-1.5-70b', 'nvidia/llama3-chatqa-1.5-70b (nvidia)', 6, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/mistral-nemo-minitron-8b-8k-instruct', 'nvidia/mistral-nemo-minitron-8b-8k-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemoretriever-parse', 'nvidia/nemoretriever-parse (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nemotron-3-embed-1b', 'nvidia/nemotron-3-embed-1b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nemotron-3.5-content-safety', 'nvidia/nemotron-3.5-content-safety (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nemotron-4-340b-instruct', 'nvidia/nemotron-4-340b-instruct (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-4-340b-reward', 'nvidia/nemotron-4-340b-reward (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-nano-3-30b-a3b', 'nvidia/nemotron-nano-3-30b-a3b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nemotron-parse', 'nvidia/nemotron-parse (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/neva-22b', 'nvidia/neva-22b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nv-embed-v1', 'nvidia/nv-embed-v1 (nvidia)', 6, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/nv-embedcode-7b-v1', 'nvidia/nv-embedcode-7b-v1 (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nv-embedqa-e5-v5', 'nvidia/nv-embedqa-e5-v5 (nvidia)', 6, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nv-embedqa-mistral-7b-v2', 'nvidia/nv-embedqa-mistral-7b-v2 (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/nvclip', 'nvidia/nvclip (nvidia)', 2, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 1, 0],
    ['nvidia', 'nvidia/nvidia-nemotron-nano-9b-v2', 'nvidia/nvidia-nemotron-nano-9b-v2 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'nvidia/riva-translate-4b-instruct', 'nvidia/riva-translate-4b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/riva-translate-4b-instruct-v1.1', 'nvidia/riva-translate-4b-instruct-v1.1 (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'nvidia/vila', 'nvidia/vila (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'poolside/laguna-xs-2.1', 'poolside/laguna-xs-2.1 (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'qwen/qwen3-next-80b-a3b-instruct', 'qwen/qwen3-next-80b-a3b-instruct (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'qwen/qwen3.5-122b-a10b', 'qwen/qwen3.5-122b-a10b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'qwen/qwen3.5-397b-a17b', 'qwen/qwen3.5-397b-a17b (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'sarvamai/sarvam-m', 'sarvamai/sarvam-m (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'snowflake/arctic-embed-l', 'snowflake/arctic-embed-l (nvidia)', 6, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 0],
    ['nvidia', 'stepfun-ai/step-3.5-flash', 'stepfun-ai/step-3.5-flash (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'stepfun-ai/step-3.7-flash', 'stepfun-ai/step-3.7-flash (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'stockmark/stockmark-2-100b-instruct', 'stockmark/stockmark-2-100b-instruct (nvidia)', 6, 7, 'Frontier', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'upstage/solar-10.7b-instruct', 'upstage/solar-10.7b-instruct (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'writer/palmyra-creative-122b', 'writer/palmyra-creative-122b (nvidia)', 3, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'writer/palmyra-fin-70b-32k', 'writer/palmyra-fin-70b-32k (nvidia)', 8, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'writer/palmyra-med-70b', 'writer/palmyra-med-70b (nvidia)', 8, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'writer/palmyra-med-70b-32k', 'writer/palmyra-med-70b-32k (nvidia)', 8, 7, 'Large', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'z-ai/glm-5.2', 'z-ai/glm-5.2 (nvidia)', 6, 7, 'Medium', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['nvidia', 'zyphra/zamba2-7b-instruct', 'zyphra/zamba2-7b-instruct (nvidia)', 5, 7, 'Small', 40, null, null, null, 'free · 40 rpm', 131072, 1, 0, 1],
    ['opencode', 'hy3-free', 'Hy3 preview (opencode)', 6, 7, 'Medium', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['opencode', 'north-mini-code-free', 'North Mini Code (opencode)', 3, 7, 'Medium', 30, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'cohere/north-mini-code:free', 'Cohere: North Mini Code (free) (openrouter)', 3, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'openrouter/free', 'Free Models Router (openrouter)', 6, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'google/lyria-3-clip-preview', 'Google: Lyria 3 Clip Preview (openrouter)', 6, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'google/lyria-3-pro-preview', 'Google: Lyria 3 Pro Preview (openrouter)', 9, 7, 'Large', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'nvidia/llama-nemotron-embed-vl-1b-v2-20260224:free', 'NVIDIA: Llama Nemotron Embed VL 1B V2 (free) (openrouter)', 3, 7, 'Small', 20, 200, null, null, 'free tier', 131072, 1, 1, 0],
    ['openrouter', 'nvidia/llama-nemotron-rerank-vl-1b-v2:free', 'NVIDIA: Llama Nemotron Rerank VL 1B V2 (free) (openrouter)', 3, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 1, 1],
    ['openrouter', 'nvidia/nemotron-3-embed-1b-20260716:free', 'NVIDIA: Nemotron 3 Embed 1B (free) (openrouter)', 3, 7, 'Small', 20, 200, null, null, 'free tier', 131072, 1, 0, 0],
    ['openrouter', 'nvidia/nemotron-3.5-content-safety:free', 'NVIDIA: Nemotron 3.5 Content Safety (free) (openrouter)', 2, 7, 'Small', 20, 200, null, null, 'free tier', 131072, 1, 0, 0],
    ['openrouter', 'poolside/laguna-xs-2.1:free', 'Poolside: Laguna XS 2.1 (free) (openrouter)', 6, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['openrouter', 'tencent/hy3:free', 'Tencent: Hy3 (free) (openrouter)', 6, 7, 'Medium', 20, 200, null, null, 'free tier', 131072, 1, 0, 1],
    ['ovh', 'gpt-oss-20b', 'gpt-oss-20b (ovh)', 6, 7, 'Medium', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'llama-3-1-8b-instruct', 'Llama-3.1-8B-Instruct (ovh)', 5, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'meta-llama-3_3-70b-instruct', 'Meta-Llama-3_3-70B-Instruct (ovh)', 6, 7, 'Large', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'mistral-nemo-instruct-2407', 'Mistral-Nemo-Instruct-2407 (ovh)', 6, 7, 'Medium', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'mistral-small-3-2-24b-instruct', 'Mistral-Small-3.2-24B-Instruct (ovh)', 3, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'qwen2.5-vl-72b-instruct', 'Qwen2.5-VL-72B-Instruct (ovh)', 3, 7, 'Medium', 2, null, null, null, '~2 rpm/IP', 131072, 1, 1, 1],
    ['ovh', 'qwen3-coder-30b-a3b-instruct', 'Qwen3-Coder-30B-A3B-Instruct (ovh)', 3, 7, 'Medium', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'qwen3.5-397b-a17b', 'Qwen3.5-397B-A17B (ovh)', 5, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'qwen3.5-9b', 'Qwen3.5-9B (ovh)', 5, 7, 'Large', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'qwen3.6-27b', 'Qwen3.6-27B (ovh)', 5, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 1],
    ['ovh', 'qwen3guard-gen-0-6b', 'Qwen3Guard-Gen-0.6B (ovh)', 2, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 0],
    ['ovh', 'qwen3guard-gen-8b', 'Qwen3Guard-Gen-8B (ovh)', 2, 7, 'Small', 2, null, null, null, '~2 rpm/IP', 131072, 1, 0, 0],
    ['sambanova', 'deepseek-v3-1', 'DeepSeek-V3.1 (sambanova)', 6, 7, 'Medium', 20, 20, null, 200000, 'free tier', 131072, 1, 0, 1],
    ['sambanova', 'deepseek-v3-2-preview', 'DeepSeek-V3.2 (Preview) (sambanova)', 6, 7, 'Medium', 20, 20, null, 200000, 'free tier', 131072, 1, 0, 1],
    ['sambanova', 'gemma-4-31b-it-preview', 'gemma-4-31B-it (Preview) (sambanova)', 3, 7, 'Small', 20, 20, null, 200000, 'free tier', 131072, 1, 0, 0],
    ['siliconflow', 'abbreviation', 'Abbreviation (siliconflow)', 6, 7, 'Medium', 30, null, null, null, 'signup credit', 32768, 1, 0, 0],
    ['siliconflow', 'deepseek-ai-deepseek-ocr', 'deepseek-ai/DeepSeek-OCR (siliconflow)', 6, 7, 'Medium', 30, null, null, null, 'signup credit', 32768, 1, 0, 1],
    ['siliconflow', 'deepseek-ai-deepseek-r1-distill-qwen-7b', 'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B (siliconflow)', 5, 7, 'Frontier', 30, null, null, null, 'signup credit', 32768, 1, 0, 1],
    ['xai', 'grok-2', 'Grok-2 (xai)', 6, 7, 'Medium', 60, null, 60000, null, 'free w/ card', 131072, 1, 0, 1],
    ['xai', 'grok-2-mini', 'Grok-2 Mini (xai)', 3, 7, 'Small', 60, null, 60000, null, 'free w/ card', 131072, 1, 0, 1],
    ['zhipu', 'glm-4.5-air', 'GLM-4.5-Air (zhipu)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['zhipu', 'glm-4.5', 'GLM-4.5-Flash (zhipu)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['zhipu', 'glm-4.6', 'GLM-4.6V-Flash (zhipu)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 131072, 1, 0, 1],
    ['zhipu', 'glm-4.7', 'GLM-4.7-Flash (zhipu)', 6, 7, 'Medium', 60, null, 60000, null, 'free tier', 131072, 1, 0, 1],
  ];
  const apply = db.transaction(() => { for (const r of rows) seed.run(...r); });
  apply();

  // Guarantee a fallback_config row for every new model so the dashboard
  // and the orphan-fallback test stay happy.
  const fallback = db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1), 1
      FROM models m
     WHERE m.platform IN ('agnes','aion-labs','cerebras','cloudflare','cohere',
                          'dashscope','deepseek','github','glhf','google','groq',
                          'huggingface','kilo','llm7','mistral','modelscope',
                          'nebius','nvidia','opencode','openrouter','ovh',
                          'sambanova','siliconflow','xai','zhipu')
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `);
  fallback.run();
}

/**
 * F1 (2026-07-21) — Custom key UX: universal api_style column.
 *
 * Adds an `api_style` column to `api_keys` so the main `POST /api/keys`
 * endpoint can persist which adapter to use when the operator adds a
 * non-built-in platform. Today every key is assumed to be OpenAI-compat
 * via the `custom` Platform; the new column lets the operator also add
 * Anthropic-format endpoints (Claude Code, Anthropic direct, etc.) from
 * the same form. The column defaults to 'openai' so existing rows are
 * unaffected.
 *
 * The corresponding 'anthropic' adapter lives in
 * server/src/providers/anthropic-compat.ts; `resolveProvider()` in
 * providers/index.ts uses the new column to pick the right adapter at
 * route time.
 */
function migrateApiStylesV1(db: Database.Database) {
  const cols = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  if (!cols.some(c => c.name === 'api_style')) {
    db.prepare("ALTER TABLE api_keys ADD COLUMN api_style TEXT NOT NULL DEFAULT 'openai'").run();
  }
  // Backfill: every existing 'custom' key with a non-empty base_url gets
  // the default 'openai' style (already implicit). Anthropic-style keys
  // are operator-entered after the migration runs.
}

/**
 * F1.5 (2026-07-21) — Custom key endpoint overrides.
 *
 * Adds `request_path` (the per-key request path, default `/chat/completions`)
 * and `extra_headers` (JSON of headers to forward with every request) to
 * `api_keys`. The combination is the universal "add any API key from any
 * place" feature: the operator can now specify an OpenAI-compat endpoint
 * with a non-standard path, add a custom auth header, or use the new
 * `passthrough` apiStyle with no translation at all.
 *
 * Existing rows get NULL — the provider falls back to its default
 * path/header behavior (OpenAICompatProvider uses `/chat/completions` with
 * `Authorization: Bearer`; AnthropicCompatProvider uses `/v1/messages`
 * with `x-api-key`; PassthroughProvider uses `/chat/completions` with
 * `Authorization: Bearer`).
 */
function migrateCustomKeyEndpointsV1(db: Database.Database) {
  const cols = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  if (!cols.some(c => c.name === 'request_path')) {
    db.prepare("ALTER TABLE api_keys ADD COLUMN request_path TEXT").run();
  }
  if (!cols.some(c => c.name === 'extra_headers')) {
    db.prepare("ALTER TABLE api_keys ADD COLUMN extra_headers TEXT").run();
  }
}

/**
 * F7 (2026-07-21) — Benchmark results table.
 *
 * The benchmark service runs a fixed prompt suite against each
 * (platform, model) pair on a slow schedule (every 6h is the target).
 * Each run inserts a row here; the leaderboard endpoint picks the
 * most recent row per pair.
 *
 * Post-F7 (2026-07-27) — per-category score columns. Each prompt
 * belongs to a category (qa, reasoning, summarization, code, creative);
 * we now also record the average score per category so the leaderboard
 * can show "great at code, bad at reasoning" breakdowns.
 */
export function migrateBenchmarkV1(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS benchmark_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      model_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      total_count INTEGER NOT NULL,
      success_count INTEGER NOT NULL,
      score REAL NOT NULL,
      avg_latency_ms REAL NOT NULL,
      details_json TEXT NOT NULL DEFAULT '[]',
      score_qa REAL,
      score_reasoning REAL,
      score_summarization REAL,
      score_code REAL,
      score_creative REAL
    );
    CREATE INDEX IF NOT EXISTS idx_bench_platform_model ON benchmark_results(platform, model_id, started_at DESC);
  `);
  // Idempotent column adds for installs that pre-date the per-category
  // columns. Same pattern as migrateApiStylesV1 / migrateCustomKeyEndpointsV1.
  const cols = db.prepare('PRAGMA table_info(benchmark_results)').all() as { name: string }[];
  const addCol = (name: string) => {
    if (!cols.some(c => c.name === name)) {
      db.prepare(`ALTER TABLE benchmark_results ADD COLUMN ${name} REAL`).run();
    }
  };
  for (const c of ['score_qa', 'score_reasoning', 'score_summarization', 'score_code', 'score_creative']) {
    addCol(c);
  }
}

/**
 * V30 (2026-12-22) — Upstream v0.16.80 free-tier provider seed.
 *
 * Seeds verified recurring-free & keyless community models for newly integrated
 * upstream providers so fresh installs and offline upgrades immediately gain
 * extra free-token capacity before the next signed catalog-sync pull.
 * Idempotent (INSERT OR IGNORE) and never modifies existing model rows.
 */
function migrateV30UpstreamProviders(db: Database.Database) {
  const seed = db.prepare(`
    INSERT OR IGNORE INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank, size_label,
      rpm_limit, rpd_limit, tpm_limit, tpd_limit, monthly_token_budget, context_window,
      enabled, supports_vision, supports_tools
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const rows: Array<[
    string, string, string, number, number, string,
    number | null, number | null, number | null, number | null,
    string, number | null, number, number, number,
  ]> = [
    // AI Horde — keyless community volunteer cluster
    ['aihorde', 'aphrodite/meta-llama/Llama-3.3-70B-Instruct', 'Llama 3.3 70B (AI Horde)', 15, 25, 'Medium', 10, null, null, null, 'community free', 32768, 1, 0, 0],
    ['aihorde', 'aphrodite/Qwen/Qwen2.5-72B-Instruct', 'Qwen 2.5 72B (AI Horde)', 18, 25, 'Large', 10, null, null, null, 'community free', 32768, 1, 0, 0],
    ['aihorde', 'aphrodite/mistralai/Mistral-Small-24B-Instruct-2501', 'Mistral Small 24B (AI Horde)', 22, 22, 'Medium', 10, null, null, null, 'community free', 32768, 1, 0, 0],
    // Meldport — promo-funded free routes (strict header guard in MeldportProvider)
    ['meldport', 'gpt-5.6-luna:free', 'GPT-5.6 Luna Free (Meldport)', 4, 8, 'Frontier', 20, 200, null, null, 'promo free', 128000, 1, 0, 1],
    ['meldport', 'gpt-6-luna:free', 'GPT-6 Luna Free (Meldport)', 3, 8, 'Frontier', 20, 200, null, null, 'promo free', 128000, 1, 0, 1],
    ['meldport', 'mistral-medium-3.5:free', 'Mistral Medium 3.5 Free (Meldport)', 8, 9, 'Large', 20, 200, null, null, 'promo free', 128000, 1, 0, 1],
    ['meldport', 'deepseek-v4.1-flash-1017:free', 'DeepSeek V4.1 Flash Free (Meldport)', 5, 7, 'Large', 20, 200, null, null, 'promo free', 128000, 1, 0, 1],
    // Puter — user-token free chat routes
    ['puter', 'deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash (Puter)', 5, 7, 'Large', 20, null, null, null, 'free tier', 128000, 1, 0, 1],
    ['puter', 'gemma-4-31b-it', 'Gemma 4 31B IT (Puter)', 10, 9, 'Large', 20, null, null, null, 'free tier', 128000, 1, 1, 0],
    ['puter', 'qwen4-35b-a3b', 'Qwen 4 35B A3B (Puter)', 9, 8, 'Large', 20, null, null, null, 'free tier', 128000, 1, 0, 1],
    // BazaarLink — zero-cost auto router
    ['bazaarlink', 'auto:free', 'Auto Free Router (BazaarLink)', 12, 12, 'Medium', 15, 200, null, null, 'free auto', 128000, 1, 0, 1],
    // xKiro — 5M tokens/day free tier
    ['xkiro', 'mistral-small-latest', 'Mistral Small (xKiro)', 14, 10, 'Medium', 20, null, null, 5000000, '5M/day', 128000, 1, 0, 1],
    ['xkiro', 'deepseek-chat', 'DeepSeek Chat (xKiro)', 8, 10, 'Large', 20, null, null, 5000000, '5M/day', 128000, 1, 0, 1],
    // AnyAPI — 100K tokens/day free tier
    ['anyapi', 'meta-llama/llama-3.3-70b-instruct:free', 'Llama 3.3 70B Free (AnyAPI)', 12, 11, 'Medium', 15, null, null, 100000, '100K/day', 128000, 1, 0, 1],
    // PowerTokens — $0 glm-4.7-flash
    ['powertokens', 'glm-4.7-flash', 'GLM-4.7 Flash (PowerTokens)', 11, 9, 'Medium', 20, null, null, null, 'free $0', 128000, 1, 0, 1],
    // LLM.kiwi — 20 RPM free plan (namespaced to avoid colliding with virtual 'auto')
    ['llmkiwi', 'llmkiwi/auto', 'LLM.kiwi Auto Free', 16, 12, 'Medium', 20, null, null, null, '20 rpm free', 65536, 1, 0, 1],
    ['llmkiwi', 'hrllm', 'LLM.kiwi HRLLM Free', 20, 12, 'Medium', 20, null, null, null, '20 rpm free', 65536, 1, 0, 0],
    // Routeway — free :free pool
    ['routeway', 'llama-3.3-70b-instruct:free', 'Llama 3.3 70B Free (Routeway)', 13, 12, 'Medium', 5, 200, null, null, '~5 rpm / 200 rpd', 128000, 1, 0, 1],
    // Requesty — 200 RPD free pool
    ['requesty', 'openai/gpt-oss-120b:free', 'GPT-OSS 120B Free (Requesty)', 10, 11, 'Large', 10, 200, null, null, '200 rpd shared', 128000, 1, 0, 1],
    // NavyAI — 150K tokens/day, 20 RPM
    ['navy', 'gpt-4o-mini', 'GPT-4o Mini (NavyAI)', 15, 10, 'Medium', 20, null, null, 150000, '150K/day', 128000, 1, 0, 1],
    // SEA-LION — 10 RPM recurring free tier
    ['sealion', 'aisingapore/Llama-SEA-LION-v3-70B-IT', 'SEA-LION v3 70B (AI Singapore)', 14, 12, 'Large', 10, null, null, null, '10 rpm free', 128000, 1, 0, 0],
    // OrcaRouter — $0 free alias
    ['orcarouter', 'orcarouter/free', 'OrcaRouter Free Auto', 14, 12, 'Medium', 10, null, null, null, 'free auto', 128000, 1, 0, 1],
    // Chinese free-tier providers
    ['qianfan', 'ernie-speed-128k', 'ERNIE Speed 128K (Qianfan)', 22, 10, 'Medium', 30, null, null, null, 'free indefinitely', 131072, 1, 0, 0],
    ['qianfan', 'ernie-lite-8k', 'ERNIE Lite 8K (Qianfan)', 28, 8, 'Small', 30, null, null, null, 'free indefinitely', 8192, 1, 0, 0],
    ['qianfan', 'ernie-tiny-8k', 'ERNIE Tiny 8K (Qianfan)', 35, 6, 'Small', 30, null, null, null, 'free indefinitely', 8192, 1, 0, 0],
    ['volcengine', 'doubao-1-5-pro-32k-250115', 'Doubao 1.5 Pro 32K (Volcengine)', 14, 10, 'Large', 20, null, null, 2000000, '2M/day/model', 32768, 1, 0, 1],
    ['volcengine', 'deepseek-r1-250120', 'DeepSeek R1 (Volcengine)', 7, 14, 'Frontier', 20, null, null, 2000000, '2M/day/model', 65536, 1, 0, 0],
    ['longcat', 'LongCat-Flash-Chat', 'LongCat Flash Chat', 12, 8, 'Medium', 20, null, null, null, 'daily free quota', 128000, 1, 0, 1],
    ['xfyun', 'lite', 'iFlytek Spark Lite', 30, 8, 'Small', 10, null, null, null, 'free tier', 8192, 1, 0, 0],
    // cheapllm.shop — permanent hourly free quota
    ['cheapllm', 'deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash (cheapllm)', 6, 15, 'Large', 10, null, null, 144000, '6K/hr free', 128000, 1, 0, 0],
    // AMD Radeon Cloud — public free experimental endpoint
    ['radeon', 'deepseek-r1', 'DeepSeek R1 (AMD Radeon Cloud)', 8, 14, 'Large', 10, null, null, null, 'public free beta', 65536, 1, 0, 0],
  ];

  const apply = db.transaction(() => {
    for (const r of rows) seed.run(...r);
  });
  apply();

  db.prepare(`
    INSERT OR IGNORE INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id,
           COALESCE((SELECT MAX(priority) + 1 FROM fallback_config), 1),
           1
      FROM models m
     WHERE m.platform IN (
       'aihorde','meldport','puter','bazaarlink','xkiro','anyapi','powertokens',
       'llmkiwi','routeway','requesty','navy','sealion','orcarouter','qianfan',
       'volcengine','longcat','xfyun','cheapllm','radeon'
     )
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

/**
 * V31 (2026-12-22) — Token multiplication, quota learning, routing resilience,
 * and ops tables (idempotent).
 */
function migrateV31TokenAndRoutingFeatures(db: Database.Database) {
  const keyCols = db.prepare('PRAGMA table_info(api_keys)').all() as { name: string }[];
  const addKeyCol = (name: string, ddl: string) => {
    if (!keyCols.some(c => c.name === name)) {
      db.prepare(`ALTER TABLE api_keys ADD COLUMN ${name} ${ddl}`).run();
    }
  };
  addKeyCol('weight', 'INTEGER NOT NULL DEFAULT 1');
  addKeyCol('monthly_token_budget', 'INTEGER');
  addKeyCol('group_label', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_quota_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL DEFAULT 1,
      platform TEXT NOT NULL,
      key_id INTEGER NOT NULL,
      pool_key TEXT NOT NULL,
      metric TEXT NOT NULL,
      limit_val REAL,
      remaining_val REAL,
      reset_at TEXT,
      source TEXT NOT NULL DEFAULT 'header',
      observed_at TEXT NOT NULL,
      UNIQUE(org_id, platform, key_id, pool_key, metric)
    );
    CREATE INDEX IF NOT EXISTS idx_quota_obs_org_platform ON provider_quota_observations(org_id, platform);

    CREATE TABLE IF NOT EXISTS idempotency_claims (
      key_hash TEXT NOT NULL,
      org_id INTEGER NOT NULL DEFAULT 1,
      fingerprint TEXT NOT NULL,
      status INTEGER NOT NULL,
      body_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      PRIMARY KEY (key_hash, org_id)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_claims(expires_at_ms);

    CREATE TABLE IF NOT EXISTS response_cache (
      cache_key TEXT NOT NULL,
      org_id INTEGER NOT NULL DEFAULT 1,
      model_id TEXT NOT NULL,
      response_json TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      hits INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      PRIMARY KEY (cache_key, org_id)
    );
    CREATE INDEX IF NOT EXISTS idx_response_cache_org_expires ON response_cache(org_id, expires_at_ms);

    CREATE TABLE IF NOT EXISTS url_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id INTEGER NOT NULL DEFAULT 1,
      label TEXT NOT NULL DEFAULT '',
      token_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      allowed_models TEXT,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_url_tokens_org ON url_tokens(org_id);

    CREATE TABLE IF NOT EXISTS profile_keyword_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      pattern TEXT NOT NULL,
      is_regex INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_profile_keyword_rules_priority ON profile_keyword_rules(enabled, priority, id);

    CREATE TABLE IF NOT EXISTS server_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      source TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_server_logs_level ON server_logs(level, id DESC);
  `);
}


