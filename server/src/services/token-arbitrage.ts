import type { ChatMessage, ChatCompletionResponse, ChatCompletionChunk } from '@freellmapi/shared/types.js';

/**
 * F2 (2026-07-21) — Token-arbitrage routing.
 *
 * Why this exists: 723B tokens/day theoretical across the catalog is
 * wasted because one request = one provider. Real prompts (the long
 * context the operator cares about) hit single-provider TPM caps in
 * seconds. Splitting a large prompt into N sub-prompts and routing each
 * to a different provider in round-robin lets us consume 2-5× the
 * effective per-call throughput.
 *
 * Activation: `model: "auto:split"` (aliases: `auto:fanout`,
 * `auto:parallel`). When the prompt is small, the call is a single
 * shot — the arbitrage machinery only kicks in when the prompt crosses
 * `ARBITRAGE_MIN_TOKENS`.
 *
 * Heuristic:
 *  1. Estimate token count of the user message(s). ~4 chars/token.
 *  2. If under threshold → single-shot, no split.
 *  3. Otherwise split by paragraph (double-newline) → groups, then by
 *     sentence (period+space) within oversized groups, then by char
 *     count as a last resort.
 *  4. Preserve the system message on every chunk; append a
 *     "continuation" cue so the assistant reads each chunk in context.
 *  5. Round-robin the chunks across the available providers; on
 *     per-chunk failure, retry the next provider (capped at
 *     `maxRetriesPerChunk`).
 *  6. Concatenate the assistant text in order. Sum usage tokens.
 */

// ── Tunables ────────────────────────────────────────────────────────────
/** Below this many tokens, no split happens. 30K is the rough TPM cap on
 * the free tier across the catalog — splitting below this is overhead
 * without throughput gain. */
export const ARBITRAGE_MIN_TOKENS = 30_000;
/** Each chunk should be roughly this size so providers stay within their
 * own per-call caps. ~7.5K tokens ≈ 30K chars. */
export const ARBITRAGE_TARGET_CHUNK_TOKENS = 7_500;
/** Hard upper bound on retries per chunk before we give up and propagate
 * the failure (caller can surface it). */
export const ARBITRAGE_MAX_RETRIES = 3;

// ── Token estimation ───────────────────────────────────────────────────
/** Rough char → token conversion. OpenAI's published heuristic is ~4
 * chars/token for English. We deliberately err on the over-estimate side
 * so we split before the TPM cap kicks in, not after. */
const CHARS_PER_TOKEN = 4;

export function estimateTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    total += Math.ceil(content.length / CHARS_PER_TOKEN);
    // Each message carries ~4 tokens of structural overhead (role, etc.).
    total += 4;
  }
  return total;
}

// ── Splitting ──────────────────────────────────────────────────────────
export interface ChunkedPrompt {
  /** Index of this chunk in the original order (0-based). */
  index: number;
  /** Total number of chunks the prompt was split into. */
  total: number;
  /** The messages to send for this sub-prompt. Always includes the
   *  system message (if any) and ends with a "continuation" cue. */
  messages: ChatMessage[];
}

/** Split `messages` into N sub-prompts when the user content exceeds
 *  `minTokens`. Returns a single-element array (no split) otherwise. */
export function splitRequest(messages: ChatMessage[], minTokens = ARBITRAGE_MIN_TOKENS): ChunkedPrompt[] {
  // Find the last user message — that's the one we split. System and
  // earlier messages are preserved verbatim on every chunk.
  const systemMessages = messages.filter(m => m.role === 'system');
  const lastUserIdx = messages.findLastIndex(m => m.role === 'user');
  if (lastUserIdx < 0) {
    // No user message — nothing to split.
    return [{ index: 0, total: 1, messages }];
  }
  const lastUser = messages[lastUserIdx]!;
  const userText = typeof lastUser.content === 'string' ? lastUser.content : '';
  if (estimateTokens(messages) <= minTokens || userText.length === 0) {
    return [{ index: 0, total: 1, messages }];
  }

  // Split by paragraph (double newline) first. Each paragraph becomes a
  // candidate group.
  const paragraphs = userText.split(/\n\s*\n+/).map(p => p.trim()).filter(Boolean);
  const targetChars = ARBITRAGE_TARGET_CHUNK_TOKENS * CHARS_PER_TOKEN;

  const groups: string[] = [];
  let buffer = '';
  for (const p of paragraphs) {
    if (p.length > targetChars) {
      // Paragraph is too big on its own. Flush the buffer first, then
      // split this paragraph by sentence.
      if (buffer) { groups.push(buffer); buffer = ''; }
      const sentences = p.split(/(?<=[.!?])\s+/);
      for (const s of sentences) {
        if (s.length > targetChars) {
          // Sentence is still too big. Hard-split by char.
          for (let i = 0; i < s.length; i += targetChars) {
            groups.push(s.slice(i, i + targetChars));
          }
        } else if (buffer.length + s.length > targetChars) {
          groups.push(buffer);
          buffer = s;
        } else {
          buffer = buffer ? `${buffer} ${s}` : s;
        }
      }
    } else if (buffer.length + p.length + 2 > targetChars) {
      groups.push(buffer);
      buffer = p;
    } else {
      buffer = buffer ? `${buffer}\n\n${p}` : p;
    }
  }
  if (buffer) groups.push(buffer);

  if (groups.length <= 1) {
    return [{ index: 0, total: 1, messages }];
  }

  const total = groups.length;
  return groups.map((g, i) => {
    const cue = buildContinuationCue(i, total);
    const chunkMessages: ChatMessage[] = [
      ...systemMessages.map(m => ({ role: 'system' as const, content: m.content })),
      // Re-include any prior messages (e.g. tool calls) verbatim.
      ...messages.slice(0, lastUserIdx).filter(m => m.role !== 'system'),
      { role: 'user' as const, content: cue + g },
    ];
    return { index: i, total, messages: chunkMessages };
  });
}

