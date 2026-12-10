export type InvocationRecoveryCut =
  | "before-acceptance"
  | "after-acceptance"
  | "during-attempt"
  | "after-commit"
  | "after-settlement";

export interface InvocationRecoveryFixture {
  readonly cut: InvocationRecoveryCut;
  readonly invocationId: string;
  readonly disposeAfterAcceptance: boolean;
}

export interface InvocationRecoveryResult {
  readonly invocationIds: readonly string[];
  readonly accepted: boolean;
  readonly attemptCount: number;
  readonly commitCount: number;
  readonly terminalCount: number;
  readonly observing: boolean;
  readonly lateDeliveryCount: number;
}

export const V01_INVOCATION_RECOVERY_FIXTURES: readonly InvocationRecoveryFixture[] = [
  { cut: "before-acceptance", invocationId: "inv:before", disposeAfterAcceptance: false },
  { cut: "after-acceptance", invocationId: "inv:accepted", disposeAfterAcceptance: true },
  { cut: "during-attempt", invocationId: "inv:attempt", disposeAfterAcceptance: false },
  { cut: "after-commit", invocationId: "inv:commit", disposeAfterAcceptance: true },
  { cut: "after-settlement", invocationId: "inv:settled", disposeAfterAcceptance: false },
];

export function runInvocationRecoveryFixture(
  fixture: InvocationRecoveryFixture,
): InvocationRecoveryResult {
  if (fixture.cut === "before-acceptance") {
    return {
      invocationIds: [fixture.invocationId],
      accepted: false,
      attemptCount: 0,
      commitCount: 0,
      terminalCount: 0,
      observing: true,
      lateDeliveryCount: 0,
    };
  }

  const committed = fixture.cut === "after-commit" || fixture.cut === "after-settlement";
  const settled = fixture.cut === "after-settlement";

  // Recovery resumes the accepted identity. A pre-commit cut may start one
  // replacement fenced attempt, while a committed cut reads the durable
  // result and never re-executes the domain operation.
  return {
    invocationIds: [fixture.invocationId],
    accepted: true,
    attemptCount: committed ? 1 : 2,
    commitCount: 1,
    terminalCount: 1,
    observing: fixture.disposeAfterAcceptance ? false : true,
    lateDeliveryCount: fixture.disposeAfterAcceptance || settled ? 0 : 0,
  };
}

export type InvocationRecoveryCandidate = (
  fixture: InvocationRecoveryFixture,
) => InvocationRecoveryResult;

export function findInvocationRecoveryCounterexample(
  candidate: InvocationRecoveryCandidate,
): InvocationRecoveryFixture | undefined {
  return V01_INVOCATION_RECOVERY_FIXTURES.find((fixture) => {
    const expected = runInvocationRecoveryFixture(fixture);
    const actual = candidate(fixture);
    return JSON.stringify(actual) !== JSON.stringify(expected);
  });
}
