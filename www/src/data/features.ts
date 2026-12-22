// Feature catalog — used by the landing + features pages
export interface Feature {
  id: string;
  title: string;
  tagline: string;
  description: string;
  icon: string; // Lucide icon name
  highlights: string[];
  category: 'routing' | 'multi-user' | 'developer' | 'platform';
}

export const FEATURES: Feature[] = [
  {
    id: 'smart-routing',
    title: 'Smart routing',
    tagline: 'The router picks the best model. You just ask.',
    description:
      'Bandit-based selection scores every (provider × model × key) tuple on quality, speed, and cost — and re-evaluates after every request. The 1-RPM recovery probe brings cooled-down keys back online the moment they recover.',
    icon: 'route',
    highlights: [
      'Bandit + benchmark-driven intelligence scoring',
      'Dynamic degradation under load (4 severity tiers)',
      '1-RPM recovery probe per model',
      'Reasoning-token fairness in speed score',
    ],
    category: 'routing',
  },
  {
    id: 'token-arbitrage',
    title: 'Token arbitrage',
    tagline: '2-5× your effective throughput.',
    description:
      'When a prompt + expected output exceeds 30K tokens, llmhive splits it into sub-prompts at paragraph/sentence boundaries and routes each to a different provider in round-robin. Streaming output merges in index order.',
    icon: 'split',
    highlights: [
      'Paragraph → sentence → char split heuristic',
      'Round-robin sub-prompt routing',
      'Per-chunk retry on transient 429s',
      'Streaming merge in index order',
    ],
    category: 'routing',
  },
  {
    id: 'self-healing',
    title: 'Provider health & self-healing',
    tagline: 'No more guessing when a key is up.',
    description:
      'A 30-second probe loop hits every provider\'s /v1/models endpoint. Two consecutive failures mark the provider unhealthy and back off for 60s. The dashboard surfaces live latency, success rate, and a per-key timeline.',
    icon: 'heart-pulse',
    highlights: [
      '30s probe loop per provider',
      '2 failures = 60s cooldown',
      'GET /api/health/providers + probe endpoint',
      'Per-key health timeline in the dashboard',
    ],
    category: 'routing',
  },
  {
    id: 'parallel-gate',
    title: 'Parallel request gating',
    tagline: 'Don\'t trip the upstream.',
    description:
      'Some free tiers cap at 1-2 RPS. llmhive tracks parallel in-flight requests per (provider, key) and queues the rest. The cap is per-provider, env-overridable, and applies to all surfaces (chat, responses, messages).',
    icon: 'gate',
    highlights: [
      'Per-provider, per-key parallel caps',
      'Env-configurable defaults',
      'Applies to chat, responses, messages',
      'No thundering herd on 429 recovery',
    ],
    category: 'routing',
  },
  {
    id: 'multi-user',
    title: 'Multi-user, multi-org',
    tagline: 'One instance, many tenants — safely.',
    description:
      'Organizations, members, roles (owner/admin/member/viewer), email invitations with 7-day tokens, audit log, and per-org encryption via HKDF. Cross-org leak guard catches every refactor regression.',
    icon: 'users',
    highlights: [
      'Organizations + members + roles',
      'Per-org encryption (HKDF, off-limits by audit)',
      'Email invitations with 7-day expiry',
      'Cross-org leak regression suite (7 endpoints)',
    ],
    category: 'multi-user',
  },
  {
    id: 'per-org-ratelimit',
    title: 'Per-org rate limits',
    tagline: 'Shared upstream key, isolated quotas.',
    description:
      'When two orgs share the same upstream API key (a common pattern for friend groups pooling one free-tier account), each org sees only its own usage. The dashboard warns when others dominate the shared key.',
    icon: 'pie-chart',
    highlights: [
      'Per-org RPM/TPM/RPD/TPD ledger',
      'Shared-upstream-key contention reporting',
      'Per-org privacy in the rate-limit dashboard',
      'Provider-wide daily caps (#162)',
    ],
    category: 'multi-user',
  },
  {
    id: 'audit-log',
    title: 'Audit log',
    tagline: 'Every action, every actor, every time.',
    description:
      'A full audit trail of every state-changing action — key added, member invited, model enabled, request errored. The dashboard renders a timeline filterable by user, action, and time window.',
    icon: 'history',
    highlights: [
      'user_id, org_id, action, before, after',
      'Dashboard timeline with filters',
      'JSON before/after for diff display',
      'Indexed for fast queries',
    ],
    category: 'multi-user',
  },
  {
    id: 'openai-compat',
    title: 'OpenAI-compatible',
    tagline: 'Point any OpenAI client here.',
    description:
      'Full coverage of /v1/chat/completions, /v1/responses, /v1/embeddings, /v1/models, /v1/audio/*, and /v1/messages (Anthropic). Anthropic SSE → OpenAI chunk translation is included for tools + vision + reasoning.',
    icon: 'plug',
    highlights: [
      'OpenAI /v1/chat, /v1/responses, /v1/embeddings',
      'Anthropic /v1/messages (streaming + tools + vision)',
      'Ollama /api/chat compat',
      'Audio TTS + STT endpoints',
    ],
    category: 'developer',
  },
  {
    id: 'rag',
    title: 'Web search + RAG v2',
    tagline: 'Answers with citations, not hallucinations.',
    description:
      'Jina/Brave/DuckDuckGo web search, BM25+vector hybrid retrieval, and an opt-in cross-encoder re-ranker (Jina Rerank API) for higher precision. /v1/rag/answer returns the answer + inline numbered citations.',
    icon: 'book-open',
    highlights: [
      'Jina/Brave/DuckDuckGo search with fallback',
      'BM25 + vector cosine hybrid retrieval',
      'Opt-in cross-encoder re-ranker (Jina)',
      'Inline numbered citations in the answer',
    ],
    category: 'developer',
  },
  {
    id: 'audio',
    title: 'Audio endpoints',
    tagline: 'Speech in, speech out.',
    description:
      'OpenAI-compatible /v1/audio/speech (TTS) and /v1/audio/transcriptions (STT). Multi-provider: OpenAI-TTS-1 via any OpenAI-compat provider, Whisper on Groq, edge-tts keyless fallback.',
    icon: 'audio-lines',
    highlights: [
      'POST /v1/audio/speech (TTS)',
      'POST /v1/audio/transcriptions (STT)',
      '14 Microsoft Neural voices via edge-tts (no key)',
      'Streamed bytes straight to client',
    ],
    category: 'developer',
  },
  {
    id: 'mcp',
    title: 'MCP server + CLI',
    tagline: 'Wire llmhive into Claude Desktop, Cursor, anything.',
    description:
      'Model Context Protocol server exposing chat_completion and web_search as MCP tools. Streamable-HTTP transport at POST /mcp. The llmhive CLI gives you models, route, usage, health from the shell.',
    icon: 'terminal',
    highlights: [
      'JSON-RPC MCP server (chat_completion + web_search tools)',
      'Streamable-HTTP transport + CORS',
      'CLI: models, route, usage, health, add-key',
      'Docker image ships the CLI',
    ],
    category: 'developer',
  },
  {
    id: 'benchmark',
    title: 'Free-tier benchmark',
    tagline: 'Know which provider is actually working today.',
    description:
      'A 7-prompt suite (qa, reasoning, summarization, code, creative) runs every 6h against every enabled provider. /v1/leaderboard surfaces the public-facing summary with per-category scores.',
    icon: 'trophy',
    highlights: [
      '7-prompt suite, per-category scoring',
      'Scheduler runs every 6h (env-configurable)',
      'GET /v1/leaderboard public summary',
      'Concurrency-capped at 2 to respect upstreams',
    ],
    category: 'platform',
  },
  {
    id: 'free-tokens',
    title: 'Live free-token analytics',
    tagline: '~723B tokens/day theoretical. See your share.',
    description:
      'GET /api/analytics/free-tokens computes per-day = min(rpm × 60 × 1440, rpd × 60, tpd) for every enabled model. Aggregated by provider, displayed per-platform in the dashboard.',
    icon: 'coins',
    highlights: [
      '~723B tokens/day theoretical across 36 platforms',
      'Per-model, per-provider, per-platform',
      'Dashboard widget with live numbers',
      'Assumptions documented in the response',
    ],
    category: 'platform',
  },
  {
    id: 'semantic-cache',
    title: 'Semantic cache',
    tagline: 'Cache by meaning, not by exact prompt.',
    description:
      'Per-org cache with cosine ≥ 0.97 threshold. Wired into /v1/chat, /v1/responses, and /v1/messages. Cache invalidation hooks fire on model change. Configurable TTL.',
    icon: 'database',
    highlights: [
      'Cosine ≥ 0.97, per-org',
      'Wired into all three proxy surfaces',
      'Configurable TTL',
      'Cache invalidation on model change',
    ],
    category: 'platform',
  },
  {
    id: 'paid-keys',
    title: 'Paid Keys / BYOK',
    tagline: 'Bring your own key. Spend caps. No surprises.',
    description:
      'Separate page for paid keys with monthly caps, alert emails, and explicit opt-in to include in auto:* strategies. Spend tracker records per-key spend; cap exceeded → 402 + auto-disable + audit entry.',
    icon: 'credit-card',
    highlights: [
      'Separate paid_keys table + schema',
      'Monthly cap (USD) + alert email',
      'Spend tracker + auto-disable on cap',
      'Opt-in to auto:* strategies (off by default)',
    ],
    category: 'multi-user',
  },
  {
    id: 'unified-key',
    title: 'Unified proxy key',
    tagline: 'One key. Every model.',
    description:
      'A single key (`sk-fla-…`) that resolves to the operator\'s working org. Point any OpenAI client at the local server, no per-provider key management on the client side.',
    icon: 'key',
    highlights: [
      'Single sk-fla-… key for the whole proxy',
      'Per-org resolution via the unified-key middleware',
      'Resolves to the org with the most active keys',
      'Dashboard reveals the key + baseUrl in one place',
    ],
    category: 'developer',
  },
  {
    id: 'observability',
    title: 'Observability',
    tagline: 'Prometheus, structured logs, request inspector.',
    description:
      'Prometheus /metrics endpoint + Grafana JSON. Structured logs replace free-text. The Request Inspector page shows the full prompt, response, route picked, fallback chain walked, 429s, latency, and cost estimate.',
    icon: 'activity',
    highlights: [
      'Prometheus /metrics + Grafana JSON',
      'Structured routing logs (replaces free-text)',
      'Request Inspector page in the dashboard',
      'Token-burn rate + p50/p99 latency live',
    ],
    category: 'platform',
  },
  {
    id: 'compression-cache',
    title: 'Prompt compression & exact cache',
    tagline: 'Stretch every free-tier token further.',
    description:
      'Five toggleable compression engines behind a fidelity gate shrink redundant prompts before routing. Combined with exact response caching and Idempotency-Key replay, duplicate calls cost zero upstream tokens.',
    icon: 'sparkles',
    highlights: [
      '5 engines: whitespace, dedup, JSON, tool output, boilerplate',
      'Fidelity & min-savings guardrails with live preview (/compression)',
      'Exact response cache (X-Cache: HIT) + cache controls',
      'Idempotency-Key deduplication & replay',
    ],
    category: 'platform',
  },
  {
    id: 'auto-race-routing',
    title: 'auto:race & weighted headroom routing',
    tagline: 'Lowest tail latency without burning quotas.',
    description:
      'Speculative auto:race fans out to healthy top models in parallel and cancels slower losers on first valid reply. Per-key weights, headroom ramp guardrails, degradation mode, and regex keyword rules keep routing predictable.',
    icon: 'zap',
    highlights: [
      'auto:race speculative first-valid-wins strategy',
      'auto | weighted | least-remaining | round-robin key selection',
      'Configurable quota headroom ramp & floor',
      'Regex keyword routing rules per profile',
    ],
    category: 'routing',
  },
  {
    id: 'gemini-moderations',
    title: 'Gemini v1beta, Moderations & Ollama generate',
    tagline: 'Speak every major LLM wire format.',
    description:
      'Drop-in Gemini /v1beta compatibility (Bearer, x-goog-api-key, or ?key=), OpenAI /v1/moderations, Ollama /api/generate & /api/version, and Anthropic fusion synthesis behind the same router.',
    icon: 'plug',
    highlights: [
      'GET /v1beta/models + :generateContent / :streamGenerateContent / :countTokens',
      'POST /v1/moderations content safety endpoint',
      'POST /api/generate (JSON + NDJSON) & GET /api/version',
      'Dynamic model discovery & 147 provider adapters',
    ],
    category: 'developer',
  },
  {
    id: 'ops-security',
    title: 'Logs, encrypted backups & URL tokens',
    tagline: 'Safe operations for self-hosted teams.',
    description:
      'Inspect secret-redacted server logs, export/restore HKDF-encrypted org backup envelopes, and mint revocable /v1/t/:token/* URLs for tools that cannot send custom Authorization headers.',
    icon: 'lock',
    highlights: [
      'Redacted server logs (/api/logs) with level & text filters',
      'Org-scoped encrypted backups (/api/backups, owner/admin RBAC)',
      'Revocable /v1/t/:token/* proxy URL tokens',
      '/livez & /readyz probes + node:sqlite fallback',
    ],
    category: 'multi-user',
  },
  {
    id: 'arabic-rtl',
    title: 'Arabic RTL & 6-locale dashboard',
    tagline: 'Native right-to-left UX with 100% key parity.',
    description:
      'The React + Vite dashboard ships full Arabic RTL support (automatic dir="rtl" lang="ar" with logical CSS layout) and 573 parity-checked keys across English, Arabic, Simplified Chinese, French, Spanish, and Brazilian Portuguese.',
    icon: 'globe',
    highlights: [
      'Full Arabic translation (ar.json) with logical RTL sidebar/topbar',
      '573 keys verified at 100% parity across 6 locales',
      'Dedicated /rag, /compression, and /logs pages',
      'Lazy-loaded chunks guarded by bundle-size budget',
    ],
    category: 'developer',
  },
];
