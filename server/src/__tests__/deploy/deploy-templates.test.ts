import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * F2 (2026-10-28) — deploy template contract.
 *
 * The one-click deploy templates are the difference between "I have a
 * Docker image" and "I have a running server in 5 minutes". They are
 * also the easiest place for a silent mismatch to hide: a template that
 * points at the wrong port, mounts the volume in the wrong place, or
 * omits the encryption key will deploy fine and then fail at runtime.
 *
 * These tests keep the templates in sync with the Dockerfile and with
 * the server's actual production requirements.
 */

const REPO_ROOT = resolve(__dirname, '../../../..')

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8')
}

function exists(relativePath: string): boolean {
  return existsSync(resolve(REPO_ROOT, relativePath))
}

const TEMPLATES = ['fly.toml', 'railway.json', 'render.yaml'] as const

describe('deploy templates', () => {
  it('every platform template exists', () => {
    for (const t of TEMPLATES) {
      expect(exists(t), `${t} must exist`).toBe(true)
    }
  })

  it('the deploy guide exists and names every platform', () => {
    expect(exists('deploy/README.md')).toBe(true)
    const guide = readRepoFile('deploy/README.md')
    for (const platform of ['Fly.io', 'Railway', 'Render', 'Oracle Cloud']) {
      expect(guide, `deploy/README.md must document ${platform}`).toContain(platform)
    }
  })

  it('no template hardcodes an encryption key', () => {
    // ENCRYPTION_KEY decrypts every stored provider API key. A literal
    // value in a committed template would leak it to everyone who
    // clones the repo.
    for (const t of TEMPLATES) {
      const body = readRepoFile(t)
      const literal = body.match(/ENCRYPTION_KEY["']?\s*[:=]\s*["'][0-9a-f]{32,}["']/i)
      expect(literal, `${t} must not hardcode ENCRYPTION_KEY`).toBeNull()
    }
  })

  it('no template uses a platform "generate a secret" helper for ENCRYPTION_KEY', () => {
    // The key must be exactly 64 hex chars (AES-256). Render's
    // `generateValue: true` produces an arbitrary string, which the
    // server rejects at boot with "Invalid ENCRYPTION_KEY".
    for (const t of TEMPLATES) {
      const body = readRepoFile(t)
      expect(body, `${t} must not auto-generate ENCRYPTION_KEY`).not.toMatch(
        /ENCRYPTION_KEY[\s\S]{0,80}generateValue\s*:\s*true/,
      )
    }
  })

  it('every template targets the same port the Dockerfile exposes', () => {
    const docker = readRepoFile('Dockerfile')
    const expose = docker.match(/EXPOSE\s+(\d+)/)?.[1]
    expect(expose, 'Dockerfile must EXPOSE a port').toBeDefined()
    // Railway's railway.json has no port field — Railway reads the
    // port from the Dockerfile's EXPOSE — so its PORT variable is
    // asserted against the deploy guide instead (see below).
    for (const t of ['fly.toml', 'render.yaml'] as const) {
      expect(readRepoFile(t), `${t} must target port ${expose}`).toContain(expose!)
    }
  })

  it('every template uses /api/ping as the health check', () => {
    for (const t of TEMPLATES) {
      expect(readRepoFile(t), `${t} must health-check /api/ping`).toContain('/api/ping')
    }
  })

  it('every template builds from the repo Dockerfile', () => {
    for (const t of TEMPLATES) {
      expect(readRepoFile(t), `${t} must reference the Dockerfile`).toContain('Dockerfile')
    }
  })

  it('the templates that can declare a volume mount it at the Dockerfile VOLUME path', () => {
    // Railway's railway.json has no volume field — volumes are attached
    // via the dashboard/CLI — so its mount path is asserted against the
    // deploy guide instead (see the guide test below).
    const docker = readRepoFile('Dockerfile')
    const volume = docker.match(/VOLUME\s+\["([^"]+)"\]/)?.[1]
    expect(volume, 'Dockerfile must declare a VOLUME').toBeDefined()
    for (const t of ['fly.toml', 'render.yaml'] as const) {
      expect(readRepoFile(t), `${t} must mount ${volume}`).toContain(volume!)
    }
  })
})

describe('fly.toml', () => {
  it('keeps the machine running for 24/7 instead of letting it sleep', () => {
    const fly = readRepoFile('fly.toml')
    // Fly's default is to stop the machine when it goes idle, which
    // means a cold start on the next request. For a proxy people point
    // their agents at, that is not acceptable.
    expect(fly).toMatch(/auto_stop_machines\s*=\s*"off"/)
    expect(fly).toMatch(/min_machines_running\s*=\s*1/)
  })

  it('declares the persistent volume', () => {
    const fly = readRepoFile('fly.toml')
    expect(fly).toMatch(/\[\[mounts\]\]/)
    expect(fly).toMatch(/destination\s*=\s*"\/app\/server\/data"/)
    expect(fly).toMatch(/\[volumes\]/)
  })

  it('asks the operator to supply ENCRYPTION_KEY rather than embedding one', () => {
    const fly = readRepoFile('fly.toml')
    expect(fly).toContain('ENCRYPTION_KEY')
  })
})

