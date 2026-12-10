import { type InvocationId, type ServerFunctionRef } from "@karst/server-operation";

import { instanceScopedId, type InstanceKey } from "./instance-key";
import type { ManagedResourceRegistry } from "./managed-resources.js";
import type {
  InvocationAcceptance,
  InvocationCorrelationResolution,
  InvocationOccurrenceCoordinate,
  InvocationRefusal,
  InvocationSettlement,
  InvocationTransportPort,
} from "./invocation-transport";
import {
  SubmissionLedger,
  type SubmissionDiagnostic,
  type SubmissionAttachmentContext,
  type SubmissionId,
  type SubmissionLatestState,
  type SubmissionRecord,
  type SubmissionSelection,
  type SubmissionSuccessorAttachment,
  submissionMatchesSelection,
} from "./submission-ledger";

type RuntimeInvariantParams = {
  readonly owner?: string;
  readonly occurrence?: string;
  readonly invocationId?: string;
  readonly phase?: string;
};

export type InvocationDiagnostic =
  | InvocationRefusal
  | SubmissionDiagnostic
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

export interface InvocationRuntimeOwner {
  readonly ownerId: string;
}

export interface InvocationHandle<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly owner: InvocationRuntimeOwner;
  readonly occurrenceId: string;
  /** Genuine same-realm host capability; absent on the production HTTP path. */
  readonly ref?: ServerFunctionRef<Args, Result>;
  readonly state: SubmissionLatestState;
  readonly disposed: boolean;
  onStateChange(listener: (state: SubmissionLatestState) => void): () => void;
  run(...args: Args): void;
}

export interface InvocationRuntimeOptions {
  readonly transport: InvocationTransportPort;
  readonly resources: ManagedResourceRegistry;
  readonly executionDoor: {
    enqueueAction(action: () => void): boolean;
  };
  readonly onDiagnostic: (diagnostic: InvocationDiagnostic) => void;
  /** Native managed actions mint one token before their accepted dispatch. */
  readonly correlateInvocations?: true;
  /** Resolve or explicitly retransmit the original request without Router hooks. */
  readonly resolveInvocation?: <Result>(input: {
    readonly request: Parameters<InvocationTransportPort["accept"]>[0];
    readonly retransmit: boolean;
  }) => Promise<InvocationCorrelationResolution<Result>>;
  /**
   * Optional install-before-success authority. Native single-flight adapters
   * use this seam to offer committed query bases before the ledger publishes
   * terminal success; ordinary retained invocations use the default.
   */
  readonly settleSucceeded?: (input: {
    readonly ledger: SubmissionLedger;
    readonly submissionId: SubmissionId;
    readonly invocationId: InvocationId;
    readonly actionId: string;
    readonly result: unknown;
    readonly enqueueSettlement: (settle: () => void) => void;
  }) => SubmissionRecord | undefined;
  /**
   * Optional transport wrapper for one already-created submission. Generated
   * native action adapters use it to capture the exact HTTP response before
   * the normal settlement queue publishes success.
   */
  readonly acceptInvocation?: <Result>(input: {
    readonly submissionId: SubmissionId;
    readonly actionId: string;
    readonly request: Parameters<InvocationTransportPort["accept"]>[0];
    readonly accept: () => Promise<InvocationAcceptance<Result>>;
  }) => Promise<InvocationAcceptance<Result>>;
  readonly onSessionEvent?: (
    event: SubmissionFailureEvent | SubmissionSuccessorQuarantineEvent,
  ) => void;
}

export interface SubmissionFailureEvent {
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
}

export interface SubmissionSuccessorQuarantineEvent {
  readonly type: "submission-successor-quarantine";
  readonly actionId: string;
  readonly submissionId: string;
  readonly successorId: string;
  readonly code: "KST_AUTHORED_CODE_FAILED";
  readonly diagnostic: {
    readonly code: "KST_AUTHORED_CODE_FAILED";
    readonly message: string;
    readonly fault: "user";
    readonly repair: {
      readonly id: "fix-node-body";
      readonly params: {
        readonly successor: string;
        readonly submissionId: string;
      };
    };
  };
}

export interface SubmissionFailureNotice {
  readonly type: "submission-failed";
  readonly actionId: string;
  readonly submissionId: string;
  readonly code: string;
}

export interface SubmissionSuccessorInput {
  readonly id: string;
  readonly selection: SubmissionSelection;
  readonly succeeded?: (
    record: Extract<SubmissionRecord, { readonly status: "succeeded" }>,
  ) => void;
  readonly failed?: (record: Extract<SubmissionRecord, { readonly status: "failed" }>) => void;
}

export interface SubmissionSuccessorHandle {
  dispose(): void;
}

export interface ProjectInvocationInput<Args extends readonly unknown[], Result> {
  readonly ownerId: string;
  readonly definition: string;
  readonly declaration: string;
  readonly key: InstanceKey;
  /** Opaque id carried by the admitted action projection; never derived from ref metadata. */
  readonly callableId: string;
  /** Genuine same-realm host capability; absent on the production HTTP path. */
  readonly ref?: ServerFunctionRef<Args, Result>;
}

