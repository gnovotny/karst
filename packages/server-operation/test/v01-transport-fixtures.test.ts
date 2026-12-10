import { describe, expect, it } from "vitest";

describe("V0.1 invocation-recovery oracle", () => {
  it("covers every durable phase cut with one identity and at most one commit", async () => {
    const oracle = await import("@karst/server-operation/testing/v01-transport-fixtures");

    expect(oracle.V01_INVOCATION_RECOVERY_FIXTURES.map((fixture) => fixture.cut)).toEqual([
      "before-acceptance",
      "after-acceptance",
      "during-attempt",
      "after-commit",
      "after-settlement",
    ]);
    for (const fixture of oracle.V01_INVOCATION_RECOVERY_FIXTURES) {
      const result = oracle.runInvocationRecoveryFixture(fixture);
      expect(result.invocationIds).toEqual([fixture.invocationId]);
      expect(result.commitCount).toBeLessThanOrEqual(1);
      expect(result.terminalCount).toBeLessThanOrEqual(1);
      expect(result.lateDeliveryCount).toBe(0);
    }
  });

  it("finds a counterexample when recovery invents a second semantic request", async () => {
    const oracle = await import("@karst/server-operation/testing/v01-transport-fixtures");
    const broken = (fixture: (typeof oracle.V01_INVOCATION_RECOVERY_FIXTURES)[number]) => {
      const correct = oracle.runInvocationRecoveryFixture(fixture);
      return {
        ...correct,
        invocationIds:
          fixture.cut === "after-commit"
            ? [...correct.invocationIds, `${fixture.invocationId}:retry`]
            : correct.invocationIds,
      };
    };

    expect(oracle.findInvocationRecoveryCounterexample(broken)?.cut).toBe("after-commit");
  });
});
