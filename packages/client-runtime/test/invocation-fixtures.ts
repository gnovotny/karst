import type {
  InvocationId,
  SanitizedFault,
  ServerFunctionRef,
  TypedHandlerRejectDiagnostic,
} from "../../server-operation/src/index";
import { mintInvocationId, mintServerFunctionRef } from "../../server-operation/src/host-surface";

import type { InstanceKey } from "../src/instance-key";
import type { UntypedUserFault } from "../src/invocation-transport";
import type {
  SubmissionFailureEvent,
  SubmissionSuccessorQuarantineEvent,
} from "../src/invocation-runtime";
import type { SubmissionId, SubmissionRecord, SubmissionSelection } from "../src/submission-ledger";
import type { ManagedReleaseFailure, ManagedResourceRegistry } from "../src/managed-resources.js";

export type InvocationRefusal =
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_INPUT_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "correct-server-operation-input";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_IDENTITY_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "use-opaque-operation-ref";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_TRANSPORT_UNAVAILABLE";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "retry-after";
        readonly params: { readonly phase: "pre-accept" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly phase: "outcome-unknown" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_IMAGE_TRANSITION_PENDING";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "retry-after";
        readonly params: { readonly reason: "transition-pending" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "reload-exact-predecessor";
        readonly params: { readonly reason: "terminal-ui-delivery" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_ACCOUNT_STORE_UNAVAILABLE";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly reason: "store-fault" };
      };
    }
  | {
      readonly ok: false;
      readonly code: "KST_QUERY_HOST_AUTHORITY_FAILED";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly reason: string };
      };
    }
  | {
      readonly ok: false;
      readonly code: `KST_${string}`;
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: string;
        readonly params: Readonly<Record<string, string>>;
      };
    };

type RuntimeInvariantParams = {
  readonly owner?: string;
  readonly occurrence?: string;
  readonly invocationId?: string;
  readonly phase?: string;
};

export type InvocationDiagnostic =
  | InvocationRefusal
  | {
      readonly code:
        | "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED"
        | "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly pending: number;
        readonly limit: number;
      };
      readonly repair: {
        readonly id: "reduce-concurrent-submissions";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly pending: number;
          readonly limit: number;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_ARGUMENTS_TOO_LARGE" | "KST_ACTION_RESULT_TOO_LARGE";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly bytes: number;
        readonly limit: number;
      };
      readonly repair: {
        readonly id: "reduce-operation-arguments" | "reduce-operation-result";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly bytes: number;
          readonly limit: number;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_OUTCOME_UNKNOWN";
      readonly fault: "system";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly submissionId: string;
      };
      readonly repair: {
        readonly id: "restart-client-session";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly submissionId: string;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_OBSERVATION_ABORTED";
      readonly fault: "system";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly submissionId: string;
      };
      readonly repair: {
        readonly id: "retry-submission-after-remount";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly submissionId: string;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly argumentIndex: number;
        readonly argumentShape: string;
        readonly reason: string;
        readonly transportSubset: string;
      };
      readonly repair: {
        readonly id: "use-canonical-transport-arguments";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly argumentIndex: number;
          readonly argumentShape: string;
          readonly reason: string;
          readonly transportSubset: string;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_RESULT_NOT_TRANSPORTABLE";
      readonly fault: "system";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly invocationId: string;
        readonly resultShape: string;
        readonly reason: string;
        readonly transportSubset: string;
      };
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly invocationId: string;
          readonly resultShape: string;
          readonly reason: string;
          readonly transportSubset: string;
        };
      };
    }
  | {
      readonly code: "KST_AUTHORED_CODE_FAILED";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly successor: string;
        readonly submissionId: string;
      };
      readonly repair: {
        readonly id: "fix-node-body";
        readonly params: {
          readonly successor: string;
          readonly submissionId: string;
        };
      };
    }
  | {
      readonly code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN";
      readonly fault: "system";
      readonly message: string;
      readonly params: RuntimeInvariantParams;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: RuntimeInvariantParams;
      };
    };

type InvocationSettlement<Result> =
  | {
      readonly status: "succeeded";
      readonly invocationId: InvocationId;
      readonly result: Result;
    }
  | {
      readonly status: "failed";
      readonly invocationId: InvocationId;
      readonly fault: SanitizedFault | TypedHandlerRejectDiagnostic | UntypedUserFault;
    };

export type InvocationAcceptance<Result> =
  | InvocationRefusal
  | {
      readonly ok: true;
      readonly invocationId: InvocationId;
      readonly settlement: Promise<InvocationSettlement<Result>>;
    };

interface InvocationTransportPort {
  accept<Args extends readonly unknown[], Result>(input: {
    readonly callableId: string;
    readonly occurrence: {
      readonly ownerId: string;
      readonly declaration: string;
    };
    readonly ref?: ServerFunctionRef<Args, Result>;
    readonly args: Args;
    readonly signal: AbortSignal;
  }): Promise<InvocationAcceptance<Result>>;
}

interface InvocationRuntimeOwner {
  readonly ownerId: string;
}

