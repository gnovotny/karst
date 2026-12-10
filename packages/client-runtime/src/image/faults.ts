import { NotReadyError } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";

import { isModuleScopeSlot, type ClientDiagnosticParams, type SlotId } from "@karst/atlas";

import {
  anyUnavailableFallbackShown,
  caughtUnavailableRead,
  currentOutage,
  setCaughtUnavailableReads,
  unavailableFallbackShown,
} from "../read-availability";
import { LoaderFailure } from "./patch-loader";

import {
  ClientExecutionError,
  failureDetail,
  managedQueryFailureOf,
  managedReadSystemFault,
  serverCodeFaultOf,
  UNAVAILABLE_READ_FAULT_CODE,
} from "../execution-error";
export { ClientExecutionError } from "../execution-error";

/** A revealed successor whose broker exact-head settlement could not be confirmed. */
export class ClientCommitSettlementError extends ClientExecutionError {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super(
      "KST_SIGNAL_INSTALLATION_INCONSISTENT",
      "successor reveal committed but exact-head settlement could not be confirmed",
      "system",
      Object.freeze({ kind: "managed-installation" }),
      "report-system-fault",
    );
    this.name = "ClientCommitSettlementError";
    this.cause = cause;
  }
}

let faults: { slot: SlotId; error: unknown }[] = [];
/** The slots with a recorded fault and no clean body run since. `faults` itself only grows. */
let failingSlots = new Set<SlotId>();
/**
 * The slots a managed read's failure marks failing, with those failures: each leaves when a reader
 * that threw it runs clean (`readRanClean`), so a fallback that left without a body running again
 * leaves no mark, and the slot fails while any is left or a body run clears it.
 */
let readMarks = new Map<SlotId, Set<object>>();

/** `slot` fails on `cause`: by the managed read failure it is, or as the slot's own fault. */
function markFailing(slot: SlotId, cause?: unknown): void {
  const failure = managedQueryFailureOf(cause);
  if (failure === undefined) {
    failingSlots.add(slot);
    return;
  }
  let marks = readMarks.get(slot);
  if (marks === undefined) readMarks.set(slot, (marks = new Set()));
  marks.add(failure);
}
/** Fault records that name no slot run (an unjoinable frame): they mark no slot failing. */
const attributionMisses = new WeakSet<object>();

/**
 * Where a recorded fault goes when nobody throws it.
 *
 * `clientFaults()` is an in-memory array with no reader outside this package's own tests, so a
 * path that records a fault and recovers tells the authoring model **nothing** - the same
 * deficiency that made `disposedSlotOwner`'s bare `Error` worth fixing. The sink is the real
 * channel: it is the same `emit` the client's unhandled-error handler publishes on, which reaches
 * `ports.report`.
 */
type ClientDiagnosticSink = (d: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repairId: string;
  readonly params: ClientDiagnosticParams;
  /** A component boundary reported it and shows its fallback. Never sent on the wire. */
  readonly contained?: true;
}) => void;

let diagnosticSink: ClientDiagnosticSink | undefined;

export function setClientDiagnosticSink(sink: ClientDiagnosticSink | undefined): void {
  diagnosticSink = sink;
}

let stopSink: ((fault: "user" | "system") => void) | undefined;

/** Where the running application's stop goes (the boot's `stopped` port), once its mount settled. */
export function setClientStopSink(sink: ((fault: "user" | "system") => void) | undefined): void {
  stopSink = sink;
}

/** The running application stopped with `fault`; its stop's diagnostic is already published. */
export function publishClientStop(fault: "user" | "system"): void {
  stopSink?.(fault);
}

/** Publish a recovered coded fault on the real channel. No-op before a handler is installed. */
export function publishClientDiagnostic(error: ClientExecutionError): void {
  diagnosticSink?.({
    code: error.code,
    fault: error.fault,
    repairId: error.repairId,
    params: error.params,
  });
}

/**
 * Publish an error a component boundary contained, which it caught as `cause`: the boundary shows
 * its fallback, so the report carries `contained`, and the slot counts as failing until its body
 * runs clean or, for a managed read's failure, a reader that threw it does.
 */
export function publishContainedComponentError(
  slot: SlotId,
  error: ClientExecutionError,
  cause: unknown = error,
): void {
  markFailing(slot, cause);
  diagnosticSink?.({
    code: error.code,
    fault: error.fault,
    repairId: error.repairId,
    params: error.params,
    contained: true,
  });
}

/**
 * The failed managed reads a read published the host fault of (`publishReadHostFault`). A boundary
 * still publishes one the read missed: its binding skips the read's listener when an earlier
 * listener threw or changed the state.
 */
const readPublishedHostFaults = new WeakSet<object>();

