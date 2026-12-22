import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getSetting, setSetting } from '../../db/index.js';
import { measureMessagesChars, runCompressionEngine } from './engines.js';
import { evaluateCompressionFidelity } from './fidelity-gate.js';
import {
  ALL_COMPRESSION_ENGINES,
  DEFAULT_COMPRESSION_CONFIG,
  type CompressionConfig,
  type CompressionEngineId,
  type CompressionEngineResult,
  type CompressionMode,
  type CompressionResult,
  type CompressionStats,
} from './types.js';

const SETTINGS_KEY_PREFIX = 'compression_config_org_';

function settingKey(orgId: number): string {
  return `${SETTINGS_KEY_PREFIX}${orgId}`;
}

function emptyStats(): CompressionStats {
  return {
    requestsInspected: 0,
    requestsCompressed: 0,
    discardedFidelity: 0,
    discardedMinSavings: 0,
    totalCharsBefore: 0,
    totalCharsAfter: 0,
    totalTokensSaved: 0,
    byEngine: {
      'whitespace-normalizer': { runs: 0, charsSaved: 0 },
      'message-dedup': { runs: 0, charsSaved: 0 },
      'json-compactor': { runs: 0, charsSaved: 0 },
      'tool-output-trimmer': { runs: 0, charsSaved: 0 },
      'boilerplate-stripper': { runs: 0, charsSaved: 0 },
    },
  };
}

const statsByOrg = new Map<number, CompressionStats>();

function getOrgStats(orgId: number): CompressionStats {
  let s = statsByOrg.get(orgId);
  if (!s) {
    s = emptyStats();
    statsByOrg.set(orgId, s);
  }
  return s;
}

