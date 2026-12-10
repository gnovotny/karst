/**
 * Worker-side program server activation.
 * Bundled into the Worker's interpreted
 * runtime (`nf-worker-runtime.ts` re-exports it), so the application
 * interpreted instance and every program instance of one Worker share one
 * interpreter, one live-reference brand and one instance factory
 * (`createServerInterpreterInstance`).
 *
 * One activation:
 *
 * 1. Spend its activation id in this Worker (the parent owner already recorded
 *    it; this is the Worker's own guard).
 * 2. `admitProgramServerMaterial` over the record and units the host child
 *    posted, against this Worker's exact namespaces and loader. It arms the
 *    per-activation deadline before any module import and qualifies the units
 *    against the actual installed host exports.
 * 3. Instantiate on the shared factory: fresh module cells, bindings and
 *    lifetime. Imported functions bind by identity, `live-value/1` rows
 *    read the owner's current export at every use.
 * 4. Return the activation only when initialization completed inside the
 *    deadline. A failure disposes the candidate's cells; the Worker's source
 *    image modules, their namespaces and every other activation are untouched.
 *
 * In-place update:
 * `update` admits and qualifies a target revision's record for the same
 * activation and profile, and the same source image or another image this
 * Worker serves (a rekey), against this Worker exactly as
 * activation does, then applies the interpreter's declaration diff to the
 * live instance through the shared factory's one update implementation:
 * unchanged declarations keep their cells and values, changed ones are
 * rebound or re-evaluated on an update frame under the activation budget. It
 * applies only while no invocation of the activation runs (the parent holds
 * new calls and drains running ones first), so every call runs exactly one
 * revision. A throw or missed deadline reverts every changed declaration in
 * place (KST_PROGRAM_SERVER_INIT_FAILED); the activation keeps running its revision and state. After
 * commit the entry table is the target's, and closures calls on the previous
 * revision created refuse KST_INTERPRETER_EVALUATION_INVALID `superseded-run`.
 *
 * Invocation reuses the Worker's frame carrier: one frame per host call,
 * active for the call and any Promise it returns, until that Promise settles
 * or the host abandons the invocation (its deadline, or disposal). An
 * interpreted closure that crosses to host code becomes one stable host
 * function per closure. It runs only on an active frame of its own instance;
 * after disposal it refuses with KST_CALLABLE_HANDLE_INVALID and holds no reference to retired
 * state. Every such refusal is tagged with its activation, so one raised
 * outside any host caller (a late timer or microtask) retires only that
 * activation ({@link programFaultActivationOf}), as does the unhandled
 * rejection of a Promise the program created or received
 * ({@link programPromiseActivationOf}).
 */
import { workObserved, workTimedAsync } from "@karst/crypto/work";
import { COLLECTION_OPERATION_NAMES } from "@karst/db";

import {
  InterpError,
  isCallableHandleDiagnostic,
  isInterpreterHostAbort,
  mintCallableHandleDiagnostic,
  mintInterpreterHostAbort,
  runtimeErrorOrigin,
  type ExternalExportSlot,
  type RelaxedJsxHost,
} from "@karst/nf-interpreter/evaluator";
import { encodeTransportTuple, encodeOperationResult } from "@karst/server-operation";
import type { InvocationFrameCarrier } from "@karst/nf-interpreter";
import type { ReleaseImageId } from "@karst/atlas";

import {
  admitProgramServerMaterial,
  pinnedSourceImageDescriptorOf,
  verifiedServedDescriptorOf,
  type AdmittedProgramServerMaterial,
  type ProgramServerInstallRequest,
  type PinnedSourceImageWorker,
  type VerifiedServedDescriptor,
} from "./program-server-admission.js";
import {
  programActivationUnavailable,
  programCallbackOutsideInvocation,
  programDispatchRefused,
  programInitializationFailed,
  programServerBindingDiagnostic,
  programServerUnsupported,
  programUpdateRefused,
  programValueNotJson,
  operationTransportPathOf,
  ProgramServerRuntimeError,
  type ProgramServerRuntimeDiagnostic,
  type ProgramServerUpdateRefusalReason,
} from "./program-server-diagnostics.js";
import { MeterAbort } from "./metering.js";
import type { ServerExecutionImageId } from "./selected-artifact-admission.js";
import {
  createServerInterpreterInstance,
  invocationDeadlineAbort,
  type ServerInstancePolicy,
  type ServerInstancePreparedUpdate,
  type ServerInstanceUpdateRefusal,
} from "./shared-server-instance.js";

