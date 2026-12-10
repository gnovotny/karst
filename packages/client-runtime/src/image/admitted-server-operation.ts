/**
 * Per-boot admitted `"use server"` invocation runtime.
 * Source keys are closed over by generated code; the reference id a call carries is read from the
 * execution's server identity cell when the call is sent. This module never accepts an
 * endpoint, credential, program pin, or alternate authority from application
 * arguments. Server-operation ingress remains the only settlement chokepoint.
 */
import {
  createInvocationTransportPort,
  InvocationRuntime,
  ManagedResourceRegistry,
  type InvocationRuntimeOptions,
  type InvocationDiagnostic,
  type InvocationAcceptance,
  type InvocationRefusal,
  type InvocationSettlement,
  type InvocationTransportPort,
  type SubmissionId,
  type SubmissionLedger,
} from "../index";
import { invariantDiagnostic } from "../invocation-runtime";
import {
  createServerReference,
  deliverFlightData,
  hasFlightMetadata,
  withMeta,
  type ServerFunction,
} from "@solidjs/web/server-functions/client";

import type {
  AdmittedServerOperationBinder,
  AdmittedServerOperationClosedBinding,
  BeginManagedRouterActionBindings,
  ManagedRouterActionBinder,
  ManagedRouterActionBindingTransaction,
  ManagedRouterActionClosedBinding,
} from "../image-shared/module-execution";
import { markServerAnswer, settledFaultError, stringParams } from "../execution-error";
import { ClientExecutionError } from "./faults";
import type { ClientDiagnosticParams, NativeServerIdentitiesV1 } from "@karst/atlas";
import {
  actionIdentityOf,
  admittedServerOperationPreAcceptError,
  createServerIdentityCell,
  MSG_PRE_ACCEPT_KST_SERVER_TRANSPORT_UNAVAILABLE,
  serverReferenceOf,
  type ServerIdentityCell,
} from "./server-identities";

export { admittedServerOperationPreAcceptError } from "./server-identities";

export type AdmittedServerOperationRuntime = Readonly<{
  readonly bind: AdmittedServerOperationBinder;
  readonly bindQuery: AdmittedServerOperationBinder;
  readonly bindManagedAction: ManagedRouterActionBinder;
  readonly beginManagedActionBindings: BeginManagedRouterActionBindings;
  /**
   * Prove that every source key a retained closure names exists in B's table with the same source
   * fields: each bound callable key, and each managed action's declaration site and callable.
   */
  readonly beginManagedActionSuccessorBindings: (
    identities: NativeServerIdentitiesV1,
  ) => ManagedRouterActionBindingTransaction;
  /** The execution's server identity cell, read by every binder when a request is sent. */
  readonly identities: ServerIdentityCell;
  /** Private lifecycle evidence; Router owns the public submission surface. */
  readonly managedActionLedger: SubmissionLedger;
  readonly resolveManagedSubmission: (
    submissionId: SubmissionId,
    options?: { readonly retransmit?: boolean },
  ) => Promise<"unknown" | "refused" | "settling">;
  /** Install the generated, image-bound action response lifecycle. */
  readonly installManagedSingleFlight: (
    installation: ManagedSingleFlightInstallation,
  ) => () => void;
  readonly installManagedDispatch: (
    listener: (event: ManagedActionDispatchEvent) => void,
  ) => () => void;
  /** Report a Karst invariant this runtime's managed calls broke, by phase (a system fault). */
  readonly reportInvariant: (phase: string) => void;
  readonly retire: () => void;
}>;

/** One validated native call, observed immediately before its transport starts. */
export interface ManagedActionDispatchEvent {
  readonly actionProjectionId: string;
  readonly declarationSiteId: string;
  /** The reference id this call is sent with, read from the current table at dispatch. */
  readonly serverReferenceId: string;
  readonly correlationToken: string;
  readonly sequence: number;
  readonly args: readonly unknown[];
  /** Present when the action takes a direct answer: no flight data or selection is reported. */
  readonly delivery?: "direct";
}

