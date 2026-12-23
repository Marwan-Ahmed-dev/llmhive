# Deploying llmhive

Everything below runs the **same** Docker image the README already
documents. One container serves the API, the dashboard, and the MCP
server on a single port (`3001`).

## Before you start — the two things that will bite you

### 1. `ENCRYPTION_KEY` is required in production

The server stores every provider API key encrypted with AES-256-GCM.
In production there is **no fallback**: if `ENCRYPTION_KEY` is missing
or malformed the server refuses to boot.

It must be **exactly 64 hex characters** (32 bytes):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> **Lose this key and you lose the stored provider keys.** They cannot
> be decrypted by anything else — not even by you. Store it in a
> password manager, not just in the platform's secret store.
>
> It must be **stable** across restarts. Changing it makes every stored
> key undecryptable.

### 2. The SQLite database needs a persistent volume

The database lives at `/app/server/data/freeapi.db` inside the
container. Without a volume mounted at `/app/server/data`, every
redeploy wipes the database — and every encrypted provider key with it.

All three templates below mount a volume at exactly that path.

---

## One-time setup: make the image publicly pullable

The published image lives at `ghcr.io/marwan-ahmed-dev/freellmapi`.
A GHCR package created by a workflow starts out **private**, so
`docker pull` fails for anyone without a GitHub token — which defeats
the whole point of the templates below.

Make it public once:

1. Open <https://github.com/users/Marwan-Ahmed-dev/packages/container/freellmapi/settings>
2. Scroll to **Danger Zone** → **Change visibility** → **Make public**
3. Confirm

That's it — once a package is public it stays public across later
pushes, so this only has to be done once. The Docker workflow checks
after every publish and warns in the run log if the package has gone
private again.

> It can't be automated from the workflow: per GitHub's REST API docs,
> managing package visibility requires a classic personal access token.
> The workflow's own `GITHUB_TOKEN` gets a 404 on that endpoint.

---

## Fly.io — recommended (free allowance, actually 24/7)

As of November 2026, Fly.io's Free plan includes a **$1 one-time credit (7 days)**
without a card, and **$5/month in usage credit** once a card is added (up to 3
machines). A 256 MB `shared-cpu-1x` machine (~$2.19/mo) plus a 1 GB persistent
volume fits comfortably inside the monthly credit. llmhive idles at ~40 MB, so
this stays free and always on.

```bash
# 1. install the CLI and authenticate
curl -L https://fly.io/install.sh | sh
fly auth login

# 2. create the app from the committed config
fly launch --copy-config --no-deploy

# 3. create the persistent volume FIRST (the config references it)
fly volumes create llmhive_data --size 1

# 4. set the encryption key as a secret (not in fly.toml)
fly secrets set ENCRYPTION_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

# 5. deploy
fly deploy
```

Then open `https://<your-app>.fly.dev/dashboard`.

**24/7:** `fly.toml` sets `auto_stop_machines = "off"` and
`min_machines_running = 1`, so Fly will not park the machine. Without
those two lines Fly stops it after a few idle minutes and cold-starts
on the next request — which shows up as random 502s and multi-second
first-token latency for whatever tool is pointed at the proxy.

---

## Railway — easiest UI, ~$5/month of free credit

```bash
npm i -g @railway/cli
railway login
railway init
railway up
```

Then, in the Railway dashboard (**Variables** tab):

| Key | Value |
|---|---|
| `ENCRYPTION_KEY` | 64 hex chars (see above) |
| `NODE_ENV` | `production` |
| `PORT` | `3001` |
| `DASHBOARD_ORIGINS` | *(optional)* comma-separated allowed origins |

Attach a volume: **Settings → Volumes → Add Volume**, mount path
`/app/server/data`, size 1 GB.

Or from the CLI:

```bash
railway variables set ENCRYPTION_KEY=<64-hex> --service llmhive
railway variables set NODE_ENV=production --service llmhive
railway variables set PORT=3001 --service llmhive
railway add --volume llmhive-data:/app/server/data --service llmhive
```

**24/7:** `railway.json` sets `deploy.sleepApplication = false`, which
keeps the service running. Railway's free tier is a $5/month credit —
enough for this app, but not unlimited.

> `railway.json` cannot carry environment variables or volumes (it is a
> committed file — secrets must never go in it), so those are set
> through the dashboard or CLI as shown above.

---

## Render — nice UI, but the free tier sleeps

Push the repo to GitHub, then **New → Blueprint** and point at the
repository. Render picks up `render.yaml` and creates the service plus
the persistent disk. Set `ENCRYPTION_KEY` in the dashboard when it
prompts (Render cannot generate it — the server needs exactly 64 hex
characters, and Render's `generateValue` helper produces an arbitrary
string the server would reject at boot).

> **The free tier is not 24/7.** Render's free web services **spin down
> after ~15 minutes of inactivity** and cold-start on the next request
> — expect 30-60s of latency and a brief window where the service is
> restarting. If you need the proxy to answer instantly at 3am, use
> Fly.io or a $4 VPS instead. A paid Render instance does not sleep.

---

## Oracle Cloud Always Free — free forever, actually 24/7

This is the only genuinely-free option that never sleeps and never
expires. Oracle's "Always Free" tier includes:

- 1 Ampere A1 VM: **4 OCPU, 24 GB RAM** (wildly more than llmhive needs)
- 200 GB block storage
- a public IPv4 address

There is no one-click deploy; here is the whole thing.

### Provision the VM

1. <https://www.oracle.com/cloud/free/> → *Start for free* (a credit
   card is required for verification, nothing is charged as long as you
   stay inside the Always Free allowances).