/**
 * The open managed reads whose current state is a host fault they published. Each counts as
 * failing until its state leaves that failure or it closes (`endReadHostFault`): a slot's mark
 * clears at any instance's clean run, and an authored `Errored`'s fallback carries no marker, so the
 * read's own publication marks no slot. An installation starts a new set (`clearFaults`) and a
 * rolled-back one gets its own back (`restoreClientFaults`), which its reads kept current
 * meanwhile: each leaves the set it joined.
 */
let hostFaultReads = new Set<object>();
const joinedHostFaultReads = new WeakMap<object, Set<object>>();
/** The slot of each read that published its failure. */
const hostFaultReadSlots = new WeakMap<object, SlotId>();
/** The reads in `hostFaultReads` whose failure is that the server could not be reached. */
const unreachableReads = new WeakSet<object>();
/**
 * The reads in the outage: each from its unreachable failure until it answers, fails another way
 * or closes (`leaveUnavailableOutage`); a retry that waits keeps it. True once a retry ran while it
 * held that failure; a tick that finds it still holding it drops it, since the retry did not read
 * it again (a query read untracked, as a loader or a handler calls one).
 */
const outageReads = new Map<object, boolean>();
const holdsUnreachable = (read: object): boolean =>
  hostFaultReads.has(read) && unreachableReads.has(read);

// An unreachable read is retried also when no Karst fallback shows it: an app's own `Errored` caught it.
setCaughtUnavailableReads({
  failing: () => {
    for (const [read, retried] of outageReads)
      if (retried && holdsUnreachable(read)) outageReads.delete(read);
    return outageReads.size !== 0;
  },
  retried: () => {
    for (const read of outageReads.keys()) if (holdsUnreachable(read)) outageReads.set(read, true);
  },
});

/** `read` answered, failed another way or closed: it leaves the outage. */
export function leaveUnavailableOutage(read: object): void {
  outageReads.delete(read);
}

/**
 * The slots whose read was reported unreachable (`UNAVAILABLE_READ_FAULT_CODE`) in the current
 * outage: a read that fails again while the server stays unreachable (each retry) marks its slot
 * failing without a second report, until the outage ends (`currentOutage`: no unavailable-read
 * fallback is left on the page) or one of the slot's reads answers while none of its fallbacks shows
 * (`endUnavailableOutage`): an app's own `Errored` caught the read.
 */
let unavailableReported = new Map<SlotId, number>();

/** Publishes `fault` for `slot`, once per outage if the server could not be reached. */
function publishSystemReadFault(slot: SlotId, fault: ClientExecutionError): void {
  if (fault.code === UNAVAILABLE_READ_FAULT_CODE) {
    if (unavailableReported.get(slot) === currentOutage()) return;
    unavailableReported.set(slot, currentOutage());
  }
  diagnosticSink?.({
    code: fault.code,
    fault: fault.fault,
    repairId: fault.repairId,
    params: fault.params,
    contained: true,
  });
}

/** A read of `slot` answered: the next unreachable failure starts a new outage and is reported. */
export function endUnavailableOutage(slot: SlotId): void {
  if (unavailableReported.size === 0) return;
  // An answer with no read holding a failure and no fallback shown: no Karst fallback ran the
  // outage (an app's own `Errored` caught its reads), and it ended.
  if (hostFaultReads.size === 0 && outageReads.size === 0 && !anyUnavailableFallbackShown()) {
    unavailableReported.clear();
    return;
  }
  // Another read of the slot answering ends nothing while one of its reads still holds its failure
  // or its fallback still shows (a retried read pending): that read still fails.
  if (unavailableFallbackShown(slot)) return;
  for (const read of hostFaultReads) if (hostFaultReadSlots.get(read) === slot) return;
  for (const read of outageReads.keys()) if (hostFaultReadSlots.get(read) === slot) return;
  unavailableReported.delete(slot);
}

/**
 * The server code faults reported in their current episode, by the query's Router name: each
 * reporting component's slot with the cause code. A component reports a query's server code fault
 * once per episode; a failure it meets again (a retry, a revalidation, another instance) only marks
 * its slot failing. A query's episode ends when a read of it answers while no other open read of
 * it still fails on the fault, or when its server source changes
 * (`endServerCodeFault`); every episode ends when a successor's reveal starts
 * (`endServerCodeFaults`) or an installation starts (`clearFaults`): the next failure is another
 * code's, or a new outage's, and is reported.
 */
let serverCodeFaultsReported = new Map<string, Set<string>>();

/**
 * Whether `failure` is a managed read's server code fault that `slot` already reported in the
 * query's current episode: then `slot` counts as failing and the caller publishes nothing. A first
 * one is noted, and the caller publishes it.
 */
