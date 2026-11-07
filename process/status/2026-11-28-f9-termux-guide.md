# F9 — Android / Termux install guide (2026-11-28)

**Goal:** Give Android users a real installation path. Termux has no
Docker daemon without root, so the native Node path is the *only* option
there — the guide is load-bearing, not a nice-to-have.

**Result:** `docs/termux.md`, linked from the README, with 9 contract
tests pinning the facts that are easy to get wrong and expensive to
discover at 1am on a phone.

---

## Why this needed research, not recall

`better-sqlite3` is a native module and Termux's Node targets
**Android's bionic libc**, not glibc. The prebuilt `linux-arm64`
binaries don't load, so it compiles from source — and the compile
fails with one of two distinct errors:

```
gyp: Undefined variable android_ndk_path in binding.gyp
```

Android's `common.gypi` includes a reference to `android_ndk_path`,
which upstream `better-sqlite3` never defines because it doesn't need
it on a normal Linux box. Or:

```
ModuleNotFoundError: No module named 'distutils'
```

Termux ships Python 3.14, which removed `distutils`, and older nested
`node-gyp` copies still import it.

**The fix** is the Termux-patched fork
(`@mmmbuto/better-sqlite3-termux`, v `12.8.0-termux.0`), aliased under
the upstream package name so the project's
`import Database from 'better-sqlite3'` needs no code change:

```bash
npm pkg set dependencies.better-sqlite3="npm:@mmmbuto/better-sqlite3-termux@12.8.0-termux.0" -w server
```

The fork tracks upstream and adds exactly one thing: a harmless default
for `android_ndk_path`. Its documented production path is
`npm install --omit=dev` — some of upstream's *dev* dependencies pull in
the older `node-gyp` that needs `distutils`.

## Other things the guide gets right

**`nodejs-lts` is Node 20, which went EOL in April 2026.** Termux's
`nodejs-lts` package is stuck on it. The guide says use `pkg install
nodejs` (current) and verify with `node --version`.

**`/sdcard` is a FUSE mount** — no symlinks, no strict execution
permissions, unreliable file locking. SQLite's WAL mode breaks there.
The guide is emphatic: clone into `$HOME` (internal storage), never
`termux-setup-storage` → `/sdcard`, and keep the database there too.

**Android kills background processes** via three separate mechanisms:
battery optimization, the phantom-process killer (Android 12+), and the
CPU wakelock. All three are covered, because "it worked and then died
overnight" is the symptom.

**`tmux`** is the practical way to keep the server alive across
Termux being swiped from the recents list.

**LAN access** needs `HOST=0.0.0.0` plus two Android caveats: the
per-app network restriction ("Allow unrestricted") and the fact that
guest Wi-Fi networks often block client-to-client traffic.

## Honesty about the verification

The guide states plainly that the repo's CI runs on Linux and **has not
tested this path on a physical device**. A guide that implies CI
coverage it does not have is worse than one that admits the gap — and
the contract test pins that admission so it can't quietly disappear.

## Contract test — `server/src/__tests__/docs/termux-guide.test.ts` (9)

Pins the load-bearing facts:

- the guide exists and is linked from the README
- it says Docker is not available on Termux
- it points at the patched fork under an npm alias (with the exact
  `npm pkg set` command)
- it warns that `nodejs-lts` is Node 20 and EOL
- it warns against putting the database on `/sdcard`, and mentions FUSE
- it covers battery optimization, the phantom-process killer, and
  `termux-wake-lock`
- it documents `HOST=0.0.0.0` and `wlan0` for LAN access
- it documents the `/api/ping` and `/mcp` verification steps
- it admits the path is not device-tested

---

## Verification

| Check | Result |
|---|---|
| Termux guide contract tests | **9 passed / 0 failed** |
| Server tests | 129 files passed (including the new file) |
| CI | runs the new file automatically via `npm test` |
