#!/usr/bin/env node
// scripts/sync-upstream/filter.mjs
//
// Reads the upstream commits not in our main, classifies each one
// into auto / review / skip, writes JSON to --output.
//
// Usage:
//   node scripts/sync-upstream/filter.mjs --mode weekly --output .sync/classification.json
//   node scripts/sync-upstream/filter.mjs --mode dry-run --output .sync/classification.json
//
// Modes:
//   weekly — process all upstream commits since last sync (default)
//   full   — process every upstream commit ever (useful for first sync)
//   dry-run — same as weekly but log-only (used by PR preview)
//
// See process/general-plans/active/2026-07-01-upstream-sync-system.md

import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// ── Args ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
function getArg(name, def) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return def;
  return args[idx + 1] ?? def;
}

const mode = getArg('mode', 'weekly');
const outputPath = getArg('output', '.sync/classification.json');

mkdirSync(dirname(outputPath), { recursive: true });

// ── Conventional commit detection ──────────────────────────────────────────

const CC_RE = /^(?<type>feat|fix|perf|refactor|test|docs|chore|ci|build|style)(\((?<scope>[^)]+)\))?(?<bang>!)?:\s.+/;

// ── Risky / off-limits files ────────────────────────────────────────────────

const RISKY_FILES = [
  'server/src/lib/crypto.ts',
  'server/src/db/migrations/',
  'server/src/db/migrations.ts',
  'server/src/services/router.ts',
  'server/src/services/ratelimit.ts',
  'server/src/services/auth.ts',
  'server/src/providers/',
  'server/src/middleware/requireAuth.ts',
];

// Files that affect our identity — never auto-merge
const IDENTITY_FILES = [
  'package.json',     // name field
  'docker-compose.yml',
  'Dockerfile',
  'LICENSE',
  'README.md',
  '.github/workflows/', // don't break our own workflows
];

// Files that we want to manually review even if small
const REVIEW_FILES = [
  // Tests for risky files
  'server/src/__tests__/services/router.test.ts',
  'server/src/__tests__/services/ratelimit.test.ts',
  'server/src/__tests__/lib/crypto.test.ts',
];

// ── Get upstream commits ────────────────────────────────────────────────────

const range = mode === 'full'
  ? 'upstream/main'
  : 'main..upstream/main';

let raw;
try {
  raw = execSync(
    `git log --no-merges --pretty=format:"%H%x1f%an%x1e%s%x1f%b%x1d" ${range}`,
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
  );
} catch (e) {
  console.error('❌ Failed to read upstream commits:', e.message);
  console.error('Make sure the upstream remote is configured and fetched.');
  process.exit(1);
}

if (!raw.trim()) {
  console.log('✅ No upstream commits in range.');
  writeFileSync(outputPath, JSON.stringify({ auto: [], review: [], skip: [], mode, range }, null, 2));
  process.exit(0);
}

const records = raw.split('\x1d').map(r => r.trim()).filter(Boolean).map(r => {
  const [head, body = ''] = r.split('\x1e');
  const [shaAuthor, subject] = head.split('\x1f');
  const [sha, author] = shaAuthor.split('\x1f');
  return { sha, author, subject: subject.trim(), body: body.trim() };
});

// ── Per-commit classification ───────────────────────────────────────────────

function touchesAnyFile(commitSha, patterns) {
  let files;
  try {
    files = execSync(`git show --pretty="" --name-only ${commitSha}`, { encoding: 'utf8' })
      .split('\n').map(f => f.trim()).filter(Boolean);
  } catch {
    return [];
  }
  return patterns.filter(p => files.some(f => f.startsWith(p) || f === p));
}

