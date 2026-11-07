import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * F9 (2026-11-28) — Android / Termux install guide.
 *
 * The guide is the only installation path for Android: Termux has no
 * Docker daemon without root, so the native Node path is the ONLY
 * option there. That makes the guide load-bearing — if it is wrong,
 * Android users have nothing.
 *
 * These specs pin the facts that are easy to get wrong and expensive
 * to discover at 1am on a phone:
 *
 *   - `better-sqlite3` does NOT build on Termux upstream. It needs
 *     the patched fork, aliased under the upstream package name.
 *   - `nodejs-lts` on Termux is Node 20, which is EOL.
 *   - `/sdcard` is FUSE — SQLite's locking breaks there.
 *   - Android's battery optimizer and phantom-process killer will
 *     silently kill a background server.
 */

const REPO_ROOT = resolve(__dirname, '../../../..')

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8')
}

const GUIDE = 'docs/termux.md'

describe('Termux guide', () => {
  it('exists and is linked from the README', () => {
    expect(existsSync(resolve(REPO_ROOT, GUIDE))).toBe(true)
    const readme = readRepoFile('README.md')
    expect(readme).toContain('docs/termux.md')
  })

  it('says that Docker is not available on Termux', () => {
    const guide = readRepoFile(GUIDE)
    // Docker needs a daemon, and Termux has none without root. Saying
    // otherwise sends people down a dead end.
    expect(guide).toMatch(/not available/i)
    expect(guide).toMatch(/docker/i)
  })

  it('points at the Termux-patched better-sqlite3 fork under an npm alias', () => {
    const guide = readRepoFile(GUIDE)
    // Upstream better-sqlite3 fails to compile on Termux (bionic, and
    // the missing android_ndk_path / distutils problems). The alias
    // keeps the import name so the project needs no code change.
    expect(guide).toContain('better-sqlite3-termux')
    expect(guide).toMatch(/npm:@mmmbuto\/better-sqlite3-termux/)
    expect(guide).toMatch(/npm pkg set/)
  })

  it('warns that nodejs-lts is Node 20 and EOL', () => {
    const guide = readRepoFile(GUIDE)
    expect(guide).toMatch(/nodejs-lts/)
    expect(guide).toMatch(/end-of-life|EOL/i)
  })

  it('warns against putting the database on /sdcard', () => {
    const guide = readRepoFile(GUIDE)
    // /sdcard is a FUSE mount: no symlinks, no strict exec permissions,
    // unreliable file locking. SQLite WAL breaks there.
    expect(guide).toMatch(/\/sdcard/)
    expect(guide).toMatch(/FUSE/)
  })

  it('covers the Android background-process killers', () => {
    const guide = readRepoFile(GUIDE)
    expect(guide).toMatch(/battery optimization/i)
    expect(guide).toMatch(/phantom/i)
    expect(guide).toMatch(/termux-wake-lock/)
  })

  it('documents how to reach it from the LAN', () => {
    const guide = readRepoFile(GUIDE)
    expect(guide).toContain('HOST=0.0.0.0')
    expect(guide).toMatch(/wlan0/)
  })

  it('documents the verification steps', () => {
    const guide = readRepoFile(GUIDE)
    expect(guide).toContain('/api/ping')
    expect(guide).toContain('/mcp')
  })

  it('is honest that it has not been tested on a physical device', () => {
    // A guide that implies CI coverage it does not have is worse than
    // one that admits the gap.
    const guide = readRepoFile(GUIDE)
    expect(guide).toMatch(/not.{0,40}tested|has \*\*not\*\*|CI runs on Linux/i)
  })
})
