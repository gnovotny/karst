import { workCount, workTimed } from "@karst/crypto/work";
import {
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  childAt,
  childCount,
  declarationLocalNames,
  defaultExportLocalNameV1,
  nativeDataDeclarationParts,
  declarationReferences,
  readsImportMetaEnv,
  someChild,
  walkLexicalScopes,
  GENERATOR_ATOM,
  type CrossHostLinkRequirement,
  type LinkedBinding,
  type NfModule,
  type NfRecordView,
  type NormNode,
} from "@karst/nf-core";
import {
  ClassDecl,
  EnumDecl,
  ClassField,
  ComponentDecl,
  Element,
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  NamespaceImportDecl,
  RouterDeclaration,
  VarDecl,
} from "@karst/nf-core/nodes";

import {
  moduleBindingCell,
  readOnlyAliasCell,
  setCellEpoch,
  swapModuleCellState,
  type BindingCell,
  type ModuleCellState,
} from "./cell";
import { Scope } from "./env";
import { copyStrictCrossingData as strictData, copyStrictOutbound } from "./strict-data";
import { InterpError } from "./errors";
import {
  occurrenceRecordView,
  originalNode,
  relaxedReadSiteOf,
  type RelaxedSourceOccurrence,
} from "./occurrence-view";
import {
  assertionOperand,
  closureParameters,
  createRelaxedInterpreter,
  Interpreter,
  isJsxComponentTag,
  markServerFunction,
  retiredCall,
  shapeHandleConversion,
  type ServerCommitBoundaryV1,
  type RelaxedAmbient,
  type RunResult,
} from "./interp";
import { brandRelaxedMinted, brandStrictMinted, isRelaxedMinted } from "./live-brand";
import {
  GUARD,
  guardRowName,
  LoadLog,
  markGuardRow,
  UpdateGuard,
  UpdateGuardAbort,
  type GuardDescriber,
} from "./update-guard";
import {
  IMPORT_META_ENV_ROW,
  relaxedAmbientActivationValues,
  relaxedAmbientReplacementValues,
} from "./relaxed-ambient";
import type { RelaxedElementScope, RelaxedProfileOptions } from "./relaxed";
import {
  checkCancellation,
  type InvocationFrame,
  type InstanceActivationContext,
} from "./invocation-frame";
import "./slots";
import type { ClosureLifetime, ClosureSlots, InvocationBindingSlots } from "./slots";
import { Closure, functionUsesThis, InvocationBinding, isClosure } from "./values";

export const INTERPRETER_ABI = "interpreter/1" as const;

var closureSlots: (closure: Closure) => ClosureSlots;
var setImportedCallableTarget: (adapter: object, target: Function) => void;
var setInvocationBindingSlots: (binding: InvocationBinding, slots: InvocationBindingSlots) => void;

export function provideInstanceRuntimeSlots(accessors: {
  closureSlots: (closure: Closure) => ClosureSlots;
  setImportedCallableTarget: (adapter: object, target: Function) => void;
  setInvocationBindingSlots: (binding: InvocationBinding, slots: InvocationBindingSlots) => void;
}): void {
  if (closureSlots !== undefined) throw new Error("slots already provided");
  closureSlots = accessors.closureSlots;
  setImportedCallableTarget = accessors.setImportedCallableTarget;
  setInvocationBindingSlots = accessors.setInvocationBindingSlots;
}

export type ExternalExportSlot = Extract<LinkedBinding, { readonly kind: "external-export" }>;

/**
 * How host code calls a closure's exposed callable. `receiver`, the form of
 * every closure: a non-constructible callable that forwards its `this` to
 * `invokeCallable`. The closure that runs (after any in-place update) uses it
 * only when it binds a receiver. `constructor`, the form of a class's
 * constructor closure only (relaxed `ClassDecl`): a constructible `function`
 * that forwards its `this` and `new.target`; called without `new` it refuses
 * with the native `TypeError`. Each closure has one exposed identity.
 */
export type ExposedClosureForm = "receiver" | "constructor";

export interface InstanceEnvironment {
  readonly resolveEnvironment: (slot: string, frame: InvocationFrame) => unknown;
  readonly resolveExternal: (slot: ExternalExportSlot, frame: InvocationFrame) => unknown;
  readonly exposeClosure: (
    closure: Closure,
    frame: InvocationFrame,
    form: ExposedClosureForm,
  ) => unknown;
  readonly importCallable: (callable: Function, frame: InvocationFrame) => unknown;
  /**
   * Ordinary equality (#1010): the function a host-returned value stands for
   * when the environment minted it for one the instance handed out (a
   * revocable outbound handle), else the value itself. Compared, never bound.
   */
  readonly comparedAs?: (value: unknown) => unknown;
  /**
   * Relaxed client projection only: the dispatch
   * cell of one cross-host row, by its exact `CrossHostLinkRequirement.localSlot`.
   * Read on every reference, like an external slot, so the host can gate it.
   * Required when the record carries cross-host rows.
   */
  readonly resolveCrossHost?: (localSlot: string, frame: InvocationFrame) => unknown;
  /** The host's commit boundary around every server function call (application server only). */
  readonly serverCommitBoundary?: ServerCommitBoundaryV1;
  /**
   * The journal of the host registrations a registering row makes (Router's action registry),
   * which lets an in-place update re-run, add or remove a module-scope `action(...)`. Absent, such
   * an update falls back.
   */
  readonly registrations?: RegistrationJournal;
}

/** An instance's journal of host registrations (`InstanceEnvironment.registrations`). */
export interface RegistrationJournal {
  /**
   * An in-place update's attempt starts, the first time its re-run calls a registering row or it
   * discards a registration: a snapshot of the registry. Undefined when there is no registry to
   * journal; the update falls back.
   */
  begin(): RegistrationAttempt | undefined;
  /**
   * A Router `action` call at load made `made`. The journal keeps what its url held before (a
   * library's action, or nothing), which a commit that discards the action gives the url back.
   */
  registered(made: unknown): void;
}

/** What the running revision registered at load, by whether the update discards it. */
export interface RegistrationLedger {
  /** Made by a declaration the update re-evaluates or removes, or by a module it removes. */
  readonly superseded: ReadonlySet<unknown>;
  /** Made by code the update keeps. */
  readonly kept: readonly unknown[];
  /** Made by the update's re-run, in call order: each must be in the registry the journal holds. */
  readonly made: readonly unknown[];
}

/** One in-place update's registrations, undone on a revert and settled on a commit. */
export interface RegistrationAttempt {
  /** The attempt reverts: the registry is again as the snapshot left it. */
  restore(): void;
  /**
   * The re-run ended. A conflict detail when the registry after the commit could differ from a
   * fresh start's: a registration the re-run made or the commit drops shares its key with one kept
   * code made, whose order relative to it a fresh start decides.
   */
  verify(ledger: RegistrationLedger): string | undefined;
  /**
   * The update commits: each url a superseded value the re-run did not replace holds goes back to
   * what it held before the instance registered it.
   */
  commit(superseded: ReadonlySet<unknown>): void;
}

export interface InterpreterInstance {
  readonly invoke: (entryId: string, args: readonly unknown[], frame: InvocationFrame) => RunResult;
  readonly invokeCallable: (
    closure: Closure,
    args: readonly unknown[],
    frame: InvocationFrame,
    crossing: "host" | "external-callback",
  ) => RunResult;
  readonly dispose: () => void;
}

/** One module-level declaration, by module and local name. */
export interface InterpreterDeclarationRef {
  readonly modulePath: string;
  readonly localName: string;
}

/** The declaration a closure is the own value of (`RelaxedInterpreterInstance.declarationOf`). */
export interface ClosureDeclaration extends InterpreterDeclarationRef {
  /** The closure is a `ComponentDecl`'s. */
  readonly component: boolean;
}

/** Where the host call in progress was made (in-place update). */
export interface RelaxedInstanceHostCallSite {
  /** Comma-joined local names of the declaration whose initializer is exactly this call, else null. */
  readonly binding: string | null;
  /**
   * Actual evaluated authored call, always the decoded node (never an occurrence-view copy);
   * repeated structural occurrences require separate source proof.
   */
  readonly callNode: NormNode | null;
  /**
   * The call's position when it is a `Call` or `ChainCall` inside a module-level component
   * (`relaxedReadSiteOf`): its module, the module root its code was evaluated from and the child
   * index path to it, which tells apart equal calls `callNode` cannot. Null for any other call,
   * and without occurrence tracking.
   */
  readonly readSite: RelaxedSourceOccurrence | null;
  readonly modulePath: string | null;
  /**
   * The module-level `let`/`const`/`var` declaration being evaluated, during
   * module initialization or an update's re-evaluation: its module and
   * comma-joined local names. Null otherwise.
   */
  readonly module: {
    readonly modulePath: string;
    readonly declaration: string;
    readonly nodeId: string;
    readonly kind: NormNode["kind"];
  } | null;
  /**
   * The Router query declaration whose constructor or `withLiveRefresh` wrapper is being
   * evaluated, at module level or directly in a component body: its module and node id.
   */
  readonly nativeDeclaration: {
    readonly modulePath: string;
    readonly nodeId: string;
    readonly kind: NormNode["kind"];
  } | null;
  /**
   * The module-level declaration whose own function body lexically contains
   * the call, not the run that reached it; null at module level or when the
   * enclosing module-scope closure is no declaration's own value. Read lazily.
   */
  readonly owner: InterpreterDeclarationRef | null;
}

/**
 * One component run's lifetime (in-place update): the
 * closures a call made with it creates are bound to it, and refuse KST_INTERPRETER_EVALUATION_INVALID
 * once it is retired or the instance is.
 */
export interface RelaxedRunLifetime {
  readonly active: boolean;
  /** Retire the run: an in-place update superseded it. Idempotent. */
  retire(): void;
  /**
   * Retire the run because the update that ran it reverted: a closure or `await` continuation
   * bound to it whose code the running revision still runs keeps running under that code's own
   * lifetime; the update's own code refuses as after `retire` (`Interpreter.released`). No-op
   * once retired.
   */
  revert(): void;
}

/** A relaxed program instance (`src/evaluator/relaxed-entry.ts`). */
export interface RelaxedInterpreterInstance extends InterpreterInstance {
  /** Platform read of an admitted module cell, with the ordinary host crossing and live binding semantics. */
  readonly readBinding: (
    modulePath: string,
    localName: string,
    frame: InvocationFrame,
  ) => RunResult;
  /** `run`: the lifetime the closures this call creates are bound to (`runLifetime`). */
  readonly invoke: (
    entryId: string,
    args: readonly unknown[],
    frame: InvocationFrame,
    run?: RelaxedRunLifetime,
  ) => RunResult;
  /**
   * `receiver`: the `this` host code called the exposed callable with.
   * `newTarget`: the `new.target` of a `constructor`-form callable, undefined
   * when it was called without `new`.
   */
  readonly invokeCallable: (
    closure: Closure,
    args: readonly unknown[],
    frame: InvocationFrame,
    crossing: "host" | "external-callback",
    run?: RelaxedRunLifetime,
    receiver?: unknown,
    newTarget?: unknown,
  ) => RunResult;
  /** A fresh run lifetime of this instance, for `invoke` / `invokeCallable`. */
  readonly runLifetime: () => RelaxedRunLifetime;
  /**
   * The KST_INTERPRETER_EVALUATION_INVALID refusal a call of `closure` meets because the run that
   * created it was retired, or its module left the instance (an update removed it, or a preview
   * that added it ended), while the instance runs; else undefined. A host
   * throws it to its caller instead of entering: the instance keeps running.
   */
  readonly supersededRefusal: (closure: unknown) => InterpError | undefined;
  /** Read synchronously by a host function the instance calls. */
  readonly hostCallSite: () => RelaxedInstanceHostCallSite;
  /**
   * The module-level declaration whose own value `closure` is: a function or
   * component declaration's closure, or the closure a `const name = () => …`
   * (or `function` expression) initializer created. Stays defined for a
   * closure an in-place update replaced. Another declaration holding the same
   * closure (`const Alias = Card`) does not change it.
   */
  readonly declarationOf: (closure: unknown) => ClosureDeclaration | undefined;
  /**
   * The attachment accessor over an element scope this instance captured
   * (`RelaxedJsxHost.attachment`; see `Interpreter.attachmentAccessor`). Issued on demand: nothing
   * is read until a property is.
   */
  readonly attachmentScope: (captured: RelaxedElementScope) => object;
}

export type RelaxedInstanceUpdateRefusalReason =
  | "modules-changed"
  | "module-statement-changed"
  /**
   * A retained module's class declaration changed, was added or removed, a removed module
   * declares a class, or a class's heritage or a static initializer reads a changed value: a held
   * instance keeps its running class's prototype, so the target cannot update in place. An added,
   * changed or removed enum refuses with this reason too.
   */
  | "class-changed"
  /**
   * A load-time write to kept module state would not replay: a module-level statement that
   * declares nothing reads a changed value, or the running or target initializer of a
   * re-evaluated declaration, or the running initializer of a removed one, may write a kept
   * `let`/`var`, object-valued `const`, class with static fields or Router value.
   */
  | "module-state-written"
  | "roster-changed";

/** A running and a target revision compared by declaration name and normalized content id. */
export interface RelaxedInstanceUpdateDiff {
  /** Target declarations whose content changed, or that the target adds. */
  readonly changed: readonly InterpreterDeclarationRef[];
  /** Running declarations the target no longer has. */
  readonly removed: readonly InterpreterDeclarationRef[];
  /**
   * Unchanged declarations that read a changed value binding (a `let`/`const`/
   * `var` whose initializer is not a function), directly or through another
   * such declaration: `const` declarations re-evaluated with the changed ones,
   * and components whose live instances must re-run.
   */
  readonly affected: readonly InterpreterDeclarationRef[];
  /** `let`/`const`/`var` declarations re-evaluated at module scope, as comma-joined names. */
  readonly reevaluated: readonly { readonly modulePath: string; readonly declaration: string }[];
}

/** A value a re-evaluated declaration held before `apply` replaced it. */
export interface RelaxedInstanceReplacedValue extends InterpreterDeclarationRef {
  readonly value: unknown;
}

/**
 * One prepared in-place update. `apply`
 * rebinds changed declarations in their existing cells, redirects each
 * replaced declaration closure to its successor, and re-evaluates changed
 * `let`/`const`/`var` declarations in the target's module order; a throw
 * undoes it before propagating. `revert` restores the running revision
 * exactly; `commit` keeps the target. Unchanged declarations keep their cells
 * and values throughout.
 */
export interface RelaxedInstanceUpdate {
  readonly diff: RelaxedInstanceUpdateDiff;
  /** After `apply`: the initialized values it replaced by re-evaluation, empty before. */
  readonly replaced: readonly RelaxedInstanceReplacedValue[];
  /**
   * Refuses KST_INTERPRETER_EVALUATION_INVALID when the instance no longer runs the revision this update was prepared from.
   * `revision` (a `runLifetime()` of this instance): the lifetime the closures the target's
   * declarations and re-evaluations create are bound to. A revert, or a throwing `apply`,
   * retires it, so a target closure a host kept refuses KST_INTERPRETER_EVALUATION_INVALID instead of running target code
   * against the running revision's bindings; a commit keeps it. Absent, the instance lifetime.
   * A re-run the update guard stops (`update-guard.ts`) rolls back and throws `UpdateGuardAbort`:
   * the update falls back as `module-state-written`.
   */
  apply(
    evaluate: <T>(run: (frame: InvocationFrame) => T) => T,
    revision?: RelaxedRunLifetime,
  ): void;
  /** Restore bindings, synchronously restore host owners, then retire target closures even if restoration throws. */
  revert(restoreOwners?: () => void): void;
  commit(): void;
}

/** Why an in-place update cannot apply: the target needs a fresh instance. */
export interface RelaxedInstanceUpdateRefusal {
  readonly ok: false;
  readonly reason: RelaxedInstanceUpdateRefusalReason;
  readonly detail: string;
}

export type RelaxedInstanceUpdatePreparation =
  | { readonly ok: true; readonly update: RelaxedInstanceUpdate }
  | RelaxedInstanceUpdateRefusal;

/**
 * An update's option-independent plan against the revision its instance ran when it was planned:
 * the verdict, the module and declaration diff and the rows the update
 * rebinds. `preparePlannedInstanceUpdate` consumes it, so a host that asks first whether a target
 * updates in place does not plan the update twice. Opaque.
 */
export interface RelaxedInstanceUpdatePlan {
  readonly target: NfRecordView;
}

export type RelaxedInstanceUpdatePlanning =
  | { readonly ok: true; readonly plan: RelaxedInstanceUpdatePlan }
  | RelaxedInstanceUpdateRefusal;