/**
 * The Worker's own loader state, shared with application boot. `releaseImageId`, `version` and
 * `descriptorDirectory` are the Worker's current execution revision, read on each use: an
 * activation keeps this host for its later updates and rekeys.
 */
export interface ProgramServerWorkerHost {
  readonly moduleRoot: string;
  /** The current execution revision (boot is 0); absent on a host without re-import. */
  readonly revision?: number;
  readonly releaseImageId: ReleaseImageId;
  readonly version: string;
  /** The current revision's served descriptor directory, relative to `moduleRoot`. */
  readonly descriptorDirectory: string;
  /** A re-imported revision's frozen module table snapshot (served path -> file URL). */
  readonly modules?: ReadonlyMap<string, string>;
  /** The served module paths re-imported by revisions after `revision`. */
  readonly reloadedAfter?: (revision: number) => ReadonlySet<string>;
  readonly loaderEnvironmentAbi: string;
  readonly namespaces: Map<string, Record<string, unknown>>;
  readonly importModule: (path: string) => Promise<Record<string, unknown>>;
  readonly frameCarrier: InvocationFrameCarrier;
}

const servedDescriptors = new Map<ReleaseImageId, Promise<VerifiedServedDescriptor>>();

/**
 * The Worker's served-image descriptor, read and hashed once per
 * `ReleaseImageId` and reused by every program activation and update.
 * This module is bundled once per Worker, so the map is Worker scope
 * and dies with the generation. A rejection is forgotten, so a transient read
 * error retries; a verified mismatch refuses again.
 */
export function servedDescriptorFor(
  host: Pick<
    ProgramServerWorkerHost,
    | "moduleRoot"
    | "releaseImageId"
    | "version"
    | "descriptorDirectory"
    | "modules"
    | "loaderEnvironmentAbi"
  >,
): Promise<VerifiedServedDescriptor> {
  const key = host.releaseImageId;
  let pending = servedDescriptors.get(key);
  if (pending === undefined) {
    const created = workTimedAsync("server-host.program.served-descriptor", () =>
      pinnedSourceImageDescriptorOf(host).then(verifiedServedDescriptorOf),
    );
    pending = created;
    servedDescriptors.set(key, created);
    created.catch(() => {
      if (servedDescriptors.get(key) === created) servedDescriptors.delete(key);
    });
  }
  return pending;
}

interface ProgramServerActivationRequest {
  /** The record, its roster units and the program `binding.server` the host child admitted. */
  readonly program: ProgramServerInstallRequest;
  /** Full images the parent currently serves on this Worker (`LoadedVersion.aliases` keys). */
  readonly aliases: ReadonlySet<ReleaseImageId>;
  /** The execution revision each alias was admitted under; absent, every alias is revision 0. */
  readonly aliasRevisions?: ReadonlyMap<ReleaseImageId, number>;
  readonly serverExecutionImageId: ServerExecutionImageId;
  /** Activation ids this Worker has seen; the activation adds its own before admission. */
  readonly spentActivationIds: Set<string>;
  /**
   * Per-activation deadline handshake: blocks until the parent armed the
   * deadline. False when the parent refused the handshake.
   */
  readonly beginActivation: (deadlineMs: number) => boolean;
  /** True once the parent's activation deadline elapsed. */
  readonly cancelled: () => boolean;
}

/**
 * In-place update of a live activation to a target revision's record.
 * The parent routes it by activation id; the binding
 * names this activation's id and source image; the deadline handshake and
 * cancellation work as for activation.
 */
interface ProgramServerUpdateRequest {
  readonly program: ProgramServerInstallRequest;
  readonly aliases: ReadonlySet<ReleaseImageId>;
  readonly aliasRevisions?: ReadonlyMap<ReleaseImageId, number>;
  readonly serverExecutionImageId: ServerExecutionImageId;
  readonly beginActivation: (deadlineMs: number) => boolean;
  readonly cancelled: () => boolean;
}

interface ProgramServerInvocationRequest {
  readonly entryId: string;
  readonly args: readonly unknown[];
  readonly requestId: string;
  readonly nowMs: number;
  readonly cancelled: () => boolean;
  /** The parent cancelled at the invocation deadline (KST_SERVER_DEADLINE_EXCEEDED). */
  readonly expired?: () => boolean;
  /**
   * Rejects when the host abandons the invocation (its deadline). A returned
   * Promise races it, so an await that never settles cannot outlive the
   * deadline. Must carry its own rejection handler.
   */
  readonly abandoned: Promise<never>;
}

