import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  redactPiiText,
  redactMessageContent,
  redactChatMessages,
  isPiiRedactionEnabled,
  setPiiRedactionEnabled,
  maybeRedactChatMessages,
} from '../../lib/pii-redaction.js';
import { initDb, getDb } from '../../db/index.js';

describe('redactPiiText', () => {
  it('leaves plain text alone', () => {
    expect(redactPiiText('Hello world')).toBe('Hello world');
  });

  it('redacts email addresses', () => {
    expect(redactPiiText('Contact alice@example.com please')).toBe(
      'Contact [EMAIL] please',
    );
    expect(redactPiiText('a.b+tag@sub.domain.co.uk')).toBe('[EMAIL]');
  });

  it('redacts US phone numbers in common formats', () => {
    expect(redactPiiText('Call 415-555-2671 now')).toBe('Call [PHONE] now');
    expect(redactPiiText('Call (415) 555-2671 now')).toBe('Call [PHONE] now');
    expect(redactPiiText('Call +1 415 555 2671 now')).toBe('Call [PHONE] now');
  });

  it('redacts US Social Security numbers', () => {
    expect(redactPiiText('SSN 123-45-6789 on file')).toBe('SSN [ID] on file');
  });

  it('redacts payment card numbers with spaces or dashes', () => {
    expect(redactPiiText('Card 4111 1111 1111 1111 charged')).toBe(
      'Card [CARD] charged',
    );
    expect(redactPiiText('Card 4111-1111-1111-1111 charged')).toBe(
      'Card [CARD] charged',
    );
  });

  it('redacts multiple PII kinds in one string', () => {
    const out = redactPiiText(
      'Email bob@corp.io, phone 212-555-0199, ssn 987-65-4321, card 5500 0000 0000 0004',
    );
    expect(out).toBe(
      'Email [EMAIL], phone [PHONE], ssn [ID], card [CARD]',
    );
  });
});

describe('redactMessageContent', () => {
  it('redacts string content', () => {
    expect(redactMessageContent('hi alice@x.com')).toBe('hi [EMAIL]');
  });

  it('redacts text blocks in multimodal arrays and leaves image blocks alone', () => {
    const out = redactMessageContent([
      { type: 'text', text: 'from alice@x.com' },
      { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
    ]);
    expect(out).toEqual([
      { type: 'text', text: 'from [EMAIL]' },
      { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
    ]);
  });

  it('passes null through', () => {
    expect(redactMessageContent(null)).toBeNull();
  });
});

describe('redactChatMessages', () => {
  it('redacts each message content without mutating the original', () => {
    const input = [
      { role: 'user' as const, content: 'mail me at a@b.co' },
      { role: 'assistant' as const, content: 'ok', name: 'bot' },
    ];
    const out = redactChatMessages(input);
    expect(out[0].content).toBe('mail me at [EMAIL]');
    expect(out[1]).toEqual(input[1]);
    expect(input[0].content).toBe('mail me at a@b.co');
  });
});

describe('org-scoped PII redaction setting', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  beforeEach(() => {
    getDb().prepare("DELETE FROM settings WHERE key LIKE 'pii_redaction:%'").run();
  });

  it('defaults to off', () => {
    expect(isPiiRedactionEnabled(1)).toBe(false);
  });

  it('round-trips per org and does not leak across orgs', () => {
    setPiiRedactionEnabled(1, true);
    expect(isPiiRedactionEnabled(1)).toBe(true);
    expect(isPiiRedactionEnabled(2)).toBe(false);

    setPiiRedactionEnabled(1, false);
    expect(isPiiRedactionEnabled(1)).toBe(false);
  });

  it('maybeRedactChatMessages only rewrites when enabled for that org', () => {
    const messages = [{ role: 'user' as const, content: 'a@b.co' }];
    expect(maybeRedactChatMessages(1, messages)[0].content).toBe('a@b.co');

    setPiiRedactionEnabled(1, true);
    const redacted = maybeRedactChatMessages(1, messages);
    expect(redacted[0].content).toBe('[EMAIL]');
    expect(messages[0].content).toBe('a@b.co');
  });
});
