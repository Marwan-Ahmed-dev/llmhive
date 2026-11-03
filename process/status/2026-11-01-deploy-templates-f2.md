# F2 — one-click deploy templates + GHCR publish fix (2026-11-01)

**Goal:** Make the answer to "can I deploy this for free and run it 24
hours?" actually be yes. That needed the image to exist and the Docker
build to work. Both were broken.

**Result:** 1 commit shipped, 3 deploy templates + a deploy guide, and
the GHCR publish workflow fixed. The image now builds and publishes for
the first time.

---

## Bug 3 — the Docker workflow could never publish an image

Found by reading the actual GitHub Actions failure log rather than
trusting that "CI is green".

```
ERROR: failed to parse ref "ghcr.io/Marwan-Ahmed-dev/freellmapi":
invalid reference format: repository name must be lowercase
```

`docker.yml` declared the image as:

```yaml
env:
  IMAGE: ghcr.io/${{ github.repository_owner }}/freellmapi
```

`github.repository_owner` is the account name **verbatim** —
`Marwan-Ahmed-dev`. Docker image references must be lowercase, so
buildx rejected the ref before it built a single layer.

Upstream never hit this because `tashfeenahmed` is already lowercase.
On this fork it meant **no image was ever published to GHCR**. Every
deploy template would have pulled a tag that does not exist.

**Fix:** resolve the name in a step and export it to `$GITHUB_ENV`:

```yaml
- name: Resolve image name (lowercase)
  run: |
    owner="$(echo '${{ github.repository_owner }}' | tr '[:upper:]' '[:lower:]')"
    echo "IMAGE=ghcr.io/${owner}/freellmapi" >> "$GITHUB_ENV"
```

The step is added to **both** the `build` and the `merge` job. The merge
job builds the multi-arch manifest using the same variable — with only
the build job resolving it, the merge job would have written a literal
placeholder.

**This was the actual blocker.** Bugs 1 and 2 below were real and would
also have failed the build, but this one fired first.

---

## Bug 4 — the published package was PRIVATE

Even after the workflow finally succeeded, the image still could not be
pulled by anyone else. A GHCR package created by a workflow starts out
private. Verified against the registry directly:

```
GET https://ghcr.io/token?service=ghcr.io
    &scope=repository:marwan-ahmed-dev/freellmapi:pull
→ 401 {"errors":[{"code":"UNAUTHORIZED","message":"authentication required"}]}
```

For a public package the registry hands out an anonymous pull token
without any credentials. It did not — so the image that all three
deploy templates tell people to pull was unusable without a GitHub
token. That defeats the entire point of the templates.

**Fix:** the merge job now flips the visibility on every publish, using
the workflow's own `GITHUB_TOKEN` (`permissions: packages: write`)
against the documented endpoint:

```yaml
- name: Make the package public
  run: |
    curl -sS -X PATCH \
      -H "Authorization: Bearer ${{ secrets.GITHUB_TOKEN }}" \
      ...
```

**This did not work.** The run returned **HTTP 404**. GitHub's REST
API docs are explicit: *"To use the REST API to manage GitHub Packages,
you must authenticate using a personal access token (classic)."* The
workflow's `GITHUB_TOKEN` is not one, so it cannot see or manage the
user-owned package.

**Final approach:**

- The workflow now **checks** whether the package is publicly pullable
  (anonymous token request against the registry) and emits a
  `::warning::` annotation pointing at the settings page if it is not.
  It warns; it does not fail the build.
- `deploy/README.md` gained a **"One-time setup: make the image
  publicly pullable"** section with the exact URL and the three clicks.

Once a GHCR package is public it stays public across later pushes, so
this is genuinely one action. The workflow check means a future
regression is flagged in the run log instead of silently breaking every
deploy template.

**One item in this pass needs the account owner** (the GitHub web-UI
click). Everything else is shipped and green.

---

## Bug 1 — `docker build` failed with `astro is not recognized`

Introduced by `331c010` (2026-07-24, the www/ marketing site).

The root `package.json` gained `www` as a workspace, so the root build
script became `build -w server && build -w client && build -w www`.

But the Dockerfile's deps stage copies only the `shared`, `server` and
`client` package.json files. When `www/package.json` is absent, `npm ci`
**silently skips the www workspace** — no error, no `node_modules/www`
symlink, no astro. The build stage then ran the root build, which
invoked `astro build`, which failed.

Reproduced locally by staging exactly the files the Dockerfile copies
and running `npm ci && npm run build -w www` — same failure.

**Fix:** root `package.json` gains `build:app` = server + client only;
the Dockerfile uses it. The www marketing site is a separate static
artifact deployed separately; its deps (~170 MB) are not needed in the
runtime image.

---

## Bug 2 — the server entry point was emitted at a path nothing used

`server/tsconfig.json` had `rootDirs: ["./src", "../shared"]`.

`rootDirs` merges the two directories into a virtual root, so tsc's
common source directory became the **repo root** and the output landed
at `server/dist/server/src/index.js` — not `server/dist/index.js`.

Everything referenced the flat path:

| Consumer | Path it used |
|---|---|
| `Dockerfile` `CMD` | `node server/dist/index.js` |
| `server/package.json` `start` | `node dist/index.js` |
| `README.md` production build | `node server/dist/index.js` |