interface ProgramServerInvocationOutcome {
  readonly value: unknown;
  readonly meters: { readonly fuelUsed: number; readonly allocUnits: number };
}

interface ProgramServerWorkerActivation {
  readonly activationId: string;
  /** The revision the instance runs; an in-place update moves it. */
  readonly programRevisionId: string;
  /** The NF record the instance runs; an in-place update moves it. */
  readonly recordId: string;
  /** Fresh per activation; never reused, also across restarts. An update keeps it. */
  readonly instanceId: string;
  /** The running revision's entries. */
  readonly entryIds: readonly string[];
  /** Readonly application callable sources admitted for this exact running program revision. */
  readonly querySourceIds: readonly string[];
  /** The image the activation is keyed by; an update may rekey it to another alias of this Worker. */
  readonly sourceReleaseImageId: ReleaseImageId;
  readonly binding: "exact" | "unchanged-execution-alias";
  readonly pinnedReleaseImageId: ReleaseImageId;
  invoke(request: ProgramServerInvocationRequest): Promise<ProgramServerInvocationOutcome>;
  /** Update the instance in place; resolves once the target revision runs, else refuses coded and keeps the running one. */
  update(request: ProgramServerUpdateRequest): Promise<void>;
  /** Resolves once no invocation's floating work remains; an environment apply waits on it. */
  tailsEnded(): Promise<void>;
  /**
   * This activation's part of an environment apply (`applyServerEnvironment`): its update with
   * unchanged code against the Worker's environment as it is now. A program's `process.env` is
   * empty, so only a changed `PUBLIC_` value changes a row (`import.meta.env`). Undefined when no
   * row changed or the activation is retired; `invocation-in-flight` while an update is running.
   */
  prepareEnvironment(): ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal | undefined;
  /**
   * Calls still pending receive KST_PROGRAM_DISPATCH_REFUSED `abandoned-in-flight`: they already ran. Later calls refuse
   * at dispatch (`retired-activation`, or the parent's `pin-width-shed`).
   */
  dispose(): void;
}

/** Refusals minted by this runtime's own code that are not instances of its error classes. */
const hostRefusals = new WeakSet<object>();

/**
 * True only for an error this runtime, the interpreter or the metering raised:
 * never for a value authored or application code threw, whatever its fields.
 * The Worker marks exactly these as refusals on the wire.
 */
export function isProgramHostRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (
    error instanceof ProgramServerRuntimeError ||
    error instanceof InterpError ||
    error instanceof MeterAbort ||
    isInterpreterHostAbort(error) ||
    isCallableHandleDiagnostic(error) ||
    hostRefusals.has(error)
  );
}

/** Refusals a program callable raised, by the activation that owns the callable. */
const faultOwners = new WeakMap<object, string>();

/**
 * The activation whose callable raised `error` (a KST_CALLABLE_OUTSIDE_INVOCATION abort or a KST_CALLABLE_HANDLE_INVALID
 * callable-handle refusal), or undefined for any other value. The Worker
 * routes such an error, when no host caller caught it, to that activation.
 */
export function programFaultActivationOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? faultOwners.get(error) : undefined;
}

/** Promises a program created or received, by the activation that holds them. */
const promiseOwners = new WeakMap<Promise<unknown>, string>();

/**
 * The activation that created `promise` (an async call's Promise) or received
 * it from a host call (a `.then` derivative included), or undefined. The
 * Worker retires that activation when such a Promise rejects unhandled.
 */
export function programPromiseActivationOf(promise: unknown): string | undefined {
  return promise instanceof Promise ? promiseOwners.get(promise) : undefined;
}

function refuse(diagnostic: ProgramServerRuntimeDiagnostic, detail: string): never {
  throw new ProgramServerRuntimeError(diagnostic, detail);
}

/** KST_PROGRAM_DISPATCH_REFUSED for an invocation naming an activation this Worker no longer holds. */
export function programWorkerDispatchRefusal(activationId: unknown, entryId: unknown): Error {
  return new ProgramServerRuntimeError(
    programDispatchRefused(
      "retired-activation",
      typeof activationId === "string" ? activationId : "",
      typeof entryId === "string" ? entryId : null,
    ),
    "Program activation is not live in this Worker",
  );
}

