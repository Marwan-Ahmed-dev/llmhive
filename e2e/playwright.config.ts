import { defineConfig, devices } from '@playwright/test'
import { resolve } from 'node:path'

/**
 * F6 (2026-11-05) — end-to-end tests.
 *
 * These run against the REAL production artefact: the built Express
 * server (`server/dist/index.js`) serving the built dashboard
 * (`client/dist`). That is the same combination the Docker image ships,
 * so a failure here is a failure a user would actually hit in a
 * deployment — which is exactly the class of bug the unit tests cannot
 * see.
 *
 * The server runs against a throwaway SQLite database (DATABASE_PATH
 * points at a temp file), so the suite never touches the developer's
 * real database and every run starts from the same state.
 */

const PORT = Number(process.env.E2E_PORT ?? 3101)
const BASE_URL = `http://127.0.0.1:${PORT}`

// Playwright runs the webServer with the CONFIG's directory as its
// working directory, so `node server/dist/index.js` would look for
// e2e/server/dist/index.js. Pin it to the repo root.
const REPO_ROOT = resolve(__dirname, '..')

/** 64 hex chars — the exact shape `initEncryptionKey` demands in production. */
const TEST_ENCRYPTION_KEY = 'e'.repeat(64)

export default defineConfig({
  testDir: './specs',
  // Keep the artifacts (screenshots, traces) inside e2e/ instead of
  // dropping a test-results/ directory at the repo root. Playwright
  // resolves outputDir relative to THIS config file, so './test-results'
  // lands in e2e/test-results.
  outputDir: './test-results',
  // The suite drives one server against one database; running files in
  // parallel would have them fighting over the same SQLite file.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    // start-server.mjs wipes the throwaway database before booting the
    // built server, so every run starts from a fresh install.
    command: 'node e2e/start-server.mjs',
    cwd: REPO_ROOT,
    url: `${BASE_URL}/api/ping`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      NODE_ENV: 'production',
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      DATABASE_PATH: '.e2e/freeapi.db',
      // Keep the E2E run hermetic: no health checks, no benchmark
      // scheduler, no catalog polling (the suite must not depend on a
      // network round-trip to api.freellmapi.co).
      DISABLE_PROVIDER_HEALTH: '1',
      DISABLE_BENCHMARK_SCHEDULER: '1',
      CATALOG_SYNC_DISABLED: '1',
    },
  },
})
