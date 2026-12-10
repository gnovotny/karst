import type { SlotId } from "@karst/atlas";

import { setUnhandledErrorHandler } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import type { ClientDiagnosticParam, ClientDiagnosticParams } from "@karst/atlas";
import {
  INTERP_CODE_FAULT,
  isCallableHandleDiagnostic,
  isInterpError,
  isInterpreterHostAbort,
  runtimeErrorOrigin,
} from "@karst/nf-interpreter/evaluator";

import {
  ClientExecutionError,
  clientFaults,
  markSlotFailing,
  publishManagedReadHostFault,
  recordFault,
  serverCodeFaultRepeats,
  setClientDiagnosticSink,
} from "./faults";
import {
  boundedCauseMessage,
  isClientExecutionError,
  containedFaultCause,
  managedReadSystemFault,
} from "../execution-error";
import { failHydrationRecovery } from "./hydration-recovery";
import {
  KST_UNCAUGHT_REACTIVE_ERROR,
  KST_DUPLICATE_ERROR_HANDLER_INSTALL,
  KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER,
} from "./patch-codes";
import type { LoaderDiagnostic } from "./patch-loader";
import { slotOfNode } from "./patch-transaction";
import { resolveSite, type FaultCauseParams } from "./sites";

export const DEFAULT_SLOT_OF_NODE: (node: object) => SlotId | undefined = slotOfNode;

type SourceLocation = {
  readonly url: string;
  readonly line: number;
  readonly column: number;
};

type ActiveErrorHandler = Readonly<{
  installation: symbol;
  emit: (d: LoaderDiagnostic) => void;
  handler: (error: unknown, node: object | null) => "halt" | "recover";
}>;

let activeInstallation: ActiveErrorHandler | undefined;

/** Slot recorded when handler infrastructure fails without an authored owner. */
const UNHANDLED_ERROR_HANDLER_SLOT: SlotId = "unhandled-error-handler";

function errorStack(error: unknown): string | undefined {
  try {
    if ((typeof error === "object" && error !== null) || typeof error === "function") {
      const stack = (error as { readonly stack?: unknown }).stack;
      return typeof stack === "string" ? stack : undefined;
    }
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    // A thrown Proxy may refuse its own stack property. The raw location is unknown.
  }
  return undefined;
}

/** A cause code beyond this length is cut: the diagnostic wire carries a bounded record (32 KiB). */
const CAUSE_CODE_LIMIT = 64;

/**
 * The fault's own code (when coded) and message, for a report that replaces its own (KST_FAULT_SITE_UNJOINABLE,
 * KST_UNCAUGHT_REACTIVE_ERROR at a raw location); for a failed managed read or a marked user fault (a server
 * function's answer), its runtime cause (`containedFaultCause`). Security FILE / LEDGER HRD-419: authored error text from any
 * visitor's browser reaches the terminal, activity.log and Helm notices.
 */
function faultCause(error: unknown): FaultCauseParams {
  try {
    if ((typeof error !== "object" || error === null) && typeof error !== "function") {
      return { causeMessage: boundedCauseMessage(String(error)) };
    }
    const contained = containedFaultCause(error);
    const { code, message } =
      contained === undefined
        ? (error as { readonly code?: unknown; readonly message?: unknown })
        : { code: contained.causeCode, message: contained.causeMessage };
    return {
      ...(typeof code === "string" ? { causeCode: code.slice(0, CAUSE_CODE_LIMIT) } : {}),
      ...(typeof message === "string" ? { causeMessage: boundedCauseMessage(message) } : {}),
    };
  } catch (failure) {
    if (isPermanentReactiveHalt(failure)) throw failure;
    // A thrown Proxy may refuse its own properties. Its cause is unknown.
    return {};
  }
}

function sourceLocation(error: unknown): SourceLocation {
  const stack = errorStack(error);
  if (typeof stack === "string") {
    for (const raw of stack.split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("at ")) continue;
      const parenthesized = line.match(/\((.+):(\d+):(\d+)\)$/);
      const bare = line.match(/^at (\S+):(\d+):(\d+)$/);
      const frame = parenthesized ?? bare;
      if (frame !== null) {
        return {
          url: frame[1]!,
          line: Number(frame[2]),
          column: Number(frame[3]),
        };
      }
    }
  }
  return { url: "<unknown>", line: 0, column: 0 };
}

