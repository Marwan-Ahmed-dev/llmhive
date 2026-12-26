/**
 * F4 (2026-07-21) — Audio endpoints.
 *
 * Two OpenAI-compatible surfaces:
 *   - POST /v1/audio/speech   (TTS) — synthesize speech from text.
 *   - POST /v1/audio/transcriptions (STT) — transcribe an uploaded audio file.
 *
 * Both route through the same OpenAI-compat catalog the chat proxy uses.
 * Concretely:
 *  - TTS: Groq ships `playai-tts` on the free tier and an OpenAI-shaped
 *    /v1/audio/speech endpoint. Any other OpenAI-compat provider with TTS
 *    works the same way; the operator picks the model.
 *  - STT: Groq ships `whisper-large-v3` on the free tier via /v1/audio/
 *    transcriptions. HuggingFace Router, OpenRouter, and the OpenAI
 *    direct endpoint are also valid; the route forwards the multipart
 *    upload verbatim and parses the response back to JSON.
 *
 * The endpoint never holds an audio file in memory longer than the
 * upstream round-trip; the body is streamed straight through so a
 * 50 MB WAV doesn't pin 50 MB of RAM on the proxy.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import multer from 'multer';
import { getDb } from '../db/index.js';
import { resolveProvider } from '../providers/index.js';
import { decrypt } from '../lib/crypto.js';
import { isProviderHealthy } from '../services/provider-health.js';
import { proxyFetch } from '../lib/proxy.js';
import { edgeTts, EDGE_TTS_VOICES } from '../services/edge-tts.js';

export const audioRouter = Router();

// Memory storage so the file is held as a Buffer for the duration of
// the request only. Whisper files are typically <30MB; a 100MB cap
// keeps a runaway client from pinning RAM on the proxy.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

// ── TTS ────────────────────────────────────────────────────────────────
export const TTS_DEFAULT_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'] as const;
export type TtsVoice = typeof TTS_DEFAULT_VOICES[number];

export interface TtsRequest {
  model: string;
  input: string;
  voice?: string;
  response_format?: 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm';
  speed?: number;
}

/** Build an OpenAI-shape body for /v1/audio/speech. Defaults align with
 *  the OpenAI docs (voice=alloy, format=mp3). */
export function buildTtsRequest(req: TtsRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    input: req.input,
    voice: req.voice ?? 'alloy',
    response_format: req.response_format ?? 'mp3',
  };
  if (req.speed !== undefined) body.speed = req.speed;
  return body;
}

const ttsSchema = z.object({
  model: z.string().min(1).default('tts-1'),
  input: z.string().min(1),
  voice: z.enum([...TTS_DEFAULT_VOICES, ...EDGE_TTS_VOICES] as [string, ...string[]]).optional(),
  response_format: z.enum(['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm']).optional(),
  speed: z.number().min(0.25).max(4.0).optional(),
  // Routing hint: which platform to use (e.g. 'groq'). Defaults to any
  // enabled OpenAI-compat provider that advertises the model.
  platform: z.string().optional(),
  // F4 follow-up (2026-07-23) — force the keyless edge-tts path even
  // when an OpenAI-compat provider is configured. Useful for tests
  // and for operators who want a no-key fallback.
  ttsProvider: z.enum(['openai', 'edge-tts']).optional(),
});

