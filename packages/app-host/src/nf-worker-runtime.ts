export { linkedCallbackFaultOf } from "@karst/nf-interpreter/instance";
/** The display of a value a relaxed `throw` marked: the Worker reports a floating one as KST_UNCAUGHT_THROW. */
export { authoredThrowDisplay } from "@karst/nf-interpreter/evaluator";
export { decodeTransportTuple } from "@karst/server-operation";
import { serverFuelExhaustedDiagnostic } from "@karst/server-operation";
import { types } from "node:util";
/**
 * Trusted Worker-side interpreted server runtime. Authored modules cannot import this file; the
 * executor bundles it onto a reserved generation path, loaded on the first application install or
 * program activation.
 *
 * The application install receives a server NF record
 * and every unit of its roster from the host child, decodes each unit once (the
 * host child's issuer data), assembles the view, resolves the record's external targets against
 * this Worker's served ESM namespaces, installs the host bindings, qualifies each unit against the
 * actual values, composes and instantiates. It never links, encodes or hashes the record.
 */
import { workCount, workTimedAsync } from "@karst/crypto/work";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  keepNfHostUnitValue,
  nfHostUnitValue,
  qualifyNfRecordForHost,
  type InvocationFrameCarrier,
  type QualifiedSharedNfExecution,
  type NfHostUnitStore,
  type SharedHostBindingRegistry,
} from "@karst/nf-interpreter";
import { linkedCallbackRefusal } from "@karst/nf-interpreter/instance";
import {
  authoredThrowDisplay,
  INTERPRETER_ABI,
  InterpError,
  mintCallableHandleDiagnostic,
  mintInterpreterHostAbort,
  RELAXED_AMBIENT_TABLES,
  runtimeErrorOrigin,
  type ExternalExportSlot,
  type InvocationFrame,
  type RelaxedJsxHost,
} from "@karst/nf-interpreter/evaluator";
import {
  decodeNfRecordV1,
  decodeNfUnitV1,
  nfUnitDiagnostic,
  serverRoutePathOf,
  type DecodedNfUnitV1,
  type NfRecordEntryV1,
  type NfRecordV1,
} from "@karst/nf-core";
import { isReleaseImageId, type NfRecordId, type ReleaseImageId } from "@karst/atlas";
import { routerActionJournal } from "@karst/client-runtime/router-action-registry";

import { CANCELLED_AT_DEADLINE } from "./module-executor-contract.js";
import { programCallbackOutsideInvocation } from "./program-server-diagnostics.js";
import { servedDescriptorFor } from "./program-server-instance.js";
import { INTERP_FAULT } from "./serve-helpers.js";
import { serverModuleOutputPathOf } from "./server-module-artifact-digest.js";
import { installServerInterpreterHostRegistry } from "./shared-server-bindings.js";
import {
  createServerInterpreterInstance,
  invocationDeadlineAbort,
  type ServerInstancePolicy,
  type ServerInstancePreparedUpdate,
  type ServerInstanceUpdateRefusal,
  type ServerRetainedFrame,
} from "./shared-server-instance.js";

// Program server activation shares this bundle, so one Worker holds one
// interpreter copy for its application interpreted instance and its program instances.
export {
  activateProgramServer,
  isProgramHostRefusal,
  programFaultActivationOf,
  programPromiseActivationOf,
  programWorkerDispatchRefusal,
} from "./program-server-instance.js";
/**
 * The code and fault of an error this bundle's interpreter copy raised: an `InterpError`, or a
 * realm error whose origin holds the code. The Worker attaches both to the wire error, since the
 * host cannot recognize either once it crosses.
 */
export function interpreterFaultOf(
  error: unknown,
): { readonly code: string; readonly fault: "user" | "system" } | undefined {
  const code =
    runtimeErrorOrigin(error)?.code ?? (error instanceof InterpError ? error.code : null);
  return code === null ? undefined : { code, fault: INTERP_FAULT[code] ?? "system" };
}

/**
 * Read every host row of the server ambient tables from this Worker's global object, keeping
 * nothing. A spare Worker calls it before its take: Node defines some of these globals (`fetch`,
 * `Headers`) as lazy properties that load their builtin (undici) on first read, so the activation's
 * own read (`readRelaxedAmbientHostValues`) finds them loaded.
 */
export function warmServerAmbientGlobals(): void {
  const realm = globalThis as Record<string, unknown>;
  for (const tables of Object.values(RELAXED_AMBIENT_TABLES)) {
    for (const row of tables.server.rows) {
      if (row.source !== "host") continue;
      try {
        void realm[row.name];
      } catch {
        // The activation's own read reports a getter that throws.
      }
    }
  }
}

export type NfTargetReason =
  | "partition-missing"
  | "export-missing"
  | "export-not-callable"
  | "call-abi-mismatch";

export interface NfWorkerInvokeInput {
  readonly id: string;
  readonly args: readonly unknown[];
  readonly requestId: number;
  readonly hostRequestId?: string;
  readonly nowMs: number;
  readonly cancelFlag?: SharedArrayBuffer;
  /**
   * Rejects (KST_SERVER_DEADLINE_EXCEEDED) when the parent's semantic deadline abandons the
   * invocation. A Promise result races it, and the instance drains the frame,
   * so an await that never settles cannot hold the request until the watchdog
   * retires the Worker. Must carry its own rejection handler.
   */
  readonly abandoned?: Promise<never>;
  /** Keep the invocation's frame for its HTTP response body. */
  readonly retainFrame?: boolean;
}

/** Exact semantic usage charged by one interpreted invocation. */
export interface NfInvocationMeters {
  readonly fuelUsed: number;
  readonly allocUnits: number;
}

/** Worker result kept distinct from an authored return value. */
export interface NfInvocationResult {
  readonly value: unknown;
  readonly meters: NfInvocationMeters;
  /** With `retainFrame`: the returned invocation's frame, open until released. */
  readonly streamFrame?: ServerRetainedFrame;
}

