import type { ChatMessage } from '@freellmapi/shared/types.js';

export type CompressionMode = 'off' | 'safe' | 'aggressive';

export type CompressionEngineId =
  | 'whitespace-normalizer'
  | 'message-dedup'
  | 'json-compactor'
  | 'tool-output-trimmer'
  | 'boilerplate-stripper';

export interface CompressionConfig {
  mode: CompressionMode;
  engines: Record<CompressionEngineId, boolean>;
  /** Discard compressed output if fidelity score drops below this (0..1). */
  minFidelity: number;
  /** Minimum character savings required before accepting compression. */
  minSavingsChars: number;
  /** Maximum characters kept per tool message when tool-output-trimmer runs. */
  maxToolOutputChars: number;
}

export interface CompressionEngineResult {
  engine: CompressionEngineId;
  charsBefore: number;
  charsAfter: number;
  charsSaved: number;
  applied: boolean;
}

export interface CompressionResult {
  messages: ChatMessage[];
  mode: CompressionMode;
  applied: boolean;
  discardedReason?: 'disabled' | 'below_min_savings' | 'fidelity_gate';
  charsBefore: number;
  charsAfter: number;
  charsSaved: number;
  estimatedTokensSaved: number;
  fidelityScore: number;
  engines: CompressionEngineResult[];
}

export interface CompressionStats {
  requestsInspected: number;
  requestsCompressed: number;
  discardedFidelity: number;
  discardedMinSavings: number;
  totalCharsBefore: number;
  totalCharsAfter: number;
  totalTokensSaved: number;
  byEngine: Record<CompressionEngineId, { runs: number; charsSaved: number }>;
}

export const ALL_COMPRESSION_ENGINES: readonly CompressionEngineId[] = [
  'whitespace-normalizer',
  'message-dedup',
  'json-compactor',
  'tool-output-trimmer',
  'boilerplate-stripper',
] as const;

export const DEFAULT_COMPRESSION_CONFIG: CompressionConfig = {
  mode: 'off',
  engines: {
    'whitespace-normalizer': true,
    'message-dedup': true,
    'json-compactor': true,
    'tool-output-trimmer': true,
    'boilerplate-stripper': true,
  },
  minFidelity: 0.9,
  minSavingsChars: 24,
  maxToolOutputChars: 4000,
};
