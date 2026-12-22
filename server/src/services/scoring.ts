// ── Bandit routing score ────────────────────────────────────────────────────
//
// A redesign of the analytics-driven router. Instead of summing a pile of
// hand-tuned, dimensionally-incompatible bonuses (a probability + a raw latency
// term + an intelligence term, each hand-capped to keep orderings sane), every
// signal here is normalized to [0, 1] and combined as a CONVEX COMBINATION:
//
//   base = w_rel·reliability + w_speed·speed + w_intel·intelligence
//          (weights are a preset that sums to 1, so base ∈ [0, 1])
//
// Two always-on GUARDRAILS then multiply the base — they never reorder good
// models against each other, they only pull a model down as it gets dangerous:
//
//   effective = base × headroomFactor × rateLimitFactor
//
//   headroomFactor  → protects a model that is nearly out of its free quota
//   rateLimitFactor → demotes a model that is currently throwing 429s
//
// Reliability is drawn from a Beta posterior (Thompson sampling) so exploration
// is automatic and proportional to uncertainty — a model is never permanently
// frozen out after a couple of failures. Speed and intelligence are
// deterministic. The result stays in a bounded, interpretable range and no term
// needs a manual cap to "still beat a 0%-success model".

export interface RoutingWeights {
  reliability: number;
  speed: number;
  intelligence: number;
}

// Strategy is either the legacy manual chain ('priority'), one of the bandit
// presets, or 'custom' (a user-tuned weight vector persisted in settings — see
// router.ts). Each is just a weight vector — the engine is identical.
export type RoutingStrategy = 'priority' | 'balanced' | 'smartest' | 'fastest' | 'reliable' | 'custom';

export const BANDIT_PRESETS: Record<Exclude<RoutingStrategy, 'priority' | 'custom'>, RoutingWeights> = {
  // Reliability leads; speed and intelligence split the rest evenly.
  balanced: { reliability: 0.5, speed: 0.25, intelligence: 0.25 },
  // Intelligence leads, but reliability still carries real weight so a smart
  // model that keeps failing doesn't win.
  smartest: { reliability: 0.35, speed: 0.1, intelligence: 0.55 },
  // Speed leads; reliability keeps a fast-but-broken model from winning.
  fastest: { reliability: 0.35, speed: 0.55, intelligence: 0.1 },
  // Reliability dominates — for clients that just want it to work.
  reliable: { reliability: 0.7, speed: 0.15, intelligence: 0.15 },
};

// Analytics-driven routing is on by default ('balanced'). Operators who want the
// old hand-ordered chain can switch the strategy to 'priority' from the
// dashboard or PUT /api/fallback/routing.
export const DEFAULT_STRATEGY: RoutingStrategy = 'balanced';

// ── Reliability ───────────────────────────────────────────────────────────
// Beta(1,1) prior = uniform: an unseen model is genuinely uncertain, not assumed
// good or bad. With decay-weighted pseudo-counts the alpha/beta are continuous.
export const PRIOR_SUCCESS = 1;
export const PRIOR_FAILURE = 1;

export function reliabilityPosterior(successes: number, failures: number): { alpha: number; beta: number } {
  return {
    alpha: Math.max(0, successes) + PRIOR_SUCCESS,
    beta: Math.max(0, failures) + PRIOR_FAILURE,
  };
}

// Deterministic expected reliability — used for the dashboard display score.
export function expectedReliability(successes: number, failures: number): number {
  const { alpha, beta } = reliabilityPosterior(successes, failures);
  return alpha / (alpha + beta);
}

// ── Speed (throughput + TTFB blended into one [0,1] axis) ───────────────────
// Throughput uses a saturating curve so one very fast tiny model can't make a
// perfectly-fine larger model look "slow" (the global-max-normalization bug in
// the fork). TTFB is a simple linear ramp from "instant" to "painfully slow".
export const SPEED_SCALE_TOK_S = 60;   // tok/s at which throughput ≈ 0.63
export const TTFB_BEST_MS = 300;       // ≤ this → full latency credit
export const TTFB_WORST_MS = 5000;     // ≥ this → zero latency credit
const THROUGHPUT_WEIGHT = 0.6;         // within the speed axis
const TTFB_WEIGHT = 0.4;
// Optimistic prior so unmeasured models still get explored on the speed axis.
export const SPEED_PRIOR = 0.6;

