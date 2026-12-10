import { types } from "node:util";

import { ALLOC_COST, type RelaxedNfExecutionProfile } from "@karst/nf-core";
import {
  FuelMeter,
  InterpError,
  isClosure,
  isInterpreterHostAbort,
  mintInterpreterHostAbort,
  relaxedAmbientTable,
  isUpdateGuardAbort,
  readRelaxedAmbientEnvironment,
  readRelaxedAmbientHostValues,
  type Closure,
  type ExposedClosureForm,
  type InvocationFrame,
  type InstanceEnvironment,
  type RelaxedInstanceUpdateOptions,
  type RelaxedInterpreterInstance,
  type RelaxedJsxHost,
  type RelaxedRunLifetime,
} from "@karst/nf-interpreter/evaluator";
import {
  instantiateSharedInterpreter,
  prepareSharedInstanceUpdate,
  type InvocationFrameCarrier,
  type QualifiedSharedNfExecution,
  type SharedHostBindingRegistry,
} from "@karst/nf-interpreter";

import { MeterAbort } from "./metering.js";

/**
 * The one interpreted server instance: application interpreted server code and program server
 * programs both run on it, so there is one evaluator binding, one frame discipline and one in-place
 * update implementation. The owner supplies what differs: its callback refusals, owner tagging, the
 * JSX host and host-call guards. Request authority stays in the Worker's invocation context.
 *
 * Lifetimes. Module initialization runs synchronously on an initialization frame on the activation
 * budget. Each running revision has a call lifetime: the closures calls on it create. An update's
 * re-evaluation binds the closures it creates to a declaration lifetime (the target's module-level
 * values), and calls on the applied target create theirs under a call lifetime of its own. Its
 * commit retires the previous call lifetime, so a closure a call on the previous revision created
 * refuses KST_INTERPRETER_EVALUATION_INVALID `superseded-run` instead of running its old body; its abort retires the
 * target's two lifetimes instead, and the previous one is the running revision's again.
 *
 * Frames. Natively the carrier finds the current frame through the async context (ALS). A host
 * without one (`explicitFrames`, the browser-explicit executor) holds only a synchronous slot, so
 * the frame travels explicitly: an `await` continuation enters on the frame its suspended segment
 * ran on, and a closure exposed to native code is bound to the frame that exposed it. Both run
 * inside `carrier.run`, so capability calls in them find the request.
 *
 * Floating work. An async call or a host Promise reaction an invocation left running holds its
 * frame (`holdFrame`). When the invocation answers with work still held, the answer goes out at
 * once and the frame stays active as the invocation's tail, charged to the invocation's meters,
 * until the last hold releases or the invocation deadline (from its start) passes. The deadline
 * drains the frame, so a later continuation or callback refuses `deadline` instead of `drained`,
 * and a tail segment still running refuses `deadline` at its next cancellation checkpoint. A
 * retained response-stream frame becomes the tail when its body settles.
 */

/** Why a callable or continuation of this instance may not run now. */
export type ServerInstanceCallbackRefusal =
  /** The instance was disposed. */
  | "retired"
  /** No invocation frame is current. */
  | "no-frame"
  /** The current frame is one of this instance's, but its invocation already ended. */
  | "drained"
  /** The current frame belongs to another instance. */
  | "foreign"
  /** The current frame's invocation ended at its deadline, or its tail ran past it. */
  | "deadline"
  /** The current frame's invocation was cancelled (owners that check cancellation only). */
  | "cancelled"
  /** The current frame's cancellation check threw. */
  | "cancel-check-failed"
  /** A host call that requires an invocation ran during module initialization or an update. */
  | "outside-invocation";

export interface ServerInstanceRefusalContext {
  readonly instanceId: string;
  readonly frame: InvocationFrame | undefined;
  /** The request whose call exposed the callable, while every caller so far shared it. */
  readonly originRequestId: string | undefined;
}

export interface ServerInstancePolicy {
  /** The error a refused callback, continuation or guarded host call raises. */
  refuse(kind: ServerInstanceCallbackRefusal, context: ServerInstanceRefusalContext): Error;
  /** Raised for every invocation still pending when the instance is disposed. */
  abandoned(): Error;
  readonly jsx: RelaxedJsxHost;
  /** Request id of the initialization frame. */
  initializationRequestId(instanceId: string): string;
  /** Check `frame.cancelled()` whenever a callable or continuation enters. */
  readonly checksCancellation?: boolean;
  /** Tags an error leaving a continuation (owner attribution of unhandled faults). */
  tag?(error: object): void;
  /** A Promise the interpreted code created or received, on `frame` (the current frame). */
  ownPromise?(promise: Promise<unknown>, frame: InvocationFrame | undefined): void;
  /** Host callables that run only inside an invocation, never during initialization or an update. */
  requiresInvocation?(callable: Function): boolean;
  /** An invocation threw; the owner may decorate the error with the meters charged. */
  invocationFailed?(error: unknown, meters: ServerInvocationMeters): void;
}