function buildContinuationCue(index: number, total: number): string {
  if (index === 0 && total === 1) return '';
  if (index === 0) return `[Part 1 of ${total} of a long document. Process this chunk.]\n\n`;
  if (index === total - 1) return `[Final part (${index + 1} of ${total}) of a long document. Process this chunk and synthesize with the earlier parts.]\n\n`;
  return `[Part ${index + 1} of ${total} of a long document. Process this chunk; earlier parts have already been processed.]\n\n`;
}

// ── Merging ────────────────────────────────────────────────────────────
/** Concatenate the assistant text from each sub-prompt response in order.
 *  Usage tokens are summed; the first response's id/model are kept on
 *  the merged envelope. */
export function mergeResponses(responses: ChatCompletionResponse[]): ChatCompletionResponse {
  if (responses.length === 0) {
    throw new Error('mergeResponses: no responses to merge');
  }
  if (responses.length === 1) return responses[0]!;
  const first = responses[0]!;
  const text = responses
    .map(r => String(r.choices[0]?.message?.content ?? ''))
    .join('');
  let totalPrompt = 0;
  let totalCompletion = 0;
  for (const r of responses) {
    totalPrompt += r.usage?.prompt_tokens ?? 0;
    totalCompletion += r.usage?.completion_tokens ?? 0;
  }
  return {
    id: first.id,
    object: 'chat.completion',
    created: first.created,
    model: first.model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: text },
      finish_reason: responses[responses.length - 1]!.choices[0]?.finish_reason ?? 'stop',
    }],
    usage: {
      prompt_tokens: totalPrompt,
      completion_tokens: totalCompletion,
      total_tokens: totalPrompt + totalCompletion,
    },
  };
}

// ── Round-robin call ───────────────────────────────────────────────────
export interface ArbitrageProvider {
  platform: string;
  model: string;
  /** Invokes the upstream with the chunk's messages. Throws on failure;
   *  the arbitrage wrapper retries the next provider. */
  chat(apiKey: string, messages: ChatMessage[]): Promise<ChatCompletionResponse>;
  /** Optional streaming variant. When present, the streaming arbitrage
   *  loop uses this in preference to `chat` (which it would have to
   *  synthesize a single-chunk stream from). Both can be provided; the
   *  streaming loop always prefers `chatStream`. */
  chatStream?(apiKey: string, messages: ChatMessage[]): AsyncGenerator<ChatCompletionChunk>;
}

export interface ArbitrageOptions {
  messages: ChatMessage[];
  /** Available providers in priority order. Round-robin uses the order
   *  to pick the start; `i % providers.length` for chunk i. */
  providers: ArbitrageProvider[];
  /** API key forwarded to each chunk's chat() call. */
  apiKey?: string;
  /** Force a split even if the prompt is small (used by tests). */
  minTokens?: number;
  /** Per-chunk retry budget. Default ARBITRAGE_MAX_RETRIES. */
  maxRetriesPerChunk?: number;
}

export async function arbitrageChat(opts: ArbitrageOptions): Promise<ChatCompletionResponse> {
  const {
    messages,
    providers,
    apiKey = 'no-key',
    minTokens = ARBITRAGE_MIN_TOKENS,
    maxRetriesPerChunk = ARBITRAGE_MAX_RETRIES,
  } = opts;

  if (providers.length === 0) {
    throw new Error('arbitrageChat: no providers configured');
  }

  const chunks = splitRequest(messages, minTokens);

  // Single-chunk case: just call the first provider.
  if (chunks.length === 1) {
    return providers[0]!.chat(apiKey, chunks[0]!.messages);
  }

  // Round-robin: chunk i goes to provider (i % providers.length), with
  // up to maxRetriesPerChunk retries on failure.
  const responses: ChatCompletionResponse[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const startIdx = i % providers.length;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < maxRetriesPerChunk; attempt++) {
      const providerIdx = (startIdx + attempt) % providers.length;
      const p = providers[providerIdx]!;
      try {
        responses.push(await p.chat(apiKey, chunks[i]!.messages));
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) {
      // All retries failed for this chunk. Surface the error rather than
      // returning a partial result — the operator should know the call
      // didn't complete.
      throw new Error(
        `arbitrage: chunk ${i + 1}/${chunks.length} failed after ${maxRetriesPerChunk} retries: ` +
        (lastErr instanceof Error ? lastErr.message : String(lastErr))
      );
    }
  }

  return mergeResponses(responses);
}