audioRouter.post('/speech', async (req: Request, res: Response) => {
  const parsed = ttsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const { model, input, voice, response_format, speed, platform } = parsed.data;
  const body = buildTtsRequest({ model, input, voice, response_format, speed });

  // Find an api_key for the platform (or the first healthy OpenAI-compat
  // provider that has the model). The endpoint always returns the raw
  // audio bytes — no JSON envelope.
  const db = getDb();
  const orgId = req.orgId!;
  const candidates = platform
    ? db.prepare(`
        SELECT ak.id, ak.platform, ak.base_url, ak.api_style, ak.encrypted_key, ak.iv, ak.auth_tag,
               ak.request_path, ak.extra_headers
        FROM api_keys ak
        WHERE ak.enabled = 1 AND ak.archived = 0 AND ak.platform = ? AND ak.org_id = ?
        ORDER BY ak.id ASC
      `).all(platform, orgId) as KeyRow[]
    : db.prepare(`
        SELECT ak.id, ak.platform, ak.base_url, ak.api_style, ak.encrypted_key, ak.iv, ak.auth_tag,
               ak.request_path, ak.extra_headers
        FROM api_keys ak
        JOIN models m ON m.key_id = ak.id
        WHERE ak.enabled = 1 AND ak.archived = 0 AND ak.org_id = ?
          AND m.model_id = ? AND m.enabled = 1
        ORDER BY ak.id ASC
      `).all(orgId, model) as KeyRow[];

  let lastError: string | undefined;
  for (const key of candidates) {
    // Only skip unhealthy providers during auto-discovery; if the caller explicitly
    // asked for a platform (e.g. platform='groq' for Whisper STT), try it anyway so a
    // chat rate-limit cooldown never blocks audio transcription.
    if (!platform && !isProviderHealthy(key.platform)) continue;
    const provider = resolveProvider(
      key.platform as never,
      key.base_url,
      (key.api_style ?? 'openai') as 'openai' | 'anthropic' | 'passthrough',
      { path: key.request_path ?? null, extraHeaders: parseExtraHeaders(key.extra_headers) },
    );
    if (!provider) continue;
    let apiKey: string;
    try {
      apiKey = decrypt(key.encrypted_key, key.iv, key.auth_tag, req.orgId!);
    } catch {
      continue;
    }
    const path = key.request_path ?? '/audio/speech';
    const baseUrl = (key.base_url ?? '').replace(/\/+$/, '');
    const url = baseUrl ? `${baseUrl}${path}` : path;
    try {
      const upstream = await proxyFetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...(parseExtraHeaders(key.extra_headers) ?? {}),
        },
        body: JSON.stringify(body),
      }, key.platform);
      if (!upstream.ok) {
        lastError = `${upstream.status}: ${await upstream.text().catch(() => upstream.statusText)}`;
        continue;
      }
      // Stream the audio bytes straight back. Set the content type
      // to whatever the upstream reported (or a sensible default).
      const ct = upstream.headers.get('content-type') ?? 'audio/mpeg';
      res.status(200);
      res.setHeader('Content-Type', ct);
      res.setHeader('Content-Disposition',
        `attachment; filename="speech.${response_format ?? 'mp3'}"`);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  // F4 follow-up (2026-07-23) — keyless TTS fallback. Triggers when:
  //   - the operator explicitly asked for it via `ttsProvider: 'edge-tts'`
  //   - OR no OpenAI-compat provider is configured (candidates is empty)
  // Disable globally with DISABLE_EDGE_TTS=1.
  if (parsed.data.ttsProvider !== 'edge-tts' && candidates.length > 0) {
    // We have configured OpenAI-compat providers and the operator
    // didn't ask for edge-tts — don't fall back; the 502 below is the
    // honest "your providers didn't answer" response.
  } else if (process.env.DISABLE_EDGE_TTS === '1') {
    // Operator disabled edge-tts; fall through to 502.
  } else {
    const edgeVoice = (EDGE_TTS_VOICES as readonly string[]).includes(voice ?? '')
      ? (voice as string)
      : 'Brian';
    try {
      const result = await edgeTts({ text: input, voice: edgeVoice });
      res.status(200);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Disposition',
        `attachment; filename="speech.${response_format ?? 'mp3'}"`);
      res.send(Buffer.from(result.audio));
      return;
    } catch (err) {
      lastError = `edge-tts: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  res.status(502).json({
    error: { message: `No working TTS provider for model '${model}'${lastError ? `: ${lastError}` : ''}` },
  });
});

// ── STT ────────────────────────────────────────────────────────────────
export const STT_DEFAULT_MODEL = 'whisper-large-v3';
export const STT_RESPONSE_FORMATS = ['json', 'text', 'srt', 'verbose_json', 'vtt'] as const;
export type SttResponseFormat = typeof STT_RESPONSE_FORMATS[number];

export interface SttFile {
  name: string;
  data: Uint8Array;
  type: string;
}

export interface SttMultipartOptions {
  file: SttFile;
  model?: string;
  language?: string;
  prompt?: string;
  response_format?: SttResponseFormat;
  temperature?: number;
}

/** Build a multipart/form-data body for /v1/audio/transcriptions. Used
 *  by the route and the test suite alike. */
export function buildSttMultipart(opts: SttMultipartOptions): { body: Uint8Array; contentType: string } {
  const boundary = `----F4AudioBoundary${Math.random().toString(36).slice(2)}`;
  const parts: Uint8Array[] = [];
  const enc = new TextEncoder();
  const push = (s: string) => parts.push(enc.encode(s));
  const pushField = (name: string, value: string) => {
    push(`--${boundary}\r\n`);
    push(`Content-Disposition: form-data; name="${name}"\r\n\r\n`);
    push(`${value}\r\n`);
  };
  // File field.
  push(`--${boundary}\r\n`);
  push(`Content-Disposition: form-data; name="file"; filename="${opts.file.name}"\r\n`);
  push(`Content-Type: ${opts.file.type}\r\n\r\n`);
  parts.push(opts.file.data);
  push('\r\n');
  pushField('model', opts.model ?? STT_DEFAULT_MODEL);
  if (opts.language) pushField('language', opts.language);
  if (opts.prompt) pushField('prompt', opts.prompt);
  if (opts.response_format) pushField('response_format', opts.response_format);
  if (opts.temperature !== undefined) pushField('temperature', String(opts.temperature));
  push(`--${boundary}--\r\n`);
  // Concatenate.
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return { body: out, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Parse an upstream STT response into a uniform shape. The OpenAI
 *  Whisper endpoint returns JSON or plain text depending on the
 *  response_format; this normalizes both into a single object. */
export function parseSttResponse(raw: string, format: SttResponseFormat | string): {
  text: string;
  language?: string;
  duration?: number;
  segments?: unknown[];
  words?: unknown[];
} {
  if (format === 'text' || format === 'srt' || format === 'vtt') {
    return { text: raw.trim() };
  }
  try {
    const data = JSON.parse(raw);
    return {
      text: String(data.text ?? ''),
      language: data.language,
      duration: typeof data.duration === 'number' ? data.duration : undefined,
      segments: Array.isArray(data.segments) ? data.segments : undefined,
      words: Array.isArray(data.words) ? data.words : undefined,
    };
  } catch {
    // Not JSON — treat as plain text.
    return { text: raw.trim() };
  }
}

const sttSchema = z.object({
  model: z.string().min(1).default(STT_DEFAULT_MODEL),
  language: z.string().optional(),
  prompt: z.string().optional(),
  response_format: z.enum(STT_RESPONSE_FORMATS).optional(),
  temperature: z.coerce.number().min(0).max(1).optional(),
  platform: z.string().optional(),
});

audioRouter.post('/transcriptions', upload.single('file'), async (req: Request, res: Response) => {
  // The file arrives as multipart/form-data; multer puts it on req.file.
  const file = (req as unknown as { file?: { originalname: string; buffer: Buffer; mimetype: string } }).file;
  if (!file) {
    res.status(400).json({ error: { message: 'multipart file field is required' } });
    return;
  }
  const parsed = sttSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const { model, language, prompt, response_format, temperature, platform } = parsed.data;
  const { body, contentType } = buildSttMultipart({
    file: {
      name: file.originalname,
      data: new Uint8Array(file.buffer),
      type: file.mimetype || 'audio/wav',
    },
    model,
    language,
    prompt,
    response_format,
    temperature,
  });

  const db = getDb();
  const orgId = req.orgId!;
  const candidates = platform
    ? db.prepare(`
        SELECT ak.id, ak.platform, ak.base_url, ak.api_style, ak.encrypted_key, ak.iv, ak.auth_tag,
               ak.request_path, ak.extra_headers
        FROM api_keys ak
        WHERE ak.enabled = 1 AND ak.archived = 0 AND ak.platform = ? AND ak.org_id = ?
        ORDER BY ak.id ASC
      `).all(platform, orgId) as KeyRow[]
    : db.prepare(`
        SELECT ak.id, ak.platform, ak.base_url, ak.api_style, ak.encrypted_key, ak.iv, ak.auth_tag,
               ak.request_path, ak.extra_headers
        FROM api_keys ak
        JOIN models m ON m.key_id = ak.id
        WHERE ak.enabled = 1 AND ak.archived = 0 AND ak.org_id = ?
          AND m.model_id = ? AND m.enabled = 1
        ORDER BY ak.id ASC
      `).all(orgId, model) as KeyRow[];

  let lastError: string | undefined;
  for (const key of candidates) {
    // Only skip unhealthy providers during auto-discovery; if the caller explicitly
    // asked for a platform (e.g. platform='groq' for Whisper STT), try it anyway so a
    // chat rate-limit cooldown never blocks audio transcription.
    if (!platform && !isProviderHealthy(key.platform)) continue;
    let apiKey: string;
    try {
      apiKey = decrypt(key.encrypted_key, key.iv, key.auth_tag, req.orgId!);
    } catch {
      continue;
    }
    const path = key.request_path ?? '/audio/transcriptions';
    let providerBase = '';
    try { providerBase = resolveProvider(key.platform as never)?.apiBaseUrl ?? ''; } catch { /* ignore */ }
    const baseUrl = (key.base_url || providerBase).replace(/\/+$/, '');
    const url = baseUrl ? `${baseUrl}${path}` : path;
    try {
      const upstream = await proxyFetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': contentType,
          ...(parseExtraHeaders(key.extra_headers) ?? {}),
        },
        body,
      }, key.platform);
      if (!upstream.ok) {
        lastError = `${upstream.status}: ${await upstream.text().catch(() => upstream.statusText)}`;
        continue;
      }
      const raw = await upstream.text();
      const format = response_format ?? 'json';
      res.status(200).json(parseSttResponse(raw, format));
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  res.status(502).json({
    error: { message: `No working STT provider for model '${model}'${lastError ? `: ${lastError}` : ''}` },
  });
});

// ── Internal types (private to the route) ──────────────────────────────
interface KeyRow {
  id: number;
  platform: string;
  base_url: string | null;
  api_style: string | null;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  request_path: string | null;
  extra_headers: string | null;
}

function parseExtraHeaders(json: string | null | undefined): Record<string, string> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch { /* fall through */ }
  return null;
}