interface ServerInvocationMeters {
  readonly fuelUsed: number;
  readonly allocUnits: number;
}

interface ServerInvocationRequest {
  readonly requestId: string;
  readonly nowMs: number;
  readonly cancelled: () => boolean;
  /** The host cancelled at the invocation deadline: a cancelled frame refuses `deadline` (KST_SERVER_DEADLINE_EXCEEDED). */
  readonly expired?: () => boolean;
  /** Rejects when the host abandons the invocation; a returned Promise races it. */
  readonly abandoned?: Promise<never>;
  /**
   * Keep the invocation's frame open after it returns (an HTTP response-stream frame lifetime):
   * the result carries it until the owner releases it.
   */
  readonly retainFrame?: boolean;
}

/**
 * A returned invocation's retained frame. Callables and continuations of the invocation run on it
 * until `release`. What a body read runs (`reading`) is not metered (accepted interim gap, backlog
 * #1144); other work after the return charges the invocation's meters. Disposal of the instance
 * ends it as well.
 */
export interface ServerRetainedFrame {
  readonly frame: InvocationFrame;
  /**
   * Run a body read: what `run` evaluates, synchronously and until its returned Promise settles,
   * charges no meter.
   */
  reading<T>(run: () => T): T;
  /** The body settled: work the invocation still holds becomes its tail, as at an answer. */
  release(): void;
}

/** Nothing was applied (the interpreter's in-place refusals, or a call still running). */
export interface ServerInstanceUpdateRefusal {
  readonly kind: "refused";
  readonly reason: string;
  readonly detail: string;
}

/**
 * A prepared in-place update: nothing ran yet. Applying and committing are two steps: an applied
 * update runs the target for every call until `commit` keeps it or `abort` restores the revision
 * it was applied to. While one is applied the instance prepares no other.
 */
export interface ServerInstancePreparedUpdate {
  readonly kind: "prepared";
  /**
   * Apply on an update frame (refuses `invocation-in-flight` while a call runs, and
   * `module-state-written` when the update guard stops the re-run). Once.
   */
  apply(run: {
    readonly requestId: string;
    readonly cancelled: () => boolean;
  }): ServerInstanceApplyOutcome;
  /**
   * After an apply: keep the target. Closures calls made before the apply refuse KST_INTERPRETER_EVALUATION_INVALID
   * `superseded-run` from now on, and dropped modules' cells retire.
   */
  commit(): void;
  /**
   * After an apply: restore the revision it was applied to. Changed and removed declarations, the
   * module set, entries and the closures declarations hold return to their state before the
   * apply; added modules and declarations leave. What calls wrote since the apply stays in a
   * declaration the target did not change, and in a dropped module: it keeps its scope until a
   * commit, so a closure a saved call made can still write it, and it returns with those writes.
   * Every closure created at the apply or in a call since refuses KST_INTERPRETER_EVALUATION_INVALID `superseded-run`,
   * whichever code created it. Refuses `invocation-in-flight`, applied still, while a call or an
   * invocation's tail runs: the owner holds and drains them first, or disposes the instance.
   */
  abort(): { readonly kind: "aborted" } | ServerInstanceUpdateRefusal;
  /** Before an apply: drop the preparation; the running revision is untouched. */
  discard(): void;
}

/** Re-evaluation threw or missed the deadline; every changed declaration reverted in place. */
interface ServerInstanceUpdateFailure {
  readonly kind: "failed";
  readonly reason: "initialization-threw" | "deadline-exceeded";
  readonly cause: unknown;
}

type ServerInstanceApplyOutcome =
  | { readonly kind: "applied" }
  | ServerInstanceUpdateRefusal
  | ServerInstanceUpdateFailure;

type ServerInstanceUpdateOutcome =
  | { readonly kind: "committed" }
  | ServerInstanceUpdateRefusal
  | ServerInstanceUpdateFailure;

