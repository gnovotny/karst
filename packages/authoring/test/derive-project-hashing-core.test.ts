import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import {
  ProfileReportError,
  assembleProfileReport,
  bindingOrder,
  classifyWorkload,
  estimateHashShare,
  median,
  medianAbsoluteDeviation,
  type ProfileBinding,
  type ProfileIdentity,
  type ProfileReportInput,
  type ProfileTimingRound,
  type ProfileWorkloadInput,
} from "../bench/derive-project-hashing-core";

const ID_A = `prj_${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const MODULE_A = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const IDENTITY: ProfileIdentity = Object.freeze({
  projectId: ID_A,
  modules: Object.freeze([Object.freeze(["app/main.tsx", MODULE_A] as const)]),
  exports: Object.freeze([Object.freeze(["value", "app/main.tsx"] as const)]),
  autofixCount: 0,
  nfNodes: 7,
});

function timingRound(round: number, nodeMs: number, browserMs: number): ProfileTimingRound {
  const byBinding = {
    node: Object.freeze({ binding: "node" as const, elapsedMs: nodeMs }),
    browser: Object.freeze({
      binding: "browser" as const,
      elapsedMs: browserMs,
    }),
  };
  const [first, second] = bindingOrder(round);
  return Object.freeze({
    round,
    samples: Object.freeze([byBinding[first], byBinding[second]] as const),
  });
}

function workload(
  id: ProfileWorkloadInput["id"],
  shape: ProfileWorkloadInput["shape"],
  nodeMs: number,
  browserMs: number,
): ProfileWorkloadInput {
  const identity: ProfileIdentity = Object.freeze({
    ...IDENTITY,
    modules: Object.freeze(
      Array.from({ length: shape.fileCount }, (_, index) =>
        Object.freeze([
          index === 0 ? "app/main.tsx" : `app/perf/module-${String(index).padStart(3, "0")}.tsx`,
          MODULE_A,
        ] as const),
      ),
    ),
    nfNodes: shape.nfNodes,
  });
  return Object.freeze({
    id,
    shape,
    rounds: Object.freeze(
      Array.from({ length: 11 }, (_, round) => {
        const [first, second] = bindingOrder(round);
        const sample = (binding: ProfileBinding) =>
          Object.freeze({
            binding,
            elapsedMs: binding === "node" ? nodeMs : browserMs,
            identity,
          });
        return Object.freeze({
          round,
          samples: Object.freeze([sample(first), sample(second)] as const),
        });
      }),
    ),
  });
}

function validInput(): ProfileReportInput {
  return {
    revision: {
      commit: "a".repeat(40),
      dirty: false,
    },
    environment: {
      cpuModel: "Fixture CPU",
      logicalCpus: 8,
      totalMemoryBytes: 16_000_000_000,
      nodeVersion: "v24.16.0",
      dependencies: {
        hashWasm: "4.12.0",
        nobleHashes: "2.2.0",
      },
    },
    warmupRounds: 2,
    isolatedRounds: Array.from({ length: 11 }, (_, round) => timingRound(round, 10, 50)),
    workloads: [
      workload(
        "small-module",
        {
          fileCount: 1,
          lineCount: 3,
          sourceBytes: 47,
          nfNodes: 7,
        },
        100,
        101,
      ),
      workload(
        "large-100x500",
        {
          fileCount: 100,
          lineCount: 50_000,
          sourceBytes: 1_850_487,
          nfNodes: 700,
        },
        100,
        108,
      ),
    ],
  };
}

function expectReason(input: ProfileReportInput, reason: string): void {
  try {
    assembleProfileReport(input);
    throw new Error("expected profile report admission to refuse");
  } catch (error) {
    expect(error).toBeInstanceOf(ProfileReportError);
    expect((error as ProfileReportError).reason).toBe(reason);
  }
}

describe("derive-project hashing profile core", () => {
  test("alternates two live arms inside every paired round", () => {
    expect([0, 1, 2, 3].map(bindingOrder)).toEqual([
      ["node", "browser"],
      ["browser", "node"],
      ["node", "browser"],
      ["browser", "node"],
    ]);
  });

  test("computes medians and median absolute deviation without mutating input", () => {
    const medianInput = Object.freeze([9, 1, 5]);
    const deviationInput = Object.freeze([8, 10, 12]);
    expect(median(medianInput)).toBe(5);
    expect(medianAbsoluteDeviation(deviationInput)).toBe(2);
    expect(medianInput).toEqual([9, 1, 5]);
    expect(deviationInput).toEqual([8, 10, 12]);
  });

  test("estimates the WASM hashing share only inside Amdahl's model", () => {
    expect(estimateHashShare(1.2, 5)).toBeCloseTo(0.05);
    expect(estimateHashShare(0.99, 5)).toBeNull();
    expect(estimateHashShare(1.2, 1)).toBeNull();
  });

  test.each([
    {
      expected: "negligible",
      input: {
        wasmMedianMs: 100,
        medianDeltaMs: 1,
        medianAbsoluteDeviationMs: 1,
      },
    },
    {
      expected: "material",
      input: {
        wasmMedianMs: 100,
        medianDeltaMs: 8,
        medianAbsoluteDeviationMs: 2,
      },
    },
    {
      expected: "inconclusive",
      input: {
        wasmMedianMs: 100,
        medianDeltaMs: 3,
        medianAbsoluteDeviationMs: 1,
      },
    },
  ] as const)("classifies a workload as $expected", ({ expected, input }) => {
    expect(classifyWorkload(input)).toBe(expected);
  });

  test("assembles raw pairs, summaries, Amdahl estimate, and retain recommendation", () => {
    const report = assembleProfileReport(validInput());

    expect(report.revision).toBe(1);
    expect(report.isolatedHashing).toMatchObject({
      nodeMedianMs: 10,
      browserMedianMs: 50,
      ratio: 5,
    });
    expect(
      report.workloads.map(({ id, summary }) => ({
        id,
        wasm: summary.wasmMedianMs,
        js: summary.jsMedianMs,
        delta: summary.medianDeltaMs,
        ratio: summary.fullRatio,
        share: summary.estimatedWasmHashingShare,
        disposition: summary.disposition,
      })),
    ).toEqual([
      {
        id: "small-module",
        wasm: 100,
        js: 101,
        delta: 1,
        ratio: 1.01,
        share: 0.0025000000000000022,
        disposition: "negligible",
      },
      {
        id: "large-100x500",
        wasm: 100,
        js: 108,
        delta: 8,
        ratio: 1.08,
        share: 0.020000000000000018,
        disposition: "material",
      },
    ]);
    expect(report.recommendation).toBe("retain");
  });

  test("rejects a dirty revision before publishing evidence", () => {
    const input = validInput();
    input.revision.dirty = true;
    expectReason(input, "dirty-revision");
  });

  test("rejects ten rounds instead of the required eleven", () => {
    const input = validInput();
    input.workloads[0] = {
      ...input.workloads[0]!,
      rounds: input.workloads[0]!.rounds.slice(0, 10),
    };
    expectReason(input, "incomplete-rounds");
  });

  test.each([
    ["zero", 0],
    ["NaN", Number.NaN],
  ])("rejects a %s timing sample", (_label, elapsedMs) => {
    const input = validInput();
    const first = input.workloads[0]!.rounds[0]!;
    input.workloads[0] = {
      ...input.workloads[0]!,
      rounds: [
        {
          ...first,
          samples: [{ ...first.samples[0], elapsedMs }, first.samples[1]],
        },
        ...input.workloads[0]!.rounds.slice(1),
      ],
    };
    expectReason(input, "invalid-timing");
  });

  test("rejects a round whose first binding contradicts paired order", () => {
    const input = validInput();
    const first = input.isolatedRounds[0]!;
    input.isolatedRounds[0] = {
      ...first,
      samples: [first.samples[1], first.samples[0]],
    };
    expectReason(input, "binding-order");
  });

  test("rejects a module identity mismatch even when project ids agree", () => {
    const input = validInput();
    const first = input.workloads[0]!.rounds[0]!;
    const browserIndex = first.samples.findIndex(({ binding }) => binding === "browser");
    const samples = [...first.samples] as [
      (typeof first.samples)[number],
      (typeof first.samples)[number],
    ];
    samples[browserIndex] = {
      ...samples[browserIndex]!,
      identity: {
        ...samples[browserIndex]!.identity,
        modules: [["app/main.tsx", `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`]],
      },
    };
    input.workloads[0] = {
      ...input.workloads[0]!,
      rounds: [{ ...first, samples }, ...input.workloads[0]!.rounds.slice(1)],
    };
    expectReason(input, "identity-mismatch");
  });

  test("rejects a wrong registered large-workload shape", () => {
    const input = validInput();
    input.workloads[1] = {
      ...input.workloads[1]!,
      shape: {
        ...input.workloads[1]!.shape,
        sourceBytes: 1_850_486,
      },
    };
    expectReason(input, "workload-shape");
  });

  test("rejects a file count that the identity's module roster cannot prove", () => {
    const input = validInput();
    const first = input.workloads[1]!.rounds[0]!;
    const shortened = {
      ...first.samples[0]!.identity,
      modules: first.samples[0]!.identity.modules.slice(0, 99),
    };
    input.workloads[1] = {
      ...input.workloads[1]!,
      rounds: input.workloads[1]!.rounds.map((round) => ({
        ...round,
        samples: [
          { ...round.samples[0], identity: shortened },
          { ...round.samples[1], identity: shortened },
        ],
      })),
    };
    expectReason(input, "workload-shape");
  });
});