function getDiffStats(commitSha) {
  try {
    const out = execSync(
      `git show --shortstat --pretty="" ${commitSha}`,
      { encoding: 'utf8' }
    );
    // e.g. " 3 files changed, 12 insertions(+), 4 deletions(-)"
    const filesMatch = out.match(/(\d+) files? changed/);
    const insertMatch = out.match(/(\d+) insertions?\(\+\)/);
    const deleteMatch = out.match(/(\d+) deletions?\(-\)/);
    return {
      files: filesMatch ? parseInt(filesMatch[1], 10) : 0,
      insertions: insertMatch ? parseInt(insertMatch[1], 10) : 0,
      deletions: deleteMatch ? parseInt(deleteMatch[1], 10) : 0,
      totalLines: (insertMatch ? parseInt(insertMatch[1], 10) : 0) + (deleteMatch ? parseInt(deleteMatch[1], 10) : 0),
    };
  } catch {
    return { files: 0, insertions: 0, deletions: 0, totalLines: 0 };
  }
}

const auto = [];
const review = [];
const skip = [];

for (const commit of records) {
  const ccMatch = commit.subject.match(CC_RE);
  const isConventional = !!ccMatch;
  const isBreaking = !!ccMatch?.groups?.bang || /BREAKING CHANGE:/i.test(commit.body);
  const stats = getDiffStats(commit.sha);

  const touchedRisky = touchesAnyFile(commit.sha, RISKY_FILES);
  const touchedIdentity = touchesAnyFile(commit.sha, IDENTITY_FILES);
  const touchedReviewOnly = touchesAnyFile(commit.sha, REVIEW_FILES);

  const reasons = [];

  // SKIP rules
  if (touchedIdentity.length > 0) {
    skip.push({
      ...commit,
      reason: `touches identity file(s): ${touchedIdentity.join(', ')}`,
      stats,
    });
    continue;
  }

  // REVIEW rules (any one is enough)
  if (touchedRisky.length > 0) {
    reasons.push(`touches risky file(s): ${touchedRisky.join(', ')}`);
  }
  if (touchedReviewOnly.length > 0) {
    reasons.push(`touches review-only test(s): ${touchedReviewOnly.join(', ')}`);
  }
  if (isBreaking) {
    reasons.push('breaking change (!) or BREAKING CHANGE: footer');
  }
  if (stats.totalLines > 200) {
    reasons.push(`large diff (${stats.totalLines} lines, threshold 200)`);
  }
  if (stats.files > 10) {
    reasons.push(`touches many files (${stats.files}, threshold 10)`);
  }
  if (!isConventional) {
    reasons.push(`non-conventional commit: "${commit.subject.slice(0, 60)}"`);
  }

  if (reasons.length > 0) {
    review.push({
      ...commit,
      reasons,
      stats,
    });
    continue;
  }

  // AUTO_MERGE candidate
  auto.push({
    ...commit,
    stats,
  });
}

// ── Write output ───────────────────────────────────────────────────────────

const result = {
  mode,
  range,
  generatedAt: new Date().toISOString(),
  upstreamHead: records[0]?.sha ?? null,
  counts: {
    total: records.length,
    auto: auto.length,
    review: review.length,
    skip: skip.length,
  },
  auto,
  review,
  skip,
};

writeFileSync(outputPath, JSON.stringify(result, null, 2));

console.log(`\n📊 Classification complete (${mode}):`);
console.log(`   Total upstream commits: ${records.length}`);
console.log(`   ✅ Auto-merge: ${auto.length}`);
console.log(`   👀 Review:    ${review.length}`);
console.log(`   ⏭️  Skip:      ${skip.length}`);
console.log(`   Output: ${outputPath}\n`);

// In dry-run mode, also print the commit lists
if (mode === 'dry-run') {
  if (auto.length > 0) {
    console.log('AUTO:');
    auto.forEach(c => console.log(`  ${c.sha.slice(0,7)} ${c.subject}`));
  }
  if (review.length > 0) {
    console.log('REVIEW:');
    review.forEach(c => console.log(`  ${c.sha.slice(0,7)} ${c.subject}  [${c.reasons.join('; ')}]`));
  }
  if (skip.length > 0) {
    console.log('SKIP:');
    skip.forEach(c => console.log(`  ${c.sha.slice(0,7)} ${c.subject}  [${c.reason}]`));
  }
}

process.exit(0);