/** The install request the host child posts (`interpreted-install`). */
export interface ApplicationInstallRequest {
  readonly recordId: string;
  /** The record value as the issuer encoded it; structure is checked here. */
  readonly record: unknown;
  /**
   * Each roster unit's value, in roster order; each is decoded here, once. In an update, null for a
   * unit the running record already holds: its decoded value is reused.
   */
  readonly units: readonly unknown[];
}

/** The answer to an update-mode install: the candidate is prepared, or why it cannot apply in place. */
export type ApplicationUpdatePreparation =
  | { readonly inPlace: true; readonly routeIds: readonly string[] }
  | { readonly inPlace: false; readonly reason: string; readonly detail: string };

/** The answer to `interpreted-apply`: the committed record, or why nothing was applied. */
export type ApplicationUpdateOutcome =
  | { readonly committed: true; readonly answer: ApplicationInstallAnswer }
  | { readonly committed: false; readonly reason: string; readonly detail: string };

/** A provisional apply: the target runs until it commits or aborts, or why nothing was applied. */
export type ApplicationProvisionalOutcome =
  | { readonly applied: true; readonly answer: ApplicationInstallAnswer }
  | { readonly applied: false; readonly reason: string; readonly detail: string };

/** An abort: the record applied before runs again, or why the target still runs. */
export type ApplicationAbortOutcome =
  | { readonly aborted: true; readonly answer: ApplicationInstallAnswer }
  | { readonly aborted: false; readonly reason: string; readonly detail: string };

/**
 * The answer to `environment-apply` ({@link applyServerEnvironment}). `applied`: every instance
 * whose rows changed runs on the new rows. Otherwise nothing changed: an instance refused (the
 * updater's `reason`; `detail` only for a refusal at preparation, which names declarations), or a
 * re-evaluated initializer threw or missed the deadline (`failed`). Neither carries a thrown
 * message or a run-time value: an initializer's message may hold a value it read from the
 * environment.
 */
export type ServerEnvironmentOutcome =
  | { readonly applied: true }
  | { readonly applied: false; readonly reason: string; readonly detail?: string }
  | {
      readonly applied: false;
      readonly failed: "initialization-threw" | "deadline-exceeded";
    };

/** One instance's part of an environment apply: prepared, refused, or undefined when no row changed. */
type ServerEnvironmentPart = ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal | undefined;

/**
 * Apply a changed Worker environment to the application instance and every live program instance,
 * all or none. The caller has replaced the realm's environment, holds new calls and waited for
 * tails; this runs synchronously. Each instance prepares its update with unchanged code
 * (`prepareEnvironmentUpdate`); a refusal discards every preparation. Then, under one deadline
 * handshake, each applies in turn: the first refusal or failure aborts the instances already
 * applied and discards the rest, so every instance runs its previous rows and state. Only when all
 * applied does each commit.
 */
export function applyServerEnvironment(input: {
  readonly instances: Iterable<{ prepareEnvironment(): ServerEnvironmentPart }>;
  /** The application record's activation deadline, which the parent arms. */
  readonly deadlineMs: number;
  readonly control: ApplicationInstallControl;
  readonly version: string;
}): ServerEnvironmentOutcome {
  const prepared: ServerInstancePreparedUpdate[] = [];
  for (const instance of input.instances) {
    const part = instance.prepareEnvironment();
    if (part === undefined) continue;
    if (part.kind === "prepared") {
      prepared.push(part);
      continue;
    }
    for (const earlier of prepared) earlier.discard();
    return Object.freeze({ applied: false, reason: part.reason, detail: part.detail });
  }
  if (prepared.length === 0) return Object.freeze({ applied: true });
  if (!input.control.beginActivation(input.deadlineMs)) {
    for (const part of prepared) part.discard();
    activationUnavailable(
      input.version,
      "the parent refused the environment update deadline handshake",
    );
  }
  for (const [index, part] of prepared.entries()) {
    const outcome = part.apply({
      requestId: `environment:${index}`,
      cancelled: input.control.cancelled,
    });
    if (outcome.kind === "applied") continue;
    // This instance reverted itself. Those applied before it abort; those after never ran.
    for (const applied of prepared.slice(0, index).reverse()) {
      if (applied.abort().kind !== "aborted")
        activationUnavailable(input.version, "an applied environment update did not abort");
    }
    for (const later of prepared.slice(index + 1)) later.discard();
    return Object.freeze(
      outcome.kind === "refused"
        ? { applied: false, reason: outcome.reason }
        : { applied: false, failed: outcome.reason },
    );
  }
  for (const part of prepared) part.commit();
  return Object.freeze({ applied: true });
}

/** The install answer: the generation-level interpreted state the parent keeps. */
export interface ApplicationInstallAnswer {
  readonly recordId: string;
  readonly interpreterInstanceId: string;
  /** Route handler ids (`nf:decl:…`) this record dispatches. */
  readonly routeIds: readonly string[];
  /** Entry ids by route handler id. */
  readonly entryIds: readonly string[];
  readonly currentUserRouteIds: readonly string[];
  /** Declaring module and export of each native query whose source is an entry of this record. */
  readonly queryProducers: readonly Readonly<{
    readonly modulePath: string;
    readonly exportName: string;
  }>[];
  readonly invocationDeadlineMs: number;
}