2. Choose **Create a free instance** → **Ampere A1** → 4 OCPU / 24 GB.
3. **Download the SSH key** when prompted — you cannot log in without it.
4. In *Networking*, add a **VCN security rule**: TCP port **3001**,
   source `0.0.0.0/0`.

### Install and run

```bash
ssh -i ~/ssh-oci-key ubuntu@<your-instance-ip>

sudo apt-get update && sudo apt-get install -y docker.io docker-compose-plugin
sudo systemctl enable --now docker

# mount the volume (200 GB block storage is already attached at /dev/sdb)
sudo mkfs.ext4 /dev/sdb
sudo mkdir -p /mnt/llmhive
sudo mount /dev/sdb /mnt/llmhive
echo '/dev/sdb /mnt/llmhive ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab

# run it
sudo docker run -d --name llmhive --restart unless-stopped \
  -p 3001:3001 \
  -v /mnt/llmhive:/app/server/data \
  -e NODE_ENV=production \
  -e PORT=3001 \
  -e ENCRYPTION_KEY=<64-hex-chars> \
  ghcr.io/marwan-ahmed-dev/freellmapi:latest
```

### Put HTTPS in front of it

Point a domain at the instance's IP and use Caddy — it gets a Let's
Encrypt certificate automatically:

```bash
sudo apt-get install -y caddy
```

`/etc/caddy/Caddyfile`:

```
llmhive.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

```bash
sudo systemctl enable --now caddy
```

Caddy needs port 80/443 open in the security rule too.

### Update later

```bash
sudo docker pull ghcr.io/marwan-ahmed-dev/freellmapi:latest
sudo docker stop llmhive && sudo docker rm llmhive
# re-run the docker run command above
```

---

## Google Cloud Compute Engine (`e2-micro` Always Free)

Google Cloud's Always Free tier includes one **`e2-micro` VM** (`2` shared vCPU,
`1 GB` RAM) plus **30 GB** standard persistent disk in `us-west1`, `us-central1`,
or `us-east1`. Card verification is required, and it stays free as long as you
stay inside the Always Free quota.

```bash
# On the e2-micro VM (Ubuntu 24.04 / Debian 12)
curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash
```

Add HTTPS with Caddy or a Cloudflare Tunnel if exposing it publicly.

---

## Zero-card self-hosting (Cloudflare Tunnel + Android / Raspberry Pi)

If you do not want to attach a credit card to a cloud provider, run llmhive
locally and optionally expose it securely over HTTPS via **Cloudflare Tunnel**
(`cloudflared`) without opening router ports:

- **Android phone / tablet (Termux):** see [docs/termux.md](../docs/termux.md) for
  the native Node setup, `better-sqlite3` workaround, and wake-lock settings.
- **Raspberry Pi / mini PC:** run `scripts/install.sh` (Node 20+ or Docker Compose),
  then bind `cloudflared tunnel` to `http://127.0.0.1:3001`.

---

## Verify a deployment

Whatever you deployed, check it in this order:

```bash
# 1. is it alive?
curl -fsS https://<your-host>/api/ping
# {"status":"ok","timestamp":"..."}

# 2. does the dashboard load?
curl -fsSI https://<your-host>/dashboard | head -1

# 3. does the MCP server answer?
curl -fsS https://<your-host>/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}'
# {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"llmhive",...}}}
```

A `401` from `/v1/models` is expected — that endpoint needs the unified
API key.

---

## Which one should you pick? (2026 summary)

| Platform | Cost | Card? | Persistent disk? | 24/7? | Notes |
|---|---|---|---|---|---|
| **Oracle Always Free** | Free forever | Yes (verify) | ✅ 200 GB block | ✅ Yes | Best free 24/7 option (Arm A1 up to 4 OCPU / 24 GB RAM). Watch regional capacity limits and occasional idle reclamation. |
| **GCP `e2-micro` Always Free** | Free forever | Yes (verify) | ✅ 30 GB disk | ✅ Yes | Always-on VM in `us-west1`, `us-central1`, or `us-east1`. |
| **Fly.io Free plan** | `$1` (7d) no card / `$5/mo` credit w/ card | Optional | ✅ 1 GB volume fits | ✅ Yes | Updated Nov 2026. `shared-cpu-1x` 256 MB (~`$2.19/mo`) + volume stays under `$5/mo`. |
| **Render free** | Free (750 hrs/mo) | No | ❌ Ephemeral disk | ❌ Sleeps after 15 min | Cold starts 30–60s; SQLite DB wiped on redeploy/restart. Testing only. |
| **Koyeb free** | Free (1× 512 MB) | Varies | ❌ No volumes | ❌ Sleeps after 1h | Good for stateless tests only. |
| **Railway free** | `$5` trial / `$1–$5/mo` credit | Varies | ✅ Paid volume | ⚠️ Credit-limited | Easiest UI; check current trial credit terms. |
| **SnapDeploy / Back4app** | Free tier | No | ❌ Ephemeral | ❌ Auto-sleeps | SnapDeploy 100 hrs/mo (60–90s wake); Back4app 0.25 CPU / 256 MB. |
| **Termux / Raspberry Pi + CF Tunnel** | `$0` (your hardware) | No | ✅ Local storage | ✅ Yes | Best zero-card 24/7 option. |

> **Note:** Hugging Face Docker/Gradio Spaces require a paid plan as of December 2026. For a no-headache paid alternative, any ~$4/mo VPS (Hetzner/Contabo) gives predictable RAM, persistent disk, and zero free-tier surprises.

If you want genuinely free 24/7 cloud hosting with persistent SQLite storage, pick **Oracle Always Free** (forever, largest VM), **GCP `e2-micro` Always Free**, or **Fly.io** (easiest CLI with `$5/mo` credit).