export function getCompressionConfig(orgId = 1): CompressionConfig {
  try {
    const raw = getSetting(settingKey(orgId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CompressionConfig>;
      return {
        mode: (parsed.mode === 'safe' || parsed.mode === 'aggressive' || parsed.mode === 'off')
          ? parsed.mode
          : DEFAULT_COMPRESSION_CONFIG.mode,
        engines: {
          ...DEFAULT_COMPRESSION_CONFIG.engines,
          ...(parsed.engines ?? {}),
        },
        minFidelity: typeof parsed.minFidelity === 'number' && parsed.minFidelity >= 0 && parsed.minFidelity <= 1
          ? parsed.minFidelity
          : DEFAULT_COMPRESSION_CONFIG.minFidelity,
        minSavingsChars: typeof parsed.minSavingsChars === 'number' && parsed.minSavingsChars >= 0
          ? Math.round(parsed.minSavingsChars)
          : DEFAULT_COMPRESSION_CONFIG.minSavingsChars,
        maxToolOutputChars: typeof parsed.maxToolOutputChars === 'number' && parsed.maxToolOutputChars >= 200
          ? Math.round(parsed.maxToolOutputChars)
          : DEFAULT_COMPRESSION_CONFIG.maxToolOutputChars,
      };
    }
  } catch {
    // Fall back to default off config on corrupt setting.
  }
  return {
    ...DEFAULT_COMPRESSION_CONFIG,
    engines: { ...DEFAULT_COMPRESSION_CONFIG.engines },
  };
}

export function setCompressionConfig(orgId: number, patch: Partial<CompressionConfig>): CompressionConfig {
  const cur = getCompressionConfig(orgId);
  const next: CompressionConfig = {
    mode: patch.mode ?? cur.mode,
    engines: { ...cur.engines, ...(patch.engines ?? {}) },
    minFidelity: patch.minFidelity !== undefined ? Math.min(1, Math.max(0, patch.minFidelity)) : cur.minFidelity,
    minSavingsChars: patch.minSavingsChars !== undefined ? Math.max(0, Math.round(patch.minSavingsChars)) : cur.minSavingsChars,
    maxToolOutputChars: patch.maxToolOutputChars !== undefined ? Math.max(200, Math.round(patch.maxToolOutputChars)) : cur.maxToolOutputChars,
  };
  setSetting(settingKey(orgId), JSON.stringify(next));
  return next;
}

export function getCompressionStats(orgId = 1): CompressionStats {
  const s = getOrgStats(orgId);
  return {
    ...s,
    byEngine: {
      'whitespace-normalizer': { ...s.byEngine['whitespace-normalizer'] },
      'message-dedup': { ...s.byEngine['message-dedup'] },
      'json-compactor': { ...s.byEngine['json-compactor'] },
      'tool-output-trimmer': { ...s.byEngine['tool-output-trimmer'] },
      'boilerplate-stripper': { ...s.byEngine['boilerplate-stripper'] },
    },
  };
}

export function resetCompressionStats(orgId?: number): void {
  if (orgId === undefined) statsByOrg.clear();
  else statsByOrg.delete(orgId);
}

export function compressMessages(
  messages: ChatMessage[],
  orgId = 1,
  options: { overrideMode?: CompressionMode; overrideConfig?: Partial<CompressionConfig>; recordStats?: boolean } = {},
): CompressionResult {
  const base = getCompressionConfig(orgId);
  const cfg: CompressionConfig = {
    ...base,
    ...(options.overrideConfig ?? {}),
    mode: options.overrideMode ?? options.overrideConfig?.mode ?? base.mode,
    engines: {
      ...base.engines,
      ...(options.overrideConfig?.engines ?? {}),
    },
  };

  const charsBefore = measureMessagesChars(messages);
  if (cfg.mode === 'off') {
    return {
      messages,
      mode: 'off',
      applied: false,
      discardedReason: 'disabled',
      charsBefore,
      charsAfter: charsBefore,
      charsSaved: 0,
      estimatedTokensSaved: 0,
      fidelityScore: 1,
      engines: [],
    };
  }

  const recordStats = options.recordStats !== false;
  const stats = recordStats ? getOrgStats(orgId) : null;
  if (stats) stats.requestsInspected++;

  // Fail-open pipeline: any unexpected throw returns original messages untouched.
  try {
    let working = messages;
    const engineResults: CompressionEngineResult[] = [];
    for (const id of ALL_COMPRESSION_ENGINES) {
      if (!cfg.engines[id]) continue;
      const before = measureMessagesChars(working);
      const next = runCompressionEngine(id, working, cfg);
      const after = measureMessagesChars(next);
      const saved = Math.max(0, before - after);
      engineResults.push({
        engine: id,
        charsBefore: before,
        charsAfter: after,
        charsSaved: saved,
        applied: saved > 0,
      });
      if (saved > 0) working = next;
    }

    const charsAfter = measureMessagesChars(working);
    const charsSaved = Math.max(0, charsBefore - charsAfter);
    const fidelityScore = evaluateCompressionFidelity(messages, working);

    if (fidelityScore < cfg.minFidelity) {
      if (stats) stats.discardedFidelity++;
      return {
        messages,
        mode: cfg.mode,
        applied: false,
        discardedReason: 'fidelity_gate',
        charsBefore,
        charsAfter: charsBefore,
        charsSaved: 0,
        estimatedTokensSaved: 0,
        fidelityScore,
        engines: engineResults,
      };
    }

    if (charsSaved < cfg.minSavingsChars) {
      if (stats) stats.discardedMinSavings++;
      return {
        messages,
        mode: cfg.mode,
        applied: false,
        discardedReason: 'below_min_savings',
        charsBefore,
        charsAfter: charsBefore,
        charsSaved: 0,
        estimatedTokensSaved: 0,
        fidelityScore,
        engines: engineResults,
      };
    }

    const estimatedTokensSaved = Math.round(charsSaved / 4);
    if (stats) {
      stats.requestsCompressed++;
      stats.totalCharsBefore += charsBefore;
      stats.totalCharsAfter += charsAfter;
      stats.totalTokensSaved += estimatedTokensSaved;
      for (const r of engineResults) {
        if (r.applied) {
          const entry = stats.byEngine[r.engine as CompressionEngineId];
          entry.runs++;
          entry.charsSaved += r.charsSaved;
        }
      }
    }

    return {
      messages: working,
      mode: cfg.mode,
      applied: true,
      charsBefore,
      charsAfter,
      charsSaved,
      estimatedTokensSaved,
      fidelityScore,
      engines: engineResults,
    };
  } catch {
    return {
      messages,
      mode: cfg.mode,
      applied: false,
      discardedReason: 'fidelity_gate',
      charsBefore,
      charsAfter: charsBefore,
      charsSaved: 0,
      estimatedTokensSaved: 0,
      fidelityScore: 0,
      engines: [],
    };
  }
}