export interface ApplicationInterpretedRuntime {
  /** The running instance's generation-level state; an in-place update replaces it. */
  answer(): ApplicationInstallAnswer;
  has(id: string): boolean;
  invoke(input: NfWorkerInvokeInput): Promise<NfInvocationResult>;
  /** Whether the running record has the entry `entryId` (an HTTP entry: no route row names it). */
  hasEntry(entryId: string): boolean;
  /**
   * Invoke the running record's entry `input.id` directly, with `input.args` crossing live (an
   * HTTP entry's request event). No route row is involved.
   */
  invokeEntry(input: NfWorkerInvokeInput): Promise<NfInvocationResult>;
  /**
   * Decode, qualify and compose a target record against this Worker's actual values and prepare
   * its in-place update on the live instance. Nothing runs; calls keep
   * running the current record. A qualification refusal throws its own code and keeps nothing.
   * Refuses (KST_SERVER_MODULE_UNAVAILABLE) while a target is prepared or applied provisionally.
   */
  prepareUpdate(
    request: ApplicationInstallRequest,
    control: ApplicationInstallControl,
  ): Promise<ApplicationUpdatePreparation>;
  /**
   * Apply the prepared target on an update frame and commit it (the parent held new calls and
   * drained running ones). A throw or missed deadline reverts in place and raises KST_SERVER_MODULE_INIT_FAILED; the
   * instance keeps the current record and its state.
   */
  applyUpdate(recordId: string, control: ApplicationInstallControl): ApplicationUpdateOutcome;
  /**
   * `applyUpdate` without the commit: calls, routes, entries and the answer are the target's
   * until `commitProvisional` keeps it or `abortProvisional` restores the record applied over.
   */
  applyProvisional(
    recordId: string,
    control: ApplicationInstallControl,
  ): ApplicationProvisionalOutcome;
  /** Commit the provisionally applied `recordId`. */
  commitProvisional(recordId: string): ApplicationInstallAnswer;
  /**
   * Abort the provisionally applied `recordId`: the instance and the record are as before the
   * apply (the shared instance's `abort`). Refuses `invocation-in-flight`, still applied, while a
   * call or tail runs: the parent holds and drains them first.
   */
  abortProvisional(recordId: string): ApplicationAbortOutcome;
  /** Drop the prepared target, if any. */
  discardUpdate(recordId: string): void;
  /**
   * This instance's part of an environment apply ({@link applyServerEnvironment}): its update
   * with unchanged code against the Worker's environment and name list as they are now; undefined
   * when none of its rows changed. Refuses (KST_SERVER_MODULE_UNAVAILABLE) while a target is prepared or applied.
   */
  prepareEnvironment(): ServerEnvironmentPart;
  /**
   * Resolves once no invocation's floating work (its tail) still runs; each ends by its
   * invocation deadline. An in-place update and disposal wait on it, so neither cuts a tail.
   */
  tailsEnded(): Promise<void>;
  dispose(): void;
}

/**
 * The Worker's loader state for the application interpreter instance. `version`, `releaseImageId` and
 * `descriptorDirectory` are the Worker's current execution revision, read on each use: the instance
 * keeps this host for its in-place updates.
 */
export interface ApplicationWorkerHost {
  readonly moduleRoot: string;
  readonly version: string;
  readonly releaseImageId: string;
  /** The current revision's served descriptor directory, relative to `moduleRoot`. */
  readonly descriptorDirectory: string;
  /**
   * A re-imported revision's frozen module table snapshot (served path -> file URL): its
   * descriptor is verified through it. `importModule` resolves through the live module table.
   */
  readonly modules?: ReadonlyMap<string, string>;
  readonly loaderEnvironmentAbi: string;
  readonly namespaces: Map<string, Record<string, unknown>>;
  readonly importModule: (path: string) => Promise<Record<string, unknown>>;
  readonly frameCarrier: InvocationFrameCarrier;
  /** The carrier has no async context (browser-explicit executor): frames travel explicitly. */
  readonly explicitFrames?: boolean;
  /**
   * The project environment file's names: the only variables relaxed `process.env` holds. Read at
   * instantiation and at each environment update: an environment apply replaces the list.
   */
  readonly environmentNames: readonly string[];
  /**
   * The Worker's commit boundary around a server function call (`interpretedCommitBoundary`):
   * `run` runs the call synchronously, on `frame` when the boundary derived one.
   */
  readonly serverCommitBoundary?: (
    commit: "autocommit" | "transaction",
    run: (frame?: InvocationFrame) => unknown,
  ) => unknown;
}

/** Bounded display string of a thrown value; never invokes authored accessors or coercions. */
function thrownDisplay(value: unknown): string {
  let text: string;
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    text = typeof value === "symbol" ? value.toString() : String(value);
  } else if (types.isNativeError(value)) {
    const own = (key: string): string => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined &&
        "value" in descriptor &&
        typeof descriptor.value === "string"
        ? descriptor.value
        : "";
    };
    const name = own("name") || "Error";
    const message = own("message");
    text = message.length > 0 ? `${name}: ${message}` : name;
  } else {
    text = Array.isArray(value) ? "[array]" : "[object]";
  }
  return text.slice(0, 4096);
}

/**
 * The interpreted entry boundary (the strict invoke's UncaughtThrow). A value a relaxed `throw`
 * statement marked is the user fault KST_UNCAUGHT_THROW with its display string, taken at the throw. Any other
 * value leaves unchanged for the Worker to report: a coded failure, an interpreter-raised error and a
 * response value keep their own handling, a compiled module's marked throw is still KST_UNCAUGHT_THROW, and
 * anything else is a system fault whose text stays here.
 */
export function entryBoundaryFailure(error: unknown): unknown {
  const thrown = authoredThrowDisplay(error);
  if (thrown === undefined) return error;
  const meters = Object.getOwnPropertyDescriptor(error, "linkedMeters")?.value as
    | NfInvocationMeters
    | undefined;
  return Object.assign(new Error(`KST_UNCAUGHT_THROW: ${thrown}`), {
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
    thrown,
    repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    ...(meters === undefined ? {} : { linkedMeters: meters }),
  });
}

/**
 * Fuel exhaustion (KST_FUEL_EXHAUSTED) out of an application entry answers the typed repair naming the
 * entry's module and export, and the `"use esm"` alternative. Any other error leaves unchanged.
 */