interface ManagedSingleFlightInstallation {
  /**
   * True when a call takes a direct answer, read at each acceptance: the document cannot name its
   * route, so a request could not name its params, or an interpreted client runs a query read no
   * read row classifies, which a captured view would omit. Router's revalidation then fetches each
   * tracked query read again.
   */
  readonly answersDirectly: () => boolean;
  readonly acceptInvocation: NonNullable<InvocationRuntimeOptions["acceptInvocation"]>;
  /** `undefined` settles the submission as a direct call: a single-flight call answered without data. */
  readonly settleSucceeded: NonNullable<InvocationRuntimeOptions["settleSucceeded"]>;
}

export interface AdmittedServerOperationRuntimeOptions {
  readonly onDiagnostic?: (diagnostic: InvocationDiagnostic) => void;
  readonly settleSucceeded?: InvocationRuntimeOptions["settleSucceeded"];
  /**
   * The release's server identity table, current from creation. Absent when the release carries
   * none: every bind and call then refuses KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept.
   */
  readonly identities?: NativeServerIdentitiesV1;
}

/**
 * Compiler ABI for a Karst-built Solid server reference. Solid owns the
 * reference surface (`id`, `url`, declaration metadata); the apply trap keeps
 * execution on the injected, admitted Karst transport instead of ambient
 * `fetch`.
 */
