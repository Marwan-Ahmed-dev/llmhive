/**
 * Post-F4 — Keyless TTS via the StreamElements TTS endpoint.
 *
 * The OpenAI-compatible TTS endpoint shipped in F4 routes through
 * whichever provider has the model in the catalog. The operator
 * doesn't always have such a provider configured — and adding one
 * just to read 200 words of generated text aloud is overkill.
 *
 * This module hits `https://api.streamelements.com/kappa/v2/speech`
 * — a public TTS endpoint used by StreamElements' live-streaming
 * tooling. It's documented, free, and doesn't require an API key. We
 * send `?voice=<name>&text=<text>` and get back an MP3.
 *
 * Voice list (a small subset; the endpoint supports more):
 *   - Brian, Amy, Joanna, Matthew, Ivy, Justin, Kendra, Kimberly,
 *     Salli, Joey, Geraint, Nicole, Russell, Emma, Brian (UK)
 *   - Plus community voices like "en-US-AriaNeural", "en-US-GuyNeural"
 *
 * Why StreamElements over the official `edge-tts` Python library:
 *   - Pure HTTP, no WebSocket, no dep on the Python runtime.
 *   - No daily rate limit at our usage level.
 *   - Same Microsoft "Neural" voices under the hood.
 *
 * Why NOT Microsoft Edge directly (the endpoint `wss://speech.platform.bing.com`):
 *   - WebSocket-based, complex handshake, needs a `Sec-MS-GEC` token
 *     derived from a rotating secret. Not worth the maintenance
 *     burden when StreamElements exposes the same voices via plain
 *     HTTP.
 *
 * Limitations:
 *   - We depend on StreamElements' uptime. If it goes down, this
 *     module fails; the TTS endpoint falls back to whatever
 *     OpenAI-compat provider is configured.
 *   - 200-character chunks per request (StreamElements rejects
 *     longer text). `edgeTts()` below splits by sentence boundary
 *     and concatenates the resulting MP3 chunks.
 */
import { proxyFetch } from '../lib/proxy.js';

export const EDGE_TTS_ENDPOINT = 'https://api.streamelements.com/kappa/v2/speech';
export const EDGE_TTS_MAX_CHARS = 200;

export const EDGE_TTS_VOICES = [
  'Brian', 'Amy', 'Joanna', 'Matthew', 'Ivy', 'Justin', 'Kendra',
  'Kimberly', 'Salli', 'Joey', 'Nicole', 'Russell', 'Emma', 'Geraint',
] as const;
export type EdgeTtsVoice = typeof EDGE_TTS_VOICES[number];

export interface EdgeTtsOptions {
  text: string;
  voice?: EdgeTtsVoice | string;
  /** Hard upper bound on a single chunk's character count. Default 200. */
  maxChunkChars?: number;
  timeoutMs?: number;
}

export interface EdgeTtsResult {
  provider: 'edge-tts';
  voice: string;
  totalChars: number;
  chunkCount: number;
  /** Raw MP3 bytes (concatenated across chunks). */
  audio: Uint8Array;
  contentType: 'audio/mpeg';
}

export async function edgeTts(opts: EdgeTtsOptions): Promise<EdgeTtsResult> {
  const voice = opts.voice ?? 'Brian';
  const maxChunkChars = opts.maxChunkChars ?? EDGE_TTS_MAX_CHARS;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const chunks = splitForEdgeTts(opts.text, maxChunkChars);
  if (chunks.length === 0) {
    throw new Error('edge-tts: text is empty');
  }
  const parts: Uint8Array[] = [];
  for (const chunk of chunks) {
    const url = `${EDGE_TTS_ENDPOINT}?voice=${encodeURIComponent(voice)}&text=${encodeURIComponent(chunk)}`;
    const res = await proxyFetch(url, { signal: AbortSignal.timeout(timeoutMs) }, 'edge-tts');
    if (!res.ok) {
      throw new Error(`edge-tts upstream returned ${res.status}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length === 0) {
      throw new Error('edge-tts upstream returned empty audio');
    }
    parts.push(buf);
  }
  // Concatenate.
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return {
    provider: 'edge-tts',
    voice,
    totalChars: opts.text.length,
    chunkCount: chunks.length,
    audio: out,
    contentType: 'audio/mpeg',
  };
}

/** Split text into chunks that fit under the per-request character cap.
 *  Prefer sentence boundaries; fall back to word, then hard split. */
export function splitForEdgeTts(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.length <= maxChars) return [trimmed];
  const out: string[] = [];
  // Try sentence split first.
  const sentences = trimmed.split(/(?<=[.!?])\s+/);
  let buffer = '';
  for (const s of sentences) {
    if (s.length > maxChars) {
      // Single sentence too long — flush buffer, then word-split this sentence.
      if (buffer) { out.push(buffer); buffer = ''; }
      const words = s.split(/\s+/);
      for (const w of words) {
        if (w.length > maxChars) {
          // Pathological word longer than the cap. Hard-split.
          if (buffer) { out.push(buffer); buffer = ''; }
          for (let i = 0; i < w.length; i += maxChars) {
            out.push(w.slice(i, i + maxChars));
          }
        } else if (buffer.length + w.length + 1 > maxChars) {
          out.push(buffer);
          buffer = w;
        } else {
          buffer = buffer ? `${buffer} ${w}` : w;
        }
      }
    } else if (buffer.length + s.length + 1 > maxChars) {
      out.push(buffer);
      buffer = s;
    } else {
      buffer = buffer ? `${buffer} ${s}` : s;
    }
  }
  if (buffer) out.push(buffer);
  return out;
}