function entryFuelExhausted(error: unknown, entry: NfRecordEntryV1 | undefined): unknown {
  if (
    !(error instanceof InterpError) ||
    error.code !== "KST_FUEL_EXHAUSTED" ||
    error.fuelUsed === undefined ||
    entry === undefined
  )
    return error;
  const { code, fault, message, repair } = serverFuelExhaustedDiagnostic(
    entry.modulePath,
    entry.exportName,
    error.fuelUsed,
  );
  const meters = Object.getOwnPropertyDescriptor(error, "linkedMeters")?.value as
    | NfInvocationMeters
    | undefined;
  return Object.assign(new Error(message), {
    code,
    fault,
    repair,
    ...(meters === undefined ? {} : { linkedMeters: meters }),
  });
}

export interface ApplicationInstallControl {
  /** Arms the activation deadline with the parent before any module import; false when refused. */
  readonly beginActivation: (deadlineMs: number) => boolean;
  readonly cancelled: () => boolean;
}

function throwCoded(error: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly reason?: string;
  readonly repair?: unknown;
}): never {
  throw Object.assign(new Error(error.message), {
    name: error.code === "KST_WORKER_TARGET_UNAVAILABLE" ? "NfTargetError" : "Error",
    ...error,
  });
}

function targetError(
  version: string,
  reason: NfTargetReason,
  detail: string,
  fields: { readonly module?: string; readonly export?: string } = {},
): never {
  throwCoded({
    code: "KST_WORKER_TARGET_UNAVAILABLE",
    fault: "system",
    message: `KST_WORKER_TARGET_UNAVAILABLE: ${detail}`,
    reason,
    repair: { id: "republish-version", params: { version, reason, ...fields } },
  });
}

function firstDiagnostic(version: string, diagnostics: readonly unknown[]): never {
  const diagnostic = diagnostics[0] as
    | {
        readonly code: string;
        readonly reason?: string;
        readonly fault?: string;
        readonly repair?: unknown;
      }
    | undefined;
  // Every refusing step names at least one diagnostic; an empty list is a host invariant failure.
  if (diagnostic === undefined)
    activationUnavailable(version, "interpreted server install refused without a diagnostic");
  throwCoded({
    code: diagnostic.code,
    fault:
      diagnostic.fault === "user" || diagnostic.fault === "system" ? diagnostic.fault : "system",
    message: `${diagnostic.code}: interpreted server install ${diagnostic.reason ?? "refused"}`,
    ...(diagnostic.reason === undefined ? {} : { reason: diagnostic.reason }),
    repair: diagnostic.repair,
  });
}

function activationUnavailable(version: string, detail: string): never {
  throwCoded({
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    message: `KST_SERVER_MODULE_UNAVAILABLE: ${detail}`,
    repair: { id: "republish-version", params: { version, reason: "activation-failed" } },
  });
}

const APPLICATION_JSX: RelaxedJsxHost = Object.freeze({
  element(): never {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "server interpretation cannot render JSX",
    );
  },
  component(): never {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "server interpretation cannot render JSX",
    );
  },
  fragment(): never {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "server interpretation cannot render JSX",
    );
  },
});

/** KST_CALLABLE_OUTSIDE_INVOCATION: an application callable or continuation ran outside its invocation. */
function outsideInvocation(reason: "no-invocation" | "drained-invocation"): Error {
  const { code, fault, repair } = programCallbackOutsideInvocation(reason);
  return mintInterpreterHostAbort({
    code,
    fault,
    repair,
    detail:
      reason === "drained-invocation"
        ? "an interpreted callable ran after its invocation ended"
        : "an interpreted callable ran outside any invocation",
  });
}

/**
 * The application instance's refusals on the shared instance: a callback outside its own invocation is
 * a linked callback fault (`linkedCallbackRefusal`), attributed to the request that exposed it.
 */
const APPLICATION_POLICY: ServerInstancePolicy = {
  initializationRequestId: (instanceId: string) => `${instanceId}:initialize`,
  checksCancellation: true,
  jsx: APPLICATION_JSX,
  refuse(kind, context) {
    const error =
      kind === "retired"
        ? mintCallableHandleDiagnostic("retired-instance")
        : kind === "cancelled"
          ? new InterpError(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "linked callback invocation cancelled",
            )
          : kind === "cancel-check-failed"
            ? new InterpError(
                "KST_INTERPRETER_EVALUATION_INVALID",
                "linked callback cancellation check failed",
              )
            : kind === "drained"
              ? outsideInvocation("drained-invocation")
              : kind === "no-frame"
                ? outsideInvocation("no-invocation")
                : kind === "deadline"
                  ? invocationDeadlineAbort()
                  : mintCallableHandleDiagnostic("foreign-instance");
    return linkedCallbackRefusal(
      error,
      context.instanceId,
      context.frame?.instanceId === context.instanceId
        ? context.frame.requestId
        : context.originRequestId,
    );
  },
  abandoned: () => mintCallableHandleDiagnostic("retired-instance"),
  invocationFailed(error, meters) {
    if (error !== null && typeof error === "object") {
      try {
        Object.assign(error, { linkedMeters: meters });
      } catch {
        /* Preserve the authored throw. */
      }
    }
  },
};

/** Explicit frames: the frame each Promise the application instance created or received was on. */
const promiseFrames = new WeakMap<Promise<unknown>, InvocationFrame>();

/**
 * Explicit frames: the frame a floating rejection's Promise was created or received on. The
 * Worker's synchronous request store is empty when the rejection is reported, so the Worker reads
 * the request from the token it recorded for this frame.
 */
export function floatingFrameOf(promise: unknown): InvocationFrame | undefined {
  return promise instanceof Promise ? promiseFrames.get(promise) : undefined;
}

/** With explicit frames the instance also records each Promise's frame (`floatingFrameOf`). */
const EXPLICIT_APPLICATION_POLICY: ServerInstancePolicy = {
  ...APPLICATION_POLICY,
  ownPromise(promise, frame) {
    if (frame !== undefined) promiseFrames.set(promise, frame);
  },
};

function slotKey(modulePath: string, localName: string): string {
  return JSON.stringify([modulePath, localName]);
}