type SubmissionLatestState =
  | { readonly status: "idle" }
  | {
      readonly id: SubmissionId;
      readonly ownerId: string;
      readonly occurrenceId: string;
      readonly actionId: string;
      readonly instanceKey: InstanceKey;
      readonly decoderPin: string;
      readonly created: number;
      readonly status: "pending";
      readonly input: readonly unknown[];
      readonly resolution: "in-flight" | "outcome-unknown" | "unrecoverable";
      readonly repair: {
        readonly id:
          | "wait-for-invocation-settlement"
          | "resolve-same-token"
          | "restart-client-session";
      };
      readonly invocationId?: InvocationId;
    }
  | {
      readonly id: SubmissionId;
      readonly ownerId: string;
      readonly occurrenceId: string;
      readonly actionId: string;
      readonly instanceKey: InstanceKey;
      readonly decoderPin: string;
      readonly created: number;
      readonly status: "succeeded";
      readonly input: readonly unknown[];
      readonly result: unknown;
      readonly invocationId: InvocationId;
    }
  | {
      readonly id: SubmissionId;
      readonly ownerId: string;
      readonly occurrenceId: string;
      readonly actionId: string;
      readonly instanceKey: InstanceKey;
      readonly decoderPin: string;
      readonly created: number;
      readonly status: "failed";
      readonly input: readonly unknown[];
      readonly fault: unknown;
      readonly invocationId?: InvocationId;
    };

interface InvocationHandle<Args extends readonly unknown[] = readonly unknown[], Result = unknown> {
  readonly owner: InvocationRuntimeOwner;
  readonly occurrenceId: string;
  readonly ref?: ServerFunctionRef<Args, Result>;
  readonly state: SubmissionLatestState;
  readonly disposed: boolean;
  onStateChange(listener: (state: SubmissionLatestState) => void): () => void;
  run(...args: Args): void;
}

interface InvocationRuntimeOptions {
  readonly transport: InvocationTransportPort;
  readonly resources: ManagedResourceRegistry;
  readonly executionDoor: {
    enqueueAction(action: () => void): boolean;
  };
  readonly onDiagnostic: (diagnostic: InvocationDiagnostic) => void;
  readonly onSessionEvent?: (
    event: SubmissionFailureEvent | SubmissionSuccessorQuarantineEvent,
  ) => void;
}

interface InvocationRuntime {
  readonly ledger: {
    all(selection: {
      readonly actionId: string;
      readonly instanceKey: InstanceKey;
      readonly mode: "exact" | "descendants";
    }): readonly Exclude<SubmissionLatestState, { readonly status: "idle" }>[];
    pending(selection: {
      readonly actionId: string;
      readonly instanceKey: InstanceKey;
      readonly mode: "exact" | "descendants";
    }): boolean;
  };
  owner(ownerId: string): InvocationRuntimeOwner;
  ownerIdOf(owner: InvocationRuntimeOwner): string | undefined;
  projectInvocation<Args extends readonly unknown[], Result>(input: {
    readonly ownerId: string;
    readonly definition: string;
    readonly declaration: string;
    readonly key: InstanceKey;
    readonly callableId: string;
    readonly ref?: ServerFunctionRef<Args, Result>;
  }): InvocationHandle<Args, Result>;
  registerSuccessor(input: {
    readonly id: string;
    readonly selection: SubmissionSelection;
    readonly succeeded?: (
      record: Extract<SubmissionRecord, { readonly status: "succeeded" }>,
    ) => void;
    readonly failed?: (record: Extract<SubmissionRecord, { readonly status: "failed" }>) => void;
  }): { dispose(): void };
  drainFailureFeed(): readonly {
    readonly type: "submission-failed";
    readonly actionId: string;
    readonly submissionId: string;
    readonly code: string;
    readonly commit: "not-started" | "not-committed" | "committed";
    readonly rollback: "not-required" | "confirmed";
    readonly diagnostic: {
      readonly code: string;
      readonly message: string;
    };
  }[];
  drainFailureNotices(): readonly {
    readonly type: "submission-failed";
    readonly actionId: string;
    readonly submissionId: string;
    readonly code: string;
  }[];
  disposeOwner(ownerId: string): readonly InvocationDiagnostic[];
}

type InvocationRuntimeModule = {
  readonly InvocationRuntime: new (options: InvocationRuntimeOptions) => InvocationRuntime;
};

type InvocationProjectionModule = {
  readonly projectInvocation: <Args extends readonly unknown[], Result>(
    runtime: InvocationRuntime,
    input: {
      readonly ownerId: string;
      readonly definition: string;
      readonly declaration: string;
      readonly key: InstanceKey;
      readonly callableId: string;
      readonly ref?: ServerFunctionRef<Args, Result>;
    },
  ) => InvocationHandle<Args, Result>;
};

type InvocationTransportModule = {
  readonly createInvocationTransportPort: (
    accept: InvocationTransportPort["accept"],
  ) => InvocationTransportPort;
};

export async function loadInvocationRuntime(): Promise<
  InvocationRuntimeModule["InvocationRuntime"]
> {
  const actual = await import("../src/invocation-runtime");
  const checked: InvocationRuntimeModule = actual;
  return checked.InvocationRuntime;
}

