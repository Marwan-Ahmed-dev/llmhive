/**
 * F6 (2026-11-05) — E2E web server launcher.
 *
 * The end-to-end suite drives a REAL deployment: the built Express
 * server serving the built dashboard. Two things it needs that a plain
 * `node server/dist/index.js` does not give us:
 *
 *   1. A CLEAN DATABASE on every run. The auth-flow specs assert on
 *      `needsSetup: true` (a fresh install has no users), so a database
 *      left over from a previous run would make them fail on the second
 *      run. Deleting the SQLite file here makes the suite idempotent.
 *   2. The right working directory, so `DATABASE_PATH` resolves against
 *      the repo root rather than `e2e/`.
 *
 * Importing the server module starts it (`main()` runs at module scope),
 * so Playwright's webServer lifecycle management works as usual.
 */
import { rmSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const dbPath = process.env.DATABASE_PATH
if (dbPath) {
  const abs = resolve(REPO_ROOT, dbPath)
  // SQLite in WAL mode leaves -wal and -shm siblings behind.
  for (const file of [abs, `${abs}-wal`, `${abs}-shm`]) {
    rmSync(file, { force: true })
  }
  mkdirSync(dirname(abs), { recursive: true })
}

process.chdir(REPO_ROOT)

await import('../server/dist/index.js')
