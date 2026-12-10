import {
  LARGE_PROFILE_FILE_COUNT,
  LARGE_PROFILE_SOURCE_BYTES,
  LARGE_PROFILE_TOTAL_LINES,
  SMALL_HASHING_PROFILE_FILE_COUNT,
  SMALL_HASHING_PROFILE_ID,
  SMALL_HASHING_PROFILE_LINE_COUNT,
  SMALL_HASHING_PROFILE_SOURCE_BYTES,
} from "../test/support/derive-project-profile-fixtures";

export type ProfileBinding = "node" | "browser";
export type ProfileDisposition = "negligible" | "material" | "inconclusive";
export type ProfileRecommendation = "collapse" | "retain" | "retain-insufficient-evidence";

export interface ProfileIdentity {
  readonly projectId: string;
  readonly modules: readonly (readonly [path: string, id: string])[];
  readonly autofixCount: number;
  readonly nfNodes: number;
}

export interface ProfileTimingSample {
  binding: ProfileBinding;
  elapsedMs: number;
}

export interface ProfileTimingRound {
  round: number;
  samples:
    | [ProfileTimingSample, ProfileTimingSample]
    | readonly [ProfileTimingSample, ProfileTimingSample];
}

export interface ProfileDeriveSample extends ProfileTimingSample {
  identity: ProfileIdentity;
}

export interface ProfileDeriveRound {
  round: number;
  samples:
    | [ProfileDeriveSample, ProfileDeriveSample]
    | readonly [ProfileDeriveSample, ProfileDeriveSample];
}

export interface ProfileWorkloadShape {
  fileCount: number;
  lineCount: number;
  sourceBytes: number;
  nfNodes: number;
}

export interface ProfileWorkloadInput {
  id: typeof SMALL_HASHING_PROFILE_ID | "large-100x500";
  shape: ProfileWorkloadShape;
  rounds: ProfileDeriveRound[] | readonly ProfileDeriveRound[];
}

export interface ProfileReportInput {
  revision: {
    commit: string;
    dirty: boolean;
  };
  environment: {
    cpuModel: string;
    logicalCpus: number;
    totalMemoryBytes: number;
    nodeVersion: string;
    dependencies: {
      hashWasm: string;
      nobleHashes: string;
    };
  };
  warmupRounds: number;
  isolatedRounds: ProfileTimingRound[];
  workloads: ProfileWorkloadInput[];
}

export type ProfileReportErrorReason =
  | "binding-order"
  | "dirty-revision"
  | "duplicate-workload"
  | "identity-mismatch"
  | "incomplete-rounds"
  | "invalid-environment"
  | "invalid-revision"
  | "invalid-statistic"
  | "invalid-timing"
  | "missing-workload"
  | "workload-shape";

export class ProfileReportError extends Error {
  readonly reason: ProfileReportErrorReason;

  constructor(reason: ProfileReportErrorReason, message: string) {
    super(message);
    this.name = "ProfileReportError";
    this.reason = reason;
  }
}

export interface ProfileWorkloadSummary {
  readonly wasmMedianMs: number;
  readonly jsMedianMs: number;
  readonly medianDeltaMs: number;
  readonly relativeDelta: number;
  readonly fullRatio: number;
  readonly minDeltaMs: number;
  readonly maxDeltaMs: number;
  readonly medianAbsoluteDeviationMs: number;
  readonly estimatedWasmHashingShare: number | null;
  readonly estimateReason?: "ratio-outside-model";
  readonly disposition: ProfileDisposition;
}

export interface DeriveProjectHashingProfileReport {
  readonly revision: 1;
  readonly sourceRevision: {
    readonly commit: string;
    readonly dirty: false;
  };
  readonly environment: ProfileReportInput["environment"];
  readonly warmupRounds: number;
  readonly measuredRounds: 11;
  readonly isolatedHashing: {
    readonly rounds: readonly ProfileTimingRound[];
    readonly nodeMedianMs: number;
    readonly browserMedianMs: number;
    readonly ratio: number;
  };
  readonly workloads: readonly {
    readonly id: ProfileWorkloadInput["id"];
    readonly shape: ProfileWorkloadShape;
    readonly identity: ProfileIdentity;
    readonly rounds: readonly ProfileDeriveRound[];
    readonly summary: ProfileWorkloadSummary;
  }[];
  readonly recommendation: ProfileRecommendation;
}