/** Whether an in-place update would be planned (`probeInstanceUpdate`). */
export type RelaxedInstanceUpdateVerdict = { readonly ok: true } | RelaxedInstanceUpdateRefusal;

/**
 * Options of an in-place update. `changedExternals`: external
 * imports, by importing module and local name, whose host binding was
 * recreated (the application module scope that owns them re-ran). Each is
 * treated as a changed value binding against the running target: `const`
 * declarations and components that read it, directly or through a function
 * declaration, re-evaluate or re-run, so no computation keeps a superseded
 * application value. `let`/`var` cells keep theirs, as in any update.
 */
export interface RelaxedInstanceUpdateOptions {
  readonly changedExternals?: readonly InterpreterDeclarationRef[];
  /** Platform source correspondence requires fresh evaluation of these exact admitted declarations. */
  readonly resetDeclarations?: readonly InterpreterDeclarationRef[];
  /**
   * Environment rows the host's environment change replaced: frozen-data rows of the instance's
   * ambient table by row name (`process` on the server, `import.meta.env` on both projections),
   * each with its new deeply frozen value (`readRelaxedAmbientEnvironment`). Every named row is a
   * changed value, as a `const` an edit changed is: a declaration whose load-time code reads it,
   * directly or through a function it calls, re-evaluates, re-runs or refuses by the rules of any
   * changed value, and on the server a read of `globalThis`, whose record holds `process`, is a
   * read of `process` unless it reads another row by a literal key (`globalThis.crypto`). A
   * function body is not re-run: it reads the new row on its next call.
   * `apply` binds the new rows before it re-evaluates anything; a revert, or a throwing `apply`,
   * binds the replaced ones again. The whole row is the unit: name only a row whose value changed.
   * A name that is no frozen-data row of the table, or a value that is not deeply frozen, fails
   * KST_INTERPRETER_EVALUATION_INVALID.
   */
  readonly changedAmbientRows?: Readonly<Record<string, unknown>>;
}

/**
 * A shared-profile instance's target module profiles and call grants
 * (`RelaxedProfileOptions.moduleProfiles` / `callGrants`). `@karst/nf-interpreter`
 * checks them against the running ones: a retained module keeps its profile.
 */
export interface RelaxedInstanceUpdateProfile {
  readonly moduleProfiles: ReadonlyMap<string, "relaxed" | "strict">;
  readonly callGrants: readonly import("@karst/nf-core").SharedCallGrant[];
}

/**
 * Where a refusal escaped an instance's module initialization: its module, and the index among
 * the module node's statements of the top-level statement evaluating then. A refusal raised in a
 * function another module declares still names the statement that called it.
 */
export interface InitializationSiteV1 {
  readonly modulePath: string;
  /** Absent when no statement was evaluating (allocation, a hoist, an alias). */
  readonly statement?: number;
}

/**
 * The site each thrown value escaped initialization at, by identity, first write wins
 * (`initializationSiteOf`).
 * Known gap: never cleared, so the same object thrown again later (authored code that keeps a caught
 * error and rethrows it from a handler) still names its first site.
 */
const INITIALIZATION_SITES = new WeakMap<object, InitializationSiteV1>();

/** The site `error` escaped an instance's module initialization at; undefined otherwise. */
export function initializationSiteOf(error: unknown): InitializationSiteV1 | undefined {
  return typeof error === "object" && error !== null ? INITIALIZATION_SITES.get(error) : undefined;
}

/**
 * The index in `root` of the statement at `position` of `body`: body statements are root
 * statements in source order, matched as `occurrence-view.ts` matches them.
 */
function rootStatementIndex(
  root: NormNode,
  body: readonly NormNode[],
  position: number,
): number | undefined {
  let index = -1;
  for (let at = 0; at <= position; at += 1) {
    do {
      index += 1;
      if (index >= childCount(root)) return undefined;
    } while (childAt(root, index) !== body[at]);
  }
  return index;
}

const PLANNERS = new WeakMap<
  object,
  (
    target: NfRecordView,
    profile: RelaxedInstanceUpdateProfile | undefined,
  ) => RelaxedInstanceUpdatePlanning
>();
const PROBES = new WeakMap<
  object,
  (
    target: NfRecordView,
    profile: RelaxedInstanceUpdateProfile | undefined,
  ) => RelaxedInstanceUpdateVerdict
>();
/** Each plan's preparation, by plan. */
const PLANS = new WeakMap<
  RelaxedInstanceUpdatePlan,
  {
    readonly instance: object;
    readonly prepare: (options: RelaxedInstanceUpdateOptions) => RelaxedInstanceUpdatePreparation;
  }
>();

/**
 * Plan an in-place update of a relaxed instance to `target`, a linked
 * record of the same external roster (rows compared without image identity:
 * `externalRowKey`), linked against the image the running instance's
 * externals resolve against. A module the target adds is allocated and
 * initialized in the target's order inside the update; a module it drops is
 * removed, and its cells retire when the update commits. Reached only through
 * `src/evaluator/relaxed-entry.ts`.
 */
export function planInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdatePlanning {
  const planner = PLANNERS.get(instance);
  if (planner === undefined) fail("in-place update needs a relaxed program instance");
  workCount("interp.prepare-instance-update.modules", target.modules.length);
  return workTimed("interp.plan-instance-update", () => planner(target, profile));
}

/**
 * `planInstanceUpdate`'s verdict against the instance's last committed revision, also while an
 * update is applied and not yet committed or reverted: the verdict once that update reverts.
 * Plans and changes nothing.
 */
export function probeInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdateVerdict {
  const probe = PROBES.get(instance);
  if (probe === undefined) fail("in-place update needs a relaxed program instance");
  return workTimed("interp.probe-instance-update", () => probe(target, profile));
}

/**
 * Prepare `plan`'s update with `options`. A plan whose instance has since committed another
 * update is planned again against the running revision, so the result is always the one
 * `prepareInstanceUpdate` would return now.
 */
export function preparePlannedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  plan: RelaxedInstanceUpdatePlan,
  options: RelaxedInstanceUpdateOptions = {},
): RelaxedInstanceUpdatePreparation {
  const planned = PLANS.get(plan);
  if (planned === undefined || planned.instance !== instance)
    fail("update plan does not belong to this instance");
  return workTimed("interp.prepare-instance-update", () => planned.prepare(options));
}

/** Plan and prepare an in-place update in one step (`planInstanceUpdate`). */
export function prepareInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  options: RelaxedInstanceUpdateOptions = {},
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdatePreparation {
  const planning = planInstanceUpdate(instance, target, profile);
  return planning.ok ? preparePlannedInstanceUpdate(instance, planning.plan, options) : planning;
}

/** A planned update's option-independent part (`planUpdate`). */
interface UpdateAnalysis {
  readonly target: NfRecordView;
  readonly profile: RelaxedInstanceUpdateProfile | undefined;
  readonly targetModules: ReadonlyMap<string, NfModule>;
  readonly targetRoots: ReadonlyMap<string, NormNode>;
  readonly addedModules: readonly NfModule[];
  readonly removedModules: readonly (readonly [string, ModuleState])[];
  readonly before: RecordRows;
  readonly after: RecordRows;
  /** Retained declarations whose node id changed and every declaration of an added module. */
  readonly contentChanged: ReadonlySet<string>;
  /** The modules holding a `contentChanged` declaration. */
  readonly changedPaths: ReadonlySet<string>;
  /** Running declarations a retained module drops, by module; absent for none. */
  readonly removedByModule: ReadonlyMap<string, readonly string[]>;
}

/** A running module as an update's checks read it (`checkUpdate`). */
type RunningModule = Pick<ModuleState, "relaxed" | "declarations"> & {
  readonly module: Pick<NfModule, "body">;
};

/** A statement's update-guard key and sequence number (`update-guard.ts`). */
interface Sequenced {
  readonly key: string;
  readonly seq: number;
}

interface ModuleState {
  module: NfModule;
  root: NormNode;
  readonly scope: Scope;
  readonly interpreter: Interpreter;
  readonly relaxed: boolean;
  readonly cells: Map<string, BindingCell>;
  readonly declarations: Map<string, NormNode>;
  evaluated: boolean;
}

function fail(detail: string, node?: NormNode): never {
  throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", detail, node);
}

/** A module's namespace keys by export name, to the local each reads: its exports and `default`. */
function namespaceExports(module: NfModule, root: NormNode): ReadonlyMap<string, string> {
  const exports = new Map(module.exports.map((row) => [row.exportName, row.localName]));
  const local = defaultExportLocalNameV1(root);
  if (local !== undefined) exports.set("default", local);
  return exports;
}

/** Whether two namespace key maps are equal. */
function sameNamespace(
  left: ReadonlyMap<string, string> | undefined,
  right: ReadonlyMap<string, string> | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.size !== right.size) return false;
  for (const [key, local] of left) if (right.get(key) !== local) return false;
  return true;
}

function declarationNames(node: NormNode, relaxed: boolean): readonly string[] {
  // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
  return node.kind === "FuncDecl" ||
    node.kind === "InlineServerCallableDecl" ||
    node.kind === "VarDecl" ||
    (relaxed &&
      (node.kind === "ComponentDecl" ||
        node.kind === "ClassDecl" ||
        node.kind === "EnumDecl" ||
        isNativeDataDeclaration(node)))
    ? declarationLocalNames(node)
    : [];
}

/**
 * The locals a module body's value `import * as` declarations bind (relaxed JSX keeps a whole
 * member read of one static, as the compiler does); `undefined` when there are none.
 */
function namespaceImportLocals(body: readonly NormNode[]): ReadonlySet<string> | undefined {
  let locals: Set<string> | undefined;
  for (const node of body) {
    if (
      NamespaceImportDecl.is(node) &&
      node.exported !== true &&
      NamespaceImportDecl.mode(node) === "value"
    )
      (locals ??= new Set()).add(NamespaceImportDecl.local(node));
  }
  return locals;
}

/**
 * Native Router constructors remain constant values of their exact installed library; a core
 * action is the `const` its `action(...)` call initializes.
 */
function isNativeDataDeclaration(node: NormNode): boolean {
  return nativeDataDeclarationParts(node) !== null;
}

/**
 * Module statements other than those initialization executes (relaxed `execModuleBody`):
 * declarations, imports (named and namespace) and erased type declarations.
 */
function isDeclarationOrErased(node: NormNode): boolean {
  return (
    // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
    node.kind === "FuncDecl" ||
    node.kind === "InlineServerCallableDecl" ||
    node.kind === "ComponentDecl" ||
    ImportDecl.is(node) ||
    NamespaceImportDecl.is(node) ||
    node.kind === "SideEffectImport" ||
    node.kind === "TypeAliasDecl" ||
    node.kind === "InterfaceDecl" ||
    node.kind === "FuncOverload" ||
    node.kind === "GlobalAugmentation" ||
    node.kind === "VarDecl" ||
    node.kind === "ClassDecl" ||
    node.kind === "EnumDecl" ||
    node.kind === "CoreActionDecl" ||
    RouterDeclaration.is(node)
  );
}

// Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
const HOISTED_KINDS: ReadonlySet<string> = new Set([
  "FuncDecl",
  "InlineServerCallableDecl",
  "ComponentDecl",
]);

/** A `VarDecl`'s initializer under erased `as` and `!` assertions, or undefined for none. */
function varInitializer(node: NormNode): NormNode | undefined {
  if (!VarDecl.is(node)) return undefined;
  let initializer: NormNode | undefined = VarDecl.init(node);
  for (
    let operand = initializer && assertionOperand(initializer);
    operand !== undefined;
    operand = assertionOperand(operand)
  ) {
    initializer = operand;
  }
  return initializer;
}

/** `const name = () => …` / `function` expression: the declaration owns the closure its initializer creates. */
function closureConstName(node: NormNode): string | undefined {
  if (node.kind !== "VarDecl" || VarDecl.declKind(node) !== "const") return undefined;
  const target = VarDecl.target(node);
  if (target.kind !== "Ident") return undefined;
  const initializer = varInitializer(node);
  return initializer?.kind === "Arrow" || initializer?.kind === "FunctionExpr"
    ? Ident.name(target)
    : undefined;
}

/** A `let`/`const`/`var` whose value is not a function the declaration creates: readers see its value, not a call. */
function isValueDeclaration(node: NormNode): boolean {
  if (isNativeDataDeclaration(node)) return true;
  if (node.kind !== "VarDecl") return false;
  const initializer = varInitializer(node);
  return initializer?.kind !== "Arrow" && initializer?.kind !== "FunctionExpr";
}

const declarationKey = (modulePath: string, localName: string): string =>
  `${modulePath}#${localName}`;

const STATEMENT_KEYS = new WeakMap<
  readonly NormNode[],
  { readonly path: string; readonly keys: ReadonlyMap<NormNode, string> }
>();

/**
 * The update guard's key of each module statement initialization runs (`update-guard.ts`): a
 * declaration by its first name, another statement by its ordinal among them. Hoisted
 * declarations and imports run nothing and have none.
 */
function statementKeys(path: string, body: readonly NormNode[]): ReadonlyMap<NormNode, string> {
  const known = STATEMENT_KEYS.get(body);
  if (known?.path === path) return known.keys;
  const keys = new Map<NormNode, string>();
  let ordinal = 0;
  for (const node of body) {
    if (!isDeclarationOrErased(node)) {
      keys.set(node, `${path}@${ordinal++}`);
      continue;
    }
    if (HOISTED_KINDS.has(node.kind) && !(ComponentDecl.is(node) && ComponentDecl.arrow(node)))
      continue;
    const names = declarationNames(node, true);
    if (names.length > 0) keys.set(node, declarationKey(path, names[0]!));
  }
  STATEMENT_KEYS.set(body, { path, keys });
  return keys;
}

/** Bodies that do not run where they are written. */
const DEFERRED_BODY_KINDS: ReadonlySet<string> = new Set([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "MethodProp",
  "ComputedMethodProp",
  "ClassMethod",
  "ClassComputedMethod",
  "ClassConstructor",
]);

/** Expressions that run other code or write a binding or member where they are evaluated. */
const RUNS_OR_WRITES_KINDS: ReadonlySet<string> = new Set([
  "Call",
  "ChainCall",
  "New",
  "TaggedTemplate",
  "Assign",
  "Update",
  "Await",
  "DynamicImport",
]);

/** Whether evaluating `node` may run other code or write: a call, a write or a component tag. */
function runsOrWrites(node: NormNode): boolean {
  if (RUNS_OR_WRITES_KINDS.has(node.kind)) return true;
  if (Element.is(node) && isJsxComponentTag(Element.tag(node))) return true;
  return someChild(node, childRunsOrWrites);
}

function childRunsOrWrites(child: NormNode | undefined): boolean {
  return child !== undefined && !DEFERRED_BODY_KINDS.has(child.kind) && runsOrWrites(child);
}

/**
 * Whether `node` holds `this` or `super`. In a class static initializer they name the class, or
 * its base, by no free name.
 */
function namesThisOrSuper(node: NormNode): boolean {
  return node.kind === "This" || node.kind === "Super" || someChild(node, childNamesThisOrSuper);
}

function childNamesThisOrSuper(child: NormNode | undefined): boolean {
  return child !== undefined && namesThisOrSuper(child);
}

const JSX_REFERENCES = new WeakMap<NormNode, readonly string[]>();
/** JSX reads its tag's binding too; nested parameters and locals must not become module reads. */
function jsxReferences(node: NormNode): readonly string[] {
  const known = JSX_REFERENCES.get(node);
  if (known !== undefined) return known;
  const names = new Set<string>();
  walkLexicalScopes(
    { kind: "Module", atoms: [], children: [node], id: node.id },
    (child, _bound, _top, _ancestors, shadowed) => {
      if (!Element.is(child)) return;
      const tag = Element.tag(child),
        name = tag.split(".", 1)[0]!;
      if (isJsxComponentTag(tag) && !shadowed(name)) names.add(name);
    },
  );
  const result = Object.freeze([...names]);
  JSX_REFERENCES.set(node, result);
  return result;
}

/** An alias step's importing binding and what it names. */
function aliasTarget(binding: LinkedBinding): string {
  if (binding.kind === "internal-cell")
    return `internal:${binding.to.modulePath}#${binding.to.localName}`;
  if (binding.kind === "environment") return `environment:${binding.slot}`;
  return `external:${externalRowKey(binding)}`;
}

function aliasRows(view: NfRecordView): Map<string, LinkedBinding> {
  const rows = new Map<string, LinkedBinding>();
  for (const step of view.initialization) {
    if (step.kind !== "alias") continue;
    const binding = step.binding;
    if (
      binding.kind === "internal-cell" &&
      binding.from.modulePath === binding.to.modulePath &&
      binding.from.localName === binding.to.localName
    ) {
      continue;
    }
    rows.set(declarationKey(binding.from.modulePath, binding.from.localName), binding);
  }
  return rows;
}