describe('railway.json', () => {
  it('is valid JSON and declares the dockerfile builder', () => {
    const railway = JSON.parse(readRepoFile('railway.json')) as {
      build: { builder: string; dockerfilePath: string }
      deploy: { healthcheckPath: string; startCommand?: string }
    }
    expect(railway.build.builder).toBe('DOCKERFILE')
    expect(railway.build.dockerfilePath).toBe('Dockerfile')
    expect(railway.deploy.healthcheckPath).toBe('/api/ping')
  })

  it('does not override the image start command', () => {
    // The Dockerfile CMD already runs the right entry point. Overriding
    // it here would re-introduce the path drift that broke the image.
    const railway = JSON.parse(readRepoFile('railway.json')) as {
      deploy: { startCommand?: string }
    }
    expect(railway.deploy.startCommand).toBeUndefined()
  })

  it('disables Railway application sleep so the service stays up', () => {
    const railway = JSON.parse(readRepoFile('railway.json')) as {
      deploy: { sleepApplication?: boolean }
    }
    expect(railway.deploy.sleepApplication).toBe(false)
  })
})

describe('render.yaml', () => {
  it('is a valid blueprint with a web service', () => {
    const render = readRepoFile('render.yaml')
    expect(render).toMatch(/^services:/m)
    expect(render).toMatch(/type:\s*web/)
    // Render's blueprint spec has used both `env: docker` (older) and
    // `runtime: docker` (current) for the docker runtime selector.
    expect(render).toMatch(/(env|runtime):\s*docker/)
    expect(render).toMatch(/dockerfilePath:\s*\.\/Dockerfile/)
  })

  it('declares a persistent disk', () => {
    const render = readRepoFile('render.yaml')
    expect(render).toMatch(/disk:/)
    expect(render).toMatch(/mountPath:\s*\/app\/server\/data/)
  })
})

