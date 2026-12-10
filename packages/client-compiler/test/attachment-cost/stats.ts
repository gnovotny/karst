/**
 * Paired statistics for attachment cost budgets: a statistic of the
 * candidate minus the same statistic of the baseline, with a percentile bootstrap 95% interval
 * that resamples paired blocks. A budget passes only when the whole interval is within it.
 */

/** Deterministic PRNG (mulberry32) so a record's intervals are reproducible from its samples. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (position - low);
}
export const median = (values: readonly number[]) => quantile(values, 0.5);
export const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

export interface PairedEstimate {
  readonly baseline: number;
  readonly candidate: number;
  readonly delta: number;
  readonly ci95: readonly [number, number];
  /** delta / baseline and its interval, for relative budgets. */
  readonly ratio: number;
  readonly ratioCi95: readonly [number, number];
}

/**
 * `statistic` reduces one arm's blocks (each block a list of observations) to a number. Blocks
 * are resampled as pairs, so within-block pairing and per-page clustering are preserved.
 */
export function pairedBootstrap(
  baseline: readonly (readonly number[])[],
  candidate: readonly (readonly number[])[],
  statistic: (values: readonly number[]) => number,
  resamples = 10_000,
  seed = 1,
): PairedEstimate {
  if (baseline.length !== candidate.length || baseline.length === 0)
    throw new Error("unpaired blocks");
  const of = (blocks: readonly (readonly number[])[], indices: readonly number[]) =>
    statistic(indices.flatMap((index) => blocks[index]!));
  const all = baseline.map((_, index) => index);
  const base = of(baseline, all);
  const cand = of(candidate, all);
  const next = random(seed);
  const deltas: number[] = [];
  const ratios: number[] = [];
  for (let resample = 0; resample < resamples; resample++) {
    const indices = all.map(() => Math.floor(next() * all.length));
    const b = of(baseline, indices);
    const c = of(candidate, indices);
    deltas.push(c - b);
    ratios.push((c - b) / b);
  }
  return {
    baseline: base,
    candidate: cand,
    delta: cand - base,
    ci95: [quantile(deltas, 0.025), quantile(deltas, 0.975)],
    ratio: (cand - base) / base,
    ratioCi95: [quantile(ratios, 0.025), quantile(ratios, 0.975)],
  };
}

export type Verdict = "PASS" | "FAIL" | "INCONCLUSIVE";

/** Upper-bound budget: PASS when the interval's upper end is within it, FAIL when its lower end exceeds it. */
export function verdict(ci: readonly [number, number], limit: number): Verdict {
  if (ci[1] <= limit) return "PASS";
  if (ci[0] > limit) return "FAIL";
  return "INCONCLUSIVE";
}

/** The weaker of several verdicts on one row (any FAIL fails; else any INCONCLUSIVE). */
export function combine(...verdicts: readonly Verdict[]): Verdict {
  if (verdicts.includes("FAIL")) return "FAIL";
  if (verdicts.includes("INCONCLUSIVE")) return "INCONCLUSIVE";
  return "PASS";
}

export interface Estimate {
  readonly estimate: number;
  readonly ci95: readonly [number, number];
}

/**
 * One arm's statistic with a percentile bootstrap 95% interval over its blocks (the active rows'
 * absolute budgets: active event p95, rollback peak and retained growth).
 */
export function bootstrap(
  blocks: readonly (readonly number[])[],
  statistic: (values: readonly number[]) => number,
  resamples = 10_000,
  seed = 1,
): Estimate {
  if (blocks.length === 0) throw new Error("no blocks");
  const of = (indices: readonly number[]) => statistic(indices.flatMap((index) => blocks[index]!));
  const all = blocks.map((_, index) => index);
  const next = random(seed);
  const values: number[] = [];
  for (let resample = 0; resample < resamples; resample++)
    values.push(of(all.map(() => Math.floor(next() * all.length))));
  return { estimate: of(all), ci95: [quantile(values, 0.025), quantile(values, 0.975)] };
}