function throughputScore(tokPerSec: number): number {
  if (tokPerSec <= 0) return 0;
  return 1 - Math.exp(-tokPerSec / SPEED_SCALE_TOK_S);
}

function ttfbScore(ttfbMs: number): number {
  if (ttfbMs <= TTFB_BEST_MS) return 1;
  if (ttfbMs >= TTFB_WORST_MS) return 0;
  return 1 - (ttfbMs - TTFB_BEST_MS) / (TTFB_WORST_MS - TTFB_BEST_MS);
}

/**
 * Blend throughput and TTFB into a single [0,1] speed score.
 * `tokPerSec <= 0` means no successful samples → return the exploration prior.
 * `ttfbMs === null` means we have throughput but no first-byte timing → fall
 * back to throughput alone rather than guessing latency.
 */
export function speedScore(tokPerSec: number, ttfbMs: number | null): number {
  if (tokPerSec <= 0 && ttfbMs === null) return SPEED_PRIOR;
  const tp = throughputScore(tokPerSec);
  if (ttfbMs === null) return tp;
  if (tokPerSec <= 0) return ttfbScore(ttfbMs);
  return THROUGHPUT_WEIGHT * tp + TTFB_WEIGHT * ttfbScore(ttfbMs);
}

// ── Intelligence ────────────────────────────────────────────────────────────
// Caller supplies a composite (tier-first, rank-as-tiebreaker — see router) and
// the min/max across the enabled chain. We min-max normalize to [0,1], 1 = best.
export function intelligenceScore(composite: number, min: number, max: number): number {
  if (max <= min) return 1; // single model or all equal → neutral-high
  return (composite - min) / (max - min);
}

// ── Guardrail: free-quota headroom ──────────────────────────────────────────
// Multiplier that stays at 1 while a model has comfortable monthly headroom and
// ramps down to a floor as it approaches its free-tier cap, so we stop steering
// traffic at a model we're about to burn out. Unknown budget (0) → no opinion.
export const HEADROOM_FLOOR = 0.1;
export const HEADROOM_RAMP_START = 0.2; // start protecting at 20% remaining

export interface HeadroomOptions {
  rampStart?: number;
  floor?: number;
}

function headroomRamp(remainingFraction: number, opts?: HeadroomOptions): number {
  const rampStart = (opts?.rampStart !== undefined && Number.isFinite(opts.rampStart) && opts.rampStart > 0 && opts.rampStart <= 1)
    ? opts.rampStart
    : HEADROOM_RAMP_START;
  const floor = (opts?.floor !== undefined && Number.isFinite(opts.floor) && opts.floor >= 0 && opts.floor <= 1)
    ? opts.floor
    : HEADROOM_FLOOR;
  const rem = Math.max(0, Math.min(1, remainingFraction));
  if (rem >= rampStart) return 1;
  return floor + (1 - floor) * (rem / rampStart);
}

export function headroomFactor(usedTokens: number, budgetTokens: number, opts?: HeadroomOptions): number {
  if (!budgetTokens || budgetTokens <= 0) return 1; // unknown budget → no opinion
  return headroomRamp(1 - usedTokens / budgetTokens, opts);
}

/** Rate-window headroom guardrail (upstream #899/#989): demotes models as
 *  their live RPM/TPM/RPD/TPD utilization nears 100%, before hitting a 429. */
export function rateWindowHeadroomFactor(utilizationFraction: number, opts?: HeadroomOptions): number {
  if (!Number.isFinite(utilizationFraction) || utilizationFraction <= 0) return 1;
  return headroomRamp(1 - utilizationFraction, opts);
}

// ── Guardrail: live rate-limit penalty ──────────────────────────────────────
// Maps the existing 0..MAX_PENALTY 429 penalty to a multiplier. At max penalty a
// model keeps 40% of its score — demoted hard but never fully excluded, so it
// can recover once the penalty decays.
export const MAX_PENALTY = 10;
export const RATE_LIMIT_MAX_DAMP = 0.6;

export function rateLimitFactor(penalty: number): number {
  const p = Math.min(Math.max(0, penalty), MAX_PENALTY);
  return 1 - (p / MAX_PENALTY) * RATE_LIMIT_MAX_DAMP;
}

