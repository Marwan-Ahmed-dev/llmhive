import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

describe('llmhive CLI (F6)', () => {
  // Test file lives at server/src/__tests__/mcp/cli.test.ts; the CLI
  // sits at <repo>/bin/llmhive.mjs (4 levels up).
  const CLI_PATH = resolve(__dirname, '../../../../bin/llmhive.mjs');

  it('ships a CLI script at bin/llmhive.mjs', () => {
    expect(existsSync(CLI_PATH)).toBe(true);
  });

  it('exports a default node shebang', async () => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(CLI_PATH, 'utf8');
    expect(text.startsWith('#!/usr/bin/env node')).toBe(true);
  });
});