/** An admission diagnostic, thrown with the fields the Worker boundary serializes. */
function refuseAdmission(diagnostic: {
  readonly code: string;
  readonly fault?: string;
  readonly reason?: string;
  readonly repair?: unknown;
}): never {
  throw marked(
    Object.assign(
      new Error(
        `${diagnostic.code}: program server admission refused (${diagnostic.reason ?? "refused"})`,
      ),
      {
        name: "ProgramServerAdmissionError",
        code: diagnostic.code,
        fault: diagnostic.fault === "user" ? "user" : "system",
        ...(diagnostic.reason === undefined ? {} : { reason: diagnostic.reason }),
        ...(diagnostic.repair === undefined ? {} : { repair: diagnostic.repair }),
      },
    ),
  );
}

function marked<T extends object>(error: T): T {
  hostRefusals.add(error);
  return error;
}

/** A host abort raised inside interpreted evaluation: interpreted `catch` cannot intercept it. */
function abort(diagnostic: ProgramServerRuntimeDiagnostic, detail: string): Error {
  return mintInterpreterHostAbort({
    code: diagnostic.code,
    fault: diagnostic.fault,
    repair: diagnostic.repair,
    detail,
  });
}

function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  // An interpreter-raised error the program threw leaves as a realm error; its origin holds the code.
  const origin = runtimeErrorOrigin(error);
  if (origin !== undefined) return origin.code;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function slotKey(modulePath: string, localName: string): string {
  return JSON.stringify([modulePath, localName]);
}

/** Server projection: no renderer. Every JSX evaluation refuses coded. */
const SERVER_JSX: RelaxedJsxHost = Object.freeze({
  element(): never {
    throw abort(
      programServerUnsupported("jsx-unsupported", null),
      "the server projection has no JSX renderer",
    );
  },
  component(): never {
    throw abort(
      programServerUnsupported("jsx-unsupported", null),
      "the server projection has no JSX renderer",
    );
  },
  fragment(): never {
    throw abort(
      programServerUnsupported("jsx-unsupported", null),
      "the server projection has no JSX renderer",
    );
  },
});

/**
 * Admit `request.program` against this Worker's exact namespaces and loader,
 * arming the activation deadline through
 * the parent's handshake before any module import. Each unit is decoded once.
 */
async function admitInWorker(
  host: ProgramServerWorkerHost,
  request: Pick<
    ProgramServerActivationRequest,
    "program" | "aliases" | "aliasRevisions" | "serverExecutionImageId" | "beginActivation"
  >,
  previous?: AdmittedProgramServerMaterial,
): Promise<AdmittedProgramServerMaterial> {
  const { binding } = request.program;
  // One revision per admission: the image id, version, descriptor and module snapshot it verifies
  // agree even when the Worker's current revision moves meanwhile.
  const revision = {
    moduleRoot: host.moduleRoot,
    revision: host.revision ?? 0,
    releaseImageId: host.releaseImageId,
    version: host.version,
    descriptorDirectory: host.descriptorDirectory,
    ...(host.modules === undefined ? {} : { modules: host.modules }),
    loaderEnvironmentAbi: host.loaderEnvironmentAbi,
  };
  const { reloadedAfter } = host;
  const pinned: PinnedSourceImageWorker = {
    releaseImageId: revision.releaseImageId,
    version: revision.version,
    servedDescriptor: () => servedDescriptorFor(revision),
    namespaces: host.namespaces,
    importModule: host.importModule,
    beginActivation: (deadlineMs) => {
      if (!request.beginActivation(deadlineMs)) {
        refuse(
          programActivationUnavailable(
            "handshake-malformed",
            binding.activationId,
            binding.sourceReleaseImageId,
          ),
          "the parent refused the program activation deadline handshake",
        );
      }
    },
    serverExecutionImageId: request.serverExecutionImageId,
    aliases: request.aliases,
    // The caller spent (activation) or owns (update) the id; admission's own check is advisory.
    admittedActivationIds: new Set(),
    ...(reloadedAfter === undefined
      ? {}
      : {
          revisions: {
            current: revision.revision,
            ofAlias: request.aliasRevisions ?? new Map(),
            reloadedAfter,
          },
        }),
  };
  // Measurement only: the first admission against a re-imported revision verifies its descriptor.
  const firstAfterReimport =
    revision.revision > 0 && workObserved() && !servedDescriptors.has(revision.releaseImageId);
  const admission = firstAfterReimport
    ? await workTimedAsync("server-host.reimport.first-program-admission", () =>
        admitProgramServerMaterial(request.program, pinned, previous),
      )
    : await admitProgramServerMaterial(request.program, pinned, previous);
  // A refusal carries at least one diagnostic by construction.
  if (!admission.ok) refuseAdmission(admission.diagnostics[0]!);
  return admission.admitted;
}