// ── Dynamic Degradation (Phase 3.1) ─────────────────────────────────────────
// Replaces the flat rateLimitFactor with severity-weighted penalties so a
// polite 429 doesn't demote a model as hard as a hard 5xx, and a string of
// consecutive hard failures puts the model on a critical cooldown. Tiers are
// configured via env (DEGRADATION_*). The factor still bottoms out at 0.4 so
// a degraded model keeps 40% of its score — it can recover when the penalty
// decays, never permanently exiled.

export type FailureSeverity = 'minor' | 'major' | 'critical';

export interface DegradationPenalty {
  severity: FailureSeverity;
  halfLifeMs: number;
  perHit: number;
  max: number;
}

export interface DegradationConfig {
  minor: DegradationPenalty;
  major: DegradationPenalty;
  critical: DegradationPenalty;
  /** Multiplicative compounding for consecutive hits within a window. */
  compoundMultiplier: number;
  /** How long to remember a hit for "consecutive" counting. */
  consecutiveWindowMs: number;
  /** Floor of the degradation factor (multiplicative on the score). */
  minFactor: number;
}

const DEFAULT_DEGRADATION_CONFIG: DegradationConfig = {
  minor: { severity: 'minor', halfLifeMs: 2 * 60_000, perHit: 1, max: 5 },     // 2 min half-life
  major: { severity: 'major', halfLifeMs: 15 * 60_000, perHit: 3, max: 8 },    // 15 min half-life
  critical: { severity: 'critical', halfLifeMs: 60 * 60_000, perHit: 5, max: 10 }, // 60 min half-life
  compoundMultiplier: 1.4,
  consecutiveWindowMs: 5 * 60_000,
  minFactor: 0.4,
};

// Read thresholds from env at call time (not module load) so tests and
// operators can override without re-importing.
export function degradationConfig(): DegradationConfig {
  return {
    ...DEFAULT_DEGRADATION_CONFIG,
    minor: {
      ...DEFAULT_DEGRADATION_CONFIG.minor,
      halfLifeMs: (Number(process.env.DEGRADATION_MINOR_HALFLIFE_MIN) || 2) * 60_000,
      perHit: Number(process.env.DEGRADATION_MINOR_PERHIT) || 1,
      max: Number(process.env.DEGRADATION_MINOR_MAX) || 5,
    },
    major: {
      ...DEFAULT_DEGRADATION_CONFIG.major,
      halfLifeMs: (Number(process.env.DEGRADATION_MAJOR_HALFLIFE_MIN) || 15) * 60_000,
      perHit: Number(process.env.DEGRADATION_MAJOR_PERHIT) || 3,
      max: Number(process.env.DEGRADATION_MAJOR_MAX) || 8,
    },
    critical: {
      ...DEFAULT_DEGRADATION_CONFIG.critical,
      halfLifeMs: (Number(process.env.DEGRADATION_CRITICAL_HALFLIFE_MIN) || 60) * 60_000,
      perHit: Number(process.env.DEGRADATION_CRITICAL_PERHIT) || 5,
      max: Number(process.env.DEGRADATION_CRITICAL_MAX) || 10,
    },
    compoundMultiplier: Number(process.env.DEGRADATION_COMPOUND_MULTIPLIER) || 1.4,
    consecutiveWindowMs: (Number(process.env.DEGRADATION_CONSECUTIVE_WINDOW_MIN) || 5) * 60_000,
    minFactor: Number(process.env.DEGRADATION_MIN_FACTOR) || 0.4,
  };
}

/**
 * Compute the degradation factor [minFactor, 1] from the current penalty for
 * a given severity tier. Smooth curve via (1 - p/max)^1.5:
 *   - At zero penalty: factor = 1.0 (no damping)
 *   - At max penalty: factor = minFactor (model keeps its floor)
 *   - Half-max penalty: factor ≈ 0.65 (the band where the drop is steepest)
 * The exponent 1.5 gives a smoother-than-linear curve so a single transient
 * failure doesn't slam the model; sustained failures push the score down.
 */
export function degradationFactor(penalty: number, severity: FailureSeverity): number {
  const cfg = degradationConfig();
  const tier = cfg[severity];
  const p = Math.min(Math.max(0, penalty), tier.max);
  const ratio = 1 - p / tier.max;
  // Math.pow handles ratio = 0 cleanly (returns 0). Math.pow(undefined, ...) was
  // a real failure mode in the previous sigmoid attempt when tier.max was 0.
  const eased = Math.pow(ratio, 1.5);
  return cfg.minFactor + (1 - cfg.minFactor) * eased;
}