export function invariantDiagnostic(paramsInput: RuntimeInvariantParams): InvocationDiagnostic {
  const params = Object.freeze({ ...paramsInput });
  return Object.freeze({
    code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
    fault: "system",
    message: "owner-bound invocation runtime invariant",
    params,
    repair: Object.freeze({
      id: "report-system-fault",
      params,
    }),
  });
}

function freshCorrelationToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

class RuntimeInvocationHandle<Args extends readonly unknown[], Result> implements InvocationHandle<
  Args,
  Result
> {
  private readonly accepting = new Map<SubmissionId, AbortController>();
  private readonly correlatedRequests = new Map<
    SubmissionId,
    Parameters<InvocationTransportPort["accept"]>[0]
  >();
  private readonly resolving = new Set<SubmissionId>();
  private readonly outcomes = new Map<
    SubmissionId,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (reason: unknown) => void;
    }
  >();
  private readonly listeners = new Set<(state: SubmissionLatestState) => void>();
  private readonly unsubscribeLedger: () => void;
  private stateSnapshot: SubmissionLatestState = Object.freeze({ status: "idle" });
  private disposedValue = false;
  private preserveScopeOnDispose = false;

  constructor(
    readonly owner: InvocationRuntimeOwner,
    readonly occurrenceId: string,
    private readonly occurrenceCoordinate: InvocationOccurrenceCoordinate,
    private readonly instanceKey: InstanceKey,
    private readonly actionId: string,
    private readonly callableId: string,
    readonly ref: ServerFunctionRef<Args, Result> | undefined,
    private readonly accept: InvocationTransportPort["accept"],
    private readonly runtime: InvocationRuntime,
  ) {
    this.unsubscribeLedger = runtime.ledger.subscribe(() => this.refresh());
    this.refresh();
  }

  get state(): SubmissionLatestState {
    return this.stateSnapshot;
  }

  get disposed(): boolean {
    return this.disposedValue;
  }

  onStateChange(listener: (state: SubmissionLatestState) => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      this.listeners.delete(listener);
    };
  }

  matches(
    callableId: string,
    occurrenceCoordinate: InvocationOccurrenceCoordinate,
    ref: ServerFunctionRef<Args, Result> | undefined,
  ): boolean {
    // Ref identity is consulted only when BOTH sides carry one. A one-sided ref
    // is a different attachment, not a compatible one: the production path never
    // carries a ref and the same-realm fixture always does, so a handle minted
    // under one regime must not be reused under the other.
    if (
      this.callableId !== callableId ||
      this.occurrenceCoordinate.ownerId !== occurrenceCoordinate.ownerId ||
      this.occurrenceCoordinate.declaration !== occurrenceCoordinate.declaration
    ) {
      return false;
    }
    if (this.ref === undefined) return ref === undefined;
    return this.ref === ref;
  }

  run(...args: Args): void {
    void this.start(args).catch(() => undefined);
  }

  /** Promise-returning native Router action entry over the same ledger record. */
  invoke(...args: Args): Promise<Result> {
    return this.start(args);
  }

  private start(args: Args): Promise<Result> {
    if (this.disposed) {
      return Promise.reject(
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          phase: "disposed",
        }),
      );
    }
    let created;
    let correlationToken: string | undefined;
    try {
      correlationToken = this.runtime.correlateInvocations ? freshCorrelationToken() : undefined;
      created = this.runtime.ledger.create({
        ownerId: this.owner.ownerId,
        occurrenceId: this.occurrenceId,
        actionId: this.actionId,
        instanceKey: this.instanceKey,
        decoderPin: this.callableId,
        args,
        ...(correlationToken === undefined ? {} : { correlationToken }),
      });
    } catch {
      this.runtime.reportInvariant(this, "record-create");
      return Promise.reject(
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          phase: "record-create",
        }),
      );
    }
    if (!created.accepted) {
      this.runtime.report(created.diagnostic);
      return Promise.reject(created.diagnostic);
    }

    const outcome = new Promise<Result>((resolve, reject) => {
      this.outcomes.set(created.record.id, {
        resolve: (value) => resolve(value as Result),
        reject,
      });
    });

    const controller = new AbortController();
    this.accepting.set(created.record.id, controller);
    let acceptance: Promise<InvocationAcceptance<Result>>;
    try {
      const request = {
        callableId: this.callableId,
        occurrence: this.occurrenceCoordinate,
        ...(this.ref === undefined ? {} : { ref: this.ref }),
        args: created.transportInput as Args,
        signal: controller.signal,
        ...(correlationToken === undefined ? {} : { correlationToken }),
      };
      if (correlationToken !== undefined) this.correlatedRequests.set(created.record.id, request);
      acceptance = this.runtime.acceptTransport<Result>({
        submissionId: created.record.id,
        actionId: this.actionId,
        request,
        accept: () => this.accept(request),
      });
    } catch {
      this.accepting.delete(created.record.id);
      this.runtime.reportInvariant(this, "accept");
      this.markTransportUnknown(created.record.id);
      this.rejectOutcome(
        created.record.id,
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          phase: "accept",
        }),
      );
      return outcome;
    }

    void Promise.resolve(acceptance).then(
      (accepted) => this.accepted(created.record.id, controller, accepted),
      () => this.acceptanceRejected(created.record.id, controller),
    );
    return outcome;
  }

  dispose(preserveScope = false): void {
    if (this.disposed) return;
    this.disposedValue = true;
    for (const accepting of this.accepting.values()) accepting.abort();
    this.accepting.clear();
    this.correlatedRequests.clear();
    this.resolving.clear();
    for (const submissionId of [...this.outcomes.keys()]) {
      this.rejectOutcome(
        submissionId,
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          phase: "dispose",
        }),
      );
    }
    this.unsubscribeLedger();
    this.listeners.clear();
    if (!preserveScope && !this.preserveScopeOnDispose) {
      this.runtime.ledger.disposeScope(this.instanceKey, this.actionId);
    }
  }

  preserveScopeWhenDisposed(): void {
    this.preserveScopeOnDispose = true;
  }

  private accepted(
    submissionId: SubmissionId,
    controller: AbortController,
    accepted: InvocationAcceptance<Result>,
  ): void {
    if (this.accepting.get(submissionId) !== controller || this.disposed) {
      if (accepted.ok === true) this.detachSettlement(accepted.settlement);
      return;
    }
    this.accepting.delete(submissionId);

    if (accepted.ok === false) {
      this.runtime.report(accepted);
      if (
        accepted.fault === "user" ||
        (accepted.code === "KST_SERVER_TRANSPORT_UNAVAILABLE" &&
          accepted.repair.id === "retry-after") ||
        accepted.code === "KST_IMAGE_TRANSITION_PENDING" ||
        accepted.code === "KST_UI_DELIVERY_FAILED_AFTER_APPLY" ||
        accepted.code === "KST_ACCOUNT_STORE_UNAVAILABLE"
      ) {
        this.runtime.ledger.settleFailed(submissionId, undefined, accepted);
        this.correlatedRequests.delete(submissionId);
      } else {
        this.markTransportUnknown(submissionId);
      }
      this.rejectOutcome(submissionId, accepted);
      return;
    }
    if (accepted.ok !== true) {
      this.markTransportUnknown(submissionId);
      this.runtime.reportInvariant(this, "accept");
      this.rejectOutcome(
        submissionId,
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          phase: "accept",
        }),
      );
      return;
    }

    if (this.runtime.ledger.correlate(submissionId, accepted.invocationId) === undefined) {
      this.runtime.reportInvariant(this, "accept", accepted.invocationId);
      this.detachSettlement(accepted.settlement);
      this.rejectOutcome(
        submissionId,
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          invocationId: accepted.invocationId,
          phase: "accept",
        }),
      );
      return;
    }

    void Promise.resolve(accepted.settlement).then(
      (settlement) => this.queueSettlement(submissionId, accepted.invocationId, settlement),
      () => this.queueLostSettlement(submissionId, accepted.invocationId),
    );
  }

  private acceptanceRejected(submissionId: SubmissionId, controller: AbortController): void {
    if (this.accepting.get(submissionId) !== controller || this.disposed) return;
    this.accepting.delete(submissionId);
    this.markTransportUnknown(submissionId);
    this.runtime.reportInvariant(this, "accept");
    this.rejectOutcome(
      submissionId,
      invariantDiagnostic({
        owner: this.owner.ownerId,
        occurrence: this.occurrenceId,
        phase: "accept",
      }),
    );
  }

  private queueLostSettlement(submissionId: SubmissionId, invocationId: InvocationId): void {
    if (this.disposed) return;
    try {
      const enqueued = this.runtime.executionDoor.enqueueAction(() => {
        if (this.disposed) return;
        this.markTransportUnknown(submissionId);
        this.runtime.reportInvariant(this, "settlement", invocationId);
        this.rejectOutcome(
          submissionId,
          invariantDiagnostic({
            owner: this.owner.ownerId,
            occurrence: this.occurrenceId,
            invocationId,
            phase: "settlement",
          }),
        );
      });
      if (!enqueued) this.settlementEnqueueFailed(invocationId, submissionId);
    } catch {
      this.settlementEnqueueFailed(invocationId, submissionId);
    }
  }

  private queueSettlement(
    submissionId: SubmissionId,
    acceptedId: InvocationId,
    settlement: InvocationSettlement<Result>,
  ): void {
    if (this.disposed) return;
    try {
      const enqueued = this.runtime.executionDoor.enqueueAction(() => {
        if (this.disposed) return;
        if (
          settlement.invocationId !== acceptedId ||
          (settlement.status !== "succeeded" && settlement.status !== "failed")
        ) {
          this.runtime.reportInvariant(this, "settlement", acceptedId);
          this.rejectOutcome(
            submissionId,
            invariantDiagnostic({
              owner: this.owner.ownerId,
              occurrence: this.occurrenceId,
              invocationId: acceptedId,
              phase: "settlement",
            }),
          );
          return;
        }
        const settled =
          settlement.status === "succeeded"
            ? this.runtime.settleSuccessful({
                submissionId,
                invocationId: settlement.invocationId,
                actionId: this.actionId,
                result: settlement.result,
                enqueueSettlement: (settle) => {
                  if (this.disposed) return;
                  try {
                    const enqueued = this.runtime.executionDoor.enqueueAction(() => {
                      if (!this.disposed) settle();
                    });
                    if (!enqueued) this.settlementEnqueueFailed(acceptedId, submissionId);
                  } catch {
                    this.settlementEnqueueFailed(acceptedId, submissionId);
                  }
                },
              })
            : this.runtime.ledger.settleFailed(
                submissionId,
                settlement.invocationId,
                settlement.fault,
              );
        if (settled === undefined) {
          this.runtime.reportInvariant(this, "settlement", acceptedId);
          this.rejectOutcome(
            submissionId,
            invariantDiagnostic({
              owner: this.owner.ownerId,
              occurrence: this.occurrenceId,
              invocationId: acceptedId,
              phase: "settlement",
            }),
          );
        } else if (
          settled.status === "failed" &&
          typeof settled.fault === "object" &&
          settled.fault !== null &&
          "code" in settled.fault &&
          (settled.fault.code === "KST_ACTION_RESULT_TOO_LARGE" ||
            settled.fault.code === "KST_ACTION_RESULT_NOT_TRANSPORTABLE")
        ) {
          this.runtime.report(settled.fault as SubmissionDiagnostic);
        }
      });
      if (!enqueued) this.settlementEnqueueFailed(acceptedId, submissionId);
    } catch {
      this.settlementEnqueueFailed(acceptedId, submissionId);
    }
  }

  private markTransportUnknown(submissionId: SubmissionId): void {
    if (this.correlatedRequests.has(submissionId)) {
      this.runtime.ledger.markOutcomeUnknown(submissionId);
    } else {
      this.runtime.ledger.markUnrecoverable(submissionId);
    }
  }

  hasUnknownSubmission(submissionId: SubmissionId): boolean {
    return (
      this.correlatedRequests.has(submissionId) &&
      this.runtime.ledger.record(submissionId)?.status === "pending"
    );
  }

  async resolveUnknownSubmission(
    submissionId: SubmissionId,
    retransmit: boolean,
  ): Promise<"unknown" | "refused" | "settling"> {
    const original = this.correlatedRequests.get(submissionId);
    const record = this.runtime.ledger.record(submissionId);
    if (
      this.disposed ||
      original === undefined ||
      record?.status !== "pending" ||
      record.resolution !== "outcome-unknown" ||
      this.resolving.has(submissionId)
    )
      return "refused";
    this.resolving.add(submissionId);
    try {
      const result = await this.runtime.resolveTransport<Result>({
        request: original,
        retransmit,
      });
      if (result.state !== "response") return result.state;
      const accepted = result.acceptance;
      if (!accepted.ok) {
        if (
          accepted.fault === "user" ||
          (accepted.code === "KST_SERVER_TRANSPORT_UNAVAILABLE" &&
            accepted.repair.id === "retry-after")
        ) {
          this.runtime.ledger.settleFailed(submissionId, undefined, accepted);
          this.correlatedRequests.delete(submissionId);
          return "settling";
        }
        return "unknown";
      }
      if (
        record.invocationId === undefined &&
        this.runtime.ledger.correlate(submissionId, accepted.invocationId) === undefined
      ) {
        this.runtime.reportInvariant(this, "correlation-resolve", accepted.invocationId);
        return "refused";
      }
      if (record.invocationId !== undefined && record.invocationId !== accepted.invocationId) {
        this.runtime.reportInvariant(this, "correlation-resolve", accepted.invocationId);
        return "refused";
      }
      void Promise.resolve(accepted.settlement).then(
        (settlement) => this.queueSettlement(submissionId, accepted.invocationId, settlement),
        () => this.queueLostSettlement(submissionId, accepted.invocationId),
      );
      return "settling";
    } catch {
      return "unknown";
    } finally {
      this.resolving.delete(submissionId);
    }
  }

  private settlementEnqueueFailed(invocationId: InvocationId, submissionId?: SubmissionId): void {
    if (this.disposed) return;
    this.runtime.reportInvariant(this, "settlement-enqueue", invocationId);
    if (submissionId !== undefined) {
      this.rejectOutcome(
        submissionId,
        invariantDiagnostic({
          owner: this.owner.ownerId,
          occurrence: this.occurrenceId,
          invocationId,
          phase: "settlement-enqueue",
        }),
      );
    }
    // Only THIS occurrence is poisoned. Disposing the whole owner would tear
    // down healthy siblings mid-flight — each holding its own host-minted
    // identity — and their settlements would never present, which the final
    // panel proved by driving a `rename` occurrence dead through a `toggle`
    // enqueue refusal.
    this.runtime.disposeHandle(this.owner.ownerId, this);
  }

  private resolveOutcome(submissionId: SubmissionId, result: Result): void {
    const outcome = this.outcomes.get(submissionId);
    if (outcome === undefined) return;
    this.outcomes.delete(submissionId);
    outcome.resolve(result);
  }

  private rejectOutcome(submissionId: SubmissionId, reason: unknown): void {
    const outcome = this.outcomes.get(submissionId);
    if (outcome === undefined) return;
    this.outcomes.delete(submissionId);
    outcome.reject(reason);
  }

  private detachSettlement(settlement: Promise<InvocationSettlement<Result>>): void {
    void Promise.resolve(settlement).then(
      () => undefined,
      () => undefined,
    );
  }

  private selection(): SubmissionSelection {
    return Object.freeze({
      actionId: this.actionId,
      instanceKey: this.instanceKey,
      mode: "exact",
      occurrenceId: this.occurrenceId,
    });
  }

  private refresh(): void {
    if (this.disposed) return;
    // Overlapping calls may finish out of order. Resolve each exact record,
    // including delayed single-flight completion, rather than only the latest.
    for (const submissionId of [...this.outcomes.keys()]) {
      const record = this.runtime.ledger.record(submissionId);
      if (record?.status === "succeeded") {
        this.correlatedRequests.delete(submissionId);
        this.resolveOutcome(submissionId, record.result as Result);
      } else if (record?.status === "failed") {
        this.correlatedRequests.delete(submissionId);
        this.rejectOutcome(submissionId, record.fault);
      }
    }
    const next = this.runtime.ledger.latest(this.selection());
    if (next === this.stateSnapshot) return;
    this.stateSnapshot = next;
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch {
        // One observer cannot prevent sibling submission views from updating.
      }
    }
  }
}

