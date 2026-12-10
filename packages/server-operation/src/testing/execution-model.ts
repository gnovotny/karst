/**
 * Production recovery candidate for differential comparison with the
 * oracle. The oracle itself is synchronous, while durable production I/O is
 * async; the package test awaits this candidate and compares each result.
 */

import { encodeTransportTuple } from "../canonical-codec";
import type { ServerCallableContract } from "../contracts";
import { createExecutionCoordinator, type DomainOp } from "../execution";
import { callableIdentityKey, mintInvocationId } from "../identity";
import { createMemoryJournal } from "../memory-journal";

export type RecoveryFixture = {
  readonly cut:
    | "before-acceptance"
    | "after-acceptance"
    | "during-attempt"
    | "after-commit"
    | "after-settlement";
  readonly invocationId: string;
  readonly disposeAfterAcceptance: boolean;
};

export type RecoveryResult = {
  readonly invocationIds: readonly string[];
  readonly accepted: boolean;
  readonly attemptCount: number;
  readonly commitCount: number;
  readonly terminalCount: number;
  readonly observing: boolean;
  readonly lateDeliveryCount: number;
};

const CONTRACT: ServerCallableContract = {
  callableId: "op.todo.create",
  version: "1",
  meaning: "create",
  effects: {
    direct: ["store.todo.write"],
    transitive: ["store.todo.read"],
  },
  authorization: {
    narrowing: ["tenant", "session"],
  },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: { elements: [{ kind: "string" }] },
  result: {
    kind: "object",
    fields: {
      ok: { kind: "literal", value: true },
      value: { kind: "string" },
    },
  },
};

const DOMAIN_RESULT = Object.freeze({ ok: true as const, value: "done" });

export function buildInvocationRecoveryCandidate(): (
  fixture: RecoveryFixture,
) => Promise<RecoveryResult> {
  return async (fixture): Promise<RecoveryResult> => {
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

    const journal = createMemoryJournal();
    const domainOp: DomainOp = () => DOMAIN_RESULT;
    const execution = createExecutionCoordinator(journal);
    const invocationId = mintInvocationId(fixture.invocationId);
    const args = Object.freeze(["x"]);
    const encodedArgs = encodeTransportTuple(args);
    if (!encodedArgs.ok) throw new Error("fixture args failed to encode");
    const accepted = await execution.accept({
      invocationId,
      contract: CONTRACT,
      encodedArgs: encodedArgs.encoded,
      frozenArgs: args,
      domainOp,
    });
    if (!accepted.ok) throw new Error("fixture accept failed");

    if (fixture.disposeAfterAcceptance) {
      execution.disposeObserver(invocationId);
    }

    if (fixture.cut === "after-acceptance" || fixture.cut === "during-attempt") {
      const opened = await execution.openAttempt(invocationId);
      if (!opened.ok) throw new Error("fixture open failed");
      const rolledBack = await execution.interruptAttempt(invocationId, opened.value.fence);
      if (!rolledBack.ok) throw new Error("fixture rollback failed");
    } else if (fixture.cut === "after-commit") {
      const opened = await execution.openAttempt(invocationId);
      if (!opened.ok) throw new Error("fixture open failed");
      const committed = await execution.executeAttempt(invocationId, opened.value.fence);
      if (!committed.ok || committed.state !== "committed") {
        throw new Error("fixture commit failed");
      }
    } else if (fixture.cut === "after-settlement") {
      const driven = await execution.driveToTerminal(invocationId);
      if (!driven.ok) throw new Error("fixture drive failed");
    }

    const recovery = createExecutionCoordinator(journal, {
      resolveBinding(identity) {
        return callableIdentityKey(identity) === callableIdentityKey(CONTRACT)
          ? { contract: CONTRACT, domainOp }
          : undefined;
      },
    });
    const recovered = await recovery.recover(invocationId);
    if (!recovered.ok) throw new Error("fixture recovery failed");

    const metrics = recovery.metrics(invocationId);
    return {
      invocationIds: [fixture.invocationId],
      accepted: true,
      attemptCount: metrics.attemptCount,
      commitCount: metrics.commitCount,
      terminalCount: metrics.terminalCount,
      observing: execution.isObserving(invocationId),
      lateDeliveryCount: execution.metrics(invocationId).lateDeliveryCount,
    };
  };
}
