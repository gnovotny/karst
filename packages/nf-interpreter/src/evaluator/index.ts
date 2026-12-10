/**
 * Direct NF evaluation and host helpers, with deterministic fuel and strict
 * copied/frozen crossings. Qualified relaxed execution is reached
 * through the package's record workflow, not this evaluator surface.
 */
export const PACKAGE_NAME = "@karst/nf-interpreter/evaluator";

export {
  Interpreter,
  isContinuationRefusal,
  isJsxComponentTag,
  isRetiredCallRefusal,
  retiredLifetimeOf,
} from "./interp";
export type { RunOptions, RunResult } from "./interp";
export { FuelMeter } from "./meter";
export type { AllocHook, AllocLabel, TraceEntry } from "./meter";
export type { InvocationFrame, InstanceActivationContext } from "./invocation-frame";
export { INTERPRETER_ABI, initializationSiteOf, instantiateInterpreter } from "./instance-runtime";
export type { InitializationSiteV1 } from "./instance-runtime";
export { isNamespaceBuilderName, isNamespaceRow, isUpdateGuardAbort } from "./update-guard";
export type {
  ExposedClosureForm,
  ExternalExportSlot,
  InterpreterInstance,
  InstanceEnvironment,
  RegistrationAttempt,
  RegistrationJournal,
  RegistrationLedger,
  ClosureDeclaration,
  InterpreterDeclarationRef,
  RelaxedInterpreterInstance,
  RelaxedInstanceHostCallSite,
  RelaxedInstanceReplacedValue,
  RelaxedInstanceUpdate,
  RelaxedInstanceUpdateDiff,
  RelaxedInstanceUpdateOptions,
  RelaxedInstanceUpdatePlan,
  RelaxedInstanceUpdatePlanning,
  RelaxedInstanceUpdatePreparation,
  RelaxedInstanceUpdateRefusal,
  RelaxedInstanceUpdateRefusalReason,
  RelaxedRunLifetime,
} from "./instance-runtime";
export {
  IMPORT_META_ENV_ROW,
  isRelaxedAmbientCallable,
  isRelaxedAmbientConstructible,
  RELAXED_AMBIENT_TABLES,
  relaxedAmbientTable,
  readRelaxedAmbientEnvironment,
  readRelaxedAmbientHostValues,
} from "./relaxed-ambient";
export type {
  RelaxedAmbientProjection,
  RelaxedAmbientRow,
  RelaxedAmbientTable,
} from "./relaxed-ambient";
export type {
  RelaxedAmbientOptions,
  RelaxedAttachmentHooks,
  RelaxedControls,
  RelaxedElementScope,
  RelaxedJsxCondition,
  RelaxedJsxConditionBranch,
  RelaxedJsxHost,
  RelaxedJsxProp,
  RelaxedJsxValue,
  RelaxedProfileOptions,
} from "./relaxed";
export type { RelaxedSourceOccurrence } from "./occurrence-view";
export {
  relaxedJsxClassSplit,
  relaxedJsxStyleSplitIsExact,
  relaxedJsxConditionRefusal,
  relaxedJsxIsDynamic,
  type PropReadIsMember,
  type RelaxedJsxConditionRefusalKind,
  type RelaxedJsxPosition,
} from "./relaxed-jsx-shape";
export { mintHostHandle, hostHandleMeta, isHostHandle } from "./handle";
export type { HostHandle, HostHandleMeta } from "./handle";
export {
  HostDiagnostic,
  InterpError,
  isCallableHandleDiagnostic,
  isDiagnosticCode,
  isDiagnosticShaped,
  isHostDiagnostic,
  isInterpError,
  INTERP_CODE_FAULT,
  INTERP_OWNED_CODES,
  isInterpreterHostAbort,
  mintInterpreterHostAbort,
  isInterpretedException,
  isRepairShaped,
  isUncaughtThrow,
  mintCallableHandleDiagnostic,
} from "./errors";
export type {
  CallableHandleDiagnostic,
  CallableHandleDiagnosticReason,
  DiagnosticRepair,
  InterpCode,
  InterpreterHostAbort,
  InterpretedException,
  UncaughtThrow,
} from "./errors";
export { authoredThrowDisplay } from "./authored-throw";
export { runtimeErrorOrigin } from "./stdlib";
export { Closure, isClosure, isMethodRef, MethodRef, typeOf } from "./values";
export { deepFreeze, rebuildIn } from "./freeze";
export { callStrictDataGrant, copyStrictCrossingData, isStrictGrantPromise } from "./strict-data";
export { projectAuthoredArguments, REST_PARAMETER_PREFIX } from "./authored-arguments";

import type { NormNode } from "@karst/nf-core";

import { InterpError } from "./errors";
import { Interpreter, type RunOptions, type RunResult } from "./interp";
import { Closure, isClosure } from "./values";

/** Host-side invocation of an interpreted closure (a node boundary — args freeze). */
export function callClosure(
  closure: unknown,
  args: readonly unknown[],
  opts: RunOptions = {},
): RunResult {
  return new Interpreter().callClosure(closure, args, opts);
}

/**
 * Compile a runnable module to the node CLOSURE it yields — the module-run →
 * closure-extraction seam retained by the client evaluator and the server's
 * predicate and migration evaluators. General served routes use linked NF;
 * this helper remains the narrow single-function interpreter API for those
 * separate products.
 *
 * The module runs once — default `handler` budget, since declaring the closure is
 * cheap and callers override via `opts` — and its trailing value MUST be a
 * `Closure`. A module whose final expression is not a closure is malformed
 * evaluation (`KST_INTERPRETER_EVALUATION_INVALID`, interp-owned; the wrapper is always `wrapFnAsModule`
 * output, so this guard is defensive). Fuel charged here is the compile window
 * only; per-call fuel is the separate `callClosure` window — which is why fuel
 * identity is a property of the closure, independent of who compiled it.
 */
export function compileFnClosure(module: NormNode, opts: RunOptions = {}): Closure {
  // Compile is clock-free. Defaulting budgetKind to "handler" while
  // accepting nowMs bakes a compile-time instant into a closure that
  // callClosure can later invoke as memo without ever hitting KST_CLOCK_UNAVAILABLE.
  // Production sites omit nowMs; refuse it here rather than strip it.
  if (opts.nowMs !== undefined) {
    throw new InterpError(
      "KST_CLOCK_UNAVAILABLE",
      "compileFnClosure has no clock; pass time as an explicit parameter",
    );
  }
  const value = new Interpreter().run(module, { budgetKind: "handler", ...opts }).value;
  if (!isClosure(value)) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "compiled module must evaluate to a closure (its final expression)",
    );
  }
  return value;
}