/**
 * Exact-owner registry over the canonical InvocationOccurrence state machine.
 * This class owns attachment, transport, and teardown only; it does not
 * duplicate invocation state, single-flight, or accepted-identity guards.
 */
export class InvocationRuntime {
  private readonly transport: InvocationTransportPort;
  private readonly accept: InvocationTransportPort["accept"];
  readonly executionDoor: InvocationRuntimeOptions["executionDoor"];
  private readonly resources: ManagedResourceRegistry;
  private readonly onDiagnostic: InvocationRuntimeOptions["onDiagnostic"];
  readonly correlateInvocations: boolean;
  private readonly resolveInvocation: InvocationRuntimeOptions["resolveInvocation"];
  private readonly settleSucceeded: NonNullable<InvocationRuntimeOptions["settleSucceeded"]>;
  private readonly acceptInvocation: InvocationRuntimeOptions["acceptInvocation"];
  private readonly onSessionEvent: InvocationRuntimeOptions["onSessionEvent"];
  private readonly owners = new Map<string, InvocationRuntimeOwner>();
  private readonly ownerIds = new WeakMap<InvocationRuntimeOwner, string>();
  private readonly handles = new WeakMap<
    InvocationRuntimeOwner,
    Map<string, RuntimeInvocationHandle<readonly unknown[], unknown>>
  >();
  private readonly registrationTokens = new WeakMap<
    RuntimeInvocationHandle<readonly unknown[], unknown>,
    number
  >();
  private readonly successors = new Map<
    string,
    {
      readonly input: SubmissionSuccessorInput;
      active: boolean;
      readonly delivered: Set<SubmissionId>;
    }
  >();
  private failureFeed: SubmissionFailureEvent[] = [];
  private failureNotices: SubmissionFailureNotice[] = [];
  readonly ledger: SubmissionLedger;

