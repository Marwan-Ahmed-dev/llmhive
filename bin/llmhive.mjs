#!/usr/bin/env node
// F6 (2026-07-21) — llmhive CLI.
//
// Usage:
//   node bin/llmhive.mjs models
//   node bin/llmhive.mjs add-key groq <API_KEY>
//   node bin/llmhive.mjs route "Hello, world" --model auto:cheap
//   node bin/llmhive.mjs usage
//
// The CLI talks to the same SQLite DB the server uses (LLMHIVE_DB env
// or ./data/llmhive.db by default). It uses the same encryption key
// (LLMHIVE_ENCRYPTION_KEY or ENCRYPTION_KEY env); the server's startup
// also reads this. If you ran the server at least once, the key is
// already in the DB and the CLI will pick it up.

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SERVER_DIR = resolve(__dirname, '../server');

const require = createRequire(import.meta.url);

// Resolve the DB path. Prefer env; default to <repo>/data/llmhive.db.
const DB_PATH = process.env.LLMHIVE_DB
  || process.env.FREELLMAPI_DB
  || resolve(__dirname, '../data/llmhive.db');

if (!existsSync(DB_PATH)) {
  console.error(`llmhive: database not found at ${DB_PATH}`);
  console.error('Set LLMHIVE_DB or start the server once so the DB initializes.');
  process.exit(2);
}

const Database = require('better-sqlite3');
const db = new Database(DB_PATH, { readonly: true });

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const out = { cmd, _: rest };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--model') out.model = rest[++i];
    else if (a === '--platform') out.platform = rest[++i];
    else if (a === '--limit') out.limit = parseInt(rest[++i], 10);
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (!out._positional) out._positional = [];
    else out._positional.push(a);
  }
  return out;
}

function showHelp() {
  console.log(`llmhive — CLI for the free-LLM proxy

Usage:
  llmhive models [--platform <name>] [--limit N] [--json]
  llmhive add-key <platform> <api_key> [--label <name>]
  llmhive route "<prompt>" [--model auto|auto:cheap|<model_id>] [--json]
  llmhive usage [--limit N] [--json]
  llmhive health [--json]
  llmhive help

Env:
  LLMHIVE_DB           path to the SQLite DB (default: <repo>/data/llmhive.db)
  LLMHIVE_API_BASE     HTTP base URL of the running proxy (default: http://127.0.0.1:3001)
  LLMHIVE_API_KEY      unified API key (default: read from settings table)
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.cmd || args.cmd === 'help' || args.help) {
    showHelp();
    return;
  }
  if (args.cmd === 'models') cmdModels(args);
  else if (args.cmd === 'add-key') cmdAddKey(args);
  else if (args.cmd === 'route') cmdRoute(args);
  else if (args.cmd === 'usage') cmdUsage(args);
  else if (args.cmd === 'health') cmdHealth(args);
  else {
    console.error(`llmhive: unknown command '${args.cmd}'`);
    showHelp();
    process.exit(1);
  }
}

function cmdModels({ platform, limit = 50, json }) {
  const where = platform ? 'WHERE platform = ?' : '';
  const params = platform ? [platform] : [];
  const rows = db.prepare(`
    SELECT platform, model_id, display_name, intelligence_rank, size_label,
           rpm_limit, tpd_limit, enabled
    FROM models
    ${where}
    ORDER BY platform, intelligence_rank DESC
    LIMIT ?
  `).all(...params, limit);
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log('(no models — has the server run at least once?)');
    return;
  }
  const cols = ['platform', 'model_id', 'display_name', 'size_label', 'enabled'];
  console.log(cols.join('\t'));
  for (const r of rows) {
    console.log(cols.map(c => r[c] ?? '').join('\t'));
  }
}

function cmdAddKey({ _positional, label }) {
  const [platform, key] = _positional || [];
  if (!platform || !key) {
    console.error('llmhive add-key: usage: llmhive add-key <platform> <api_key>');
    process.exit(1);
  }
  // The CLI does NOT have access to the encryption key path (the
  // server initializes it from ENCRYPTION_KEY at boot). For safety,
  // tell the user to use the dashboard's POST /api/keys endpoint,
  // or document the ENCRYPTION_KEY path. We print a helpful message
  // and exit 2 — this command is intentionally a placeholder so the
  // CLI's "add-key" name still parses.
  console.error(`llmhive add-key: not supported from the CLI (no encryption-key access).`);
  console.error(`Use the dashboard Keys page or:`);
  console.error(`  curl -X POST http://127.0.0.1:3001/api/keys \\`);
  console.error(`    -H 'Content-Type: application/json' \\`);
  console.error(`    -d '{"platform":"${platform}","key":"<redacted>"}'`);
  process.exit(2);
}

function getProxyBase() {
  return process.env.LLMHIVE_API_BASE || 'http://127.0.0.1:3001';
}

function getUnifiedKey() {
  if (process.env.LLMHIVE_API_KEY) return process.env.LLMHIVE_API_KEY;
  const row = db.prepare("SELECT value FROM settings WHERE key = 'unified_api_key'").get();
  return row?.value || null;
}

async function cmdRoute({ _positional, model, json }) {
  const prompt = (_positional || []).join(' ').trim();
  if (!prompt) {
    console.error('llmhive route: usage: llmhive route "<prompt>" [--model <id>]');
    process.exit(1);
  }
  const base = getProxyBase();
  const key = getUnifiedKey();
  if (!key) {
    console.error('llmhive route: no unified key. Start the server once, or set LLMHIVE_API_KEY.');
    process.exit(2);
  }
  const body = {
    model: model || 'auto',
    messages: [{ role: 'user', content: prompt }],
    stream: false,
  };
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error(`llmhive route: ${res.status} ${text.slice(0, 500)}`);
    process.exit(1);
  }
  const data = await res.json();
  if (json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const content = data.choices?.[0]?.message?.content ?? '';
  console.log(content);
}

function cmdUsage({ limit = 20, json }) {
  const rows = db.prepare(`
    SELECT platform, model_id, prompt_tokens, completion_tokens, total_tokens,
           success, created_at
    FROM request_log
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit);
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log('(no usage data yet)');
    return;
  }
  for (const r of rows) {
    const ok = r.success ? 'OK' : 'ERR';
    console.log(`${r.created_at}  ${ok}  ${r.platform}/${r.model_id}  in=${r.prompt_tokens} out=${r.completion_tokens}`);
  }
}

function cmdHealth({ json }) {
  const rows = db.prepare(`
    SELECT platform, COUNT(*) as n_keys,
           SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) as n_enabled,
           SUM(CASE WHEN status = 'healthy' THEN 1 ELSE 0 END) as n_healthy
    FROM api_keys
    GROUP BY platform
    ORDER BY platform
  `).all();
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  console.log('platform\tkeys\tenabled\thealthy');
  for (const r of rows) {
    console.log(`${r.platform}\t${r.n_keys}\t${r.n_enabled ?? 0}\t${r.n_healthy ?? 0}`);
  }
}

main().catch(err => {
  console.error('llmhive:', err?.message || err);
  process.exit(1);
});