function nearestSlot(
  node: object | null,
  findSlot: (node: object) => SlotId | undefined,
): SlotId | undefined {
  const seen = new Set<object>();
  let current = node;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const slot = findSlot(current);
    if (slot !== undefined) return slot;
    const parent = (current as { readonly _parent?: unknown })._parent;
    current = typeof parent === "object" && parent !== null ? parent : null;
  }
  return undefined;
}

function emitDiagnostic(
  emit: (d: LoaderDiagnostic) => void,
  diagnostic: LoaderDiagnostic,
  originalError: unknown,
  ownerSlot: SlotId | undefined,
): void {
  markSlotFailing(ownerSlot ?? UNHANDLED_ERROR_HANDLER_SLOT, originalError);
  try {
    emit(diagnostic);
  } catch (emitterError) {
    if (isPermanentReactiveHalt(emitterError)) throw emitterError;
    const faultSlot = ownerSlot ?? UNHANDLED_ERROR_HANDLER_SLOT;
    if (ownerSlot !== undefined) recordFault(ownerSlot, originalError);
    recordFault(faultSlot, emitterError);
  }
}

function diagnosticForClientError(error: ClientExecutionError): LoaderDiagnostic {
  return {
    code: error.code,
    fault: error.fault,
    repairId: error.repairId,
    params: error.params,
  };
}

/** The registry's spelling of a row whose repair cell is `—` (`patch-loader.ts` `NO_REPAIR`). */
const NO_REPAIR = "";

/**
 * The repair params that fit the client diagnostic subset. A row's `null` means the param is
 * absent (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `causeCode` for an uncoded cause); any other value outside the subset is
 * dropped, since the fault's own code, fault and repair still publish without it.
 */
function clientParamsOf(
  params: Readonly<Record<string, unknown>> | undefined,
): ClientDiagnosticParams {
  const kept: Record<string, ClientDiagnosticParam> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      kept[key] = value;
    } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      kept[key] = Object.freeze([...value]);
    }
  }
  return Object.freeze(kept);
}

/**
 * A coded fault this runtime or its interpreter raised, as its own diagnostic: a
 * `ClientExecutionError`, an interpreter host abort, an `InterpError` (or the realm error the relaxed
 * interpreter raised for one) or a callable-handle refusal, each recognized by its identity,
 * which no trap can make throw. A plain error or object carrying a code is not one.
 */
function runtimeFaultDiagnostic(error: unknown): LoaderDiagnostic | undefined {
  // A marked user fault (a server function's answer) reports as KST_UNCAUGHT_REACTIVE_ERROR at its owner, with it as
  // the cause.
  if (isClientExecutionError(error)) {
    return containedFaultCause(error) === undefined ? diagnosticForClientError(error) : undefined;
  }
  if (isInterpreterHostAbort(error) || isCallableHandleDiagnostic(error)) {
    return {
      code: error.code,
      fault: error.fault,
      repairId: error.repair?.id ?? NO_REPAIR,
      params: clientParamsOf(error.repair?.params),
    };
  }
  // A relaxed interpreter-raised error is a realm error; its origin is the coded InterpError.
  const interp = runtimeErrorOrigin(error) ?? (isInterpError(error) ? error : undefined);
  if (interp !== undefined) {
    return {
      code: interp.code,
      fault: INTERP_CODE_FAULT[interp.code],
      repairId: interp.repair ?? NO_REPAIR,
      params: Object.freeze({}),
    };
  }
  return undefined;
}

function unclaimedReactiveDiagnostic(
  params: Record<string, string>,
  ownerSlot: SlotId | undefined,
): LoaderDiagnostic {
  // KST_UNCAUGHT_REACTIVE_ERROR is user/fix-node-body at an authored owner; an error no slot owns is the system
  // KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER. Naming them at the same call keeps the pair from drifting apart.
  const error =
    ownerSlot === undefined
      ? new ClientExecutionError(
          KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER,
          "unclaimed reactive error",
          "system",
          params,
        )
      : new ClientExecutionError(
          KST_UNCAUGHT_REACTIVE_ERROR,
          "unclaimed reactive error",
          "user",
          params,
          "fix-node-body",
        );
  return diagnosticForClientError(error);
}

type ErrorHandlerOptions = {
  emit: (d: LoaderDiagnostic) => void;
  slotOfNode?: (node: object) => SlotId | undefined;
};

