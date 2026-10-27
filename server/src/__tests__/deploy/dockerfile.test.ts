import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * F2 (2026-10-28) — Dockerfile packaging contract.
 *
 * The Docker image is the primary install path in the README
 * (`docker compose up -d`) and the foundation of every one-click
 * deploy template. It broke silently on 2026-07-24 (commit `331c010`,
 * the www/ marketing site) and nothing caught it:
 *
 *   - The root package.json gained `www` as a workspace, so the root
 *     `build` script became `build -w server && build -w client &&
 *     build -w www`.
 *   - The Dockerfile's deps stage copies only shared/server/client
 *     package.json files, so `npm ci` skips the www workspace entirely
 *     — astro is never installed.
 *   - The build stage then ran `npm run build`, which invokes
 *     `astro build`, which fails with `'astro' is not recognized`.
 *
 * `docker build` had been failing for ~2 months and no test noticed,
 * because the failure only happens inside the container.
 *
 * These tests pin the contract so the next workspace addition can't
 * silently break the image.
 */

// server/src/__tests__/deploy/ -> up 4 = repo root
const REPO_ROOT = resolve(__dirname, '../../../..')

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8')
}

function rootPackageJson() {
  return JSON.parse(readRepoFile('package.json')) as {
    workspaces: string[]
    scripts: Record<string, string>
  }
}

function dockerfile(): string {
  return readRepoFile('Dockerfile')
}

/** The `deps` stage is the part of the Dockerfile that runs `npm ci`. */
function depsStage(): string {
  const docker = dockerfile()
  const start = docker.indexOf('AS deps')
  const end = docker.indexOf('AS build')
  expect(start, 'Dockerfile must have a `deps` stage').toBeGreaterThan(-1)
  expect(end, 'Dockerfile must have a `build` stage').toBeGreaterThan(start)
  return docker.slice(start, end)
}

/** The line in the build stage that actually compiles the app. */
function buildCommandLine(): string {
  const docker = dockerfile()
  const buildIdx = docker.indexOf('AS build')
  const stage = docker.slice(buildIdx)
  const line = stage
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('RUN npm run build'))
  expect(line, 'Dockerfile build stage must run `npm run build...`').toBeDefined()
  return line!
}

describe('Dockerfile packaging contract', () => {
  it('the repo has a Dockerfile', () => {
    expect(existsSync(resolve(REPO_ROOT, 'Dockerfile'))).toBe(true)
  })

  it('root package.json declares a build:app script that builds server + client', () => {
    const pkg = rootPackageJson()
    const script = pkg.scripts['build:app']
    expect(script, 'root package.json must define a `build:app` script').toBeDefined()
    expect(script).toMatch(/-w\s+server/)
    expect(script).toMatch(/-w\s+client/)
  })

  it('the Docker build uses build:app, NOT the root build (which includes www)', () => {
    const line = buildCommandLine()
    expect(line).toContain('npm run build:app')
    // The bare `npm run build` also builds the www marketing site, whose
    // dependencies are deliberately not installed in the image.
    expect(line).not.toMatch(/npm run build\s*$/)
  })

  it('the deps stage copies the package.json of every workspace build:app needs', () => {
    const stage = depsStage()
    for (const workspace of ['shared', 'server', 'client']) {
      expect(
        stage,
        `deps stage must copy ${workspace}/package.json so npm ci installs it`,
      ).toMatch(new RegExp(`COPY\\s+${workspace}/package\\.json`))
    }
  })

  it('the deps stage does NOT install the www workspace (astro is not needed in the image)', () => {
    const stage = depsStage()
    expect(stage).not.toMatch(/COPY\s+www\/package\.json/)
  })

  it('www is a workspace in the repo but is excluded from the image build', () => {
    const pkg = rootPackageJson()
    expect(pkg.workspaces).toContain('www')
    // ...and the root `build` (which the Docker image must not use) is
    // the one that would pull it in.
    expect(pkg.scripts.build).toMatch(/-w\s+www/)
  })

  it('.dockerignore excludes the www workspace build artifacts and node_modules', () => {
    const ignore = readRepoFile('.dockerignore')
    for (const entry of ['www/node_modules', 'www/dist', 'www/.astro']) {
      expect(ignore, `.dockerignore must exclude ${entry}`).toContain(entry)
    }
  })

  it('the runtime stage ships the server bundle, the dashboard bundle and the CLI', () => {
    const docker = dockerfile()
    const runtimeIdx = docker.indexOf('AS runtime')
    expect(runtimeIdx).toBeGreaterThan(-1)
    const stage = docker.slice(runtimeIdx)
    expect(stage).toContain('/app/server/dist')
    expect(stage).toContain('/app/client/dist')
    expect(stage).toContain('/app/bin')
    // The www marketing site is deployed separately as a static site.
    expect(stage).not.toContain('/app/www/dist')
  })

  it('the runtime stage keeps the SQLite data volume and the healthcheck', () => {
    const docker = dockerfile()
    const stage = docker.slice(docker.indexOf('AS runtime'))
    expect(stage).toContain('VOLUME ["/app/server/data"]')
    expect(stage).toContain('HEALTHCHECK')
    expect(stage).toContain('/api/ping')
  })

  it('the server entry point path matches what tsc actually emits', () => {
    // The server tsconfig must NOT use `rootDirs` (which merges
    // ./src and ../shared into a virtual root and makes tsc emit to
    // dist/server/src/...) and must pin `rootDir` to ./src so the output
    // is flat at dist/index.js.
    //
    // This matters: `server/package.json` start, the Dockerfile CMD and
    // the README all say `server/dist/index.js`. While the build emitted
    // dist/server/src/index.js, `docker run` crashed on start with
    // "Cannot find module" — and locally it silently ran a months-old
    // stale dist/index.js left over from before shared/ became a
    // workspace.
    const tsconfig = JSON.parse(readRepoFile('server/tsconfig.json')) as {
      compilerOptions: Record<string, unknown>
      include: string[]
    }
    expect(tsconfig.compilerOptions.rootDirs).toBeUndefined()
    expect(tsconfig.compilerOptions.rootDir).toBe('./src')
    expect(tsconfig.include).toEqual(['src/**/*'])
  })

  it('the shared workspace is a declaration-only package', () => {
    // shared/types.ts was renamed to shared/types.d.ts so tsc treats it
    // as a declaration file: never emitted, never included in the
    // output layout. It is types-only (no runtime exports), so nothing
    // imports it at runtime.
    expect(existsSync(resolve(REPO_ROOT, 'shared/types.d.ts'))).toBe(true)
    expect(existsSync(resolve(REPO_ROOT, 'shared/types.ts'))).toBe(false)
    const sharedPkg = JSON.parse(readRepoFile('shared/package.json')) as {
      main: string
      types: string
    }
    expect(sharedPkg.types).toBe('./types.d.ts')
    expect(sharedPkg.main).toBe('./types.d.ts')
  })

  it('the server start script and the Dockerfile CMD agree on the entry point', () => {
    const serverPkg = JSON.parse(readRepoFile('server/package.json')) as {
      scripts: Record<string, string>
    }
    expect(serverPkg.scripts.start).toBe('node dist/index.js')

    const docker = dockerfile()
    const stage = docker.slice(docker.indexOf('AS runtime'))
    expect(stage).toContain('CMD ["node", "server/dist/index.js"]')
  })
})
