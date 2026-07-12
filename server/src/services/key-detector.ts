import type { Platform } from '@freellmapi/shared/types.js';
import { KEY_PREFIX_RULES, OPENAI_COMPAT_PROBE_TARGETS, type Confidence, type KeyPrefixRule } from '../data/key-prefixes.js';

/**
 * Phase A.1 (2026-07-12) — Smart Key Detection.
 *
 * Given a raw API key string, return an ordered list of provider matches
 * with a confidence and a reason. The Keys UI uses the top match (with
 * optional user override); a longer list lets the user see "this could also
 * be X" alternatives.
 *
 * The detector is a pure function for the prefix-only path. The endpoint
 * probe (used for ambiguous `sk-…` tokens) is exposed separately as
 * `probeAmbiguousOpenAICompat()` because it does I/O.
 */

export interface ProviderMatch {
  /** The Platform this key most likely belongs to. `unknown` if nothing matched. */
  platform: Platform | 'unknown';
  /** Human label for the UI, e.g. "Groq". */
  label: string;
  /** How confident we are. */
  confidence: Confidence;
  /** Short reason — "starts with 'gsk_'". */
  reason: string;
  /** Where to send the user for a key. */
  signupUrl: string;
  /** Keyless provider (Kilo, Pollinations, OVH). UI shows "no key needed". */
  keyless?: boolean;
  /** Cloudflare-style "account_id:token" pair. */
  requiresAccountId?: boolean;
  /** Candidate baseUrl (only set for OpenAI-compat probe results). */
  baseUrl?: string;
}

/**
 * The pure prefix detector. Walks KEY_PREFIX_RULES in order, returns the
 * first rule that matches the key's prefix AND length band. If no rule
 * matches, returns a single `unknown` match with a "no match" reason.
 *
 * For an ambiguous `sk-…` key the first matching rule wins (deterministic
 * order based on traffic), and the UI tells the user "we'll probe to
 * confirm" — see probeAmbiguousOpenAICompat() for the probe path.
 */
export function detectProvider(rawKey: string): ProviderMatch[] {
  const key = rawKey.trim();
  if (key.length === 0) {
    return [{ platform: 'unknown', label: 'No key', confidence: 'low', reason: 'empty input', signupUrl: '' }];
  }

  // 1. Find every rule that matches the key's prefix + length band.
  const candidates: { rule: KeyPrefixRule; index: number }[] = [];
  for (let i = 0; i < KEY_PREFIX_RULES.length; i++) {
    const rule = KEY_PREFIX_RULES[i]!;
    if (!key.startsWith(rule.prefix)) continue;
    if (rule.minLength !== undefined && key.length < rule.minLength) continue;
    if (rule.maxLength !== undefined && key.length > rule.maxLength) continue;
    candidates.push({ rule, index: i });
  }

  // 2. If nothing matched, return a single unknown result so the UI can
  //    fall back to the platform dropdown.
  if (candidates.length === 0) {
    return [{
      platform: 'unknown',
      label: 'Unknown provider',
      confidence: 'low',
      reason: `no prefix match for "${key.slice(0, Math.min(8, key.length))}…"`,
      signupUrl: '',
    }];
  }

  // 3. Build the result list. The first candidate is the top match; the
  //    rest are alternatives the user can pick from. Skip the rest of the
  //    `sk-` rules beyond the first — they're noise (every other `sk-` row
  //    is a probe candidate, not an alternative the user would pick).
  const out: ProviderMatch[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    if (i > 0 && c.rule.prefix === 'sk-') break;
    out.push({
      platform: c.rule.platform,
      label: c.rule.label,
      confidence: c.rule.confidence,
      reason: c.rule.reason,
      signupUrl: c.rule.signupUrl,
      ...(c.rule.keyless !== undefined ? { keyless: c.rule.keyless } : {}),
      ...(c.rule.requiresAccountId !== undefined ? { requiresAccountId: c.rule.requiresAccountId } : {}),
    });
  }

  return out;
}

/**
 * Disambiguate an ambiguous `sk-…` token by probing each candidate's
 * `/v1/models` endpoint with the token as a Bearer. The first endpoint
 * that returns 200 with a `data: [...]` body wins.
 *
 * Bounded: up to 3 attempts, 3s each, sequential (cheaper than parallel
 * and the latency cost is small for 3 probes). On any unexpected error
 * the probe resolves to the top prefix-only match — never throws.
 */
export async function probeAmbiguousOpenAICompat(
  rawKey: string,
  prefixMatches: ProviderMatch[],
  options: { signal?: AbortSignal; timeoutMs?: number; maxAttempts?: number } = {},
): Promise<ProviderMatch> {
  const { signal, timeoutMs = 3000, maxAttempts = 3 } = options;
  const top = prefixMatches[0];

  // If the top match is unambiguous, no probe needed.
  if (!top || top.platform === 'unknown' || top.confidence === 'high') return top ?? {
    platform: 'unknown',
    label: 'Unknown provider',
    confidence: 'low',
    reason: 'no candidates',
    signupUrl: '',
  };

  const key = rawKey.trim();
  for (let i = 0; i < Math.min(maxAttempts, OPENAI_COMPAT_PROBE_TARGETS.length); i++) {
    const target = OPENAI_COMPAT_PROBE_TARGETS[i]!;
    if (signal?.aborted) break;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const linked = signal ? () => controller.abort() : null;
      signal?.addEventListener('abort', linked!);
      try {
        const r = await fetch(`${target.baseUrl}/models`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: controller.signal,
        });
        if (r.ok) {
          const body = await r.json().catch(() => null) as { data?: unknown } | null;
          if (body && Array.isArray(body.data)) {
            return {
              platform: target.platform,
              label: OPENAI_COMPAT_PROBE_TARGETS[i]!.platform === target.platform
                ? top.label
                : target.platform,
              confidence: 'high',
              reason: `probed ${target.baseUrl} → 200 (${(body.data as unknown[]).length} models)`,
              signupUrl: top.signupUrl,
              baseUrl: target.baseUrl,
            };
          }
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', linked!);
      }
    } catch {
      // Network error / abort / timeout — try the next candidate.
    }
  }

  // Probe inconclusive — return the prefix-only top match so the UI
  // can still suggest something. The user can override.
  return top;
}
