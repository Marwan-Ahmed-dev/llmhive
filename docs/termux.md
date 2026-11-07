# Running llmhive on Android (Termux)

Self-host the proxy on an Android phone or tablet — handy as a
always-on fallback box, a sidecar for a local network, or a way to
keep one shared endpoint reachable without a VPS.

> **Scope note.** This guide is written against the Termux-patched
> `better-sqlite3` fork's documented steps and Android's documented
> platform constraints. The repo's CI runs on Linux and has **not**
> tested this path on a physical device. Expect to spend an evening
> on the first run; after that it is just a `tmux` session.

---

## What is and isn't available

| | |
|---|---|
| **Docker** | ❌ Not available. Termux has no Docker daemon without root. Use the native Node path below. |
| **API + dashboard + MCP** | ✅ All three — they are one Node process on one port. |
| **SQLite** | ⚠️ Needs a Termux-patched `better-sqlite3` (see below). |
| **Persistent storage** | ✅ Keep it in Termux's **internal** storage. Never on `/sdcard` (see below). |

---

## 1. Install Termux correctly

Get it from **F-Droid** or the official GitHub releases — the Play
Store version is unmaintained and runs an ancient Node.

```bash
pkg update && pkg upgrade -y
```

Install the toolchain:

```bash
pkg install nodejs python build-essential git
```

> **Use `nodejs`, not `nodejs-lts`.** Termux's `nodejs-lts` package is
> Node 20, which went end-of-life in April 2026. `pkg install nodejs`
> gives the current release. Verify before going further:
>
> ```bash
> node --version   # want 22.x or 24.x+
> ```

`build-essential` (clang + make) and `python` are what `node-gyp` needs
to compile the native SQLite module.

---

## 2. The `better-sqlite3` problem

This is the part that eats people. `better-sqlite3` is a native
module, and Termux's Node is built against **Android's bionic libc**,
not glibc. So the prebuilt `linux-arm64` binaries do not load — it has
to compile from source — and the compile fails with one of two
distinct errors:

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

**Fix:** use the Termux-patched fork, aliased under the upstream
package name so the project's `import Database from 'better-sqlite3'`
keeps working unchanged.

```bash
cd llmhive
npm pkg set dependencies.better-sqlite3="npm:@mmmbuto/better-sqlite3-termux@12.8.0-termux.0" -w server
```

That writes into `server/package.json`:

```json
{
  "dependencies": {
    "better-sqlite3": "npm:@mmmbuto/better-sqlite3-termux@12.8.0-termux.0"
  }
}
```

The fork tracks upstream and adds exactly one thing: a harmless
default for `android_ndk_path`.

### If the install still fails

The fork's **production** install path is `npm install --omit=dev` —
some of upstream's *dev* dependencies pull in the older `node-gyp`
that needs `distutils`. So if a full install trips over `distutils`:

```bash
# 1. production dependencies (this is where better-sqlite3 compiles)
npm install --omit=dev

# 2. now add the build tooling only
npm install --include=dev --omit=optional
```

If step 2 still tries to rebuild the native module, install the build
tools globally instead:

```bash
pkg install nodejs python build-essential
npm install -g typescript vite
```

and build with the global binaries on `PATH`.

---

## 3. Install and build

```bash
git clone https://github.com/Marwan-Ahmed-dev/llmhive.git
cd llmhive

# Apply the alias BEFORE installing (see step 2)
npm pkg set dependencies.better-sqlite3="npm:@mmmbuto/better-sqlite3-termux@12.8.0-termux.0" -w server

npm install
npm run build:app
```

> **Keep the project in Termux's internal storage.** `/sdcard` is a
> FUSE mount: no symlinks, no strict execution permissions, and
> unreliable file locking — SQLite's WAL mode breaks on it. Clone into
> `$HOME` (`/data/data/com.termux/files/home`), **not** into
> `/sdcard` via `termux-setup-storage`. The same rule applies to the
> database file (see step 5).

---

## 4. Configure and run

