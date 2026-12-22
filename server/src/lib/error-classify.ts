// Upstream-error classification shared by the proxy chat path, the responses
// path, and the fusion panel. Pure functions over an error's message/status —
// no I/O — so they live in a neutral lib module that any of those can import
// without forming an import cycle (fusion ↔ proxy in particular).

export function isRetryableError(err: any): boolean {
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests')
    || msg.includes('quota') || msg.includes('resource_exhausted')
    || msg.includes('aborted') || msg.includes('timeout') || msg.includes('etimedout')
    || msg.includes('econnrefused') || msg.includes('econnreset')
    || msg.includes('fetch failed')    // undici transport error (proxy down, DNS, TLS, etc.)
    || msg.includes('503') || msg.includes('unavailable')
    || msg.includes('500') || msg.includes('internal server error')
    // 413: this model's payload limit is too small for the request, but another
    // provider in the fallback chain may have a larger limit. Same reasoning as 503.
    || msg.includes('413') || msg.includes('payload too large') || msg.includes('request body too large')
    || msg.includes('request entity too large') || msg.includes('content too large')
    // 404: model deprecated/removed upstream (e.g. OpenRouter's "no endpoints found"
    // for a model that's been pulled). Rotate to the next model in the chain —
    // setCooldown + the health checker will avoid this model on subsequent requests.
    || msg.includes('404') || msg.includes('not found') || msg.includes('no endpoints found')
    // 403: the key is valid (it passed validateKey, and the health checker
    // disables truly-forbidden keys) but this specific model is off-limits to
    // the key's tier — e.g. gpt-4o on GitHub Models' free tier, subscription-only
    // models on Cloudflare. Another model in the chain is reachable, so fail over
    // instead of 502-ing the whole request. Paired with isModelAccessForbiddenError
    // to rule the model out for this request and a day-long bench. See issue #256.
    || isModelAccessForbiddenError(err)
    // 400: one provider may reject parameters another accepts (e.g. max_tokens
    // limits, unsupported params). The matching pattern is "api error 400"
    // which comes from the OpenAI-compat provider's error formatting, not
    // a bare "400" which is deliberately non-retryable for validation errors.
    || msg.includes('api error 400')
    // 402: this provider/key is out of credits (e.g. HuggingFace Router
    // "API error 402: Payment required"). The SAME model often lives on another
    // provider (Kimi K2.6 is on HF + Cloudflare + NVIDIA), so fail over instead
    // of killing the workflow. Paired with a long cooldown (isPaymentRequiredError)
    // so we don't re-hammer the broke key every retry.
    || isPaymentRequiredError(err)
    // Dead-turn classes from the stream turn-integrity layer (#231 audit):
    // all thrown before any byte reached the client, so another model can
    // serve the request invisibly.
    || msg.includes('empty completion')
    || msg.includes('in-band provider error')
    || msg.includes('stream ended unexpectedly')
    || msg.includes('stream stalled')
    || msg.includes('unparseable inline tool-call dialect');
}

// A 402 Payment Required / out-of-credits error. Distinct from a transient 429:
// it won't recover on the next window, so the caller benches the model+key with
// PAYMENT_REQUIRED_COOLDOWN_MS (a full day) rather than the 90s transient cooldown.
export function isPaymentRequiredError(err: any): boolean {
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('402') || msg.includes('payment required')
    || msg.includes('insufficient_quota') || msg.includes('insufficient credit')
    || msg.includes('insufficient balance');
}

// A 404 "model removed/deprecated upstream" error. It's a MODEL-level failure,
// not a key-level one: every key for the platform will 404 the same way, so the
// retry loop skips the entire model for the rest of the request instead of
// burning one fallback attempt per key on the same dead route.
// (PR #111, credits @barbotkonv.)
export function isModelNotFoundError(err: any): boolean {
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('404') || msg.includes('not found') || msg.includes('no endpoints found');
}

// A 401 Unauthorized / bad-credentials error. The SPECIFIC key is invalid but
// the SAME model via a different provider's key (or a different model entirely)
// may succeed — skip this model and keep walking the chain (#337).
export function isAuthError(err: any): boolean {
  if (err?.status === 401) return true;
  const msg = (err?.message ?? '').toLowerCase();
  // Match provider-formatted 401 messages ("API error 401: Invalid API key",
  // "401: Unauthorized", etc.) but not arbitrary strings containing "401"
  // (e.g. 4010-series model IDs, URL path components).
  return msg.includes('401') && (
    msg.includes('unauthorized') || msg.includes('invalid') || msg.includes('auth')
  );
}

// A 403 Forbidden returned for a specific model behind an otherwise-valid key.
// Drives the same whole-model skip as a 404: every key on this platform's tier
// would be forbidden the same model, so rule it out for the rest of the request
// rather than trying it again with a sibling key. Distinct from a dead key —
// validateKey returns false on 401/403, so the health checker disables genuinely
// forbidden keys; a 403 reaching here is model-not-on-this-tier. See issue #256.
export function isModelAccessForbiddenError(err: any): boolean {
  if (err?.status === 403) return true;
  const msg = (err?.message ?? '').toLowerCase();
  return msg.includes('403') || msg.includes('forbidden');
}

/**
 * Upstream #2350 / #2509: distinguish key-scoped auth/suspension/billing
 * rejections (where only THIS key should be skipped/disabled) from model-level
 * tier gates (403 on one specific model).
 */
export function isKeyScopedAuthOrSuspendedError(err: any): boolean {
  const msg = String(err?.message ?? '').toLowerCase();
  if (err?.status === 401) return true;
  return (
    msg.includes('account suspended') ||
    msg.includes('account disabled') ||
    msg.includes('account deactivated') ||
    msg.includes('api key expired') ||
    msg.includes('api key revoked') ||
    msg.includes('invalid api key') ||
    msg.includes('incorrect api key') ||
    msg.includes('user not found') ||
    msg.includes('billing_not_active') ||
    msg.includes('credits exhausted')
  );
}

/**
 * Upstream #2499: relay/gateway payload-size cap errors (e.g. Cloudflare/Groq
 * request body limits) where shrinking or routing to a larger-window provider
 * immediately succeeds instead of treating it as a hard non-retryable 400.
 */
export function isRelayPayloadCapError(err: any): boolean {
  if (err?.status === 413) return true;
  const msg = String(err?.message ?? '').toLowerCase();
  return (
    msg.includes('payload too large') ||
    msg.includes('request body too large') ||
    msg.includes('request entity too large') ||
    msg.includes('content too large') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length') ||
    msg.includes('prompt is too long') ||
    msg.includes('tokens exceed') ||
    msg.includes('request too large')
  );
}