  constructor(options: InvocationRuntimeOptions) {
    this.transport = options.transport;
    this.accept = (input) => this.transport.accept(input);
    this.resources = options.resources;
    this.executionDoor = options.executionDoor;
    this.onDiagnostic = options.onDiagnostic;
    this.correlateInvocations = options.correlateInvocations === true;
    this.resolveInvocation = options.resolveInvocation;
    this.settleSucceeded =
      options.settleSucceeded ??
      ((input) =>
        input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result));
    this.acceptInvocation = options.acceptInvocation;
    this.onSessionEvent = options.onSessionEvent;
    this.ledger = new SubmissionLedger({
      attach: (context) => this.attachmentsFor(context),
      terminal: (record, attachments) => this.terminal(record, attachments),
    });
  }

  registerSuccessor(input: SubmissionSuccessorInput): SubmissionSuccessorHandle {
    if (this.successors.has(input.id)) {
      throw new Error(`submission successor is already installed: ${input.id}`);
    }
    const runtimeSuccessor = {
      input: Object.freeze({ ...input }),
      active: true,
      delivered: new Set<SubmissionId>(),
    };
    this.successors.set(input.id, runtimeSuccessor);
    let live = true;
    return Object.freeze({
      dispose: (): void => {
        if (!live) return;
        live = false;
        runtimeSuccessor.active = false;
        if (this.successors.get(input.id) === runtimeSuccessor) {
          this.successors.delete(input.id);
        }
      },
    });
  }

  drainFailureFeed(): readonly SubmissionFailureEvent[] {
    const out = Object.freeze([...this.failureFeed]);
    this.failureFeed = [];
    return out;
  }

  drainFailureNotices(): readonly SubmissionFailureNotice[] {
    const out = Object.freeze([...this.failureNotices]);
    this.failureNotices = [];
    return out;
  }

  private attachmentsFor(
    context: SubmissionAttachmentContext,
  ): readonly SubmissionSuccessorAttachment[] {
    return [...this.successors.values()]
      .filter(
        (successor) =>
          successor.active && submissionMatchesSelection(context, successor.input.selection),
      )
      .sort((left, right) => left.input.id.localeCompare(right.input.id))
      .map((successor) => {
        return Object.freeze({
          id: successor.input.id,
          ...(successor.input.succeeded === undefined
            ? {}
            : {
                succeeded: (
                  record: Extract<SubmissionRecord, { readonly status: "succeeded" }>,
                ): void => {
                  if (!successor.active || successor.delivered.has(record.id)) return;
                  successor.delivered.add(record.id);
                  successor.input.succeeded!(record);
                },
              }),
          ...(successor.input.failed === undefined
            ? {}
            : {
                failed: (
                  record: Extract<SubmissionRecord, { readonly status: "failed" }>,
                ): void => {
                  if (!successor.active || successor.delivered.has(record.id)) return;
                  successor.delivered.add(record.id);
                  successor.input.failed!(record);
                },
              }),
          active: (): boolean => successor.active,
        });
      });
  }

  private terminal(
    record: Exclude<SubmissionRecord, { readonly status: "pending" }>,
    attachments: readonly SubmissionSuccessorAttachment[],
  ): void {
    if (record.status === "failed") {
      const code = this.failureCode(record.fault);
      const event = Object.freeze({
        type: "submission-failed",
        actionId: record.actionId,
        submissionId: String(record.id),
        code,
        commit:
          record.committed !== undefined
            ? "committed"
            : record.invocationId === undefined
              ? "not-started"
              : "not-committed",
        rollback:
          record.committed !== undefined || record.invocationId === undefined
            ? "not-required"
            : "confirmed",
        diagnostic: Object.freeze({
          code,
          message:
            record.committed === undefined
              ? "server action submission failed"
              : "server action committed but client settlement failed",
        }),
      });
      this.failureFeed.push(event);
      this.publishSessionEvent(event);
      const handledAtCreation = attachments.some((attachment) => attachment.failed !== undefined);
      if (!handledAtCreation) {
        this.failureNotices.push(
          Object.freeze({
            type: "submission-failed",
            actionId: record.actionId,
            submissionId: String(record.id),
            code,
          }),
        );
      }
    }

    const deliveries = attachments.flatMap((attachment) => {
      const branch = record.status === "succeeded" ? attachment.succeeded : attachment.failed;
      return branch === undefined ? [] : [{ attachment, branch }];
    });
    if (deliveries.length === 0) return;

    try {
      const enqueued = this.executionDoor.enqueueAction(() => {
        for (const { attachment, branch } of deliveries) {
          if (!attachment.active()) continue;
          try {
            branch(record as never);
          } catch {
            const faulting = this.successors.get(attachment.id);
            if (faulting !== undefined) faulting.active = false;
            const diagnostic = Object.freeze({
              code: "KST_AUTHORED_CODE_FAILED",
              fault: "user",
              message: "submission successor branch threw",
              params: Object.freeze({
                successor: attachment.id,
                submissionId: String(record.id),
              }),
              repair: Object.freeze({
                id: "fix-node-body",
                params: Object.freeze({
                  successor: attachment.id,
                  submissionId: String(record.id),
                }),
              }),
            });
            this.report(diagnostic);
            this.publishSessionEvent(
              Object.freeze({
                type: "submission-successor-quarantine",
                actionId: record.actionId,
                submissionId: String(record.id),
                successorId: attachment.id,
                code: "KST_AUTHORED_CODE_FAILED",
                diagnostic,
              }),
            );
          }
        }
      });
      if (!enqueued) this.reportSuccessorEnqueueFailure(record);
    } catch {
      this.reportSuccessorEnqueueFailure(record);
    }
  }

  private failureCode(fault: unknown): string {
    if (
      typeof fault === "object" &&
      fault !== null &&
      "code" in fault &&
      typeof fault.code === "string" &&
      [
        "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
        "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED",
        "KST_ACTION_ARGUMENTS_TOO_LARGE",
        "KST_ACTION_RESULT_TOO_LARGE",
        "KST_ACTION_OUTCOME_UNKNOWN",
        "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
        "KST_ACTION_RESULT_NOT_TRANSPORTABLE",
        "KST_SERVER_OPERATION_INPUT_REFUSED",
        "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      ].includes(fault.code)
    ) {
      return fault.code;
    }
    // A typed host user refusal keeps its originating code.
    if (
      typeof fault === "object" &&
      fault !== null &&
      "fault" in fault &&
      fault.fault === "user" &&
      "code" in fault &&
      typeof fault.code === "string" &&
      /^KST_[A-Z0-9_]+$/.test(fault.code)
    ) {
      return fault.code;
    }
    return "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN";
  }

  private publishSessionEvent(
    event: SubmissionFailureEvent | SubmissionSuccessorQuarantineEvent,
  ): void {
    try {
      this.onSessionEvent?.(event);
    } catch {
      // Session-feed observation cannot roll back terminal ledger state.
    }
  }

  private reportSuccessorEnqueueFailure(
    record: Exclude<SubmissionRecord, { readonly status: "pending" }>,
  ): void {
    this.report(
      invariantDiagnostic({
        owner: record.ownerId,
        occurrence: record.occurrenceId,
        phase: "successor-enqueue",
      }),
    );
  }

  owner(ownerId: string): InvocationRuntimeOwner {
    const existing = this.owners.get(ownerId);
    if (existing !== undefined) return existing;
    const owner = Object.freeze({ ownerId });
    this.owners.set(ownerId, owner);
    this.ownerIds.set(owner, ownerId);
    return owner;
  }

  settleSuccessful(input: {
    readonly submissionId: SubmissionId;
    readonly invocationId: InvocationId;
    readonly actionId: string;
    readonly result: unknown;
    readonly enqueueSettlement: (settle: () => void) => void;
  }): SubmissionRecord | undefined {
    return this.settleSucceeded({
      ledger: this.ledger,
      ...input,
    });
  }

  acceptTransport<Result>(input: {
    readonly submissionId: SubmissionId;
    readonly actionId: string;
    readonly request: Parameters<InvocationTransportPort["accept"]>[0];
    readonly accept: () => Promise<InvocationAcceptance<Result>>;
  }): Promise<InvocationAcceptance<Result>> {
    return this.acceptInvocation === undefined
      ? input.accept()
      : this.acceptInvocation<Result>(input);
  }

  resolveTransport<Result>(input: {
    readonly request: Parameters<InvocationTransportPort["accept"]>[0];
    readonly retransmit: boolean;
  }): Promise<InvocationCorrelationResolution<Result>> {
    return this.resolveInvocation === undefined
      ? Promise.resolve(Object.freeze({ state: "refused" }))
      : this.resolveInvocation<Result>(input);
  }

  /** Same-token lookup by default; retransmission requires an explicit caller choice. */
  resolveUnknownSubmission(
    submissionId: SubmissionId,
    options: { readonly retransmit?: boolean } = {},
  ): Promise<"unknown" | "refused" | "settling"> {
    for (const owner of this.owners.values()) {
      for (const handle of this.handles.get(owner)?.values() ?? []) {
        if (handle.hasUnknownSubmission(submissionId)) {
          return handle.resolveUnknownSubmission(submissionId, options.retransmit === true);
        }
      }
    }
    return Promise.resolve("refused");
  }

  ownerIdOf(owner: InvocationRuntimeOwner): string | undefined {
    return this.ownerIds.get(owner);
  }

  projectInvocation<Args extends readonly unknown[], Result>(
    input: ProjectInvocationInput<Args, Result>,
  ): InvocationHandle<Args, Result> {
    return this.#handleFor({
      owner: this.owner(input.ownerId),
      occurrenceId: instanceScopedId(input.definition, input.declaration, input.key),
      occurrenceCoordinate: Object.freeze({
        ownerId: input.definition,
        declaration: input.declaration,
      }),
      instanceKey: input.key,
      actionId: input.callableId,
      callableId: input.callableId,
      ...(input.ref === undefined ? {} : { ref: input.ref }),
    });
  }

  /**
   * Native Router actions need the invocation result while retained authored
   * declarations remain fire-and-observe. Both entries share the exact same
   * owner/occurrence handle and therefore the same private submission ledger.
   */
  invoke<Args extends readonly unknown[], Result>(
    input: ProjectInvocationInput<Args, Result>,
    ...args: Args
  ): Promise<Result> {
    const handle = this.projectInvocation(input) as RuntimeInvocationHandle<Args, Result>;
    return handle.invoke(...args);
  }

  #handleFor<Args extends readonly unknown[], Result>(input: {
    readonly owner: InvocationRuntimeOwner;
    readonly occurrenceId: string;
    readonly occurrenceCoordinate: InvocationOccurrenceCoordinate;
    readonly instanceKey: InstanceKey;
    readonly actionId: string;
    readonly callableId: string;
    readonly ref?: ServerFunctionRef<Args, Result>;
  }): InvocationHandle<Args, Result> {
    const ownerId = this.ownerIdOf(input.owner);
    if (ownerId === undefined || this.owners.get(ownerId) !== input.owner) {
      this.report(
        invariantDiagnostic({
          owner: input.owner.ownerId,
          occurrence: input.occurrenceId,
          phase: "attach",
        }),
      );
      return this.#disposedHandle(input);
    }

    let ownerHandles = this.handles.get(input.owner);
    if (ownerHandles === undefined) {
      ownerHandles = new Map();
      this.handles.set(input.owner, ownerHandles);
    }
    const existing = ownerHandles.get(input.occurrenceId);
    if (existing !== undefined) {
      const typed = existing as RuntimeInvocationHandle<Args, Result>;
      if (typed.matches(input.callableId, input.occurrenceCoordinate, input.ref)) {
        return typed;
      }
      this.reportInvariant(typed, "attach");
      return this.#disposedHandle(input);
    }

    const handle = new RuntimeInvocationHandle(
      input.owner,
      input.occurrenceId,
      input.occurrenceCoordinate,
      input.instanceKey,
      input.actionId,
      input.callableId,
      input.ref,
      this.accept,
      this,
    );
    ownerHandles.set(
      input.occurrenceId,
      handle as RuntimeInvocationHandle<readonly unknown[], unknown>,
    );
    const registeredHandle = handle as RuntimeInvocationHandle<readonly unknown[], unknown>;
    const token = this.resources.register(ownerId, "cleanup", () => {
      handle.dispose();
      this.registrationTokens.delete(registeredHandle);
      const current = ownerHandles!.get(input.occurrenceId);
      if (current === handle) ownerHandles!.delete(input.occurrenceId);
      if (ownerHandles!.size === 0 && this.owners.get(ownerId) === input.owner) {
        this.owners.delete(ownerId);
        this.ownerIds.delete(input.owner);
      }
    });
    this.registrationTokens.set(registeredHandle, token);
    return handle;
  }

  disposeOwner(ownerId: string): readonly InvocationDiagnostic[] {
    const owner = this.owners.get(ownerId);
    const ownerHandles = owner === undefined ? undefined : this.handles.get(owner);
    if (owner !== undefined) {
      this.owners.delete(ownerId);
      this.ownerIds.delete(owner);
    }
    const diagnostics: InvocationDiagnostic[] = [];
    // Snapshot first: releasing mutates `ownerHandles` through the registry's
    // own cleanup callback, and a throw mid-iteration must not strand the rest.
    for (const handle of [...(ownerHandles?.values() ?? [])]) {
      diagnostics.push(...this.#releaseRegistered(ownerId, handle));
    }
    for (const diagnostic of diagnostics) this.report(diagnostic);
    return Object.freeze(diagnostics);
  }

  /**
   * Dispose exactly one registered occurrence. The registry's cleanup callback
   * normally calls `handle.dispose()`; if the release throws before reaching it
   * the handle would otherwise stay live with its token already dropped and no
   * owner entry to recover it from, so disposal is re-asserted here.
   */
  #releaseRegistered(
    ownerId: string,
    handle: RuntimeInvocationHandle<readonly unknown[], unknown>,
  ): readonly InvocationDiagnostic[] {
    const token = this.registrationTokens.get(handle);
    const diagnostics: InvocationDiagnostic[] = [];
    if (token !== undefined) {
      try {
        this.resources.release(ownerId, token);
      } catch {
        diagnostics.push(invariantDiagnostic({ owner: ownerId, phase: "dispose" }));
      }
    }
    if (!handle.disposed) handle.dispose();
    this.registrationTokens.delete(handle);
    return diagnostics;
  }

  /** Public single-occurrence teardown, used by the settlement poison path. */
  disposeHandle(
    ownerId: string,
    handle: RuntimeInvocationHandle<readonly unknown[], unknown>,
  ): readonly InvocationDiagnostic[] {
    const diagnostics: InvocationDiagnostic[] = [];
    handle.preserveScopeWhenDisposed();
    const token = this.registrationTokens.get(handle);
    if (token !== undefined) {
      try {
        this.resources.release(ownerId, token);
      } catch {
        diagnostics.push(invariantDiagnostic({ owner: ownerId, phase: "dispose" }));
      }
    }
    if (!handle.disposed) handle.dispose(true);
    this.registrationTokens.delete(handle);
    for (const diagnostic of diagnostics) this.report(diagnostic);
    return Object.freeze(diagnostics);
  }

  dispose(): readonly InvocationDiagnostic[] {
    const diagnostics: InvocationDiagnostic[] = [];
    for (const ownerId of [...this.owners.keys()]) {
      diagnostics.push(...this.disposeOwner(ownerId));
    }
    for (const successor of this.successors.values()) successor.active = false;
    this.successors.clear();
    return Object.freeze(diagnostics);
  }

  report(diagnostic: InvocationDiagnostic): void {
    try {
      this.onDiagnostic(diagnostic);
    } catch {
      // The semantic command boundary cannot surface failures thrown by a
      // diagnostic observer. The coded diagnostic has already been offered to
      // the only injected reporting capability.
    }
  }

  reportInvariant(
    handle: Pick<InvocationHandle, "owner" | "occurrenceId">,
    phase: string,
    invocationId?: InvocationId,
  ): void {
    this.report(
      invariantDiagnostic({
        owner: handle.owner.ownerId,
        occurrence: handle.occurrenceId,
        ...(invocationId === undefined ? {} : { invocationId: String(invocationId) }),
        phase,
      }),
    );
  }

  #disposedHandle<Args extends readonly unknown[], Result>(input: {
    readonly owner: InvocationRuntimeOwner;
    readonly occurrenceId: string;
    readonly occurrenceCoordinate: InvocationOccurrenceCoordinate;
    readonly instanceKey: InstanceKey;
    readonly actionId: string;
    readonly callableId: string;
    readonly ref?: ServerFunctionRef<Args, Result>;
  }): InvocationHandle<Args, Result> {
    const handle = new RuntimeInvocationHandle(
      input.owner,
      input.occurrenceId,
      input.occurrenceCoordinate,
      input.instanceKey,
      input.actionId,
      input.callableId,
      input.ref,
      this.accept,
      this,
    );
    handle.dispose(true);
    return handle;
  }
}