```bash
# A 64-hex-char key (32 bytes, AES-256). The server refuses to boot
# in production without one, and losing it means losing every stored
# provider key.
export ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=3001\n" "$ENCRYPTION_KEY" >> .env

export NODE_ENV=production
export PORT=3001
# Bind beyond loopback so other devices on the LAN can reach it.
export HOST=0.0.0.0

node server/dist/index.js
```

Then open **http://127.0.0.1:3001** in the phone's browser and
complete the first-run setup.

---

## 5. Keep the database in the right place

By default the SQLite file lives at `server/data/freeapi.db`, inside
the project directory — which is already on internal storage. Good.

If you want it elsewhere (for example, a bigger volume), point
`DATABASE_PATH` at a path **inside Termux's internal storage**:

```bash
export DATABASE_PATH="$HOME/.local/share/llmhive/freeapi.db"
mkdir -p "$(dirname "$DATABASE_PATH")"
```

Never point it at `/sdcard/...`.

---

## 6. Android's background-process killers

This is what makes "it worked and then died overnight" happen. Three
separate mechanisms will kill the server:

**a) Battery optimization.** Settings → Apps → Termux → Battery →
**Unrestricted**.

**b) The phantom-process killer (Android 12+).** Developer options →
**Phantom processes** → *Disabled* (or set "Background process
restrictions" to *at most 4 processes*).

**c) The CPU wakelock.** While the server is running:

```bash
termux-wake-lock
```

---

## 7. Keep it running

`tmux` is the practical answer — the session survives Termux being
swiped from the recents list, and you can re-attach later:

```bash
pkg install tmux

tmux new -s llm
# inside the session:
cd ~/llmhive && node server/dist/index.js
# detach: Ctrl-b, then d
# re-attach: tmux attach -t llm
```

Combine it with the wakelock:

```bash
termux-wake-lock && tmux new -s llm
```

---

## 8. Reaching it from other devices

The server binds `0.0.0.0` when you set `HOST=0.0.0.0`. Find the
phone's Wi-Fi address:

```bash
ip addr show wlan0 | grep 'inet ' | awk '{print $2}'
# e.g. 192.168.1.42/24  ->  192.168.1.42
```

Then from any device on the same Wi-Fi: **http://192.168.1.42:3001**

Two Android caveats:

- **Per-app network restrictions.** Android Settings → Apps → Termux →
  Data usage → *Allow unrestricted*.
- **Some Wi-Fi networks block client-to-client traffic** (guest
  networks often do). If the phone can reach the router but another
  device can't reach the phone, that's the network, not the server —
  test with `curl http://<phone-ip>:3001/api/ping` from the other
  device.

If you want the proxy reachable from outside your home network, put it
behind a tunnel or reverse proxy — and remember this is a
single-user proxy guarded only by the unified API key.

---

## 9. Verify

```bash
# 1. alive?
curl -fsS http://127.0.0.1:3001/api/ping
# {"status":"ok","timestamp":"..."}

# 2. the dashboard is served?
curl -fsSI http://127.0.0.1:3001/dashboard | head -1
# HTTP/1.1 200 OK

# 3. the MCP server answers?
curl -fsS http://127.0.0.1:3001/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}'
# {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"llmhive",...}}}
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `gyp: Undefined variable android_ndk_path` | Upstream `better-sqlite3` | Apply the npm alias from step 2 |
| `ModuleNotFoundError: No module named 'distutils'` | Python 3.14 removed `distutils` | `npm install --omit=dev` for the production path |
| `SQLITE_CANTOPEN` / "database is locked" | The DB is on `/sdcard` | Move it to internal storage (step 5) |
| Server dies after a few hours | Android killed the process | Steps 6a–6c |
| Works locally, not from another device | `HOST` not set, or the Wi-Fi blocks client-to-client | Step 8 |
| `npm install` is extremely slow | Compiling the native module on a phone | Expected; it is a one-time cost |
| Port 3001 already in use | Another app holds the port | `PORT=3002` and update the URLs |

---

## See also

- [deploy/README.md](../deploy/README.md) — cloud deployments (Fly.io, Railway, Render, Oracle Cloud)
- [README](../README.md) — the main project documentation