/**
 * The KST_UNCAUGHT_REACTIVE_ERROR diagnostic for an error no authored boundary claimed. `ownerSlot` is the nearest
 * authored slot; without one the error is the system KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER, with one the frame is joined to a site.
 */
function unclaimedErrorDiagnostic(error: unknown, ownerSlot: SlotId | undefined): LoaderDiagnostic {
  // A managed read that failed on a host fault or an unreachable server reports that failure, with no
  // authoring repair.
  const hostFault = ownerSlot === undefined ? undefined : managedReadSystemFault(error, ownerSlot);
  if (hostFault !== undefined) return diagnosticForClientError(hostFault);
  const frame = sourceLocation(error);
  if (ownerSlot === undefined) {
    // A system halt with no authored owner: its report is the only one, so it names the fault.
    return unclaimedReactiveDiagnostic(
      {
        url: frame.url,
        line: String(frame.line),
        column: String(frame.column),
        ...faultCause(error),
      },
      ownerSlot,
    );
  }
  const joined = resolveSite(frame.url, frame.line, frame.column, () => ({
    slot: ownerSlot,
    ...faultCause(error),
  }));
  if (joined === undefined) {
    // The owner is proved: the miss stays on the fault channel (KST_FAULT_SITE_UNJOINABLE) and the report is the
    // runtime fault's own, or KST_UNCAUGHT_REACTIVE_ERROR at the owner and the raw location.
    return (
      runtimeFaultDiagnostic(error) ??
      unclaimedReactiveDiagnostic(
        {
          slot: ownerSlot,
          url: frame.url,
          line: String(frame.line),
          column: String(frame.column),
          ...faultCause(error),
        },
        ownerSlot,
      )
    );
  }
  return unclaimedReactiveDiagnostic(
    {
      slot: joined.slot,
      nfId: joined.record.nfId,
      span: JSON.stringify(joined.record.span),
    },
    ownerSlot,
  );
}

function preparedErrorHandler(opts: ErrorHandlerOptions): ActiveErrorHandler {
  const findSlot = opts.slotOfNode ?? DEFAULT_SLOT_OF_NODE;
  const installation = Symbol("client-unhandled-error-handler");
  return Object.freeze({
    installation,
    emit: opts.emit,
    handler: (error: unknown, node: object | null): "halt" | "recover" => {
      const ownerSlot = nearestSlot(node, findSlot);
      emitDiagnostic(opts.emit, unclaimedErrorDiagnostic(error, ownerSlot), error, ownerSlot);
      return ownerSlot === undefined ? "halt" : "recover";
    },
  });
}

/**
 * An automatic component boundary reports through the same attributed channel as an authored root.
 * The boundary shows its fallback, so the report is `contained`; the handler's own KST_UNCAUGHT_REACTIVE_ERROR is not.
 */
export function reportContainedComponentError(slot: SlotId, error: unknown): void {
  failHydrationRecovery();
  const installation = activeInstallation;
  if (installation !== undefined) {
    // A managed read that failed on a host fault or an unreachable server reports that failure once, with no
    // authoring repair: the read itself publishes it as it fails. A server code fault the slot
    // already reported in the query's episode is not reported again.
    if (publishManagedReadHostFault(error, slot) || serverCodeFaultRepeats(error, slot)) return;
    const frame = sourceLocation(error);
    const joined = resolveSite(frame.url, frame.line, frame.column, () => ({
      slot,
      ...faultCause(error),
    }));
    // The boundary already proves the component owner. A missing optional source map cannot
    // turn its authored render failure into a system attribution failure. A marked user fault (a
    // server function's answer) reports here with it as the cause; its runtime frame joins no site.
    const diagnostic =
      isClientExecutionError(error) && containedFaultCause(error) === undefined
        ? diagnosticForClientError(error)
        : unclaimedReactiveDiagnostic(
            joined === undefined
              ? {
                  slot,
                  url: frame.url,
                  line: String(frame.line),
                  column: String(frame.column),
                  ...faultCause(error),
                }
              : {
                  slot: joined.slot,
                  nfId: joined.record.nfId,
                  span: JSON.stringify(joined.record.span),
                },
            slot,
          );
    emitDiagnostic(installation.emit, { ...diagnostic, contained: true }, error, slot);
  }
}

let revisionRootMounts = 0;

