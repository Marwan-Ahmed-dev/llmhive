import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { resolve } from 'node:path';

const CLI_PATH = resolve(__dirname, '../../../../bin/llmhive.mjs');

interface SpawnResult extends SpawnSyncReturns<string> {
  /** Convenience: was the spawn call a syntax/load failure (binary not found etc.)? */
  spawnError?: Error;
}

function runCli(args: string[], env: Record<string, string> = {}): SpawnResult {
  return spawnSync('node', [CLI_PATH, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 5_000,
  }) as SpawnResult;
}

describe('llmhive CLI add-key (post-F6)', () => {
  beforeAll(() => {
    if (!existsSync(CLI_PATH)) {
      throw new Error(`CLI not found at ${CLI_PATH}`);
    }
    // Sanity check: the file is a node script.
    const head = readFileSync(CLI_PATH, 'utf8').slice(0, 30);
    if (!head.startsWith('#!/usr/bin/env node')) {
      throw new Error(`CLI at ${CLI_PATH} is missing the node shebang (got: ${head})`);
    }
  });

  beforeEach(() => {
    // No shared mutable state between tests.
  });

  it('prints usage and exits 1 when args are missing', () => {
    const r = runCli(['add-key']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/usage:/);
    expect(r.stderr).toMatch(/add-key/);
  });

  it('errors out when LLMHIVE_API_KEY is unset (no DB fallback available in CI)', () => {
    const r = runCli(['add-key', 'groq', 'sk-test'], {
      LLMHIVE_DB: '',  // force "no DB" path → no fallback key
      LLMHIVE_API_KEY: '',
    });
    // Either the env-empty path returns 2 (no key) or 1 (no DB) depending
    // on the order of checks. Both are acceptable — the point is that
    // we never silently succeed without a key.
    expect([1, 2]).toContain(r.status);
    expect(r.stderr).toMatch(/no unified key|database not found/);
  });

  it('refuses to call the server when LLMHIVE_API_BASE points at an unreachable host', () => {
    // Use a port we know is closed (1 is reserved + not bound on most systems).
    // The CLI should fail to connect and exit non-zero.
    const r = runCli(
      ['add-key', 'groq', 'sk-test', '--label', 'unit-test'],
      {
        LLMHIVE_API_KEY: 'unified-test-key',
        LLMHIVE_API_BASE: 'http://127.0.0.1:1',
        LLMHIVE_DB: '',
      },
    );
    // The CLI uses fetch() which throws on connection refused; our
    // handler calls process.exit(1) on that path. Allow for either
    // exit 1 or a non-zero status (depending on how the runtime surfaces
    // the fetch error).
    expect(r.status).not.toBe(0);
  });

  it('parses --baseUrl / --apiStyle / --path / --headers flags without erroring on syntax', () => {
    // We can't easily exercise the success path without a real server,
    // but we can verify the flag parser doesn't crash on a syntactically
    // valid invocation that fails for a different reason (no key).
    const r = runCli(
      ['add-key', 'custom', 'sk-test',
        '--baseUrl', 'https://api.example.com',
        '--apiStyle', 'openai',
        '--path', '/chat/completions',
        '--headers', '{"X-Org-Id":"abc"}',
      ],
      { LLMHIVE_API_KEY: '', LLMHIVE_DB: '' },
    );
    // Should fail with the "no unified key" or "no DB" error, NOT a
    // JSON parse error on --headers. (The usage text contains "JSON"
    // in "[--headers JSON]" so we anchor on the specific error
    // message rather than a blanket "no JSON" check.)
    expect([1, 2]).toContain(r.status);
    expect(r.stderr).toMatch(/no unified key|database not found|unified key/);
  });

  it('rejects malformed --headers JSON before any network call', () => {
    const r = runCli(
      ['add-key', 'custom', 'sk-test',
        '--baseUrl', 'https://api.example.com',
        '--headers', 'not json',
      ],
      { LLMHIVE_API_KEY: 'unified-test-key', LLMHIVE_DB: '' },
    );
    // Should fail with the JSON parse error, BEFORE attempting the
    // network call.
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--headers must be valid JSON/);
  });
});
