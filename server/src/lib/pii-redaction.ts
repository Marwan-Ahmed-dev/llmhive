import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getSetting, setSetting } from '../db/index.js';

/**
 * Opt-in PII redaction (Phase 3.6 / C8).
 *
 * When enabled for an org, common PII patterns in outbound prompt text are
 * replaced with typed placeholders before the request is forwarded to a
 * provider. Default is off — operators must flip the org setting.
 *
 * Patterns cover the shapes called out in the roadmap: emails, phone
 * numbers, national IDs (US SSN form), and payment card numbers. This is
 * regex-based, not a full NER stack; false positives are preferred over
 * leaking a real credential-looking token upstream.
 */

const SETTING_PREFIX = 'pii_redaction:';

const EMAIL_RE =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// 13–19 digit card numbers with optional spaces/dashes between groups.
const CARD_RE =
  /\b(?:\d{4}[ -]?){3}\d{1,4}\b|\b\d{4}[ -]?\d{6}[ -]?\d{5}\b/g;

// US SSN (also matches Canadian SIN / similar ###-##-#### national IDs).
const NATIONAL_ID_RE = /\b\d{3}-\d{2}-\d{4}\b/g;

// US/NANP phones and a simple international +CC form. Applied after cards
// and SSNs so longer digit runs win first. Area code parens are matched as
// a pair (`(415)` OR `415`) so a lone `(` is never left behind.
const PHONE_RE =
  /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b|\+\d{1,3}[-.\s]?(?:\d[-.\s]?){6,14}\d\b/g;

const REPLACEMENTS: Array<[RegExp, string]> = [
  [EMAIL_RE, '[EMAIL]'],
  [CARD_RE, '[CARD]'],
  [NATIONAL_ID_RE, '[ID]'],
  [PHONE_RE, '[PHONE]'],
];

function settingKey(orgId: number): string {
  return `${SETTING_PREFIX}${orgId}`;
}

export function isPiiRedactionEnabled(orgId: number): boolean {
  return getSetting(settingKey(orgId)) === '1';
}

export function setPiiRedactionEnabled(orgId: number, enabled: boolean): void {
  setSetting(settingKey(orgId), enabled ? '1' : '0');
}

export function redactPiiText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REPLACEMENTS) {
    // Reset lastIndex — patterns are global and reused across calls.
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactMessageContent(content: unknown): unknown {
  if (typeof content === 'string') return redactPiiText(content);
  if (content == null) return content;
  if (Array.isArray(content)) {
    return content.map((block) => {
      if (typeof block === 'string') return redactPiiText(block);
      if (block && typeof block === 'object') {
        const b = block as { type?: string; text?: unknown };
        if (typeof b.text === 'string' && (b.type === 'text' || b.type === undefined)) {
          return { ...b, text: redactPiiText(b.text) };
        }
      }
      return block;
    });
  }
  return content;
}

export function redactChatMessages<T extends { content?: unknown }>(messages: T[]): T[] {
  return messages.map((m) => ({
    ...m,
    content: redactMessageContent(m.content) as T['content'],
  }));
}

/** No-op when the org has not opted in. Never mutates the input array. */
export function maybeRedactChatMessages(
  orgId: number,
  messages: ChatMessage[],
): ChatMessage[] {
  if (!isPiiRedactionEnabled(orgId)) return messages;
  return redactChatMessages(messages);
}

/** Redact a free-form system prompt string when the org has opted in. */
export function maybeRedactText(orgId: number, text: string | undefined): string | undefined {
  if (text == null) return text;
  if (!isPiiRedactionEnabled(orgId)) return text;
  return redactPiiText(text);
}