/**
 * The program refusals on the shared instance: a callback outside its own
 * invocation is KST_CALLABLE_OUTSIDE_INVOCATION (KST_SERVER_DEADLINE_EXCEEDED once its invocation deadline passed, KST_CALLABLE_HANDLE_INVALID
 * for a retired or foreign instance), tagged with the activation that owns the callable.
 */
function programPolicy(input: {
  readonly activationId: string;
  readonly owned: <T extends object>(error: T) => T;
  readonly collectionOperations: ReadonlySet<Function>;
}): ServerInstancePolicy {
  const { activationId, owned } = input;
  const policy: ServerInstancePolicy = {
    initializationRequestId: () => `${activationId}:initialization`,
    jsx: SERVER_JSX,
    refuse(kind) {
      switch (kind) {
        case "retired":
          return owned(mintCallableHandleDiagnostic("retired-instance"));
        case "no-frame":
          return owned(
            abort(
              programCallbackOutsideInvocation("no-invocation"),
              "a program callable ran outside any invocation",
            ),
          );
        case "drained":
          return owned(
            abort(
              programCallbackOutsideInvocation("drained-invocation"),
              "a program callable ran after its invocation ended",
            ),
          );
        case "deadline":
          return owned(invocationDeadlineAbort());
        case "outside-invocation":
          return owned(
            abort(
              programCallbackOutsideInvocation("no-invocation"),
              "Program collection operations require an active server invocation",
            ),
          );
        default:
          return owned(mintCallableHandleDiagnostic("foreign-instance"));
      }
    },
    abandoned: () =>
      new ProgramServerRuntimeError(
        programDispatchRefused("abandoned-in-flight", activationId, null),
        "Program activation retired while the invocation was pending",
      ),
    tag: (error) => void owned(error),
    // A Promise shared across activations keeps its first owner.
    ownPromise: (promise) => {
      if (!promiseOwners.has(promise)) promiseOwners.set(promise, activationId);
    },
    requiresInvocation: (callable) => input.collectionOperations.has(callable),
  };
  return Object.freeze(policy);
}