/**
 * An external-export row as an in-place update compares it: the importing
 * binding, the target partition, module and export, and the call ABI. The
 * module is part of the row because two modules may export one name
 * and a host may place both in one partition (a program
 * and the application server have one ESM partition; the application client has
 * one per ESM module). An import retargeted to the other module is another
 * row, so the update refuses (`roster-changed`). Updating in place would
 * keep every value already computed from the first module's export, and on
 * a program client mount, which binds a slot once, the cell itself. The
 * target's image id is left out, as the linker's own binding key leaves it out:
 * every accepted source edit changes it, and the running
 * instance's external cells already resolve against the image its host
 * follows (a client mount rebinds to each qualified successor image; a server
 * activation serves one image). The host issues the target for that same
 * image and refuses another (`image-mismatch`), so equal rows name the same
 * live exports. Whether a changed export is still compatible is the verdict's
 * question, not this one.
 */
function externalRowKey(binding: ExternalExportSlot): string {
  return JSON.stringify([
    binding.from.modulePath,
    binding.from.localName,
    binding.target.kind,
    binding.target.partitionId,
    binding.targetModulePath,
    binding.exportName,
    binding.callAbi,
  ]);
}

/**
 * A record view's rows an update compares and resolves names through. Derived once per view
 * object: the running revision was the previous update's target.
 */
interface RecordRows {
  readonly aliases: Map<string, LinkedBinding>;
  /** External-export row keys (`externalRowKey`), sorted. */
  readonly externals: readonly string[];
  readonly crossHost: Map<string, CrossHostLinkRequirement>;
  /** The declaration key a module's name resolves to through internal-cell aliases. */
  readonly resolve: (path: string, name: string) => string;
  /** The modules whose internal-cell imports resolve to each declaration key. */
  readonly importers: ReadonlyMap<string, readonly string[]>;
  /** The import row (specifier and imported name) a module binding names, from the record. */
  readonly imported: (key: string) => NfImportRow | undefined;
}

type NfImportRow = NfRecordView["project"]["files"][number]["imports"][number];

const RECORD_ROWS = new WeakMap<NfRecordView, RecordRows>();

function recordRows(view: NfRecordView): RecordRows {
  const known = RECORD_ROWS.get(view);
  if (known !== undefined) return known;
  const aliases = aliasRows(view);
  const resolve = (path: string, name: string): string => {
    let key = declarationKey(path, name);
    for (let hops = 0; hops < aliases.size; hops++) {
      const alias = aliases.get(key);
      if (alias?.kind !== "internal-cell") break;
      key = declarationKey(alias.to.modulePath, alias.to.localName);
    }
    return key;
  };
  const importers = new Map<string, string[]>();
  for (const binding of aliases.values()) {
    if (binding.kind !== "internal-cell") continue;
    const key = resolve(binding.from.modulePath, binding.from.localName);
    const paths = importers.get(key) ?? [];
    paths.push(binding.from.modulePath);
    importers.set(key, paths);
  }
  let imports: Map<string, NfImportRow> | undefined;
  const imported = (key: string): NfImportRow | undefined =>
    (imports ??= new Map(
      view.project.files.flatMap((file) =>
        file.imports.map((row) => [declarationKey(file.path, row.local), row] as const),
      ),
    )).get(key);
  const rows: RecordRows = {
    imported,
    aliases,
    externals: view.bindings
      .flatMap((binding) => (binding.kind === "external-export" ? [externalRowKey(binding)] : []))
      .sort(),
    crossHost: crossHostRows(view),
    resolve,
    importers,
  };
  RECORD_ROWS.set(view, rows);
  return rows;
}

/**
 * The listed function (reactive factory or registering row) or namespace of builders an import row
 * names, if it names one.
 */
function factoryBinding(view: NfRecordView, binding: LinkedBinding): string | undefined {
  const row = recordRows(view).imported(
    declarationKey(binding.from.modulePath, binding.from.localName),
  );
  return row === undefined ? undefined : guardRowName(row.specifier, row.imported);
}

function sameExternalRows(left: RecordRows, right: RecordRows): boolean {
  const a = left.externals;
  const b = right.externals;
  return a.length === b.length && a.every((row, index) => row === b[index]);
}

function moduleMutable(node: NormNode): boolean {
  // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
  return (
    node.kind === "FuncDecl" ||
    node.kind === "InlineServerCallableDecl" ||
    node.kind === "ComponentDecl" ||
    (node.kind === "VarDecl" && VarDecl.declKind(node) === "let")
  );
}

/**
 * A module-level function declaration's closure. Relaxed mode
 * (`relaxed`) evaluates `async` functions, including an async `"use server"`
 * root (`[name, server, async]`), as async closures, and sync generators. Ordinary
 * linked NF refuses a client async function and, as before, runs an async
 * `"use server"` root synchronously (#981).
 */
function closureFor(
  node: NormNode,
  scope: Scope,
  lifetime: ClosureLifetime,
  relaxed: boolean,
): Closure {
  // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
  let name: string;
  let kind: "async" | "generator" | undefined;
  if (FuncDecl.is(node)) {
    name = FuncDecl.name(node);
    const flavor = FuncDecl.flavor(node);
    // A `"use server"` root's flavor follows its tier marker: it is never refused here (#981).
    const unmarked = FuncDecl.serverTier(node) ? undefined : flavor;
    kind =
      relaxed && flavor === ASYNC_ATOM
        ? "async"
        : relaxed && unmarked === GENERATOR_ATOM
          ? "generator"
          : undefined;
    if (
      ((unmarked === ASYNC_ATOM || unmarked === GENERATOR_ATOM) && !relaxed) ||
      unmarked === ASYNC_GENERATOR_ATOM
    ) {
      fail(
        `${unmarked} function cannot be evaluated on the interpreted tier: async and ` +
          "generator forms run only on an admitted compiled module vehicle",
        node,
      );
    }
  } else if (InlineServerCallableDecl.is(node)) {
    name = InlineServerCallableDecl.name(node);
  } else {
    fail(`cannot hoist ${node.kind} as a function`, node);
  }
  const { params, paramNodes } = closureParameters(FunctionLike.params(node));
  const closure = new Closure(
    params,
    FunctionLike.body(node),
    scope,
    name,
    paramNodes,
    lifetime,
    kind,
    relaxed && functionUsesThis(node) ? "call" : undefined,
    kind === "async",
  );
  // A `"use server"` declaration, top-level or inline, carries its own commit directive.
  if ((FuncDecl.is(node) && FuncDecl.serverTier(node)) || InlineServerCallableDecl.is(node))
    markServerFunction(closure, FunctionLike.body(node));
  return closure;
}

function relaxedAmbient(profile: RelaxedProfileOptions): RelaxedAmbient {
  const table = profile.ambient.table;
  const hostValues = relaxedAmbientActivationValues(table, profile.ambient.values);
  if (typeof hostValues === "string") fail(hostValues);
  return { table, hostValues };
}

function invocationBinding(
  binding: Exclude<LinkedBinding, { readonly kind: "internal-cell" }>,
  environment: InstanceEnvironment,
  ordinary: boolean,
  /** The listed function or namespace the import row names (`update-guard.ts`, `guardRowName`). */
  factory?: string,
): InvocationBinding {
  const symbolic = new InvocationBinding();
  setInvocationBindingSlots(symbolic, {
    kind: binding.kind === "environment" ? "environment" : "external",
    resolve(frame) {
      let value =
        binding.kind === "environment"
          ? environment.resolveEnvironment(binding.slot, frame)
          : environment.resolveExternal(binding, frame);
      if (typeof value === "function") {
        // The ordinary crossing checks the adapter; the function it wraps is
        // checked here, before wrapping hides a program-minted handle.
        if (ordinary && isRelaxedMinted(value)) {
          throw new InterpError(
            "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
            "a value minted by a relaxed program instance cannot cross into ordinary interpreted execution",
          );
        }
        const adapter = environment.importCallable(value, frame);
        if (
          adapter !== value &&
          (typeof adapter === "function" || (typeof adapter === "object" && adapter !== null))
        ) {
          setImportedCallableTarget(adapter, value);
        }
        // Only a guarded window records factories (a factory resolved later costs a fallback).
        if (factory !== undefined && GUARD.active !== undefined) {
          markGuardRow(value, factory);
          markGuardRow(adapter, factory);
        }
        value = adapter;
      } else if (
        factory !== undefined &&
        GUARD.active !== undefined &&
        typeof value === "object" &&
        value !== null
      )
        // A namespace row's namespace: its builders are marked once.
        markGuardRow(value, factory);
      return value;
    },
  });
  return symbolic;
}

/**
 * One cross-host row's binding: the client
 * local names the server entry `link.entryId`, reached only through the host's
 * `resolveCrossHost(link.localSlot)` cell, by exact slot and never by name. The
 * cell is resolved on every read so the host gates each reference. What
 * interpreted code sees is one function per server entry for the instance
 * (`byEntry`), as a compiled `"use server"` declaration is one module-scope
 * reference every importer shares; it refuses once this instance is disposed,
 * so a cell the instance handed to application code cannot dispatch for a
 * retired instance. Rows of one entry may resolve to distinct cells (an
 * application client binds each caller unit's stubs, and a re-landed caller binds
 * new ones): the shared function dispatches through the cell its latest read
 * resolved. A cell never serves two live entries (`cellEntries`).
 *
 * `lifetime` is the instance's, or an in-place update's revision lifetime for
 * a row the update binds. An update that commits supersedes the calls of the
 * entries its target no longer names: a held one refuses KST_INTERPRETER_EVALUATION_INVALID
 * (`superseded-run`) instead of dispatching an entry the running revision
 * does not have.
 */
function crossHostBinding(
  held: CrossHostLinkHolder,
  resolveCrossHost: NonNullable<InstanceEnvironment["resolveCrossHost"]>,
  lifetime: ClosureLifetime,
  byEntry: Map<string, CrossHostCall>,
  cellEntries: WeakMap<Function, string>,
  initializing: () => boolean,
): InvocationBinding {
  const symbolic = new InvocationBinding();
  setInvocationBindingSlots(symbolic, {
    kind: "external",
    resolve(frame) {
      const link = held.link;
      const cell = resolveCrossHost(link.localSlot, frame);
      if (typeof cell !== "function")
        fail(`cross-host resolver returned no callable for ${link.localSlot}`);
      const served = cellEntries.get(cell);
      if (served !== undefined && served !== link.entryId && byEntry.has(served)) {
        fail(`cross-host cell of ${served} resolved for ${link.entryId}`);
      }
      cellEntries.set(cell, link.entryId);
      const existing = byEntry.get(link.entryId);
      if (existing !== undefined) {
        existing.cell = cell;
        return existing.call;
      }
      const entry: CrossHostCall = {
        cell,
        superseded: false,
        call: (...args: unknown[]): unknown => {
          if (initializing())
            fail("cross-host invocation during module initialization is unsupported");
          if (!lifetime.active) fail(lifetime.refusal ?? "interpreter instance is retired");
          if (entry.superseded) {
            fail(
              `interpreted callable is retired: an in-place update superseded server entry ${held.link.entryId} (superseded-run)`,
            );
          }
          return Reflect.apply(entry.cell, undefined, args);
        },
      };
      // Router keys an action by its source's `url` (`useAction(action(save))`, `useSubmissions`):
      // the shared function keeps the server reference's, as compiled code passes the reference.
      const url: unknown = (cell as { readonly url?: unknown }).url;
      if (typeof url === "string") Object.defineProperty(entry.call, "url", { value: url });
      brandRelaxedMinted(entry.call);
      shapeHandleConversion(entry.call);
      byEntry.set(link.entryId, entry);
      return entry.call;
    },
  });
  return symbolic;
}

/**
 * The link a cross-host binding resolves through. An in-place update that changes only the
 * entry id of a link that goes by server reference ({@link retargetsCall}) replaces `link` here,
 * so cells and calls readers already hold keep working.
 */
interface CrossHostLinkHolder {
  link: CrossHostLinkRequirement;
}

/**
 * Whether `next` names the same server function through the same slot as `running`, on an
 * application operation link, with only its entry id or server reference changed: a server body
 * edit (`operationVersion` moves with the declaration). The client code that holds the call is
 * unchanged and an application cell names its server callable by a version-free key, reading the
 * reference id from the release's identity table at dispatch, so the call keeps its identity, as a
 * compiled `"use server"` export does: its readers need not re-run. The call moves to the target's
 * cell for the slot, so the host gates it as it gates a fresh read. A program link resolves by
 * entry id and rebinds; a query link rebinds too (its declaration re-evaluates through the host's
 * query correlation whatever its row does).
 */
function retargetsCall(running: CrossHostLinkRequirement, next: CrossHostLinkRequirement): boolean {
  if (running.call?.kind !== "operation" || next.call?.kind !== "operation") return false;
  const place = (link: CrossHostLinkRequirement) =>
    JSON.stringify({ ...link, entryId: "", call: undefined });
  return place(running) === place(next);
}

/** One server entry's call as interpreted code sees it (`crossHostBinding`). */
interface CrossHostCall {
  /** The host cell the entry's latest read resolved. */
  cell: Function;
  readonly call: (...args: unknown[]) => unknown;
  superseded: boolean;
}

/** Cross-host rows by importing binding (`modulePath#localName`). */
function crossHostRows(view: NfRecordView): Map<string, CrossHostLinkRequirement> {
  return new Map(
    (view.partition?.crossHostLinks ?? []).map((link) => [
      declarationKey(link.importingModulePath, link.localName),
      link,
    ]),
  );
}

/** Supersede and forget every entry call `keep` does not name. */
function supersedeCrossHostCalls(
  byEntry: Map<string, CrossHostCall>,
  keep: ReadonlySet<string>,
): void {
  for (const [entryId, entry] of byEntry) {
    if (keep.has(entryId)) continue;
    entry.superseded = true;
    byEntry.delete(entryId);
  }
}

/**
 * The default program initialization frame: the activation's own meter,
 * allocation hook and cancellation, and no invocation-bound values.
 */
function activationFrame(activation: InstanceActivationContext): InvocationFrame {
  return Object.freeze({
    instanceId: "program-activation",
    requestId: "program-activation",
    capabilities: Object.freeze({}),
    meter: activation.meter,
    ...(activation.alloc === undefined ? {} : { alloc: activation.alloc }),
    cancelled: activation.cancelled,
  });
}

/**
 * Ordinary interpreter instantiation: frozen inputs, copied results, recoded throws. Not the strict
 * isolation boundary: a host callable stays callable here, in a result or a callback argument. A
 * host that runs strict code it does not trust instantiates through `instantiateSharedInterpreter`,
 * whose `strict-data/v1` adapter refuses executables.
 */
export function instantiateInterpreter(
  view: NfRecordView,
  environment: InstanceEnvironment,
  activation: InstanceActivationContext,
): InterpreterInstance {
  return instantiateView(view, environment, activation, undefined);
}

/**
 * Shared by ordinary instantiation (`relaxed` undefined) and the relaxed
 * entry. Not exported from the package index: only the
 * internal `src/evaluator/relaxed-entry.ts` module reaches the relaxed branch.
 */