function ownField(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

/** A thrown value that names a Karst or host defect: it keeps its own code, never KST_SERVER_MODULE_INIT_FAILED. */
function systemFault(error: unknown): boolean {
  return interpreterFaultOf(error)?.fault === "system" || ownField(error, "fault") === "system";
}

/**
 * KST_SERVER_MODULE_INIT_FAILED: initializing the application interpreter instance's modules threw, or an update missed
 * its deadline. An in-place update reverted, and the predecessor keeps serving with its state; a
 * fresh start installed nothing. A system-fault throw crosses unchanged instead.
 */
function initializationFailed(
  reason: "initialization-threw" | "deadline-exceeded",
  recordId: string,
  cause: unknown,
  fresh = false,
): never {
  if (reason === "initialization-threw" && systemFault(cause)) throw cause;
  const causeCode = runtimeErrorOrigin(cause)?.code ?? ownField(cause, "code");
  throwCoded({
    code: "KST_SERVER_MODULE_INIT_FAILED",
    fault: "user",
    reason,
    message: fresh
      ? `KST_SERVER_MODULE_INIT_FAILED: interpreted server start of ${recordId} failed while initializing: ${thrownDisplay(cause)}`
      : reason === "deadline-exceeded"
        ? `KST_SERVER_MODULE_INIT_FAILED: interpreted server update to ${recordId} exceeded its activation deadline; the running instance keeps serving`
        : `KST_SERVER_MODULE_INIT_FAILED: interpreted server update to ${recordId} failed while initializing: ${thrownDisplay(cause)}`,
    repair: {
      id: "fix-server-initializer",
      // An uncoded throw has no `causeCode`: a repair's params are strings only.
      params: { reason, recordId, ...(typeof causeCode === "string" ? { causeCode } : {}) },
    },
  });
}

/**
 * A fresh instance's construction, which runs every module's initialization. A throw from that
 * code, such as load-time work past the activation fuel (KST_FUEL_EXHAUSTED), is the author's: KST_SERVER_MODULE_INIT_FAILED as
 * for an update. A throw after the deadline crosses unchanged: the host reports the deadline.
 */
function initializing<T>(recordId: string, control: ApplicationInstallControl, start: () => T): T {
  try {
    return start();
  } catch (error) {
    if (control.cancelled()) throw error;
    return initializationFailed("initialization-threw", recordId, error, true);
  }
}

/** One decoded, qualified and composed application record, ready to instantiate or update to. */
interface PreparedApplicationServer {
  readonly recordId: string;
  readonly record: NfRecordV1;
  /** The record's entry ids: route rows and HTTP entries dispatch only to these. */
  readonly entryIds: ReadonlySet<string>;
  readonly execution: QualifiedSharedNfExecution;
  readonly hostRegistry: SharedHostBindingRegistry;
  /**
   * This Worker's units by unit id: each one's decoded form, dispatch rows and host facts. An update
   * of this generation reuses a held unit's, its facts while the record rows they read are unchanged.
   */
  readonly hostUnits: NfHostUnitStore<WorkerUnit>;
  readonly externals: ReadonlyMap<string, () => unknown>;
  /** Dispatch keys and request authority from the units' server rows. */
  readonly entryByRoute: ReadonlyMap<string, string>;
  readonly currentUserRouteIds: readonly string[];
  readonly queryProducers: ApplicationInstallAnswer["queryProducers"];
}

/** What the Worker keeps with a unit id: the decoded unit and the dispatch rows its server rows give. */
interface WorkerUnit {
  readonly decoded: DecodedNfUnitV1;
  /** Each route's handler id and entry id, and whether the route imports `me` itself. */
  readonly routes: readonly {
    readonly id: string;
    readonly entryId: string;
    readonly path: string;
    readonly me: boolean;
  }[];
  readonly queries: ApplicationInstallAnswer["queryProducers"];
  /** The modules whose cells the unit binds. */
  readonly dependencies: readonly string[];
  /** The unit imports `currentUser` from `karst/auth`. */
  readonly readsCurrentUser: boolean;
}

/** One decoded unit's dispatch rows; a route whose path is not its entry's refuses. */
function workerUnitOf(version: string, decoded: DecodedNfUnitV1): WorkerUnit {
  const { unit } = decoded;
  const routes = (unit.server?.routes ?? []).map((route) => {
    // The entry id is the callable id; the route path is its URL form.
    if (route.path !== serverRoutePathOf(route.handler.entryId)) {
      activationUnavailable(
        version,
        `interpreted route ${route.path} is not the route path of entry ${route.handler.entryId}`,
      );
    }
    return Object.freeze({
      id: route.handler.id,
      entryId: route.handler.entryId,
      path: route.path,
      // A route reaching `karst/auth` through a served ESM helper carries the exact `me` import.
      me:
        route.capabilityImports?.some(
          (binding) => binding.path.length === 1 && binding.path[0] === "me",
        ) === true,
    });
  });
  return Object.freeze({
    decoded,
    routes: Object.freeze(routes),
    queries: Object.freeze(
      (unit.server?.queries ?? []).map((query) =>
        Object.freeze({ modulePath: query.modulePath, exportName: query.exportName }),
      ),
    ),
    dependencies: Object.freeze(
      unit.bindings.flatMap((binding) =>
        binding.kind === "internal-cell" ? [binding.to.modulePath] : [],
      ),
    ),
    readsCurrentUser: unit.environment.some(
      (row) => row.specifier === "karst/auth" && row.importedName === "currentUser",
    ),
  });
}

/** Install one interpreted application server record into this Worker. */
export function installApplicationInterpreted(
  host: ApplicationWorkerHost,
  request: ApplicationInstallRequest,
  control: ApplicationInstallControl,
): Promise<ApplicationInterpretedRuntime> {
  return workTimedAsync("server-host.interpreted-install", () =>
    installUntimed(host, request, control),
  );
}

/**
 * Decode, admit, qualify and compose one record. `running` (an update of this generation): its unit
 * store serves the units the request sends as null and each held unit's dispatch rows and facts,
 * and its registry and composition are reused, so only units the store does not hold are decoded,
 * walked for rows and qualified.
 */
async function prepareApplicationServer(
  host: ApplicationWorkerHost,
  request: ApplicationInstallRequest,
  running: PreparedApplicationServer | undefined,
  control: ApplicationInstallControl,
): Promise<PreparedApplicationServer> {
  const hostUnits = running?.hostUnits ?? createNfHostUnitStore<WorkerUnit>();
  if (!isReleaseImageId(host.releaseImageId))
    activationUnavailable(host.version, "interpreted Worker image key is not a ReleaseImageId");
  const record: NfRecordV1 = decodeNfRecordV1(request.record as object, {
    verify: "issuer",
  });
  if (record.projection !== "server" || record.units.length !== request.units.length) {
    activationUnavailable(host.version, "interpreted server record does not match its units");
  }
  if (record.profile.relaxed.interpreterAbi !== INTERPRETER_ABI) {
    firstDiagnostic(host.version, [
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        reason: "profile-descriptor-mismatch",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "profile-descriptor-mismatch" },
        },
      },
    ]);
  }
  workCount("server-host.interpreted-install.units", record.units.length);
  // One decode per unit: structure and module NF. A unit the store holds is reused.
  const units = new Map<string, DecodedNfUnitV1>();
  const workerUnits: WorkerUnit[] = [];
  let reused = 0;
  record.units.forEach(({ path, unitId }, index) => {
    const value = request.units[index];
    let held = nfHostUnitValue(hostUnits, unitId);
    if (value === null) {
      if (held === undefined)
        activationUnavailable(
          host.version,
          `interpreted unit ${unitId} at ${path} is neither carried nor held`,
        );
      reused += 1;
    } else {
      held = workerUnitOf(host.version, decodeNfUnitV1(value as object, { verify: "issuer" }));
      keepNfHostUnitValue(hostUnits, unitId, held);
    }
    if (held.decoded.unit.path !== path)
      activationUnavailable(
        host.version,
        `interpreted unit ${index} is not the record's unit at ${path}`,
      );
    units.set(path, held.decoded);
    workerUnits.push(held);
  });
  workCount("server-host.interpreted-install.units-reused", reused);
  const admitted = admitNfRecordView({
    record,
    id: request.recordId as NfRecordId,
    units,
  });
  // A record and units that do not form one view are units that contradict their record.
  if (!admitted.ok) firstDiagnostic(host.version, [nfUnitDiagnostic("malformed", "units")]);
  const view = admittedNfClaimOwnerV1(admitted.record)!.view;

  // No authored ESM has evaluated for this record yet. Arm the committed activation bound
  // before importing exact external or bridge modules or constructing the instance.
  if (!control.beginActivation(record.profile.relaxed.activationResources.deadlineMs)) {
    activationUnavailable(
      host.version,
      "the parent refused the interpreted activation deadline handshake",
    );
  }
  const served = await servedDescriptorFor({
    ...host,
    releaseImageId: host.releaseImageId as ReleaseImageId,
  });

  // External targets: every external slot names an own export of a served ESM module.
  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const externals = new Map<string, () => unknown>();
  for (const { unit } of units.values()) {
    for (const binding of unit.bindings) {
      if (binding.kind !== "external-export") continue;
      const row = targets.get(binding.slot);
      if (row === undefined || row.target.kind !== "same-image") {
        targetError(
          host.version,
          "partition-missing",
          "interpreted external slot has no same-image ESM target",
          {
            module: unit.path,
            export: binding.local,
          },
        );
      }
      if (row.callAbi !== "linked-call/1" && row.callAbi !== "live-value/1") {
        targetError(
          host.version,
          "call-abi-mismatch",
          "interpreted external slot call ABI is not admitted",
          {
            module: row.targetModulePath,
            export: row.exportName,
          },
        );
      }
      const modulePath = serverModuleOutputPathOf(row.targetModulePath);
      if (!Object.hasOwn(served.serverModules, modulePath)) {
        targetError(
          host.version,
          "partition-missing",
          `ESM partition module is absent: ${modulePath}`,
          {
            module: modulePath,
            export: row.exportName,
          },
        );
      }
      let namespace = host.namespaces.get(modulePath);
      if (namespace === undefined) {
        namespace = await host.importModule(modulePath);
        host.namespaces.set(modulePath, namespace);
      }
      if (!Object.hasOwn(namespace, row.exportName)) {
        targetError(
          host.version,
          "export-missing",
          `interpreted ESM export is absent: ${modulePath}#${row.exportName}`,
          {
            module: modulePath,
            export: row.exportName,
          },
        );
      }
      if (row.callAbi === "linked-call/1" && typeof namespace[row.exportName] !== "function") {
        targetError(
          host.version,
          "export-not-callable",
          `interpreted ESM export is not callable: ${modulePath}#${row.exportName}`,
          {
            module: modulePath,
            export: row.exportName,
          },
        );
      }
      const exports = namespace;
      externals.set(slotKey(unit.path, binding.local), () => exports[row.exportName]);
    }
  }

  // Host bindings against this Worker's served bridges and their actual exports.
  const hostRegistry = await installServerInterpreterHostRegistry({
    profile: {
      modules: [...units.values()].map(({ unit }) => ({
        modulePath: unit.path,
        profile: unit.profile,
      })),
      hostBindings: record.hostBindings,
      callGrants: record.callGrants,
    },
    partition: view.partition,
    sources: served.serverModules,
    libraryIdOf: served.libraryIdOf,
    namespaces: host.namespaces,
    importModule: host.importModule,
    ...(running === undefined ? {} : { previous: running.hostRegistry }),
  });
  const composed = qualifyNfRecordForHost({
    store: hostUnits,
    admitted: admitted.record,
    record,
    units,
    hostRegistry,
    ...(running === undefined ? {} : { previous: running.execution }),
  });
  if (!composed.ok) firstDiagnostic(host.version, composed.diagnostics);
  if (control.cancelled())
    activationUnavailable(
      host.version,
      `interpreted activation exceeded deadlineMs=${record.profile.relaxed.activationResources.deadlineMs}`,
    );

  // Dispatch keys and request authority from the units' dispatch rows.
  const entryIds = new Set(record.entries.map((entry) => entry.entryId));
  // The modules that reach a `karst/auth` reader through other modules' cells.
  const dependents = new Map<string, string[]>();
  const reaching = new Set<string>();
  for (const unit of workerUnits) {
    const path = unit.decoded.unit.path;
    if (unit.readsCurrentUser) reaching.add(path);
    for (const target of unit.dependencies) {
      const list = dependents.get(target);
      if (list === undefined) dependents.set(target, [path]);
      else list.push(path);
    }
  }
  const queue = [...reaching];
  for (let path = queue.pop(); path !== undefined; path = queue.pop())
    for (const dependent of dependents.get(path) ?? [])
      if (!reaching.has(dependent)) {
        reaching.add(dependent);
        queue.push(dependent);
      }
  const entryByRoute = new Map<string, string>();
  const currentUserRouteIds: string[] = [];
  const queryProducers: ApplicationInstallAnswer["queryProducers"][number][] = [];
  for (const unit of workerUnits) {
    for (const route of unit.routes) {
      if (entryByRoute.has(route.id) || !entryIds.has(route.entryId)) {
        activationUnavailable(
          host.version,
          `interpreted route ${route.path} is duplicated or names no entry`,
        );
      }
      entryByRoute.set(route.id, route.entryId);
      if (route.me || reaching.has(unit.decoded.unit.path)) currentUserRouteIds.push(route.id);
    }
    for (const query of unit.queries) queryProducers.push(query);
  }
  return Object.freeze({
    recordId: request.recordId,
    record,
    entryIds,
    execution: composed.execution,
    hostRegistry,
    hostUnits,
    externals,
    entryByRoute,
    currentUserRouteIds: Object.freeze(currentUserRouteIds),
    queryProducers: Object.freeze(queryProducers),
  });
}