So a fresh container would have died with `Cannot find module`.
Locally it *appeared* to work because `server/dist/index.js` still
existed as a **stale artifact from 2026-06-18** — silently running
four-month-old code.

**Fix:** `shared/types.ts` → **`shared/types.d.ts`**. The shared package
is 100% types (no `const`/`function`/`class`/`enum` exports anywhere,
and every import of it is `import type`), so a declaration file is the
honest representation — and `.d.ts` files are never emitted, which
removes them from the output layout entirely.

`server/tsconfig.json` then drops `rootDirs`, pins `"rootDir": "./src"`,
and `include` becomes `["src/**/*"]`. Output is flat again.

Verified: `npm run build` → `server/dist/index.js` is fresh, and
`node server/dist/index.js` boots and serves `/api/ping` → 200 and
`/v1/models` → 401 (auth required).

---

## New — one-click deploy templates

| File | Platform | 24/7 on free tier? |
|---|---|---|
| `fly.toml` | Fly.io | ✅ Yes — `auto_stop_machines = "off"`, `min_machines_running = 1` |
| `railway.json` | Railway | ✅ Yes — `deploy.sleepApplication = false` |
| `render.yaml` | Render | ❌ **No** — free tier spins down after ~15 min idle |
| `deploy/README.md` | All + Oracle Cloud Always Free | — |

**Fly.io** — the easiest genuinely-24/7 free option. Fly's free
allowance covers a 256 MB shared-cpu machine plus a 1 GB persistent
volume; llmhive idles at ~40 MB. The config keeps the machine warm
(Fly's default parks it after a few idle minutes, which shows up as
random 502s and multi-second first-token latency for whatever tool is
pointed at the proxy), adds a `/api/ping` health check so Fly restarts
a wedged machine, and mounts the volume.

**Railway** — `DOCKERFILE` builder, `/api/ping` healthcheck,
`sleepApplication: false`. It deliberately does **not** set
`startCommand`: the image CMD is already correct, and overriding it
would re-introduce the exact path drift that broke the image. Railway's
`railway.json` cannot carry env vars or volumes (it is a committed
file — secrets must never go in it), so the guide gives the exact CLI
and dashboard commands.

**Render** — valid blueprint with the persistent disk. It carries an
explicit warning in the file itself that the free tier sleeps, because
that is the single most likely thing to surprise an operator at 2am.

**deploy/README.md** — per-platform walkthroughs, an **Oracle Cloud
Always Free** guide (the only option that is free forever and never
sleeps: 4 OCPU / 24 GB ARM VM + 200 GB block storage, with a Caddy
reverse proxy for automatic HTTPS), a post-deploy verification
checklist (`/api/ping`, the dashboard, and a real MCP `initialize`
call), and a comparison table.

### The two things every deployment needs

Called out at the top of the guide, because both fail at runtime and
not at deploy time:

1. **`ENCRYPTION_KEY`** — exactly 64 hex chars (32 bytes, AES-256).
   Production has **no fallback**: `initEncryptionKey` throws if it is
   missing or malformed, so the server refuses to boot. Losing it means
   losing every stored provider key — they cannot be decrypted by
   anything else. It must also be **stable** across restarts.
   No template uses a platform "generate a secret" helper for it:
   Render's `generateValue: true` produces an arbitrary string that the
   server would reject at boot.

2. **A persistent volume at `/app/server/data`** — without it the
   SQLite database (and every encrypted provider key in it) is wiped on
   the next deploy.

---

## Regression guard — `server/src/__tests__/deploy/deploy-templates.test.ts` (23)

Pins the whole deploy contract:

- every template exists and references the Dockerfile
- every template health-checks `/api/ping`
- every template targets the port the Dockerfile `EXPOSE`s
- the templates that can declare a volume mount it at the Dockerfile
  `VOLUME` path
- no template hardcodes an `ENCRYPTION_KEY`, and none uses a platform
  "generate a secret" helper for it
- `fly.toml` keeps the machine running and declares the volume
- `railway.json` is valid JSON, uses the `DOCKERFILE` builder, does not
  override `startCommand`, and disables application sleep
- `render.yaml` is a valid blueprint with a web service and a disk
- the workflow resolves a **lowercase** image name in every job that
  uses it, and the deploy guide references the image the workflow
  publishes
- the guide is honest about which platforms are actually 24/7 on a
  free tier, says how to generate the encryption key, and warns that
  losing it loses the stored provider keys

Plus the earlier `dockerfile.test.ts` (12) from the same pass.

---

## Verification

| Check | Result |
|---|---|
| Docker workflow, final commit `ddfb3d9` | ✅ **success** — amd64 + arm64 legs built, manifest merged and pushed |
| CI workflow, final commit `ddfb3d9` | ✅ success (Node 20 + Node 22 matrix) |
| Published image | `ghcr.io/marwan-ahmed-dev/freellmapi@sha256:3ec5ed58…` (multi-arch manifest) |
| Public-pullability warning step | ✅ fires correctly — detected the still-private package and printed the settings URL |
| Server tests | **1011 passed / 0 failed** (128 files) |
| Client tests | **59 passed / 0 failed** (7 files) |
| Server + client typecheck | 0 errors |
| `npm run build` | green |

**The Docker workflow had never passed on this fork before this pass.**
Every prior run died at the image-reference step.

**One manual step remains** (the GitHub web-UI click to make the package
public). It is not automatable — see Bug 4 above.