export function instantiateView(
  admitted: NfRecordView,
  environment: InstanceEnvironment,
  activation: InstanceActivationContext,
  relaxed: RelaxedProfileOptions | undefined,
): RelaxedInterpreterInstance {
  // Runtime tracking evaluates the occurrence view (`occurrence-view.ts`), else the admitted record view.
  const occurrences = relaxed?.occurrences === true;
  const view = occurrences ? occurrenceRecordView(admitted) : admitted;
  const lifetime: ClosureLifetime = { active: true };
  /** The ambient table and the instance's current row values; an update replaces frozen-data rows. */
  const ambient = relaxed === undefined ? undefined : relaxedAmbient(relaxed);
  const interpreter =
    relaxed === undefined
      ? new Interpreter(undefined, environment.comparedAs)
      : createRelaxedInterpreter({
          profile: relaxed,
          lifetime,
          exposeClosure: (closure, frame, form) =>
            environment.exposeClosure(closure, frame, form ?? "receiver"),
          ambient: ambient!,
          ...(relaxed.invokeHost === undefined
            ? {}
            : {
                invokeHost: (callable, args, invoke, site) =>
                  relaxed.invokeHost!(callable, args, invoke, instanceHostCallSite(site)),
              }),
        });
  const strictInterpreter =
    relaxed?.moduleProfiles === undefined
      ? interpreter
      : new Interpreter(undefined, environment.comparedAs);
  // Server function calls of both profiles cross the host's commit boundary.
  interpreter.setServerCommitBoundary(environment.serverCommitBoundary);
  strictInterpreter.setServerCommitBoundary(environment.serverCommitBoundary);
  /** The running revision's module profiles and call grants; an in-place update replaces them. */
  let moduleProfiles = relaxed?.moduleProfiles;
  let callGrants = relaxed?.callGrants;
  const profileRelaxed = (
    profiles: ReadonlyMap<string, "relaxed" | "strict"> | undefined,
    path: string,
  ): boolean => relaxed !== undefined && (profiles?.get(path) ?? "relaxed") === "relaxed";
  const moduleRelaxed = (path: string): boolean => profileRelaxed(moduleProfiles, path);
  const moduleInterpreter = (path: string): Interpreter =>
    moduleRelaxed(path) ? interpreter : strictInterpreter;
  const modules = new Map<string, ModuleState>();
  const allCells: BindingCell[] = [];
  /** Module declaration cell → its declaration's `path#name`, set where the cell is made. */
  const cellOwners = new WeakMap<object, string>();

  const checkCancelled = (): void => {
    checkCancellation(activation.cancelled, "interpreter activation cancelled");
  };

  const moduleByPath = new Map(view.modules.map((module) => [module.path, module]));
  const rootByPath = new Map(view.project.files.map((file) => [file.path, file.module]));

  /** One namespace per `import()` target, made on its first `import()`. */
  const namespaces = new Map<string, object>();
  interpreter.setDynamicImport((scope, specifier, node) => {
    const importer = [...modules.values()].find((state) => scope.isWithin(state.scope));
    const path = importer?.module.dynamicImports?.find(
      (row) => row.specifier === specifier,
    )?.modulePath;
    const target = path === undefined ? undefined : modules.get(path);
    if (path === undefined || target === undefined)
      fail(`import(${JSON.stringify(specifier)}) names no linked module`, node);
    if (!target.relaxed) fail(`import() of strict module ${path}`, node);
    let namespace = namespaces.get(path);
    if (namespace === undefined) {
      const exports = namespaceExports(target.module, target.root);
      // The cells of the running revision: an in-place update keeps the export list.
      namespace = interpreter.moduleNamespace(
        [...exports.keys()],
        (key) => modules.get(path)?.cells.get(exports.get(key)!),
        node,
      );
      namespaces.set(path, namespace);
    }
    return namespace;
  });

  let entries = new Map(view.entries.map((entry) => [entry.entryId, entry]));
  let disposed = false;
  /** The running revision; an in-place update replaces it. */
  let current = view;
  /** Updates committed so far: a plan describes the revision that ran when it was made. */
  let committed = 0;
  /** The last committed revision and its module profiles, which `probeUpdate` checks against. */
  let committedRevision = { view, moduleProfiles };
  /** The closure each declaration last installed as its own value, by `modulePath#name`. */
  const declarationClosures = new Map<string, Closure>();
  const closureDeclarations = new WeakMap<Closure, ClosureDeclaration>();
  /** The module whose statements are being evaluated (`hostCallSite`). */
  let evaluatingModule: string | undefined;
  const instanceHostCallSite = (
    site: import("./interp").RelaxedHostCallSite,
  ): RelaxedInstanceHostCallSite => {
    const modulePath =
      site.callScope === null
        ? evaluatingModule
        : [...modules].find(([, state]) => site.callScope!.isWithin(state.scope))?.[0];
    const statement = site.moduleStatement;
    const callScope = site.callScope;
    return {
      binding: site.binding,
      // Hosts see the decoded node; an occurrence view copy stays inside the evaluator.
      callNode: occurrences ? originalNode(site.callNode) : site.callNode,
      readSite: occurrences ? relaxedReadSiteOf(site.callNode) : null,
      modulePath: modulePath ?? null,
      module:
        statement === null ||
        (statement.kind !== "VarDecl" && !isNativeDataDeclaration(statement)) ||
        evaluatingModule === undefined
          ? null
          : {
              modulePath: evaluatingModule,
              declaration: declarationLocalNames(statement).join(","),
              nodeId: statement.id,
              kind: statement.kind,
            },
      nativeDeclaration:
        site.nativeDeclaration === null
          ? null
          : modulePath === undefined
            ? fail(
                "a native data declaration's host call has no declaring module",
                site.nativeDeclaration,
              )
            : { modulePath, nodeId: site.nativeDeclaration.id, kind: site.nativeDeclaration.kind },
      get owner(): InterpreterDeclarationRef | null {
        const closure = callScope === null ? undefined : interpreter.lexicalClosureOf(callScope);
        const owner = closure === undefined ? undefined : closureDeclarations.get(closure);
        return owner === undefined
          ? null
          : { modulePath: owner.modulePath, localName: owner.localName };
      },
    };
  };
  let updating = false;
  /** The evaluator of the module whose scope holds `closure`; undefined once that module left. */
  const moduleInterpreterOf = (closure: Closure): Interpreter | undefined => {
    const env = closureSlots(closure).env;
    for (const state of modules.values()) if (env.isWithin(state.scope)) return state.interpreter;
    return undefined;
  };
  const interpreterOf = (closure: Closure): Interpreter =>
    moduleInterpreterOf(closure) ?? fail("closure has no module evaluator");
  const expose = (
    closure: Closure,
    frame: InvocationFrame,
    form: ExposedClosureForm = "receiver",
  ): unknown => {
    const value = environment.exposeClosure(closure, frame, form);
    if (
      relaxed?.moduleProfiles !== undefined &&
      interpreterOf(closure) === strictInterpreter &&
      (typeof value === "function" || (typeof value === "object" && value !== null))
    ) {
      // The adapter does not walk a branded callable, so nothing may be planted on it.
      brandStrictMinted(Object.freeze(value));
    }
    return value;
  };
  /** What a host call of `evaluator` passes: a strict module of a shared instance receives only data. */
  const callArguments = (evaluator: Interpreter, args: readonly unknown[]): readonly unknown[] =>
    relaxed?.moduleProfiles !== undefined && evaluator === strictInterpreter
      ? strictData(args)
      : args;
  const profileAdapters = new Map<string, WeakMap<Closure, Function>>();
  const crossProfileCell = (
    binding: Extract<LinkedBinding, { kind: "internal-cell" }>,
    target: BindingCell,
  ): BindingCell => {
    if (moduleRelaxed(binding.from.modulePath) === moduleRelaxed(binding.to.modulePath))
      return readOnlyAliasCell(target);
    const symbolic = new InvocationBinding();
    setInvocationBindingSlots(symbolic, {
      kind: "external",
      resolve(_frame) {
        const value = target.read();
        if (!isClosure(value))
          return moduleRelaxed(binding.to.modulePath)
            ? strictData(value)
            : copyStrictOutbound(value);
        if (!moduleRelaxed(binding.from.modulePath)) {
          const grant = callGrants?.find(
            (row) =>
              row.from.modulePath === binding.from.modulePath &&
              row.from.localName === binding.from.localName &&
              row.to.modulePath === binding.to.modulePath &&
              row.to.localName === binding.to.localName,
          );
          if (grant === undefined)
            throw new InterpError(
              "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
              "strict call into relaxed execution has no exact host grant",
            );
        }
        const key = declarationKey(binding.from.modulePath, binding.from.localName);
        const adapters = profileAdapters.get(key) ?? new WeakMap<Closure, Function>();
        profileAdapters.set(key, adapters);
        const known = adapters.get(value);
        if (known !== undefined) return known;
        const intoRelaxed = moduleRelaxed(binding.to.modulePath);
        const owner = moduleInterpreter(binding.to.modulePath);
        const adapter = (...args: unknown[]) =>
          relaxed!.enter((currentFrame) => {
            if (!lifetime.active) fail("interpreter instance is retired");
            checkCancellation(currentFrame.cancelled, "cross-profile invocation cancelled");
            const result = owner.callClosureInFrame(
              value,
              intoRelaxed ? copyStrictOutbound(args) : strictData(args),
              currentFrame,
              (nested, form) => expose(nested, currentFrame, form),
            ).value;
            return intoRelaxed ? strictData(result) : copyStrictOutbound(result);
          });
        // Relaxed code reads the function's own `name` and `length`, and converting it refuses.
        owner.shapeExposedHandle(adapter, value);
        adapters.set(value, adapter);
        return adapter;
      },
    });
    const cell = moduleBindingCell(false);
    cell.initialize(symbolic);
    allCells.push(cell);
    return readOnlyAliasCell(cell);
  };

  /**
   * Record `closure` as the declaration's own value. A closure keeps the
   * declaration that first owned it: it was created for that one.
   */
  const recordDeclarationClosure = (
    modulePath: string,
    localName: string,
    closure: Closure,
    component: boolean,
  ): void => {
    declarationClosures.set(declarationKey(modulePath, localName), closure);
    if (!closureDeclarations.has(closure)) {
      closureDeclarations.set(closure, Object.freeze({ modulePath, localName, component }));
    }
  };

  /**
   * After a module's evaluation: `const name = () => …` declarations and arrow components own the
   * closure their statement created. A `const` holding another value's closure
   * (`const Alias = Card`, `const X = factory()`) owns none.
   */
  const recordConstClosures = (
    modulePath: string,
    state: ModuleState,
    nodes: Iterable<NormNode>,
  ): void => {
    for (const node of nodes) {
      if (ComponentDecl.is(node) && ComponentDecl.arrow(node)) {
        const value = state.cells.get(ComponentDecl.name(node))?.read();
        if (isClosure(value))
          recordDeclarationClosure(modulePath, ComponentDecl.name(node), value, true);
        continue;
      }
      const name = closureConstName(node);
      if (name === undefined) continue;
      const value = state.cells.get(name)?.read();
      if (isClosure(value)) recordDeclarationClosure(modulePath, name, value, false);
    }
  };

  // Cross-host rows exist only on a program client projection, whose
  // instantiation (`@karst/nf-interpreter/shared-instance`) refuses a missing
  // resolver with KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING first; these guards stay defensive.
  const crossHostByModule = new Map<string, CrossHostLinkRequirement[]>();
  // Hand-built test views may omit the partition.
  for (const link of view.partition?.crossHostLinks ?? []) {
    const rows = crossHostByModule.get(link.importingModulePath) ?? [];
    rows.push(link);
    crossHostByModule.set(link.importingModulePath, rows);
  }
  const resolveCrossHost = environment.resolveCrossHost;
  const crossHostCalls = new Map<string, CrossHostCall>();
  const crossHostCellEntries = new WeakMap<Function, string>();
  /** The link each cross-host local resolves through, by importing binding. */
  const crossHostHolders = new Map<string, CrossHostLinkHolder>();
  if (crossHostByModule.size > 0 && (relaxed === undefined || resolveCrossHost === undefined)) {
    fail("cross-host links need the relaxed entry and an environment cross-host resolver");
  }

  // Built before initialization: a relaxed host that calls an exposed closure
  // back during initialization reaches `invokeCallable` through
  // `RelaxedProfileOptions.initialize`. Entries wait for initialization.
  let initializing = true;
  /** Run lifetimes this instance minted (`runLifetime`). */
  const runLifetimes = new WeakSet<object>();
  const runOf = (run: RelaxedRunLifetime | undefined): ClosureLifetime | undefined => {
    if (run === undefined) return undefined;
    if (relaxed === undefined || !runLifetimes.has(run))
      fail("run lifetime does not belong to this instance");
    return run as RelaxedRunLifetime & ClosureLifetime;
  };
  /** One lifetime of this instance; `refusal` is the KST_INTERPRETER_EVALUATION_INVALID detail once it is retired. */
  const mintLifetime = (refusal: string): RelaxedRunLifetime & ClosureLifetime => {
    let retired = false;
    let reverted = false;
    const run: RelaxedRunLifetime & ClosureLifetime = {
      get active() {
        return lifetime.active && !retired;
      },
      set active(_value: boolean) {
        fail("a run lifetime ends only through retire()");
      },
      get refusal() {
        return lifetime.active ? refusal : undefined;
      },
      get reverted() {
        return reverted;
      },
      retire(): void {
        retired = true;
      },
      revert(): void {
        if (retired) return;
        retired = reverted = true;
      },
    };
    runLifetimes.add(run);
    return Object.freeze(run);
  };
  /** A retired lifetime a closure of a module that left the instance is refused under. */
  const departed = (refusal: string): RelaxedRunLifetime & ClosureLifetime => {
    const left = mintLifetime(refusal);
    left.retire();
    return left;
  };
  const removedModule = departed(
    "interpreted callable is retired: an in-place update removed the module that created it (superseded-run)",
  );
  const revertedModule = departed(
    "interpreted callable is retired: the preview or update attempt that added the module that created it ended (superseded-run)",
  );
  /** Each module scope that left the instance, with the lifetime its closures are refused under. */
  const departedScopes = new WeakMap<Scope, RelaxedRunLifetime & ClosureLifetime>();
  const DECLARATION_REFUSAL =
    "interpreted callable is retired: an in-place update re-evaluated or replaced the module declaration that created it (superseded-run)";
  /**
   * Each module `let`/`const`/`var` declaration's lifetime, by `declarationKey`: closures its
   * initializer created (directly or in calls it made) are bound to it. An in-place update that
   * re-evaluates, replaces or removes the declaration retires it when it commits, so such a
   * closure an application kept cannot run the superseded revision's code. The declaration's own
   * closure (`const f = () => …`) keeps working through its redirect to the successor.
   */
  const declarationLifetimes = new Map<string, RelaxedRunLifetime>();
  const declarationLifetime = (
    modulePath: string,
    statement: NormNode,
    into: Map<string, RelaxedRunLifetime>,
  ) => {
    const run = mintLifetime(DECLARATION_REFUSAL);
    for (const name of declarationNames(statement, true))
      into.set(declarationKey(modulePath, name), run);
    return run;
  };
  const instance: RelaxedInterpreterInstance = {
    readBinding(modulePath, localName, frame): RunResult {
      if (disposed) fail("interpreter instance is retired");
      if (initializing) fail("interpreter binding read during initialization");
      checkCancellation(frame.cancelled, "interpreter binding read cancelled");
      const state = modules.get(modulePath);
      if (state === undefined || !state.cells.has(localName))
        fail(`unknown interpreter binding ${modulePath}#${localName}`);
      // This getter belongs to the platform, never to serialized authored NF or its
      // origin roster. Evaluating its reference through the owning evaluator keeps
      // invocation imports, nested callbacks and strict result copying on the same
      // host boundary as an admitted entry. Its lifetime is this instance's.
      const reference: NormNode = {
        kind: "Ident",
        id: state.root.id,
        atoms: [localName],
        children: [],
      };
      const getter = new Closure([], reference, state.scope, undefined, [], lifetime);
      return state.interpreter.callClosureInFrame(getter, [], frame, (nested, form) =>
        expose(nested, frame, form),
      );
    },
    invoke(entryId, args, frame, run): RunResult {
      if (disposed) fail("interpreter instance is retired");
      if (initializing) fail(`interpreter entry ${entryId} invoked during initialization`);
      checkCancellation(frame.cancelled, "interpreter invocation cancelled");
      const entry = entries.get(entryId);
      if (entry === undefined) fail(`unknown interpreter entry ${entryId}`);
      const state = modules.get(entry.target.modulePath);
      const cell = state?.cells.get(entry.target.localName);
      if (cell === undefined) {
        fail(
          `entry references unknown binding ${entry.target.modulePath}#${entry.target.localName}`,
        );
      }
      const closure = cell.read();
      if (!isClosure(closure)) {
        fail(`interpreter entry ${entryId} does not resolve to an interpreted closure`);
      }
      // Access through this module's bound slot is intentional: direct linked
      // entry uses the exact closure body as the host-boundary locus while the
      // interpreter keeps all nested calls on its private invocation path.
      closureSlots(closure);
      const result = state!.interpreter.callClosureInFrame(
        closure,
        callArguments(state!.interpreter, args),
        frame,
        (nested, form) => expose(nested, frame, form),
        runOf(run),
      );
      return result;
    },
    invokeCallable(closure, args, frame, crossing, run, receiver, newTarget): RunResult {
      if (disposed) fail("interpreter instance is retired");
      const owner = isClosure(closure) ? closureSlots(closure).lifetime : undefined;
      if (owner === undefined || (owner !== lifetime && !runLifetimes.has(owner))) {
        fail("interpreted callable does not belong to this instance");
      }
      const runLifetime = runOf(run);
      checkCancellation(frame.cancelled, "interpreter invocation cancelled");
      const exposeClosure = (nested: Closure, form?: ExposedClosureForm): unknown =>
        expose(nested, frame, form);
      if (crossing !== "host" && crossing !== "external-callback") {
        fail(`unknown linked callable crossing ${String(crossing)}`);
      }
      const evaluator = interpreterOf(closure);
      const crossed = callArguments(evaluator, args);
      // A class's constructor closure runs only as `[[Construct]]`; without `new` it refuses.
      if (newTarget !== undefined || evaluator.isClassConstructor(closure))
        return evaluator.constructInFrame(
          closure,
          crossed,
          frame,
          exposeClosure,
          runLifetime,
          newTarget,
        );
      return evaluator.callClosureInFrame(
        closure,
        crossed,
        frame,
        exposeClosure,
        runLifetime,
        receiver,
        crossing === "external-callback",
      );
    },
    runLifetime(): RelaxedRunLifetime {
      if (relaxed === undefined) fail("run lifetimes are a relaxed input");
      if (disposed) fail("interpreter instance is retired");
      return mintLifetime(
        "interpreted callable is retired: an in-place update superseded the component run that created it (superseded-run)",
      );
    },
    supersededRefusal(closure: unknown): InterpError | undefined {
      // A replaced declaration closure runs its successor: judge the closure that runs.
      if (!isClosure(closure)) return undefined;
      const evaluator = moduleInterpreterOf(closure);
      if (evaluator === undefined) {
        if (!lifetime.active) return undefined;
        // Its module left the instance (an update removed it, or a preview or update attempt that
        // added it ended), so none of its code runs again; a host kept the closure (a Router's
        // page, a callback). Only a closure of a module recorded as departed and bound to this
        // instance's lifetimes can be one: any other is a fault. One a run of this instance
        // created is refused as that run's, which names the component to a host.
        const { env, lifetime: own } = closureSlots(closure);
        const left = env.withinAny(departedScopes);
        if (left === undefined) fail("closure has no module evaluator");
        if (own === lifetime) return retiredCall(left);
        if (own === undefined || !runLifetimes.has(own)) fail("closure has no module evaluator");
        return retiredCall(own, undefined, left.refusal);
      }
      const runs = evaluator.currentClosure(closure);
      const owner = closureSlots(runs).lifetime;
      if (owner === undefined || !runLifetimes.has(owner) || owner.active || !lifetime.active)
        return undefined;
      return evaluator.released(owner, runs) === undefined ? retiredCall(owner) : undefined;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      lifetime.active = false;
      for (const cell of allCells) cell.retire();
      modules.clear();
      entries.clear();
    },
    hostCallSite(): RelaxedInstanceHostCallSite {
      const site = (
        evaluatingModule === undefined ? interpreter : moduleInterpreter(evaluatingModule)
      ).hostCallSite();
      return instanceHostCallSite(site);
    },
    declarationOf(closure: unknown): ClosureDeclaration | undefined {
      return isClosure(closure) ? closureDeclarations.get(closure) : undefined;
    },
    attachmentScope(captured: RelaxedElementScope): object {
      if (relaxed === undefined) fail("attachment scopes are a relaxed input");
      return interpreter.attachmentAccessor(captured);
    },
  };

  /** The load-time write log the update guard checks re-runs against (`update-guard.ts`). */
  const loadLog = relaxed === undefined ? undefined : new LoadLog(environment.registrations);
  const describer: GuardDescriber = {
    cellOwner: (cell) => cellOwners.get(cell),
    cell(cell) {
      return describer.cellOwner(cell) ?? "a binding a closure captured";
    },
    object(object) {
      // Reading cells here must not reach the guard.
      const active = GUARD.active;
      GUARD.active = undefined;
      try {
        for (const [path, state] of modules) {
          for (const [name, cell] of state.cells) {
            if (!state.declarations.has(name)) continue;
            let value: unknown;
            try {
              value = cell.read();
            } catch {
              continue;
            }
            if (value === object) return declarationKey(path, name);
            if (value === null || typeof value !== "object") continue;
            for (const key of Object.keys(value)) {
              const descriptor = Object.getOwnPropertyDescriptor(value, key);
              if (descriptor !== undefined && descriptor.value === object)
                return `${declarationKey(path, name)}.${key}`;
            }
          }
        }
      } finally {
        GUARD.active = active;
      }
      return "an object it did not create";
    },
  };
  let loadSequence = 0;
  const loadGuard =
    loadLog === undefined
      ? undefined
      : new UpdateGuard("load", loadLog, describer, (node) => {
          const key =
            evaluatingModule === undefined
              ? undefined
              : statementKeys(evaluatingModule, modules.get(evaluatingModule)!.module.body).get(
                  node as NormNode,
                );
          if (key === undefined) return undefined;
          const seq = ++loadSequence;
          loadLog.seqs.set(key, seq);
          return { key, seq };
        });
  const enclosingGuard = GUARD.active;
  GUARD.active = loadGuard;
  /** The running initialization step. */
  let running: (typeof view.initialization)[number] | undefined;
  try {
    for (const step of view.initialization) {
      running = step;
      // Interpreters are shared across modules: clear the last module's statement before
      // anything this step can throw, so a refusal never names another module's position.
      interpreter.initializingStatement = undefined;
      strictInterpreter.initializingStatement = undefined;
      loadGuard?.statement(undefined);
      checkCancelled();
      if (step.kind === "allocate") {
        if (modules.has(step.modulePath)) fail(`module allocated twice: ${step.modulePath}`);
        const module = moduleByPath.get(step.modulePath);
        const root = rootByPath.get(step.modulePath);
        if (module === undefined || root === undefined) {
          fail(`initialization references unknown module ${step.modulePath}`);
        }
        const evaluator = moduleInterpreter(step.modulePath);
        const scope = evaluator.createModuleScope();
        scope.setNamespaceImports(namespaceImportLocals(module.body));
        const cells = new Map<string, BindingCell>();
        const declarations = new Map<string, NormNode>();
        for (const node of module.body) {
          for (const name of declarationNames(node, relaxed !== undefined)) {
            if (declarations.has(name)) fail(`duplicate module declaration ${name}`, node);
            const cell = moduleBindingCell(moduleMutable(node), name);
            cellOwners.set(cell, declarationKey(step.modulePath, name));
            declarations.set(name, node);
            cells.set(name, cell);
            allCells.push(cell);
            scope.declareCell(name, cell, node);
          }
        }
        for (const link of crossHostByModule.get(step.modulePath) ?? []) {
          if (declarations.has(link.localName))
            fail(`cross-host local ${link.localName} is also declared`);
          const target = moduleBindingCell(false);
          const held: CrossHostLinkHolder = { link };
          crossHostHolders.set(declarationKey(link.importingModulePath, link.localName), held);
          target.initialize(
            crossHostBinding(
              held,
              resolveCrossHost!,
              lifetime,
              crossHostCalls,
              crossHostCellEntries,
              () => initializing || evaluatingModule !== undefined,
            ),
          );
          const cell = readOnlyAliasCell(target);
          scope.declareCell(link.localName, cell);
          cells.set(link.localName, cell);
          allCells.push(target, cell);
        }
        modules.set(step.modulePath, {
          module,
          root,
          scope,
          interpreter: evaluator,
          relaxed: moduleRelaxed(step.modulePath),
          cells,
          declarations,
          evaluated: false,
        });
        continue;
      }

      if (step.kind === "hoist") {
        const state = modules.get(step.modulePath);
        if (state === undefined) fail(`hoist before module allocation: ${step.modulePath}`);
        const node = state.declarations.get(step.localName);
        const cell = state.cells.get(step.localName);
        if (node === undefined || cell === undefined) {
          fail(`hoist references unknown binding ${step.modulePath}#${step.localName}`);
        }
        // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
        if (node.kind === "FuncDecl" || node.kind === "InlineServerCallableDecl") {
          activation.meter.charge(node.kind, node);
          activation.alloc?.("closure", 1, node);
          const closure = closureFor(node, state.scope, lifetime, state.relaxed);
          cell.initialize(closure, node);
          if (relaxed !== undefined)
            recordDeclarationClosure(step.modulePath, step.localName, closure, false);
        } else if (relaxed !== undefined && node.kind === "ComponentDecl") {
          activation.meter.charge(node.kind, node);
          activation.alloc?.("closure", 1, node);
          const closure = state.interpreter.makeComponentClosure(node, state.scope, lifetime);
          cell.initialize(closure, node);
          recordDeclarationClosure(step.modulePath, step.localName, closure, true);
        } else {
          fail(`hoist references non-hoistable binding ${step.modulePath}#${step.localName}`, node);
        }
        continue;
      }

      if (step.kind === "alias") {
        const binding = step.binding;
        const importer = modules.get(binding.from.modulePath);
        if (importer === undefined)
          fail(`alias before module allocation: ${binding.from.modulePath}`);
        let cell: BindingCell;
        if (binding.kind === "internal-cell") {
          const exporter = modules.get(binding.to.modulePath);
          const target = exporter?.cells.get(binding.to.localName);
          if (target === undefined) {
            fail(
              `alias references unknown export ${binding.to.modulePath}#${binding.to.localName}`,
            );
          }
          if (
            binding.from.modulePath === binding.to.modulePath &&
            binding.from.localName === binding.to.localName
          ) {
            if (importer.cells.get(binding.from.localName) !== target) {
              fail(
                `self-alias does not retain ${binding.from.modulePath}#${binding.from.localName}`,
              );
            }
            continue;
          }
          cell = crossProfileCell(binding, target);
        } else {
          const target = moduleBindingCell(false);
          target.initialize(
            invocationBinding(
              binding,
              environment,
              !importer.relaxed,
              factoryBinding(view, binding),
            ),
          );
          cell = readOnlyAliasCell(target);
          allCells.push(target);
        }
        importer.scope.declareCell(binding.from.localName, cell);
        importer.cells.set(binding.from.localName, cell);
        allCells.push(cell);
        continue;
      }

      const state = modules.get(step.modulePath);
      if (state === undefined) fail(`evaluation before module allocation: ${step.modulePath}`);
      if (state.evaluated) fail(`module evaluated more than once: ${step.modulePath}`);
      if (!state.relaxed) {
        state.interpreter.initializeModule(state.root, state.module.body, state.scope, {
          meter: activation.meter,
          alloc: activation.alloc,
          lifetime,
        });
      } else {
        // Relaxed profile: module initialization runs in a frame, so
        // imports and callbacks used at initialization resolve and expose.
        // Initialization is charged to the activation, whatever frame carries it.
        const initialize = (frame: InvocationFrame): RunResult =>
          state.interpreter.initializeModule(
            state.root,
            state.module.body,
            state.scope,
            { meter: activation.meter, alloc: activation.alloc },
            frame,
            (statement) => declarationLifetime(step.modulePath, statement, declarationLifetimes),
          );
        evaluatingModule = step.modulePath;
        try {
          if (relaxed!.initialize === undefined) initialize(activationFrame(activation));
          else relaxed!.initialize(initialize, instance);
        } finally {
          evaluatingModule = undefined;
        }
        recordConstClosures(step.modulePath, state, state.module.body);
      }
      state.evaluated = true;
    }
    running = undefined;

    if (modules.size !== view.modules.length) {
      fail("linked initialization plan did not allocate every module");
    }
    for (const module of view.modules) {
      if (!modules.get(module.path)?.evaluated) {
        fail(`linked initialization plan did not evaluate module ${module.path}`);
      }
    }
  } catch (error) {
    // The innermost initialization names a refusal that crosses several.
    if (
      running !== undefined &&
      typeof error === "object" &&
      error !== null &&
      !INITIALIZATION_SITES.has(error)
    ) {
      const modulePath =
        running.kind === "alias" ? running.binding.from.modulePath : running.modulePath;
      const state = running.kind === "evaluate" ? modules.get(modulePath) : undefined;
      const position = state?.interpreter.initializingStatement;
      const statement =
        state === undefined || position === undefined
          ? undefined
          : rootStatementIndex(state.root, state.module.body, position);
      INITIALIZATION_SITES.set(
        error,
        Object.freeze(statement === undefined ? { modulePath } : { modulePath, statement }),
      );
    }
    disposed = true;
    lifetime.active = false;
    for (const cell of allCells) cell.retire();
    throw error;
  } finally {
    GUARD.active = enclosingGuard;
  }

  initializing = false;
  if (relaxed !== undefined) {
    PLANNERS.set(instance, planUpdate);
    PROBES.set(instance, probeUpdate);
  }
  return instance;

  /** The update to `target` planned against the running revision (`checkUpdate`). */
  function planUpdate(
    admittedTarget: NfRecordView,
    profile: RelaxedInstanceUpdateProfile | undefined,
  ): RelaxedInstanceUpdatePlanning {
    if (disposed) fail("interpreter instance is retired");
    if (updating) fail("an in-place update of this instance is already in progress");
    const checked = checkUpdate(admittedTarget, profile, modules, current, moduleProfiles);
    if (!checked.ok) return checked;
    const { analysis } = checked;
    const { target } = analysis;
    const planned = committed;
    const plan: RelaxedInstanceUpdatePlan = Object.freeze({ target });
    PLANS.set(plan, {
      instance,
      prepare: (options) => {
        // Another update committed since: the analysis describes a revision no longer running.
        if (committed !== planned) {
          const again = planUpdate(target, profile);
          return again.ok ? PLANS.get(again.plan)!.prepare(options) : again;
        }
        return prepareUpdate(
          analysis,
          options.changedExternals ?? [],
          options.resetDeclarations ?? [],
          options.changedAmbientRows,
        );
      },
    });
    return { ok: true, plan };
  }

  /**
   * The verdict of an update to `target` against the last committed revision, read from its
   * record view and module profiles, so an applied update that has not settled is not consulted.
   */
  function probeUpdate(
    admittedTarget: NfRecordView,
    profile: RelaxedInstanceUpdateProfile | undefined,
  ): RelaxedInstanceUpdateVerdict {
    if (disposed) fail("interpreter instance is retired");
    const { view: running, moduleProfiles: profiles } = committedRevision;
    const states = new Map<string, RunningModule>(
      running.modules.map((module) => {
        const declarations = new Map<string, NormNode>();
        for (const node of module.body)
          for (const name of declarationNames(node, true)) declarations.set(name, node);
        return [
          module.path,
          { module, relaxed: profileRelaxed(profiles, module.path), declarations },
        ];
      }),
    );
    const checked = checkUpdate(admittedTarget, profile, states, running, profiles);
    return checked.ok ? { ok: true } : checked;
  }

  /**
   * The option-independent part of an update to `target`: its verdict, the modules it adds and
   * removes, and the declarations whose content changed, against the revision `running`,
   * `runningView` and `runningProfiles` describe. A retained module whose body is the running
   * body's own array is not compared: the running declarations are that body's, by name and node
   * id (a commit installs the target's body and nodes; a revert restores both).
   */
  function checkUpdate<State extends RunningModule>(
    admittedTarget: NfRecordView,
    profile: RelaxedInstanceUpdateProfile | undefined,
    running: ReadonlyMap<string, State>,
    runningView: NfRecordView,
    runningProfiles: typeof moduleProfiles,
  ):
    | {
        readonly ok: true;
        readonly analysis: Omit<UpdateAnalysis, "removedModules"> & {
          readonly removedModules: readonly (readonly [string, State])[];
        };
      }
    | RelaxedInstanceUpdateRefusal {
    const target = occurrences ? occurrenceRecordView(admittedTarget) : admittedTarget;
    const refuse = (
      reason: RelaxedInstanceUpdateRefusalReason,
      detail: string,
    ): RelaxedInstanceUpdateRefusal => ({ ok: false, reason, detail });
    if (profile !== undefined && runningProfiles === undefined)
      fail("module profiles are a shared-profile instance input");
    const targetProfiles = profile?.moduleProfiles ?? runningProfiles;
    const targetModules = new Map(target.modules.map((module) => [module.path, module]));
    const targetRoots = new Map(target.project.files.map((file) => [file.path, file.module]));
    for (const [path, state] of running) {
      if (!targetModules.has(path)) continue;
      if (!targetRoots.has(path)) return refuse("modules-changed", path);
      if (profileRelaxed(targetProfiles, path) !== state.relaxed)
        return refuse("roster-changed", `module ${path} changed profile`);
    }
    // Modules the target adds initialize inside the update; modules it drops retire at commit.
    const addedModules = target.modules.filter((module) => !running.has(module.path));
    for (const module of addedModules) {
      if (!targetRoots.has(module.path)) return refuse("modules-changed", module.path);
    }
    const removedModules = [...running].filter(([path]) => !targetModules.has(path));
    // A removed module's class may live on in its instances (or move to an added module).
    for (const [path, state] of removedModules) {
      for (const [name, node] of state.declarations)
        if (ClassDecl.is(node) || EnumDecl.is(node))
          return refuse("class-changed", declarationKey(path, name));
    }
    const before = recordRows(runningView);
    const after = recordRows(target);
    if (!sameExternalRows(before, after))
      return refuse("roster-changed", "external-export bindings differ");
    // A namespace an `import()` built lists the exports it was made with. One is built when its
    // `import()` evaluates, so a target no `import()` has reached yet has none to keep.
    const runningModules = new Map(runningView.modules.map((module) => [module.path, module]));
    const runningRoots = new Map(runningView.project.files.map((file) => [file.path, file.module]));
    const namespaceOf = (
      byPath: ReadonlyMap<string, NfModule>,
      roots: ReadonlyMap<string, NormNode>,
      path: string,
    ) => {
      const module = byPath.get(path);
      const root = roots.get(path);
      return module === undefined || root === undefined
        ? undefined
        : namespaceExports(module, root);
    };
    for (const path of namespaces.keys()) {
      if (
        !sameNamespace(
          namespaceOf(runningModules, runningRoots, path),
          namespaceOf(targetModules, targetRoots, path),
        )
      )
        return refuse("roster-changed", `namespace exports of ${path} differ`);
    }
    if (after.crossHost.size > 0 && environment.resolveCrossHost === undefined) {
      fail("cross-host links need an environment cross-host resolver");
    }

    // Content changes by declaration name and node id.
    const contentChanged = new Set<string>();
    const changedPaths = new Set<string>();
    const removedByModule = new Map<string, readonly string[]>();
    for (const [path, state] of running) {
      const module = targetModules.get(path);
      if (module === undefined || module.body === state.module.body) continue;
      workCount("interp.update-plan.modules-compared");
      const statements = (body: readonly NormNode[]) =>
        body.filter((node) => !isDeclarationOrErased(node)).map((node) => node.id);
      const was = statements(state.module.body);
      const next = statements(module.body);
      if (was.length !== next.length || was.some((id, index) => id !== next[index])) {
        return refuse("module-statement-changed", path);
      }
      // A class is never replaced in place: its instances, wherever they are held, keep the
      // running class's prototype (no runtime prototype walk).
      const targetClasses = new Map(
        module.body.filter(ClassDecl.is).map((node) => [ClassDecl.name(node), node.id]),
      );
      for (const [name, node] of state.declarations) {
        if (ClassDecl.is(node) && targetClasses.get(name) !== node.id)
          return refuse("class-changed", declarationKey(path, name));
      }
      for (const name of targetClasses.keys()) {
        const held = state.declarations.get(name);
        if (held === undefined || !ClassDecl.is(held))
          return refuse("class-changed", declarationKey(path, name));
      }
      // An enum is not replaced in place either: an added, changed or removed enum restarts.
      const targetEnums = new Map(
        module.body.filter(EnumDecl.is).map((node) => [EnumDecl.name(node), node.id]),
      );
      for (const [name, node] of state.declarations) {
        if (EnumDecl.is(node) && targetEnums.get(name) !== node.id)
          return refuse("class-changed", declarationKey(path, name));
      }
      for (const name of targetEnums.keys()) {
        const held = state.declarations.get(name);
        if (held === undefined || !EnumDecl.is(held))
          return refuse("class-changed", declarationKey(path, name));
      }
      const targetNames = new Set<string>();
      for (const node of module.body) {
        const names = declarationNames(node, true);
        for (const name of names) targetNames.add(name);
        if (names.some((name) => state.declarations.get(name)?.id !== node.id)) {
          for (const name of names) contentChanged.add(declarationKey(path, name));
          changedPaths.add(path);
        }
      }
      const removed = [...state.declarations.keys()].filter((name) => !targetNames.has(name));
      if (removed.length > 0) removedByModule.set(path, removed);
    }
    // Every declaration of an added module is one the target adds.
    for (const module of addedModules) {
      changedPaths.add(module.path);
      for (const node of module.body) {
        for (const name of declarationNames(node, true))
          contentChanged.add(declarationKey(module.path, name));
      }
    }

    return {
      ok: true,
      analysis: {
        target,
        profile,
        targetModules,
        targetRoots,
        addedModules,
        removedModules,
        before,
        after,
        contentChanged,
        changedPaths,
        removedByModule,
      },
    };
  }

  /**
   * Prepare a planned update. Affected readers are found by walking only the modules that can
   * read a changed value: modules with changed declarations, the modules of changed imports
   * and cross-host rows, and the importers of a changed declaration, transitively. A module
   * none of those reaches holds no reader of a changed value and is not walked. A changed
   * ambient row is no module's declaration, so any module can read it and every one is walked.
   */
  function prepareUpdate(
    analysis: UpdateAnalysis,
    changedExternals: readonly InterpreterDeclarationRef[],
    resetDeclarations: readonly InterpreterDeclarationRef[],
    changedAmbientRows: Readonly<Record<string, unknown>> | undefined,
  ): RelaxedInstanceUpdatePreparation {
    if (disposed) fail("interpreter instance is retired");
    if (updating) fail("an in-place update of this instance is already in progress");
    const ambientRows =
      changedAmbientRows === undefined
        ? new Map<string, unknown>()
        : relaxedAmbientReplacementValues(ambient!.table, changedAmbientRows);
    if (typeof ambientRows === "string") fail(ambientRows);
    const {
      target,
      profile,
      targetModules,
      targetRoots,
      addedModules,
      removedModules,
      before,
      after,
      removedByModule,
    } = analysis;
    const removedPaths = new Set(removedModules.map(([path]) => path));
    // Cross-host rows by importing binding. A row the target adds, drops or points at another
    // server entry (a changed server function has a new content-addressed entry id) rebinds its
    // local; the others keep their cells. An application operation row whose server function
    // only changed its body keeps its cell and call, retargeted to the new entry (`retargetsCall`).
    const beforeCrossHost = before.crossHost;
    const afterCrossHost = after.crossHost;
    const retargetedCrossHost = new Map<string, CrossHostLinkRequirement>();
    for (const [key, next] of afterCrossHost) {
      const running = beforeCrossHost.get(key);
      if (
        running !== undefined &&
        JSON.stringify(running) !== JSON.stringify(next) &&
        retargetsCall(running, next)
      )
        retargetedCrossHost.set(key, next);
    }
    const sameCrossHost = (key: string): boolean => {
      const running = beforeCrossHost.get(key);
      const next = afterCrossHost.get(key);
      return (
        running !== undefined &&
        next !== undefined &&
        (retargetedCrossHost.has(key) || JSON.stringify(running) === JSON.stringify(next))
      );
    };
    const reboundCrossHost = [...afterCrossHost].filter(([key]) => !sameCrossHost(key));

    type ModulePlan = {
      readonly path: string;
      readonly state: ModuleState;
      readonly module: NfModule;
      readonly root: NormNode;
      /** Changed, added and affected `const` target declarations, in body order, with their names. */
      readonly changed: readonly { readonly node: NormNode; readonly names: readonly string[] }[];
      readonly removed: readonly string[];
    };
    // An external import is a roster row (`from` included): the roster check
    // in planning already refuses a new import of an export the roster has.
    const beforeAliases = before.aliases;
    const afterAliases = after.aliases;

    const contentChanged = new Set(analysis.contentChanged);
    const walk = new Set(analysis.changedPaths);
    for (const ref of resetDeclarations) {
      const node = targetModules
        .get(ref.modulePath)
        ?.body.find((candidate) => declarationNames(candidate, true).includes(ref.localName));
      if (node === undefined)
        fail(`no admitted declaration ${ref.modulePath}#${ref.localName} to reset`);
      for (const name of declarationNames(node, true))
        contentChanged.add(declarationKey(ref.modulePath, name));
      walk.add(ref.modulePath);
    }

    // Affected declarations: an unchanged one that reads a changed value
    // binding. Names resolve through the target's own declarations and imports.
    const pending = [...walk];
    const changedValues = new Set<string>();
    /** A changed value: its own module and the modules importing it may read it. */
    const changeValue = (path: string, key: string): void => {
      if (changedValues.has(key)) return;
      changedValues.add(key);
      for (const reader of [path, ...(after.importers.get(key) ?? [])]) {
        if (walk.has(reader)) continue;
        walk.add(reader);
        pending.push(reader);
      }
    };
    // A rebound cross-host local is a changed value: its readers hold the superseded entry's call.
    for (const [key, link] of reboundCrossHost) changeValue(link.importingModulePath, key);
    // A recreated external binding is a changed value of its importing binding.
    for (const ref of changedExternals) {
      const key = declarationKey(ref.modulePath, ref.localName);
      if (afterAliases.get(key)?.kind !== "external-export")
        fail(`no external import ${key} to refresh`);
      changeValue(ref.modulePath, key);
    }
    // An import the target adds or points at another declaration is a changed value of its
    // importing binding: two modules may declare one name, and a reader of the name
    // holds what the superseded target produced. A `let`/`var` reader is state and keeps its
    // value, as it does for any other changed value.
    const reboundImports = new Set<string>();
    for (const [key, binding] of afterAliases) {
      const previous = beforeAliases.get(key);
      if (previous !== undefined && aliasTarget(previous) === aliasTarget(binding)) continue;
      reboundImports.add(key);
      changeValue(binding.from.modulePath, key);
    }
    // A replaced ambient row is a changed value of every module: its key is no declaration's.
    // The free names that read it are the row's own and, where the table's `globalThis` is the
    // record of its rows (the server), that row's; `import.meta.env` is spelled by no name.
    const ambientReadNames = new Map<string, string>();
    /** The names of the table's record of its rows (`globalThis` on the server). */
    const recordNames = new Set<string>();
    for (const name of ambientRows.keys()) {
      const key = `ambient:${name}`;
      changedValues.add(key);
      if (name === IMPORT_META_ENV_ROW) continue;
      ambientReadNames.set(name, key);
      for (const row of ambient!.table.rows) {
        if (row.source !== "global-this") continue;
        ambientReadNames.set(row.name, key);
        recordNames.add(row.name);
      }
    }
    if (ambientRows.size > 0) {
      for (const path of targetModules.keys()) {
        if (walk.has(path)) continue;
        walk.add(path);
        pending.push(path);
      }
    }
    /** The names each target module binds at module level: a free one of them is not ambient. */
    const moduleNames = new Map<string, ReadonlySet<string>>();
    const bindsName = (path: string, name: string): boolean => {
      const key = declarationKey(path, name);
      if (afterAliases.has(key) || afterCrossHost.has(key)) return true;
      let names = moduleNames.get(path);
      if (names === undefined) {
        names = new Set(
          targetModules.get(path)?.body.flatMap((node) => declarationNames(node, true)),
        );
        moduleNames.set(path, names);
      }
      return names.has(name);
    };
    /** The changed ambient rows `node`'s code reads, nested function bodies included. */
    const ambientReadsOf = (path: string, node: NormNode): readonly string[] => {
      if (ambientRows.size === 0) return [];
      const reads: string[] = [];
      if (ambientReadNames.size > 0) {
        for (const { name, path: members } of declarationReferences(node, {
          mode: "construction",
        })) {
          const key = ambientReadNames.get(name);
          if (key === undefined || bindsName(path, name)) continue;
          // The record read by a literal key of another row (`globalThis.crypto`) reads that row,
          // which a replaced record holds unchanged. The record itself (aliased, passed on, read
          // by a computed key), and a path through a changed row or the record again, count.
          if (recordNames.has(name) && members.length > 0 && !ambientReadNames.has(members[0]!))
            continue;
          reads.push(key);
        }
      }
      if (ambientRows.has(IMPORT_META_ENV_ROW) && readsImportMetaEnv(node))
        reads.push(`ambient:${IMPORT_META_ENV_ROW}`);
      return reads;
    };
    /**
     * `reader`: an affected `const` value re-evaluates and an affected component re-runs.
     * `function`: a function declaration reads its free references on each call, so it is
     * not re-evaluated; but a reader that called it (a `const x = f()` initializer, a
     * component's render) holds what the superseded body or value produced, so it passes the
     * change on to its readers.
     * `class`: a class's heritage and static initializers ran when it was minted; one that reads
     * a changed value cannot update in place (`class-changed`). Its other members are a
     * `function` candidate under the class's own key.
     */
    const candidates: {
      readonly path: string;
      readonly key: string;
      readonly keys: readonly string[];
      readonly reads: readonly string[];
      readonly kind: "reader" | "function" | "class";
      /** A component: affected, it is a changed value only if it ran at load (`keepsValue`). */
      readonly component?: true;
    }[] = [];
    // Any `let`/`const`/`var` a function initializes reads its free references on each call.
    // Split kind: InlineServerFunction cannot reach here (expression position only; these are module statements).
    const isFunction = (node: NormNode): boolean =>
      node.kind === "FuncDecl" ||
      node.kind === "InlineServerCallableDecl" ||
      (node.kind === "VarDecl" && !isValueDeclaration(node));
    // `declarationReferences` keeps each issued node's references: a node a later target
    // retains is not walked again.
    // A rebound import is read by its importing key: its target's key names an unchanged value.
    // JSX reads a value even when its import target stayed fixed: a native component factory
    // such as createRouter can return a new component after its configuration changes. A tag
    // that names a declared component is not a read: the component re-runs its own live
    // instances when it changes or is affected, so the component rendering it need not.
    const components = new Set(
      target.modules.flatMap((module) =>
        module.body
          .filter((node) => node.kind === "ComponentDecl")
          .flatMap((node) =>
            declarationNames(node, true).map((name) => declarationKey(module.path, name)),
          ),
      ),
    );
    const readsOf = (path: string, node: NormNode): readonly string[] => {
      const resolve = (name: string): string => {
        const key = declarationKey(path, name);
        return reboundImports.has(key) ? key : after.resolve(path, name);
      };
      const tags = jsxReferences(node)
        .map(resolve)
        .filter((key) => reboundImports.has(key) || !components.has(key));
      return [
        ...declarationReferences(node, { mode: "construction" }).map((reference) =>
          resolve(reference.name),
        ),
        ...tags,
        ...ambientReadsOf(path, node),
      ];
    };
    const classes = new Set(
      target.modules.flatMap((module) =>
        module.body.flatMap((node) =>
          ClassDecl.is(node) ? [declarationKey(module.path, ClassDecl.name(node))] : [],
        ),
      ),
    );
    /** Classes a reset or a changed value they read at minting makes stale. */
    const staleClasses: string[] = [];
    const walkModule = (module: NfModule): void => {
      workCount("interp.update-plan.modules-walked");
      for (const node of module.body) {
        const names = declarationNames(node, true);
        if (names.length === 0) continue;
        const keys = names.map((name) => declarationKey(module.path, name));
        if (ClassDecl.is(node)) {
          // A changed class of a retained module is a reset (planning refused the others); an
          // added module's classes initialize with it.
          if (contentChanged.has(keys[0]!)) {
            if (modules.has(module.path)) staleClasses.push(keys[0]!);
          } else {
            const heritage = ClassDecl.heritage(node);
            const heritageReads = heritage === undefined ? [] : readsOf(module.path, heritage);
            const staticReads: string[] = [];
            const memberReads: string[] = [...heritageReads];
            let staticUsesClass = false;
            for (let index = 0; index < ClassDecl.memberCount(node); index++) {
              const member = ClassDecl.member(node, index);
              if (ClassField.is(member) && ClassField.static(member)) {
                const value = ClassField.value(member);
                if (value === undefined) continue;
                staticReads.push(...readsOf(module.path, value));
                staticUsesClass ||= namesThisOrSuper(value);
              } else memberReads.push(...readsOf(module.path, member));
            }
            // A heritage class keeps its identity (a changed one refuses at planning), so a
            // base class whose members read a changed value does not make its subclass stale.
            // A static initializer that names the class or its base by `this` or `super`
            // (`static k = this.read()`, `new this()`, `super.read()`) may have run any member
            // of either: it read at minting what they read.
            const minted = [
              ...heritageReads.filter((key) => !classes.has(key)),
              ...staticReads,
              ...(staticUsesClass ? memberReads : []),
            ];
            candidates.push({
              path: module.path,
              key: `minted:${keys[0]!}`,
              keys,
              reads: minted,
              kind: "class",
            });
            // Constructing or calling a member runs the members' free references on each use, as
            // a function does: a reader that constructed the class re-evaluates.
            candidates.push({
              path: module.path,
              key: keys[0]!,
              keys,
              reads: memberReads,
              kind: "function",
            });
          }
          continue;
        }
        const value = isValueDeclaration(node);
        if (keys.some((key) => contentChanged.has(key))) {
          // A changed value, and a changed function whose callers computed with its old body.
          if (value || isFunction(node)) for (const key of keys) changeValue(module.path, key);
          continue;
        }
        // Affected `const` values re-evaluate; `let`/`var` cells are state and keep theirs.
        const kind =
          (value &&
            ((node.kind === "VarDecl" && VarDecl.declKind(node) === "const") ||
              isNativeDataDeclaration(node))) ||
          node.kind === "ComponentDecl"
            ? "reader"
            : isFunction(node)
              ? "function"
              : undefined;
        if (kind !== undefined)
          candidates.push({
            path: module.path,
            key: keys.join("\n"),
            keys,
            reads: readsOf(module.path, node),
            kind,
            ...(node.kind === "ComponentDecl" ? { component: true as const } : {}),
          });
      }
    };
    /**
     * An affected component keeps its cell and closure; its live instances re-run themselves. A
     * reader holding it as a value (`defineRoutes([{ component: Page }])`) holds the same function,
     * so it need not re-run, unless its current closure ran during module load or a committed
     * update's re-run: then a module value may hold output it returned with the old values, and
     * its readers re-run as before.
     */
    const keepsValue = (candidate: (typeof candidates)[number]): boolean => {
      if (candidate.component !== true || loadLog === undefined) return false;
      const closure = declarationClosures.get(candidate.keys[0]!);
      return closure !== undefined && !loadLog.entered.has(closure);
    };
    const affected = new Set<string>();
    const passed = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
        const module = targetModules.get(path);
        if (module !== undefined) walkModule(module);
        grew = true;
      }
      for (const candidate of candidates) {
        if (affected.has(candidate.key) || passed.has(candidate.key)) continue;
        if (!candidate.reads.some((key) => changedValues.has(key))) continue;
        if (candidate.kind === "class") {
          staleClasses.push(candidate.keys[0]!);
          passed.add(candidate.key);
          continue;
        }
        (candidate.kind === "reader" ? affected : passed).add(candidate.key);
        if (!keepsValue(candidate))
          for (const key of candidate.keys) changeValue(candidate.path, key);
        grew = true;
      }
    }
    if (staleClasses.length > 0) {
      return { ok: false, reason: "class-changed", detail: staleClasses.sort()[0]! };
    }
    const isAffected = (path: string, names: readonly string[]): boolean =>
      affected.has(names.map((name) => declarationKey(path, name)).join("\n"));

    const plans: ModulePlan[] = [];
    const diff = {
      changed: [] as InterpreterDeclarationRef[],
      removed: [] as InterpreterDeclarationRef[],
      affected: [] as InterpreterDeclarationRef[],
      reevaluated: [] as { modulePath: string; declaration: string }[],
    };
    for (const [path, state] of modules) {
      const module = targetModules.get(path);
      if (module === undefined) continue;
      const changed: { node: NormNode; names: readonly string[] }[] = [];
      // A module no change reached has no changed or affected declaration.
      for (const node of walk.has(path) ? module.body : []) {
        const names = declarationNames(node, true);
        if (names.length === 0) continue;
        const refs = names.map((name) => Object.freeze({ modulePath: path, localName: name }));
        if (contentChanged.has(declarationKey(path, names[0]!))) diff.changed.push(...refs);
        else if (isAffected(path, names)) diff.affected.push(...refs);
        else continue;
        if (node.kind === "ComponentDecl" && !contentChanged.has(declarationKey(path, names[0]!)))
          continue;
        changed.push({ node, names });
        if (node.kind === "VarDecl" || isNativeDataDeclaration(node))
          diff.reevaluated.push(Object.freeze({ modulePath: path, declaration: names.join(",") }));
      }
      const removed = removedByModule.get(path) ?? [];
      for (const name of removed)
        diff.removed.push(Object.freeze({ modulePath: path, localName: name }));
      plans.push({ path, state, module, root: targetRoots.get(path)!, changed, removed });
    }
    const planByPath = new Map(plans.map((plan) => [plan.path, plan]));
    for (const module of addedModules) {
      for (const node of module.body) {
        const names = declarationNames(node, true);
        diff.changed.push(
          ...names.map((name) => Object.freeze({ modulePath: module.path, localName: name })),
        );
        if (names.length > 0 && (node.kind === "VarDecl" || isNativeDataDeclaration(node))) {
          diff.reevaluated.push(
            Object.freeze({ modulePath: module.path, declaration: names.join(",") }),
          );
        }
      }
    }
    for (const [path, state] of removedModules) {
      for (const name of state.declarations.keys())
        diff.removed.push(Object.freeze({ modulePath: path, localName: name }));
    }
    /**
     * Statement keys whose state the update discards: re-evaluated (`fresh`) and removed
     * declarations, and a removed module's statements.
     */
    const fresh = new Set<string>();
    for (const plan of plans) {
      for (const { node, names } of plan.changed)
        if (node.kind === "VarDecl" || isNativeDataDeclaration(node))
          for (const name of names) fresh.add(declarationKey(plan.path, name));
    }
    const removedKeys = new Set<string>();
    for (const plan of plans)
      for (const name of plan.removed) removedKeys.add(declarationKey(plan.path, name));
    const discarded = (owner: string): boolean =>
      fresh.has(owner) ||
      removedKeys.has(owner) ||
      removedPaths.has(owner.slice(0, Math.max(owner.lastIndexOf("#"), owner.lastIndexOf("@"))));
    /**
     * Initialization writes the update cannot replay: an in-place update re-runs only the
     * initializers it re-evaluates and keeps every other cell, so a load-time write to kept
     * module state from code the update no longer runs, or runs again, would leave that state as
     * no fresh start leaves it. `const seen = ["a"]; seen[1] = "init";` edited to `["b"]`
     * would update to `["b"]` where a fresh start gives `["b", "init"]`; `const n = bump()`
     * edited to `const n = 5` would keep the bump. The re-run itself is guarded as it runs
     * (`apply`); this checks what ran at load, from the load-time log (`update-guard.ts`).
     */
    function loadTimeStateWrite(
      plans: readonly ModulePlan[],
      changedValues: ReadonlySet<string>,
    ): string | undefined {
      // 1. A statement that declares nothing, and the initializer of a kept `let`/`var` that
      // runs code or writes, ran once at load and never runs again: it must not read a value
      // the update changes.
      for (const plan of plans) {
        if (!walk.has(plan.path)) continue;
        for (const node of plan.module.body) {
          const keptCell =
            VarDecl.is(node) &&
            VarDecl.declKind(node) !== "const" &&
            !declarationNames(node, true).some((name) =>
              fresh.has(declarationKey(plan.path, name)),
            ) &&
            runsOrWrites(node);
          if (isDeclarationOrErased(node) && !keptCell) continue;
          const read = readsOf(plan.path, node).find((key) => changedValues.has(key));
          if (read === undefined) continue;
          return keptCell
            ? `kept ${declarationKey(plan.path, declarationNames(node, true)[0]!)} initializer reads ${read}`
            : `a module statement of ${plan.path} reads ${read}`;
        }
      }
      // 2. Code the update no longer runs, or runs again, must not have written or handed out
      // state it did not create when it ran at load: the running initializer of a re-evaluated or
      // removed declaration, and a removed module's statements. State a re-evaluated or removed
      // declaration, or a removed module, created is discarded with it and does not count; so is
      // a registration it made, when the instance journals registrations.
      for (const plan of plans) {
        for (const { node, names } of plan.changed) {
          if (node.kind !== "VarDecl" && !isNativeDataDeclaration(node)) continue;
          const key = declarationKey(plan.path, names[0]!);
          const escaped = loadLog!.escapeOf(key, discarded);
          if (escaped !== undefined) return `${key} initializer ${escaped} at load`;
        }
        for (const name of plan.removed) {
          const key = declarationKey(plan.path, name);
          const escaped = loadLog!.escapeOf(key, discarded);
          if (escaped !== undefined) return `removed ${key} initializer ${escaped}`;
        }
      }
      for (const [path, state] of removedModules) {
        for (const key of statementKeys(path, state.module.body).values()) {
          const escaped = loadLog!.escapeOf(key, discarded);
          if (escaped !== undefined) return `removed module ${path}: ${key} ${escaped}`;
        }
      }
      return undefined;
    }
    /**
     * The target's statement order for the update guard: a statement the update keeps keeps its
     * load-time sequence number; a re-evaluated declaration and an added module's statements take
     * numbers between their kept neighbours, by target position. A kept statement that moved past
     * another changes what a fresh start runs before it, which the update cannot replay.
     */
    function targetSequence(
      order: readonly string[],
      plans: readonly ModulePlan[],
      added: readonly NfModule[],
    ):
      | {
          readonly seqs: Map<string, number>;
          readonly rerun: ReadonlyMap<string, ReadonlyMap<NormNode, Sequenced>>;
        }
      | string {
      const running = loadLog!.seqs;
      const rerunNodes = new Set<NormNode>();
      for (const plan of plans)
        for (const { node } of plan.changed)
          if (node.kind === "VarDecl" || isNativeDataDeclaration(node)) rerunNodes.add(node);
      const addedPaths = new Set(added.map((module) => module.path));
      const entries: { path: string; node: NormNode; key: string; anchor?: number; seq: number }[] =
        [];
      for (const path of order) {
        for (const [node, key] of statementKeys(path, targetModules.get(path)!.body)) {
          const rerun = addedPaths.has(path) || rerunNodes.has(node);
          entries.push({ path, node, key, anchor: rerun ? undefined : running.get(key), seq: 0 });
        }
      }
      let last = 0;
      for (const entry of entries) {
        if (entry.anchor === undefined) continue;
        if (entry.anchor <= last) return `${entry.key} moved past load-time code`;
        last = entry.anchor;
      }
      for (let index = 0; index < entries.length;) {
        const anchor = entries[index]!.anchor;
        if (anchor !== undefined) {
          entries[index++]!.seq = anchor;
          continue;
        }
        let end = index;
        while (end < entries.length && entries[end]!.anchor === undefined) end++;
        const low = index === 0 ? 0 : entries[index - 1]!.seq;
        const high = end < entries.length ? entries[end]!.anchor! : low + 1;
        for (let at = index; at < end; at++)
          entries[at]!.seq = low + ((high - low) * (at - index + 1)) / (end - index + 1);
        index = end;
      }
      const rerun = new Map<string, Map<NormNode, Sequenced>>();
      for (const entry of entries) {
        if (entry.anchor !== undefined) continue;
        let byNode = rerun.get(entry.path);
        if (byNode === undefined) rerun.set(entry.path, (byNode = new Map()));
        byNode.set(entry.node, { key: entry.key, seq: entry.seq });
      }
      return { seqs: new Map(entries.map((entry) => [entry.key, entry.seq])), rerun };
    }
    const stateWrite = loadTimeStateWrite(plans, changedValues);
    if (stateWrite !== undefined)
      return { ok: false, reason: "module-state-written", detail: stateWrite };
    // The running revision by its commit count, not its view: an update with an unchanged
    // target (changed environment rows) commits without changing the view.
    const base = committed;
    const replaced: RelaxedInstanceReplacedValue[] = [];
    const evaluationOrder = target.initialization.flatMap((step) =>
      step.kind === "evaluate" ? [step.modulePath] : [],
    );
    const sequenced = targetSequence(evaluationOrder, plans, addedModules);
    if (typeof sequenced === "string")
      return { ok: false, reason: "module-state-written", detail: sequenced };
    let undo: (() => void)[] | undefined;
    let settled = false;
    /** The revision lifetime `apply` bound the target's closures to; a revert retires it. */
    let revisionRun: RelaxedRunLifetime | undefined;
    /** Declarations the target re-evaluates, replaces or removes: their lifetimes end at commit. */
    const supersededDeclarations = [
      ...plans.flatMap((plan) => [
        ...plan.changed.flatMap(({ names }) =>
          names.map((name) => declarationKey(plan.path, name)),
        ),
        ...plan.removed.map((name) => declarationKey(plan.path, name)),
      ]),
      ...removedModules.flatMap(([path, state]) =>
        [...state.declarations.keys()].map((name) => declarationKey(path, name)),
      ),
    ];
    /** The lifetimes of the declarations this attempt re-evaluated. */
    const attemptLifetimes = new Map<string, RelaxedRunLifetime>();
    const retireAttempt = (): void => {
      revisionRun?.retire();
      for (const run of attemptLifetimes.values()) run.retire();
    };

    const rollback = (steps: (() => void)[]): void => {
      for (let index = steps.length - 1; index >= 0; index--) steps[index]!();
    };

    /** The guard of the attempt's re-run (`update-guard.ts`). */
    let guard: UpdateGuard | undefined;
    /** The registration journal's attempt, once the re-run called a registering row. */
    let registrations: RegistrationAttempt | undefined;
    /** What the running revision registered that the update discards (`RegistrationLedger`). */
    let supersededRegistrations: ReadonlySet<unknown> = new Set();
    const apply = (
      evaluate: <T>(run: (frame: InvocationFrame) => T) => T,
      revision?: RelaxedRunLifetime,
    ): void => {
      if (disposed) fail("interpreter instance is retired");
      if (settled || undo !== undefined) fail("an in-place update applies once");
      if (updating) fail("an in-place update of this instance is already in progress");
      if (committed !== base)
        fail("an in-place update applies only to the revision it was prepared from");
      // Closures the target's declarations and re-evaluations create: the revision's, so a
      // revert leaves none of them runnable against the running revision's bindings.
      const closureLifetime = runOf(revision) ?? lifetime;
      revisionRun = revision;
      updating = true;
      const steps: (() => void)[] = [];
      // A rollback restores the registry before the cells: a restored action is registered again.
      const journal = (): boolean => {
        if (registrations !== undefined) return true;
        const attempt = environment.registrations?.begin();
        if (attempt === undefined) return false;
        registrations = attempt;
        steps.push(() => attempt.restore());
        return true;
      };
      const rerun = new UpdateGuard(
        "rerun",
        loadLog!,
        describer,
        (node) =>
          evaluatingModule === undefined
            ? undefined
            : sequenced.rerun.get(evaluatingModule)?.get(node as NormNode),
        journal,
      );
      guard = rerun;
      try {
        evaluate((frame) => {
          // Runs last on a rollback: the module set and profiles return, and every cell this
          // attempt allocated belongs to the target alone, so it retires.
          const runningModules = new Map(modules);
          const runningProfiles = moduleProfiles;
          const runningGrants = callGrants;
          const firstCell = allCells.length;
          steps.push(() => {
            const running = new Set(runningModules.values());
            for (const state of modules.values())
              if (!running.has(state)) departedScopes.set(state.scope, revertedModule);
            modules.clear();
            for (const [path, state] of runningModules) modules.set(path, state);
            moduleProfiles = runningProfiles;
            callGrants = runningGrants;
            for (const cell of allCells.splice(firstCell)) cell.retire();
          });
          if (profile !== undefined) {
            moduleProfiles = profile.moduleProfiles;
            callGrants = profile.callGrants;
          }
          // The replaced ambient rows, before anything evaluates; a rollback binds the running ones.
          if (ambientRows.size > 0) steps.push(interpreter.replaceAmbientRows(ambientRows));
          const charge = (node: NormNode): void => {
            frame.meter.charge(node.kind, node);
            frame.alloc?.("closure", 1, node);
          };
          const swap = (cell: BindingCell, next: ModuleCellState): ModuleCellState => {
            const saved = swapModuleCellState(cell, next);
            steps.push(() => {
              swapModuleCellState(cell, saved);
            });
            return saved;
          };
          const undeclare = (state: ModuleState, name: string): void => {
            const node = state.declarations.get(name);
            const cell = state.cells.get(name);
            if (cell === undefined) fail(`no module binding ${name} to remove`);
            state.scope.undeclare(name);
            state.cells.delete(name);
            state.declarations.delete(name);
            steps.push(() => {
              state.scope.declareCell(name, cell, node);
              state.cells.set(name, cell);
              if (node !== undefined) state.declarations.set(name, node);
            });
          };
          const declare = (
            state: ModuleState,
            name: string,
            cell: BindingCell,
            node?: NormNode,
          ): void => {
            state.scope.declareCell(name, cell, node);
            state.cells.set(name, cell);
            if (node !== undefined) state.declarations.set(name, node);
            steps.push(() => {
              state.scope.undeclare(name);
              state.cells.delete(name);
              if (node !== undefined) state.declarations.delete(name);
            });
          };

          // Imports that change or disappear, then removed declarations. A removed module keeps
          // its bindings until its cells retire.
          for (const [key, binding] of beforeAliases) {
            const next = afterAliases.get(key);
            if (
              removedPaths.has(binding.from.modulePath) ||
              (next !== undefined && aliasTarget(next) === aliasTarget(binding))
            )
              continue;
            undeclare(modules.get(binding.from.modulePath)!, binding.from.localName);
          }
          for (const [key, link] of beforeCrossHost) {
            if (!removedPaths.has(link.importingModulePath) && !sameCrossHost(key))
              undeclare(modules.get(link.importingModulePath)!, link.localName);
          }
          for (const plan of plans) {
            for (const name of plan.removed) undeclare(plan.state, name);
          }
          // Added declarations: fresh cells in their temporal dead zone.
          for (const plan of plans) {
            for (const { node, names } of plan.changed) {
              for (const name of names) {
                if (plan.state.declarations.has(name)) continue;
                const cell = moduleBindingCell(moduleMutable(node), name);
                cellOwners.set(cell, declarationKey(plan.state.module.path, name));
                setCellEpoch(cell, rerun.windowEpoch());
                allCells.push(cell);
                declare(plan.state, name, cell, node);
              }
            }
          }
          // Added modules, as instantiation allocates and hoists them; they evaluate below.
          const addedStates = new Map<string, ModuleState>();
          for (const module of addedModules) {
            const evaluator = moduleInterpreter(module.path);
            const state: ModuleState = {
              module,
              root: targetRoots.get(module.path)!,
              scope: evaluator.createModuleScope(),
              interpreter: evaluator,
              relaxed: moduleRelaxed(module.path),
              cells: new Map(),
              declarations: new Map(),
              evaluated: false,
            };
            state.scope.setNamespaceImports(namespaceImportLocals(module.body));
            for (const node of module.body) {
              for (const name of declarationNames(node, true)) {
                if (state.declarations.has(name))
                  fail(`duplicate module declaration ${name}`, node);
                const cell = moduleBindingCell(moduleMutable(node), name);
                cellOwners.set(cell, declarationKey(module.path, name));
                setCellEpoch(cell, rerun.windowEpoch());
                state.declarations.set(name, node);
                state.cells.set(name, cell);
                allCells.push(cell);
                state.scope.declareCell(name, cell, node);
              }
            }
            modules.set(module.path, state);
            addedStates.set(module.path, state);
          }
          for (const step of target.initialization) {
            const state = step.kind === "hoist" ? addedStates.get(step.modulePath) : undefined;
            if (state === undefined || step.kind !== "hoist") continue;
            const node = state.declarations.get(step.localName);
            const cell = state.cells.get(step.localName);
            if (node === undefined || cell === undefined || !HOISTED_KINDS.has(node.kind)) {
              fail(
                `hoist references unknown or non-hoistable binding ${step.modulePath}#${step.localName}`,
                node,
              );
            }
            charge(node);
            const component = node.kind === "ComponentDecl";
            const closure = component
              ? state.interpreter.makeComponentClosure(node, state.scope, closureLifetime)
              : closureFor(node, state.scope, closureLifetime, state.relaxed);
            cell.initialize(closure, node);
            replaceDeclarationClosure(step.modulePath, step.localName, closure, component, steps);
          }
          // Imports the target adds or retargets.
          for (const [key, binding] of afterAliases) {
            const previous = beforeAliases.get(key);
            if (previous !== undefined && aliasTarget(previous) === aliasTarget(binding)) continue;
            const importer = modules.get(binding.from.modulePath)!;
            let cell: BindingCell;
            if (binding.kind === "internal-cell") {
              const exported = modules.get(binding.to.modulePath)?.cells.get(binding.to.localName);
              if (exported === undefined) {
                fail(
                  `alias references unknown export ${binding.to.modulePath}#${binding.to.localName}`,
                );
              }
              cell = crossProfileCell(binding, exported);
            } else if (binding.kind === "environment") {
              const symbolic = moduleBindingCell(false);
              symbolic.initialize(
                invocationBinding(
                  binding,
                  environment,
                  !importer.relaxed,
                  factoryBinding(target, binding),
                ),
              );
              allCells.push(symbolic);
              cell = readOnlyAliasCell(symbolic);
            } else {
              fail("an in-place update cannot bind a new external export");
            }
            allCells.push(cell);
            declare(importer, binding.from.localName, cell);
          }
          // Cross-host rows the target adds or points at another entry: bound to the revision.
          for (const [key, link] of reboundCrossHost) {
            const bound = moduleBindingCell(false);
            const held: CrossHostLinkHolder = { link };
            const runningHolder = crossHostHolders.get(key);
            crossHostHolders.set(key, held);
            steps.push(() => {
              if (runningHolder === undefined) crossHostHolders.delete(key);
              else crossHostHolders.set(key, runningHolder);
            });
            bound.initialize(
              crossHostBinding(
                held,
                environment.resolveCrossHost!,
                closureLifetime,
                crossHostCalls,
                crossHostCellEntries,
                () => initializing || evaluatingModule !== undefined,
              ),
            );
            const cell = readOnlyAliasCell(bound);
            allCells.push(bound, cell);
            declare(modules.get(link.importingModulePath)!, link.localName, cell);
          }
          // A running call dispatches through the cell its latest read resolved, which a read
          // under the target's resolver moves (an agent preview's or a release's new transport
          // cells), and a call the attempt minted serves any importer of its entry while it
          // lives: a revert drops the attempt's calls, so a running importer's next read mints its
          // own, and returns each running call to its running cell. Pushed first, so it runs last.
          const runningCalls = [...crossHostCalls].map(
            ([entryId, call]) => [entryId, call, call.cell] as const,
          );
          steps.push(() => {
            crossHostCalls.clear();
            for (const [entryId, call, cell] of runningCalls) {
              call.cell = cell;
              crossHostCalls.set(entryId, call);
              crossHostCellEntries.set(cell, entryId);
            }
          });
          // A revert leaves only the running revision's entry calls live.
          const runningEntries = new Set([...beforeCrossHost.values()].map((link) => link.entryId));
          steps.push(() => supersedeCrossHostCalls(crossHostCalls, runningEntries));
          // Retargeted rows keep their cell and call under the target's entry id; a call already
          // handed out dispatches through the target's cell for its slot. Pushed after the
          // supersede above, so a revert moves them back before it runs.
          for (const [key, link] of retargetedCrossHost) {
            const held = crossHostHolders.get(key);
            if (held === undefined) fail(`no cross-host binding ${key} to retarget`);
            const running = held.link;
            const call = crossHostCalls.get(running.entryId);
            const runningCell = call?.cell;
            held.link = link;
            if (call !== undefined && !crossHostCalls.has(link.entryId)) {
              const cell = environment.resolveCrossHost!(link.localSlot, frame);
              if (typeof cell !== "function")
                fail(`cross-host resolver returned no callable for ${link.localSlot}`);
              crossHostCalls.delete(running.entryId);
              crossHostCalls.set(link.entryId, call);
              call.cell = cell;
              crossHostCellEntries.set(cell, link.entryId);
            }
            steps.push(() => {
              held.link = running;
              if (call !== undefined && crossHostCalls.get(link.entryId) === call) {
                crossHostCalls.delete(link.entryId);
                crossHostCalls.set(running.entryId, call);
                call.cell = runningCell!;
                crossHostCellEntries.set(runningCell!, running.entryId);
              }
            });
          }
          // Changed declarations keep their cells; the declaring node moves to the target's.
          for (const plan of plans) {
            for (const { node, names } of plan.changed) {
              for (const name of names) {
                const previous = plan.state.scope.redeclare(name, node);
                const held = plan.state.declarations.get(name);
                plan.state.declarations.set(name, node);
                steps.push(() => {
                  plan.state.scope.redeclare(name, previous);
                  if (held !== undefined) plan.state.declarations.set(name, held);
                });
                const cell = plan.state.cells.get(name)!;
                if (HOISTED_KINDS.has(node.kind)) {
                  charge(node);
                  const component = node.kind === "ComponentDecl";
                  const closure = component
                    ? plan.state.interpreter.makeComponentClosure(
                        node,
                        plan.state.scope,
                        closureLifetime,
                      )
                    : closureFor(node, plan.state.scope, closureLifetime, plan.state.relaxed);
                  swap(cell, {
                    state: "initialized",
                    value: closure,
                    mutable: moduleMutable(node),
                  });
                  replaceDeclarationClosure(plan.path, name, closure, component, steps);
                } else {
                  const mutable = node.kind === "VarDecl" && VarDecl.declKind(node) === "let";
                  const saved = swap(cell, { state: "uninitialized", value: undefined, mutable });
                  // Its re-run initializes it anew: the update's own cell.
                  setCellEpoch(cell, rerun.windowEpoch());
                  if (saved.state === "initialized") {
                    replaced.push(
                      Object.freeze({ modulePath: plan.path, localName: name, value: saved.value }),
                    );
                  }
                }
              }
            }
          }
          // Re-evaluate changed `let`/`const` declarations, and initialize added modules, in the
          // target's module order, under the update guard.
          const enclosing = GUARD.active;
          GUARD.active = rerun;
          try {
            for (const path of evaluationOrder) {
              rerun.statement(undefined);
              const added = addedStates.get(path);
              if (added !== undefined) {
                if (added.evaluated) fail(`module evaluated more than once: ${path}`);
                evaluatingModule = path;
                try {
                  added.interpreter.initializeModule(
                    added.root,
                    added.module.body,
                    added.scope,
                    { meter: frame.meter, alloc: frame.alloc, lifetime: closureLifetime },
                    added.relaxed ? frame : undefined,
                    added.relaxed
                      ? (statement) => declarationLifetime(path, statement, attemptLifetimes)
                      : undefined,
                  );
                } finally {
                  evaluatingModule = undefined;
                }
                added.evaluated = true;
                for (const node of added.module.body) {
                  const component = ComponentDecl.is(node) && ComponentDecl.arrow(node);
                  const name = component ? ComponentDecl.name(node) : closureConstName(node);
                  const value = name === undefined ? undefined : added.cells.get(name)?.read();
                  if (isClosure(value))
                    replaceDeclarationClosure(path, name!, value, component, steps);
                }
                continue;
              }
              const plan = planByPath.get(path);
              if (plan === undefined) continue;
              const statements = plan.changed
                .filter(({ node }) => node.kind === "VarDecl" || isNativeDataDeclaration(node))
                .map(({ node }) => node);
              if (statements.length === 0) continue;
              evaluatingModule = path;
              try {
                plan.state.interpreter.initializeModule(
                  plan.root,
                  statements,
                  plan.state.scope,
                  { meter: frame.meter, alloc: frame.alloc },
                  plan.state.relaxed ? frame : undefined,
                  plan.state.relaxed
                    ? (statement) => declarationLifetime(path, statement, attemptLifetimes)
                    : undefined,
                );
              } finally {
                evaluatingModule = undefined;
              }
              for (const node of statements) {
                const name = closureConstName(node);
                if (name === undefined) continue;
                const value = plan.state.cells.get(name)?.read();
                if (isClosure(value)) replaceDeclarationClosure(path, name, value, false, steps);
              }
            }
          } finally {
            GUARD.active = enclosing;
          }
          // Host code may have swallowed the guard's abort; the violation stands.
          if (rerun.violation !== undefined) throw new UpdateGuardAbort(rerun.violation);
          // The running revision's registrations the update discards go at commit; the journal
          // answers whether the registry then equals a fresh start's.
          const superseded = new Set<unknown>();
          const kept: unknown[] = [];
          let supersededBy: string | undefined;
          for (const [made, owner] of loadLog!.registered) {
            if (owner !== "" && discarded(owner)) {
              superseded.add(made);
              supersededBy ??= owner;
            } else kept.push(made);
          }
          if (superseded.size > 0 && !journal())
            throw new UpdateGuardAbort(
              `${supersededBy} registered an action at load, which no registration journal drops`,
            );
          const conflict = registrations?.verify({ superseded, kept, made: rerun.made });
          if (conflict !== undefined) throw new UpdateGuardAbort(conflict);
          supersededRegistrations = superseded;
          for (const state of addedStates.values()) {
            if (!state.evaluated)
              fail(`linked initialization plan did not evaluate module ${state.module.path}`);
          }
          for (const path of removedPaths) {
            const state = modules.get(path);
            if (state !== undefined) departedScopes.set(state.scope, removedModule);
            modules.delete(path);
          }
          // The target's modules, entries and record view become the running revision.
          for (const plan of plans) {
            const { module, root } = plan.state;
            plan.state.module = plan.module;
            plan.state.root = plan.root;
            const namespaces = plan.state.scope.setNamespaceImports(
              namespaceImportLocals(plan.module.body),
            );
            steps.push(() => {
              plan.state.module = module;
              plan.state.root = root;
              plan.state.scope.setNamespaceImports(namespaces);
            });
          }
          const previousEntries = entries;
          const previousView = current;
          entries = new Map(target.entries.map((entry) => [entry.entryId, entry]));
          current = target;
          steps.push(() => {
            entries = previousEntries;
            current = previousView;
          });
        });
      } catch (error) {
        rollback(steps);
        replaced.length = 0;
        updating = false;
        settled = true;
        retireAttempt();
        // A guarded write that host code turned into another error is still the guard's abort.
        throw rerun.violation === undefined ? error : new UpdateGuardAbort(rerun.violation);
      }
      undo = steps;
    };

    const update: RelaxedInstanceUpdate = {
      diff: Object.freeze({
        changed: Object.freeze(diff.changed),
        removed: Object.freeze(diff.removed),
        affected: Object.freeze(diff.affected),
        reevaluated: Object.freeze(diff.reevaluated),
      }),
      replaced,
      apply,
      revert(restoreOwners): void {
        if (settled) return;
        settled = true;
        updating = false;
        if (undo !== undefined && !disposed) rollback(undo);
        undo = undefined;
        replaced.length = 0;
        try {
          restoreOwners?.();
        } finally {
          retireAttempt();
        }
      },
      commit(): void {
        if (settled) return;
        if (undo === undefined) fail("an in-place update commits only after it applied");
        settled = true;
        updating = false;
        undo = undefined;
        committed += 1;
        committedRevision = { view: current, moduleProfiles };
        for (const key of supersededDeclarations) {
          declarationLifetimes.get(key)?.retire();
          declarationLifetimes.delete(key);
        }
        for (const [key, run] of attemptLifetimes) declarationLifetimes.set(key, run);
        registrations?.commit(supersededRegistrations);
        for (const [made, owner] of loadLog!.registered)
          if (owner !== "" && discarded(owner)) loadLog!.registered.delete(made);
        // The re-run's writes and the target's statement order become the load-time log.
        guard!.commit();
        loadLog!.seqs = sequenced.seqs;
        for (const key of supersededDeclarations)
          if (!sequenced.seqs.has(key)) loadLog!.escapes.delete(key);
        for (const [path, state] of removedModules)
          for (const key of statementKeys(path, state.module.body).values())
            loadLog!.escapes.delete(key);
        // No cell of a removed module stays readable, through an import or a closure kept anywhere.
        for (const [, state] of removedModules)
          for (const cell of state.cells.values()) cell.retire();
        supersedeCrossHostCalls(
          crossHostCalls,
          new Set([...afterCrossHost.values()].map((link) => link.entryId)),
        );
      },
    };
    return { ok: true, update };
  }

  /**
   * Record `closure` as the declaration's own value, and redirect the closure
   * it replaces: a host-held handler, an exposed component or an alias of the
   * old value runs the new body. A revert redirects the other way: a component instance or
   * handler the attempt's page mounted with `closure` (a preview's `Board` shown by a click)
   * runs the restored body when it re-runs.
   */
  function replaceDeclarationClosure(
    modulePath: string,
    localName: string,
    closure: Closure,
    component: boolean,
    steps: (() => void)[],
  ): void {
    const key = declarationKey(modulePath, localName);
    const previous = declarationClosures.get(key);
    recordDeclarationClosure(modulePath, localName, closure, component);
    // A module value may still hold what the replaced closure returned at load or in a re-run:
    // its successor counts as having run (`keepsValue`). A revert discards the successor.
    if (previous !== undefined && loadLog?.entered.has(previous)) loadLog.entered.add(closure);
    // Only a closure this declaration owned follows it to its successor.
    const owned = previous === undefined ? undefined : closureDeclarations.get(previous);
    const redirect =
      previous !== undefined &&
      previous !== closure &&
      owned?.modulePath === modulePath &&
      owned.localName === localName;
    if (redirect && moduleRelaxed(modulePath))
      moduleInterpreter(modulePath).redirectClosure(previous, closure);
    steps.push(() => {
      if (previous === undefined) declarationClosures.delete(key);
      else {
        declarationClosures.set(key, previous);
        if (redirect && moduleRelaxed(modulePath)) {
          moduleInterpreter(modulePath).redirectClosure(previous, undefined);
          moduleInterpreter(modulePath).redirectClosure(closure, previous);
        }
      }
    });
  }
}
