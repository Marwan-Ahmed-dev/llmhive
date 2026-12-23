// Phase 12 (2026-07-12) -- OpenAPI 3.1 spec for the dashboard + /v1 APIs.
//
// A hand-written spec rather than a generated one: the proxy's
// /v1 surface is the contract operators wire SDKs against, so the
// spec has to be readable, complete, and stable across changes.
// Hand-writing it once a session is cheaper than keeping a code
// generator in sync.
//
// Served at:
//   GET /openapi.json   -- the spec itself (3.1 JSON)
//   GET /docs           -- a tiny Swagger-UI mount that pulls
//                          the spec from /openapi.json
//
// We don't add a swagger-ui dep -- the redirect to a CDN-hosted
// Swagger UI is good enough for a 5-line HTML page that
// auto-loads the spec. Operators who want a fancier UI can
// point their own SwaggerHub / Stoplight at the spec URL.

import { Router } from 'express';
import type { Request, Response } from 'express';

export const openapiRouter = Router();

const SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'llmhive',
    version: '0.2.1',
    description: 'OpenAI-compatible LLM aggregation proxy with multi-provider failover, semantic caching, and per-key spend tracking.',
  },
  servers: [{ url: '/' }],
  paths: {
    '/v1/chat/completions': {
      post: {
        summary: 'OpenAI-compatible chat completion',
        description: 'Routes through the configured strategy. Streams when stream=true.',
        security: [{ UnifiedKey: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ChatRequest' } } },
        },
        responses: {
          '200': { description: 'Chat completion (JSON or SSE)' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '429': { $ref: '#/components/responses/RateLimited' },
          '502': { $ref: '#/components/responses/Upstream' },
        },
      },
    },
    '/v1/embeddings': {
      post: {
        summary: 'OpenAI-compatible embeddings',
        description: 'Routes through the configured default family. No cross-model failover (vectors are incompatible).',
        security: [{ UnifiedKey: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/EmbeddingsRequest' } } },
        },
        responses: { '200': { description: 'Embeddings list' } },
      },
    },
    '/v1/images/generations': {
      post: {
        summary: 'OpenAI-compatible image generation (DALL-E shape)',
        description: 'Multi-modal Phase 11. Routes to Pollinations (anonymous), HuggingFace (free tier), fal.ai (free credits + pay-as-you-go), or Replicate (pay-per-use) based on the model id prefix. response_format defaults to url for fal/replicate and b64_json for the others (which return image bytes directly).',
        security: [{ UnifiedKey: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ImageGenerationRequest' } } },
        },
        responses: {
          '200': { description: 'Image list (URL or base64)' },
          '400': { description: 'Bad model id or platform' },
          '401': { description: 'No API key for the chosen platform' },
          '502': { description: 'Upstream image provider error' },
        },
      },
    },
    '/v1/messages': {
      post: {
        summary: 'Anthropic-compatible /v1/messages (translation layer)',
        description: 'Accepts the Anthropic Messages envelope, translates to OpenAI for the upstream call, maps the response back. Supports stream=true.',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': { description: 'Anthropic-format message (JSON or SSE)' } },
      },
    },
    '/api/chat': {
      post: {
        summary: 'Ollama-compatible /api/chat',
        description: 'Translates to OpenAI for the upstream call, returns Ollama NDJSON when stream=true.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': { description: 'Chat response (JSON or NDJSON)' } },
      },
    },
    '/api/tags': {
      get: {
        summary: 'Ollama-compatible model list',
        description: 'Returns the enabled catalog in Ollama /api/tags shape.',
        responses: { '200': { description: 'Model list' } },
      },
    },
    '/v1/models': {
      get: {
        summary: 'OpenAI-compatible model list',
        description: 'Includes an "available" flag per model so SDKs can see what is wired up vs. disabled.',
        security: [{ UnifiedKey: [] }],
        responses: { '200': { description: 'Model list' } },
      },
    },
    '/v1/rag/documents': {
      post: {
        summary: 'Index a text document for retrieval (Phase 10)',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RagAdd' } } } },
        responses: { '201': { description: 'Indexed' } },
      },
      get: {
        summary: 'List indexed documents',
        security: [{ UnifiedKey: [] }],
        responses: { '200': { description: 'Document list' } },
      },
    },
    '/v1/rag/search': {
      get: {
        summary: 'Top-k cosine search across the indexed corpus',
        security: [{ UnifiedKey: [] }],
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'k', in: 'query', required: false, schema: { type: 'integer', default: 5 } },
        ],
        responses: { '200': { description: 'Hits' } },
      },
    },
    '/v1/rag/ask': {
      post: {
        summary: 'RAG-augmented chat completion',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RagAsk' } } } },
        responses: { '200': { description: 'Answer + sources' } },
      },
    },
    '/v1/eval/runs': {
      post: {
        summary: 'Run a batch of eval cases through a model (Phase 9)',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/EvalRun' } } } },
        responses: { '201': { description: 'Run summary + per-case results' } },
      },
      get: {
        summary: 'List the last 50 eval runs',
        security: [{ UnifiedKey: [] }],
        responses: { '200': { description: 'Runs' } },
      },
    },
    '/v1/files/extract': {
      post: {
        summary: 'Extract text from a file (txt/csv/json/pdf/xlsx) (Phase 11)',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/FileExtract' } } } },
        responses: {
          '200': { description: 'Extracted text' },
          '400': { description: 'Invalid input' },
          '413': { description: 'File too large (>20MB)' },
          '501': { description: 'Optional dep (pdf-parse / xlsx) not installed' },
        },
      },
    },
    '/api/keys': {
      get: { summary: 'List API keys (dashboard)', security: [{ Dashboard: [] }], responses: { '200': { description: 'Keys' } } },
      post: { summary: 'Add an API key', security: [{ Dashboard: [] }], responses: { '201': { description: 'Created' } } },
    },
    '/api/paid-keys': {
      get: { summary: 'List paid (BYOK) keys', security: [{ Dashboard: [] }], responses: { '200': { description: 'Paid keys' } } },
      post: { summary: 'Add a paid key', security: [{ Dashboard: [] }], responses: { '201': { description: 'Created' } } },
    },
    '/api/analytics/summary': { get: { summary: 'Aggregate stats for the dashboard', security: [{ Dashboard: [] }], responses: { '200': { description: 'Summary' } } } },
    '/api/analytics/requests': { get: { summary: 'Per-request log (last N, default 50)', security: [{ Dashboard: [] }], responses: { '200': { description: 'Requests' } } } },
    '/api/health': { get: { summary: 'Per-platform + per-key health rollup', security: [{ Dashboard: [] }], responses: { '200': { description: 'Health' } } } },
    '/api/health/live': { get: { summary: 'In-flight + cache stats (no DB read)', security: [{ Dashboard: [] }], responses: { '200': { description: 'Live' } } } },
    '/metrics': { get: { summary: 'Prometheus text exposition', responses: { '200': { description: 'Metrics' } } } },
    '/api/ping': { get: { summary: 'Liveness probe', responses: { '200': { description: 'OK' } } } },
    '/v1beta/models': {
      get: {
        summary: 'Gemini-compatible model list',
        description: 'Accepts Bearer, x-goog-api-key, or ?key= authentication.',
        security: [{ UnifiedKey: [] }],
        responses: { '200': { description: 'Gemini models response' } },
      },
    },
    '/v1beta/models/{modelAction}': {
      post: {
        summary: 'Gemini generateContent / streamGenerateContent / countTokens',
        description: 'Supports :generateContent, :streamGenerateContent (SSE or JSON array), and :countTokens.',
        security: [{ UnifiedKey: [] }],
        parameters: [{ name: 'modelAction', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Gemini-format response' } },
      },
    },
    '/v1/moderations': {
      post: {
        summary: 'OpenAI-compatible content moderation',
        security: [{ UnifiedKey: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': { description: 'Moderation results' } },
      },
    },
    '/v1/t/{token}/*': {
      post: {
        summary: 'Revocable URL-token authenticated proxy alias',
        description: 'Rewrites to /v1/* authenticated by the minted URL token.',
        parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Proxied /v1 response' }, '401': { $ref: '#/components/responses/Unauthorized' } },
      },
    },
    '/api/generate': {
      post: {
        summary: 'Ollama-compatible /api/generate',
        description: 'Supports non-streaming JSON and NDJSON streaming.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': { description: 'Generation response (JSON or NDJSON)' } },
      },
    },
    '/api/version': {
      get: {
        summary: 'Ollama-compatible version endpoint',
        responses: { '200': { description: 'Version object' } },
      },
    },
    '/api/compression/stats': {
      get: { summary: 'Prompt compression statistics', security: [{ Dashboard: [] }], responses: { '200': { description: 'Stats' } } },
    },
    '/api/compression/preview': {
      post: { summary: 'Preview fidelity-gated prompt compression', security: [{ Dashboard: [] }], responses: { '200': { description: 'Preview result' } } },
    },
    '/api/cache': {
      delete: { summary: 'Clear exact response cache', security: [{ Dashboard: [] }], responses: { '200': { description: 'Cleared' } } },
    },
    '/api/cache/stats': {
      get: { summary: 'Exact response cache statistics', security: [{ Dashboard: [] }], responses: { '200': { description: 'Cache stats' } } },
    },
    '/api/free-tier': {
      get: { summary: 'Aggregated free-tier token capacity summary', security: [{ Dashboard: [] }], responses: { '200': { description: 'Free-tier summary' } } },
    },
    '/api/analytics/quota-forecast': {
      get: { summary: 'Org-scoped quota and burn-rate forecast per key', security: [{ Dashboard: [] }], responses: { '200': { description: 'Quota forecast entries' } } },
    },
    '/api/keys/platforms': {
      get: { summary: 'Extended provider catalog metadata (130+ providers)', security: [{ Dashboard: [] }], responses: { '200': { description: 'Platform catalog' } } },
    },
    '/api/keys/enable-keyless': {
      post: { summary: 'Enable default keyless free-tier providers for the org', security: [{ Dashboard: [] }], responses: { '200': { description: 'Enabled count' } } },
    },
    '/api/keys/import-env': {
      post: { summary: 'Dry-run preview or bulk import provider keys from .env text', security: [{ Dashboard: [] }], responses: { '200': { description: 'Import result' } } },
    },
    '/api/keys/export': {
      get: { summary: 'Export org keys in env/json/csv format (masked by default)', security: [{ Dashboard: [] }], responses: { '200': { description: 'Exported keys' } } },
    },
    '/api/keys/{id}/discover-models': {
      post: {
        summary: 'Discover upstream models for a configured key',
        security: [{ Dashboard: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { '200': { description: 'Discovery summary' } },
      },
    },
    '/api/profiles/{id}/rules': {
      get: { summary: 'List keyword routing rules for a profile', security: [{ Dashboard: [] }], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '200': { description: 'Rules' } } },
      post: { summary: 'Create keyword routing rule', security: [{ Dashboard: [] }], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '201': { description: 'Created rule' } } },
    },
    '/api/settings/compression': {
      get: { summary: 'Get prompt compression config', security: [{ Dashboard: [] }], responses: { '200': { description: 'Config' } } },
      put: { summary: 'Update prompt compression config', security: [{ Dashboard: [] }], responses: { '200': { description: 'Updated config' } } },
    },
    '/api/settings/cache': {
      get: { summary: 'Get exact response cache config', security: [{ Dashboard: [] }], responses: { '200': { description: 'Config' } } },
      put: { summary: 'Update exact response cache config', security: [{ Dashboard: [] }], responses: { '200': { description: 'Updated config' } } },
    },
    '/api/settings/headroom': {
      get: { summary: 'Get quota headroom ramp settings', security: [{ Dashboard: [] }], responses: { '200': { description: 'Settings' } } },
      put: { summary: 'Update quota headroom ramp settings', security: [{ Dashboard: [] }], responses: { '200': { description: 'Updated settings' } } },
    },
    '/api/url-tokens': {
      get: { summary: 'List revocable URL tokens', security: [{ Dashboard: [] }], responses: { '200': { description: 'Tokens' } } },
      post: { summary: 'Mint a revocable URL token', security: [{ Dashboard: [] }], responses: { '201': { description: 'Minted token' } } },
    },
    '/api/logs': {
      get: { summary: 'Query secret-redacted server logs', security: [{ Dashboard: [] }], responses: { '200': { description: 'Log entries' } } },
    },
    '/api/backups': {
      get: { summary: 'List encrypted org backups', security: [{ Dashboard: [] }], responses: { '200': { description: 'Backups' } } },
      post: { summary: 'Create an encrypted org backup', security: [{ Dashboard: [] }], responses: { '201': { description: 'Backup metadata' } } },
    },
    '/api/updates/check': {
      get: { summary: 'Check GitHub Releases for a newer llmhive version', security: [{ Dashboard: [] }], responses: { '200': { description: 'Update check result' } } },
    },
    '/livez': { get: { summary: 'Process liveness probe', responses: { '200': { description: 'OK' } } } },
    '/readyz': { get: { summary: 'Readiness and degradation probe', responses: { '200': { description: 'Ready or degraded state' } } } },
    '/v1/license/status': {
      get: {
        summary: 'Current tier + features + limits + active license',
        security: [{ UnifiedKey: [] }],
        responses: { '200': { description: 'License status' } },
      },
    },
    '/v1/license/activate': {
      post: {
        summary: 'Activate a license key (flips the org tier)',
        description: 'Phase 12 SaaS gate. The key format is `llmhive_<tier>_<base64url-payload>_<hmac>` where the HMAC is checked against LICENSE_SIGNING_SECRET (or a dev-mode fallback in this build). Re-activating the same key for the same org is idempotent.',
        security: [{ UnifiedKey: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['key'], properties: { key: { type: 'string' } } } } },
        },
        responses: {
          '200': { description: 'Activated' },
          '400': { description: 'Invalid or expired key' },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      UnifiedKey: { type: 'http', scheme: 'bearer', description: 'The unified API key from /api/settings/api-key' },
      Dashboard: { type: 'http', scheme: 'bearer', description: 'A dashboard session token (Bearer from /api/auth/login)' },
    },
    responses: {
      Unauthorized: { description: 'Missing or invalid bearer token' },
      RateLimited: { description: 'All healthy keys for the requested model are rate-limited' },
      Upstream: { description: 'Upstream provider error' },
    },
    schemas: {
      ChatRequest: {
        type: 'object',
        required: ['model', 'messages'],
        properties: {
          model: { type: 'string', description: 'A model id, or "auto" / "auto:cheap" / "auto:smart" / "auto:fast" / "auto:reliable" / "auto:race" / "fusion" for routing strategies.' },
          messages: { type: 'array', items: { type: 'object' } },
          temperature: { type: 'number' },
          top_p: { type: 'number' },
          max_tokens: { type: 'integer' },
          stream: { type: 'boolean', default: false },
          tools: { type: 'array' },
          tool_choice: {},
          response_format: { type: 'object' },
          seed: { type: 'integer' },
          stop: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          presence_penalty: { type: 'number' },
          frequency_penalty: { type: 'number' },
          reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
      },
      EmbeddingsRequest: {
        type: 'object',
        required: ['input'],
        properties: {
          model: { type: 'string', description: 'A model id, family name, or "auto"' },
          input: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        },
      },
      RagAdd: {
        type: 'object',
        required: ['name', 'content'],
        properties: {
          name: { type: 'string' },
          content: { type: 'string', description: 'Plain text body. ~380-word chunks with 50-word overlap.' },
        },
      },
      RagAsk: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string' },
          k: { type: 'integer', default: 4 },
          model: { type: 'string' },
          system: { type: 'string' },
        },
      },
      EvalRun: {
        type: 'object',
        required: ['name', 'model', 'cases'],
        properties: {
          name: { type: 'string' },
          model: { type: 'string' },
          cases: { type: 'array', items: { type: 'object' } },
        },
      },
      FileExtract: {
        type: 'object',
        required: ['name', 'contentBase64'],
        properties: {
          name: { type: 'string', description: 'Filename (extension drives format detection)' },
          contentBase64: { type: 'string' },
        },
      },
      ImageGenerationRequest: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', description: 'The text prompt. Up to 8000 chars.' },
          model: {
            type: 'string',
            description: 'One of pollinations-flux, pollinations-turbo, huggingface-sdxl, huggingface-flux-schnell, fal-flux-schnell, fal-flux-dev, replicate-sdxl, replicate-flux-schnell. Default: pollinations-flux (anonymous, no key required).',
            default: 'pollinations-flux',
          },
          n: { type: 'integer', minimum: 1, maximum: 4, default: 1 },
          size: { type: 'string', description: 'WxH, e.g. 1024x1024. Provider-specific bounds apply.' },
          response_format: { type: 'string', enum: ['url', 'b64_json'], description: 'Default: url for fal/replicate, b64_json for the others.' },
          quality: { type: 'string', enum: ['standard', 'hd'] },
          user: { type: 'string' },
          platform: { type: 'string', enum: ['pollinations', 'huggingface', 'fal', 'replicate'], description: 'Internal: override the model-prefix platform resolution.' },
        },
      },
    },
  },
} as const

openapiRouter.get('/openapi.json', (_req: Request, res: Response) => {
  res.json(SPEC)
})

openapiRouter.get('/docs', (_req: Request, res: Response) => {
  // A minimal HTML page that fetches /openapi.json and feeds it to
  // a CDN-hosted Swagger UI. No new dep, no extra bundle.
  res.type('html').send(`<!doctype html>
<html><head>
  <meta charset="utf-8"><title>llmhive API</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css">
</head><body>
  <div id="ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    fetch('/openapi.json').then(r => r.json()).then(spec => {
      window.ui = SwaggerUIBundle({ spec, dom_id: '#ui', deepLinking: true })
    })
  </script>
</body></html>`)
})
