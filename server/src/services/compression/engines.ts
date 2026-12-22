import type { ChatContent, ChatMessage } from '@freellmapi/shared/types.js';
import { maskProtectedSpans } from './preservation.js';
import type { CompressionConfig, CompressionEngineId } from './types.js';

function mapTextContent(content: ChatContent, fn: (text: string) => string): ChatContent {
  if (typeof content === 'string') return fn(content);
  if (!Array.isArray(content)) return content;
  return content.map((block) => {
    if (typeof block === 'string') return fn(block);
    if (block && typeof block === 'object' && typeof block.text === 'string') {
      const t = block.type;
      if (!t || t === 'text' || t === 'input_text') {
        return { ...block, text: fn(block.text) };
      }
    }
    return block;
  });
}

function getMessageText(m: ChatMessage): string {
  if (typeof m.content === 'string') return m.content;
  if (!Array.isArray(m.content)) return '';
  return m.content
    .map(b => (typeof b === 'string' ? b : (typeof b?.text === 'string' ? b.text : '')))
    .join('\n');
}

export function measureMessagesChars(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += getMessageText(m).length;
  }
  return total;
}

/** Collapse trailing spaces, excessive blank lines, and redundant horizontal whitespace
 *  outside fenced code blocks and URLs. */
function whitespaceNormalizer(messages: ChatMessage[], config: CompressionConfig): ChatMessage[] {
  const aggressive = config.mode === 'aggressive';
  return messages.map(m => ({
    ...m,
    content: mapTextContent(m.content, (text) => {
      const span = maskProtectedSpans(text);
      let out = span.masked
        .replace(/[ \t]+$/gm, '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n');
      if (aggressive) {
        out = out.replace(/[ \t]{2,}/g, ' ');
      }
      return span.restore(out.trim());
    }),
  }));
}

/** Remove duplicate consecutive system/context instructions or repeated identical tool results. */
function messageDedup(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const seenSystem = new Set<string>();
  let lastToolNorm = '';
  for (const m of messages) {
    const raw = getMessageText(m).trim();
    const norm = raw.replace(/\s+/g, ' ');
    if (m.role === 'system' && norm.length > 0) {
      if (seenSystem.has(norm)) continue;
      seenSystem.add(norm);
    } else if (m.role === 'tool' && norm.length > 40 && norm === lastToolNorm) {
      out.push({ ...m, content: '[duplicate tool output omitted]' });
      continue;
    }
    if (m.role === 'tool') lastToolNorm = norm;
    out.push(m);
  }
  return out;
}

/** Minify pretty-printed JSON payloads embedded in messages or tool outputs. */
function jsonCompactor(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(m => ({
    ...m,
    content: mapTextContent(m.content, (text) => {
      const trimmed = text.trim();
      // Whole-message JSON (common for tool outputs).
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          const compact = JSON.stringify(parsed);
          if (compact.length < text.length) return compact;
        } catch { /* not valid JSON — leave untouched */ }
      }
      // Pretty-printed JSON inside fenced ```json blocks.
      return text.replace(/```json\s*\n([\s\S]*?)```/gi, (whole, inner: string) => {
        try {
          const parsed: unknown = JSON.parse(inner.trim());
          const compact = JSON.stringify(parsed);
          if (compact.length < inner.length) return '```json\n' + compact + '\n```';
        } catch { /* keep original */ }
        return whole;
      });
    }),
  }));
}

/** Trim oversized tool logs/dumps beyond maxToolOutputChars while keeping head,
 *  tail, and error/warning lines. */
function toolOutputTrimmer(messages: ChatMessage[], config: CompressionConfig): ChatMessage[] {
  const limit = config.mode === 'aggressive'
    ? Math.max(400, Math.floor(config.maxToolOutputChars * 0.6))
    : config.maxToolOutputChars;
  return messages.map(m => {
    if (m.role !== 'tool') return m;
    return {
      ...m,
      content: mapTextContent(m.content, (text) => {
        if (text.length <= limit) return text;
        const headSize = Math.floor(limit * 0.5);
        const tailSize = Math.floor(limit * 0.35);
        const head = text.slice(0, headSize);
        const middle = text.slice(headSize, text.length - tailSize);
        const tail = text.slice(text.length - tailSize);
        const important = middle
          .split('\n')
          .filter(line => /\b(error|err|fail|failed|exception|fatal|warn|warning)\b/i.test(line))
          .slice(0, 8)
          .join('\n');
        const omitted = Math.max(0, middle.length - important.length);
        const marker = important
          ? `\n... [${omitted} chars trimmed; key lines below] ...\n${important}\n...\n`
          : `\n... [${omitted} chars trimmed] ...\n`;
        const candidate = `${head}${marker}${tail}`;
        return candidate.length < text.length ? candidate : text;
      }),
    };
  });
}

/** Strip repeated markdown divider rules and redundant boilerplate phrasing. */
function boilerplateStripper(messages: ChatMessage[], config: CompressionConfig): ChatMessage[] {
  const aggressive = config.mode === 'aggressive';
  return messages.map(m => ({
    ...m,
    content: mapTextContent(m.content, (text) => {
      const span = maskProtectedSpans(text);
      let out = span.masked.replace(/^(?:[-*_]{3,}\s*\n){2,}/gm, '---\n');
      if (aggressive && m.role !== 'tool') {
        out = out.replace(/\b(please\s+note\s+that\s+|kindly\s+|in\s+order\s+to\s+)/gi, (match) =>
          /in\s+order\s+to/i.test(match) ? 'to ' : '',
        );
      }
      return span.restore(out);
    }),
  }));
}

export function runCompressionEngine(
  engine: CompressionEngineId,
  messages: ChatMessage[],
  config: CompressionConfig,
): ChatMessage[] {
  switch (engine) {
    case 'whitespace-normalizer': return whitespaceNormalizer(messages, config);
    case 'message-dedup': return messageDedup(messages);
    case 'json-compactor': return jsonCompactor(messages);
    case 'tool-output-trimmer': return toolOutputTrimmer(messages, config);
    case 'boilerplate-stripper': return boilerplateStripper(messages, config);
  }
}
