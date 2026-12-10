import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createProjectAuthoring } from "../src/project-authoring.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  createAnalysisSnapshotScheduleV1,
  type AnalysisSnapshotTriggerV1,
  type ProjectRevisionPreparerCompositionV1,
} from "../src/project-revision-preparer-join.js";
import type { NativeAcceptedProjectHistory } from "../src/accepted-project-history/history.js";
import type { ProjectOperationsServiceV1 } from "../src/project-template-fill.js";
import type {
  AcceptedProjectRevisionV3,
  ProjectSnapshotV3,
} from "../src/project-revision-values.js";

const E = new TextEncoder();
const QUIET_MS = 1_000;

function derivationContext() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "v1", bytes: E.encode(kind) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * A coordinator whose preparation holds the snapshot through a real schedule, and whose
 * operations service blocks the nth write in its operations phase until `finishOperations(n)`.
 * `events` records each flush and each write entering its operations phase, in order.
 */
function harness() {
  const flushes: AnalysisSnapshotTriggerV1[] = [];
  const events: string[] = [];
  const schedule = createAnalysisSnapshotScheduleV1({
    flush: (trigger) => {
      flushes.push(trigger);
      events.push(`flush:${trigger}`);
    },
  });
  const context = derivationContext();
  const accepted = {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
    head: { sessionId: "write", walEpoch: "epoch", seq: 1, projectId: `npr2_b3:${"3".repeat(32)}` },
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admissionConfiguration: context.admissionConfiguration,
  } as unknown as AcceptedProjectRevisionV3;
  const snapshot: ProjectSnapshotV3 = {
    revision: 3,
    accepted: {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    },
    head: accepted.head,
    derivationContextId: context.id,
  };
  const entered: ReturnType<typeof deferred>[] = [];
  const finished: ReturnType<typeof deferred>[] = [];
  const at = (gates: ReturnType<typeof deferred>[], index: number) => (gates[index] ??= deferred());
  let started = 0;
  const operations: ProjectOperationsServiceV1 = {
    async execute() {
      const index = started++;
      events.push("operations");
      at(entered, index).resolve();
      await at(finished, index).promise;
      return {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_MALFORMED_WIRE_INPUT",
            fault: "user",
            message: "refused in the operations phase",
            repair: { id: "report-system-fault", params: {} },
          },
        ],
      } as Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>;
    },
  };
  const coordinator = createProjectAuthoring({
    history: { accepted: () => accepted } as unknown as NativeAcceptedProjectHistory,
    preparation: {
      acceptedInspection: () => ({
        kind: "available",
        snapshot,
        basis: { derived: { files: [] } },
      }),
      holdAnalysisSnapshot: () => schedule.hold(),
    } as unknown as ProjectRevisionPreparerCompositionV1,
    policy: {
      revision: 1,
      gateRuleEpoch: "snapshot-schedule",
      policyContextId: `b3:${"5".repeat(32)}`,
      evaluate: () => Object.freeze({ outcome: "allow" as const }),
    },
    gate: { assess: () => Promise.reject(new Error("no gate in the operations phase")) } as never,
  });
  coordinator.configureOperations(operations);
  const write = () =>
    coordinator.assess(
      {
        kind: "project-operations",
        fill: { snapshot, fills: [] },
        derivationContext: context,
      },
      new AbortController().signal,
    );
  return {
    schedule,
    flushes,
    events,
    write,
    inOperations: (index = 0) => at(entered, index).promise,
    finishOperations: (index = 0) => at(finished, index).resolve(),
  };
}

describe("analysis snapshot schedule", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a write in its operations phase defers the quiet flush, which runs a quiet period after it", async () => {
    const h = harness();
    // The previous write's revision is accepted: its snapshot waits for a quiet period.
    h.schedule.schedule();
    vi.advanceTimersByTime(QUIET_MS - 100);
    const write = h.write();
    await h.inOperations();
    // The quiet period ends while the write is still before its preparation.
    vi.advanceTimersByTime(QUIET_MS);
    expect(h.flushes).toEqual([]);
    h.finishOperations();
    expect((await write).kind).toBe("refused");
    // The quiet period restarts when the write ends.
    vi.advanceTimersByTime(QUIET_MS - 1);
    expect(h.flushes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.flushes).toEqual(["quiet"]);
  });

  test("a cap that falls during queued writes flushes when the running write ends, before the next starts", async () => {
    const h = harness();
    // The host lifecycle queue: a write's body starts after the previous one settles.
    let tail: Promise<unknown> = Promise.resolve();
    const queued = () => {
      const result = tail.then(() => h.write());
      tail = result.catch(() => undefined);
      return result;
    };
    h.schedule.schedule();
    const first = queued();
    const second = queued();
    await h.inOperations(0);
    vi.advanceTimersByTime(30_000);
    expect(h.events).toEqual(["operations"]);
    h.finishOperations(0);
    expect((await first).kind).toBe("refused");
    await h.inOperations(1);
    expect(h.events).toEqual(["operations", "flush:idle", "operations"]);
    h.finishOperations(1);
    expect((await second).kind).toBe("refused");
  });

  test("a cap that falls during a write flushes when the write ends", () => {
    const flushes: AnalysisSnapshotTriggerV1[] = [];
    const schedule = createAnalysisSnapshotScheduleV1({
      flush: (trigger) => flushes.push(trigger),
    });
    schedule.schedule();
    const release = schedule.hold();
    vi.advanceTimersByTime(60_000);
    expect(flushes).toEqual([]);
    release();
    release();
    expect(flushes).toEqual(["idle"]);
  });
});
