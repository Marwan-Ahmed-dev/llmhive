#!/usr/bin/env node
// Phase 12 (2026-07-12) -- `npx create-llmhive` init script.
//
// Drops a docker-compose.yml + .env scaffold into the current
// directory so an operator can have a working proxy in under a
// minute. Idempotent: existing files are NOT overwritten (the
// operator probably has opinions about them).
//
// Usage:
//   npx create-llmhive           # scaffold in cwd
//   npx create-llmhive myapp     # scaffold in ./myapp (created)
//   npx create-llmhive --help    # this help
//
// We intentionally do NOT take over `npm init` or anything that
// pulls dependencies -- the proxy has its own repo and release
// cadence. This is the smallest possible "give me a working
// llmhive" button.

import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

function help() {
  console.log(`create-llmhive -- scaffold a working llmhive proxy in seconds.

Usage:
  npx create-llmhive           # scaffold in the current directory
  npx create-llmhive <dir>     # create <dir> and scaffold inside

What you get:
  docker-compose.yml   the proxy on :8080 + the dashboard on :5173
  .env.example         ENCRYPTION_KEY + ADMIN_EMAIL + ADMIN_PASSWORD
  README.md            quick-start + the unified API key path
  .gitignore           so the .env doesn't leak

After scaffolding:
  cp .env.example .env && edit .env
  docker compose up -d
  open http://localhost:5173  # dashboard
  open http://localhost:8080/openapi.json  # API spec
`)
}

function parseArgs() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    help()
    process.exit(0)
  }
  const target = args[0] || '.'
  return { target: resolve(process.cwd(), target) }
}

const COMPOSE = `# docker-compose.yml -- run with: docker compose up -d
#
# The proxy listens on :8080 (OpenAI-compatible) and the dashboard
# on :5173. The first time you hit the dashboard, the setup wizard
# asks for an admin email + password and creates your org.

services:
  server:
    image: ghcr.io/marwan-ahmed-dev/llmhive-server:latest
    container_name: llmhive-server
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      ENCRYPTION_KEY: \${ENCRYPTION_KEY}
      ADMIN_EMAIL:    \${ADMIN_EMAIL}
      ADMIN_PASSWORD: \${ADMIN_PASSWORD}
      NODE_ENV: production
    volumes:
      - llmhive-data:/app/data

  client:
    image: ghcr.io/marwan-ahmed-dev/llmhive-client:latest
    container_name: llmhive-client
    restart: unless-stopped
    ports:
      - "5173:80"
    depends_on:
      - server

volumes:
  llmhive-data:
`

const ENV_EXAMPLE = `# .env -- copy to .env and fill in.

# REQUIRED. 32+ random chars. Used to encrypt provider API keys at rest.
# Generate with:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
ENCRYPTION_KEY=replace-me-with-64-random-hex-chars

# The dashboard's first admin account. You'll use these to log in
# the first time you hit http://localhost:5173.
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=change-me-before-prod
`

const README = `# llmhive

A multi-provider LLM aggregation proxy. The \`:8080\` port speaks
OpenAI-compatible APIs; the \`:5173\` port is the dashboard.

## Quick start

\`\`\`bash
cp .env.example .env
# edit .env: set ENCRYPTION_KEY (32+ random bytes) + ADMIN_PASSWORD
docker compose up -d
\`\`\`

Then:
- Dashboard:   http://localhost:5173
- API spec:    http://localhost:8080/openapi.json
- Swagger UI:  http://localhost:8080/docs
- Unified key: http://localhost:5173/keys (copy after first login)

## Use it

Point any OpenAI SDK at the proxy:

\`\`\`python
from openai import OpenAI
c = OpenAI(base_url="http://localhost:8080/v1", api_key="YOUR_UNIFIED_KEY")
print(c.chat.completions.create(model="auto", messages=[{"role":"user","content":"hi"}]).choices[0].message.content)
\`\`\`

## Routes

- POST /v1/chat/completions   routing + failover + caching
- POST /v1/embeddings         per-family routing
- POST /v1/messages           Anthropic SDK compat
- POST /v1/rag/documents      index a text body for retrieval
- POST /v1/rag/ask            RAG-augmented chat
- POST /v1/eval/runs          batch eval harness
- POST /v1/files/extract      text/CSV/PDF/XLSX extraction
- GET  /api/keys, /api/paid-keys, /api/analytics, /api/health  dashboard
- GET  /metrics               Prometheus text exposition
`

const GITIGNORE = `node_modules/
dist/
.env
.env.local
.DS_Store
*.log
data/
`

function main() {
  const { target } = parseArgs()
  if (!existsSync(target)) {
    mkdirSync(target, { recursive: true })
    console.log(`+ created ${target}`)
  }
  const files = [
    { path: 'docker-compose.yml', contents: COMPOSE },
    { path: '.env.example', contents: ENV_EXAMPLE },
    { path: 'README.md', contents: README },
    { path: '.gitignore', contents: GITIGNORE },
  ]
  for (const f of files) {
    const full = join(target, f.path)
    if (existsSync(full)) {
      console.log(`= ${f.path} (exists, left in place)`)
      continue
    }
    writeFileSync(full, f.contents, 'utf-8')
    console.log(`+ ${f.path}`)
  }
  console.log()
  console.log(`Done. Next:`)
  console.log(`  cd ${target === resolve(process.cwd()) ? '.' : target}`)
  console.log(`  cp .env.example .env  # then set ENCRYPTION_KEY + ADMIN_PASSWORD`)
  console.log(`  docker compose up -d`)
  console.log()
  console.log(`Dashboard:  http://localhost:5173`)
  console.log(`API spec:   http://localhost:8080/openapi.json`)
}

main()
