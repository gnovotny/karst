import { describe, expect, it } from "vitest";

import {
  MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
  MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
  KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  type QueryProducerEvent,
} from "../../src/query/index";
import { sanitizeProducerFailure } from "../../src/query/failure";
import { openBinding, publishSnapshot, setupRuntime, STRING_LIST_CONTRACT } from "./fixtures";

describe("query.authoritative-only", () => {
  it("quarantines incomplete/provisional publication without exposing it", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const record = test.host.producer.records()[0]!;
    record.sink.publish({
      type: "snapshot",
      generation: record.request.generation,
      authority: "provisional",
      completeness: "partial",
      value: ["must-not-publish"],
    } as unknown as QueryProducerEvent);
    expect(binding.latest()).toBeUndefined();
    expect(binding.state().status).toBe("failed");
    expect(binding.error()?.code).toBe(KST_QUERY_PRODUCER_INVARIANT_BROKEN);
    expect(test.host.producer.record(record.request.generation)?.disposed).toBe(true);
  });

  it("accepts an ordered delta only as a complete committed contract-valid result", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const record = test.host.producer.records()[0]!;
    const mutable = ["b", "a"];
    record.sink.publish({
      type: "delta",
      generation: record.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: mutable,
    });
    mutable[0] = "mutated";
    expect(binding.value()).toEqual(["b", "a"]);
    expect(Object.isFrozen(binding.value())).toBe(true);
  });
});

describe("query.invalid-result", () => {
  it("closes the bad generation and preserves only a valid prior value as stale", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const initial = test.host.producer.records()[0]!;
    publishSnapshot(test, initial.request.generation, ["valid"]);
    binding.refetch();
    const refresh = test.host.producer.records()[1]!;
    refresh.sink.publish({
      type: "snapshot",
      generation: refresh.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: [42],
    });
    expect(binding.state().status).toBe("stale");
    expect(binding.latest()).toEqual(["valid"]);
    expect(binding.error()).toMatchObject({
      code: KST_QUERY_PRODUCER_INVARIANT_BROKEN,
      message: MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    });
    expect(test.host.producer.record(refresh.request.generation)?.disposed).toBe(true);
    refresh.sink.publish({
      type: "snapshot",
      generation: refresh.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late-invalid-generation"],
    });
    expect(binding.latest()).toEqual(["valid"]);
  });

  it("treats an unexplained producer close as KST_QUERY_PRODUCER_INVARIANT_BROKEN and fences later events", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const record = test.host.producer.records()[0]!;
    record.sink.publish({
      type: "close",
      generation: record.request.generation,
    });
    expect(binding.state().status).toBe("failed");
    expect(binding.error()?.code).toBe(KST_QUERY_PRODUCER_INVARIANT_BROKEN);
    expect(test.host.producer.record(record.request.generation)?.disposed).toBe(true);
  });
});

describe("sanitized query diagnostics", () => {
  it("copies and deeply freezes nested producer repair params without accepting the retired fault token", () => {
    const nested = { choices: [{ id: "retry" }] };
    const sanitized = sanitizeProducerFailure(
      {
        code: "OFFLINE",
        fault: "system",
        message: "offline",
        retryable: true,
        repair: {
          id: "report-system-fault",
          params: nested,
        },
      },
      1,
    );

    expect(sanitized.repair?.params).toEqual(nested);
    expect(sanitized.repair?.params).not.toBe(nested);
    expect(Object.isFrozen(sanitized.repair?.params)).toBe(true);
    expect(
      Object.isFrozen(
        (
          sanitized.repair!.params as {
            readonly choices: readonly unknown[];
          }
        ).choices,
      ),
    ).toBe(true);
    expect(
      Object.isFrozen(
        (
          sanitized.repair!.params as {
            readonly choices: readonly object[];
          }
        ).choices[0],
      ),
    ).toBe(true);

    expect(
      sanitizeProducerFailure(
        {
          code: "OFFLINE",
          fault: "query",
          message: "offline",
          retryable: true,
        },
        2,
      ),
    ).toEqual({
      code: KST_QUERY_PRODUCER_INVARIANT_BROKEN,
      fault: "system",
      message: MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
      retryable: true,
      repair: {
        id: "report-system-fault",
        params: { phase: "producer", generation: 2 },
      },
    });
  });

  it("uses only KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN/KST_QUERY_PRODUCER_INVARIANT_BROKEN fixed messages and ignores raw producer throws", () => {
    const test = setupRuntime();
    test.host.producer.throwOnOpen();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["secret=hunter2"],
      scope: test.scope,
    });
    expect(binding.error()).toMatchObject({
      code: KST_QUERY_PRODUCER_INVARIANT_BROKEN,
      message: MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
    });
    expect(binding.error()?.message).not.toMatch(/hunter2/);

    const duplicate = test.runtime.openBinding({
      owner: "owner",
      occurrence: "read",
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.fault).toMatchObject({
        code: KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
        message: MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
      });
    }
    expect(new Set(test.faults.map((fault) => fault.code))).toEqual(
      new Set([KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN, KST_QUERY_PRODUCER_INVARIANT_BROKEN]),
    );
  });
});

/**
 * HRD-009 — hardening ledger, filed 2026-07-25 (worklog *trust-class-admission*,
 * backlog #164 ⑱, a review panel residual). `sanitizeProducerFailure` filters
 * stacks and extra keys and sanitizes `repair.params`, but copies
 * `failure.repair.id` through VERBATIM with no allowlist or shape check after
 * accepting a plain `fault:"system"` object — so a producer can plant a forged
 * repair identity in published query failure state.
 *
 * Chokepoint EXISTS (`sanitizeProducerFailure`, the `id:` copy) → FILE
 * (security-finding-triage.md). serving-blocking, and the backlog marks it fix-before-Zero/query-contract
 * cutover — this row must CLOSE before that cutover, not merely be recorded.
 */
describe("HRD-009 · repair.id is not validated (backlog #164 ⑱)", () => {
  it("drops or rewrites an unknown, non-string, or catalog-foreign repair.id", () => {
    for (const id of ["forged-query-repair", 42, "use-opaque-query-ref"]) {
      const sanitized = sanitizeProducerFailure(
        {
          code: "OFFLINE",
          fault: "system",
          message: "offline",
          retryable: true,
          repair: {
            id,
            params: { secret: "must-not-survive-with-forged-repair" },
          },
        },
        1,
      );

      expect(sanitized).toMatchObject({
        code: "OFFLINE",
        fault: "system",
        message: "offline",
        retryable: true,
      });
      expect(sanitized.repair).toBeUndefined();
    }

    expect(
      sanitizeProducerFailure(
        {
          code: "OFFLINE",
          fault: "system",
          message: "offline",
          retryable: true,
          repair: {
            id: "report-system-fault",
            params: { phase: "producer" },
          },
        },
        1,
      ).repair,
    ).toEqual({
      id: "report-system-fault",
      params: { phase: "producer" },
    });
  });
});