export async function loadInvocationProjection(): Promise<
  InvocationProjectionModule["projectInvocation"]
> {
  const actual = await import("../src/invocation-projection");
  const checked: InvocationProjectionModule = actual;
  return checked.projectInvocation;
}

export async function loadInvocationTransport(): Promise<InvocationTransportModule> {
  const actual = await import("../src/invocation-transport");
  const checked: InvocationTransportModule = actual;
  return checked;
}

export function opaqueRef<Args extends readonly unknown[], Result>(): ServerFunctionRef<
  Args,
  Result
> {
  return mintServerFunctionRef<Args, Result>({
    callableId: "test-callable",
    version: "test-version",
  });
}

export function hostInvocationId(value: string): InvocationId {
  return mintInvocationId(value);
}

type PendingAcceptance = {
  readonly input: Parameters<InvocationTransportPort["accept"]>[0];
  readonly accept: (value: InvocationAcceptance<unknown>) => void;
};

type PendingSettlement = {
  readonly invocationId: InvocationId;
  readonly settle: (value: InvocationSettlement<unknown>) => void;
  readonly reject: (reason: unknown) => void;
};

/**
 * An injected client-port fake. It deliberately exposes the acceptance and
 * settlement cuts separately so disposal tests can dispose on either side without
 * inventing another invocation state machine.
 */
export class ManualInvocationTransport implements InvocationTransportPort {
  readonly calls: PendingAcceptance[] = [];
  readonly accepted: PendingSettlement[] = [];

  accept<Args extends readonly unknown[], Result>(input: {
    readonly callableId: string;
    readonly occurrence: {
      readonly ownerId: string;
      readonly declaration: string;
    };
    readonly ref?: ServerFunctionRef<Args, Result>;
    readonly args: Args;
    readonly signal: AbortSignal;
  }): Promise<InvocationAcceptance<Result>> {
    return new Promise((resolve) => {
      this.calls.push({
        input,
        accept: resolve as (value: InvocationAcceptance<unknown>) => void,
      });
    });
  }

  acceptCall(index: number, id: InvocationId): void {
    const call = this.calls[index];
    if (call === undefined) throw new Error("test fixture: missing transport call");
    let settle!: (value: InvocationSettlement<unknown>) => void;
    let reject!: (reason: unknown) => void;
    const settlement = new Promise<InvocationSettlement<unknown>>((resolve, rejectPromise) => {
      settle = resolve;
      reject = rejectPromise;
    });
    this.accepted.push({ invocationId: id, settle, reject });
    call.accept({ ok: true, invocationId: id, settlement });
  }

  refuseCall(index: number, refusal: InvocationRefusal): void {
    const call = this.calls[index];
    if (call === undefined) throw new Error("test fixture: missing transport call");
    call.accept(refusal);
  }

  succeed(index: number, result: unknown): void {
    const accepted = this.accepted[index];
    if (accepted === undefined) throw new Error("test fixture: missing accepted call");
    accepted.settle({
      status: "succeeded",
      invocationId: accepted.invocationId,
      result,
    });
  }

  fail(index: number, fault: SanitizedFault): void {
    const accepted = this.accepted[index];
    if (accepted === undefined) throw new Error("test fixture: missing accepted call");
    accepted.settle({
      status: "failed",
      invocationId: accepted.invocationId,
      fault,
    });
  }

  rejectSettlement(index: number): void {
    const accepted = this.accepted[index];
    if (accepted === undefined) throw new Error("test fixture: missing accepted call");
    accepted.reject(new Error("test fixture: rejected settlement"));
  }
}

export class QueuedExecutionDoor {
  readonly queued: Array<() => void> = [];

  enqueueAction(action: () => void): boolean {
    this.queued.push(action);
    return true;
  }

  drain(): void {
    while (this.queued.length > 0) this.queued.shift()!();
  }
}

export async function turn(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

export type RuntimeHarness = {
  readonly runtime: InvocationRuntime;
  readonly transport: ManualInvocationTransport;
  readonly door: QueuedExecutionDoor;
  readonly resources: ManagedResourceRegistry;
  readonly diagnostics: InvocationDiagnostic[];
  readonly sessionEvents: Array<SubmissionFailureEvent | SubmissionSuccessorQuarantineEvent>;
};

export async function runtimeHarness(resources: ManagedResourceRegistry): Promise<RuntimeHarness> {
  const InvocationRuntime = await loadInvocationRuntime();
  const transport = new ManualInvocationTransport();
  const door = new QueuedExecutionDoor();
  const diagnostics: InvocationDiagnostic[] = [];
  const sessionEvents: Array<SubmissionFailureEvent | SubmissionSuccessorQuarantineEvent> = [];
  const runtime = new InvocationRuntime({
    transport,
    resources,
    executionDoor: door,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    onSessionEvent: (event) => sessionEvents.push(event),
  });
  return { runtime, transport, door, resources, diagnostics, sessionEvents };
}

export function expectNoReleaseFailures(failures: readonly ManagedReleaseFailure[]): void {
  if (failures.length !== 0) {
    throw new Error("test fixture: unexpected resource release failure");
  }
}