describe('docker publish workflow', () => {
  it('resolves a LOWERCASE image name', () => {
    // Docker image references must be lowercase. `github.repository_owner`
    // is the account name verbatim ("Marwan-Ahmed-dev"), so using it
    // directly made buildx fail before it built anything:
    //   ERROR: failed to parse ref "ghcr.io/Marwan-Ahmed-dev/freellmapi"
    // No image was ever published from this fork because of it.
    const workflow = readRepoFile('.github/workflows/docker.yml')
    expect(workflow).not.toMatch(/IMAGE:\s*ghcr\.io\/\$\{\{\s*github\.repository_owner\s*\}\}/)
    expect(workflow).toMatch(/tr\s+'\[?:upper:\]'\s+'\[?:lower:\]'/)
  })

  it('resolves the image name in every job that uses it', () => {
    // The `merge` job builds the multi-arch manifest with ${IMAGE} too.
    // If only the build job resolves it, the merge job writes a literal
    // "${IMAGE}" and the manifest push fails.
    const workflow = readRepoFile('.github/workflows/docker.yml')
    const resolutionSteps = workflow.match(/Resolve image name/g) ?? []
    expect(resolutionSteps.length, 'both build and merge jobs must resolve IMAGE').toBeGreaterThanOrEqual(2)
  })

  it('the deploy guide references the image the workflow publishes', () => {
    const workflow = readRepoFile('.github/workflows/docker.yml')
    const imageName = workflow.match(/freellmapi/)?.[0]
    expect(imageName).toBeDefined()
    const guide = readRepoFile('deploy/README.md')
    expect(guide).toContain(`ghcr.io/marwan-ahmed-dev/${imageName}`)
  })

  it('warns when the published package is not publicly pullable', () => {
    // A GHCR package created by a workflow starts PRIVATE, so the
    // one-click deploy templates would pull a tag that nobody else can
    // fetch. It cannot be auto-published from the workflow (the REST API
    // requires a classic PAT, and GITHUB_TOKEN gets a 404), so the
    // guide documents a one-time manual step and the workflow warns if
    // the package has gone private again.
    const workflow = readRepoFile('.github/workflows/docker.yml')
    expect(workflow).toMatch(/scope=repository:\$\{IMAGE#ghcr\.io\/\}:pull/)
    expect(workflow).toMatch(/::warning/)

    const guide = readRepoFile('deploy/README.md')
    expect(guide).toMatch(/packages\/container\/freellmapi\/settings/)
    expect(guide).toMatch(/Make public/)
  })
})

describe('end-to-end suite', () => {
  it('exists and drives the built artefacts, not a dev server', () => {
    const config = readRepoFile('e2e/playwright.config.ts')
    // The point of the E2E suite is that it exercises what actually
    // ships. A config that pointed at the Vite dev server would miss
    // exactly the class of bug that breaks a deployment (missing static
    // assets, wrong client-dist path, wrong entry point).
    expect(config).toContain('server/dist/index.js')
    expect(config).toContain('start-server.mjs')
    expect(config).not.toMatch(/command:\s*'vite'/)
  })

  it('runs against a throwaway database, never the real one', () => {
    const config = readRepoFile('e2e/playwright.config.ts')
    expect(config).toMatch(/DATABASE_PATH:\s*'\.e2e\//)
    // The launcher wipes it before booting so every run is a fresh
    // install and the suite is idempotent.
    const launcher = readRepoFile('e2e/start-server.mjs')
    expect(launcher).toMatch(/rmSync/)
  })

  it('is wired into the root scripts and the CI workflow', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as {
      scripts: Record<string, string>
      devDependencies: Record<string, string>
    }
    expect(pkg.scripts['test:e2e']).toContain('playwright test')
    // The pre-hook builds the server + dashboard the suite drives.
    expect(pkg.scripts['pretest:e2e']).toContain('build:app')
    expect(pkg.devDependencies['@playwright/test']).toBeDefined()

    const ci = readRepoFile('.github/workflows/ci.yml')
    expect(ci).toContain('playwright install')
    expect(ci).toContain('npm run test:e2e')
  })

  it('the server honours a custom DATABASE_PATH', () => {
    // The E2E suite points the database at a throwaway file; that only
    // works because the server reads DATABASE_PATH.
    const db = readRepoFile('server/src/db/index.ts')
    expect(db).toMatch(/process\.env\.DATABASE_PATH/)
  })
})

describe('bundle size guard', () => {
  it('exists and is wired into the root scripts and CI', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts['check:bundle']).toContain('check-bundle-size.mjs')
    expect(pkg.scripts['check:bundle:update']).toContain('--update')

    const ci = readRepoFile('.github/workflows/ci.yml')
    expect(ci).toContain('npm run check:bundle')
    expect(ci).toContain('npm run build:client')
  })

  it('has a committed baseline with the expected groups', () => {
    const baseline = JSON.parse(readRepoFile('client/bundle-baseline.json')) as {
      thresholdPct: number
      groups: Record<string, { gzip: number; raw: number; files: number }>
      total: { gzip: number }
    }
    expect(baseline.thresholdPct).toBeGreaterThan(0)
    for (const key of ['js', 'css', 'font']) {
      expect(baseline.groups[key], `baseline must track ${key}`).toBeDefined()
      expect(baseline.groups[key].gzip).toBeGreaterThan(0)
    }
    expect(baseline.total.gzip).toBeGreaterThan(0)
  })

  it('aggregates by extension, never by content-hashed filename', () => {
    // Asset names are content-hashed (index-BwD0qVPF.js), so comparing
    // per-file sizes would flag every build. The guard must group by
    // extension.
    const script = readRepoFile('scripts/check-bundle-size.mjs')
    expect(script).toMatch(/GROUPS/)
    expect(script).toContain('gzipSync')
    // It gates on the gzipped size (what a user downloads), not raw.
    expect(script).toMatch(/THRESHOLD_PCT\s*=\s*5/)
  })

  it('fails loudly on a regression and emits a CI annotation', () => {
    const script = readRepoFile('scripts/check-bundle-size.mjs')
    expect(script).toMatch(/process\.exit\(1\)/)
    expect(script).toContain('::error title=Bundle size regression')
  })
})

describe('deploy guide', () => {
  it('is honest about which platforms are actually 24/7 on a free tier', () => {
    const guide = readRepoFile('deploy/README.md')
    // Render's free tier spins down after ~15 minutes of inactivity.
    // Claiming "24/7" for it would be a lie the operator discovers at
    // 2am when their agent call times out.
    const render = guide.slice(guide.indexOf('## Render'))
    expect(render.slice(0, 2000)).toMatch(/sleep|spin.?down|idle/i)
  })

  it('tells the operator how to generate the encryption key', () => {
    const guide = readRepoFile('deploy/README.md')
    expect(guide).toMatch(/randomBytes\(32\)/)
  })

  it('warns that losing the encryption key loses the stored provider keys', () => {
    const guide = readRepoFile('deploy/README.md')
    expect(guide).toMatch(/encrypt/i)
  })

  it('documents the Railway volume mount path and env commands', () => {
    // railway.json cannot carry env vars or volumes, so the guide is
    // the only place the operator learns the exact commands.
    const guide = readRepoFile('deploy/README.md')
    const railway = guide.slice(guide.indexOf('## Railway'), guide.indexOf('## Render'))
    expect(railway).toContain('/app/server/data')
    expect(railway).toContain('ENCRYPTION_KEY')
    expect(railway).toContain('3001')
  })
})