const REQUIRED_ROUNDS = 11;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

export function bindingOrder(round: number): readonly [ProfileBinding, ProfileBinding] {
  if (!Number.isSafeInteger(round) || round < 0) {
    throw new ProfileReportError(
      "binding-order",
      `profile round must be a non-negative safe integer, received ${String(round)}`,
    );
  }
  return round % 2 === 0 ? (["node", "browser"] as const) : (["browser", "node"] as const);
}

function finiteNumbers(values: readonly number[]): boolean {
  return values.every((value) => Number.isFinite(value));
}

export function median(values: readonly number[]): number {
  if (values.length === 0 || !finiteNumbers(values)) {
    throw new ProfileReportError("invalid-statistic", "median requires one or more finite values");
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function medianAbsoluteDeviation(values: readonly number[]): number {
  const center = median(values);
  return median(values.map((value) => Math.abs(value - center)));
}

export function estimateHashShare(fullRatio: number, isolatedHashRatio: number): number | null {
  if (
    !Number.isFinite(fullRatio) ||
    !Number.isFinite(isolatedHashRatio) ||
    fullRatio <= 1 ||
    isolatedHashRatio <= 1
  ) {
    return null;
  }
  return (fullRatio - 1) / (isolatedHashRatio - 1);
}

export function classifyWorkload(input: {
  readonly wasmMedianMs: number;
  readonly medianDeltaMs: number;
  readonly medianAbsoluteDeviationMs: number;
}): ProfileDisposition {
  const { wasmMedianMs, medianDeltaMs, medianAbsoluteDeviationMs } = input;
  if (
    !Number.isFinite(wasmMedianMs) ||
    wasmMedianMs <= 0 ||
    !Number.isFinite(medianDeltaMs) ||
    !Number.isFinite(medianAbsoluteDeviationMs) ||
    medianAbsoluteDeviationMs < 0
  ) {
    throw new ProfileReportError(
      "invalid-statistic",
      "workload classification requires finite positive baseline and non-negative spread",
    );
  }
  const negligibleBound = Math.max(2, 0.02 * wasmMedianMs);
  if (medianDeltaMs <= negligibleBound && medianAbsoluteDeviationMs <= negligibleBound) {
    return "negligible";
  }
  const materialBound = Math.max(5, 0.05 * wasmMedianMs);
  if (medianDeltaMs >= materialBound && medianDeltaMs >= 3 * medianAbsoluteDeviationMs) {
    return "material";
  }
  return "inconclusive";
}

function validateTimingRounds(rounds: readonly ProfileTimingRound[], label: string): void {
  if (rounds.length !== REQUIRED_ROUNDS) {
    throw new ProfileReportError(
      "incomplete-rounds",
      `${label} requires ${REQUIRED_ROUNDS} paired rounds, received ${rounds.length}`,
    );
  }
  rounds.forEach((round, index) => {
    if (round.round !== index) {
      throw new ProfileReportError(
        "binding-order",
        `${label} round index ${index} carries round ${String(round.round)}`,
      );
    }
    const expected = bindingOrder(index);
    if (
      round.samples.length !== 2 ||
      round.samples[0]?.binding !== expected[0] ||
      round.samples[1]?.binding !== expected[1]
    ) {
      throw new ProfileReportError(
        "binding-order",
        `${label} round ${index} does not follow ${expected.join(" then ")}`,
      );
    }
    for (const sample of round.samples) {
      if (!Number.isFinite(sample.elapsedMs) || sample.elapsedMs <= 0) {
        throw new ProfileReportError(
          "invalid-timing",
          `${label} round ${index} has invalid ${sample.binding} timing`,
        );
      }
    }
  });
}

function sampleFor(round: ProfileTimingRound, binding: ProfileBinding): ProfileTimingSample {
  const sample = round.samples.find((candidate) => candidate.binding === binding);
  if (sample === undefined) {
    throw new ProfileReportError("binding-order", `round ${round.round} has no ${binding} sample`);
  }
  return sample;
}

function expectedShape(id: ProfileWorkloadInput["id"]): Omit<ProfileWorkloadShape, "nfNodes"> {
  if (id === SMALL_HASHING_PROFILE_ID) {
    return {
      fileCount: SMALL_HASHING_PROFILE_FILE_COUNT,
      lineCount: SMALL_HASHING_PROFILE_LINE_COUNT,
      sourceBytes: SMALL_HASHING_PROFILE_SOURCE_BYTES,
    };
  }
  return {
    fileCount: LARGE_PROFILE_FILE_COUNT,
    lineCount: LARGE_PROFILE_TOTAL_LINES,
    sourceBytes: LARGE_PROFILE_SOURCE_BYTES,
  };
}

function validateShape(workload: ProfileWorkloadInput): void {
  const expected = expectedShape(workload.id);
  if (
    workload.shape.fileCount !== expected.fileCount ||
    workload.shape.lineCount !== expected.lineCount ||
    workload.shape.sourceBytes !== expected.sourceBytes ||
    !Number.isSafeInteger(workload.shape.nfNodes) ||
    workload.shape.nfNodes <= 0
  ) {
    throw new ProfileReportError(
      "workload-shape",
      `${workload.id} does not match its registered source shape`,
    );
  }
}

function sameIdentity(left: ProfileIdentity, right: ProfileIdentity): boolean {
  return (
    left.projectId === right.projectId &&
    left.autofixCount === right.autofixCount &&
    left.nfNodes === right.nfNodes &&
    JSON.stringify(left.modules) === JSON.stringify(right.modules)
  );
}

function validateIdentity(workload: ProfileWorkloadInput): ProfileIdentity {
  const first = workload.rounds[0]?.samples[0]?.identity;
  if (first === undefined) {
    throw new ProfileReportError(
      "incomplete-rounds",
      `${workload.id} has no identity-bearing first sample`,
    );
  }
  for (const round of workload.rounds) {
    for (const sample of round.samples) {
      if (!sameIdentity(first, sample.identity)) {
        throw new ProfileReportError(
          "identity-mismatch",
          `${workload.id} ${sample.binding} identity disagrees in round ${round.round}`,
        );
      }
    }
  }
  if (first.nfNodes !== workload.shape.nfNodes) {
    throw new ProfileReportError(
      "workload-shape",
      `${workload.id} shape and derived NF-node counts disagree`,
    );
  }
  const modulePaths = new Set(first.modules.map(([path]) => path));
  if (
    first.modules.length !== workload.shape.fileCount ||
    modulePaths.size !== first.modules.length
  ) {
    throw new ProfileReportError(
      "workload-shape",
      `${workload.id} shape and identity module rosters disagree`,
    );
  }
  return first;
}

function summaryFor(
  workload: ProfileWorkloadInput,
  isolatedHashRatio: number,
): ProfileWorkloadSummary {
  const nodeSamples = workload.rounds.map((round) => sampleFor(round, "node").elapsedMs);
  const browserSamples = workload.rounds.map((round) => sampleFor(round, "browser").elapsedMs);
  const deltas = workload.rounds.map(
    (round) => sampleFor(round, "browser").elapsedMs - sampleFor(round, "node").elapsedMs,
  );
  const wasmMedianMs = median(nodeSamples);
  const jsMedianMs = median(browserSamples);
  const medianDeltaMs = median(deltas);
  const fullRatio = jsMedianMs / wasmMedianMs;
  const estimatedWasmHashingShare = estimateHashShare(fullRatio, isolatedHashRatio);
  const medianAbsoluteDeviationMs = medianAbsoluteDeviation(deltas);
  const base = {
    wasmMedianMs,
    jsMedianMs,
    medianDeltaMs,
    relativeDelta: medianDeltaMs / wasmMedianMs,
    fullRatio,
    minDeltaMs: Math.min(...deltas),
    maxDeltaMs: Math.max(...deltas),
    medianAbsoluteDeviationMs,
    estimatedWasmHashingShare,
    disposition: classifyWorkload({
      wasmMedianMs,
      medianDeltaMs,
      medianAbsoluteDeviationMs,
    }),
  };
  return estimatedWasmHashingShare === null
    ? Object.freeze({ ...base, estimateReason: "ratio-outside-model" as const })
    : Object.freeze(base);
}

export function assembleProfileReport(
  input: ProfileReportInput,
): DeriveProjectHashingProfileReport {
  if (!COMMIT_PATTERN.test(input.revision.commit)) {
    throw new ProfileReportError(
      "invalid-revision",
      "profile source revision must be a 40-character lowercase git hash",
    );
  }
  if (input.revision.dirty) {
    throw new ProfileReportError(
      "dirty-revision",
      "a dirty checkout cannot publish reproducible profile evidence",
    );
  }
  if (
    input.environment.cpuModel.length === 0 ||
    !Number.isSafeInteger(input.environment.logicalCpus) ||
    input.environment.logicalCpus <= 0 ||
    !Number.isSafeInteger(input.environment.totalMemoryBytes) ||
    input.environment.totalMemoryBytes <= 0 ||
    input.environment.nodeVersion.length === 0 ||
    input.environment.dependencies.hashWasm.length === 0 ||
    input.environment.dependencies.nobleHashes.length === 0 ||
    !Number.isSafeInteger(input.warmupRounds) ||
    input.warmupRounds <= 0
  ) {
    throw new ProfileReportError(
      "invalid-environment",
      "profile environment and warm-up metadata must be complete",
    );
  }

  validateTimingRounds(input.isolatedRounds, "isolated hashing");
  const isolatedNode = input.isolatedRounds.map((round) => sampleFor(round, "node").elapsedMs);
  const isolatedBrowser = input.isolatedRounds.map(
    (round) => sampleFor(round, "browser").elapsedMs,
  );
  const nodeMedianMs = median(isolatedNode);
  const browserMedianMs = median(isolatedBrowser);
  const isolatedHashRatio = browserMedianMs / nodeMedianMs;

  const expectedIds = new Set<ProfileWorkloadInput["id"]>([
    SMALL_HASHING_PROFILE_ID,
    "large-100x500",
  ]);
  if (input.workloads.length !== expectedIds.size) {
    throw new ProfileReportError(
      "missing-workload",
      "profile report requires the small-module and large registered workload",
    );
  }
  const seen = new Set<ProfileWorkloadInput["id"]>();
  const workloads = input.workloads.map((workload) => {
    if (seen.has(workload.id)) {
      throw new ProfileReportError(
        "duplicate-workload",
        `profile report repeats workload ${workload.id}`,
      );
    }
    seen.add(workload.id);
    expectedIds.delete(workload.id);
    validateShape(workload);
    validateTimingRounds(workload.rounds, workload.id);
    const identity = validateIdentity(workload);
    return Object.freeze({
      id: workload.id,
      shape: Object.freeze({ ...workload.shape }),
      identity,
      rounds: Object.freeze([...workload.rounds]),
      summary: summaryFor(workload, isolatedHashRatio),
    });
  });
  if (expectedIds.size > 0) {
    throw new ProfileReportError(
      "missing-workload",
      `profile report is missing ${[...expectedIds].join(", ")}`,
    );
  }

  const dispositions = workloads.map(({ summary }) => summary.disposition);
  const recommendation: ProfileRecommendation = dispositions.every(
    (disposition) => disposition === "negligible",
  )
    ? "collapse"
    : dispositions.some((disposition) => disposition === "material")
      ? "retain"
      : "retain-insufficient-evidence";

  return Object.freeze({
    revision: 1 as const,
    sourceRevision: Object.freeze({
      commit: input.revision.commit,
      dirty: false as const,
    }),
    environment: Object.freeze({
      ...input.environment,
      dependencies: Object.freeze({ ...input.environment.dependencies }),
    }),
    warmupRounds: input.warmupRounds,
    measuredRounds: REQUIRED_ROUNDS as 11,
    isolatedHashing: Object.freeze({
      rounds: Object.freeze([...input.isolatedRounds]),
      nodeMedianMs,
      browserMedianMs,
      ratio: isolatedHashRatio,
    }),
    workloads: Object.freeze(workloads),
    recommendation,
  });
}