// ── Beta sampler (Marsaglia & Tsang via two Gamma draws) ────────────────────
function randomNormal(): number {
  const u1 = Math.random() || Number.EPSILON;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * Math.random());
}

function sampleGamma(shape: number): number {
  if (shape < 1) return sampleGamma(shape + 1) * Math.pow(Math.random() || Number.EPSILON, 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = randomNormal(); v = 1 + c * x; } while (v <= 0);
    v = v ** 3;
    const u = Math.random();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function sampleBeta(alpha: number, beta: number): number {
  const x = sampleGamma(alpha);
  const y = sampleGamma(beta);
  const sum = x + y;
  return sum > 0 ? x / sum : 0.5;
}

// ── The combined score ──────────────────────────────────────────────────────
export interface ScoreInputs {
  reliability: number;   // [0,1] — sampled (routing) or expected (display)
  speed: number;         // [0,1]
  intelligence: number;  // [0,1]
  headroom: number;      // [floor,1] multiplier
  rateLimit: number;     // [floor,1] multiplier
}

/**
 * Convex base (∈[0,1]) × the two guardrail multipliers. The weights are assumed
 * to sum to 1; if a caller passes a non-normalized vector we renormalize so the
 * base never escapes [0,1].
 */
export function combineScore(inputs: ScoreInputs, weights: RoutingWeights): number {
  const wSum = weights.reliability + weights.speed + weights.intelligence || 1;
  const base =
    (weights.reliability * inputs.reliability +
      weights.speed * inputs.speed +
      weights.intelligence * inputs.intelligence) / wSum;
  return base * inputs.headroom * inputs.rateLimit;
}

// ── Phase 3.4 — Benchmark intelligence composite ─────────────────────────
//
// Replaces the hand-tuned `intelligence_rank` integer for routing decisions.
// Three benchmarks get a weighted average (each [0,1]) producing a single
// `intelligence_composite` in [0,1]:
//
//   composite = 0.5·swe_bench + 0.3·mmlu + 0.2·(aa_intelligence / 100)
//
// Weights:
//   swe_bench_score  → most predictive of real coding utility (50%)
//   mmlu_score       → broad knowledge coverage, easy to compare across vendors (30%)
//   aa_intelligence  → Artificial Analysis composite (0–100, normalized) (20%)
//
// Returns null when nothing is known so the router can fall back to the
// integer `intelligence_rank` for chain ordering. Missing benchmarks are
// treated as zero — a model with only SWE-bench data still gets scored.
export interface BenchmarkScoring {
  swe_bench_score: number | null;
  mmlu_score: number | null;
  aa_intelligence: number | null;
}

const COMPOSITE_WEIGHTS = {
  swe_bench: 0.5,
  mmlu: 0.3,
  aa: 0.2,
} as const;

export function intelligenceComposite(b: BenchmarkScoring): number | null {
  const swe = b.swe_bench_score;
  const mmlu = b.mmlu_score;
  const aa = b.aa_intelligence;
  if (swe == null && mmlu == null && aa == null) {
    return null;
  }
  const sweTerm = (swe ?? 0) * COMPOSITE_WEIGHTS.swe_bench;
  const mmluTerm = (mmlu ?? 0) * COMPOSITE_WEIGHTS.mmlu;
  // AA Intelligence Index is published on a 0-100 scale; normalize.
  const aaTerm = aa == null ? 0 : (Math.max(0, Math.min(100, aa)) / 100) * COMPOSITE_WEIGHTS.aa;
  const raw = sweTerm + mmluTerm + aaTerm;
  // Renormalize when one or more benchmarks are missing so a model with only
  // SWE-bench data isn't unfairly penalised for the missing 30% of weight.
  const providedWeight =
    (swe != null ? COMPOSITE_WEIGHTS.swe_bench : 0) +
    (mmlu != null ? COMPOSITE_WEIGHTS.mmlu : 0) +
    (aa != null ? COMPOSITE_WEIGHTS.aa : 0);
  if (providedWeight === 0) return null;
  return Math.max(0, Math.min(1, raw / providedWeight));
}