export interface ServerInterpreterInstance {
  readonly instanceId: string;
  readonly retired: boolean;
  /** True while an invocation, the initialization or an update runs on this instance. */
  readonly busy: boolean;
  invoke(
    entryId: string,
    args: readonly unknown[],
    request: ServerInvocationRequest,
  ): Promise<{
    readonly value: unknown;
    readonly meters: ServerInvocationMeters;
    readonly streamFrame?: ServerRetainedFrame;
  }>;
  /**
   * Resolves once no invocation's tail (floating work it left running) remains; at once when there
   * is none. Each tail ends by its invocation deadline. An update or disposal that must not cut a
   * tail waits on this first; the owner holds new calls meanwhile.
   */
  tailsEnded(): Promise<void>;
  /**
   * Prepare an in-place update to `execution` without running anything: the pure diff
   * against the running revision, or the reason it cannot apply in place (the shared updater's
   * refusals). An added module initializes in the target's module order when the update applies;
   * a dropped one retires at commit. A prepared update applies once, to the revision it was
   * prepared from, or is discarded. Throws KST_INTERPRETER_EVALUATION_INVALID while an applied update is neither committed
   * nor aborted.
   */
  prepareUpdate(target: {
    readonly execution: QualifiedSharedNfExecution;
    readonly profile: RelaxedNfExecutionProfile;
  }): ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal;
  /**
   * Prepare the update that follows a change of this realm's environment, with unchanged code. The
   * instance's `process` and `import.meta.env` rows are built again from the realm, `process.env`
   * narrowed to `environmentNames`, and each row whose value differs from the one the instance
   * holds is a changed value (`changedAmbientRows`): a declaration whose load-time code reads it
   * re-evaluates or refuses as for a changed `const`, and a function reads the new row at its
   * next call. `unchanged`: no row differs, so there is nothing to apply. Otherwise as
   * {@link prepareUpdate}: an abort, a refused or a failed apply leaves the rows the instance held.
   */
  prepareEnvironmentUpdate(
    environmentNames: readonly string[],
  ): ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal | { readonly kind: "unchanged" };
  /**
   * Apply `execution` in place and commit it at once: unchanged declarations keep their cells and
   * values, changed ones are rebound or re-evaluated on an update frame under `profile`'s
   * activation budget. Synchronous; the owner holds new calls and drains running ones first.
   */
  update(target: {
    readonly execution: QualifiedSharedNfExecution;
    readonly profile: RelaxedNfExecutionProfile;
    readonly requestId: string;
    readonly cancelled: () => boolean;
  }): ServerInstanceUpdateOutcome;
  dispose(): void;
}

/** `unmetered`: charge nothing while it holds (a retained frame's body read). */
function allocationHook(
  budget: number,
  unmetered?: () => boolean,
): {
  readonly hook: (label: keyof typeof ALLOC_COST, units: number) => void;
  readonly used: () => number;
} {
  let used = 0;
  return {
    used: () => used,
    hook: (label, units) => {
      if (unmetered?.() === true) return;
      used += ALLOC_COST[label] * units;
      if (used > budget) {
        throw new MeterAbort(
          "KST_ALLOCATION_EXHAUSTED",
          `allocation exhausted: the interpreted server code charged ${used} units past the ${budget}-unit budget`,
        );
      }
    },
  };
}