export function serverCodeFaultRepeats(failure: unknown, slot: SlotId): boolean {
  const fault = serverCodeFaultOf(failure);
  if (fault === undefined) return false;
  let reported = serverCodeFaultsReported.get(fault.query);
  if (reported === undefined) serverCodeFaultsReported.set(fault.query, (reported = new Set()));
  const reporter = `${fault.causeCode}\0${slot}`;
  if (!reported.has(reporter)) {
    reported.add(reporter);
    return false;
  }
  markFailing(slot, failure);
  return true;
}

/**
 * A read of a query answered, or the query's server source changed: its episode ends, unless
 * `held` says the query's fault is still held (an answer of one argument list while a read of
 * another still fails). `query` gives its Router name, asked only while an episode is open, and
 * `held` is asked only while that query's is.
 */
export function endServerCodeFault(query: () => string | undefined, held?: () => boolean): void {
  if (serverCodeFaultsReported.size === 0) return;
  const name = query();
  if (name === undefined || !serverCodeFaultsReported.has(name) || held?.() === true) return;
  serverCodeFaultsReported.delete(name);
}

/** A successor's reveal starts: code landed, so every episode ended. */
export function endServerCodeFaults(): void {
  if (serverCodeFaultsReported.size !== 0) serverCodeFaultsReported.clear();
}

/**
 * Publishes for `slot` the system fault of a managed read that failed on a deterministic host
 * fault or because the server could not be reached (`managedReadSystemFault`). The read calls it as
 * it fails (`openAdmittedManagedQueryRead`, each time its state becomes such a failure), so an
 * authored `Errored` that catches the failure hides nothing; `read`, not its slot, counts as
 * failing until `endReadHostFault`, and an unreachable one is retried (`caughtUnavailableRead`).
 * True when `failure` is such a failure.
 */
export function publishReadHostFault(failure: unknown, slot: SlotId, read: object): boolean {
  const fault = managedReadSystemFault(failure, slot);
  if (fault === undefined) return false;
  readPublishedHostFaults.add(managedQueryFailureOf(failure)!);
  hostFaultReads.add(read);
  joinedHostFaultReads.set(read, hostFaultReads);
  hostFaultReadSlots.set(read, slot);
  if (fault.code === UNAVAILABLE_READ_FAULT_CODE) {
    unreachableReads.add(read);
    outageReads.set(read, false);
    caughtUnavailableRead();
  } else {
    unreachableReads.delete(read);
    outageReads.delete(read);
  }
  try {
    publishSystemReadFault(slot, fault);
  } catch (emitterError) {
    // The read publishes from its query runtime's notification: a failing sink stays a fault.
    if (isPermanentReactiveHalt(emitterError)) throw emitterError;
    recordFault(slot, fault);
    recordFault(slot, emitterError);
  }
  return true;
}

/**
 * The failure each open managed read's reader last threw, until a run of it returns a value. A
 * newer failure supersedes the read's earlier one, whose marks leave then: the boundary that
 * catches the newer one marks it in the same pass. It is the reads' own state, which an
 * installation does not reset: a rolled-back one gets its marks back (`restoreClientFaults`), and a
 * read leaves when it closes.
 */
const thrownReads = new Map<object, object>();

/** `failure` marks no slot any more. */
function unmarkReadFailure(failure: object): void {
  for (const [slot, marks] of readMarks)
    if (marks.delete(failure) && marks.size === 0) readMarks.delete(slot);
}

/** A run of `read`'s reader threw the read's `failure`. */
export function readThrew(read: object, failure: object): void {
  const previous = thrownReads.get(read);
  if (previous === failure) return;
  if (previous !== undefined) unmarkReadFailure(previous);
  thrownReads.set(read, failure);
}

/**
 * A run of `read`'s reader returned a value: the failure it threw marks no slot any more, whichever
 * component's boundary caught it.
 */
export function readRanClean(read: object): void {
  const failure = thrownReads.get(read);
  if (failure === undefined) return;
  thrownReads.delete(read);
  unmarkReadFailure(failure);
}

/** The managed read failures marking `slot`; tests only. */
export function readMarkCountForTest(slot: SlotId): number {
  return readMarks.get(slot)?.size ?? 0;
}

/** `read` closed: the marks of what it threw stay until a body run clears them. */
export function readClosed(read: object): void {
  thrownReads.delete(read);
}

/** `read`'s state left the host fault it published, or `read` closed. */
export function endReadHostFault(read: object): void {
  joinedHostFaultReads.get(read)?.delete(read);
  joinedHostFaultReads.delete(read);
  // A retry reached it: it waits, and stays in the outage until it answers.
  if (outageReads.has(read)) outageReads.set(read, false);
}