export function createGeneratedSolidServerReference(
  id: string,
  transport: "operation" | "query",
  invoke: (...args: readonly unknown[]) => Promise<unknown>,
): ServerFunction<readonly unknown[], unknown> {
  if (
    !nonEmptyString(id) ||
    (transport !== "operation" && transport !== "query") ||
    typeof invoke !== "function"
  )
    throw admittedServerOperationPreAcceptError();

  const reference = createServerReference(id);
  if (transport === "query") withMeta(reference, { method: "GET" });
  return new Proxy(reference, {
    apply(_target, thisArgument, args: unknown[]): Promise<unknown> {
      return Reflect.apply(invoke, thisArgument, args) as Promise<unknown>;
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function throwCoded(
  code: string,
  message: string,
  fault: "user" | "system",
  params: ClientDiagnosticParams,
  repairId: string,
): never {
  // A component boundary that contains a user-fault answer names it as its cause, and a managed
  // read that fails on a server code fault names its query.
  throw markServerAnswer(new ClientExecutionError(code, message, fault, params, repairId));
}

function wrapPort(port: unknown): InvocationTransportPort {
  if (
    !isRecord(port) ||
    typeof port.accept !== "function" ||
    typeof port.acceptServerReference !== "function"
  ) {
    throw admittedServerOperationPreAcceptError();
  }
  const accept = (port.accept as InvocationTransportPort["accept"]).bind(port);
  const acceptServerReference = (
    port.acceptServerReference as NonNullable<InvocationTransportPort["acceptServerReference"]>
  ).bind(port);
  const installSolidServerFunctionClient =
    typeof port.installSolidServerFunctionClient === "function"
      ? (
          port.installSolidServerFunctionClient as NonNullable<
            InvocationTransportPort["installSolidServerFunctionClient"]
          >
        ).bind(port)
      : undefined;
  const resolveServerReference =
    typeof port.resolveServerReference === "function"
      ? (
          port.resolveServerReference as NonNullable<
            InvocationTransportPort["resolveServerReference"]
          >
        ).bind(port)
      : undefined;
  return createInvocationTransportPort(
    accept,
    acceptServerReference,
    installSolidServerFunctionClient,
    resolveServerReference,
  );
}

function closeArgs(args: unknown): readonly unknown[] {
  if (!Array.isArray(args)) {
    throw admittedServerOperationPreAcceptError();
  }
  return Object.freeze([...args]);
}

function throwRefusal(accepted: InvocationRefusal): never {
  throwCoded(
    accepted.code,
    accepted.message,
    accepted.fault,
    stringParams(accepted.repair.params),
    accepted.repair.id,
  );
}

/** A managed action's closed source keys plus the reference id one call was sent with. */
type SentManagedAction = ManagedRouterActionClosedBinding & { readonly serverReferenceId: string };

function preAcceptRefusal(): Promise<InvocationAcceptance<never>> {
  return Promise.resolve({
    ok: false,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    fault: "system",
    message: MSG_PRE_ACCEPT_KST_SERVER_TRANSPORT_UNAVAILABLE,
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({ phase: "pre-accept" }),
    }),
  });
}

function throwFault(
  fault: Extract<InvocationSettlement<unknown>, { readonly status: "failed" }>["fault"],
): never {
  throw settledFaultError(fault);
}

/**
 * One runtime per admitted invocation port. Wrap happens once here.
 * `bind` validates and freezes identity synchronously before authored module
 * registration. Its returned args-only closure checks liveness and captures
 * the wrapped port synchronously, then `accept`s. Calls that passed that check
 * finish on the captured port after `retire`; later calls refuse KST_SERVER_TRANSPORT_UNAVAILABLE.
 */
export function createAdmittedServerOperationRuntime(
  port: InvocationTransportPort,
  options: AdmittedServerOperationRuntimeOptions = {},
): AdmittedServerOperationRuntime {
  const wrapped = wrapPort(port);
  const identities = createServerIdentityCell(options.identities);
  const acceptServerReference = wrapped.acceptServerReference as NonNullable<
    InvocationTransportPort["acceptServerReference"]
  >;
  const idle = new AbortController().signal;
  // The transport runs in the shell bundle; this image's Solid instance owns Router's consumers.
  const stopFlightDelivery = wrapped.installSolidServerFunctionClient?.(
    Object.freeze({
      deliverUnclaimedFlight: (response: Response) =>
        hasFlightMetadata(response) ? deliverFlightData(response, undefined) : undefined,
    }),
  );
  const managedBindings = new Map<string, ManagedRouterActionClosedBinding>();
  /** Each correlated call's action with the reference id it was sent with. */
  const correlatedBindings = new Map<string, SentManagedAction>();
  /** Callable keys bound by plain operation and query stubs. */
  const boundCallableKeys = new Set<string>();
  const managedOwners = new Set<string>();
  let managedSingleFlight: ManagedSingleFlightInstallation | undefined;
  let managedDispatch: ((event: ManagedActionDispatchEvent) => void) | undefined;
  let managedDispatchSequence = 0;
  /** Submissions accepted through single-flight. Delivery is fixed at acceptance, so a binding
   * that rotates between direct and single-flight before settlement keeps its own path. */
  const flightSubmissions = new Set<SubmissionId>();
  /** Set while a call that answers directly accepts: the transport dispatches before its first await. */
  let directAccept = false;
  const managedRuntime = new InvocationRuntime({
    transport: createInvocationTransportPort(
      <Args extends readonly unknown[], Result>(input: {
        readonly callableId: string;
        readonly args: Args;
        readonly signal: AbortSignal;
        readonly correlationToken?: string;
      }): Promise<InvocationAcceptance<Result>> => {
        const closed = managedBindings.get(input.callableId);
        if (closed === undefined || !nonEmptyString(input.correlationToken)) {
          return preAcceptRefusal();
        }
        // The reference id this call is sent with: the current table's row for the action, which
        // must still have the closed declaration site and be the closed callable's reference.
        const table = identities.peek();
        const row =
          table === undefined ? undefined : actionIdentityOf(table, closed.actionProjectionId);
        if (
          row === undefined ||
          row.declarationSiteId !== closed.declarationSiteId ||
          serverReferenceOf(table, closed.callableKey) !== row.serverReferenceId
        ) {
          return preAcceptRefusal();
        }
        const managed: SentManagedAction = Object.freeze({
          ...closed,
          serverReferenceId: row.serverReferenceId,
        });
        correlatedBindings.set(input.correlationToken, managed);
        try {
          managedDispatch?.(
            Object.freeze({
              actionProjectionId: managed.actionProjectionId,
              declarationSiteId: managed.declarationSiteId,
              serverReferenceId: managed.serverReferenceId,
              correlationToken: input.correlationToken,
              sequence: ++managedDispatchSequence,
              args: closeArgs(input.args),
              ...(directAccept ? { delivery: "direct" as const } : {}),
            }),
          );
        } catch {
          correlatedBindings.delete(input.correlationToken);
          return preAcceptRefusal();
        }
        const acceptance = acceptServerReference<Args, Result>({
          serverReferenceId: managed.serverReferenceId,
          transport: "operation",
          args: input.args,
          signal: input.signal,
          correlationToken: input.correlationToken,
        });
        void acceptance.then(
          (accepted) => {
            if (!accepted.ok) {
              if (accepted.code !== "KST_SERVER_OPERATION_OUTCOME_UNKNOWN") {
                correlatedBindings.delete(input.correlationToken!);
              }
            } else
              void accepted.settlement.then(
                () => correlatedBindings.delete(input.correlationToken!),
                () => undefined,
              );
          },
          () => undefined,
        );
        return acceptance;
      },
      acceptServerReference,
    ),
    resources: new ManagedResourceRegistry(),
    executionDoor: Object.freeze({
      enqueueAction(action: () => void): boolean {
        action();
        return true;
      },
    }),
    onDiagnostic: options.onDiagnostic ?? (() => undefined),
    correlateInvocations: true,
    // A resolve names the reference id its call was sent with, never the current table's.
    resolveInvocation: ({ request, retransmit }) => {
      const managed =
        request.correlationToken === undefined
          ? undefined
          : correlatedBindings.get(request.correlationToken);
      if (
        managed === undefined ||
        !nonEmptyString(request.correlationToken) ||
        wrapped.resolveServerReference === undefined
      ) {
        return Promise.resolve(Object.freeze({ state: "refused" as const }));
      }
      return wrapped.resolveServerReference({
        serverReferenceId: managed.serverReferenceId,
        transport: "operation",
        args: request.args,
        signal: request.signal,
        correlationToken: request.correlationToken,
        retransmit,
      });
    },
    acceptInvocation: <Result>(input: {
      readonly submissionId: SubmissionId;
      readonly actionId: string;
      readonly request: Parameters<InvocationTransportPort["accept"]>[0];
      readonly accept: () => Promise<InvocationAcceptance<Result>>;
    }) => {
      if (managedSingleFlight === undefined) return input.accept();
      if (managedSingleFlight.answersDirectly()) {
        directAccept = true;
        try {
          return input.accept();
        } finally {
          directAccept = false;
        }
      }
      flightSubmissions.add(input.submissionId);
      return managedSingleFlight.acceptInvocation<Result>(input);
    },
    settleSucceeded: (input) =>
      (flightSubmissions.delete(input.submissionId)
        ? managedSingleFlight?.settleSucceeded(input)
        : undefined) ??
      options.settleSucceeded?.(input) ??
      input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result),
  });
  const stopCorrelationCleanup = managedRuntime.ledger.subscribe(() => {
    for (const token of correlatedBindings.keys()) {
      const record = managedRuntime.ledger.recordForCorrelationToken(token);
      if (record === undefined || record.status !== "pending") correlatedBindings.delete(token);
    }
  });
  let live = true;

  function bindForTransport(
    binding: unknown,
    transport: "operation" | "query",
  ): ReturnType<AdmittedServerOperationBinder> {
    if (!isRecord(binding)) throw admittedServerOperationPreAcceptError();
    const callableKey = binding.callableKey;
    if (!nonEmptyString(callableKey) || Object.keys(binding).length !== 1) {
      throw admittedServerOperationPreAcceptError();
    }
    // A bind needs the release's table; the key resolves only when a call is sent, so a key a
    // successor patch adds binds before its table is current.
    identities.current();
    const closed: AdmittedServerOperationClosedBinding = Object.freeze({ callableKey });
    boundCallableKeys.add(callableKey);

    /** One send under the current table's reference for the key; refused when none serves it. */
    async function send(args: readonly unknown[]): Promise<InvocationAcceptance<unknown>> {
      const serverReferenceId = live
        ? serverReferenceOf(identities.peek(), closed.callableKey)
        : undefined;
      if (serverReferenceId === undefined) throw admittedServerOperationPreAcceptError();
      try {
        return await acceptServerReference({ serverReferenceId, transport, args, signal: idle });
      } catch {
        throw admittedServerOperationPreAcceptError();
      }
    }

    // `async`: a refused call rejects, never throws, so a body that runs `fn().then(ok, err)`
    // under a table that no longer serves `fn` still attaches its handlers (BUGS #1551).
    async function call(args: readonly unknown[]): Promise<unknown> {
      const accepted = await send(closeArgs(args));
      if (!accepted.ok) throwRefusal(accepted);
      const settled = await accepted.settlement;
      if (settled.status === "failed") throwFault(settled.fault);
      return settled.result;
    }

    return createGeneratedSolidServerReference(closed.callableKey, transport, (...args) =>
      call(args),
    );
  }

  const bind: AdmittedServerOperationBinder = (binding) => bindForTransport(binding, "operation");
  const bindQuery: AdmittedServerOperationBinder = (binding) => bindForTransport(binding, "query");

  function closeManagedActionBinding(binding: unknown): ManagedRouterActionClosedBinding {
    if (!isRecord(binding)) throw admittedServerOperationPreAcceptError();
    const actionProjectionId = binding.actionProjectionId;
    const declarationSiteId = binding.declarationSiteId;
    const callableKey = binding.callableKey;
    if (
      !nonEmptyString(actionProjectionId) ||
      !nonEmptyString(declarationSiteId) ||
      !nonEmptyString(callableKey) ||
      Object.keys(binding).length !== 3
    ) {
      throw admittedServerOperationPreAcceptError();
    }
    // As for a plain stub: a bind needs a table, and dispatch reads the reference.
    identities.current();
    return Object.freeze({
      actionProjectionId,
      declarationSiteId,
      callableKey,
    });
  }

  function validateManagedRotation(
    closed: ManagedRouterActionClosedBinding,
    existing: ManagedRouterActionClosedBinding | undefined,
  ): void {
    if (existing !== undefined && existing.declarationSiteId !== closed.declarationSiteId) {
      throw admittedServerOperationPreAcceptError();
    }
  }

  function managedAction(
    closed: ManagedRouterActionClosedBinding,
  ): ReturnType<ManagedRouterActionBinder> {
    const ownerId = `native-router-action:${closed.actionProjectionId}`;
    managedOwners.add(ownerId);
    const key = Object.freeze({
      chain: Object.freeze(["native-router-action", closed.actionProjectionId]),
    });

    return createGeneratedSolidServerReference(
      closed.callableKey,
      "operation",
      (...args: readonly unknown[]): Promise<unknown> => {
        if (!live) throw admittedServerOperationPreAcceptError();
        const closedArgs = closeArgs(args);
        return managedRuntime
          .invoke(
            {
              ownerId,
              definition: closed.actionProjectionId,
              declaration: closed.declarationSiteId,
              key,
              callableId: closed.actionProjectionId,
            },
            ...closedArgs,
          )
          .catch((error: unknown) => {
            if (
              isRecord(error) &&
              typeof error.code === "string" &&
              (error.fault === "user" || error.fault === "system") &&
              isRecord(error.repair) &&
              typeof error.repair.id === "string" &&
              isRecord(error.repair.params)
            ) {
              throwCoded(
                error.code,
                typeof error.message === "string" ? error.message : error.code,
                error.fault,
                stringParams(error.repair.params),
                error.repair.id,
              );
            }
            throw error;
          });
      },
    );
  }

  function bindManagedAction(binding: unknown): ReturnType<ManagedRouterActionBinder> {
    const closed = closeManagedActionBinding(binding);
    validateManagedRotation(closed, managedBindings.get(closed.actionProjectionId));
    managedBindings.set(closed.actionProjectionId, closed);
    return managedAction(closed);
  }

  function beginManagedActionBindings(): ManagedRouterActionBindingTransaction {
    const staged = new Map<string, ManagedRouterActionClosedBinding>();
    const previous = new Map<string, ManagedRouterActionClosedBinding | undefined>();
    let state: "open" | "committed" | "aborted" = "open";

    const bind: ManagedRouterActionBinder = (binding) => {
      if (state !== "open") throw admittedServerOperationPreAcceptError();
      const closed = closeManagedActionBinding(binding);
      const stagedExisting = staged.get(closed.actionProjectionId);
      if (
        stagedExisting !== undefined &&
        (stagedExisting.declarationSiteId !== closed.declarationSiteId ||
          stagedExisting.callableKey !== closed.callableKey)
      ) {
        throw admittedServerOperationPreAcceptError();
      }
      validateManagedRotation(closed, managedBindings.get(closed.actionProjectionId));
      staged.set(closed.actionProjectionId, closed);
      return managedAction(closed);
    };

    return Object.freeze({
      bind,
      commit(): void {
        if (state !== "open") return;
        for (const [actionProjectionId, closed] of staged) {
          const existing = managedBindings.get(actionProjectionId);
          validateManagedRotation(closed, existing);
        }
        for (const [actionProjectionId, closed] of staged) {
          const existing = managedBindings.get(actionProjectionId);
          previous.set(actionProjectionId, existing);
          managedBindings.set(actionProjectionId, closed);
        }
        state = "committed";
      },
      abort(): void {
        if (state === "aborted") return;
        if (state === "committed") {
          for (const [actionProjectionId, closed] of [...staged].reverse()) {
            if (managedBindings.get(actionProjectionId) !== closed) continue;
            const predecessor = previous.get(actionProjectionId);
            if (predecessor === undefined) managedBindings.delete(actionProjectionId);
            else managedBindings.set(actionProjectionId, predecessor);
          }
        }
        state = "aborted";
        staged.clear();
        previous.clear();
      },
    });
  }

  function beginManagedActionSuccessorBindings(
    next: NativeServerIdentitiesV1,
  ): ManagedRouterActionBindingTransaction {
    for (const callableKey of boundCallableKeys) {
      if (serverReferenceOf(next, callableKey) === undefined) {
        throw admittedServerOperationPreAcceptError();
      }
    }
    for (const [id, installed] of managedBindings) {
      const successor = actionIdentityOf(next, id);
      if (
        successor === undefined ||
        successor.declarationSiteId !== installed.declarationSiteId ||
        serverReferenceOf(next, installed.callableKey) !== successor.serverReferenceId
      ) {
        throw admittedServerOperationPreAcceptError();
      }
    }
    return beginManagedActionBindings();
  }

  function retire(): void {
    live = false;
    stopFlightDelivery?.();
    managedSingleFlight = undefined;
    managedDispatch = undefined;
    stopCorrelationCleanup();
    for (const ownerId of managedOwners) managedRuntime.disposeOwner(ownerId);
    managedOwners.clear();
    managedBindings.clear();
    correlatedBindings.clear();
    boundCallableKeys.clear();
    flightSubmissions.clear();
  }

  function installManagedSingleFlight(installation: ManagedSingleFlightInstallation): () => void {
    if (
      !live ||
      typeof installation?.answersDirectly !== "function" ||
      typeof installation?.acceptInvocation !== "function" ||
      typeof installation?.settleSucceeded !== "function" ||
      managedSingleFlight !== undefined
    )
      throw admittedServerOperationPreAcceptError();
    const installed = Object.freeze({
      answersDirectly: installation.answersDirectly,
      acceptInvocation: installation.acceptInvocation,
      settleSucceeded: installation.settleSucceeded,
    });
    managedSingleFlight = installed;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (managedSingleFlight === installed) managedSingleFlight = undefined;
    };
  }

  function installManagedDispatch(
    listener: (event: ManagedActionDispatchEvent) => void,
  ): () => void {
    if (!live || typeof listener !== "function" || managedDispatch !== undefined) {
      throw admittedServerOperationPreAcceptError();
    }
    managedDispatch = listener;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (managedDispatch === listener) managedDispatch = undefined;
    };
  }

  return Object.freeze({
    bind,
    bindQuery,
    bindManagedAction,
    beginManagedActionBindings,
    beginManagedActionSuccessorBindings,
    identities,
    managedActionLedger: managedRuntime.ledger,
    resolveManagedSubmission: (submissionId, options) =>
      managedRuntime.resolveUnknownSubmission(submissionId, options),
    installManagedSingleFlight,
    installManagedDispatch,
    reportInvariant: (phase) => options.onDiagnostic?.(invariantDiagnostic({ phase })),
    retire,
  });
}