/** A fuel meter that charges nothing while `unmetered` holds (a retained frame's body read). */
class RetainableFuelMeter extends FuelMeter {
  readonly #unmetered: () => boolean;
  constructor(budget: number, unmetered: () => boolean) {
    super(budget, false);
    this.#unmetered = unmetered;
  }
  override charge(...args: Parameters<FuelMeter["charge"]>): void {
    if (!this.#unmetered()) super.charge(...args);
  }
  override chargeLabel(...args: Parameters<FuelMeter["chargeLabel"]>): void {
    if (!this.#unmetered()) super.chargeLabel(...args);
  }
}

/**
 * KST_SERVER_DEADLINE_EXCEEDED for a continuation or callback of an invocation that ended at its deadline, or whose
 * tail ran past it. Both owners raise it for `deadline` refusals.
 */
export function invocationDeadlineAbort(): Error {
  return mintInterpreterHostAbort({
    code: "KST_SERVER_DEADLINE_EXCEEDED",
    fault: "user",
    detail: "interpreted work ran after its invocation deadline",
  });
}

/** One invocation's holds of later work (`holdFrame`) and, once it answered with some, its tail. */
interface InvocationWork {
  /** The invocation frame and, with explicit frames, the frames derived from it. */
  readonly frames: InvocationFrame[];
  /** Interpreted work started on the frames that may still run on them. */
  holds: number;
  /** The invocation answered with work held: its frames stay active until `endWork`. */
  tail: boolean;
  /** `performance.now()` at the invocation deadline; a tail refuses KST_SERVER_DEADLINE_EXCEEDED from then on. */
  readonly deadlineAt: number;
  /** The frames drained. */
  ended: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** Whether two frozen-data rows hold the same plain data, with their keys in the same order. */
function sameFrozenData(left: unknown, right: unknown): boolean {
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null)
    return left === right;
  const keys = Object.keys(left);
  const others = Object.keys(right);
  return (
    keys.length === others.length &&
    keys.every(
      (key, index) =>
        key === others[index] &&
        sameFrozenData(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    )
  );
}

const NO_HOLD = (): void => undefined;
const PROMISE_THEN = Promise.prototype.then;

interface CallableSlot {
  closure: Closure | undefined;
  originRequestId: string | undefined;
}

/**
 * Instantiate `execution`: fresh module cells, bindings and lifetime. Imported functions bind by
 * identity; `live-value/1` rows read through `resolveExternal` at every use. A throw from
 * initialization retires the candidate's cells and propagates.
 */
export function createServerInterpreterInstance(input: {
  readonly execution: QualifiedSharedNfExecution;
  readonly hostRegistry: SharedHostBindingRegistry;
  readonly profile: RelaxedNfExecutionProfile;
  readonly carrier: InvocationFrameCarrier;
  readonly resolveExternal: InstanceEnvironment["resolveExternal"];
  readonly cancelled: () => boolean;
  readonly policy: ServerInstancePolicy;
  /**
   * The variable names the relaxed `process.env` row exposes: the project environment file's
   * names (`ModuleExecutorOptions.projectEnvironmentNames`) for project code, none for a
   * program's. Every other variable of this realm's environment is absent from it.
   */
  readonly environmentNames: readonly string[];
  /**
   * The carrier holds a synchronous slot only and no async context (the browser-explicit
   * executor). Continuations enter on the frame they were suspended on, and an exposed
   * closure invoked with no current frame runs on its exposure frame while that frame is active.
   */
  readonly explicitFrames?: boolean;
  /** The Worker's commit boundary around server function calls; application instances only. */
  readonly serverCommitBoundary?: InstanceEnvironment["serverCommitBoundary"];
  /**
   * The journal of the server Router's action registry (`@karst/client-runtime/router-action-registry`):
   * an in-place update may re-run, add or remove a module-scope action. The server Router never
   * registers, so its attempts are empty. Absent, such an update falls back.
   */
  readonly registrations?: InstanceEnvironment["registrations"];
}): ServerInterpreterInstance {
  const { policy, carrier } = input;
  const explicitFrames = input.explicitFrames === true;
  const table = relaxedAmbientTable(input.profile.id, "server");
  if (table === undefined)
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      `no server ambient table for profile ${input.profile.id}`,
    );
  const instanceId = globalThis.crypto.randomUUID();
  let retired = false;
  const activeFrames = new Set<InvocationFrame>();
  const issuedFrames = new WeakSet<InvocationFrame>();
  const callables = new WeakMap<
    Closure,
    { readonly slot: CallableSlot; readonly callable: Function }
  >();
  /** Explicit frames: one callable per exposure frame and closure. */
  const boundCallables = new WeakMap<InvocationFrame, WeakMap<Closure, Function>>();
  const callableSlots = new Set<CallableSlot>();
  const pending = new Set<(error: Error) => void>();
  /** Holds by frame: every invocation frame (and derived frame) until it drains. */
  const work = new WeakMap<InvocationFrame, InvocationWork>();
  /** Invocations that answered while holding work: their frames are still active. */
  const tails = new Set<InvocationWork>();
  /** Frames drained at or after their invocation deadline. */
  const expiredFrames = new WeakSet<InvocationFrame>();
  const tailWaiters: (() => void)[] = [];
  const deadlineMs = input.profile.invocationResources.deadlineMs;
  /** Drain `held`'s frames; `expired`: at its deadline, so later entries refuse `deadline`. */
  const endWork = (held: InvocationWork, expired: boolean): void => {
    if (held.ended) return;
    held.ended = true;
    if (held.timer !== undefined) clearTimeout(held.timer);
    held.timer = undefined;
    for (const frame of held.frames) {
      activeFrames.delete(frame);
      if (expired) expiredFrames.add(frame);
    }
    if (tails.delete(held) && tails.size === 0) {
      for (const resolve of tailWaiters.splice(0)) resolve();
    }
  };
  const holdFrame = (frame: InvocationFrame): (() => void) => {
    const held = work.get(frame);
    if (held === undefined || held.ended) return NO_HOLD;
    held.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.holds -= 1;
      if (held.holds === 0 && held.tail) endWork(held, false);
    };
  };
  /** Set only while initialization or an update's re-evaluation runs (synchronously). */
  let initializationFrame: InvocationFrame | undefined;
  /** The instance being built (handed over by `initialize`), then the live one. */
  let early: RelaxedInterpreterInstance | undefined;
  let live: RelaxedInterpreterInstance | undefined;
  /** The call lifetime of the running revision; undefined while module initialization runs. */
  let revision: RelaxedRunLifetime | undefined;
  /** An update applied and neither committed nor aborted: no other prepares meanwhile. */
  let applied: ServerInstancePreparedUpdate | undefined;

  const refuse = (
    kind: ServerInstanceCallbackRefusal,
    frame: InvocationFrame | undefined,
    originRequestId?: string,
  ): never => {
    throw policy.refuse(kind, { instanceId, frame, originRequestId });
  };
  /** `frame` if it is one of this instance's active, uncancelled frames; otherwise refuse. */
  const checkedFrame = (
    frame: InvocationFrame | undefined,
    originRequestId?: string,
  ): InvocationFrame => {
    if (retired) refuse("retired", frame, originRequestId);
    if (frame === undefined) return refuse("no-frame", frame, originRequestId);
    if (!activeFrames.has(frame))
      return refuse(
        expiredFrames.has(frame) ? "deadline" : issuedFrames.has(frame) ? "drained" : "foreign",
        frame,
        originRequestId,
      );
    if (policy.checksCancellation === true) {
      let cancelled: boolean;
      try {
        cancelled = frame.cancelled();
      } catch (error) {
        if (isInterpreterHostAbort(error)) throw error;
        return refuse("cancel-check-failed", frame, originRequestId);
      }
      if (cancelled) refuse("cancelled", frame, originRequestId);
    }
    return frame;
  };
  const ownFrame = (originRequestId?: string): InvocationFrame =>
    checkedFrame(initializationFrame ?? carrier.current(), originRequestId);
  /**
   * Explicit frames: run `run` with `frame` in the carrier's slot. An initialization or update
   * frame never enters the carrier, as natively; a frame already in the slot is not entered again.
   */
  const inSlot = <T>(frame: InvocationFrame, run: () => T): T =>
    frame === initializationFrame || carrier.current() === frame ? run() : carrier.run(frame, run);
  /**
   * Run the closure a slot holds on `frame`, on the running revision; `receiver` is the `this`
   * host code called it with.
   */
  const invokeSlot = (
    slot: CallableSlot,
    args: unknown[],
    frame: InvocationFrame,
    receiver?: unknown,
    newTarget?: unknown,
  ): unknown => {
    // Disposal clears every registered slot; a retired instance refuses before this runs.
    const target = slot.closure!;
    // An own active frame exists only once `initialize` handed over the instance being built.
    return revision === undefined
      ? early!.invokeCallable(
          target,
          args,
          frame,
          "external-callback",
          undefined,
          receiver,
          newTarget,
        ).value
      : live!.invokeCallable(
          target,
          args,
          frame,
          "external-callback",
          revision,
          receiver,
          newTarget,
        ).value;
  };
  /**
   * `call` as host code sees it. Form `receiver`: a non-constructible method that forwards its
   * `this` (`Reflect.apply(fn, r, args)` passes `r`). Form `constructor` (a class's minted
   * constructor): a constructible `function` that also forwards `new.target`.
   */
  const serverCallable = (
    form: ExposedClosureForm,
    call: (args: unknown[], receiver: unknown, newTarget: unknown) => unknown,
  ): Function =>
    form === "constructor"
      ? function serverConstructor(this: unknown, ...args: unknown[]): unknown {
          return call(args, this, new.target);
        }
      : {
          serverCallable(this: unknown, ...args: unknown[]): unknown {
            return call(args, this, undefined);
          },
        }.serverCallable;
  /**
   * Explicit frames: `closure` exposed on `exposure`. A call with a current frame runs on it, as
   * natively. One with none (a promise reaction, a stream `pull`) runs on the exposure frame while
   * it is active, inside `carrier.run`; once that frame drained it refuses `drained` (a
   * callable shared across requests runs as the one that exposed it, never after it drained).
   * A class's minted constructor, methods and accessors are exposed on the initialization frame,
   * so a call of one with no current frame refuses `drained` once initialization ended.
   */
  const boundCallable = (
    closure: Closure,
    exposure: InvocationFrame,
    form: ExposedClosureForm,
  ): Function => {
    let byClosure = boundCallables.get(exposure);
    if (byClosure === undefined) {
      byClosure = new WeakMap();
      boundCallables.set(exposure, byClosure);
    }
    const existing = byClosure.get(closure);
    if (existing !== undefined) return existing;
    // Not registered for disposal: one slot per exposure frame would grow with every request,
    // and a retired instance refuses in `checkedFrame` before the slot's closure is read.
    const slot: CallableSlot = { closure, originRequestId: exposure.requestId };
    const callable = serverCallable(form, (args, receiver, newTarget) => {
      const current = initializationFrame ?? carrier.current();
      if (current !== undefined)
        return invokeSlot(
          slot,
          args,
          checkedFrame(current, slot.originRequestId),
          receiver,
          newTarget,
        );
      const own = checkedFrame(exposure, slot.originRequestId);
      return carrier.run(own, () => invokeSlot(slot, args, own, receiver, newTarget));
    });
    byClosure.set(closure, callable);
    return callable;
  };
  /** Run `run` on `frame` as the synchronous initialization or re-evaluation frame. */
  const onFrame = <T>(frame: InvocationFrame, run: (frame: InvocationFrame) => T): T => {
    issuedFrames.add(frame);
    activeFrames.add(frame);
    initializationFrame = frame;
    try {
      return run(frame);
    } finally {
      initializationFrame = undefined;
      activeFrames.delete(frame);
    }
  };

  const environment: InstanceEnvironment = {
    resolveEnvironment(slot): never {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `server environment slot is unbound: ${slot}`,
      );
    },
    resolveExternal: input.resolveExternal,
    exposeClosure(closure, frame, form): unknown {
      if (!isClosure(closure))
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "server callable exposure requires an interpreted closure",
        );
      if (explicitFrames) return boundCallable(closure, frame, form);
      const existing = callables.get(closure);
      if (existing !== undefined) {
        if (existing.slot.originRequestId !== frame.requestId)
          existing.slot.originRequestId = undefined;
        return existing.callable;
      }
      const slot: CallableSlot = { closure, originRequestId: frame.requestId };
      callableSlots.add(slot);
      const callable = serverCallable(form, (args, receiver, newTarget) =>
        invokeSlot(slot, args, ownFrame(slot.originRequestId), receiver, newTarget),
      );
      callables.set(closure, { slot, callable });
      return callable;
    },
    // Relaxed crossing: an imported host function is the owner's function itself.
    importCallable: (callable) => callable,
    ...(input.serverCommitBoundary === undefined
      ? {}
      : { serverCommitBoundary: input.serverCommitBoundary }),
    ...(input.registrations === undefined ? {} : { registrations: input.registrations }),
  };

  const activationAllocation = allocationHook(input.profile.activationResources.allocation);
  const activationMeter = new FuelMeter(input.profile.activationResources.fuel, false);
  const activationFrame: InvocationFrame = Object.freeze({
    instanceId,
    requestId: policy.initializationRequestId(instanceId),
    capabilities: Object.freeze({}),
    meter: activationMeter,
    alloc: activationAllocation.hook,
    cancelled: input.cancelled,
  });
  const retireCallables = (): void => {
    for (const slot of callableSlots) slot.closure = undefined;
    callableSlots.clear();
  };
  const ambient = readRelaxedAmbientHostValues(table, globalThis, input.environmentNames);
  /** The frozen-data rows the instance holds: an environment update's commit replaces them. */
  let environmentRows: Readonly<Record<string, unknown>> = Object.fromEntries(
    table.rows.flatMap((row) =>
      row.source === "frozen-data" ? [[row.name, ambient[row.name]]] : [],
    ),
  );
  /** The execution and profile the instance runs: an update's commit replaces them. */
  let current: Parameters<ServerInterpreterInstance["prepareUpdate"]>[0] = {
    execution: input.execution,
    profile: input.profile,
  };
  try {
    live = instantiateSharedInterpreter(input.execution, {
      hostRegistry: input.hostRegistry,
      environment,
      meter: activationMeter,
      alloc: activationAllocation.hook,
      cancelled: input.cancelled,
      // An `await` continuation, or another evaluator-minted entry, runs on its
      // invocation's own frame: natively the carrier restores it from the async context the
      // continuation was subscribed in; with explicit frames it is `resumeFrame`, the frame the
      // suspended segment ran on, set in the carrier's slot for the segment. A retired instance, a
      // drained frame or another instance's frame refuses as a callable does.
      enter: (run, resumeFrame) => {
        const frame =
          explicitFrames && resumeFrame !== undefined ? checkedFrame(resumeFrame) : ownFrame();
        try {
          return explicitFrames ? inSlot(frame, () => run(frame)) : run(frame);
        } catch (error) {
          if (typeof error === "object" && error !== null) policy.tag?.(error);
          throw error;
        }
      },
      initialize: (run, runtime) => {
        early = runtime;
        return onFrame(activationFrame, run);
      },
      ...(policy.requiresInvocation === undefined
        ? {}
        : {
            invokeHost(callable: Function, _args: readonly unknown[], invoke: () => unknown) {
              if (policy.requiresInvocation!(callable)) {
                const frame = ownFrame();
                if (initializationFrame !== undefined) refuse("outside-invocation", frame);
              }
              return invoke();
            },
          }),
      jsx: policy.jsx,
      ambient,
      holdFrame,
      ...(policy.ownPromise === undefined
        ? {}
        : {
            ownPromise: (promise: Promise<unknown>) =>
              policy.ownPromise!(promise, initializationFrame ?? carrier.current()),
          }),
    });
  } catch (error) {
    // The interpreter already retired every allocated cell of the candidate.
    retired = true;
    retireCallables();
    throw error;
  }
  const instance = live;
  revision = instance.runLifetime();

  /**
   * Prepare an update to `target` with the interpreter's `options`; `committed` runs when the
   * update commits on a live instance.
   */
  const preparedUpdate = (
    target: Parameters<ServerInterpreterInstance["prepareUpdate"]>[0],
    options: RelaxedInstanceUpdateOptions | undefined,
    committed: () => void,
  ): ServerInstancePreparedUpdate | ServerInstanceUpdateRefusal => {
    if (retired) return { kind: "refused", reason: "retired", detail: instanceId };
    if (applied !== undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "a server update is applied: commit or abort it before preparing another",
      );
    const prepared = prepareSharedInstanceUpdate(instance, target.execution, options);
    if (!prepared.ok) return { kind: "refused", reason: prepared.reason, detail: prepared.detail };
    const update = prepared.update;
    let state: "prepared" | "applied" | "settled" = "prepared";
    // What an applied update keeps for its commit or abort: `previousCalls`, the running
    // revision's call lifetime, retired at commit, and `targetCalls`, the lifetime of closures
    // calls create once the target runs, retired at abort. The apply's own lifetime (the
    // closures its re-evaluation creates) is the update's: its revert retires it.
    let previousCalls: RelaxedRunLifetime | undefined;
    let targetCalls: RelaxedRunLifetime | undefined;
    const handle: ServerInstancePreparedUpdate = {
      kind: "prepared",
      discard(): void {
        if (state !== "prepared") return;
        state = "settled";
        update.revert();
      },
      apply(run): ServerInstanceApplyOutcome {
        if (state !== "prepared")
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "a prepared server update applies once",
          );
        state = "settled";
        if (applied !== undefined) {
          update.revert();
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "another server update is applied",
          );
        }
        if (retired || activeFrames.size > 0) {
          update.revert();
          return retired
            ? { kind: "refused", reason: "retired", detail: instanceId }
            : { kind: "refused", reason: "invocation-in-flight", detail: run.requestId };
        }
        const updateAllocation = allocationHook(target.profile.activationResources.allocation);
        const updateFrame: InvocationFrame = Object.freeze({
          instanceId,
          requestId: run.requestId,
          capabilities: Object.freeze({}),
          meter: new FuelMeter(target.profile.activationResources.fuel, false),
          alloc: updateAllocation.hook,
          cancelled: run.cancelled,
        });
        const running = revision!;
        const evaluated = instance.runLifetime();
        const abandonTarget = (): void => {
          revision = running;
          evaluated.retire();
        };
        revision = evaluated;
        try {
          update.apply((evaluate) => onFrame(updateFrame, evaluate), evaluated);
        } catch (error) {
          // `apply` restored the running revision before it threw.
          update.revert();
          abandonTarget();
          // The update guard stopped a re-run that would leave state no fresh start leaves.
          if (isUpdateGuardAbort(error))
            return { kind: "refused", reason: "module-state-written", detail: error.detail };
          return {
            kind: "failed",
            reason: run.cancelled() ? "deadline-exceeded" : "initialization-threw",
            cause: error,
          };
        }
        if (run.cancelled()) {
          update.revert();
          abandonTarget();
          return { kind: "failed", reason: "deadline-exceeded", cause: undefined };
        }
        previousCalls = running;
        targetCalls = instance.runLifetime();
        revision = targetCalls;
        state = "applied";
        applied = handle;
        return { kind: "applied" };
      },
      commit(): void {
        if (state !== "applied")
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "only an applied server update commits",
          );
        state = "settled";
        applied = undefined;
        // A disposed instance retired every cell and lifetime already.
        if (retired) return;
        update.commit();
        previousCalls!.retire();
        committed();
      },
      abort() {
        if (state !== "applied")
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "only an applied server update aborts",
          );
        if (retired) {
          state = "settled";
          applied = undefined;
          return { kind: "refused", reason: "retired", detail: instanceId };
        }
        // A call or tail still running on the target would go on against the restored cells.
        if (activeFrames.size > 0)
          return { kind: "refused", reason: "invocation-in-flight", detail: instanceId };
        state = "settled";
        applied = undefined;
        // The revert also retires the apply's lifetime.
        update.revert();
        targetCalls!.retire();
        revision = previousCalls;
        return { kind: "aborted" };
      },
    };
    return handle;
  };

  const created: ServerInterpreterInstance = {
    instanceId,
    get retired(): boolean {
      return retired;
    },
    get busy(): boolean {
      return activeFrames.size > 0;
    },
    async invoke(entryId: string, args: readonly unknown[], request: ServerInvocationRequest) {
      if (retired) refuse("retired", undefined);
      // Body reads of a retained frame in progress: their work is not metered.
      let reads = 0;
      const unmetered = (): boolean => reads > 0;
      const meter = new RetainableFuelMeter(input.profile.invocationResources.fuel, unmetered);
      const allocation = allocationHook(input.profile.invocationResources.allocation, unmetered);
      const held: InvocationWork = {
        frames: [],
        holds: 0,
        tail: false,
        deadlineAt: performance.now() + deadlineMs,
        ended: false,
        timer: undefined,
      };
      const frame: InvocationFrame = Object.freeze({
        instanceId,
        requestId: request.requestId,
        capabilities: Object.freeze({}),
        meter,
        alloc: allocation.hook,
        nowMs: request.nowMs,
        // A tail also ends at the invocation deadline: a running segment refuses at its next
        // checkpoint. A cancellation the host made at the deadline refuses `deadline` too.
        cancelled: (): boolean => {
          if (held.tail && performance.now() >= held.deadlineAt) refuse("deadline", frame);
          if (!request.cancelled()) return false;
          if (request.expired?.() === true) refuse("deadline", frame);
          return true;
        },
        ...(explicitFrames
          ? {
              derive: (): InvocationFrame => {
                const own = checkedFrame(frame);
                const child = Object.freeze({ ...own });
                issuedFrames.add(child);
                activeFrames.add(child);
                held.frames.push(child);
                work.set(child, held);
                return child;
              },
            }
          : {}),
      });
      held.frames.push(frame);
      work.set(frame, held);
      /**
       * The invocation settled: work it still holds keeps the frames as its tail until the last
       * hold releases or the deadline passes. A retired instance, or an invocation its deadline
       * ended (cancelled or abandoned by the host), drains at once.
       */
      let hostAbandoned = false;
      // Registered before the race below, so it has run when the race rejects.
      request.abandoned?.catch(() => {
        hostAbandoned = true;
      });
      const settleFrames = (): void => {
        let cancelled = hostAbandoned;
        try {
          cancelled ||= request.cancelled();
        } catch {
          cancelled = true;
        }
        if (held.holds === 0 || retired || cancelled) {
          endWork(held, cancelled);
          return;
        }
        held.tail = true;
        tails.add(held);
        // Explicit frames: the request's token ends with the request; the tail keeps it admitted.
        if (carrier.retain !== undefined) {
          for (const tailFrame of held.frames) {
            try {
              carrier.retain(tailFrame, () => !held.ended);
            } catch {
              // A derived frame that never ran has no token to keep.
            }
          }
        }
        held.timer = setTimeout(
          () => endWork(held, true),
          Math.max(0, held.deadlineAt - performance.now()),
        );
      };
      let abandon!: (error: Error) => void;
      const disposed = new Promise<never>((_resolve, reject) => {
        abandon = reject;
      });
      disposed.catch(() => undefined);
      issuedFrames.add(frame);
      activeFrames.add(frame);
      pending.add(abandon);
      const meters = (): ServerInvocationMeters => ({
        fuelUsed: meter.used,
        allocUnits: allocation.used(),
      });
      let retained = false;
      try {
        const returned = carrier.run(
          frame,
          () => instance.invoke(entryId, args, frame, revision).value,
        );
        // A host Promise keeps its invocation frame until it settles or the host abandons the
        // invocation; then the frame drains either way.
        const value = types.isPromise(returned)
          ? await Promise.race([
              returned,
              disposed,
              ...(request.abandoned === undefined ? [] : [request.abandoned]),
            ])
          : returned;
        const charged = meters();
        if (request.retainFrame !== true || retired) return { value, meters: charged };
        // The response-stream frame: still active until the body settles.
        retained = true;
        let released = false;
        return {
          value,
          meters: charged,
          streamFrame: Object.freeze({
            frame,
            reading<T>(run: () => T): T {
              reads += 1;
              let result: T;
              try {
                result = run();
              } catch (error) {
                reads -= 1;
                throw error;
              }
              if (!types.isPromise(result)) {
                reads -= 1;
                return result;
              }
              const done = (): void => {
                reads -= 1;
              };
              void PROMISE_THEN.call(result, done, done);
              return result;
            },
            release: () => {
              if (released) return;
              released = true;
              settleFrames();
            },
          }),
        };
      } catch (error) {
        policy.invocationFailed?.(error, meters());
        throw error;
      } finally {
        pending.delete(abandon);
        if (!retained) settleFrames();
      }
    },
    tailsEnded(): Promise<void> {
      return tails.size === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            tailWaiters.push(resolve);
          });
    },
    prepareUpdate(target) {
      return preparedUpdate(target, undefined, () => {
        current = target;
      });
    },
    prepareEnvironmentUpdate(environmentNames) {
      const next = readRelaxedAmbientEnvironment(table, globalThis, environmentNames);
      // Naming a row re-evaluates its readers: only a row whose value differs is named.
      const changed = Object.fromEntries(
        Object.entries(next).filter(([name, row]) => !sameFrozenData(environmentRows[name], row)),
      );
      if (Object.keys(changed).length === 0) return { kind: "unchanged" };
      return preparedUpdate(current, { changedAmbientRows: changed }, () => {
        environmentRows = { ...environmentRows, ...changed };
      });
    },
    update(target) {
      if (activeFrames.size > 0)
        return { kind: "refused", reason: "invocation-in-flight", detail: target.requestId };
      const prepared = created.prepareUpdate(target);
      if (prepared.kind === "refused") return prepared;
      const outcome = prepared.apply(target);
      if (outcome.kind !== "applied") return outcome;
      prepared.commit();
      return { kind: "committed" };
    },
    dispose(): void {
      if (retired) return;
      retired = true;
      retireCallables();
      activeFrames.clear();
      // A tail's continuations refuse `retired` from now on.
      for (const held of [...tails]) endWork(held, false);
      // An invocation still awaiting a host Promise settles now, coded, instead of holding its
      // request until the parent watchdog retires the Worker.
      for (const abandon of pending) abandon(policy.abandoned());
      pending.clear();
      instance.dispose();
    },
  };
  return Object.freeze(created);
}