export async function activateProgramServer(
  host: ProgramServerWorkerHost,
  request: ProgramServerActivationRequest,
): Promise<ProgramServerWorkerActivation> {
  const { activationId, programRevisionId } = request.program.binding;
  if (request.spentActivationIds.has(activationId)) {
    refuseAdmission(programServerBindingDiagnostic("activation-reused", "activationId"));
  }
  // Spent before any await.
  request.spentActivationIds.add(activationId);
  const admitted = await admitInWorker(host, request);
  const { profile } = admitted.worker;
  // The running record's admission: an update reuses its decoded units, facts and composition.
  let runningAdmitted = admitted;
  const deadlineRefusal = (): never =>
    refuse(
      programInitializationFailed("deadline-exceeded", activationId, programRevisionId, null),
      `Program activation exceeded deadlineMs=${profile.activationResources.deadlineMs}`,
    );
  if (request.cancelled()) deadlineRefusal();

  // Replaced by an update's commit: external slots resolve against the running revision's bindings.
  let bindings = bindingsBySlot(admitted);
  // The first owner stays: an error leaving a Promise shared across
  // activations keeps the activation that raised it.
  const owned = <T extends object>(error: T): T => {
    if (!faultOwners.has(error)) faultOwners.set(error, activationId);
    return error;
  };
  const databaseNamespace = host.namespaces.get("__karst/capabilities/db.js");
  const collectionOperations = new Set(
    [
      ...[...COLLECTION_OPERATION_NAMES, "transaction"].map((name) => databaseNamespace?.[name]),
      host.namespaces.get("__karst/capabilities/auth.js")?.["asSystem"],
    ].filter((value): value is Function => typeof value === "function"),
  );

  let instance: ReturnType<typeof createServerInterpreterInstance>;
  try {
    instance = createServerInterpreterInstance({
      execution: admitted.worker.execution,
      hostRegistry: admitted.worker.hostRegistry,
      profile,
      carrier: host.frameCarrier,
      // Program source can come from an unauthenticated visitor's prompt: its `process.env` is
      // empty. A value it needs reaches it through an application server function.
      environmentNames: [],
      resolveExternal(slot: ExternalExportSlot): unknown {
        const binding = bindings.get(slotKey(slot.from.modulePath, slot.from.localName));
        if (binding === undefined) {
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `Program external slot has no admitted binding: ${slot.from.modulePath}#${slot.from.localName}`,
          );
        }
        return binding.read();
      },
      cancelled: request.cancelled,
      policy: programPolicy({ activationId, owned, collectionOperations }),
    });
  } catch (error) {
    if (request.cancelled()) deadlineRefusal();
    throw Object.assign(
      new ProgramServerRuntimeError(
        programInitializationFailed(
          "initialization-threw",
          activationId,
          programRevisionId,
          codeOf(error),
        ),
        `Program initialization failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
      { cause: error },
    );
  }
  const live = instance;
  if (request.cancelled()) {
    live.dispose();
    deadlineRefusal();
  }

  let runningRevisionId: string = programRevisionId;
  let runningRecordId: string = admitted.worker.recordId;
  let entryIds: ReadonlySet<string> = new Set(admitted.worker.entryIds);
  let querySourceIds: readonly string[] = Object.freeze(
    admitted.nativeQuerySources.map((source) => source.querySourceId),
  );
  let updating = false;
  const profileKey = admitted.worker.profileKey;
  // An update may rekey the activation to another image this Worker serves.
  let sourceReleaseImageId = admitted.alias.sourceReleaseImageId;
  let aliasBinding = admitted.alias.binding;

  const update = async (updateRequest: ProgramServerUpdateRequest): Promise<void> => {
    const target = updateRequest.program.binding;
    const refuseUpdate = (reason: ProgramServerUpdateRefusalReason, detail: string): never =>
      refuse(
        programUpdateRefused(reason, activationId, detail),
        `Program activation update refused (${reason}): ${detail}`,
      );
    const refuseRetired = (): never =>
      refuse(
        programDispatchRefused("retired-activation", activationId, null),
        "Program activation is retired",
      );
    const failed = (
      reason: "initialization-threw" | "deadline-exceeded",
      cause: unknown,
      deadlineMs: number,
    ): never => {
      const detail =
        reason === "deadline-exceeded"
          ? `Program update exceeded deadlineMs=${deadlineMs}`
          : `Program update re-evaluation failed: ${cause instanceof Error ? cause.message : String(cause)}`;
      throw Object.assign(
        new ProgramServerRuntimeError(
          programInitializationFailed(
            reason,
            activationId,
            target.programRevisionId,
            reason === "deadline-exceeded" ? null : codeOf(cause),
          ),
          detail,
        ),
        cause === undefined ? {} : { cause },
      );
    };
    if (live.retired) refuseRetired();
    if (updating) refuseUpdate("update-in-progress", target.programRevisionId);
    // Another image only as an image this Worker serves; admission proves its binding.
    if (
      target.sourceReleaseImageId !== sourceReleaseImageId &&
      target.sourceReleaseImageId !== host.releaseImageId &&
      !updateRequest.aliases.has(target.sourceReleaseImageId)
    ) {
      refuseUpdate("image-mismatch", target.sourceReleaseImageId);
    }
    updating = true;
    try {
      // Floating work of an answered invocation runs to its end or its deadline first, before
      // the deadline handshake: applying beside it would mix two revisions in it.
      await live.tailsEnded();
      const targetAdmitted = await admitInWorker(host, updateRequest, runningAdmitted);
      const deadlineMs = targetAdmitted.worker.profile.activationResources.deadlineMs;
      if (targetAdmitted.worker.profileKey !== profileKey)
        refuseUpdate("profile-changed", targetAdmitted.worker.profile.id);
      if (updateRequest.cancelled()) failed("deadline-exceeded", undefined, deadlineMs);
      if (live.retired) refuseRetired();
      // The parent drains the activation's invocations before posting the
      // update: applying beside a running call would mix two revisions in it.
      const outcome = live.update({
        execution: targetAdmitted.worker.execution,
        profile: targetAdmitted.worker.profile,
        requestId: `${activationId}:update:${target.programRevisionId}`,
        cancelled: updateRequest.cancelled,
      });
      if (outcome.kind === "refused") {
        refuseUpdate(
          outcome.reason === "invocation-in-flight"
            ? "invocation-in-flight"
            : (outcome.reason as ProgramServerUpdateRefusalReason),
          outcome.reason === "invocation-in-flight" ? target.programRevisionId : outcome.detail,
        );
      }
      if (outcome.kind === "failed") failed(outcome.reason, outcome.cause, deadlineMs);
      bindings = bindingsBySlot(targetAdmitted);
      runningAdmitted = targetAdmitted;
      runningRevisionId = target.programRevisionId;
      runningRecordId = targetAdmitted.worker.recordId;
      entryIds = new Set(targetAdmitted.worker.entryIds);
      querySourceIds = Object.freeze(
        targetAdmitted.nativeQuerySources.map((source) => source.querySourceId),
      );
      sourceReleaseImageId = targetAdmitted.alias.sourceReleaseImageId;
      aliasBinding = targetAdmitted.alias.binding;
    } finally {
      updating = false;
    }
  };

  return Object.freeze({
    activationId,
    get programRevisionId(): string {
      return runningRevisionId;
    },
    get recordId(): string {
      return runningRecordId;
    },
    instanceId: live.instanceId,
    get entryIds(): readonly string[] {
      return Object.freeze([...entryIds]);
    },
    get querySourceIds(): readonly string[] {
      return querySourceIds;
    },
    get sourceReleaseImageId(): ReleaseImageId {
      return sourceReleaseImageId;
    },
    get binding(): "exact" | "unchanged-execution-alias" {
      return aliasBinding;
    },
    pinnedReleaseImageId: admitted.alias.pinnedReleaseImageId,
    async invoke(
      invocation: ProgramServerInvocationRequest,
    ): Promise<ProgramServerInvocationOutcome> {
      if (live.retired) {
        refuse(
          programDispatchRefused("retired-activation", activationId, invocation.entryId),
          "Program activation is retired",
        );
      }
      if (updating) {
        // The parent holds calls while an update of this activation is pending; this is the Worker's own guard.
        refuse(
          programUpdateRefused("update-in-progress", activationId, invocation.entryId),
          "Program activation is updating",
        );
      }
      if (!entryIds.has(invocation.entryId)) {
        refuse(
          programDispatchRefused("unknown-entry", activationId, invocation.entryId),
          `Program activation has no entry ${invocation.entryId}`,
        );
      }
      // Arguments and results use the ordinary tuple/value/unit transport (KST_PROGRAM_CALL_VALUE_NOT_JSON).
      const encodedArgs = encodeTransportTuple(invocation.args);
      if (!encodedArgs.ok) {
        refuse(
          programValueNotJson(
            "argument-not-json",
            activationId,
            invocation.entryId,
            operationTransportPathOf(encodedArgs.failure.path),
          ),
          `Server call argument transport refused: ${encodedArgs.failure.reason}`,
        );
      }
      const outcome = await live.invoke(invocation.entryId, invocation.args, {
        requestId: invocation.requestId,
        nowMs: invocation.nowMs,
        cancelled: invocation.cancelled,
        ...(invocation.expired === undefined ? {} : { expired: invocation.expired }),
        abandoned: invocation.abandoned,
      });
      // Checked on the value the program returned, before the Worker copies it.
      const encodedResult = encodeOperationResult(outcome.value);
      if (!encodedResult.ok) {
        refuse(
          programValueNotJson(
            "result-not-json",
            activationId,
            invocation.entryId,
            operationTransportPathOf(encodedResult.failure.path),
          ),
          `Server call result transport refused: ${encodedResult.failure.reason}`,
        );
      }
      return outcome;
    },
    update,
    tailsEnded: () => live.tailsEnded(),
    prepareEnvironment(): ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal | undefined {
      if (live.retired) return undefined;
      if (updating)
        return { kind: "refused", reason: "invocation-in-flight", detail: activationId };
      const prepared = live.prepareEnvironmentUpdate([]);
      return prepared.kind === "unchanged" ? undefined : prepared;
    },
    dispose: () => live.dispose(),
  });
}

function bindingsBySlot(
  admitted: AdmittedProgramServerMaterial,
): ReadonlyMap<string, AdmittedProgramServerMaterial["namespaces"]["bindings"][number]> {
  return new Map(
    admitted.namespaces.bindings.map((binding) => [
      slotKey(binding.row.importingModulePath, binding.row.localName),
      binding,
    ]),
  );
}
