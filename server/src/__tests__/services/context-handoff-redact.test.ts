/**
 * Phase 0.9 — model keys must not appear in the injected context-handoff message.
 *
 * The handoff message content was including `${lastModelKey} → ${selectedModelKey}`
 * (e.g. "groq:llama-3.3-70b-versatile → anthropic:claude-3-haiku-20240307").
 * That leaks internal routing topology to the receiving model and to any system
 * that logs request bodies. The message just needs to tell the model it is taking
 * over — it does not need to know the specific backend identifiers.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  maybeInjectContextHandoff,
  recordSuccessfulModel,
  recordIncomingMessages,
  _clearStoreForTesting,
} from '../../services/context-handoff.js';
import type { ChatMessage } from '@freellmapi/shared/types.js';

const SESSION = 'phase09-redact-test';
const OLD_KEY = 'groq:llama-3.3-70b-versatile';
const NEW_KEY = 'anthropic:claude-3-haiku-20240307';

function handoffText(messages: ChatMessage[]): string | null {
  const msg = messages.find(m => {
    const t = typeof m.content === 'string' ? m.content : String(m.content);
    return t.startsWith('FreeLLMAPI context handoff:');
  });
  if (!msg) return null;
  return typeof msg.content === 'string' ? msg.content : String(msg.content);
}

describe('Phase 0.9 — model keys redacted from context-handoff message', () => {
  beforeEach(() => {
    _clearStoreForTesting();
    recordIncomingMessages(SESSION, [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there' },
    ]);
    recordSuccessfulModel({ sessionKey: SESSION, modelKey: OLD_KEY });
  });

  it('injected handoff does not contain the old model key', () => {
    const msgs: ChatMessage[] = [{ role: 'user', content: 'Next message' }];
    const result = maybeInjectContextHandoff({
      mode: 'on_model_switch',
      sessionKey: SESSION,
      messages: msgs,
      selectedModelKey: NEW_KEY,
    });
    expect(result.injected).toBe(true);
    const text = handoffText(result.messages);
    expect(text).not.toBeNull();
    expect(text).not.toContain(OLD_KEY);
  });

  it('injected handoff does not contain the new model key', () => {
    const msgs: ChatMessage[] = [{ role: 'user', content: 'Next message' }];
    const result = maybeInjectContextHandoff({
      mode: 'on_model_switch',
      sessionKey: SESSION,
      messages: msgs,
      selectedModelKey: NEW_KEY,
    });
    const text = handoffText(result.messages);
    expect(text).not.toContain(NEW_KEY);
  });

  it('injected handoff still communicates a model switch without leaking keys', () => {
    const msgs: ChatMessage[] = [{ role: 'user', content: 'Next message' }];
    const result = maybeInjectContextHandoff({
      mode: 'on_model_switch',
      sessionKey: SESSION,
      messages: msgs,
      selectedModelKey: NEW_KEY,
    });
    const text = handoffText(result.messages);
    // Should still orient the model without using internal keys
    expect(text).toContain('taking over');
  });
});