/**
 * A component boundary's report of a contained managed read failure on a system cause
 * (`managedReadSystemFault`): `slot` counts as failing, and the system fault is published unless a read already
 * published it. True when `failure` is such a failure.
 */
export function publishManagedReadHostFault(failure: unknown, slot: SlotId): boolean {
  const fault = managedReadSystemFault(failure, slot);
  if (fault === undefined) return false;
  markFailing(slot, failure);
  if (!readPublishedHostFaults.has(managedQueryFailureOf(failure)!))
    publishSystemReadFault(slot, fault);
  return true;
}

export function clientFaults(): readonly { readonly slot: SlotId; readonly error: unknown }[] {
  return faults;
}

/** Module initialization remains outside render containment, including at ancestor components. */
export function isModuleInitializationError(error: unknown): boolean {
  return faults.some((fault) => Object.is(fault.error, error) && isModuleScopeSlot(fault.slot));
}

export function clearFaults(): void {
  faults = [];
  failingSlots.clear();
  readMarks = new Map();
  hostFaultReads = new Set();
  unavailableReported = new Map();
  serverCodeFaultsReported = new Map();
}

/** The fault record and the installation's failing reads, live, for `restoreClientFaults`. */
export interface ClientFaultSnapshot {
  readonly faults: readonly { readonly slot: SlotId; readonly error: unknown }[];
  readonly hostFaultReads: Set<object>;
  readonly readMarks: Map<SlotId, Set<object>>;
}

export function snapshotClientFaults(): ClientFaultSnapshot {
  return { faults: [...faults], hostFaultReads, readMarks };
}

export function restoreClientFaults(snapshot: ClientFaultSnapshot): void {
  faults = [...snapshot.faults];
  failingSlots = new Set(
    snapshot.faults
      .filter((fault) => !attributionMisses.has(fault.error as object))
      .map((f) => f.slot),
  );
  hostFaultReads = snapshot.hostFaultReads;
  readMarks = snapshot.readMarks;
}

export function recordFault(slot: SlotId, error: unknown): void {
  faults.push({ slot, error });
  failingSlots.add(slot);
}

/** Record a frame no site joins on the fault channel. No slot run failed, so none is marked. */
export function recordAttributionMiss(slot: SlotId, error: ClientExecutionError): void {
  attributionMisses.add(error);
  faults.push({ slot, error });
}

/**
 * An error, `cause`, escaped outside any body run: its slot counts as failing until a body runs
 * clean or, for a managed read's failure, a reader that threw it does.
 */
export function markSlotFailing(slot: SlotId, cause?: unknown): void {
  markFailing(slot, cause);
}

/** A slot's body run starts: an earlier failure is no longer its latest run's. */
export function clearSlotFailing(slot: SlotId): void {
  failingSlots.delete(slot);
  readMarks.delete(slot);
}

/**
 * Whether any slot's latest run threw, a managed read's failure still marks a slot, or an open
 * read still holds the host fault it published, so a page notice about a failure may still be
 * current.
 */
export function anySlotFailing(): boolean {
  return failingSlots.size !== 0 || readMarks.size !== 0 || hostFaultReads.size !== 0;
}

/**
 * A reveal's KST_ACTIVATION_TRANSACTION_FAILED `detail` (`failureDetail`). Solid's NotReadyError
 * carries no name or message of its own, so it is named here.
 */
export function uncodedDetail(error: unknown): string {
  return error instanceof NotReadyError
    ? "NotReadyError: read of a pending value"
    : failureDetail(error);
}

export function isNotReadyError(err: unknown): boolean {
  return err instanceof NotReadyError;
}

export function isLoaderFailure(error: unknown): error is LoaderFailure {
  return error instanceof LoaderFailure;
}

/**
 * Rethrow the authored object unchanged. NotReadyError is control flow,
 * and LoaderFailure is reported by the patch loader, so neither is a client
 * body fault. Records every other throw against the slot. A run that returns is clean unless
 * something marked the slot failing during it: an interpreted component's boundary catches its
 * own body's throw inside the run and returns the fallback.
 */
export function wrapBody(id: SlotId, body: unknown): unknown {
  if (typeof body !== "function") return body;
  const fn = body as (props: unknown) => unknown;
  return function wrappedClientBody(props: unknown) {
    const wasFailing = failingSlots.delete(id);
    const readMarked = readMarks.get(id);
    readMarks.delete(id);
    try {
      return fn(props);
    } catch (error) {
      if (isPermanentReactiveHalt(error) || isNotReadyError(error) || isLoaderFailure(error)) {
        // Not a finished run: the slot keeps its earlier state.
        if (wasFailing) failingSlots.add(id);
        if (readMarked !== undefined) for (const failure of readMarked) markFailing(id, failure);
        throw error;
      }
      recordFault(id, error);
      throw error;
    }
  };
}
