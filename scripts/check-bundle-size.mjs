#!/usr/bin/env node
/**
 * F7 (2026-11-28) — bundle size guard.
 *
 * The dashboard ships as a single JS chunk (currently ~1.38 MB raw /
 * ~410 KB gzipped). Nothing in the build pipeline notices when a PR
 * quietly adds 200 KB to it — the Vite build prints a chunk-size
 * warning that scrolls past in CI and is never enforced.
 *
 * This compares the built bundle against a committed baseline and fails
 * when the gzipped size grows by more than the threshold (5%).
 *
 * Why gzip: that is what a user downloads. A 5% raw growth can be a
 * 30% gzip growth if the added code is high-entropy (a new dependency
 * with inline base64, say), and vice versa.
 *
 * Why per-extension rather than one total: a CSS explosion can hide
 * behind a shrinking JS chunk in the total, and vice versa. Both are
 * regressions a user feels.
 *
 * Asset filenames are content-hashed (index-BwD0qVPF.js), so sizes are
 * aggregated by extension, never by filename.
 *
 * Usage:
 *   node scripts/check-bundle-size.mjs            # check against the baseline
 *   node scripts/check-bundle-size.mjs --update   # rewrite the baseline
 */

import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS_DIR = resolve(REPO_ROOT, 'client/dist/assets')
const BASELINE_PATH = resolve(REPO_ROOT, 'client/bundle-baseline.json')

/** Fail when the gzipped size of any tracked group grows by more. */
const THRESHOLD_PCT = 5

/** Which extensions we track, and how to label them. */
const GROUPS = [
  { key: 'js', exts: ['.js', '.mjs'], label: 'JavaScript' },
  { key: 'css', exts: ['.css'], label: 'CSS' },
  { key: 'font', exts: ['.woff2', '.woff', '.ttf', '.otf'], label: 'Fonts' },
]

const UPDATE = process.argv.includes('--update')

function human(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function measure() {
  if (!existsSync(ASSETS_DIR)) {
    console.error(
      `Bundle assets not found at ${ASSETS_DIR}.\n` +
        `Build the dashboard first: npm run build:client`,
    )
    process.exit(1)
  }

  const totals = {}
  for (const g of GROUPS) totals[g.key] = { raw: 0, gzip: 0, files: 0 }

  for (const name of readdirSync(ASSETS_DIR)) {
    const file = join(ASSETS_DIR, name)
    if (!statSync(file).isFile()) continue
    const dot = name.lastIndexOf('.')
    if (dot === -1) continue
    const ext = name.slice(dot).toLowerCase()
    const group = GROUPS.find((g) => g.exts.includes(ext))
    if (!group) continue

    const buf = readFileSync(file)
    totals[group.key].raw += buf.length
    totals[group.key].gzip += gzipSync(buf, { level: 9 }).length
    totals[group.key].files += 1
  }

  const grand = { raw: 0, gzip: 0, files: 0 }
  for (const g of GROUPS) {
    grand.raw += totals[g.key].raw
    grand.gzip += totals[g.key].gzip
    grand.files += totals[g.key].files
  }

  return { groups: totals, total: grand }
}

const current = measure()

if (UPDATE || !existsSync(BASELINE_PATH)) {
  const payload = {
    _comment:
      'Committed bundle-size baseline. Regenerate with: npm run check:bundle:update',
    thresholdPct: THRESHOLD_PCT,
    groups: current.groups,
    total: current.total,
  }
  writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  console.log(
    existsSync(BASELINE_PATH) && !UPDATE
      ? `No baseline found — wrote ${BASELINE_PATH}`
      : `Baseline updated: ${BASELINE_PATH}`,
  )
  for (const g of GROUPS) {
    const t = current.groups[g.key]
    console.log(`  ${g.label.padEnd(12)} ${human(t.gzip).padStart(10)} gzip  (${t.files} files)`)
  }
  console.log(`  ${'Total'.padEnd(12)} ${human(current.total.gzip).padStart(10)} gzip`)
  process.exit(0)
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))

function pct(now, before) {
  if (!before) return now > 0 ? 100 : 0
  return ((now - before) / before) * 100
}

const rows = []
let worst = null

for (const g of GROUPS) {
  const now = current.groups[g.key]
  const before = baseline.groups?.[g.key]
  if (!before) continue
  const delta = pct(now.gzip, before.gzip)
  rows.push({ label: g.label, now, before, delta })
  if (worst === null || delta > worst.delta) worst = { label: g.label, delta }
}

// The total is reported but never gates on its own: the per-group checks
// already catch any real regression, and a total-only gate would let a
// shrinking JS chunk mask a growing CSS file.
console.log(`Bundle size (gzipped, threshold ${THRESHOLD_PCT}%)`)
console.log('')
for (const r of rows) {
  const sign = r.delta >= 0 ? '+' : ''
  const mark = r.delta > THRESHOLD_PCT ? ' FAIL' : ''
  console.log(
    `  ${r.label.padEnd(12)} ${human(r.now.gzip).padStart(10)}  ` +
      `was ${human(r.before.gzip).padStart(10)}  ${sign}${r.delta.toFixed(1)}%${mark}`,
  )
}
console.log(
  `  ${'Total'.padEnd(12)} ${human(current.total.gzip).padStart(10)}  ` +
    `was ${human(baseline.total?.gzip ?? 0).padStart(10)}  ` +
    `${pct(current.total.gzip, baseline.total?.gzip ?? 0) >= 0 ? '+' : ''}` +
    `${pct(current.total.gzip, baseline.total?.gzip ?? 0).toFixed(1)}%`,
)

if (worst && worst.delta > THRESHOLD_PCT) {
  const msg =
    `Bundle grew ${worst.delta.toFixed(1)}% (${worst.label}) — over the ` +
    `${THRESHOLD_PCT}% threshold. If the growth is intentional, run ` +
    `\`npm run check:bundle:update\` and commit the new baseline.`
  console.error('')
  console.error(msg)
  // GitHub Actions annotation so the failure is visible on the PR diff.
  console.error(`::error title=Bundle size regression::${msg}`)
  process.exit(1)
}

console.log('')
console.log('Bundle size within budget.')
