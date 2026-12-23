import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../../..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

describe('one-command installer & docs', () => {
  it('provides shell, PowerShell, and legacy shim scripts pointing at Marwan-Ahmed-dev/llmhive', () => {
    for (const rel of ['scripts/install.sh', 'scripts/install.ps1', 'docs/install.sh']) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `${rel} must exist`).toBe(true);
      expect(readRepoFile(rel), `${rel} must reference Marwan-Ahmed-dev/llmhive`).toContain(
        'Marwan-Ahmed-dev/llmhive',
      );
    }
  });

  it('passes bash -n syntax validation for shell installers', () => {
    expect(() =>
      execFileSync('bash', ['-n', resolve(REPO_ROOT, 'scripts/install.sh'), resolve(REPO_ROOT, 'docs/install.sh')]),
    ).not.toThrow();
  });

  it('preserves existing ENCRYPTION_KEY in scripts/install.sh and scripts/install.ps1', () => {
    const sh = readRepoFile('scripts/install.sh');
    const ps1 = readRepoFile('scripts/install.ps1');
    expect(sh).toContain('ENCRYPTION_KEY');
    expect(sh).toMatch(/Preserving existing \.env/);
    expect(ps1).toContain('ENCRYPTION_KEY');
    expect(ps1).toMatch(/Preserving existing \.env/);
  });

  it('documents one-command install, estimated tokens/month, and update checks in README.md', () => {
    const readme = readRepoFile('README.md');
    expect(readme).toContain('scripts/install.sh');
    expect(readme).toContain('scripts/install.ps1');
    expect(readme).toMatch(/25\.05B tokens\/month/);
    expect(readme).toContain('/api/updates/check');
  });
});