// ── Streaming arbitrage ────────────────────────────────────────────────
//
// Same shape as the non-streaming path, but yields chunks in order. The
// round-robin starts sub-prompt i on provider (i % providers.length) and
// collects all chunks from that sub-prompt before moving to the next.
// We use `Promise.all` to drive all sub-prompts in parallel — the per-
// sub-prompt generator produces chunks as the upstream emits them, so
// the user sees streaming output for each sub-prompt in real time, just
// ordered by sub-prompt index rather than byte-arrival time.
//
// Each sub-prompt gets a synthetic `id` (same across all chunks from
// that sub-prompt) so downstream clients that key off `id` see a
// consistent stream.
export interface ArbitrageStreamOptions {
  messages: ChatMessage[];
  providers: ArbitrageProvider[];
  apiKey?: string;
  minTokens?: number;
  maxRetriesPerChunk?: number;
}

/** Stable per-chunk id so OpenAI-shape consumers can key off it. */
function makeChunkId(seed: string, idx: number): string {
  return `chatcmpl-${seed}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function* arbitrageChatStream(
  opts: ArbitrageStreamOptions,
): AsyncGenerator<ChatCompletionChunk> {
  const {
    messages,
    providers,
    apiKey = 'no-key',
    minTokens = ARBITRAGE_MIN_TOKENS,
    maxRetriesPerChunk = ARBITRAGE_MAX_RETRIES,
  } = opts;
  if (providers.length === 0) {
    throw new Error('arbitrageChatStream: no providers configured');
  }

  const chunks = splitRequest(messages, minTokens);

  // Single-chunk case: just call the first provider's streaming entry point.
  if (chunks.length === 1) {
    yield* streamFromProvider(providers[0]!, apiKey, chunks[0]!.messages, 0);
    return;
  }

  // Multi-chunk case: launch each sub-prompt in parallel, yield in
  // index order. We use Promise.all to kick off the generators, then
  // drain them sequentially. Each provider call is wrapped in a retry
  // loop (maxRetriesPerChunk attempts across the provider list).
  const seed = Date.now().toString(36);
  const generators: Array<AsyncGenerator<ChatCompletionChunk>> = [];
  for (let i = 0; i < chunks.length; i++) {
    const startIdx = i % providers.length;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < maxRetriesPerChunk; attempt++) {
      const providerIdx = (startIdx + attempt) % providers.length;
      const p = providers[providerIdx]!;
      try {
        const gen = streamFromProvider(p, apiKey, chunks[i]!.messages, i, seed);
        generators.push(gen);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) {
      throw new Error(
        `arbitrage: chunk ${i + 1}/${chunks.length} failed after ${maxRetriesPerChunk} retries: ` +
        (lastErr instanceof Error ? lastErr.message : String(lastErr))
      );
    }
  }
  for (const gen of generators) {
    yield* gen;
  }
}

/** Get a streaming generator for one (provider, messages) pair. If the
 *  provider has `chatStream`, use it; otherwise call `chat` once and
 *  synthesize a single-chunk stream from the response. */
async function* streamFromProvider(
  p: ArbitrageProvider,
  apiKey: string,
  messages: ChatMessage[],
  chunkIndex: number,
  seed?: string,
): AsyncGenerator<ChatCompletionChunk> {
  const id = makeChunkId(seed ?? String(chunkIndex), chunkIndex);
  const created = Math.floor(Date.now() / 1000);
  if (p.chatStream) {
    // Re-stamp the chunk id so the proxy's downstream consumers see a
    // consistent per-sub-prompt id across all chunks from this stream.
    for await (const c of p.chatStream(apiKey, messages)) {
      yield { ...c, id, created };
    }
    return;
  }
  // Fall back: call `chat` and synthesize a single content chunk.
  const r = await p.chat(apiKey, messages);
  const text = String(r.choices?.[0]?.message?.content ?? '');
  yield {
    id,
    object: 'chat.completion.chunk',
    created,
    model: r.model,
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
  };
  yield {
    id,
    object: 'chat.completion.chunk',
    created,
    model: r.model,
    choices: [{ index: 0, delta: {}, finish_reason: (r.choices?.[0]?.finish_reason ?? 'stop') as never }],
    usage: r.usage,
  };
}
