# F2 (part 1) — Docker image was broken; deploy path unblocked (2026-10-28)

**Goal:** Make the project actually deployable. The user asked "can I
deploy this for free so it runs 24 hours?" — the answer depends on the
Docker image working, and it did not.

**Result:** Two independent, silent, ~2-month-old bugs found and fixed.
`docker build` had been failing since 2026-07-24. The server also
emitted its entry point at a path nothing referenced.

---

## Bug 1 — `docker build` failed: `astro is not recognized`

**Introduced:** `331c010` (2026-07-24, the www/ marketing site).

The root `package.json` gained `www` as a workspace, so the root build
script became `build -w server && build -w client && build -w www`.

But the Dockerfile's `deps` stage copies only the `shared`, `server` and
`client` package.json files. When `www/package.json` is absent, `npm ci`
**silently skips the www workspace** — no astro, no `node_modules/www`
symlink, no error.

The build stage then ran `npm run build`, which invoked `astro build`,
which failed:

```
> @llmhive/www@0.1.0 build
> astro build
'astro' is not recognized as an internal or external command
npm error code 1
```

Reproduced locally by staging exactly the files the Dockerfile copies and
running `npm ci && npm run build -w www` — same failure.

### Fix

- Root `package.json` gains `build:app` = `build -w server && build -w client`.
- The Dockerfile uses `npm run build:app`. The www marketing site is a
  separate static artifact deployed separately; its deps (~170 MB) are
  not needed in the runtime image.
- The Dockerfile carries an explicit comment explaining why www is not
  copied, so nobody "fixes" it back.

---

## Bug 2 — the server entry point was emitted at a path nothing used

**The server tsconfig had `rootDirs: ["./src", "../shared"]`.**

`rootDirs` merges the two directories into a virtual root, so tsc's
common source directory became the **repo root** and the output landed
at `server/dist/server/src/index.js` — not `server/dist/index.js`.

Everything referenced the flat path:

| Consumer | Path it used |
|---|---|
| `Dockerfile` `CMD` | `node server/dist/index.js` |
| `server/package.json` `start` | `node dist/index.js` |
| `README.md` production build | `node server/dist/index.js` |

So a fresh container would have died on start with
`Cannot find module '/app/server/dist/index.js'`.

Worse locally: `server/dist/index.js` still existed as a **stale
artifact from 2026-06-18** — months older than `server/src/index.ts`.
`npm run start` "worked" on the dev machine because it silently ran
four-month-old code, while the container had no such file.

### Fix

- `shared/types.ts` → **`shared/types.d.ts`**. The shared package is
  100% types (no `const`/`function`/`class`/`enum` exports anywhere, and
  every import of it is `import type`), so a declaration file is the
  honest representation. `.d.ts` files are never emitted, which removes
  them from the output layout entirely.
- `server/tsconfig.json`: dropped `rootDirs`, added `"rootDir": "./src"`,
  and `include` is now `["src/**/*"]`. Output is flat again:
  `server/dist/index.js`.

Verified end-to-end: `npm run build` → `server/dist/index.js` is fresh,
and `node server/dist/index.js` boots and serves `/api/ping` → 200 and
`/v1/models` → 401 (auth required).

`shared` needed no runtime output either way — the compiled server has
**zero** runtime references to `@freellmapi/shared` (all imports are
`import type`, erased at compile time).

---

## Bug 3 — `.dockerignore` missed the www workspace

`www/node_modules` was **167 MB** and `www/dist` was being copied into
the build context on every `docker build`. Added both (plus
`www/.astro`) to `.dockerignore`.

---

## Bug 4 — two cold-import test flakes

Both surfaced in the full-suite run and both were pre-existing:

| Test | Symptom | Fix |
|---|---|---|
| `lib/proxy.test.ts` — "routes through the dispatcher for an HTTP proxy" | **9164 ms**, blew the 5s timeout | `lib/proxy.ts` lazy-loads undici (`await import('undici')`); that cold ESM load of a large package regularly took 9s+. Mocked `undici` in the test → **30 ms**. The lazy-import path is still exercised, it just resolves to a stub. |
| `routes/body-limit.test.ts` — `beforeAll` | "Hook timed out in 10000ms" | The hook cold-imports `app.js` (Express + every route + every provider). Gave it a 60s hook timeout — the import is real work, not a hang. |

---

## Regression guard — `server/src/__tests__/deploy/dockerfile.test.ts` (12)

New test file that parses the Dockerfile, the two tsconfigs, the
package.json files and `.dockerignore`, and asserts:

- the repo has a Dockerfile
- root `package.json` defines `build:app` building server + client
- the Docker build uses `build:app`, **not** the root `build`
- the deps stage copies the package.json of every workspace `build:app`
  needs
- the deps stage does **not** install the www workspace
- `www` is a workspace in the repo but is excluded from the image build
- `.dockerignore` excludes `www/node_modules`, `www/dist`, `www/.astro`
- the runtime stage ships server/dist, client/dist and bin — and not
  www/dist
- the runtime stage keeps the SQLite volume and the healthcheck
- the server tsconfig has no `rootDirs` and pins `rootDir` to `./src`
- `shared/types.d.ts` exists, `shared/types.ts` does not, and the
  shared package points at the `.d.ts`
- `server/package.json` start and the Dockerfile CMD agree on
  `server/dist/index.js`

Without this file, the next workspace addition can silently break the
image again — which is exactly what happened with www.

---

## Verification

| Check | Result |
|---|---|
| Docker build sequence simulated locally (deps stage `npm ci` → `COPY . .` → `npm run build:app`) | **BUILD_EXIT=0** |
| `npm run build` (server tsc + client vite + www astro 17 pages) | green |
| `node server/dist/index.js` → `/api/ping` | **200** `{"status":"ok"}` |
| `node server/dist/index.js` → `/v1/models` | **401** (auth required) |
| Server tests | **987 passed / 0 failed** (127 files) |
| Client tests | **59 passed / 0 failed** (7 files) |
| Server typecheck | 0 errors |
| Client typecheck | 0 errors |
| Docker build | not run end-to-end (Docker Desktop not running on this machine); the exact stage sequence was simulated instead |

**Note on the last row:** Docker itself was not available locally, so
`docker build` was not executed. The three stages were replayed
faithfully in a clean temp directory (deps stage file set → `npm ci` →
source copy → `npm run build:app` → `npm prune --omit=dev`), which is
where both bugs were found and where the fix was proven. A real
`docker build` should be run once Docker Desktop is available.
