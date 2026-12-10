import { describe, expect, it, vi } from "vitest";
import {
  asReleaseImageId,
  type ClientPatchHandle,
  type SignalContinuityReportV1,
} from "@karst/atlas";
import { prepareClientPatchHandle } from "../../src/image/client-installation";
import { producerFault } from "@karst/server-operation/query";
import { failureDetail, markManagedQueryFailure } from "../../src/execution-error";
import { ClientExecutionError } from "../../src/image/faults";

const source = asReleaseImageId(`b3:${"1".repeat(32)}`);
const target = asReleaseImageId(`b3:${"2".repeat(32)}`);
const handle = (extra: Partial<ClientPatchHandle> = {}): ClientPatchHandle => ({
  imageId: target,
  landed: [],
  failed: [],
  commit: vi.fn(),
  abort: vi.fn(),
  ...extra,
});

describe("prepared installation result ownership", () => {
  it("refuses a runtime that cannot report continuity before executing its body", () => {
    const raw = handle();
    const prepared = prepareClientPatchHandle(raw, source);
    expect(prepared.commit()).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
          params: { kind: "preparation" },
        },
      ],
    });
    expect(raw.commit).not.toHaveBeenCalled();
    expect(raw.abort).toHaveBeenCalledOnce();
  });

  it("retires refused preparation without reporting a reveal failure or executing it", () => {
    const raw = handle({
      refused: true,
      failed: [
        {
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          fault: "system",
          params: { kind: "fetch" },
          repairId: "report-system-fault",
        },
      ],
    });
    const prepared = prepareClientPatchHandle(raw, source);
    const result = prepared.commit();
    expect(result).toEqual({ kind: "refused", diagnostics: raw.failed });
    expect(prepared.commit()).toBe(result);
    prepared.abort();
    expect(raw.commit).not.toHaveBeenCalled();
    expect(raw.abort).toHaveBeenCalledOnce();
  });

  it("publishes the actual report from the one successful reveal", () => {
    const report: SignalContinuityReportV1 = {
      transferred: 3,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    };
    let revealed = false;
    const raw = handle({
      commit: vi.fn(() => {
        revealed = true;
      }),
      continuity: () => (revealed ? report : undefined),
    });
    const prepared = prepareClientPatchHandle(raw, source);
    const result = prepared.commit();
    expect(result).toEqual({ kind: "installed", imageId: target, landed: [], continuity: report });
    expect(prepared.commit()).toBe(result);
    prepared.abort();
    expect(raw.commit).toHaveBeenCalledOnce();
    expect(raw.abort).not.toHaveBeenCalled();
  });

  it("marks managed recovery of the failed successor halted and keeps source and target distinct", () => {
    const failure = new ClientExecutionError(
      "KST_ACTIVATION_TRANSACTION_FAILED",
      "first mount failed",
      "system",
      { component: "patch-transaction", phase: "apply" },
      "report-system-fault",
    );
    const raw = handle({
      commit: vi.fn(() => {
        throw failure;
      }),
      continuity: () => undefined,
    });
    const result = prepareClientPatchHandle(raw, source).commit();
    expect(result).toEqual({
      kind: "failed",
      diagnostics: [
        {
          code: "KST_ACTIVATION_TRANSACTION_FAILED",
          fault: "system",
          repairId: "report-system-fault",
          params: { component: "patch-transaction", phase: "apply" },
        },
      ],
      recovery: {
        revision: 1,
        sourceImageId: source,
        failedTargetImageId: target,
        outcome: {
          kind: "halted",
          reason: "restoration-not-built",
          haltCode: "KST_ACTIVATION_TRANSACTION_FAILED",
        },
        remaining: { entries: [], totalKnown: 0, totalPossible: 0, truncated: false },
      },
    });
  });

  it("names an uncoded reveal exception in the halt's bounded detail", () => {
    const raw = handle({
      commit: vi.fn(() => {
        throw new TypeError(`query wiring is not a function ${"x".repeat(400)}`);
      }),
      continuity: () => undefined,
    });
    const result = prepareClientPatchHandle(raw, source).commit();
    if (result.kind !== "failed") throw new Error(result.kind);
    expect(result.diagnostics).toHaveLength(1);
    const detail = result.diagnostics[0]!.params?.detail as string;
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_ACTIVATION_TRANSACTION_FAILED",
      params: { component: "patch-transaction", phase: "apply" },
    });
    expect(detail.startsWith("TypeError: query wiring is not a function")).toBe(true);
    expect(detail.length).toBe(240);
  });

  // BUGS #6455: a managed read's failure is a frozen plain object, not an `Error`, so the detail
  // read `[object Object]`. It names the read's code and message, thrown as itself or inside
  // Solid's wrapper (an `Error` whose own `cause` it is, its message the failure's string form).
  // An interpreted update's KST_APP_CLIENT_UPDATE_FAILED `detail` is the same `failureDetail`.
  const failed = () => {
    const failure = producerFault({
      phase: "adapter",
      causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
    });
    markManagedQueryFailure(failure);
    return failure;
  };
  const named = "KST_QUERY_PRODUCER_INVARIANT_BROKEN: authoritative query producer invariant";

  it("names a managed read's failure in the halt's detail by its code and message", () => {
    const failure = failed();
    for (const thrown of [failure, new Error("[object Object]", { cause: failure })]) {
      const raw = handle({
        commit: vi.fn(() => {
          throw thrown;
        }),
        continuity: () => undefined,
      });
      const result = prepareClientPatchHandle(raw, source).commit();
      if (result.kind !== "failed") throw new Error(result.kind);
      expect(result.diagnostics[0]!.params?.detail).toBe(named);
    }
  });

  it("names a managed read's failure in an update failure's detail by its code and message", () => {
    const failure = failed();
    expect(failureDetail(failure)).toBe(named);
    expect(failureDetail(new Error("[object Object]", { cause: failure }))).toBe(named);
    // An unmarked copy is authored data: its own string form.
    expect(failureDetail({ ...failure })).toBe("[object Object]");
  });
});