/**
 * Runs a revision root's first mount and its settling flush. Inside it the generated root's
 * boundary rethrows (`containGeneratedRootFault` answers false), so a candidate whose entry
 * throws fails its mount and the boot's rollback and report path runs.
 */
export function mountingRevisionRoot<T>(mount: () => T): T {
  revisionRootMounts += 1;
  try {
    return mount();
  } finally {
    revisionRootMounts -= 1;
  }
}

/** The authored slot whose wrapped body threw `error`, when a body threw it directly. */
function recordedFaultSlot(error: unknown): SlotId | undefined {
  const recorded = clientFaults();
  for (let index = recorded.length - 1; index >= 0; index -= 1) {
    if (recorded[index]!.error === error) return recorded[index]!.slot;
  }
  return undefined;
}

/**
 * The generated application root's fault port. While a revision root
 * mounts it answers false and the boundary rethrows. After the mount settled it publishes the
 * error as KST_UNCAUGHT_REACTIVE_ERROR on the active handler's channel and answers true: the boundary shows its
 * fallback and the panel keeps running. The owner is the slot whose body threw it or, for a throw
 * in a reactive expression, the slot its frame joins; with no owner the code is KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER.
 *
 * `"panel"`: Helm's embedded panel stopped on an error of its own. Helm is not project source, so
 * no slot owns it: the report is KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER, marked `contained` (the
 * panel's boundary shows its state, so a boot under way keeps it), and the mount guard does not apply.
 */
export function containGeneratedRootFault(error: unknown, origin?: "panel"): boolean {
  if (origin === "panel") {
    const installation = activeInstallation;
    if (installation === undefined) return true;
    // No slot is marked failing: a stopped panel does not hold back the healing of the project's notice.
    try {
      installation.emit({ ...unclaimedErrorDiagnostic(error, undefined), contained: true });
    } catch (emitterError) {
      if (isPermanentReactiveHalt(emitterError)) throw emitterError;
      recordFault(UNHANDLED_ERROR_HANDLER_SLOT, emitterError);
    }
    return true;
  }
  if (revisionRootMounts > 0) return false;
  const installation = activeInstallation;
  if (installation === undefined) return true;
  let ownerSlot = recordedFaultSlot(error);
  if (ownerSlot === undefined) {
    const frame = sourceLocation(error);
    ownerSlot = resolveSite(frame.url, frame.line, frame.column, () => faultCause(error))?.slot;
  }
  emitDiagnostic(installation.emit, unclaimedErrorDiagnostic(error, ownerSlot), error, ownerSlot);
  return true;
}

function selectErrorHandler(handler: ActiveErrorHandler | undefined): void {
  activeInstallation = handler;
  setClientDiagnosticSink(handler?.emit);
  setUnhandledErrorHandler(handler?.handler ?? null);
}

function ownedInstallation(handler: ActiveErrorHandler): { uninstall(): void } {
  let installed = true;
  return {
    uninstall() {
      if (!installed) return;
      installed = false;
      if (activeInstallation?.installation !== handler.installation) return;
      selectErrorHandler(undefined);
    },
  };
}

export function installClientExecutionErrorHandler(opts: ErrorHandlerOptions): {
  uninstall(): void;
} {
  if (activeInstallation !== undefined) {
    throw new ClientExecutionError(
      KST_DUPLICATE_ERROR_HANDLER_INSTALL,
      "client unhandled-error handler is already installed",
      "system",
      { reason: "handler-already-installed" },
    );
  }

  const handler = preparedErrorHandler(opts);
  selectErrorHandler(handler);
  return ownedInstallation(handler);
}

/** Reversibly replace the document-global handler during cold reveal. */
export function beginClientExecutionErrorHandlerReplacement(opts: ErrorHandlerOptions): {
  uninstall(): void;
  rollback(): void;
  finalize(): void;
} {
  const predecessor = activeInstallation;
  const candidate = preparedErrorHandler(opts);
  selectErrorHandler(candidate);
  const owner = ownedInstallation(candidate);
  let state: "open" | "finalized" | "rolled-back" = "open";
  return {
    uninstall: owner.uninstall,
    rollback() {
      if (state !== "open") return;
      state = "rolled-back";
      if (activeInstallation?.installation === candidate.installation) {
        selectErrorHandler(predecessor);
      }
    },
    finalize() {
      if (state !== "open") return;
      state = "finalized";
    },
  };
}
