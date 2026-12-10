/**
 * Differential recovery vs the independent oracle
 * (server-operation/testing/v01-transport-fixtures).
 */
import { describe, expect, it } from "vitest";

import {
  V01_INVOCATION_RECOVERY_FIXTURES,
  runInvocationRecoveryFixture,
} from "@karst/server-operation/testing/v01-transport-fixtures";

import { buildInvocationRecoveryCandidate } from "../src/testing/execution-model";

describe("invocation recovery differential (independent oracle)", () => {
  it("finds no counterexample against V01_INVOCATION_RECOVERY_FIXTURES", async () => {
    const candidate = buildInvocationRecoveryCandidate();
    for (const fixture of V01_INVOCATION_RECOVERY_FIXTURES) {
      expect(await candidate(fixture)).toEqual(runInvocationRecoveryFixture(fixture));
    }
  });

  it("matches expected metrics per cut", async () => {
    const candidate = buildInvocationRecoveryCandidate();
    const cases = [
      {
        cut: "before-acceptance" as const,
        expected: {
          accepted: false,
          attemptCount: 0,
          commitCount: 0,
          terminalCount: 0,
          observing: true,
          lateDeliveryCount: 0,
        },
      },
      {
        cut: "after-acceptance" as const,
        expected: {
          accepted: true,
          attemptCount: 2,
          commitCount: 1,
          terminalCount: 1,
          observing: false,
          lateDeliveryCount: 0,
        },
      },
      {
        cut: "during-attempt" as const,
        expected: {
          accepted: true,
          attemptCount: 2,
          commitCount: 1,
          terminalCount: 1,
          observing: true,
          lateDeliveryCount: 0,
        },
      },
      {
        cut: "after-commit" as const,
        expected: {
          accepted: true,
          attemptCount: 1,
          commitCount: 1,
          terminalCount: 1,
          observing: false,
          lateDeliveryCount: 0,
        },
      },
      {
        cut: "after-settlement" as const,
        expected: {
          accepted: true,
          attemptCount: 1,
          commitCount: 1,
          terminalCount: 1,
          observing: true,
          lateDeliveryCount: 0,
        },
      },
    ];

    for (const c of cases) {
      const fixture = {
        cut: c.cut,
        invocationId: `inv:${c.cut}`,
        disposeAfterAcceptance: c.expected.observing === false,
      };
      // after-settlement has disposeAfterAcceptance false in oracle even though
      // observing true — use oracle fixtures' dispose flags.
      const dispose = c.cut === "after-acceptance" || c.cut === "after-commit";
      const result = await candidate({
        cut: c.cut,
        invocationId: fixture.invocationId,
        disposeAfterAcceptance: dispose,
      });
      expect(result, c.cut).toMatchObject(c.expected);
      expect(result.invocationIds).toEqual([fixture.invocationId]);
    }
  });
});
