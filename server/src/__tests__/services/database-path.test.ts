import { describe, it, expect, afterEach, vi } from 'vitest'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * DATABASE_PATH override (2026-11-05).
 *
 * The SQLite file used to live at a fixed path (`server/data/freeapi.db`),
 * resolved from the module's own directory. Two things wanted it to be
 * configurable:
 *
 *   1. Operators who mount the data volume somewhere other than
 *      `/app/server/data` (the deploy templates use that path, but a
 *      hand-rolled `docker run` might not).
 *   2. The end-to-end suite, which needs a throwaway database so a test
 *      run never touches the developer's real one.
 *
 * The path is resolved at module load, so the test has to re-import the
 * module with a fresh registry.
 */

const ORIGINAL = process.env.DATABASE_PATH

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.DATABASE_PATH
  else process.env.DATABASE_PATH = ORIGINAL
  vi.resetModules()
})

describe('DATABASE_PATH', () => {
  it('defaults to server/data/freeapi.db when the env var is absent', async () => {
    delete process.env.DATABASE_PATH
    vi.resetModules()
    const mod = await import('../../db/index.js')
    expect(mod.DB_PATH.endsWith(resolve('data/freeapi.db'))).toBe(true)
  })

  it('resolves DATABASE_PATH against the process working directory', async () => {
    const target = resolve(tmpdir(), 'llmhive-dbpath-test', 'custom.db')
    process.env.DATABASE_PATH = target
    vi.resetModules()
    const mod = await import('../../db/index.js')
    expect(mod.DB_PATH).toBe(target)
  })

  it('an absolute DATABASE_PATH is used verbatim', async () => {
    const target = resolve(tmpdir(), 'llmhive-dbpath-test', 'abs.db')
    process.env.DATABASE_PATH = target
    vi.resetModules()
    const mod = await import('../../db/index.js')
    expect(mod.DB_PATH).toBe(target)
  })

  it('initDb writes to the configured path', async () => {
    const dir = resolve(tmpdir(), 'llmhive-dbpath-test')
    const target = resolve(dir, 'written.db')
    process.env.DATABASE_PATH = target
    vi.resetModules()
    const mod = await import('../../db/index.js')
    const db = mod.initDb()
    expect(existsSync(target)).toBe(true)
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
})