async function installUntimed(
  host: ApplicationWorkerHost,
  request: ApplicationInstallRequest,
  control: ApplicationInstallControl,
): Promise<ApplicationInterpretedRuntime> {
  let running = await prepareApplicationServer(host, request, undefined, control);
  const instance = initializing(running.recordId, control, () =>
    createServerInterpreterInstance({
      execution: running.execution,
      hostRegistry: running.hostRegistry,
      profile: running.record.profile.relaxed,
      carrier: host.frameCarrier,
      explicitFrames: host.explicitFrames === true,
      environmentNames: host.environmentNames,
      // External slots resolve through the running record's rows; an update's re-evaluation
      // resolves through the target's, and a revert restores the running ones.
      resolveExternal: (slot: ExternalExportSlot) => {
        const read = running.externals.get(slotKey(slot.from.modulePath, slot.from.localName));
        if (read === undefined) {
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `interpreted external slot has no admitted binding: ${slot.from.modulePath}#${slot.from.localName}`,
          );
        }
        return read();
      },
      cancelled: control.cancelled,
      // The server Router registers no action; a bridge that exports its registry is journaled.
      registrations: routerActionJournal(() => host.namespaces.values(), false),
      policy: host.explicitFrames === true ? EXPLICIT_APPLICATION_POLICY : APPLICATION_POLICY,
      // A function without a directive takes the running record's project default, read at each
      // call: an in-place update keeps existing closures, so the default cannot be fixed on them.
      ...(host.serverCommitBoundary === undefined
        ? {}
        : {
            serverCommitBoundary: (commit, run) =>
              host.serverCommitBoundary!(commit ?? running.record.commit ?? "transaction", run),
          }),
    }),
  );

  let disposed = false;
  let candidate:
    | {
        readonly program: PreparedApplicationServer;
        readonly prepared: ServerInstancePreparedUpdate;
      }
    | undefined;
  /** The candidate applied and neither committed nor aborted, and the record it was applied over. */
  let provisional:
    | {
        readonly program: PreparedApplicationServer;
        readonly prepared: ServerInstancePreparedUpdate;
        readonly previous: PreparedApplicationServer;
      }
    | undefined;
  const answerOf = (program: PreparedApplicationServer): ApplicationInstallAnswer =>
    Object.freeze({
      recordId: program.recordId,
      interpreterInstanceId: instance.instanceId,
      routeIds: Object.freeze([...program.entryByRoute.keys()]),
      entryIds: Object.freeze([...program.entryByRoute.values()]),
      currentUserRouteIds: program.currentUserRouteIds,
      queryProducers: program.queryProducers,
      invocationDeadlineMs: program.record.profile.relaxed.invocationResources.deadlineMs,
    });
  const dropCandidate = (): void => {
    candidate?.prepared.discard();
    candidate = undefined;
  };
  const notDisposed = (): void => {
    if (disposed) {
      throwCoded({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        message: "KST_SERVER_MODULE_UNAVAILABLE: interpreted instance is disposed",
        repair: { id: "republish-version", params: { version: host.version, reason: "disposing" } },
      });
    }
  };
  /**
   * Apply the prepared candidate `recordId`: on `applied` the target is `running` and the
   * candidate is `provisional`. A refusal leaves the running record; KST_SERVER_MODULE_INIT_FAILED throws.
   */
  const applyCandidate = (
    recordId: string,
    updateControl: ApplicationInstallControl,
  ): ApplicationProvisionalOutcome => {
    const target = candidate;
    if (target === undefined || target.program.recordId !== recordId) {
      activationUnavailable(host.version, `no interpreted update to ${recordId} is prepared`);
    }
    candidate = undefined;
    if (
      !updateControl.beginActivation(
        target.program.record.profile.relaxed.activationResources.deadlineMs,
      )
    ) {
      target.prepared.discard();
      activationUnavailable(
        host.version,
        "the parent refused the interpreted update deadline handshake",
      );
    }
    const previous = running;
    // External slots resolve through the target's rows while it re-evaluates.
    running = target.program;
    const outcome = target.prepared.apply({
      requestId: `${instance.instanceId}:update:${recordId}`,
      cancelled: updateControl.cancelled,
    });
    if (outcome.kind === "applied") {
      provisional = { ...target, previous };
      return Object.freeze({ applied: true, answer: answerOf(running) });
    }
    running = previous;
    if (outcome.kind === "refused")
      return Object.freeze({ applied: false, reason: outcome.reason, detail: outcome.detail });
    return initializationFailed(outcome.reason, recordId, outcome.cause);
  };
  /** The provisionally applied candidate `recordId`. */
  const provisionalOf = (recordId: string) => {
    const open = provisional;
    if (open === undefined || open.program.recordId !== recordId)
      activationUnavailable(host.version, `no interpreted update to ${recordId} is applied`);
    return open;
  };
  const notAdmitted = (what: string, id: string): never =>
    throwCoded({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: `KST_SERVER_MODULE_UNAVAILABLE: interpreted ${what} is not admitted: ${id}`,
      repair: {
        id: "republish-version",
        params: { version: host.version, reason: "route-not-loaded" },
      },
    });
  const invokeEntry = async (
    entryId: string,
    input: NfWorkerInvokeInput,
  ): Promise<NfInvocationResult> => {
    const cancelView =
      input.cancelFlag === undefined ? undefined : new Int32Array(input.cancelFlag);
    // An in-place update may replace `running` while this call runs; its failure names this record.
    const program = running;
    try {
      return await instance.invoke(entryId, input.args, {
        requestId: input.hostRequestId ?? `req:${input.requestId}`,
        nowMs: input.nowMs,
        cancelled: () => cancelView !== undefined && Atomics.load(cancelView, 0) !== 0,
        expired: () =>
          cancelView !== undefined && Atomics.load(cancelView, 0) === CANCELLED_AT_DEADLINE,
        ...(input.abandoned === undefined ? {} : { abandoned: input.abandoned }),
        ...(input.retainFrame === true ? { retainFrame: true } : {}),
      });
    } catch (error) {
      throw entryBoundaryFailure(
        entryFuelExhausted(
          error,
          program.record.entries.find((entry) => entry.entryId === entryId),
        ),
      );
    }
  };
  const runtime: ApplicationInterpretedRuntime = {
    answer: () => answerOf(running),
    has: (id: string): boolean => running.entryByRoute.has(id),
    hasEntry: (entryId: string): boolean => running.entryIds.has(entryId),
    async invokeEntry(input: NfWorkerInvokeInput): Promise<NfInvocationResult> {
      notDisposed();
      if (!running.entryIds.has(input.id)) notAdmitted("entry", input.id);
      return await invokeEntry(input.id, input);
    },
    async invoke(input: NfWorkerInvokeInput): Promise<NfInvocationResult> {
      notDisposed();
      const entryId = running.entryByRoute.get(input.id) ?? notAdmitted("route", input.id);
      return await invokeEntry(entryId, input);
    },
    async prepareUpdate(updateRequest, updateControl): Promise<ApplicationUpdatePreparation> {
      if (disposed || instance.retired)
        activationUnavailable(host.version, "interpreted instance is disposed");
      if (candidate !== undefined)
        activationUnavailable(host.version, "an interpreted update is already prepared");
      if (provisional !== undefined)
        activationUnavailable(
          host.version,
          `an interpreted update to ${provisional.program.recordId} is applied: commit or abort it first`,
        );
      const program = await workTimedAsync("server-host.interpreted-update-prepare", () =>
        prepareApplicationServer(host, updateRequest, running, updateControl),
      );
      const prepared = instance.prepareUpdate({
        execution: program.execution,
        profile: program.record.profile.relaxed,
      });
      if (prepared.kind === "refused")
        return Object.freeze({ inPlace: false, reason: prepared.reason, detail: prepared.detail });
      candidate = { program, prepared };
      return Object.freeze({
        inPlace: true,
        routeIds: Object.freeze([...program.entryByRoute.keys()]),
      });
    },
    applyUpdate(recordId, updateControl): ApplicationUpdateOutcome {
      const outcome = applyCandidate(recordId, updateControl);
      if (!outcome.applied)
        return Object.freeze({ committed: false, reason: outcome.reason, detail: outcome.detail });
      return Object.freeze({ committed: true, answer: runtime.commitProvisional(recordId) });
    },
    applyProvisional: applyCandidate,
    commitProvisional(recordId): ApplicationInstallAnswer {
      provisionalOf(recordId).prepared.commit();
      provisional = undefined;
      return answerOf(running);
    },
    abortProvisional(recordId): ApplicationAbortOutcome {
      const open = provisionalOf(recordId);
      const outcome = open.prepared.abort();
      if (outcome.kind === "refused")
        return Object.freeze({ aborted: false, reason: outcome.reason, detail: outcome.detail });
      provisional = undefined;
      running = open.previous;
      return Object.freeze({ aborted: true, answer: answerOf(running) });
    },
    discardUpdate(recordId: string): void {
      if (candidate?.program.recordId === recordId) dropCandidate();
    },
    prepareEnvironment(): ServerEnvironmentPart {
      if (candidate !== undefined || provisional !== undefined)
        activationUnavailable(
          host.version,
          "an interpreted update is prepared or applied: settle it before an environment update",
        );
      const prepared = instance.prepareEnvironmentUpdate(host.environmentNames);
      return prepared.kind === "unchanged" ? undefined : prepared;
    },
    tailsEnded: () => instance.tailsEnded(),
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dropCandidate();
      // Disposal retires the instance whole: an applied target needs no abort.
      provisional = undefined;
      instance.dispose();
    },
  };
  return Object.freeze(runtime);
}
