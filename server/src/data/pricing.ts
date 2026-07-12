// Phase A.3 (2026-07-12): per-million-token USD pricing table for the
// paid-keys feature. When the proxy logs spend against a paid key, it
// estimates the dollar cost by `usage.prompt_tokens / 1e6 * pricing.in +
//  usage.completion_tokens / 1e6 * pricing.out` and adds it to
// `paid_keys.spend_cents`.
//
// Sourced from each provider's public pricing page at session start; the
// sync script (Phase 0.5) refreshes this via the upstream catalog when
// the catalog service starts publishing prices. For now, the values
// below are a hand-curated snapshot — accurate enough for a "you're
// approaching your cap" warning, not a billing-grade statement.

import type { Platform } from '@freellmapi/shared/types.js';

/** USD per 1M tokens. `null` = unknown (skip the spend update for this model). */
export interface ModelPricing {
  in: number | null;
  out: number | null;
}

const FREE: ModelPricing = { in: 0, out: 0 };

/** Per-(platform, model) pricing. Falls back to `default` per platform. */
export const PRICING: Record<string, Partial<Record<string, ModelPricing>>> = {
  // Free tiers — recorded as $0 so the spend tracker is consistent.
  google: {
    'gemini-2.5-flash': FREE,
    'gemini-2.5-pro': FREE,
    default: FREE,
  },
  groq: {
    default: FREE,
  },
  cerebras: {
    default: FREE,
  },
  nvidia: {
    default: FREE,
  },
  mistral: {
    default: FREE,
  },
  openrouter: {
    // OpenRouter is a meta-router; prices mirror the underlying provider.
    // Free-tier models end in ":free" and are $0. Paid models are routed
    // through but cost real money; we don't track them here — the
    // operator's OpenRouter dashboard is the source of truth.
    default: { in: null, out: null },
  },
  cohere: {
    default: { in: null, out: null },
  },
  ollama: {
    default: FREE,
  },
  // PAID — OpenAI. Prices from https://openai.com/api/pricing/ (snapshot 2026-07-12).
  openai: {
    'gpt-4o':       { in:  2.50, out: 10.00 },
    'gpt-4o-mini':  { in:  0.15, out:  0.60 },
    'gpt-4.1':      { in:  2.00, out:  8.00 },
    'gpt-4.1-mini': { in:  0.40, out:  1.60 },
    'o1':           { in: 15.00, out: 60.00 },
    'o1-mini':      { in:  3.00, out: 12.00 },
    'o3':           { in: 10.00, out: 40.00 },
    'o3-mini':      { in:  1.10, out:  4.40 },
    default:        { in:  2.50, out: 10.00 }, // fall back to gpt-4o
  },
  // PAID — Anthropic. Prices from https://www.anthropic.com/pricing (snapshot 2026-07-12).
  anthropic: {
    'claude-3-5-sonnet-latest':  { in: 3.00, out: 15.00 },
    'claude-3-5-haiku-latest':   { in: 0.80, out:  4.00 },
    'claude-3-opus-latest':      { in: 15.00, out: 75.00 },
    'claude-3-haiku-20240307':   { in: 0.25, out:  1.25 },
    'claude-sonnet-4-20250514':  { in: 3.00, out: 15.00 },
    'claude-opus-4-20250514':    { in: 15.00, out: 75.00 },
    default:                     { in: 3.00, out: 15.00 },
  },
  // PAID — Mistral. Per-million USD.
  mistral_paid: {
    'mistral-large-latest': { in: 2.00, out: 6.00 },
    'mistral-small-latest': { in: 0.20, out: 0.60 },
    default: { in: 2.00, out: 6.00 },
  },
  // PAID — Cohere.
  cohere_paid: {
    'command-r-plus': { in: 2.50, out: 10.00 },
    'command-r':      { in: 0.15, out: 0.60 },
    default: { in: 2.50, out: 10.00 },
  },
  // P-Track Tier 1 — these providers offer small signup credits; treated
  // as paid for billing tracking purposes (the operator's credits, not
  // ours). Once exhausted, they fail back to the free tier or 402.
  together:   { default: { in: 0.20, out: 0.60 } },
  fireworks:  { default: { in: 0.20, out: 0.60 } },
  deepinfra:  { default: { in: 0.13, out: 0.40 } },
  vercel:     { default: { in: null, out: null } },
  perplexity: { default: { in: 1.00, out: 1.00 } }, // Sonar
  // P-Track Tier 2 — CN-region providers, prices in USD.
  dashscope:   { default: { in: 0.20, out: 0.60 } },
  deepseek:    { default: { in: 0.14, out: 0.28 } },
  'moonshot-cn': { default: { in: 2.00, out: 2.00 } }, // Kimi
  aihubmix:    { default: { in: null, out: null } },
  friendli:    { default: { in: null, out: null } },
};

/** Look up the price for a model. Returns null = unknown. */
export function priceFor(platform: Platform, modelId: string): ModelPricing | null {
  const p = PRICING[platform];
  if (!p) return null;
  const m = p[modelId];
  if (m) return m;
  // Anthropic keys are routed through the Anthropic-compat surface as
  // `platform: 'custom'` with a label of "Anthropic (Claude)". Use the
  // anthropic pricing table for those.
  const anthropic = PRICING['anthropic'];
  if (anthropic) {
    const a = anthropic[modelId];
    if (a) return a;
  }
  return p['default'] ?? null;
}

/** Estimate the cost (in cents) of a usage sample. Returns null = unknown. */
export function estimateCostCents(platform: Platform, modelId: string, promptTokens: number, completionTokens: number): number | null {
  const p = priceFor(platform, modelId);
  if (!p || p.in === null || p.out === null) return null;
  const inCost = (promptTokens / 1_000_000) * p.in;
  const outCost = (completionTokens / 1_000_000) * p.out;
  return Math.round((inCost + outCost) * 100);
}
