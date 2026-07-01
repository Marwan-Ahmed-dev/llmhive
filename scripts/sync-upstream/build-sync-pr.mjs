#!/usr/bin/env node
// scripts/sync-upstream/build-sync-pr.mjs
//
// Reads the filter.mjs output, creates a sync branch from main,
// attempts to merge upstream/main into it, captures the result.
// The workflow then pushes the branch and opens a PR.
//
// Usage:
//   node scripts/sync-upstream/build-sync-pr.mjs \
//     --classification .sync/classification.json \
//     --mode weekly \
//     --output .sync/sync-result.json
//
// See process/general-plans/active/2026-07-01-upstream-sync-system.md

import { execSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

// ── Args ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
function getArg(name, def) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return def;
  return args[idx + 1] ?? def;
}

const classificationPath = getArg('classification', '.sync/classification.json');
const mode = getArg('mode', 'weekly');
const outputPath = getArg('output', '.sync/sync-result.json');

mkdirSync(dirname(outputPath), { recursive: true });

// ── Helpers ─────────────────────────────────────────────────────────────────

function run(cmd, opts = {}) {
  try {
    return { ok: true, stdout: execSync(cmd, { encoding: 'utf8', stdio: 'pipe', ...opts }) };
  } catch (e) {
    return { ok: false, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? e.message };
  }
}

function getHeadSha(ref = 'HEAD') {
  return run(`git rev-parse ${ref}`).stdout.trim();
}

function getCurrentBranch() {
  return run('git symbolic-ref --short HEAD').stdout.trim();
}

function branchExists(name) {
  const r = run(`git show-ref --verify --quiet refs/heads/${name}`);
  return r.ok;
}

function deleteBranch(name) {
  run(`git branch -D ${name}`);
}

// ── Load classification ─────────────────────────────────────────────────────

if (!existsSync(classificationPath)) {
  console.error(`❌ Classification file not found: ${classificationPath}`);
  process.exit(1);
}

const classification = JSON.parse(readFileSync(classificationPath, 'utf8'));

// ── Set up sync branch ──────────────────────────────────────────────────────

const today = new Date().toISOString().slice(0, 10);
const syncBranch = `sync/upstream-${today}`;

// Capture current state BEFORE we touch anything
const forkSha = getHeadSha('main');
const upstreamSha = getHeadSha('upstream/main');
const behindCount = parseInt(run('git rev-list --count main..upstream/main').stdout.trim(), 10);

console.log(`📋 Sync plan:`);
console.log(`   Mode:         ${mode}`);
console.log(`   Fork HEAD:    ${forkSha.slice(0, 7)}`);
console.log(`   Upstream:     ${upstreamSha.slice(0, 7)}`);
console.log(`   Behind:       ${behindCount} commits`);
console.log(`   Sync branch:  ${syncBranch}`);

// Switch to main and ensure clean
run('git checkout main');

// Clean up any stale sync branch from a previous run
if (branchExists(syncBranch)) {
  console.log(`🧹 Deleting stale branch ${syncBranch}`);
  deleteBranch(syncBranch);
}

// Create the sync branch
run(`git checkout -b ${syncBranch}`);

// Attempt to merge upstream/main
// --no-edit so the default merge message includes both branches
// --no-ff to always create a merge commit (easier to revert later)
// If there's no upstream changes, this is a no-op
const mergeResult = run('git merge upstream/main --no-ff --no-edit');

// Check for conflicts
const conflictCheck = run('git diff --name-only --diff-filter=U');
const conflictFiles = conflictCheck.stdout.trim().split('\n').filter(Boolean);

let mergeStatus;
if (!mergeResult.ok) {
  if (conflictFiles.length > 0) {
    console.log(`⚠️  Merge conflicts in ${conflictFiles.length} file(s):`);
    conflictFiles.forEach(f => console.log(`   - ${f}`));

    // For now, abort and report. Future: try to resolve automatically.
    run('git merge --abort');

    // Switch back to main
    run('git checkout main');

    mergeStatus = {
      status: 'conflict',
      conflictFiles,
      message: `Merge conflict in ${conflictFiles.length} file(s). Manual triage needed.`,
    };
  } else {
    // Merge failed for another reason (e.g., test failure caught by hook)
    run('git merge --abort').ok || run('git reset --hard HEAD');
    run('git checkout main');
    deleteBranch(syncBranch);

    mergeStatus = {
      status: 'failed',
      message: mergeResult.stderr || 'Merge failed for unknown reason',
    };
  }
} else {
  // Successful merge
  mergeStatus = {
    status: 'merged',
    conflictFiles: [],
    message: 'Clean merge of upstream/main into sync branch',
  };
}

// Capture the result
const result = {
  mode,
  branch: syncBranch,
  forkSha,
  upstreamSha,
  behind: behindCount,
  generatedAt: new Date().toISOString(),
  mergeStatus,
  classification: {
    auto: classification.auto?.length ?? 0,
    review: classification.review?.length ?? 0,
    skip: classification.skip?.length ?? 0,
  },
};

writeFileSync(outputPath, JSON.stringify(result, null, 2));

console.log(`\n📦 Result written to ${outputPath}`);
console.log(`   Status: ${mergeStatus.status}`);
if (mergeStatus.status === 'conflict') {
  console.log(`   Conflicts: ${conflictFiles.length} file(s)`);
}

process.exit(mergeStatus.status === 'conflict' ? 2 : 0);