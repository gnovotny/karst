/**
 * Exact-tier effect inference over the normal form.
 * Capability-typed values tracked on a member-path lattice; resolvable callees
 * preserve tiers; aliasing degrades to entity; computed access / unknown callees
 * degrade to envelope. Soundness: a laundered capability widens toward
 * the received envelope and never disappears.
 */

import type {
  AdmittedCallableOccurrences,
  AmbientAuthorityPolicy,
  EntityStatement,
  NormNode,
  NormNodeOf,
} from "@karst/nf-core";
import { constantImportSpecifierV1 } from "@karst/nf-core";
import {
  declaredFunction,
  callParams,
  paramListBindingNames,
  ACTION_DECL_KINDS,
  ASYNC_ATOM,
  ambientAuthorityPolicyForTop,
  FUNCTION_FLAVOR_ATOMS,
  QUERY_DECL_KINDS,
  SERVER_TIER_ATOM,
  atomAt,
  atomCount,
  bindingNames,
  canonicalClosureOccurrenceKey,
  childAt,
  childCount,
  COLLECTION_DECLARATION_CALLEE,
  declarationLocalNames,
  declarationReferences,
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  PINNED_OPEN_CLIENT_AMBIENT_NAMES,
  isNativeIntrinsicTagName,
  isRuntimeChild,
  mapChildren,
  moduleImportLocalsOf,
  NATIVE_ONLY_ARRAY_METHODS,
  RELAXED_NATIVE_MEMBERS,
  PLATFORM_CONTROLS,
  platformSlotOf,
  unwrapAsExpr,
} from "@karst/nf-core";
import {
  ArrayLit,
  ArrayPattern,
  AssignArrayPattern,
  AssignDefault,
  AssignObjectPattern,
  AssignPatternProp,
  AssignRest,
  Arrow,
  AsExpr,
  Assign,
  Attr,
  Await,
  Binary,
  Block,
  BoolLit,
  Call,
  Case,
  ClassConstructor,
  ClassDecl,
  EnumDecl,
  ClassField,
  ClassMethod,
  ClassMethodOverload,
  ClassComputedField,
  ClassComputedMethod,
  PrivateMember,
  ChainCall,
  ChainIndex,
  ChainMember,
  ChainSegment,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  CoreActionDecl,
  Default,
  Element,
  ExprStmt,
  For,
  ForOf,
  Fragment,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  If,
  Index,
  InlineServerCallableDecl,
  InlineServerFunction,
  Logical,
  Member,
  MethodProp,
  Module,
  NamespaceImportDecl,
  New,
  NonNull,
  NumLit,
  ObjectLit,
  ObjectPattern,
  OptionalChain,
  Param,
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  PropRead,
  RestElement,
  Return,
  RouterDeclaration,
  Spread,
  SpreadAttr,
  StrLit,
  SwitchStmt,
  TaggedTemplate,
  TemplateLit,
  Throw,
  Try,
  Unary,
  Update,
  VarDecl,
  While,
  Yield,
} from "@karst/nf-core/nodes";
import {
  COLLECTION_OPERATION_NAMES,
  collectionsNamedV1,
  decodeCollectionCall,
  decodeCollectionOperationArguments,
  type CollectionOperationName,
  type CollectionOperationImport,
  type CollectionsNamedV1,
} from "@karst/db";
import {
  decodeDatabaseCall,
  type DecodedDatabaseCall,
  type DrizzleOperatorImport,
  type TableImport,
} from "@karst/db/decoder";

import { AbstractStore } from "./abstract-store";
import {
  definitionPositions,
  ITERATION_METHODS,
  iterationHint,
  keepsArgument,
  keepsResult,
  NON_STORING_METHODS,
  storedParameters,
  type StoredParametersV1,
  type StoredPositionsV1,
} from "./module-cell";

import type {
  CapabilityImport,
  EffectEdge,
  EffectKind,
  ForeignImport,
  GrantDecl,
  LinkedModuleImport,
  LinkedEffectOwner,
  LinkedLexicalCallFact,
  LinkedModuleEffectFacts,
  ModuleEffects,
  ProjectFunctionImport,
  SignalContinuityDefinitionFacts,
  Signature,
  Tier,
} from "./model";
import { foreignSubject, grantSubject, renderEffect, strongestTier, weakestTier } from "./model";

/**
 * NF admission authenticates platform controls against this closed roster.
 * Keep callback ownership coupled to that contract: an ordinary component may
 * spell the same prop names, but it does not thereby acquire Solid's For
 * invocation semantics.
 */
function isPlatformForElement(node: NormNode): boolean {
  if (!Element.is(node)) return false;
  const tag = Element.tag(node);
  const contract = PLATFORM_CONTROLS.get(tag);
  return (
    contract?.name === "For" &&
    contract.slots.keyed?.kind === "keyFn" &&
    platformSlotOf(tag, "children")?.kind === "template"
  );
}

export interface AnalyzeOptions {
  /**
   * What the function a local names may keep in module state, and which of
   * its arguments ({@link storedParameters}). Linked analysis of one
   * declaration's slice receives it from the project; otherwise it is derived
   * from the root.
   */
  readonly storedParameters?: (local: string) => StoredParametersV1 | undefined;
  /**
   * Project analysis, whose `storedParameters` gives every project function's positions: data a
   * route is not charged for may be passed only where a callee is proven to consume it
   * (`refuseDataPassedOn`).
   */
  readonly provesDataConsumed?: true;
  /**
   * Capability-root bindings endowed only for the named public entry
   * instantiation. Captures are outer to authored parameters, so parameters
   * retain ordinary lexical shadowing semantics.
   */
  readonly entryCapabilityBindings?: ReadonlyMap<string, readonly string[]>;
  /**
   * Module-scope locals bound to publisher-minted capability modules. The
   * caller derives this roster from the file's import block because imports
   * live beside, not inside, the normalized module.
   */
  readonly capabilityImports?: readonly CapabilityImport[];
  /**
   * Project-owned generated-schema imports resolved to gate-owned entity names.
   * Unresolved table values are intentionally absent and decode to `db.*`.
   */
  readonly tableImports?: readonly TableImport[];
  /** Pure Drizzle predicates/aggregates resolved from the import manifest. */
  readonly drizzleOperatorImports?: readonly DrizzleOperatorImport[];
  /** Exact named collection operations, resolved from the module import roster. */
  readonly collectionOperationImports?: readonly CollectionOperationImport[];
  /** Complete canonical collection roster, including private declarations. */
  readonly collections?: readonly EntityStatement[];
  /**
   * Observes each collection name the analysis looks up in `collections`: the analysis reads the
   * roster only by name, so these names and their declarations are all it read of it.
   */
  readonly collectionRead?: (name: string) => void;
  /**
   * Lift-site NF nodes of projected `__h_` action arrows (service derive
   * projection). An inline handler Arrow that IS one of these occurrence nodes
   * is treated as a module-level supported callable — same as a named FuncDecl
   * action — so top-level element descriptors embedding it do not KST_UNSUPPORTED_SOURCE_FORM
   * Keyed by occurrence (the exact `NormNode`), NOT by
   * content-id: alpha-equivalent handlers dedup to one identity but keep
   * distinct occurrences, and an identical-body *unprojected* Arrow (e.g. an
   * object-literal method) must still refuse — a content-id is not unique to a
   * projected handler.
   */
  readonly liftedHandlerNodes?: ReadonlySet<NormNode>;
  /**
   * Canonical retained-source admission facts for this exact module. These
   * facts are a separate authority from `liftedHandlerNodes`: retained
   * callables stay in authored ESM, while lifted nodes describe projected
   * runtime handlers. The analyzer validates every key/path before registering
   * a complete callable body; it never selects admission from a content id.
   */
  readonly admittedCallableOccurrences?: AdmittedCallableOccurrences;
  /**
   * Named imports the gate cannot read into.
   * Absent or empty: no name resolves foreign and the output is unchanged.
   */
  readonly foreignImports?: readonly ForeignImport[];
  /**
   * The module's execution-context grants, charged at envelope tier wherever a
   * foreign import is reached (`calls grant:<g>`). Caller policy, not ours.
   * Absent while `foreignImports` are named = unstated, and an unstated roster
   * fails closed to `grant:*` (everything); `[]` is an explicit "nothing".
   */
  readonly grants?: readonly GrantDecl[];
  /** Ambient value names supplied by the selected open executor. */
  readonly plainGlobals?: ReadonlySet<string>;
  /**
   * The unit runs on the relaxed interpreter, which serves `RELAXED_NATIVE_MEMBERS` on its own
   * values and binds a read member to its receiver. Those members are defined here, so a callback
   * or value they receive keeps its effects; elsewhere the strict gap refuses at the read.
   */
  readonly relaxedMembers?: boolean;
  /**
   * Imports of other project modules' exported functions, resolved by the
   * caller through the project's import edge. A parametric declaration (see
   * `isParametricFunctionDeclaration`) is instantiated at each call with this
   * module's arguments; any other import keeps its unresolved-name meaning.
   */
  readonly projectFunctionImports?: readonly ProjectFunctionImport[];
  /**
   * Import locals bound to another project module's `let`. Ordinary analysis cannot see what
   * that module writes there, so each is an unmodeled cell: its readers have no signature.
   */
  readonly importedModuleCells?: readonly string[];
}

/**
 * Neutral injected binding effect for callable analysis.
 * Declared ambient authority: kind+subject, tier defaults to exact when absent.
 * Kept structural here so `callable.ts` can re-export a public alias without a cycle.
 */
interface BindingEffectDecl {
  readonly kind: "reads" | "writes" | "calls";
  readonly subject: string;
  readonly tier?: Tier;
}

/** Options for {@link analyzeCallableEntry} — ordinary {@link analyzeModule} does not use these. */
export interface AnalyzeCallableEntryOptions {
  readonly name: string;
  readonly bindings: Readonly<Record<string, BindingEffectDecl>>;
  /**
   * The OWNING FILE's foreign imports. A
   * callable entry is a projection of a declaration out of its module, so an
   * import local reaches it as a FREE name — with no roster it refuses KST_AMBIENT_AUTHORITY_FORBIDDEN
   * ("free undeclared call root"), which would refuse an analyzed callable body
   * for calling a package it is allowed to call. Named here, the reach is
   * charged like any other body's.
   */
  readonly foreignImports?: readonly ForeignImport[];
  /** The execution context's grants, charged wherever a foreign import is reached. */
  readonly grants?: readonly GrantDecl[];
}

export interface AnalysisWorkForTest {
  readonly sessionApplications: number;
  readonly summaryIterations: number;
  readonly summaryKeys: number;
}

/** Native Drizzle `insert(...).values([])` empty row-list refusal (docs/specs/diagnostics.md). */
const NATIVE_INSERT_ROWS_REFUSAL = "KST_EMPTY_INSERT";

/**
 * Deterministic convergence bound for abstract environment fixpoints on
 * `while` / `for-of`. If the joined outer-binding state does not stabilize
 * within this many rounds, analysis refuses with KST_UNSUPPORTED_SOURCE_FORM (never widens to
 * plain). Finite inputs with a finite atomic Abs set converge well below
 * this; fresh local-fn identities per iteration can exhaust it deliberately.
 */
export const ENV_JOIN_BOUND = 32;

/**
 * The roster charged when a caller names foreign imports but states no
 * `grants`: everything. A bound built from an unstated roster would
 * under-approximate silently; `grant:*` says "nothing withheld" instead. An
 * explicit empty roster (`grants: []`) means what it says — nothing granted.
 */
const UNSTATED_GRANTS: readonly GrantDecl[] = Object.freeze([{ grant: "*" }]);

/** Bound on distinct instantiate/summary keys before structured KST_UNSUPPORTED_SOURCE_FORM. */
const MAX_SUMMARY_KEYS = 4096;

/** Bound on worklist iterations for the interprocedural summary fixpoint. */
export const MAX_SUMMARY_ITERS = 4096;

/** Bound on Abs DAG/tree nodes visited during canonicalization. */
const MAX_ABS_NODES = 8192;

/** Bound on Abs nesting depth during canonicalization. */
export const MAX_ABS_DEPTH = 64;

/** Expressions that build data from their operands without running authored code. */
const LITERAL_DATA_KINDS: ReadonlySet<string> = new Set([
  "Missing",
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  "Unary",
  "Binary",
  "Logical",
  "Cond",
  "ArrayLit",
  "ObjectLit",
  "Prop",
  "ComputedProp",
  "Spread",
  "AsExpr",
  "NonNull",
]);

/** The literal-data kinds that build a container or a string. */
const LITERAL_DATA_CONTAINERS: ReadonlySet<string> = new Set([
  "StrLit",
  "TemplateLit",
  "ArrayLit",
  "ObjectLit",
]);

/**
 * Containers and strings a top-level literal-data `const` keeps exactly when its module's exact
 * analysis exceeds a bound; a larger one then keeps only its outer container
 * ({@link Analyzer.summarizeLargeLiteralData}, {@link withLiteralDataFallback}).
 */
export const MAX_EXACT_LITERAL_DATA_NODES = 64;

/**
 * `run(undefined)` with literal data followed exactly. When that refuses at a budget and `root`
 * has a top-level literal-data `const` past {@link MAX_EXACT_LITERAL_DATA_NODES}, `run` again with
 * a set that collects the `const`s it summarizes. A write into a summarized member then refuses as
 * the exact run's budget refusal, naming those `const`s; a budget refusal refuses as the exact run;
 * any other refusal stands as it is.
 */
function withLiteralDataFallback<T>(
  root: NormNode,
  run: (summarizedLiteralData: Set<string> | undefined) => T,
): T {
  try {
    return run(undefined);
  } catch (error) {
    if (
      !(error instanceof EffectsRejectError) ||
      !budgetRefusals.has(error) ||
      !hasLargeLiteralData(root)
    ) {
      throw error;
    }
    const summarized = new Set<string>();
    try {
      return run(summarized);
    } catch (retryError) {
      if (retryError instanceof EffectsRejectError && budgetRefusals.has(retryError)) throw error;
      if (!(retryError instanceof EffectsRejectError) || !literalDataWrites.has(retryError)) {
        throw retryError;
      }
      const detailOf = (e: EffectsRejectError) => e.message.slice(e.code.length + 2);
      const refusal = new EffectsRejectError(
        error.code,
        `${detailOf(error)}; analyzed with the large literal data ${[...summarized].join(", ")} as plain data, it refuses: ${detailOf(retryError)}. Copy a record before changing it, or keep changing state in a \`let\` or the database`,
        error.meta,
      );
      budgetRefusals.add(refusal);
      throw refusal;
    }
  }
}

/**
 * Whether a top-level `const` of `root` is written as literal data with more than
 * {@link MAX_EXACT_LITERAL_DATA_NODES} container and string literals, counting an earlier such
 * `const` it names at that `const`'s count. Read only after a budget refusal.
 */
function hasLargeLiteralData(root: NormNode): boolean {
  if (root.kind !== "Module") return false;
  const module = root as NormNodeOf<"Module">;
  const sizes = new Map<string, number>();
  for (let i = 0; i < Module.statementCount(module); i += 1) {
    const stmt = Module.statement(module, i);
    if (stmt.kind !== "VarDecl" || VarDecl.declKind(stmt) === "let") continue;
    const target = VarDecl.target(stmt);
    const init = VarDecl.init(stmt);
    if (target.kind !== "Ident" || init === undefined) continue;
    let size: number | undefined = 0;
    const pending: NormNode[] = [init];
    while (pending.length > 0 && size !== undefined) {
      const node = pending.pop()!;
      if (Ident.is(node)) {
        const name = Ident.name(node);
        const named = sizes.get(name) ?? (LITERAL_DATA_GLOBALS.has(name) ? 0 : undefined);
        size = named === undefined ? undefined : size + named;
      } else if (!LITERAL_DATA_KINDS.has(node.kind)) {
        size = undefined;
      } else {
        if (LITERAL_DATA_CONTAINERS.has(node.kind)) size += 1;
        for (let c = 0; c < childCount(node); c += 1) {
          if (isRuntimeChild(node, c)) pending.push(childAt(node, c));
        }
      }
    }
    if (size === undefined) continue;
    if (size > MAX_EXACT_LITERAL_DATA_NODES) return true;
    sizes.set(Ident.name(target), size);
  }
  return false;
}

/** Whether more than `limit` structs are reachable from `root`, counting each visit. */
function absStructsExceed(root: Abs, limit: number): boolean {
  let count = 0;
  const pending: Abs[] = [root];
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (value.t === "alt") pending.push(...value.alts);
    if (value.t !== "struct") continue;
    if (++count > limit) return true;
    // A string's own indices hold nothing.
    if (value.shape === "string") continue;
    for (const field of value.fields.values()) pending.push(field);
    pending.push(value.residual);
  }
  return false;
}

/** Globals naming primitive values, when no top-level binding takes the name. */
const LITERAL_DATA_GLOBALS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);

/** Bound on serialized Abs canonical key length. */
export const MAX_CANONICAL_KEY_LEN = 65536;

/** Bound on reachable locations projected into a summary key/postStore. */
const MAX_REACHABLE_LOCS = 4096;

/** Bound on known-args instantiations recorded per callable definition. */
const MAX_KNOWN_ARGS = 4096;

/** Bounded call-string depth used to distinguish abstract activations. */
const MAX_CALL_CONTEXT_DEPTH = 2;

/** Bound on transitive escaped-callable fixpoint work. */
const MAX_ESCAPE_STEPS = 4096;

/** Bound on retained escape facts in one EscapeSession. */
const MAX_ESCAPE_FACTS = 4096;

/** Bound on retained discard obligations in one EscapeSession. */
const MAX_DISCARD_OBLIGATIONS = 4096;

/** Bound on path-correlated escape alternatives retained in one EscapeSession. */
export const MAX_ESCAPE_ALTS = 256;

/** Bound on total escape/discard closure+probe applications per analysis. */
const MAX_SESSION_APPS = 8192;

/** Native interpreter nesting guard; overflow is coded, never RangeError. */
const MAX_INTERPRET_DEPTH = 256;

/** Total source-index + interpreter visits per analysis. */
export const MAX_INTERPRET_STEPS = 65_536;

/** Cumulative abstract-location allocation work across production and probe forks. */
export const MAX_ABSTRACT_LOCATIONS = 8_192;

/** Maximum distinct bindings in one lexical/module scope. */
export const MAX_SCOPE_BINDINGS = 4_096;

/**
 * Cumulative abstract-value/store nodes visited by one analysis. Snapshot forks
 * share unchanged bindings, but canonicalization and materialization still
 * charge their actual visits. A 14KB batch7 tracker needs 2,018,725 units after
 * sharing; three million admits that measured workload with bounded headroom.
 */
export const MAX_ABSTRACT_VALUE_WORK = 3_000_000;

/** Analyzer work budgets that regression tests may narrow. */
export interface AnalysisBudgetsForTest {
  readonly summaryIterations: number;
  readonly abstractLocations: number;
  readonly scopeBindings: number;
  readonly abstractValueWork: number;
}

const PRODUCTION_ANALYSIS_BUDGETS: AnalysisBudgetsForTest = Object.freeze({
  summaryIterations: MAX_SUMMARY_ITERS,
  abstractLocations: MAX_ABSTRACT_LOCATIONS,
  scopeBindings: MAX_SCOPE_BINDINGS,
  abstractValueWork: MAX_ABSTRACT_VALUE_WORK,
});

/** Budgets captured by each new Analyzer; production analysis always sees the constants. */
let activeAnalysisBudgets = PRODUCTION_ANALYSIS_BUDGETS;

/**
 * Run synchronous analysis under narrower budgets so a refusal test can trip a
 * budget with a small input. Not exported from the package entry and not
 * reachable from any options object; widening past a production constant is
 * refused.
 */
export function withAnalysisBudgetsForTest<T>(
  budgets: Partial<AnalysisBudgetsForTest>,
  run: () => T,
): T {
  const next = { ...activeAnalysisBudgets, ...budgets };
  for (const key of Object.keys(PRODUCTION_ANALYSIS_BUDGETS) as (keyof AnalysisBudgetsForTest)[]) {
    const value = next[key];
    if (!Number.isInteger(value) || value < 1 || value > PRODUCTION_ANALYSIS_BUDGETS[key]) {
      throw new RangeError(`withAnalysisBudgetsForTest: ${key} must narrow its production budget`);
    }
  }
  const prior = activeAnalysisBudgets;
  activeAnalysisBudgets = Object.freeze(next);
  try {
    return run();
  } finally {
    activeAnalysisBudgets = prior;
  }
}

interface AbstractValueWorkMeter {
  units: number;
  readonly limit: number;
}

/** The outermost synchronous analysis entry owns the meter; nested entries share it. */
let activeAbstractValueWork: AbstractValueWorkMeter | undefined;

function withAbstractValueWorkMeter<T>(run: () => T): T {
  if (activeAbstractValueWork !== undefined) return run();
  const meter: AbstractValueWorkMeter = {
    units: 0,
    limit: activeAnalysisBudgets.abstractValueWork,
  };
  activeAbstractValueWork = meter;
  try {
    return run();
  } finally {
    activeAbstractValueWork = undefined;
  }
}

/** Whether the active analysis is of a relaxed unit ({@link AnalyzeOptions.relaxedMembers}). */
let activeRelaxedMembers = false;

function withRelaxedMembers<T>(enabled: boolean | undefined, run: () => T): T {
  const outer = activeRelaxedMembers;
  activeRelaxedMembers = enabled === true;
  try {
    return run();
  } finally {
    activeRelaxedMembers = outer;
  }
}

/** Whether `key` of a built-in `shape` is a member relaxed interpretation serves. */
function isRelaxedMemberName(shape: string | undefined, key: string): boolean {
  return (
    (shape === "array" && RELAXED_NATIVE_MEMBERS.array.has(key)) ||
    (shape === "string" && RELAXED_NATIVE_MEMBERS.string.has(key)) ||
    (shape === "number" && RELAXED_NATIVE_MEMBERS.number.has(key)) ||
    (shape === "object" && RELAXED_NATIVE_MEMBERS.object.has(key))
  );
}

function isRelaxedMember(shape: string | undefined, key: string): boolean {
  return activeRelaxedMembers && isRelaxedMemberName(shape, key);
}

/** Charge one abstract-value node visit to the active analysis. */
function chargeAbstractValueWork(): void {
  const meter = activeAbstractValueWork;
  if (meter === undefined) return;
  meter.units += 1;
  if (meter.units > meter.limit) {
    budgetReject(`abstract value work budget exceeded (${meter.limit})`);
  }
}

/** Diagnostic presentation carried only by analyzer refusals with an authored repair. */
export interface EffectsRejectDiagnosticMeta {
  readonly fault: "user" | "system";
  readonly repair: {
    readonly id: string;
    readonly params?: Readonly<Record<string, unknown>>;
  };
}

/** Optional structured reject metadata (service converts codes without parsing messages). */
export type EffectsRejectMeta = Readonly<Record<string, unknown>> & {
  readonly diagnostic?: EffectsRejectDiagnosticMeta;
};

const EFFECTS_REJECT_REPAIRS: Readonly<Record<string, string>> = Object.freeze({
  KST_UNSUPPORTED_SOURCE_FORM: "fix-parse-error",
  KST_ANALYZED_VALUE_TOO_LARGE: "write-large-value-as-literal-data",
  KST_DUPLICATE_IMPORT_LOCAL: "resolve-import-collision",
  KST_AMBIENT_AUTHORITY_FORBIDDEN: "remove-ambient-authority",
});

function ownedEffectsRejectDiagnostic(
  code: string,
  meta: EffectsRejectMeta | undefined,
): EffectsRejectDiagnosticMeta | undefined {
  const repairId = EFFECTS_REJECT_REPAIRS[code];
  if (repairId === undefined) return undefined;
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta ?? {})) {
    if (key !== "diagnostic") params[key] = value;
  }
  return {
    fault: "user",
    repair: Object.keys(params).length === 0 ? { id: repairId } : { id: repairId, params },
  };
}

/** A coded gate reject raised by the analyzer (parallels interp's InterpError). */
export class EffectsRejectError extends Error {
  readonly code: string;
  /** Structured fields for adapters (e.g. free-call KST_AMBIENT_AUTHORITY_FORBIDDEN `{ name }`). Optional for back-compat. */
  readonly meta: EffectsRejectMeta | undefined;
  /** Author-facing classification, present only when the throw site owns it. */
  declare readonly fault?: "user" | "system";
  /** Author-facing typed repair, present only when the throw site owns it. */
  declare readonly repair?: EffectsRejectDiagnosticMeta["repair"];
  constructor(code: string, detail: string, meta?: EffectsRejectMeta) {
    super(`${code}: ${detail}`);
    this.name = "EffectsRejectError";
    this.code = code;
    this.meta = meta;
    const diagnostic = meta?.diagnostic ?? ownedEffectsRejectDiagnostic(code, meta);
    if (diagnostic !== undefined) {
      Object.defineProperties(this, {
        fault: { value: diagnostic.fault, enumerable: true },
        repair: { value: diagnostic.repair, enumerable: true },
      });
    }
  }
}

/**
 * A closure's argument escaped. In a function's returned closures (`createStore()`'s `add(x)`), that
 * is state a factory keeps: the value it builds cannot be followed, so it stays out of module state.
 */
function unknownArgumentEscaped(walkName: string, imported?: string): EffectsRejectError {
  const factory = walkName.startsWith("#entry-escape:")
    ? walkName.slice("#entry-escape:".length)
    : undefined;
  return new EffectsRejectError(
    factory === undefined ? "KST_UNSUPPORTED_SOURCE_FORM" : "KST_VALUE_HELD_IN_MODULE_STATE",
    imported === undefined
      ? `${walkName}: unknown future callback argument escaped`
      : `${walkName}: a value made from imported '${imported}' is charged to the routes that read it, so it stays out of module state`,
    factory === undefined
      ? undefined
      : {
          diagnostic: {
            fault: "user",
            repair: { id: "keep-value-out-of-module-state", params: { cell: factory } },
          },
        },
  );
}

/** Capability-call vocabulary. */
export const DB_READ_OPS: ReadonlySet<string> = new Set(["get", "query", "list", "find", "count"]);
const DRIZZLE_ROOT_READ_OPS = new Set(["select"]);
const DRIZZLE_ROOT_WRITE_OPS = new Set(["insert", "delete", "update"]);
const STORAGE_READ_OPS = new Set(["metadata"]);
const STORAGE_EXTERNAL_OPS = new Set(["grantUpload"]);
const DATA_ROOTS = new Set(["env", "me"]);

// ---------------------------------------------------------------------------
// Abstract locations, values, summaries
// ---------------------------------------------------------------------------

/** Deterministic abstract location identity (private to analysis). */
type LocId = string;

/**
 * Abstract value lattice. `alt` is the multi-alternative join; nested alts are
 * flattened, atoms deduped by injective structural key, order deterministic.
 * Never collapse competing callable authorities to a single winner.
 *
 * `bottom` is absent/uninitialized lattice bottom (distinct from `tdz` and
 * `plain`). `undef` is JS `undefined` (Ident "undefined", `void`) — distinct
 * from PLAIN so a supplied actual that is undefined still fires a parameter
 * default (`helper(undefined)` is not `helper(1)`). `unknown` is a value the
 * analyzer cannot model (not definite undefined, not a defined plain). It is
 * not `unknown-arg`: that atom refuses member/call/escape with KST_UNSUPPORTED_SOURCE_FORM.
 * Closures (`fn`) carry captured *location* identities, not Abs values.
 * `effectsTier: "envelope"` is the conservative degrade when those captures
 * cannot be rewritten from the Abs alone. Structs track
 * literal-key completeness plus an unknown-field residual Abs, and a
 * construction shape so interp-defined members (`length` / `size` / own
 * method tables) stay defined instead of folding to UNDEF (#880).
 * `"string"` / `"number"` give primitive lits a member surface so a missing
 * key is UNDEF (exact write) rather than PLAIN (suppressed write, #881).
 * Object.prototype is not on that surface.
 */
type StructShape =
  | "object"
  | "array"
  | "set"
  | "string"
  | "number"
  | "owned-draft"
  | "open-client-prop";

type EscapeInvocation =
  | "entry"
  | "opaque"
  /**
   * Called by code the analysis cannot read with arguments it supplies:
   * unmodelled data. Such code can pass only Karst authority it already
   * holds, which escaped (and was charged) when it reached that code.
   */
  | "foreign-data"
  | "owned-draft"
  | "owned-value"
  | "open-client-data"
  | "promise-value"
  | "promise-finally";

type Abs =
  | { t: "bottom" }
  // `literalData`: a member of a summarized literal-data `const` (LITERAL_DATA_MEMBER).
  | { t: "plain"; readonly literalData?: true }
  | { t: "null" }
  | { t: "undef" }
  | { t: "bool"; value: boolean }
  | { t: "tdz" }
  /**
   * `uncharged`: authority the reading route is not charged for ({@link UNCHARGED}); `from`, the
   * imported value it came from, for diagnostics only (not part of the value's key).
   */
  | { t: "unknown"; readonly uncharged?: true; readonly from?: string }
  | { t: "unknown-arg" }
  /**
   * Catch binding when the thrown Abs is not already authority (a capability,
   * unknown-throw, foreign, fn, bound-effect, or an alt containing any). A callee with no thrown
   * lane, or whose thrown Abs is not authority (`throw 1`, an opaque call),
   * still lands here — the closed default. Distinct from PLAIN so member/call
   * cannot fail open to `[]`. Observation and escape stay silent
   * (`catch (e) { log(e); }` must still analyze). Binding a PLAIN explicit
   * throw (`throw 1`) here is deliberate over-taint: `catch (e) { return e.foo(); }`
   * gains an envelope effect it does not need. A helper that throws a capability
   * is exact: `Call` joins the callee summary's thrown lane so `try { g(); }`
   * / `throw g()` / `const x = g(); throw x` bind that Abs, not this sentinel.
   */
  | { t: "unknown-throw"; path: readonly string[] }
  | { t: "cap"; path: readonly string[]; tier: Tier }
  | { t: "bound-effect"; effect: BindingEffectDecl }
  /** A directly imported package binding — opaque code the module was granted reach into. */
  | {
      t: "foreign";
      specifier: string;
      imported: string;
      /** Known API result's callback-argument-zero contract. */
      callbackInvocation?: "owned-draft" | "owned-value";
      /** Analyzer-owned reactive value cell used by exact local consumers. */
      localStateLoc?: LocId;
      /**
       * Analyzer-owned compute cell for lazy memos / writable computeds.
       * Distinct from `localStateLoc` so a later setter overwrite is not
       * mistaken for the deferred computation.
       */
      deferredComputeLoc?: LocId;
    }
  | { t: "unresolved"; name: string }
  /**
   * Resolved roster constructor. Aliases retain constructor identity so native
   * models never select from callee spelling (`const S = Set`,
   * `const P = Promise`).
   */
  | { t: "ctor"; name: string }
  /**
   * `brand` is an analyzer-only mark. `elementDescriptor` sets it; ObjectLit
   * never does. `element` is the descriptor; `element-attrs` is its `attrs`
   * map so bind names stay attached without painting the rest of the tree
   * `entry`. It is orthogonal to `shape`, which says what the interpreter's
   * own member tables can resolve on this value. `foreign-held` marks a local
   * container that code the analysis cannot read holds
   * ({@link foreignHeldContainersAbs}).
   */
  | {
      t: "struct";
      fields: ReadonlyMap<string, Abs>;
      complete: boolean;
      residual: Abs;
      shape: StructShape;
      brand?: "element" | "element-attrs" | "foreign-held" | "open-arg-tail";
      /**
       * Compiled-open-client ArrayLit/ObjectLit identity. Aliases copy it;
       * member writes rewrite every store occurrence. Distinct allocations
       * get distinct ids. Not a general heap: only these local containers.
       */
      containerId?: LocId;
      /**
       * Authored class whose prototype chain this receiver has
       * ({@link ClassInfo}). Separate from `brand`: an `extends Error`
       * receiver is class-marked and `foreign-held` at once. A struct without
       * a mark that may still be an instance is dispatched by member name.
       */
      classMark?: string;
    }
  | {
      t: "fn";
      id: string;
      caps: ReadonlyMap<string, LocId>;
      /**
       * Conservative degrade. A `fn` Abs holds capture *location ids*, not
       * Abs values, so the mark cannot rewrite `ctx` sitting in the live
       * store. Marked fns keep their identity and fire; every authority
       * channel leaving the use-site summary (`applyFnAuthorityTier`) lands
       * at envelope instead of a false exact.
       */
      effectsTier?: "envelope";
      /**
       * Code the analysis cannot read holds this function and may have given
       * it own properties (`call`, `bind`, any name): a method call on it
       * also runs that code ({@link foreignHeldContainersAbs}).
       */
      foreignHeld?: true;
    }
  | { t: "alt"; alts: readonly Abs[] };

type FnAbs = Extract<Abs, { t: "fn" }>;

const BOTTOM: Abs = { t: "bottom" };
const PLAIN: Abs = { t: "plain" };
/**
 * A member of a summarized literal-data `const`: plain data, with the same key as {@link PLAIN},
 * marked so a write into it names the summarized `const` ({@link literalDataWrites}).
 */
const LITERAL_DATA_MEMBER: Abs = { t: "plain", literalData: true };
const NULL: Abs = { t: "null" };
const UNDEF: Abs = { t: "undef" };
const BOOL_TRUE: Abs = { t: "bool", value: true };
const BOOL_FALSE: Abs = { t: "bool", value: false };
const TDZ: Abs = { t: "tdz" };
/**
 * Unmodellable value — the analyzer cannot tell defined from missing.
 * Distinct from UNDEF (definite JS `undefined`) and from UNKNOWN_ARG
 * (escaped callback argument; member/call/escape refuse). Bind joins a
 * parameter default at envelope tier, never as an exact write.
 */
const UNKNOWN: Abs = { t: "unknown" };
/**
 * A value carrying authority the reading route is not charged for: unmodelled
 * data a callback receives from code this analysis cannot read
 * ("foreign-data"), or another module's value read here (its row is charged to
 * the reader, but what it holds runs elsewhere). It reads and calls as
 * {@link UNKNOWN}; written into module state it refuses, since a later reader
 * cannot follow it.
 */
const UNCHARGED: Abs = { t: "unknown", uncharged: true };

/** {@link UNCHARGED}, naming the imported value it came from when one is known. */
function unchargedFrom(from: string | undefined): Abs {
  return from === undefined ? UNCHARGED : { t: "unknown", uncharged: true, from };
}

const DEFINITION_POSITIONS = new WeakMap<FnDef, StoredPositionsV1>();

/** {@link definitionPositions} of an analyzed definition, once per definition. */
function definitionPositionsOf(def: FnDef): StoredPositionsV1 {
  let positions = DEFINITION_POSITIONS.get(def);
  if (positions === undefined) {
    positions = definitionPositions(def.paramNodes!, def.body);
    DEFINITION_POSITIONS.set(def, positions);
  }
  return positions;
}

/** The local of another module's function or class `value` holds at any depth of its members. */
function importedFunctionIn(value: Abs, imported: (local: string) => boolean): string | undefined {
  for (const atom of flattenAlts(value)) {
    if (atom.t === "fn") {
      const local = linkedImportLocal(atom.id);
      if (local !== undefined && imported(local)) return local;
    }
    if (atom.t !== "struct") continue;
    for (const field of [atom.residual, ...atom.fields.values()]) {
      const local = importedFunctionIn(field, imported);
      if (local !== undefined) return local;
    }
  }
  return undefined;
}

/** A callee as an author reads it: `'run'`, `'api.get'`, or `a call`. */
function calleeText(node: NormNode): string {
  const path: string[] = [];
  for (let at: NormNode = node; ; at = Member.object(at)) {
    if (Ident.is(at)) return `'${[Ident.name(at), ...path.reverse()].join(".")}'`;
    if (!Member.is(at))
      return path.length === 0 ? "a call" : `a call's '${path.reverse().join(".")}'`;
    path.push(Member.name(at));
  }
}

/** The imported value an {@link UNCHARGED} atom `value` holds came from, when one is known. */
function unchargedOrigin(value: Abs): string | undefined {
  for (const atom of flattenAlts(value)) {
    if (atom.t === "unknown" && atom.uncharged && atom.from !== undefined) return atom.from;
    if (atom.t !== "struct") continue;
    for (const field of [atom.residual, ...atom.fields.values()]) {
      const from = unchargedOrigin(field);
      if (from !== undefined) return from;
    }
  }
  return undefined;
}

/**
 * Whether `value` holds {@link UNCHARGED} or a function or class another
 * module declares (`imported`; its row is charged to a reader, not to this
 * module's state) at any depth of its members or of what a closure captures
 * (`captured` reads a capture's value).
 */
function holdsUncharged(
  value: Abs,
  imported: (local: string) => boolean,
  captured: (loc: LocId) => Abs | undefined = () => undefined,
  seen: Set<LocId> = new Set(),
): boolean {
  for (const atom of flattenAlts(value)) {
    if (atom.t === "unknown" && atom.uncharged) return true;
    if (atom.t === "fn") {
      const local = linkedImportLocal(atom.id);
      if (local !== undefined && imported(local)) return true;
      for (const loc of atom.caps.values()) {
        if (seen.has(loc)) continue;
        seen.add(loc);
        const held = captured(loc);
        if (held !== undefined && holdsUncharged(held, imported, captured, seen)) return true;
      }
    }
    if (atom.t !== "struct") continue;
    if (holdsUncharged(atom.residual, imported, captured, seen)) return true;
    for (const field of atom.fields.values()) {
      if (holdsUncharged(field, imported, captured, seen)) return true;
    }
  }
  return false;
}

/** Realm globals whose result is a primitive or JSON text: callback data does not survive them. */
const PRIMITIVE_CONVERSIONS: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "encodeURI",
]);
/**
 * Canonical unknown future callback argument — used when a parameterized
 * callable escapes without a known instantiation (e.g. Array#filter callback).
 * Pure value ops may collapse it to PLAIN; authority-sensitive uses refuse.
 * Distinct from PLAIN so member/call/escape cannot fail open.
 */
const UNKNOWN_ARG: Abs = { t: "unknown-arg" };
const UNKNOWN_THROW: Abs = { t: "unknown-throw", path: [] };
const CAP_ROOT: Abs = { t: "cap", path: [], tier: "exact" };
const SET_CTOR: Abs = { t: "ctor", name: "Set" };
const MAP_CTOR: Abs = { t: "ctor", name: "Map" };
const ARRAY_CTOR: Abs = { t: "ctor", name: "Array" };
const PROMISE_CTOR: Abs = { t: "ctor", name: "Promise" };
const LINKED_IMPORT_FN_PREFIX = "#linked-import:";
/** A value read from a linked class: the class's code, so any use of it uses the class. */
const LINKED_CLASS_MEMBER_PREFIX = "#linked-class-member:";
const LOCAL_CONSUMER_SPECIFIER = "#effects-local-consumer";
/** Unspellable authored binding; carried by the existing closure/store model. */
const THIS_BINDING = "#this";
const BOUND_TARGET_BINDING = "#bound-target";
const BOUND_ARGS_BINDING = "#bound-args";

function linkedImportFnId(local: string): string {
  return `${LINKED_IMPORT_FN_PREFIX}${local}`;
}

/** The linked import local of a linked callable or of a value read from a linked class. */
function linkedImportLocal(id: string): string | undefined {
  if (id.startsWith(LINKED_IMPORT_FN_PREFIX)) return id.slice(LINKED_IMPORT_FN_PREFIX.length);
  return id.startsWith(LINKED_CLASS_MEMBER_PREFIX)
    ? id.slice(LINKED_CLASS_MEMBER_PREFIX.length)
    : undefined;
}

/** Whether `value` holds a value read from linked class `local` (`C.kind`) and not the class. */
function readsLinkedClassMember(value: Abs, local: string): boolean {
  return flattenAlts(value).some(
    (atom) => atom.t === "fn" && atom.id === `${LINKED_CLASS_MEMBER_PREFIX}${local}`,
  );
}

function isLinkedCallableKind(kind: LinkedModuleImport["kind"]): boolean {
  return kind === "callable" || kind === "class";
}

/** Static function definition (identity + source). Closures are Abs values. */
interface FnDef {
  /** Diagnostics / call-edge name (public for module fns; private for locals). */
  name: string;
  params: string[];
  /** Param nodes, when the definition still has its ParamList. */
  paramNodes?: readonly NormNode[];
  /** Arrow value body (expr or Block) or FuncDecl Block. */
  body: NormNode;
  /** FunctionExpr's optional lexical self-name (visible only inside its body). */
  selfName?: string;
  /**
   * An async function: its thrown completion rejects the returned Promise,
   * which any later handler or `await` may observe.
   */
  async?: true;
  /**
   * A generator: its call is modelled as the body's return value, though the
   * caller receives a generator object whose `next()` yields that value later.
   */
  generator?: true;
  /** Arrows retain the enclosing receiver; other native functions bind at call. */
  lexicalThis?: boolean;
  usesThis?: boolean;
  /** Analysis-only native bind wrapper; target/defaults execute in the original definition. */
  bound?: boolean;
  /** Public module-level function surface (appears in ModuleEffects). */
  public: boolean;
  /** Linked definition or module initializer that owns this body and nested call facts. */
  owner?: LinkedEffectOwner;
  /**
   * A class's construction (`#class:<name>`): field initializers and the
   * constructor body, run on the receiver bound as `this`, or on a fresh one.
   */
  classCtor?: string;
  /** A class method or accessor: its home class (`super` lookups) and placement. */
  classMember?: { readonly className: string; readonly static: boolean };
  /** Every atom of its code, a superset of the names it can look up; see `Analyzer.capturesFor`. */
  captureNames?: ReadonlySet<string>;
}

/** Def ids of one member key of a class: a method, or an accessor pair. */
interface ClassMemberSlot {
  readonly method?: string;
  readonly get?: string;
  readonly set?: string;
}

type ClassMemberRole = keyof ClassMemberSlot;

/**
 * A module top-level `ClassDecl`: its construction def, prototype and static
 * member defs, heritage and fields. The prototype is never written (a write
 * through `X.prototype` refuses), so a receiver's class mark determines every
 * inherited member.
 */
interface ClassInfo {
  readonly name: string;
  readonly node: NormNodeOf<"ClassDecl">;
  readonly ctorId: string;
  readonly heritage: NormNode | undefined;
  readonly instance: ReadonlyMap<string, ClassMemberSlot>;
  readonly statics: ReadonlyMap<string, ClassMemberSlot>;
  readonly instanceFields: readonly NormNodeOf<"ClassField">[];
  readonly staticFields: readonly NormNodeOf<"ClassField">[];
  /**
   * The defs of its `Symbol.iterator`/`Symbol.asyncIterator` members (`ClassComputedMethod`). No
   * string key reaches them: only iteration, a computed read (refused) or a foreign holder does.
   */
  readonly computed: readonly ClassComputedDef[];
  /** Its instance fields with a computed key, initialized in order with the others. */
  readonly computedFields: readonly NormNodeOf<"ClassComputedField">[];
  /** The `#private` names it declares, instance and static. */
  readonly privateNames: ReadonlySet<string>;
}

/** One `ClassComputedMethod` of a class: its def id, its role and its node. */
interface ClassComputedDef {
  readonly id: string;
  readonly role: string;
  readonly node: NormNodeOf<"ClassComputedMethod">;
}

/** Where a key resolves on a class chain. `host` is a heritage the analysis cannot read. */
type ClassLookup =
  | { readonly kind: "slot"; readonly className: string; readonly slot: ClassMemberSlot }
  | { readonly kind: "static-field"; readonly className: string }
  | { readonly kind: "host" }
  | undefined;

function classCtorId(name: string): string {
  return `#class:${name}`;
}

/** A nested ordinary function owns its receiver; arrows share this body's. */
function functionUsesThis(def: FnDef): boolean {
  if (def.usesThis !== undefined) return def.usesThis;
  const pending = [def.body, ...(def.paramNodes ?? [])];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.kind === "This" || node.kind === "Super") return (def.usesThis = true);
    if (node.kind === "FuncDecl" || node.kind === "FunctionExpr") continue;
    for (let i = 0; i < childCount(node); i += 1) {
      if (isRuntimeChild(node, i)) pending.push(childAt(node, i));
    }
  }
  return (def.usesThis = false);
}

/**
 * Every atom of the runtime subtrees `roots`. A name the code there looks up is an atom of one of
 * them, so this is a superset of the captured bindings that code can observe.
 */
function runtimeAtoms(roots: readonly NormNode[]): Set<string> {
  const names = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const node = pending.pop()!;
    for (let i = 0; i < atomCount(node); i += 1) names.add(atomAt(node, i)!);
    for (let i = 0; i < childCount(node); i += 1) {
      if (isRuntimeChild(node, i)) pending.push(childAt(node, i));
    }
  }
  return names;
}

/**
 * Escaped callable retained for zero-or-more later may-invocation.
 * Keys include invocation provenance (entry vs opaque), the original public
 * call-edge publisher (`origin`), and the value identity. `lastStateKey`
 * records the last applied capture-state on this correlated alternative.
 */
interface EscapeFact {
  readonly value: Abs;
  readonly invocation: EscapeInvocation;
  /**
   * Function that first published this escape (public call-edge source).
   * Summary transport / reclose never rewrites origin — never fabricates a
   * new caller→escaped-callback edge for a transported fact.
   */
  readonly origin: string;
  /** Linked projection owner, retained when `origin` is a synthetic walk name. */
  readonly linkedOwner?: LinkedEffectOwner;
  /** Last applied callableStateKey; empty means never applied on this path. */
  lastStateKey: string;
}

/**
 * A value discarded into an ordinary module-state channel must remain
 * authority-free. Re-probe whenever reachable captured store grows.
 */
interface DiscardObligation {
  readonly value: Abs;
  readonly cellName: string;
  /** Last probed capture-state key for this obligation. */
  lastCaptureKey: string;
}

/**
 * One path-correlated escape/discard alternative: facts that coexist on a
 * concrete control-flow path share this capture-store projection. Exclusive
 * branches become separate alternatives rather than Cartesian-crossing facts
 * against a joined store.
 */
interface EscapeAlt {
  /** Reachable capture-store projection correlated with this path's facts. */
  store: Map<LocId, Abs>;
  readonly escaped: Map<string, EscapeFact>;
  readonly discards: Map<string, DiscardObligation>;
}

/**
 * First-class abstract escape/discard lifetime — path-local in WalkState as a
 * bounded disjunction of correlated alternatives; sequential across module
 * evaluation; projected into FnSummary.
 */
interface EscapeSession {
  readonly alts: EscapeAlt[];
}

/**
 * A seeded summary executes with `full`, but memoizes against the independently
 * normalized `identity`. Escaped callbacks additionally name the exact fact
 * removed from that identity so self-reentry hits the provisional SCC summary.
 */
interface SummarySessionSeed {
  readonly full: EscapeSession;
  readonly identity: EscapeSession;
  readonly currentFactKey?: string;
  /** This fact is already being interpreted; consume its provisional SCC value. */
  readonly deferRecursiveEscape: boolean;
  /**
   * The caller owns the retained-session worklist. Record intermediate
   * scheduling stores instead of recursively interpreting the inherited
   * session inside this summary.
   */
  readonly deferSessionReentry: boolean;
  /** Consumer recloses the returned seeded session after applying post-state. */
  readonly deferPrefixAtExit: boolean;
}

/**
 * Interprocedural summary: effects, abstract return, abstract thrown lane,
 * complete post-state projection, and the full path-correlated escape/discard
 * session. `thrown` is lattice bottom when the body has no throw completion.
 */
interface FnSummary {
  readonly effects: readonly EffectEdge[];
  /** Effects emitted by this body itself, before any callee summary is merged. */
  readonly directEffects: readonly EffectEdge[];
  readonly returns: Abs;
  readonly thrown: Abs;
  readonly postStore: ReadonlyMap<LocId, Abs>;
  /** Final value of one simple first parameter (owned callback result channel). */
  readonly firstParamValue: Abs;
  /** Joined stores observed at opaque scheduling points in a deferred summary. */
  readonly reentryStore: ReadonlyMap<LocId, Abs>;
  /** Path-correlated escaped callables + discard obligations from the body. */
  readonly session: EscapeSession;
}

/** Empty recursive/provisional summary — never a completed published result. */
function emptySummary(): FnSummary {
  return {
    effects: [],
    directEffects: [],
    returns: BOTTOM,
    thrown: BOTTOM,
    postStore: new Map(),
    firstParamValue: BOTTOM,
    reentryStore: new Map(),
    session: emptySession(),
  };
}

function emptySession(): EscapeSession {
  return { alts: [] };
}

function emptySummarySessionSeed(): SummarySessionSeed {
  return {
    full: emptySession(),
    identity: emptySession(),
    deferRecursiveEscape: false,
    deferSessionReentry: false,
    deferPrefixAtExit: false,
  };
}

function emptyAlt(): EscapeAlt {
  return { store: new Map(), escaped: new Map(), discards: new Map() };
}

function linkedOwnerKey(owner: LinkedEffectOwner | undefined): string {
  if (owner === undefined) return "";
  return owner.kind === "module-init" ? "module-init" : `definition:${owner.localName}`;
}

function escapeFactKey(
  f: Pick<EscapeFact, "value" | "invocation" | "origin" | "linkedOwner">,
): string {
  return `${f.invocation}:${f.origin}:${linkedOwnerKey(f.linkedOwner)}:${absKey(f.value)}`;
}

function discardObligationKey(d: Pick<DiscardObligation, "value" | "cellName">): string {
  return `${d.cellName}:${absKey(d.value)}`;
}

function cloneEscapeFact(f: EscapeFact): EscapeFact {
  return {
    value: cloneAbs(f.value),
    invocation: f.invocation,
    origin: f.origin,
    ...(f.linkedOwner === undefined ? {} : { linkedOwner: f.linkedOwner }),
    lastStateKey: f.lastStateKey,
  };
}

function cloneDiscardObligation(d: DiscardObligation): DiscardObligation {
  return { value: cloneAbs(d.value), cellName: d.cellName, lastCaptureKey: d.lastCaptureKey };
}

function cloneAlt(a: EscapeAlt): EscapeAlt {
  const escaped = new Map<string, EscapeFact>();
  for (const [k, v] of a.escaped) escaped.set(k, cloneEscapeFact(v));
  const discards = new Map<string, DiscardObligation>();
  for (const [k, v] of a.discards) discards.set(k, cloneDiscardObligation(v));
  return { store: cloneStore(a.store), escaped, discards };
}

function cloneSession(s: EscapeSession): EscapeSession {
  return { alts: s.alts.map(cloneAlt) };
}

function altStructuralKey(a: EscapeAlt): string {
  // Compute each potentially large Abs key once. Calling escapeFactKey from a
  // sort comparator repeated the same closure-graph canonicalization O(n log n)
  // times for every session identity check.
  const facts = [...a.escaped.values()]
    .map((fact) => [escapeFactKey(fact), fact] as const)
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  const discs = [...a.discards.values()]
    .map((obligation) => [discardObligationKey(obligation), obligation] as const)
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  const storeEntries = [...a.store.entries()].sort((x, y) =>
    x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0,
  );
  return checkedStructuralKey(
    absGraphCanonical((encode) => [
      "alt",
      facts.map(([, fact]) => [
        fact.invocation,
        fact.origin,
        linkedOwnerKey(fact.linkedOwner),
        encode(fact.value),
      ]),
      discs.map(([, obligation]) => [obligation.cellName, encode(obligation.value)]),
      storeEntries.map(([loc, value]) => [loc, encode(value)]),
    ]),
    "escape alternative key",
  );
}

function sessionFactCount(s: EscapeSession): number {
  let n = 0;
  for (const alt of s.alts) n += alt.escaped.size;
  return n;
}

function sessionDiscardCount(s: EscapeSession): number {
  let n = 0;
  for (const alt of s.alts) n += alt.discards.size;
  return n;
}

function sessionIsEmpty(s: EscapeSession): boolean {
  return s.alts.length === 0 || (sessionFactCount(s) === 0 && sessionDiscardCount(s) === 0);
}

function chargeAltBudget(alts: EscapeAlt[], defName: string): void {
  if (alts.length > MAX_ESCAPE_ALTS) {
    throw budgetRefusal(`${defName}: escape alternative budget exceeded (${MAX_ESCAPE_ALTS})`);
  }
  let facts = 0;
  let discs = 0;
  for (const alt of alts) {
    facts += alt.escaped.size;
    discs += alt.discards.size;
    if (facts > MAX_ESCAPE_FACTS) {
      throw budgetRefusal(`${defName}: escape fact budget exceeded (${MAX_ESCAPE_FACTS})`);
    }
    if (discs > MAX_DISCARD_OBLIGATIONS) {
      throw budgetRefusal(
        `${defName}: discard obligation budget exceeded (${MAX_DISCARD_OBLIGATIONS})`,
      );
    }
  }
}

/** Branch join: union/dedupe alternatives — never Cartesian-cross facts × joined store. */
function joinSessions(a: EscapeSession, b: EscapeSession, defName = "analysis"): EscapeSession {
  if (a.alts.length === 0) return cloneSession(b);
  if (b.alts.length === 0) return cloneSession(a);
  const seen = new Set<string>();
  const alts: EscapeAlt[] = [];
  for (const alt of [...a.alts, ...b.alts]) {
    const key = altStructuralKey(alt);
    if (seen.has(key)) continue;
    seen.add(key);
    alts.push(cloneAlt(alt));
  }
  chargeAltBudget(alts, defName);
  return { alts };
}

/**
 * Sequential composition: every previously feasible alternative coexists with
 * every alternative produced by the later work item. This is deliberately
 * distinct from branch union. Reset application keys so the combined callback
 * and discard set is reclosed after the later definite post-state overwrites
 * overlapping prefix cells (the suffix already contains its callback may-state).
 */
function composeSessions(
  earlier: EscapeSession,
  later: EscapeSession,
  defName = "analysis",
): EscapeSession {
  if (sessionIsEmpty(earlier)) return cloneSession(later);
  if (sessionIsEmpty(later)) return cloneSession(earlier);
  if (later.alts.length > Math.floor(MAX_ESCAPE_ALTS / earlier.alts.length)) {
    throw budgetRefusal(`${defName}: escape alternative budget exceeded (${MAX_ESCAPE_ALTS})`);
  }

  const seen = new Set<string>();
  const alts: EscapeAlt[] = [];
  let factTotal = 0;
  let discardTotal = 0;
  for (const left of earlier.alts) {
    for (const right of later.alts) {
      if (right.escaped.size > MAX_ESCAPE_FACTS - left.escaped.size) {
        throw budgetRefusal(`${defName}: escape fact budget exceeded (${MAX_ESCAPE_FACTS})`);
      }
      if (right.discards.size > MAX_DISCARD_OBLIGATIONS - left.discards.size) {
        throw budgetRefusal(
          `${defName}: discard obligation budget exceeded (${MAX_DISCARD_OBLIGATIONS})`,
        );
      }
      const store = cloneStore(left.store);
      for (const [loc, value] of right.store) {
        store.set(loc, cloneAbs(value));
      }

      const escaped = new Map<string, EscapeFact>();
      for (const fact of [...left.escaped.values(), ...right.escaped.values()]) {
        const reset = cloneEscapeFact({ ...fact, lastStateKey: "" });
        escaped.set(escapeFactKey(reset), reset);
      }

      const discards = new Map<string, DiscardObligation>();
      for (const obligation of [...left.discards.values(), ...right.discards.values()]) {
        const reset = cloneDiscardObligation({ ...obligation, lastCaptureKey: "" });
        discards.set(discardObligationKey(reset), reset);
      }

      const alt: EscapeAlt = { store, escaped, discards };
      const key = altStructuralKey(alt);
      if (seen.has(key)) continue;
      if (escaped.size > MAX_ESCAPE_FACTS - factTotal) {
        throw budgetRefusal(`${defName}: escape fact budget exceeded (${MAX_ESCAPE_FACTS})`);
      }
      if (discards.size > MAX_DISCARD_OBLIGATIONS - discardTotal) {
        throw budgetRefusal(
          `${defName}: discard obligation budget exceeded (${MAX_DISCARD_OBLIGATIONS})`,
        );
      }
      seen.add(key);
      alts.push(alt);
      factTotal += escaped.size;
      discardTotal += discards.size;
    }
  }
  chargeAltBudget(alts, defName);
  return { alts };
}

function sessionEqual(a: EscapeSession, b: EscapeSession): boolean {
  if (a.alts.length !== b.alts.length) return false;
  const ak = a.alts.map(altStructuralKey).sort();
  const bk = b.alts.map(altStructuralKey).sort();
  for (let i = 0; i < ak.length; i++) {
    if (ak[i] !== bk[i]) return false;
  }
  return true;
}

/** Canonical summary-key component; application memo fields are intentionally excluded. */
function sessionStructuralKey(session: EscapeSession): string {
  return composeStructuralKeys(
    "session",
    session.alts.map(altStructuralKey).sort(),
    "summary session key",
  );
}

/** Fold one EscapeFact against a prior entry, preserving a prior lastStateKey. */
function foldEscapeFact(f: EscapeFact, prev: EscapeFact | undefined): EscapeFact {
  return {
    value: cloneAbs(f.value),
    invocation: f.invocation,
    origin: f.origin,
    ...(f.linkedOwner === undefined ? {} : { linkedOwner: f.linkedOwner }),
    lastStateKey: prev?.lastStateKey && !f.lastStateKey ? prev.lastStateKey : f.lastStateKey,
  };
}

/** Fold one DiscardObligation against a prior entry, preserving a prior lastCaptureKey. */
function foldDiscardObligation(
  d: DiscardObligation,
  prev: DiscardObligation | undefined,
): DiscardObligation {
  return {
    value: cloneAbs(d.value),
    cellName: d.cellName,
    lastCaptureKey:
      prev?.lastCaptureKey && !d.lastCaptureKey ? prev.lastCaptureKey : d.lastCaptureKey,
  };
}

/**
 * Strip UNKNOWN_ARG only on the opaque summary-return-to-same-consumer channel.
 * Nested alts/structs are walked; authority-sensitive uses of UNKNOWN_ARG elsewhere
 * remain rejected.
 */
function sanitizeOpaqueReturn(a: Abs): Abs {
  if (a.t === "unknown-arg") return BOTTOM;
  if (
    a.t === "bottom" ||
    a.t === "plain" ||
    a.t === "null" ||
    a.t === "undef" ||
    a.t === "tdz" ||
    a.t === "unknown"
  ) {
    return a;
  }
  if (a.t === "alt") {
    const cleaned = a.alts.map(sanitizeOpaqueReturn).filter((x) => x.t !== "bottom");
    if (cleaned.length === 0) return BOTTOM;
    return joinAbs(...cleaned);
  }
  if (a.t === "struct") {
    const fields = new Map<string, Abs>();
    for (const [k, v] of a.fields) {
      const c = sanitizeOpaqueReturn(v);
      if (c.t !== "bottom") fields.set(k, c);
    }
    const residual = sanitizeOpaqueReturn(a.residual);
    if (fields.size === 0 && residual.t === "bottom") return BOTTOM;
    const cleaned: Extract<Abs, { t: "struct" }> = {
      t: "struct",
      fields,
      complete: a.complete,
      residual,
      shape: a.shape,
    };
    if (a.brand !== undefined) cleaned.brand = a.brand;
    if (a.classMark !== undefined) cleaned.classMark = a.classMark;
    return cleaned;
  }
  return a;
}

// ---------------------------------------------------------------------------
// Multi-value lattice helpers
// ---------------------------------------------------------------------------

/** Budget counter for Abs canonicalization (reset per top-level absKey call). */
interface AbsBudget {
  nodes: number;
}

/** Shared closure-capture tables for one compound abstract-value key. */
interface AbsCanonicalGraph {
  readonly values: unknown[];
  readonly valueByKey: Map<string, number>;
  readonly atomicValueByIdentity: WeakMap<Abs, number>;
  readonly captureTables: Array<readonly (readonly [string, LocId])[]>;
  readonly captureTableByKey: Map<string, number>;
  readonly containerIds: LocId[];
  readonly containerIdByKey: Map<LocId, number>;
}

/** Identities of the containers a module value holds, at any depth. */
function moduleValueContainerIds(root: Abs | undefined): Set<LocId> {
  const ids = new Set<LocId>();
  const pending = [root];
  const seen = new Set<Abs>();
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === undefined || seen.has(value)) continue;
    seen.add(value);
    if (value.t === "alt") pending.push(...value.alts);
    if (value.t !== "struct") continue;
    if (value.containerId !== undefined) ids.add(value.containerId);
    pending.push(...value.fields.values(), value.residual);
  }
  return ids;
}

/** Budget and bound refusals: deterministic metering, never turned into an impact gap. */
const budgetRefusals = new WeakSet<EffectsRejectError>();

/** Member-assignment refusals whose target is a member of a summarized literal-data `const`. */
const literalDataWrites = new WeakSet<EffectsRejectError>();

/** The refusal of a value too large to analyze: its depth, nodes or canonical key. */
const VALUE_TOO_LARGE = "KST_ANALYZED_VALUE_TOO_LARGE";

function budgetRefusal(
  detail: string,
  code: "KST_UNSUPPORTED_SOURCE_FORM" | typeof VALUE_TOO_LARGE = "KST_UNSUPPORTED_SOURCE_FORM",
): EffectsRejectError {
  const error = new EffectsRejectError(code, detail);
  budgetRefusals.add(error);
  return error;
}

function budgetReject(detail: string): never {
  throw budgetRefusal(detail);
}

function valueTooLargeReject(detail: string): never {
  throw budgetRefusal(detail, VALUE_TOO_LARGE);
}

/**
 * `run`'s result; a too-large value's refusal that names no declaration yet is attributed to
 * `localName` in `modulePath`, the declaration whose analysis ran.
 */
export function withValueTooLargeOwner<T>(
  localName: string,
  modulePath: string | undefined,
  run: () => T,
): T {
  try {
    return run();
  } catch (error) {
    if (
      error instanceof EffectsRejectError &&
      error.code === VALUE_TOO_LARGE &&
      error.meta?.localName === undefined
    ) {
      throw ownedRefusal(error, localName, modulePath);
    }
    throw error;
  }
}

/** Whether `error` is a budget or bound refusal of analysis ({@link budgetRefusal}). */
export function isAnalysisBudgetRefusal(error: unknown): boolean {
  return error instanceof EffectsRejectError && budgetRefusals.has(error);
}

/**
 * `error` attributed to the top-level declaration `localName` whose analysis raised it, in
 * `modulePath` when known. A too-large value's message names both.
 */
function ownedRefusal(
  error: EffectsRejectError,
  localName: string,
  modulePath: string | undefined,
  walkName: string = localName,
): EffectsRejectError {
  const detail = error.message.slice(error.code.length + 2);
  const rest = detail.startsWith(`${walkName}: `) ? detail.slice(walkName.length + 2) : undefined;
  const authoredDetail =
    error.code === VALUE_TOO_LARGE
      ? `${localName}${modulePath === undefined ? "" : ` in ${modulePath}`} reads or builds a value too large to analyze: ${rest ?? detail}`
      : rest === undefined
        ? detail
        : `${localName}: ${rest}`;
  const owner = { localName, ...(modulePath === undefined ? {} : { modulePath }) };
  const authored = new EffectsRejectError(error.code, authoredDetail, {
    ...error.meta,
    ...owner,
    ...(error.fault === undefined || error.repair === undefined
      ? {}
      : {
          diagnostic: {
            fault: error.fault,
            repair: { ...error.repair, params: { ...error.repair.params, ...owner } },
          },
        }),
  });
  if (budgetRefusals.has(error)) budgetRefusals.add(authored);
  if (literalDataWrites.has(error)) literalDataWrites.add(authored);
  return authored;
}

/**
 * Whether `a` is exactly what {@link stringLitAbs} builds: a complete string whose own indices
 * `0..length-1` are PLAIN, with nothing past them and no mark. Field order does not matter.
 */
function isStringLitStruct(a: Extract<Abs, { t: "struct" }>): boolean {
  if (
    a.shape !== "string" ||
    !a.complete ||
    a.residual.t !== "bottom" ||
    a.brand !== undefined ||
    a.classMark !== undefined ||
    a.containerId !== undefined
  ) {
    return false;
  }
  for (let i = 0; i < a.fields.size; i++) {
    if (a.fields.get(String(i))?.t !== "plain") return false;
  }
  return true;
}

/** Exact value rows share repeated structure, including independently cloned values. */
function absCanonical(a: Abs, depth = 0, budget?: AbsBudget, graph?: AbsCanonicalGraph): unknown {
  if (depth > MAX_ABS_DEPTH) {
    valueTooLargeReject(`abstract value depth budget exceeded (${MAX_ABS_DEPTH})`);
  }
  const atomic = a.t !== "struct" && a.t !== "alt";
  if (graph !== undefined && atomic) {
    const cached = graph.atomicValueByIdentity.get(a);
    if (cached !== undefined) return cached;
  }
  const value = absCanonicalValue(a, depth, budget, graph);
  if (graph === undefined) return value;
  const key = JSON.stringify(value);
  let index = graph.valueByKey.get(key);
  if (index === undefined) {
    index = graph.values.length;
    graph.valueByKey.set(key, index);
    graph.values.push(value);
  }
  if (atomic) graph.atomicValueByIdentity.set(a, index);
  return index;
}

/** Injective structural encoding of an Abs (tagged JSON-ready arrays). */
function absCanonicalValue(
  a: Abs,
  depth: number,
  budget: AbsBudget | undefined,
  graph: AbsCanonicalGraph | undefined,
): unknown {
  const b = budget ?? { nodes: 0 };
  b.nodes += 1;
  chargeAbstractValueWork();
  if (b.nodes > MAX_ABS_NODES) {
    valueTooLargeReject(`abstract value node budget exceeded (${MAX_ABS_NODES})`);
  }
  if (depth > MAX_ABS_DEPTH) {
    valueTooLargeReject(`abstract value depth budget exceeded (${MAX_ABS_DEPTH})`);
  }
  switch (a.t) {
    case "bottom":
      return ["bottom"];
    case "plain":
      return ["plain"];
    case "null":
      return ["null"];
    case "undef":
      return ["undef"];
    case "bool":
      return ["bool", a.value];
    case "tdz":
      return ["tdz"];
    case "unknown":
      return a.uncharged ? ["unknown", "uncharged"] : ["unknown"];
    case "unknown-arg":
      return ["unknown-arg"];
    case "unknown-throw":
      return ["unknown-throw", [...a.path]];
    case "fn": {
      const caps = [...a.caps.entries()]
        .map(([k, v]) => [k, v] as const)
        .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
      if (graph !== undefined) {
        const capKey = JSON.stringify(caps);
        let capIndex = graph.captureTableByKey.get(capKey);
        if (capIndex === undefined) {
          capIndex = graph.captureTables.length;
          graph.captureTableByKey.set(capKey, capIndex);
          graph.captureTables.push(caps);
        }
        const key =
          a.effectsTier === "envelope"
            ? ["fn", a.id, ["caps", capIndex], "envelope"]
            : ["fn", a.id, ["caps", capIndex]];
        return a.foreignHeld ? [...key, "foreign-held"] : key;
      }
      // Exact keys stay `["fn", id, caps]` so unmarked summaries do not move.
      const key =
        a.effectsTier === "envelope" ? ["fn", a.id, caps, "envelope"] : ["fn", a.id, caps];
      return a.foreignHeld ? [...key, "foreign-held"] : key;
    }
    case "cap":
      return ["cap", [...a.path], a.tier];
    case "bound-effect":
      return ["bound", a.effect.kind, a.effect.subject, a.effect.tier ?? "exact"];
    case "foreign": {
      const extras: unknown[] = [];
      if (a.callbackInvocation !== undefined) extras.push(a.callbackInvocation);
      if (a.localStateLoc !== undefined) extras.push(["state", a.localStateLoc]);
      if (a.deferredComputeLoc !== undefined) extras.push(["compute", a.deferredComputeLoc]);
      return extras.length === 0
        ? ["foreign", a.specifier, a.imported]
        : ["foreign", a.specifier, a.imported, ...extras];
    }
    case "unresolved":
      return ["unresolved", a.name];
    case "ctor":
      return ["ctor", a.name];
    case "struct": {
      // A string literal's per-index fields are fixed by its length, so the length stands for them.
      if (isStringLitStruct(a)) return ["string-lit", a.fields.size];
      const fields = [...a.fields.entries()]
        .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
        .map(([k, v]) => [k, absCanonical(v, depth + 1, b, graph)] as const);
      // Both discriminators ride the key. `shape` is positional because every
      // struct has one; `brand` is appended only when set, so unbranded
      // structs keep the shorter tuple they had before the element brand
      // existed. Dropping either would collide two structs that the analyzer
      // treats differently.
      const body = [
        "struct",
        a.complete,
        a.shape,
        fields,
        absCanonical(a.residual, depth + 1, b, graph),
      ];
      const brandedOnly = a.brand === undefined ? body : [...body, a.brand];
      const branded =
        a.classMark === undefined ? brandedOnly : [...brandedOnly, ["class", a.classMark]];
      if (a.containerId === undefined) return branded;
      if (graph !== undefined) {
        let index = graph.containerIdByKey.get(a.containerId);
        if (index === undefined) {
          index = graph.containerIds.length;
          graph.containerIdByKey.set(a.containerId, index);
          graph.containerIds.push(a.containerId);
        }
        return [...branded, ["container", index]];
      }
      return [...branded, ["container", a.containerId]];
    }
    case "alt":
      return ["alt", a.alts.map((x) => absCanonical(x, depth + 1, b, graph))];
  }
}

/**
 * Canonicalize several related abstract values as one graph. Closures created
 * in the same lexical frame commonly share an identical name→location capture
 * map. Store that map once and refer to it by deterministic traversal index;
 * likewise intern each exact tagged value tuple after its children. References
 * are meaningful only beside this graph's complete tables, so separate key
 * computations remain comparable. This is lossless, not a widening or hash;
 * object sharing, field insertion order and clone history do not change it.
 */
function absGraphCanonical(
  build: (encode: (a: Abs, depth?: number) => unknown) => unknown,
): unknown {
  const budget: AbsBudget = { nodes: 0 };
  const graph: AbsCanonicalGraph = {
    values: [],
    valueByKey: new Map(),
    atomicValueByIdentity: new WeakMap(),
    captureTables: [],
    captureTableByKey: new Map(),
    containerIds: [],
    containerIdByKey: new Map(),
  };
  const payload = build((a, depth = 0) => absCanonical(a, depth, budget, graph));
  return graph.containerIds.length === 0
    ? ["abs-graph", graph.captureTables, ["values", graph.values], payload]
    : [
        "abs-graph",
        graph.captureTables,
        ["values", graph.values],
        ["containers", graph.containerIds],
        payload,
      ];
}

// Abs values are persistent: every store/field/capture update constructs a new
// value or map. Cache the canonical form on that immutable object identity so
// equality, joins, and worklist keys do not repeatedly serialize the same
// closure graph. Weak keys keep independent analyses collectable.
const ABS_KEY_CACHE = new WeakMap<Abs, string>();

function absKey(a: Abs): string {
  const cached = ABS_KEY_CACHE.get(a);
  if (cached !== undefined) return cached;
  const key = JSON.stringify(absGraphCanonical((encode) => encode(a)));
  if (key.length > MAX_CANONICAL_KEY_LEN) {
    valueTooLargeReject(`abstract canonical key length exceeded (${MAX_CANONICAL_KEY_LEN})`);
  }
  ABS_KEY_CACHE.set(a, key);
  return key;
}

/** Package-private seam for canonical equality and authority regression tests. */
export { absKey as abstractValueKeyForTest };

/**
 * Forward-ref identity. `absKey` itself is unchanged: UNKNOWN and PLAIN
 * stay distinct for join, write-vs-snapshot, and store equality.
 *
 * The TDZ placeholder for a same-scope forward read is PLAIN. Completing
 * that cell with a Call-of-PLAIN result is UNKNOWN (`entity()`, `[].at(0)`).
 * Recursively rewrite UNKNOWN → PLAIN so a JSX tree that embeds the completed
 * cell compares equal to the placeholder tree.
 * A later fn / cap / struct / foreign still differs.
 *
 * The erasure is safe **of the lattice** and not of the runtime, and the
 * difference is load-bearing. `{ t: "unknown" }` has no children, so authority
 * cannot BE an UNKNOWN and this cannot drop a tag that is there. But
 * Call-of-PLAIN mints that atom for every result — `[remove].at(0)` and
 * `opaque(remove)` included — so a later fn or container wrapped in one is
 * admitted here and then published as the PLAIN placeholder, which
 * UNDER-claims. That is backlog #900, it predates primitive-member modelling
 * (measured ADMIT at `0e42cbd40`, refused only by that modelling's mint), and the repair belongs at the Call
 * mint or at what production publishes, NOT at a second compare-site key.
 */
function eraseUnknownPrecision(a: Abs): Abs {
  switch (a.t) {
    case "unknown":
      return PLAIN;
    case "alt":
      return joinAbs(...flattenAlts(a).map(eraseUnknownPrecision));
    case "struct": {
      const fields = new Map<string, Abs>();
      for (const [k, v] of a.fields) fields.set(k, eraseUnknownPrecision(v));
      return copyStruct(a, fields, eraseUnknownPrecision(a.residual));
    }
    case "bottom":
    case "plain":
    case "null":
    case "undef":
    case "bool":
    case "tdz":
    case "unknown-arg":
    case "unknown-throw":
    case "fn":
    case "cap":
    case "bound-effect":
    case "foreign":
    case "unresolved":
    case "ctor":
      return a;
  }
}

function absForwardProvenanceKey(a: Abs): string {
  return absKey(eraseForwardShapeRefinement(eraseUnknownPrecision(a)));
}

/**
 * Primitive-member modelling treats number/string members, and rest-of-PLAIN as `{}`, as structs.
 * The TDZ placeholder for a same-scope forward read is still PLAIN. That is
 * a precision refinement of a non-authority value, not a change of authority
 * provenance (fn vs PLAIN, a capability or a field-bearing container where a
 * plain value was promised).
 *
 * Kept on this compare-site key, not in `eraseUnknownPrecision`. That helper
 * rebuilds structs (brand rides the slot) and is the documented UNKNOWN→PLAIN
 * walk; collapsing shapes there would change any future caller.
 *
 * Empty complete unbranded `{}` is rest-of-PLAIN's mint. A field-bearing
 * object, an array, or a Set still differs — those are containers.
 */
function eraseForwardShapeRefinement(a: Abs): Abs {
  if (a.t === "alt") {
    return joinAbs(...flattenAlts(a).map(eraseForwardShapeRefinement));
  }
  if (a.t !== "struct") return a;
  const fields = new Map<string, Abs>();
  for (const [k, v] of a.fields) fields.set(k, eraseForwardShapeRefinement(v));
  const residual = eraseForwardShapeRefinement(a.residual);
  const rebuilt = copyStruct(a, fields, residual);
  if (absCarriesAuthority(rebuilt) || rebuilt.brand !== undefined) return rebuilt;
  if (rebuilt.shape === "number" || rebuilt.shape === "string") return PLAIN;
  if (
    rebuilt.shape === "object" &&
    rebuilt.complete &&
    rebuilt.fields.size === 0 &&
    rebuilt.residual.t === "bottom"
  ) {
    return PLAIN;
  }
  return rebuilt;
}

function flattenAlts(a: Abs): Abs[] {
  if (a.t === "bottom") return [];
  if (a.t === "alt") {
    const out: Abs[] = [];
    for (const x of a.alts) out.push(...flattenAlts(x));
    return out;
  }
  return [a];
}

function isDefinitelyNullishAbs(a: Abs): boolean {
  const atoms = flattenAlts(a);
  return atoms.length > 0 && atoms.every((atom) => atom.t === "null" || atom.t === "undef");
}

function withoutNullishAbs(a: Abs): Abs {
  return joinAbs(...flattenAlts(a).filter((atom) => atom.t !== "null" && atom.t !== "undef"));
}

/** Thrown Abs already carries authority a catch binding must keep. */
function isAuthorityThrow(a: Abs): boolean {
  return a.t !== "bottom" && absCarriesAuthority(a);
}

/** True when Abs may be TDZ (atom or alt containing tdz). */
function mayTdz(a: Abs): boolean {
  for (const atom of flattenAlts(a)) {
    if (atom.t === "tdz") return true;
  }
  // bare tdz is not bottom-filtered
  return a.t === "tdz";
}

/**
 * True when a *supplied* argument might still be JS `undefined`, so a
 * parameter default can still run. `unknown` / `unknown-arg` / `unresolved`
 * are unknown actuals, and an open client prop may be optional. An alt that includes UNDEF is a
 * may-undefined join (`1` ⊔ `undefined`). A bare PLAIN is not this — that is a present defined
 * non-capability value (`helper(1)`, `helper(plain)`, `helper(null)`).
 */
function absMayBeUndefined(a: Abs): boolean {
  return flattenAlts(a).some(
    (atom) =>
      atom.t === "undef" ||
      atom.t === "unknown" ||
      atom.t === "unknown-arg" ||
      atom.t === "unresolved" ||
      (atom.t === "struct" && atom.shape === "open-client-prop"),
  );
}

function containsUnknown(a: Abs): boolean {
  for (const atom of flattenAlts(a)) {
    if (atom.t === "unknown") return true;
  }
  return false;
}

function copyFn(a: FnAbs, caps: ReadonlyMap<string, LocId> = a.caps): FnAbs {
  const copy: FnAbs =
    a.effectsTier === "envelope"
      ? { t: "fn", id: a.id, caps, effectsTier: "envelope" }
      : { t: "fn", id: a.id, caps };
  if (a.foreignHeld) copy.foreignHeld = true;
  return copy;
}

function degradeEffectsToEnvelope(effects: readonly EffectEdge[]): EffectEdge[] {
  return effects.map((e) => ({ kind: e.kind, subject: e.subject, tier: "envelope" }));
}

/**
 * Use-site policy after a cached (exact) summary is computed. The cache key
 * ignores the mark so an unmarked call of the same body does not inherit
 * the taint.
 *
 * The invariant is not tag-exhaustiveness on Abs. It is totality over every
 * authority *channel* leaving a marked `FnSummary`:
 *
 * - `effects`  — published reads/writes/calls. Degrade every tier.
 * - `returns`  — the caller members / invokes this Abs. Degrade the value.
 * - `thrown`   — catch binding / throw completion. Degrade the value.
 * - `postStore`— loc→Abs the caller strong-applies into its store. Degrade
 *                every *written* value. Unchanged input snapshots stay exact:
 *                `ctx` is in this map because it is a capture, and rewriting
 *                that cell would taint every other user of the live loc.
 *                Mapping the copy sitting in `held` does not touch that loc.
 * - `session`  — escaped facts + discard obligations + correlated alt stores.
 *                Fact / discard Abs values always degrade (authority leaving
 *                as a value). `alt.store` is the same loc→Abs door as
 *                `postStore`: degrade writes, leave unchanged snapshots.
 *
 * `preStore` is the pre-call snapshot of reachable locs (summary context).
 * Without it, loc→Abs maps degrade in full — never apply that result onto
 * a live store that still holds `ctx`.
 */
function applyFnAuthorityTier(
  summary: FnSummary,
  fn: FnAbs,
  preStore?: ReadonlyMap<LocId, Abs>,
): FnSummary {
  if (fn.effectsTier !== "envelope") return summary;
  return {
    effects: degradeEffectsToEnvelope(summary.effects),
    directEffects: degradeEffectsToEnvelope(summary.directEffects),
    returns: degradeAuthorityToEnvelope(summary.returns),
    thrown: degradeAuthorityToEnvelope(summary.thrown),
    postStore: degradeStoreChannel(summary.postStore, preStore),
    firstParamValue: degradeAuthorityToEnvelope(summary.firstParamValue),
    reentryStore: degradeStoreChannel(summary.reentryStore, preStore),
    session: degradeSessionChannel(summary.session, preStore),
  };
}

/** Loc→Abs channel: degrade writes; keep unchanged input snapshots exact. */
function degradeStoreChannel(
  store: ReadonlyMap<LocId, Abs>,
  preStore?: ReadonlyMap<LocId, Abs>,
): Map<LocId, Abs> {
  const out = abstractStore();
  for (const [loc, val] of store) {
    const pre = preStore?.get(loc);
    out.set(
      loc,
      pre !== undefined && absKey(pre) === absKey(val)
        ? cloneAbs(val)
        : degradeAuthorityToEnvelope(val),
    );
  }
  return out;
}

/**
 * Session channel. Fact / discard values always degrade (and rekey — the
 * fact key includes the Abs). Alt stores follow {@link degradeStoreChannel}.
 */
function degradeSessionChannel(
  session: EscapeSession,
  preStore?: ReadonlyMap<LocId, Abs>,
): EscapeSession {
  return {
    alts: session.alts.map((alt) => {
      const escaped = new Map<string, EscapeFact>();
      for (const fact of alt.escaped.values()) {
        const next: EscapeFact = {
          value: degradeAuthorityToEnvelope(fact.value),
          invocation: fact.invocation,
          origin: fact.origin,
          ...(fact.linkedOwner === undefined ? {} : { linkedOwner: fact.linkedOwner }),
          lastStateKey: fact.lastStateKey,
        };
        const key = escapeFactKey(next);
        escaped.set(key, foldEscapeFact(next, escaped.get(key)));
      }
      const discards = new Map<string, DiscardObligation>();
      for (const d of alt.discards.values()) {
        const next: DiscardObligation = {
          value: degradeAuthorityToEnvelope(d.value),
          cellName: d.cellName,
          lastCaptureKey: d.lastCaptureKey,
        };
        const key = discardObligationKey(next);
        discards.set(key, foldDiscardObligation(next, discards.get(key)));
      }
      return {
        store: degradeStoreChannel(alt.store, preStore),
        escaped,
        discards,
      };
    }),
  };
}

/**
 * An unmodellable actual joined with a default must not keep the default's
 * exact tier — that is a false exact claim. Total over every Abs tag: a new
 * discriminant must get an explicit arm or the type checker fails. Caps and
 * bound-effects drop to envelope; structs/alts are walked; `fn` is marked
 * (`effectsTier`) because its captures are location ids, not Abs values, and
 * rewriting the shared store cells would taint every other user of `ctx`.
 * Replacing the fn with UNKNOWN would suppress the write (Call of UNKNOWN is
 * opaque). Non-authority atoms and already-envelope authority are left as-is.
 */
function degradeAuthorityToEnvelope(a: Abs): Abs {
  switch (a.t) {
    case "alt":
      return joinAbs(...flattenAlts(a).map(degradeAuthorityToEnvelope));
    case "cap":
      return { t: "cap", path: [...a.path], tier: "envelope" };
    case "bound-effect":
      return {
        t: "bound-effect",
        effect: {
          kind: a.effect.kind,
          subject: a.effect.subject,
          tier: "envelope",
        },
      };
    case "struct": {
      const fields = new Map<string, Abs>();
      for (const [k, v] of a.fields) fields.set(k, degradeAuthorityToEnvelope(v));
      // Degrading lowers the authority TIER of what the struct holds. It must
      // not lose the element brand: `fieldEscapeInvocation` (below) tests
      // `parent.brand === "element-attrs"` to decide whether an `on[A-Z]` attr
      // is a handler entry, and a degraded descriptor that forgot it silently
      // reclassifies one as `opaque`. That direction OVER-declares, so this is
      // the safe side of the gate — but it is a behaviour change either way,
      // which is why `transition-analysis.test.ts` now pins it against the
      // deletion of this line rather than leaving it to be re-derived.
      // Local-container identity is not authority; dropping it would make
      // aliases of a degraded container miss later member writes.
      return copyStruct(a, fields, degradeAuthorityToEnvelope(a.residual));
    }
    case "fn":
      return { ...a, effectsTier: "envelope" };
    case "unknown-throw":
      // Already envelope when used as a callee / member base.
      return a;
    case "foreign":
      // Reach is envelope on call / coerce / escape.
      return a;
    case "unresolved":
    case "ctor":
    case "bottom":
    case "plain":
    case "null":
    case "undef":
    case "bool":
    case "tdz":
    case "unknown":
    case "unknown-arg":
      return a;
  }
}

/**
 * A member of `obj` when no earlier case knows `obj`'s shape. Any key of an unshaped value may be
 * missing (`args.x`), so a parameter default may bind when it is passed as the argument.
 */
function unshapedMember(obj: Abs): Abs {
  return obj.t === "plain" ? joinAbs(PLAIN, UNDEF) : PLAIN;
}

/**
 * True when a supplied argument is certainly not `undefined`, so its parameter's default does not
 * run at all. Stricter than `!absMayBeUndefined`: PLAIN covers a defined value and a member read of
 * an unshaped value alike (`helper(xs.length)`, `helper(args.x)`), so what a default does still
 * counts for it.
 */
function absCertainlyDefined(a: Abs): boolean {
  const atoms = flattenAlts(a);
  return (
    atoms.length > 0 &&
    atoms.every(
      (atom) =>
        (atom.t === "struct" && atom.shape !== "open-client-prop") ||
        atom.t === "fn" ||
        atom.t === "ctor" ||
        atom.t === "null" ||
        atom.t === "bool",
    )
  );
}

/**
 * Parameter-default bind. JS evaluates the default only when the argument
 * is `undefined`. Joining it into a present defined actual publishes a
 * false exact effect (`helper(1)` with `c = ctx` cannot write).
 *
 * 1. argument absent or definitely `undefined` (BOTTOM, UNDEF) → the default
 * 2. argument present and provably not `undefined` → the argument only
 * 3. argument present but possibly `undefined` → join both (conservative)
 * 4. argument contains UNKNOWN → join, then degrade authority to envelope
 */
function bindParamDefault(arg: Abs | undefined, defAbs: Abs): Abs {
  // Absent, including public-entry BOTTOM for a defaulted formal.
  // Definite UNDEF is the same JS actual as an omitted slot.
  if (arg === undefined || arg.t === "bottom" || arg.t === "undef") return defAbs;
  if (absMayBeUndefined(arg)) {
    const joined = joinAbs(arg, defAbs);
    return containsUnknown(arg) ? degradeAuthorityToEnvelope(joined) : joined;
  }
  return arg;
}

/**
 * Splice a complete array-shaped struct (`"0".."n-1"`, no residual).
 * Anything else — incomplete, non-contiguous, alt, residual — is unknown arity.
 */
function spliceCompleteArrayAbs(v: Abs): Abs[] | null {
  if (v.t !== "struct" || !v.complete || v.residual.t !== "bottom") return null;
  const n = v.fields.size;
  const out: Abs[] = [];
  for (let i = 0; i < n; i++) {
    const el = v.fields.get(String(i));
    if (el === undefined) return null;
    out.push(el);
  }
  return out;
}

/** Known empty collection: zero iterations, no dummy element walk. */
function isDefinitelyEmptyCollection(iter: Abs, store: ReadonlyMap<LocId, Abs>): boolean {
  const atoms = flattenAlts(iter);
  if (atoms.length === 0) return false;
  return atoms.every((atom) => {
    const mapCell = nativeMapCell(atom);
    if (mapCell !== undefined) return store.get(mapCell)?.t === "bottom";
    return (
      atom.t === "struct" &&
      (atom.shape === "array" || atom.shape === "set") &&
      atom.complete &&
      atom.fields.size === 0 &&
      atom.residual.t === "bottom"
    );
  });
}

/** Authority packed in a spread operand (elements + residual, or the value). */
function spreadResidualAbs(v: Abs): Abs {
  if (v.t === "alt") return joinAbs(...flattenAlts(v).map(spreadResidualAbs));
  if (v.t === "struct") return joinAbs(...v.fields.values(), v.residual);
  return v;
}

/**
 * Join two versions of one identified local array. Distinct allocations stay
 * distinct alternatives. Length disagreement is a may-write: exclusive slots
 * join residual so a later push/read cannot drop the extra element's authority.
 */
function mergeIdentifiedArrayContainers(
  a: Extract<Abs, { t: "struct" }>,
  b: Extract<Abs, { t: "struct" }>,
): Extract<Abs, { t: "struct" }> {
  if (absKey(a) === absKey(b)) return a;
  const keys = new Set([...a.fields.keys(), ...b.fields.keys()]);
  const fields = new Map<string, Abs>();
  let complete = a.complete && b.complete;
  let residual = joinAbs(a.residual, b.residual);
  for (const k of keys) {
    const av = a.fields.get(k);
    const bv = b.fields.get(k);
    if (av === undefined || bv === undefined) {
      complete = false;
      residual = joinAbs(residual, av ?? BOTTOM, bv ?? BOTTOM);
      fields.set(k, joinAbs(av ?? UNDEF, bv ?? UNDEF));
    } else {
      fields.set(k, joinAbs(av, bv));
    }
  }
  if (residual.t !== "bottom") complete = false;
  return structAbs(fields, complete, residual, a.shape, a.brand ?? b.brand, a.containerId);
}

/**
 * Sequential store snapshots share one container id. Field-wise join keeps
 * every written authority; a later empty updater cannot collapse the prior
 * struct to an unknown residual.
 */
function mergeIdentifiedOwnedDrafts(
  a: Extract<Abs, { t: "struct" }>,
  b: Extract<Abs, { t: "struct" }>,
): Extract<Abs, { t: "struct" }> {
  if (absKey(a) === absKey(b)) return a;
  const keys = new Set([...a.fields.keys(), ...b.fields.keys()]);
  const fields = new Map<string, Abs>();
  let complete = a.complete && b.complete;
  let residual = joinAbs(a.residual, b.residual);
  for (const k of keys) {
    const av = a.fields.get(k);
    const bv = b.fields.get(k);
    if (av === undefined || bv === undefined) {
      complete = false;
      fields.set(k, joinAbs(av ?? BOTTOM, bv ?? BOTTOM));
    } else {
      fields.set(k, joinAbs(av, bv));
    }
  }
  if (residual.t !== "bottom") complete = false;
  return structAbs(fields, complete, residual, "owned-draft", a.brand, a.containerId);
}

/**
 * Join abstract values into a canonical multi-alternative (or a single atom).
 * Identified local arrays merge only with the same container id so store and
 * value joins stay monotonic without collapsing distinct allocations.
 */
function joinAbs(...vals: Abs[]): Abs {
  const identifiedArrays = new Map<LocId, Extract<Abs, { t: "struct" }>>();
  const identifiedDrafts = new Map<LocId, Extract<Abs, { t: "struct" }>>();
  const map = new Map<string, Abs>();
  for (const v of vals) {
    if (v.t === "bottom") continue;
    for (const atom of flattenAlts(v)) {
      // bottom never appears as atom; tdz is retained as a may-alternative
      if (atom.t === "struct" && atom.shape === "array" && atom.containerId !== undefined) {
        const prev = identifiedArrays.get(atom.containerId);
        identifiedArrays.set(
          atom.containerId,
          prev === undefined ? atom : mergeIdentifiedArrayContainers(prev, atom),
        );
        continue;
      }
      if (atom.t === "struct" && atom.shape === "owned-draft" && atom.containerId !== undefined) {
        const prev = identifiedDrafts.get(atom.containerId);
        identifiedDrafts.set(
          atom.containerId,
          prev === undefined ? atom : mergeIdentifiedOwnedDrafts(prev, atom),
        );
        continue;
      }
      map.set(absKey(atom), atom);
    }
  }
  for (const atom of identifiedArrays.values()) {
    map.set(absKey(atom), atom);
  }
  for (const atom of identifiedDrafts.values()) {
    map.set(absKey(atom), atom);
  }
  const alts = [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map((e) => e[1]);
  if (alts.length === 0) return BOTTOM;
  if (alts.length === 1) return alts[0]!;
  return { t: "alt", alts };
}

/** Abs values are persistent; only the store/session maps need fork copies. */
function cloneAbs(a: Abs): Abs {
  chargeAbstractValueWork();
  return a;
}

function abstractStore(): AbstractStore<Abs> {
  return new AbstractStore(chargeAbstractValueWork);
}

function cloneStore(s: Map<LocId, Abs>): Map<LocId, Abs> {
  if (s instanceof AbstractStore) return s.fork();
  const out = abstractStore();
  for (const [k, v] of s) out.set(k, cloneAbs(v));
  return out;
}

/** Pointwise join of two stores (missing key ≈ bottom, never plain). */
function joinStores(a: Map<LocId, Abs>, b: Map<LocId, Abs>): Map<LocId, Abs> {
  const keys = new Set([...a.keys(), ...b.keys()]);
  const out = abstractStore();
  for (const k of keys) {
    out.set(k, joinAbs(a.get(k) ?? BOTTOM, b.get(k) ?? BOTTOM));
  }
  return out;
}

/**
 * Test hook for the thrown-lane `summaryEqual` pin. Known-call code cannot
 * expose an omitted comparison: first compute always moves `returns`
 * BOTTOM→PLAIN, and eager calls see `joined` on the way back. These two
 * summaries already agree on returns/effects/store/session — only `thrown`
 * differs. Deleting the `absKey(a.thrown)` check makes this return true.
 */
export function summaryEqualForTest(
  a: { readonly thrown: "bottom" | "cap" },
  b: { readonly thrown: "bottom" | "cap" },
): boolean {
  const pin = (thrown: "bottom" | "cap"): FnSummary => ({
    effects: [],
    directEffects: [],
    returns: PLAIN,
    thrown: thrown === "cap" ? CAP_ROOT : BOTTOM,
    postStore: new Map(),
    firstParamValue: BOTTOM,
    reentryStore: new Map(),
    session: emptySession(),
  });
  return summaryEqual(pin(a.thrown), pin(b.thrown));
}

function summaryEqual(a: FnSummary, b: FnSummary): boolean {
  if (absKey(a.returns) !== absKey(b.returns)) return false;
  // Thrown is a second lattice channel. Omit this and the worklist treats a
  // still-moving thrown lane as quiescent — dependents keep the stale BOTTOM
  // and a helper-thrown capability stays envelope. Wrong answer, not a hang.
  // The pin is `summaryEqualForTest`, not the cycle cases.
  if (absKey(a.thrown) !== absKey(b.thrown)) return false;
  if (a.effects.length !== b.effects.length) return false;
  for (let i = 0; i < a.effects.length; i++) {
    if (effectStableKey(a.effects[i]!) !== effectStableKey(b.effects[i]!)) return false;
  }
  if (a.directEffects.length !== b.directEffects.length) return false;
  for (let i = 0; i < a.directEffects.length; i++) {
    if (effectStableKey(a.directEffects[i]!) !== effectStableKey(b.directEffects[i]!)) return false;
  }
  if (a.postStore.size !== b.postStore.size) return false;
  for (const [k, v] of a.postStore) {
    if (!b.postStore.has(k) || absKey(v) !== absKey(b.postStore.get(k)!)) return false;
  }
  if (absKey(a.firstParamValue) !== absKey(b.firstParamValue)) return false;
  if (a.reentryStore.size !== b.reentryStore.size) return false;
  for (const [k, v] of a.reentryStore) {
    if (!b.reentryStore.has(k) || absKey(v) !== absKey(b.reentryStore.get(k)!)) return false;
  }
  // Escape/discard facts and their correlated capture projections.
  return sessionEqual(a.session, b.session);
}

function effectStableKey(e: EffectEdge): string {
  return `${e.kind}|${e.subject}|${e.tier}`;
}

/**
 * Instantiate/summary key: tagged structural encoding of fn id, args, and the
 * Abs values of every captured location at the call site (so widening captures
 * cannot leave a stale memo hit).
 */
function checkedStructuralKey(value: unknown, label: string): string {
  const key = JSON.stringify(value);
  if (key.length > MAX_CANONICAL_KEY_LEN) {
    valueTooLargeReject(`${label} length exceeded (${MAX_CANONICAL_KEY_LEN})`);
  }
  return key;
}

/**
 * Injectively compose already-canonical strings without JSON-escaping and
 * duplicating their contents. Each segment is length-prefixed and the final
 * key is checked incrementally against the existing canonical-key budget.
 */
function composeStructuralKeys(tag: string, parts: readonly string[], label: string): string {
  let key = "";
  const append = (part: string): void => {
    const segment = `${part.length}:${part}`;
    if (key.length > MAX_CANONICAL_KEY_LEN - segment.length) {
      valueTooLargeReject(`${label} length exceeded (${MAX_CANONICAL_KEY_LEN})`);
    }
    key += segment;
  };
  append(tag);
  append(String(parts.length));
  for (const part of parts) append(part);
  return key;
}

function argsKey(args: readonly Abs[]): string {
  const budget: AbsBudget = { nodes: 0 };
  return checkedStructuralKey(
    ["args", args.map((a) => absCanonical(a, 0, budget))],
    "abstract argument key",
  );
}

function summaryKey(
  id: string,
  callContext: readonly string[],
  args: readonly Abs[],
  capVals: ReadonlyMap<LocId, Abs>,
): string {
  return checkedStructuralKey(
    absGraphCanonical((encode) => [
      "sum",
      id,
      [...callContext],
      args.map((a) => encode(a)),
      [...capVals.entries()]
        .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
        .map(([loc, value]) => [loc, encode(value)]),
    ]),
    "abstract summary key",
  );
}

function mergeEffectLists(a: readonly EffectEdge[], b: readonly EffectEdge[]): EffectEdge[] {
  const simple = new Map<string, Tier>();
  for (const e of [...a, ...b]) {
    const key = `${e.kind}|${e.subject}`;
    const prev = simple.get(key);
    simple.set(key, prev ? strongestTier(prev, e.tier) : e.tier);
  }
  const out: EffectEdge[] = [];
  for (const [key, tier] of simple) {
    const sep = key.indexOf("|");
    out.push({ kind: key.slice(0, sep) as EffectKind, subject: key.slice(sep + 1), tier });
  }
  out.sort((x, y) => {
    const ra = renderEffect(x);
    const rb = renderEffect(y);
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  });
  return out;
}

function joinSummaries(a: FnSummary, b: FnSummary): FnSummary {
  return {
    effects: mergeEffectLists(a.effects, b.effects),
    directEffects: mergeEffectLists(a.directEffects, b.directEffects),
    returns: joinAbs(a.returns, b.returns),
    thrown: joinAbs(a.thrown, b.thrown),
    postStore: joinStores(new Map(a.postStore), new Map(b.postStore)),
    firstParamValue: joinAbs(a.firstParamValue, b.firstParamValue),
    reentryStore: joinStores(new Map(a.reentryStore), new Map(b.reentryStore)),
    session: joinSessions(a.session, b.session),
  };
}

/** Empty struct with no residual. One constructor — never a second brand drop. */
function emptyStruct(
  complete = true,
  shape: StructShape = "object",
): Extract<Abs, { t: "struct" }> {
  return structAbs(new Map(), complete, BOTTOM, shape);
}

function structAbs(
  fields: ReadonlyMap<string, Abs>,
  complete: boolean,
  residual: Abs,
  shape: StructShape,
  brand?: "element" | "element-attrs" | "foreign-held" | "open-arg-tail",
  containerId?: LocId,
  classMark?: string,
): Extract<Abs, { t: "struct" }> {
  const out: Extract<Abs, { t: "struct" }> = { t: "struct", fields, complete, residual, shape };
  if (brand !== undefined) out.brand = brand;
  if (containerId !== undefined) out.containerId = containerId;
  if (classMark !== undefined) out.classMark = classMark;
  return out;
}

/** Rebuild a struct while keeping shape, brand, class mark and local-container identity. */
function copyStruct(
  source: Extract<Abs, { t: "struct" }>,
  fields: ReadonlyMap<string, Abs>,
  residual: Abs = source.residual,
  complete: boolean = source.complete,
): Extract<Abs, { t: "struct" }> {
  return structAbs(
    fields,
    complete,
    residual,
    source.shape,
    source.brand,
    source.containerId,
    source.classMark,
  );
}

/**
 * Replace every occurrence of one compiled-client local container. Other
 * atoms, including independently allocated equal-looking containers, stay.
 */
function rewriteLocalContainerAbs(value: Abs, containerId: LocId, next: Abs): Abs {
  if (value.t === "alt") {
    return joinAbs(...value.alts.map((atom) => rewriteLocalContainerAbs(atom, containerId, next)));
  }
  if (value.t !== "struct") return value;
  if (value.containerId === containerId) return next;
  const fields = new Map<string, Abs>();
  let changed = false;
  for (const [key, field] of value.fields) {
    const rewritten = rewriteLocalContainerAbs(field, containerId, next);
    if (rewritten !== field) changed = true;
    fields.set(key, rewritten);
  }
  const residual = rewriteLocalContainerAbs(value.residual, containerId, next);
  if (!changed && residual === value.residual) return value;
  return copyStruct(value, fields, residual);
}

/**
 * Whether a plain callee read as `receiver[key]` is an inherited built-in
 * method (`[ctx].at`, `o.valueOf`) rather than a value stored in the
 * receiver, which may be a parameter another module's caller filled.
 */
function inheritedMember(receiver: Abs | null, key: string | null): boolean {
  if (receiver === null || key === null) return false;
  return flattenAlts(receiver).every((atom) => {
    if (atom.t !== "struct") return true;
    const own = atom.fields.get(key);
    if (own !== undefined) return !flattenAlts(own).some((part) => part.t === "plain");
    const indexed = atom.shape === "array" ? /^\d+$/.test(key) : !atom.complete;
    return !indexed || !flattenAlts(atom.residual).some((part) => part.t === "plain");
  });
}

/**
 * Callables a computed-key write (any key may be `Symbol.iterator` or
 * `Symbol.asyncIterator`) or an append left in an open object or array: one
 * of them may be the value's hand-written iteration protocol.
 */
function possibleIterators(atom: Abs, shape: "object" | "array"): Abs[] {
  if (atom.t !== "struct" || atom.shape !== shape || atom.complete) return [];
  return flattenAlts(atom.residual).filter(
    (part) => part.t === "fn" || part.t === "cap" || isUnreadableCallable(part),
  );
}

/**
 * A value that, when called, may run code this analysis does not read here:
 * an imported or declared ambient binding, an unknown value (code that held
 * its container may have stored any function there), or a plain value (a
 * parameter another module's caller may fill with its own function). Every
 * site that decides whether a callable is such code uses this one predicate:
 * what it receives (arguments, receiver) escapes, charged here.
 */
function isUnreadableCallable(atom: Abs): boolean {
  return (
    atom.t === "foreign" || atom.t === "bound-effect" || atom.t === "unknown" || atom.t === "plain"
  );
}

/**
 * An object iterates only through a computed `[Symbol.iterator]` or
 * `[Symbol.asyncIterator]` method, whose protocol is not modelled: every
 * iteration of an object that may have one refuses. Module initialization
 * refuses the array case as well; a function body models it
 * ({@link FnWalk.iteratedProtocol}).
 */
function rejectHandWrittenIterator(value: Abs, owner: string, arrays = false): void {
  for (const atom of flattenAlts(value)) {
    if (
      possibleIterators(atom, "object").length > 0 ||
      (arrays && possibleIterators(atom, "array").length > 0)
    ) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${owner}: a hand-written iterator protocol cannot be analyzed`,
      );
    }
  }
}

/** Compound assignment operators that convert both operands; logical ones do not. */
function convertsOperands(op: string): boolean {
  return op !== "=" && op !== "&&=" && op !== "||=" && op !== "??=";
}

/** Identity of a value code the analysis cannot read may hold: a local container or a function. */
function heldKey(atom: Abs): string | undefined {
  if (atom.t === "fn") return `fn:${atom.id}`;
  if (
    atom.t === "struct" &&
    atom.containerId !== undefined &&
    (atom.shape === "object" || atom.shape === "array")
  ) {
    return `container:${atom.containerId}`;
  }
  return undefined;
}

/** {@link heldKey}s of local objects, arrays and functions reachable through struct members of `value`. */
function collectLocalContainerIds(value: Abs, out: Set<string>): void {
  for (const atom of flattenAlts(value)) {
    const key = heldKey(atom);
    if (key !== undefined) out.add(key);
    if (atom.t !== "struct") continue;
    for (const field of atom.fields.values()) collectLocalContainerIds(field, out);
    collectLocalContainerIds(atom.residual, out);
  }
}

/**
 * Code the analysis cannot read may replace or add any member of a container
 * it holds, at any later time: every occurrence of a held container is
 * branded `foreign-held` and gets UNKNOWN beside each member and an open
 * residual. The brand stays: a later write into the container escapes the
 * written value and keeps UNKNOWN beside it, and a method call on it is also
 * an opaque call ({@link FnWalk.callEvaluated}).
 */
function isForeignHeld(atom: Abs): boolean {
  return (
    (atom.t === "struct" && atom.brand === "foreign-held") ||
    (atom.t === "fn" && atom.foreignHeld === true)
  );
}

function foreignHeldContainersAbs(value: Abs, held: ReadonlySet<string>): Abs {
  if (value.t === "alt") {
    return joinAbs(...value.alts.map((atom) => foreignHeldContainersAbs(atom, held)));
  }
  if (value.t === "fn") {
    return value.foreignHeld || !held.has(heldKey(value)!)
      ? value
      : { ...value, foreignHeld: true };
  }
  if (value.t !== "struct") return value;
  const key = heldKey(value);
  const isHeld = key !== undefined && held.has(key);
  const fields = new Map<string, Abs>();
  for (const [key, field] of value.fields) {
    const next = foreignHeldContainersAbs(field, held);
    fields.set(key, isHeld ? joinAbs(next, UNKNOWN) : next);
  }
  const residual = foreignHeldContainersAbs(value.residual, held);
  if (!isHeld) return copyStruct(value, fields, residual);
  return structAbs(
    fields,
    false,
    joinAbs(residual, UNKNOWN),
    value.shape,
    "foreign-held",
    value.containerId,
    value.classMark,
  );
}

/**
 * Append `push` arguments onto one identified local array. Filling a complete
 * empty array writes exact next indices so a later overwrite of that slot can
 * drop the stored callable. Further appends join residual (may-write) so
 * escaped setter re-entry cannot grow an unbounded exact length.
 */
function pushOntoArrayAbs(
  atom: Extract<Abs, { t: "struct" }>,
  extras: readonly Abs[],
  unknownArity: boolean,
): Extract<Abs, { t: "struct" }> {
  if (extras.length === 0 && !unknownArity) return atom;
  const extra = extras.length === 0 ? BOTTOM : joinAbs(...extras);
  const slots = spliceCompleteArrayAbs(atom);
  if (slots !== null && slots.length === 0 && !unknownArity) {
    const fields = new Map<string, Abs>();
    extras.forEach((item, index) => fields.set(String(index), item));
    return copyStruct(atom, fields, atom.residual, true);
  }
  return copyStruct(atom, atom.fields, joinAbs(atom.residual, extra), false);
}

/**
 * Callback arguments do not need local-container identity. Flatten nested
 * same-shape residuals so escaped map/filter re-entry does not deepen spread
 * objects.
 */
function withoutContainerIds(a: Abs): Abs {
  if (a.t === "alt") return joinAbs(...flattenAlts(a).map(withoutContainerIds));
  if (a.t !== "struct") return a;
  const fields = new Map<string, Abs>();
  for (const [key, value] of a.fields) fields.set(key, withoutContainerIds(value));
  const rest: Abs[] = [];
  for (const atom of flattenAlts(withoutContainerIds(a.residual))) {
    if (atom.t === "struct" && atom.shape === a.shape) {
      for (const [key, value] of atom.fields) {
        fields.set(key, joinAbs(fields.get(key) ?? BOTTOM, value));
      }
      if (atom.residual.t !== "bottom") rest.push(atom.residual);
    } else {
      rest.push(atom);
    }
  }
  const residual = rest.length === 0 ? BOTTOM : joinAbs(...rest);
  return structAbs(
    fields,
    a.complete && residual.t === "bottom",
    residual,
    a.shape,
    undefined,
    undefined,
    a.classMark,
  );
}

/**
 * Top-level statements module initialization runs through the function-body statement walker
 * (`FnWalk.evalStatement`), in source order, charging their effects to module initialization.
 */
const MODULE_INIT_STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "If",
  "For",
  "ForOf",
  "While",
  "SwitchStmt",
  "Try",
  "Block",
]);

function localContainerWriteReject(owner: string, literalDataTarget = false): never {
  const refusal = new EffectsRejectError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `${owner}: local container member assignment is outside the analyzable slice`,
    {
      reason: "unsupported-member-write",
      diagnostic: {
        fault: "user",
        // diagnostics.md registers `fix-parse-error` as KST_UNSUPPORTED_SOURCE_FORM's only repair.
        repair: { id: "fix-parse-error", params: { reason: "unsupported-member-write" } },
      },
    },
  );
  if (literalDataTarget) literalDataWrites.add(refusal);
  throw refusal;
}

function isOwnedDraftStruct(a: Abs): a is Extract<Abs, { t: "struct" }> {
  return a.t === "struct" && a.shape === "owned-draft";
}

function isOwnedWritableStruct(a: Abs): a is Extract<Abs, { t: "struct" }> {
  return (
    a.t === "struct" && (a.shape === "owned-draft" || a.shape === "object" || a.shape === "array")
  );
}

/** Recursively wrap object/array fields so nested draft writes stay owned. */
function asOwnedNestedDraft(value: Abs): Abs {
  if (value.t === "bottom") return BOTTOM;
  if (value.t === "alt") return joinAbs(...flattenAlts(value).map(asOwnedNestedDraft));
  if (isOwnedWritableStruct(value)) return ownedDraftFromSeed(value);
  return cloneAbs(value);
}

/**
 * Exact owned projection input. Alt seeds stay joined field-wise rather than
 * collapsing to an unknown residual, so a later updater still sees prior writes.
 */
function ownedDraftFromSeed(seed: Abs | undefined): Abs {
  if (seed === undefined || seed.t === "bottom") {
    return structAbs(new Map(), false, UNKNOWN, "owned-draft");
  }
  if (seed.t === "alt") {
    return joinAbs(...flattenAlts(seed).map((atom) => ownedDraftFromSeed(atom)));
  }
  if (seed.t === "struct") {
    const fields = new Map<string, Abs>();
    for (const [name, value] of seed.fields) {
      fields.set(name, asOwnedNestedDraft(value));
    }
    const residual = seed.residual.t === "bottom" ? BOTTOM : asOwnedNestedDraft(seed.residual);
    return structAbs(
      fields,
      seed.complete && residual.t === "bottom",
      residual,
      "owned-draft",
      seed.brand,
      seed.shape === "owned-draft" ? seed.containerId : undefined,
      seed.classMark,
    );
  }
  if (seed.t === "undef" || seed.t === "null" || seed.t === "plain" || seed.t === "bool") {
    return structAbs(new Map(), false, UNKNOWN, "owned-draft");
  }
  return structAbs(new Map(), false, cloneAbs(seed), "owned-draft");
}

/** The last name of a PropRead (`[root, ...path]`): the property it reads. */
function propReadFinalName(n: NormNodeOf<"PropRead">): string {
  const count = PropRead.pathSegmentCount(n);
  return count === 0 ? PropRead.root(n) : PropRead.pathSegment(n, count - 1);
}

/** Text of a string or numeric literal key; undefined for any other node. */
function literalKeyText(n: NormNode): string | undefined {
  // A class's `#private` members are keyed `#name` in its model; a string spelling one names
  // another property, so it reads as a computed key.
  if (n.kind === "StrLit") return StrLit.value(n).startsWith("#") ? undefined : StrLit.value(n);
  if (n.kind === "NumLit") return NumLit.value(n);
  return undefined;
}

/** A computed key of an owned draft path (`d.quotes[s]`): any of the draft's keys. */
const ANY_DRAFT_KEY = Symbol("any draft key");
type OwnedDraftKey = string | typeof ANY_DRAFT_KEY;
type OwnedDraftPath = { readonly root: string; readonly path: readonly OwnedDraftKey[] };

/**
 * Ident-rooted Member/Index assignment path (`d.nested[0].handler`, `d.quotes[s].price`). A name
 * `alias` resolves stands for the path it aliases (`const q = d.quotes[s]`).
 */
function ownedDraftAssignPath(
  n: NormNode,
  alias: (name: string) => OwnedDraftPath | undefined = () => undefined,
): OwnedDraftPath | null {
  if (n.kind === "This") return { root: THIS_BINDING, path: [] };
  if (n.kind === "Ident") return alias(Ident.name(n)) ?? { root: Ident.name(n), path: [] };
  if (n.kind === "Member") {
    const base = ownedDraftAssignPath(Member.object(n), alias);
    if (!base) return null;
    return { root: base.root, path: [...base.path, Member.name(n)] };
  }
  if (n.kind === "Index") {
    const base = ownedDraftAssignPath(Index.object(n), alias);
    if (!base) return null;
    return {
      root: base.root,
      path: [...base.path, literalKeyText(Index.index(n)) ?? ANY_DRAFT_KEY],
    };
  }
  return null;
}

/**
 * `obj` with `value` written at `path`. A computed key writes weakly: every field and the residual
 * join the write, so a later read by any key sees the value.
 */
function writeOwnedDraftPath(obj: Abs, path: readonly OwnedDraftKey[], value: Abs): Abs {
  if (path.length === 0) return asOwnedNestedDraft(value);
  if (obj.t === "alt") {
    return joinAbs(...flattenAlts(obj).map((atom) => writeOwnedDraftPath(atom, path, value)));
  }
  const [key, ...rest] = path;
  if (key === undefined) return asOwnedNestedDraft(value);
  let draft: Extract<Abs, { t: "struct" }>;
  if (isOwnedWritableStruct(obj)) {
    draft = obj;
  } else {
    const next = ownedDraftFromSeed(obj);
    draft = next.t === "struct" ? next : structAbs(new Map(), false, next, "owned-draft");
  }
  const write = (current: Abs | undefined) =>
    rest.length === 0
      ? asOwnedNestedDraft(value)
      : writeOwnedDraftPath(current ?? ownedDraftFromSeed(undefined), rest, value);
  const fields = new Map(draft.fields);
  if (key !== ANY_DRAFT_KEY) {
    fields.set(key, write(fields.get(key)));
    return copyStruct(draft, fields);
  }
  for (const [name, field] of draft.fields) fields.set(name, joinAbs(field, write(field)));
  const residual = draft.residual.t === "bottom" ? undefined : draft.residual;
  return copyStruct(draft, fields, joinAbs(draft.residual, write(residual)), false);
}

function isStoreVoidReturn(a: Abs): boolean {
  const atoms = flattenAlts(a);
  return atoms.every(
    (atom) =>
      atom.t === "undef" ||
      atom.t === "bottom" ||
      atom.t === "plain" ||
      atom.t === "null" ||
      atom.t === "bool",
  );
}

function isStoreReplacementReturn(a: Abs): boolean {
  const atoms = flattenAlts(a);
  return (
    atoms.length > 0 &&
    atoms.every((atom) => atom.t !== "undef" && atom.t !== "unknown" && atom.t !== "unknown-arg")
  );
}

function isTdzReject(e: unknown): boolean {
  return e instanceof EffectsRejectError && String(e.message).includes("temporal dead zone");
}

/** Native Solid compute/updater identity is a function value, never callee spelling. */
function isComputeAtom(a: Abs): boolean {
  return a.t === "fn" || a.t === "foreign" || a.t === "bound-effect";
}

/**
 * A native Promise of unmodelled data. Only authenticated native collection
 * calls, `Promise` statics and constructors, the ambient `fetch`, and native
 * Promise methods mint this result provenance.
 */
function isCollectionPromiseMethod(a: Abs): boolean {
  return (
    a.t === "foreign" &&
    a.specifier === LOCAL_CONSUMER_SPECIFIER &&
    (a.imported === "collection-promise:then" ||
      a.imported === "collection-promise:catch" ||
      a.imported === "collection-promise:finally")
  );
}

function collectionPromiseAdapter(a: Abs): { method: string; mode: "call" | "apply" } | undefined {
  if (a.t !== "foreign" || a.specifier !== LOCAL_CONSUMER_SPECIFIER) return undefined;
  for (const method of ["then", "catch", "finally"]) {
    for (const mode of ["call", "apply"] as const) {
      if (a.imported === `collection-promise:${method}:${mode}`) {
        return { method: `collection-promise:${method}`, mode };
      }
    }
  }
  return undefined;
}

function isCollectionPromise(a: Abs): boolean {
  return (
    a.t === "foreign" &&
    a.specifier === LOCAL_CONSUMER_SPECIFIER &&
    a.imported === "collection-promise"
  );
}

const NATIVE_MAP_METHODS = new Set(["get", "set", "forEach", "has"]);
function nativeMapCell(value: Abs): LocId | undefined {
  return value.t === "foreign" &&
    value.specifier === LOCAL_CONSUMER_SPECIFIER &&
    value.imported === "native-map"
    ? value.localStateLoc
    : undefined;
}

/** Minted only by the literal reserved-module import in a compiled server owner. */
function isDatabaseImportPromise(a: Abs): boolean {
  return (
    a.t === "foreign" &&
    a.specifier === LOCAL_CONSUMER_SPECIFIER &&
    a.imported === "database-import-promise"
  );
}

/** `transaction` from `karst/db`: no effect of its own; its callback's effects are the call's. */
const DB_TRANSACTION_CAP: Abs = {
  t: "cap",
  path: ["db", "collection", "transaction"],
  tier: "exact",
};

/** `asSystem` from `karst/auth`: no effect of its own; its callback's effects are the call's. */
const AS_SYSTEM_CAP: Abs = { t: "cap", path: ["auth", "asSystem"], tier: "exact" };

function runsItsCallback(path: readonly string[]): boolean {
  return (
    (path.length === 3 && path[1] === "collection" && path[2] === "transaction") ||
    (path.length === 2 && path[0] === "auth" && path[1] === "asSystem")
  );
}

function databaseModuleNamespace(): Abs {
  const members = new Map<string, Abs>([["drizzle", { t: "cap", path: ["db"], tier: "exact" }]]);
  for (const operation of COLLECTION_OPERATION_NAMES) {
    members.set(operation, { t: "cap", path: ["db", "collection", operation], tier: "entity" });
  }
  members.set("transaction", DB_TRANSACTION_CAP);
  return structAbs(members, true, BOTTOM, "object");
}

function localConsumerAbs(
  imported: string,
  extra?: {
    callbackInvocation?: "owned-draft" | "owned-value";
    localStateLoc?: LocId;
    deferredComputeLoc?: LocId;
  },
): Extract<Abs, { t: "foreign" }> {
  return {
    t: "foreign",
    specifier: LOCAL_CONSUMER_SPECIFIER,
    imported,
    ...(extra?.callbackInvocation === undefined
      ? {}
      : { callbackInvocation: extra.callbackInvocation }),
    ...(extra?.localStateLoc === undefined ? {} : { localStateLoc: extra.localStateLoc }),
    ...(extra?.deferredComputeLoc === undefined
      ? {}
      : { deferredComputeLoc: extra.deferredComputeLoc }),
  };
}

/** Strip type assertions so option literals stay inspectable. */
function unwrapExprNode(n: NormNode): NormNode {
  let cur = n;
  for (;;) {
    if (AsExpr.is(cur)) cur = AsExpr.operand(cur);
    else if (NonNull.is(cur)) cur = NonNull.operand(cur);
    else return cur;
  }
}

/** Field values of a function record that evaluate without running code. */
const RECORD_INERT_FIELD_KINDS: ReadonlySet<string> = new Set([
  "Ident",
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
]);

/**
 * A module-level `const` initializer that is a record of function literals: an object literal of
 * plain keyed methods (async included) and fields, each field a function literal, a primitive
 * literal, a binding or such a record, with at least one function. Evaluating it runs nothing, and
 * each function closes over the module scope, so the record is a definition of its own: its
 * functions' calls and effects are charged to a body that reads it, as a `const h = () => act()`
 * it calls is. A method's `this` is the receiver its call site passes, as for a local record.
 */
export function isFunctionRecordInitializer(init: NormNode): boolean {
  const holdsFunction = (node: NormNode): boolean | undefined => {
    const literal = unwrapExprNode(node);
    if (!ObjectLit.is(literal)) return undefined;
    let holds = false;
    for (let index = 0; index < ObjectLit.propertyCount(literal); index++) {
      const prop = ObjectLit.property(literal, index);
      if (MethodProp.is(prop)) {
        holds = true;
        continue;
      }
      if (!Prop.is(prop)) return undefined;
      const value = unwrapExprNode(Prop.value(prop));
      if (value.kind === "Arrow" || value.kind === "FunctionExpr") holds = true;
      else if (!RECORD_INERT_FIELD_KINDS.has(value.kind)) {
        const nested = holdsFunction(value);
        if (nested === undefined) return undefined;
        holds ||= nested;
      }
    }
    return holds;
  };
  return holdsFunction(init) === true;
}

function boolLitFlag(n: NormNode): "true" | "false" | "maybe" {
  const node = unwrapExprNode(n);
  if (node.kind === "BoolLit" && BoolLit.value(node) === "true") return "true";
  if (node.kind === "BoolLit" && BoolLit.value(node) === "false") return "false";
  return "maybe";
}

/**
 * Installed rc.5 `computed` eagerly `recompute`s unless `options?.lazy` is
 * truthy. Unknown / maybe-lazy options are both eager and deferred: the
 * compute may run at construction and may still be captured for a later
 * read. Never treat an unresolvable `lazy` as definitely deferred.
 */
type MemoLazyMode = "eager" | "deferred" | "both";

function joinMemoLazyMode(a: MemoLazyMode, b: MemoLazyMode): MemoLazyMode {
  return a === b ? a : "both";
}

function lazyFlagToMode(flag: "true" | "false" | "absent" | "maybe"): MemoLazyMode {
  if (flag === "true") return "deferred";
  if (flag === "false" || flag === "absent") return "eager";
  return "both";
}

function objectLitLazyMode(n: NormNodeOf<"ObjectLit">): MemoLazyMode {
  let flag: "true" | "false" | "absent" | "maybe" = "absent";
  const count = ObjectLit.propertyCount(n);
  for (let i = 0; i < count; i++) {
    const prop = ObjectLit.property(n, i);
    if (prop.kind === "Spread") {
      flag = "maybe";
      continue;
    }
    // A method property (`lazy() {}`) reads as its FunctionExpr value, as it
    // did when methods were Prop/ComputedProp with the method marker.
    if (ComputedProp.is(prop) || ComputedMethodProp.is(prop)) {
      const key = unwrapExprNode(
        ComputedProp.is(prop) ? ComputedProp.key(prop) : ComputedMethodProp.key(prop),
      );
      if (key.kind === "StrLit" && StrLit.value(key) === "lazy") {
        flag = boolLitFlag(
          ComputedProp.is(prop) ? ComputedProp.value(prop) : ComputedMethodProp.method(prop),
        );
      } else if (key.kind !== "StrLit" && key.kind !== "NumLit") {
        flag = "maybe";
      }
      continue;
    }
    if (Prop.is(prop)) {
      if (Prop.key(prop) === "lazy") flag = boolLitFlag(Prop.value(prop));
    } else if (MethodProp.is(prop)) {
      if (MethodProp.key(prop) === "lazy") flag = boolLitFlag(MethodProp.method(prop));
    }
  }
  return lazyFlagToMode(flag);
}

function absFlagLazyMode(flag: Abs): MemoLazyMode {
  if (flag.t === "alt") {
    const atoms = flattenAlts(flag);
    if (atoms.length === 0) return "eager";
    return atoms.map(absFlagLazyMode).reduce(joinMemoLazyMode);
  }
  if (flag.t === "bool") return flag.value ? "deferred" : "eager";
  if (flag.t === "undef" || flag.t === "null" || flag.t === "bottom") return "eager";
  return "both";
}

function absLazyMode(options: Abs): MemoLazyMode {
  if (options.t === "alt") {
    const atoms = flattenAlts(options);
    if (atoms.length === 0) return "eager";
    return atoms.map(absLazyMode).reduce(joinMemoLazyMode);
  }
  if (options.t === "struct") {
    const flag = options.fields.get("lazy");
    if (flag === undefined) {
      return options.complete && options.residual.t === "bottom" ? "eager" : "both";
    }
    const fromField = absFlagLazyMode(flag);
    return options.complete && options.residual.t === "bottom"
      ? fromField
      : joinMemoLazyMode(fromField, "both");
  }
  if (
    options.t === "plain" ||
    options.t === "null" ||
    options.t === "undef" ||
    options.t === "bottom" ||
    options.t === "bool"
  ) {
    return options.t === "bool" && options.value ? "deferred" : "eager";
  }
  return "both";
}

function callOptionsLazyMode(
  n: NormNode,
  args: readonly Abs[],
  optionsIndex: number,
): MemoLazyMode {
  // Split kind: CollectionDecl cannot reach here (it has no callee to be a Solid factory).
  const argNodes: readonly NormNode[] | undefined = Call.is(n)
    ? Call.args(n)
    : New.is(n)
      ? New.args(n)
      : ChainCall.is(n)
        ? ChainCall.args(n)
        : undefined;
  if (argNodes === undefined) return "both";
  for (let i = 0; i < argNodes.length && i <= optionsIndex; i++) {
    if (argNodes[i]!.kind === "Spread") return "both";
  }
  const optionsNode = argNodes[optionsIndex];
  const optionsAbs = args[optionsIndex];
  if (optionsNode === undefined && optionsAbs === undefined) return "eager";
  if (optionsNode !== undefined) {
    const literal = unwrapExprNode(optionsNode);
    if (literal.kind === "ObjectLit") return objectLitLazyMode(literal);
  }
  return optionsAbs === undefined ? "eager" : absLazyMode(optionsAbs);
}

/** Commit a setter result as an owned store snapshot with shared identity. */
function commitStoreState(result: Abs, previous: Abs, containerId: LocId): Abs {
  const structs: Extract<Abs, { t: "struct" }>[] = [];
  const leftover: Abs[] = [];
  for (const atom of flattenAlts(result)) {
    if (atom.t === "struct") structs.push(atom);
    else if (atom.t !== "undef" && atom.t !== "bottom" && atom.t !== "plain") leftover.push(atom);
  }
  if (structs.length === 0 && leftover.length === 0) {
    return attachStoreContainerId(
      previous.t === "bottom" ? ownedDraftFromSeed(undefined) : previous,
      containerId,
    );
  }
  const snapshot =
    structs.length === 0
      ? structAbs(new Map(), false, joinAbs(...leftover), "owned-draft")
      : joinAbs(
          ...structs.map((atom) =>
            structAbs(
              new Map([...atom.fields].map(([name, value]) => [name, cloneAbs(value)])),
              atom.complete,
              leftover.length === 0 ? cloneAbs(atom.residual) : joinAbs(atom.residual, ...leftover),
              "owned-draft",
            ),
          ),
        );
  return attachStoreContainerId(snapshot, containerId);
}

function attachStoreContainerId(value: Abs, containerId: LocId): Abs {
  return stampOwnedDraftIdentities(value, containerId);
}

/**
 * Stamp stable owned-draft identity on a store/proxy tree so nested
 * property/index aliases and helper parameters rewrite the same snapshot.
 */
function stampOwnedDraftIdentities(value: Abs, id: LocId): Abs {
  if (value.t === "alt") {
    return joinAbs(...flattenAlts(value).map((atom) => stampOwnedDraftIdentities(atom, id)));
  }
  if (value.t !== "struct") {
    return structAbs(new Map(), false, cloneAbs(value), "owned-draft", undefined, id);
  }
  const fields = new Map<string, Abs>();
  for (const [name, field] of value.fields) {
    fields.set(name, stampOwnedDraftField(field, `${id}#${name}`));
  }
  const residual =
    value.residual.t === "bottom" ? BOTTOM : stampOwnedDraftField(value.residual, `${id}#*`);
  return structAbs(
    fields,
    value.complete && residual.t === "bottom",
    residual,
    "owned-draft",
    value.brand,
    id,
  );
}

function stampOwnedDraftField(value: Abs, id: LocId): Abs {
  if (value.t === "alt") {
    return joinAbs(...flattenAlts(value).map((atom) => stampOwnedDraftField(atom, id)));
  }
  if (
    value.t === "struct" &&
    (value.shape === "owned-draft" || value.shape === "object" || value.shape === "array")
  ) {
    return stampOwnedDraftIdentities(value, id);
  }
  return cloneAbs(value);
}

function restampOwnedDraftRoot(value: Abs): Abs {
  if (value.t === "alt") return joinAbs(...flattenAlts(value).map(restampOwnedDraftRoot));
  if (value.t === "struct" && value.containerId !== undefined) {
    return stampOwnedDraftIdentities(value, value.containerId);
  }
  return value;
}

function collectOwnedDraftsByContainerId(value: Abs, into: Map<LocId, Abs>): void {
  for (const atom of flattenAlts(value)) {
    if (atom.t !== "struct") continue;
    if (atom.shape === "owned-draft" && atom.containerId !== undefined) {
      const prev = into.get(atom.containerId);
      into.set(atom.containerId, prev === undefined ? atom : joinAbs(prev, atom));
    }
    for (const field of atom.fields.values()) collectOwnedDraftsByContainerId(field, into);
    collectOwnedDraftsByContainerId(atom.residual, into);
  }
}

function collectOwnedDraftIds(value: Abs, into: Set<LocId>): void {
  for (const atom of flattenAlts(value)) {
    if (atom.t !== "struct") continue;
    if (atom.shape === "owned-draft" && atom.containerId !== undefined) into.add(atom.containerId);
    for (const field of atom.fields.values()) collectOwnedDraftIds(field, into);
    collectOwnedDraftIds(atom.residual, into);
  }
}

/** createEffect apply: a function or a bundle `{ effect }`. */
function solidEffectApply(applyArg: Abs): Abs | undefined {
  const parts: Abs[] = [];
  for (const atom of flattenAlts(applyArg)) {
    if (isComputeAtom(atom)) parts.push(atom);
    else if (atom.t === "struct") {
      const effect = atom.fields.get("effect");
      if (effect !== undefined && flattenAlts(effect).some(isComputeAtom)) parts.push(effect);
    }
  }
  return parts.length === 0 ? undefined : joinAbs(...parts);
}

function solidEffectError(applyArg: Abs): Abs | undefined {
  const parts: Abs[] = [];
  for (const atom of flattenAlts(applyArg)) {
    if (atom.t !== "struct") continue;
    const error = atom.fields.get("error");
    if (error !== undefined && flattenAlts(error).some(isComputeAtom)) parts.push(error);
  }
  return parts.length === 0 ? undefined : joinAbs(...parts);
}

/** createRenderEffect apply is a function, not an effect bundle. */
function solidRenderEffectApply(applyArg: Abs): Abs | undefined {
  const parts = flattenAlts(applyArg).filter(isComputeAtom);
  return parts.length === 0 ? undefined : joinAbs(...parts);
}

function isForeignNamespace(a: Extract<Abs, { t: "foreign" }>): boolean {
  return a.imported === "*";
}

/**
 * Provenance for an object reached from a validated component PropRead.
 * The marker is analysis-only: compiled client code may mutate this externally
 * reachable object, while an ordinary local struct still fails closed.
 */
function openClientPropAbs(): Extract<Abs, { t: "struct" }> {
  return structAbs(new Map(), false, BOTTOM, "open-client-prop");
}

/**
 * Interp `readProperty` own tables (`packages/nf-interpreter/src/evaluator/stdlib.ts`).
 * Host `Object.prototype` and unlisted Array/Set names are absent there, so they
 * must not look defined here: a gap member (`NATIVE_MEMBER_GAPS`) refuses KST_INTERPRETED_FORM_UNSUPPORTED
 * at the read and any other missing key reads `undefined` (unlisted Set names refuse).
 */
const ARRAY_DEFINED_KEYS: ReadonlySet<string> = new Set([
  "length",
  // ARRAY_METHODS
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "fill",
  "reverse",
  "slice",
  "concat",
  "join",
  "includes",
  "indexOf",
  "lastIndexOf",
  "flat",
  "at",
  // ARRAY_HIGHER_ORDER
  "map",
  "filter",
  "forEach",
  "reduce",
  "find",
  "findIndex",
  "some",
  "every",
  "sort",
  "flatMap",
]);

/** Native Array methods with an item or accumulator callback. */
const ARRAY_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  "filter",
  "map",
  "find",
  "flatMap",
  "every",
  "some",
  "reduce",
  "reduceRight",
  "sort",
  "forEach",
  "findIndex",
  "findLast",
  "findLastIndex",
  "toSorted",
  "toReversed",
  "with",
  "toSpliced",
]);

/** `Object.prototype` members that run or install authored code on their receiver. */
const OBJECT_PROTOTYPE_CODE_METHODS: ReadonlySet<string> = new Set([
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
]);

/**
 * A method call the analysis does not model on a built-in receiver: an
 * engine-provided array, Set, string or number method missing from the
 * modelled tables, or an `Object.prototype` member that runs authored code.
 * Built-in code may call any callback it receives with the receiver's
 * elements, so the call is opaque ({@link FnWalk.callEvaluated}).
 */
function isUnmodelledBuiltinMethod(atom: Abs, key: string): boolean {
  if (atom.t !== "struct" || atom.fields.has(key)) return false;
  if (atom.shape === "object") return OBJECT_PROTOTYPE_CODE_METHODS.has(key);
  if (atom.shape === "array" && NATIVE_ONLY_ARRAY_METHODS.has(key)) return false;
  return (
    (atom.shape === "array" ||
      atom.shape === "set" ||
      atom.shape === "string" ||
      atom.shape === "number") &&
    definedMemberAbs(atom, key) === null
  );
}

/** Compiled-open-client local-container write; not a general mutator roster. */
const ARRAY_LOCAL_WRITE_METHODS: ReadonlySet<string> = new Set(["push"]);

/** Native Promise prototype methods whose handlers receive the receiver's settlement. */
const NATIVE_PROMISE_METHODS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);

/** `Promise.<name>(...)` statics whose result is a native Promise. */
const NATIVE_PROMISE_STATICS: ReadonlySet<string> = new Set([
  "resolve",
  "reject",
  "all",
  "allSettled",
  "any",
  "race",
]);

/**
 * The analysis models an authored async call as its settled value, so an async
 * helper's object result has a definitely absent `then`. Calling a Promise
 * method on such a struct is taken to be the native Promise method; on a real
 * object the call throws, so the extra may-invocation only over-approximates.
 * Returns what each receiver part settles with (the struct itself, or
 * unmodelled data for a native Promise), or null unless at least one part is
 * such a struct and every other part is a native Promise.
 */
function settledStructPromiseValue(receiver: Abs, method: string): Abs | null {
  const parts: Abs[] = [];
  let struct = false;
  for (const atom of flattenAlts(receiver)) {
    if (isCollectionPromise(atom)) {
      parts.push(UNKNOWN);
    } else if (
      atom.t === "struct" &&
      atom.complete &&
      atom.shape !== "open-client-prop" &&
      // An instance's `then`/`catch`/`finally` live on its class, not in its fields.
      atom.classMark === undefined &&
      flattenAlts(structAtKey(atom, method)).every((member) => member.t === "undef")
    ) {
      parts.push(atom);
      struct = true;
    } else {
      return null;
    }
  }
  return struct ? joinAbs(...parts) : null;
}

const SET_DEFINED_KEYS: ReadonlySet<string> = new Set([
  "size",
  // SET_METHODS
  "has",
  "add",
  "delete",
  "clear",
]);

// STRING_METHODS + length. A missing string key that is a gap member refuses KST_INTERPRETED_FORM_UNSUPPORTED at the
// read; any other missing key reads `undefined`.
const STRING_DEFINED_KEYS: ReadonlySet<string> = new Set([
  "length",
  "slice",
  "toUpperCase",
  "toLowerCase",
  "includes",
  "indexOf",
  "lastIndexOf",
  "startsWith",
  "endsWith",
  "trim",
  "trimStart",
  "trimEnd",
  "split",
  "repeat",
  "padStart",
  "padEnd",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "concat",
  "at",
]);

// NUMBER_METHODS. Same own-only table as interp `readProperty`.
const NUMBER_DEFINED_KEYS: ReadonlySet<string> = new Set(["toFixed", "toPrecision", "toString"]);

/** An interp-defined `length` / `size` / table method — defined, never UNDEF. */
function definedMemberAbs(obj: Extract<Abs, { t: "struct" }>, key: string): Abs | null {
  if (obj.shape === "array" && ARRAY_DEFINED_KEYS.has(key)) return PLAIN;
  if (obj.shape === "set" && SET_DEFINED_KEYS.has(key)) return PLAIN;
  if (obj.shape === "string" && STRING_DEFINED_KEYS.has(key)) return PLAIN;
  if (obj.shape === "number" && NUMBER_DEFINED_KEYS.has(key)) return PLAIN;
  return null;
}

/** StrLit — complete string, own indices present, past-the-end UNDEF (`"ab"[2]`). */
function stringLitAbs(text: string): Extract<Abs, { t: "struct" }> {
  const fields = new Map<string, Abs>();
  for (let i = 0; i < text.length; i++) fields.set(String(i), PLAIN);
  return structAbs(fields, true, BOTTOM, "string");
}

/**
 * Grant, callable, or foreign authority, walked through structs and alts.
 * UNKNOWN has no children and does not count — that is why `[undefined].at(0)`
 * stays the payload-less atom (envelope) while `[ctx].at(0)` does not.
 */
function absCarriesAuthority(a: Abs): boolean {
  for (const atom of flattenAlts(a)) {
    switch (atom.t) {
      case "cap":
      case "fn":
      case "foreign":
      case "bound-effect":
      case "unknown-throw":
      case "unknown-arg":
        return true;
      case "struct":
        // An instance's prototype members may run authored code.
        if (atom.classMark !== undefined) return true;
        if (absCarriesAuthority(atom.residual)) return true;
        for (const v of atom.fields.values()) {
          if (absCarriesAuthority(v)) return true;
        }
        break;
      case "alt":
      case "bool":
      case "bottom":
      case "ctor":
      case "null":
      case "plain":
      case "tdz":
      case "undef":
      case "unknown":
      case "unresolved":
        break;
    }
  }
  return false;
}

/** Joined known collection elements, or null when the collection is empty. */
function knownCollectionElement(obj: Extract<Abs, { t: "struct" }>): Abs | null {
  const parts: Abs[] = [...obj.fields.values()];
  if (obj.residual.t !== "bottom") parts.push(obj.residual);
  if (parts.length === 0) return null;
  return joinAbs(...parts);
}

/**
 * #902: a Call of an interp-defined member on a receiver that carries
 * authority returns the element Abs when it is known, UNKNOWN otherwise.
 * Returns null when the callee is not such a member — caller keeps the
 * generic Call mint.
 */
function definedMemberCallResult(receiver: Abs, key: string): Abs | null {
  let anyDefined = false;
  const parts: Abs[] = [];
  for (const atom of flattenAlts(receiver)) {
    if (atom.t === "struct" && definedMemberAbs(atom, key) !== null) {
      anyDefined = true;
      if (absCarriesAuthority(atom)) {
        // `at(5)`, a sliced or a filled element: the index may hold nothing.
        parts.push(joinAbs(knownCollectionElement(atom) ?? UNKNOWN, UNDEF));
      } else {
        parts.push(UNKNOWN);
      }
    } else {
      parts.push(UNKNOWN);
    }
  }
  if (!anyDefined) return null;
  return joinAbs(...parts);
}

function isCallOfMember(n: NormNode): boolean {
  // Split kind: CollectionDecl fails `Call.is`; it has no callee, so never a Member callee.
  return Call.is(n) && Call.callee(n).kind === "Member";
}

/**
 * Own-key plus interp-defined length / size / methods. A key the runtime
 * treats as defined must not become UNDEF (#880). Missing own keys stay UNDEF.
 * Residual overwrite of a known object field is applied at the spread site.
 * ArrayLit stores only pre-spread indices, so a present field is a runtime slot.
 */
function structAtKey(obj: Extract<Abs, { t: "struct" }>, key: string): Abs {
  const known = obj.fields.get(key);
  // A container's writes keep a field the run time removed (`shift`, `length = 0`). A signal tuple
  // has no container and keeps its slots.
  if (known !== undefined) {
    return obj.shape === "array" && obj.containerId !== undefined ? joinAbs(known, UNDEF) : known;
  }
  const defined = definedMemberAbs(obj, key);
  // Modelled length / size / methods are defined even on an incomplete struct.
  // Residual is unknown *other* own keys; joining it would make
  // `new Set([undefined]).size` look like UNDEF. An own write that shadows
  // a name (`{ length: undefined }`) is stored in `fields` and returned
  // as `known` above.
  if (defined !== null) return defined;
  // A relaxed member is defined unless an unknown own key replaced it, which the residual holds.
  const absent = isRelaxedMember(obj.shape, key) ? PLAIN : UNDEF;
  if (obj.complete) return absent;
  const parts: Abs[] = [];
  if (obj.residual.t !== "bottom") parts.push(obj.residual);
  // A computed-key write may have been `o["__proto__"] = p`: an unknown key can
  // also resolve to a member a residual object provides as the prototype.
  for (const atom of flattenAlts(obj.residual)) {
    if (atom.t === "struct" && atom.shape !== "open-client-prop")
      parts.push(structAtKey(atom, key));
  }
  parts.push(absent);
  return joinAbs(...parts);
}

/**
 * Object-spread into `fields`. A complete struct copies own keys (the result
 * stays complete). Anything else marks incomplete and joins UNDEF into
 * existing fields — a later explicit write then reseals that key.
 */
function applyObjectSpread(
  fields: Map<string, Abs>,
  complete: boolean,
  residual: Abs,
  v: Abs,
): { complete: boolean; residual: Abs } {
  const atoms = flattenAlts(v);
  const completeStructs = atoms.filter(
    (a): a is Extract<Abs, { t: "struct" }> =>
      a.t === "struct" && a.complete && a.residual.t === "bottom",
  );
  if (atoms.length > 0 && completeStructs.length === atoms.length) {
    const keys = new Set<string>();
    for (const s of completeStructs) {
      for (const k of s.fields.keys()) keys.add(k);
    }
    for (const k of keys) {
      const parts = completeStructs.map((s) => s.fields.get(k) ?? UNDEF);
      fields.set(k, joinAbs(fields.get(k) ?? BOTTOM, ...parts));
    }
    return { complete, residual };
  }
  complete = false;
  for (const [k, val] of fields) {
    fields.set(k, joinAbs(val, v, UNDEF));
  }
  if (atoms.length === 1 && atoms[0]!.t === "struct") {
    const s = atoms[0]!;
    for (const [k, val] of s.fields) {
      if (!fields.has(k)) fields.set(k, joinAbs(val, s.residual, UNDEF));
    }
    return { complete, residual: joinAbs(residual, s.residual) };
  }
  return { complete, residual: joinAbs(residual, v) };
}

function unsupportedParam(param: NormNode): never {
  throw new EffectsRejectError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `unsupported parameter node '${param.kind}'`,
  );
}

/** Names a parameter binds: its name, or every name in its pattern. */
function paramBoundNames(param: NormNode): readonly string[] {
  if (Param.is(param)) return [Param.name(param)];
  if (PatternParam.is(param)) return bindingNames(PatternParam.pattern(param));
  return unsupportedParam(param);
}

/** The first bound name of each parameter, `""` when a pattern binds none. */
function paramFirstNames(params: readonly NormNode[]): string[] {
  return params.map((param) => paramBoundNames(param)[0] ?? "");
}

/** A statement list for `stmtsC`: an array, or a Block whose statements are read in place. */
type StatementList = readonly NormNode[] | NormNodeOf<"Block">;

function statementListCount(stmts: StatementList): number {
  return Array.isArray(stmts) ? stmts.length : Block.statementCount(stmts as NormNodeOf<"Block">);
}

function statementListAt(stmts: StatementList, index: number): NormNode {
  return Array.isArray(stmts)
    ? stmts[index]!
    : Block.statement(stmts as NormNodeOf<"Block">, index);
}

function isFunctionValueExpression(
  node: NormNode,
): node is NormNodeOf<"Arrow"> | NormNodeOf<"FunctionExpr"> {
  return node.kind === "Arrow" || node.kind === "FunctionExpr";
}

/** A FunctionExpr's optional lexical self-name, as an `FnDef` field. */
function selfNameField(node: NormNode): { readonly selfName?: string } {
  const selfName = FunctionExpr.is(node) ? FunctionExpr.name(node) : undefined;
  return selfName === undefined ? {} : { selfName };
}

/** {@link FnDef.async} and {@link FnDef.generator} of a function node. */
function functionFlavorFields(node: NormNode): {
  readonly async?: true;
  readonly generator?: true;
} {
  const flavor = FuncDecl.is(node)
    ? FuncDecl.flavor(node)
    : FunctionExpr.is(node)
      ? FunctionExpr.flavor(node)
      : undefined;
  const isAsync = Arrow.is(node)
    ? Arrow.async(node)
    : InlineServerFunction.is(node)
      ? InlineServerFunction.async(node)
      : InlineServerCallableDecl.is(node) || flavor === "async" || flavor === "async-generator";
  const generator = flavor === "generator" || flavor === "async-generator";
  return { ...(isAsync ? { async: true } : {}), ...(generator ? { generator: true } : {}) };
}

/** Name of a FuncDecl or ComponentDecl. */
function functionOrComponentName(
  node: NormNodeOf<"FuncDecl"> | NormNodeOf<"ComponentDecl">,
): string {
  return node.kind === "FuncDecl" ? FuncDecl.name(node) : ComponentDecl.name(node);
}

/**
 * Current NF declaration carriers that are legal direct Module children but
 * do not execute as generic module-initialization statements. Their native
 * semantic projection has a different owner; accepting these nodes does not
 * authorize the executable-statement fallthrough below. Native data
 * declarations inside a component body are analyzed separately as structural
 * wrappers around their exact Call child.
 */
const NON_EXECUTING_MODULE_DECLARATION_KINDS: ReadonlySet<NormNode["kind"]> = new Set([
  "TypeAliasDecl",
  "InterfaceDecl",
  "GlobalAugmentation",
  "FuncOverload",
  // An enum's member initializers are constant enum expressions (`enumMembers`): building its object
  // reads no binding and runs nothing. Its binding holds plain data from the module's start.
  "EnumDecl",
  "ImportDecl",
  "SideEffectImport",
  ...ACTION_DECL_KINDS,
  ...QUERY_DECL_KINDS,
]);

/** {@link NON_EXECUTING_MODULE_DECLARATION_KINDS}, including namespace imports. */
function isNonExecutingModuleDeclaration(stmt: NormNode): boolean {
  // Split kind: `NamespaceImportDecl.is` keeps namespace imports here once they leave `ImportDecl`.
  return NON_EXECUTING_MODULE_DECLARATION_KINDS.has(stmt.kind) || NamespaceImportDecl.is(stmt);
}

/** Node kinds whose meaning depends on the enclosing module's scope or path. */
const MODULE_SCOPED_KINDS: ReadonlySet<NormNode["kind"]> = new Set([
  "Element",
  "Fragment",
  "RefWire",
  "PropRead",
  "DynamicImport",
]);

/** Global names a parametric declaration may read: stdlib and pinned open-client ambients. */
const PARAMETRIC_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  ...DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  ...PINNED_OPEN_CLIENT_AMBIENT_NAMES,
]);

const PARAMETRIC_FUNCTION_GLOBALS = new WeakMap<NormNode, readonly string[] | null>();

/**
 * The global names read by a client function declaration whose body names
 * nothing else outside its own parameters and locals, or `null` when the
 * declaration is not of that shape. Such a declaration is parametric once the
 * caller confirms that neither its module nor the reading module binds any of
 * these names: every authority it can exercise then arrives through its
 * arguments or the shared client globals, so each caller instantiates it with
 * its own values, in its own analysis, and receives what it returns. The shape
 * is derived once per canonical (content-addressed) declaration node.
 */
function parametricFunctionGlobals(node: NormNode): readonly string[] | null {
  if (declaredFunction(node) === undefined) return null;
  const cached = PARAMETRIC_FUNCTION_GLOBALS.get(node);
  if (cached !== undefined) return cached;
  let globals: readonly string[] | null = null;
  if (ambientAuthorityPolicyForTop(node) === "compiled-client-open") {
    const names = [
      ...new Set(
        declarationReferences(node, { mode: "construction" }).map((reference) => reference.name),
      ),
    ];
    if (names.every((name) => PARAMETRIC_GLOBAL_NAMES.has(name))) globals = names;
  }
  const pending: NormNode[] = globals === null ? [] : [node];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (MODULE_SCOPED_KINDS.has(current.kind)) {
      globals = null;
      break;
    }
    for (let i = 0; i < childCount(current); i += 1) {
      if (isRuntimeChild(current, i)) pending.push(childAt(current, i));
    }
  }
  PARAMETRIC_FUNCTION_GLOBALS.set(node, globals);
  return globals;
}

/**
 * Effects analysis is execution-vehicle neutral: async/generator markers alter
 * call timing, not the set of possible body effects. Keep the marker surface
 * explicit so a future flavor cannot silently inherit ordinary-function rules.
 *
 * The input is schema-validated NF (`validateNode`, or wire decode): the local
 * shape already fixes the atoms (an arrow's one optional `async` flag, a
 * function expression's flavor atom), so these checks read accessors and test
 * only the flavor values, not the atom layout.
 */
function assertKnownFunctionValueFlavor(node: NormNode, owner: string): void {
  // An arrow is ordinary or async (its one flag); a function expression names its flavor.
  if (node.kind === "Arrow" || InlineServerFunction.is(node)) return;
  if (node.kind === "FunctionExpr") {
    const flavor = FunctionExpr.flavor(node);
    if (FUNCTION_FLAVOR_ATOMS.some((known) => known === flavor)) return;
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${owner}: unsupported function-value flavor '${flavor}'`,
    );
  }
  throw new EffectsRejectError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `${owner}: unsupported function-value kind '${node.kind}'`,
  );
}

/**
 * Validated input: the schema's `serverTierFlavor` rule already admits only the
 * async flavor with the server tier; this keeps the effects rule explicit.
 */
function assertKnownFunctionDeclarationFlavor(node: NormNode, owner: string): void {
  if (node.kind !== "FuncDecl") {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${owner}: unsupported function-declaration kind '${node.kind}'`,
    );
  }
  // The server tier combines only with the async flavor.
  const server = FuncDecl.serverTier(node);
  const flavor = FuncDecl.flavor(node);
  if (!server || flavor === undefined || flavor === ASYNC_ATOM) return;
  throw new EffectsRejectError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `${owner}: unsupported function-declaration flavor '${SERVER_TIER_ATOM}:${flavor}'`,
  );
}

/** Locals a component parameter binds (`props` form or destructured). */
function componentDeclParamNames(paramsNode: NormNode | undefined): string[] {
  if (paramsNode === undefined) return [];
  if (ComponentPropsParam.is(paramsNode)) return [ComponentPropsParam.local(paramsNode)];
  if (!ComponentParams.is(paramsNode)) return [];
  const count = ComponentParams.bindingCount(paramsNode);
  const locals: string[] = [];
  for (let i = 0; i < count; i++) locals.push(ComponentParams.bindingLocal(paramsNode, i));
  return locals;
}

function paramDefaultExpr(param: NormNode): NormNode | undefined {
  if (Param.is(param)) return Param.default(param);
  if (PatternParam.is(param)) return PatternParam.default(param);
  return unsupportedParam(param);
}

/** Abstract element at a numeric index of a destructured value. */
function absAtIndex(obj: Abs, index: number): Abs {
  if (obj.t === "alt") return joinAbs(...flattenAlts(obj).map((a) => absAtIndex(a, index)));
  if (obj.t === "struct") return structAtKey(obj, String(index));
  if (obj.t === "unknown") return obj;
  if (obj.t === "unknown-arg") return UNKNOWN_ARG;
  // A function's own keys are not modelled: the key may be missing.
  if (obj.t === "fn") return joinAbs(obj, UNDEF);
  if (obj.t === "unresolved" || obj.t === "foreign" || obj.t === "bound-effect") {
    return obj;
  }
  if (obj.t === "unknown-throw") return { t: "unknown-throw", path: [...obj.path, "*"] };
  if (obj.t === "cap") return { t: "cap", path: [...obj.path, "*"], tier: "envelope" };
  if (obj.t === "tdz") return TDZ;
  return unshapedMember(obj);
}

/** Abstract own-property of a destructured object. Static key, same as `member()`. */
function absAtKey(obj: Abs, key: string): Abs {
  if (obj.t === "alt") return joinAbs(...flattenAlts(obj).map((a) => absAtKey(a, key)));
  if (obj.t === "struct") return structAtKey(obj, key);
  if (obj.t === "unknown") return obj;
  if (obj.t === "unknown-arg") return UNKNOWN_ARG;
  if (obj.t === "foreign") {
    // ESM namespace objects expose static exports as own properties. Preserve
    // package+export identity through ordinary object destructuring; do not
    // leave `imported: "*"` unchanged.
    if (isForeignNamespace(obj)) {
      return { t: "foreign", specifier: obj.specifier, imported: key };
    }
    return obj;
  }
  // A function's own keys are not modelled: the key may be missing.
  if (obj.t === "fn") return joinAbs(obj, UNDEF);
  if (obj.t === "unresolved" || obj.t === "bound-effect") {
    return obj;
  }
  if (obj.t === "unknown-throw") return { t: "unknown-throw", path: [...obj.path, key] };
  if (obj.t === "cap") return { t: "cap", path: [...obj.path, key], tier: obj.tier };
  if (obj.t === "tdz") return TDZ;
  return unshapedMember(obj);
}

/** Abstract remainder after extracting own keys (object rest). */
function absRest(obj: Abs, extracted: ReadonlySet<string>): Abs {
  if (obj.t === "alt") return joinAbs(...flattenAlts(obj).map((a) => absRest(a, extracted)));
  // Native Map entries are internal, and size/methods are inherited. The
  // admitted Map protocol refuses own-property writes, so rest copies no keys.
  if (nativeMapCell(obj) !== undefined) return emptyStruct(true, "object");
  if (obj.t === "struct") {
    const fields = new Map<string, Abs>();
    for (const [key, value] of obj.fields) {
      if (!extracted.has(key)) fields.set(key, value);
    }
    // Object rest is a plain object at runtime — never an array or Set.
    // Brand stays: `element-attrs` rest still classifies `on[A-Z]` as handlers.
    return structAbs(
      fields,
      obj.complete,
      obj.complete ? BOTTOM : obj.residual,
      "object",
      obj.brand,
    );
  }
  if (obj.t === "unknown") return obj;
  if (obj.t === "unknown-arg") return UNKNOWN_ARG;
  if (obj.t === "unresolved" || obj.t === "foreign" || obj.t === "bound-effect" || obj.t === "fn") {
    return obj;
  }
  // Same capability, over-approximating remaining keys. Dropping to envelope
  // `*` would under-taint a later static member (`r.storage.grantUpload`).
  if (obj.t === "unknown-throw") return obj;
  if (obj.t === "cap") return obj;
  if (obj.t === "tdz") return TDZ;
  // Rest of a non-struct is `{}` at runtime. size/length/getTime are then
  // genuinely absent. A global name roster would call `r.size` DEFINED and
  // re-open #880. Empty object: those names stay UNDEF.
  if (obj.t === "plain") return emptyStruct(true, "object");
  return PLAIN;
}

/** Remaining array elements after a rest slot at `start`. */
function absArrayRest(obj: Abs, start: number): Abs {
  if (obj.t === "alt") return joinAbs(...flattenAlts(obj).map((a) => absArrayRest(a, start)));
  if (obj.t === "struct") {
    const fields = new Map<string, Abs>();
    for (const [key, value] of obj.fields) {
      const n = Number(key);
      if (Number.isInteger(n) && String(n) === key && n >= start) {
        fields.set(String(n - start), value);
      }
    }
    // Array rest is a fresh array, even when the source was a Set or object.
    return structAbs(fields, obj.complete, obj.complete ? BOTTOM : obj.residual, "array");
  }
  if (obj.t === "unknown") return obj;
  if (obj.t === "unknown-arg") return UNKNOWN_ARG;
  if (obj.t === "unresolved" || obj.t === "foreign" || obj.t === "bound-effect" || obj.t === "fn") {
    return obj;
  }
  if (obj.t === "unknown-throw") return { t: "unknown-throw", path: [...obj.path, "*"] };
  if (obj.t === "cap") return { t: "cap", path: [...obj.path, "*"], tier: "envelope" };
  if (obj.t === "tdz") return TDZ;
  return PLAIN;
}

/**
 * Remaining call arguments from a rest parameter at `start`. A trailing open tail
 * ({@link openArgTail}) marks a spread of unknown length: the rest array is then incomplete and
 * every element past the known ones may be any of the spread's values.
 */
function absArgRest(args: readonly Abs[], start: number): Abs {
  const last = args.at(-1);
  const tail = last?.t === "struct" && last.brand === "open-arg-tail" ? last : undefined;
  const known = tail === undefined ? args.length : args.length - 1;
  const fields = new Map<string, Abs>();
  for (let i = start; i < known; i++) {
    fields.set(String(i - start), args[i] ?? PLAIN);
  }
  return tail === undefined
    ? structAbs(fields, true, BOTTOM, "array")
    : structAbs(fields, false, tail.residual, "array");
}

/** The argument past a callee's known ones when a spread's length is unknown. */
function openArgTail(residual: Abs): Abs {
  return structAbs(new Map(), false, residual, "array", "open-arg-tail");
}

// ---------------------------------------------------------------------------
// Analyzer
// ---------------------------------------------------------------------------

const NO_COLLECTIONS: readonly EntityStatement[] = Object.freeze([]);

class Analyzer {
  private readonly fns = new Map<string, FnDef>();
  /** Top-level `const`s that hold only literal data ({@link isLiteralData}). */
  private readonly literalDataConsts = new Set<string>();
  /** In a summarizing analysis, the literal-data `const`s it summarized; else undefined. */
  private readonly summarizedLiteralData: Set<string> | undefined;
  /** Module top-level classes by name; filled by collection and shared by forks. */
  private classes = new Map<string, ClassInfo>();
  private classByCtorId = new Map<string, ClassInfo>();
  /**
   * Some class holds a computed (well-known symbol) member, so an iteration or spread site may
   * run one; without such a class those sites skip the check.
   */
  computedClassMembers = false;
  /** Every authored class member def id by key, for dispatch on unmarked receivers. */
  private classMembersByKey = new Map<string, Array<{ id: string; role: ClassMemberRole }>>();
  /** Each `Super` node's home class and placement. */
  private superHomes = new WeakMap<NormNode, { className: string; static: boolean }>();
  /** Linked analysis: direct effects of every analyzed member of a class, by class name. */
  private readonly classDirectEffects = new Map<string, EffectEdge[]>();
  /** Canonical executor authority derived from each public top-level declaration. */
  private readonly ownerPolicies = new Map<string, AmbientAuthorityPolicy>();
  private readonly moduleLets = new Set<string>();
  /**
   * Ordinary analysis: module cells (a top-level `let`, or a binding that holds a
   * container) that received a value no definition's initial module environment
   * can model. Shared by every probe fork of one analysis.
   */
  private unmodeledModuleCells = new Set<string>();
  /** Module cells mutable under interpreter semantics (top-level `let`). */
  private readonly moduleMutableCells = new Set<string>();
  /** Public call edges only (private/local edges folded into callers). */
  private readonly callEdges = new Set<string>();
  /** Callables proven to contain a generic opaque scheduling point. */
  private readonly reentrantOpaqueFns = new Set<string>();
  /** Memoized summaries keyed by injective structural encoding. */
  private readonly summaries = new Map<string, FnSummary>();
  /** Keys that have completed at least one queued interpretation. */
  private readonly memoSummaries = new Set<string>();
  /** Keys currently being computed (SCC detection). */
  private readonly inProgress = new Set<string>();
  /** Dependency edges: key → set of keys it read while computing. */
  private readonly deps = new Map<string, Set<string>>();
  /** Reverse deps for worklist invalidation. */
  private readonly rdeps = new Map<string, Set<string>>();
  /**
   * Top-level non-function declarations (const/let of non-Arrow). They shadow
   * ambient bindings inside functions without carrying capability values when
   * the module env has not evaluated them (ordinary analyzeModule).
   */
  private readonly moduleNonFns = new Set<string>();
  /** Module root used to resolve lexical bindings independent of collection order. */
  private moduleRoot: NormNodeOf<"Module"> | undefined;
  /** The specifier `n` loads when it is constant (`constantImportSpecifierV1`) in this module. */
  constantImportSpecifier(n: NormNode): string | undefined {
    return this.moduleRoot === undefined
      ? undefined
      : constantImportSpecifierV1(this.moduleRoot, n);
  }
  private storedParameterMap: ((local: string) => StoredParametersV1 | undefined) | undefined;
  /** Project-specifier import locals attached to the Module node. */
  private moduleImportLocals: ReadonlySet<string> = new Set();
  /** Ambient callable bindings (callable analysis only; empty for ordinary analyzeModule). */
  private readonly bindings: Readonly<Record<string, BindingEffectDecl>>;
  /** Directly imported package bindings by module-scope local; empty when none were named. */
  private readonly foreignByLocal: ReadonlyMap<string, ForeignImport>;
  /** Publisher-minted capability imports by module-scope local. */
  private readonly capabilityByLocal: ReadonlyMap<string, CapabilityImport>;
  /** Generated-schema table imports; duplicate locals are ambiguous, never exact. */
  private readonly tableByLocal: ReadonlyMap<string, string>;
  /** Pure Drizzle helper imports; duplicate locals are ambiguous. */
  private readonly drizzleOperatorByLocal: ReadonlyMap<string, DrizzleOperatorImport["operator"]>;
  /** Direct module-load effects retained only by linked analysis. */
  private readonly linkedModuleInitDirect = new Map<string, EffectEdge>();
  /** Direct public-definition signatures retained only by linked analysis. */
  private readonly linkedDirectFunctions = new Map<string, Signature>();
  /** Effects a definition's own callback emitted while another definition's walk ran it. */
  private readonly linkedCallbackDirect = new Map<string, Map<string, EffectEdge>>();
  /** Canonical owner-local call facts retained only by linked analysis. */
  private readonly linkedLexicalCalls = new Map<string, LinkedLexicalCallFact>();
  private readonly linkedModulePath: string | undefined;
  private readonly linkedImports: ReadonlyMap<string, LinkedModuleImport>;
  /** Module `const`s other modules read: each gets a row that charges what its holder can run. */
  private readonly linkedHeldValues: readonly string[];
  /** Imported project functions by local; registered on first reference. */
  private readonly projectFunctionByLocal: ReadonlyMap<string, ProjectFunctionImport>;
  /** Global reads of top-level declarations that may be parametric; see `isParametricPublicFn`. */
  private readonly parametricPublicGlobals = new Map<string, readonly string[]>();
  /** When true, free undeclared Ident call roots reject with KST_AMBIENT_AUTHORITY_FORBIDDEN. */
  private readonly strictFreeCalls: boolean;
  /** Open native modules leave unresolved calls to the JavaScript runtime. */
  private readonly runtimeFreeCalls: boolean;
  /**
   * Stable local-fn identity per Arrow/FuncDecl NormNode so loop fixpoints
   * re-evaluate the same source closure without minting unbounded fresh ids.
   */
  private readonly localFnByNode = new WeakMap<NormNode, string>();
  /** Exact retained-source callable occurrence → private analysis identity. */
  private admittedCallableIdByNode = new WeakMap<NormNode, string>();
  /** Private identities whose graph edges fold to their canonical declaration owner. */
  private readonly admittedCallableIds = new Set<string>();
  /** Effects accumulated while evaluating top-level statements (callable path). */
  private moduleInitEffects: EffectEdge[] = [];
  /** Module-level name → location (callable eval + shared live cells). */
  private readonly moduleLocs = new Map<string, LocId>();
  /** Global abstract store for module-level locations. */
  private readonly moduleStore = abstractStore();
  /**
   * Sequential module execution EscapeSession. Carried across fresh moduleWalks
   * so top-level sink(cb); later g=setFlag recloses cb. Function activations
   * receive path-local sessions; only module eval owns this Analyzer field.
   */
  private moduleSession: EscapeSession = emptySession();
  /** Analyzer-global bound on escape/discard applications (shared by forks). */
  private sessionApps = 0;
  /**
   * Central location cache: semantic identity is
   * (bounded context, source site key, slot/name) → LocId.
   * Discovery order must not be the semantic identity.
   */
  private readonly locCache = new Map<string, LocId>();
  /** Callee-local region location → bounded activation semantic key. */
  private readonly regionOwners = new Map<LocId, string>();
  /** Deterministic root child-index occurrence path for every normalized node. */
  private sourcePathByNode = new WeakMap<NormNode, string>();
  /** PropRead occurrences rooted at a platform template item, not component props. */
  private templatePropReads = new WeakSet<NormNode>();
  private sourcePathsIndexed = false;
  /** Summary-key / iteration resource counters. */
  private summaryIters = 0;
  /** New abstract locations allocated across production and every probe fork. */
  private abstractLocationAllocs = 0;
  /** Global native-stack guard across summary and AST-walk recursion. */
  private interpretDepth = 0;
  /** Nesting depth of requestSummary worklists (avoid recursive stack blow-up). */
  private worklistDepth = 0;
  /** Escaped facts whose bodies are currently on the abstract interpreter stack. */
  private readonly activeEscapedSummaryFacts = new Map<string, number>();
  /** Analyzer-central summary queue so nested SCC growth cannot be stranded. */
  private readonly pendingSummaries: string[] = [];
  private readonly pendingSummarySet = new Set<string>();
  /**
   * Known argument-boundary instantiations per callable id (for escape of
   * parameterized helpers — union observed args with capability-param policy).
   * Deduplicated by structural arg key.
   */
  private readonly knownArgs = new Map<string, Abs[][]>();
  private readonly knownArgsKeys = new Map<string, Set<string>>();
  /** Total source-index and interpreter-frame visits in this analysis. */
  private interpretSteps = 0;
  /** Work budgets fixed at construction; forks charge the root's. */
  private readonly budgets = activeAnalysisBudgets;

  constructor(
    private readonly opts: AnalyzeOptions,
    mode: {
      bindings?: Readonly<Record<string, BindingEffectDecl>>;
      strictFreeCalls?: boolean;
      runtimeFreeCalls?: boolean;
      linked?: {
        readonly modulePath: string;
        readonly imports: readonly LinkedModuleImport[];
        readonly heldValues?: readonly string[];
      };
      summarizedLiteralData?: Set<string> | undefined;
    } = {},
  ) {
    this.summarizedLiteralData = mode.summarizedLiteralData;
    this.bindings = mode.bindings ?? {};
    this.strictFreeCalls = mode.strictFreeCalls ?? false;
    this.runtimeFreeCalls = mode.runtimeFreeCalls ?? false;
    this.linkedModulePath = mode.linked?.modulePath;
    const linkedImports = new Map<string, LinkedModuleImport>();
    for (const binding of mode.linked?.imports ?? []) {
      if (linkedImports.has(binding.local)) {
        throw new EffectsRejectError(
          "KST_DUPLICATE_IMPORT_LOCAL",
          `analyzeLinkedModuleFacts: duplicate linked import local ${JSON.stringify(binding.local)}`,
          { name: binding.local },
        );
      }
      linkedImports.set(
        binding.local,
        Object.freeze({
          local: binding.local,
          ...(binding.kind === undefined ? {} : { kind: binding.kind }),
          ...(binding.own === true ? { own: true as const } : {}),
        }),
      );
    }
    this.linkedImports = linkedImports;
    this.linkedHeldValues = mode.linked?.heldValues ?? [];
    const capabilityByLocal = new Map<string, CapabilityImport>();
    for (const binding of opts.capabilityImports ?? []) {
      if (capabilityByLocal.has(binding.local)) {
        throw new EffectsRejectError(
          "KST_DUPLICATE_IMPORT_LOCAL",
          `analyzeModule: duplicate capability import local ${JSON.stringify(binding.local)}`,
          { name: binding.local },
        );
      }
      capabilityByLocal.set(
        binding.local,
        Object.freeze({
          local: binding.local,
          path: Object.freeze([...binding.path]),
          ...(binding.namespaceExport === undefined
            ? {}
            : { namespaceExport: binding.namespaceExport }),
        }),
      );
    }
    this.capabilityByLocal = capabilityByLocal;
    const tableByLocal = new Map<string, string>();
    const ambiguousTables = new Set<string>();
    for (const binding of opts.tableImports ?? []) {
      if (tableByLocal.has(binding.local)) {
        tableByLocal.delete(binding.local);
        ambiguousTables.add(binding.local);
      } else if (!ambiguousTables.has(binding.local)) {
        tableByLocal.set(binding.local, binding.entity);
      }
    }
    this.tableByLocal = tableByLocal;
    const drizzleOperatorByLocal = new Map<string, DrizzleOperatorImport["operator"]>();
    const ambiguousOperators = new Set<string>();
    for (const binding of opts.drizzleOperatorImports ?? []) {
      if (drizzleOperatorByLocal.has(binding.local)) {
        drizzleOperatorByLocal.delete(binding.local);
        ambiguousOperators.add(binding.local);
      } else if (!ambiguousOperators.has(binding.local)) {
        drizzleOperatorByLocal.set(binding.local, binding.operator);
      }
    }
    this.drizzleOperatorByLocal = drizzleOperatorByLocal;
    const foreignByLocal = new Map<string, ForeignImport>();
    for (const f of opts.foreignImports ?? []) {
      // Input contract, not a user diagnostic: the caller derives this list from
      // the file's import block, where locals are unique by construction and
      // imported names are identifiers — so `#` can never appear in one, which
      // is what keeps `foreign:<specifier>#<imported>` splittable at its last `#`.
      if (foreignByLocal.has(f.local)) {
        throw new Error(`analyzeModule: duplicate foreign import local ${JSON.stringify(f.local)}`);
      }
      if (capabilityByLocal.has(f.local)) {
        throw new EffectsRejectError(
          "KST_DUPLICATE_IMPORT_LOCAL",
          `analyzeModule: import local ${JSON.stringify(f.local)} is both capability and foreign`,
          { name: f.local },
        );
      }
      if (f.imported.includes("#")) {
        throw new Error(
          `analyzeModule: foreign imported name ${JSON.stringify(f.imported)} contains '#'`,
        );
      }
      foreignByLocal.set(f.local, f);
    }
    this.foreignByLocal = foreignByLocal;
    const projectFunctionByLocal = new Map<string, ProjectFunctionImport>();
    for (const binding of opts.projectFunctionImports ?? []) {
      if (
        projectFunctionByLocal.has(binding.local) ||
        capabilityByLocal.has(binding.local) ||
        foreignByLocal.has(binding.local)
      ) {
        throw new Error(
          `analyzeModule: project function import local ${JSON.stringify(binding.local)} is not unique`,
        );
      }
      projectFunctionByLocal.set(binding.local, binding);
    }
    this.projectFunctionByLocal = projectFunctionByLocal;
  }

  /** Linked analysis reads server code, where a call of a `"use server"` const runs its body. */
  private isModuleFunctionValue(
    node: NormNode,
  ): node is NormNodeOf<"Arrow"> | NormNodeOf<"FunctionExpr"> | NormNodeOf<"InlineServerFunction"> {
    return (
      isFunctionValueExpression(node) || (InlineServerFunction.is(node) && this.isLinkedAnalysis())
    );
  }

  isLinkedAnalysis(): boolean {
    return this.linkedModulePath !== undefined;
  }

  private recordLinkedModuleInitDirect(effects: readonly EffectEdge[]): void {
    if (!this.isLinkedAnalysis()) return;
    for (const effect of effects) {
      const key = `${effect.kind}|${effect.subject}`;
      const previous = this.linkedModuleInitDirect.get(key);
      if (previous === undefined || strongestTier(previous.tier, effect.tier) === effect.tier) {
        this.linkedModuleInitDirect.set(key, effect);
      }
    }
  }

  lookupLinkedImport(name: string): LinkedModuleImport | undefined {
    return this.linkedImports.get(name);
  }

  /**
   * Callable identity of an imported parametric project function, registered
   * on first reference: its body is indexed under its own source-site
   * namespace and runs under its own executor policy, so every call
   * instantiates it through the ordinary summary path with this module's
   * arguments. Only a reference from a compiled open-client definition
   * resolves: the helper is client code, and module initialization or a
   * server-tier caller keeps the import unresolved.
   *
   * The body's global reads resolve through this module's name lookup, so a
   * global the helper's module or this module binds keeps the import
   * unresolved rather than taking a binding the helper never sees.
   */
  lookupProjectFunction(name: string, referrer: LinkedEffectOwner | undefined): string | undefined {
    const binding = this.projectFunctionByLocal.get(name);
    if (binding === undefined || !this.isOpenClientOwner(referrer)) return undefined;
    const globals = parametricFunctionGlobals(binding.declaration);
    if (
      globals === null ||
      globals.some((global) => binding.moduleBindings.has(global) || this.bindsModuleName(global))
    ) {
      return undefined;
    }
    const id = `#import:${binding.modulePath}#${binding.exportName}`;
    if (this.fns.has(id)) return id;
    const declaration = binding.declaration;
    // `parametricFunctionGlobals` admits only a function declaration or a `const` function value.
    const callable = declaredFunction(declaration);
    if (callable === undefined) return undefined;
    if (FuncDecl.is(callable))
      assertKnownFunctionDeclarationFlavor(callable, `imported function '${id}'`);
    else assertKnownFunctionValueFlavor(callable, `imported function '${id}'`);
    const pending: Array<{ readonly node: NormNode; readonly path: string }> = [
      {
        node: declaration,
        path: `import:${binding.modulePath}#${binding.exportName}`,
      },
    ];
    while (pending.length > 0) {
      const { node, path } = pending.pop()!;
      this.chargeInterpretStep("imported function source index", node.kind);
      if (!this.sourcePathByNode.has(node)) this.sourcePathByNode.set(node, path);
      for (let i = 0; i < childCount(node); i += 1) {
        if (isRuntimeChild(node, i)) pending.push({ node: childAt(node, i), path: `${path}.${i}` });
      }
    }
    const paramNodes = callParams(FunctionLike.params(callable));
    const def: FnDef = {
      name: id,
      params: paramFirstNames(paramNodes),
      paramNodes,
      body: FunctionLike.body(callable),
      lexicalThis: callable.kind === "Arrow",
      ...selfNameField(callable),
      ...functionFlavorFields(callable),
      public: false,
      owner: { kind: "definition", localName: name },
    };
    for (const analyzer of new Set<Analyzer>([this, this.chargeToRoot()])) {
      analyzer.fns.set(id, def);
      analyzer.ownerPolicies.set(name, ambientAuthorityPolicyForTop(declaration));
    }
    return id;
  }

  recordLinkedCall(
    origin: string,
    calleeId: string,
    mode: LinkedLexicalCallFact["mode"],
    linkedOwner?: LinkedEffectOwner,
  ): void {
    if (!this.isLinkedAnalysis()) return;
    const calleeDef = this.fns.get(calleeId);
    const calleeLocalName =
      linkedImportLocal(calleeId) ??
      (calleeDef?.public
        ? calleeId
        : // A class member's effects belong to its class definition.
          (calleeDef?.classCtor ??
          calleeDef?.classMember?.className ??
          (this.admittedCallableIds.has(calleeId) && calleeDef?.owner?.kind === "definition"
            ? calleeDef.owner.localName
            : undefined)));
    if (calleeLocalName === undefined) return;
    const originDef = this.fns.get(origin);
    const caller = linkedOwner ?? originDef?.owner ?? ({ kind: "module-init" } as const);
    // A value read from a linked class is that class's code: its row charges every member and
    // static value, so holding the value uses the class exactly as calling it does.
    const factMode = calleeId.startsWith(LINKED_CLASS_MEMBER_PREFIX) ? "direct-call" : mode;
    const fact: LinkedLexicalCallFact = { caller, calleeLocalName, mode: factMode };
    this.linkedLexicalCalls.set(
      JSON.stringify([
        caller.kind,
        caller.kind === "definition" ? caller.localName : "",
        calleeLocalName,
        factMode,
      ]),
      fact,
    );
  }

  private adoptLinkedCalls(other: Analyzer): void {
    if (!this.isLinkedAnalysis()) return;
    for (const [key, fact] of other.linkedLexicalCalls) {
      this.linkedLexicalCalls.set(key, fact);
    }
    for (const [owner, effects] of other.linkedCallbackDirect) {
      this.recordLinkedCallbackDirect(owner, [...effects.values()]);
    }
  }

  /** A callback is its lexical owner's code, whichever definition's walk calls it. */
  recordLinkedCallbackDirect(owner: string, effects: readonly EffectEdge[]): void {
    if (!this.isLinkedAnalysis() || effects.length === 0) return;
    const recorded = this.linkedCallbackDirect.get(owner) ?? new Map<string, EffectEdge>();
    this.linkedCallbackDirect.set(owner, recorded);
    for (const effect of effects) recorded.set(renderEffect(effect), effect);
  }

  linkedFacts(modulePath: string): LinkedModuleEffectFacts {
    const directFunctions = Object.fromEntries(
      [...this.linkedDirectFunctions]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([name, signature]): [string, Signature] => {
          const callbacks = this.linkedCallbackDirect.get(name);
          return [
            name,
            callbacks === undefined
              ? signature
              : {
                  name,
                  effects: mergeEffectLists(signature.effects, [...callbacks.values()]),
                },
          ];
        }),
    );
    const lexicalCalls = [...this.linkedLexicalCalls.values()].sort((left, right) => {
      const leftKey = JSON.stringify(left);
      const rightKey = JSON.stringify(right);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    const moduleInitDirect = [...this.linkedModuleInitDirect.values()].sort((left, right) =>
      renderEffect(left) < renderEffect(right)
        ? -1
        : renderEffect(left) > renderEffect(right)
          ? 1
          : 0,
    );
    return {
      modulePath,
      directFunctions,
      lexicalCalls,
      moduleInitDirect,
    };
  }

  /**
   * Names that may be an endowed capability cell in some walk. Internal calls
   * overlay any of these the *caller* currently holds — not the callee's
   * public-entry endowment — so a free imported capability in the callee is
   * the caller's cell (runtime, when the caller is the entry).
   */
  capabilityBindingNames(): readonly string[] {
    const names = new Set<string>();
    if (this.opts.entryCapabilityBindings) {
      for (const bindings of this.opts.entryCapabilityBindings.values()) {
        for (const binding of bindings) names.add(binding);
      }
    }
    return [...names];
  }

  /**
   * Guard every recursive interpreter frame with one analyzer-global budget.
   * A global counter covers nested summaries and the caller AST frames that
   * remain live beneath them; separate per-walk counters would miss that sum.
   */
  withInterpretFrame<T>(defName: string, astKind: string | undefined, run: () => T): T {
    this.chargeInterpretStep(defName, astKind);
    const root = this.chargeToRoot();
    root.interpretDepth += 1;
    try {
      if (root.interpretDepth > MAX_INTERPRET_DEPTH) {
        const walkDetail = astKind ? `; AST walk depth exceeded at '${astKind}'` : "";
        throw budgetRefusal(
          `${defName}: callable interpretation depth exceeded (${MAX_INTERPRET_DEPTH})${walkDetail}`,
        );
      }
      return run();
    } finally {
      root.interpretDepth -= 1;
    }
  }

  /** Charge one deterministic source/interpreter visit before doing its work. */
  chargeInterpretStep(defName: string, astKind: string | undefined): void {
    const root = this.chargeToRoot();
    root.interpretSteps += 1;
    if (root.interpretSteps > MAX_INTERPRET_STEPS) {
      const walkDetail = astKind ? ` at '${astKind}'` : "";
      throw budgetRefusal(
        `${defName}: callable interpretation step budget exceeded (${MAX_INTERPRET_STEPS})${walkDetail}`,
      );
    }
  }

  /** Add a binding without allowing any one lexical environment to grow unbounded. */
  bindScope(frame: Map<string, LocId>, name: string, loc: LocId, defName: string): void {
    const { scopeBindings } = this.chargeToRoot().budgets;
    if (!frame.has(name) && frame.size >= scopeBindings) {
      throw budgetRefusal(`${defName}: scope binding budget exceeded (${scopeBindings})`);
    }
    frame.set(name, loc);
  }

  /**
   * Allocate or reuse a location for (activation context, source site, slot).
   * Recomputing the same summary reuses identical locations; distinct contexts
   * remain distinct.
   */
  allocLoc(contextKey: string, siteKey: string, slot: string): LocId {
    const key = checkedStructuralKey(["loc", contextKey, siteKey, slot], "abstract location key");
    let loc = this.locCache.get(key);
    if (loc) return loc;
    const root = this.chargeToRoot();
    if (root.abstractLocationAllocs >= root.budgets.abstractLocations) {
      throw budgetRefusal(
        `callable analysis: abstract location budget exceeded (${root.budgets.abstractLocations})`,
      );
    }
    root.abstractLocationAllocs += 1;
    // The location itself is its semantic address; no discovery-order counter.
    loc = key;
    this.locCache.set(key, loc);
    return loc;
  }

  allocRegionLoc(contextKey: string, siteKey: string, slot: string): LocId {
    const loc = this.allocLoc(contextKey, siteKey, slot);
    this.regionOwners.set(loc, contextKey);
    return loc;
  }

  activationContextKey(defName: string, callContext: readonly string[]): string {
    return checkedStructuralKey(
      ["activation", defName, [...callContext]],
      "abstract activation key",
    );
  }

  sourceSite(node: NormNode, fallback: string): string {
    return this.sourcePathByNode.get(node) ?? fallback;
  }

  isTemplatePropRead(node: NormNode): boolean {
    return this.templatePropReads.has(node);
  }

  extendCallContext(parent: readonly string[], site: string): string[] {
    return [...parent, site].slice(-MAX_CALL_CONTEXT_DEPTH);
  }

  analyze(root: NormNode): ModuleEffects {
    this.collectModule(root);
    if (!this.isCallableMode() && !this.isLinkedAnalysis()) {
      for (const name of this.opts.importedModuleCells ?? []) this.unmodeledModuleCells.add(name);
    }
    // Sequential top-level value environment for ordinary analyzeModule:
    // immutable initializers/aliases/containers + let-init discard contract.
    this.evaluateOrdinaryModuleEnv(root);

    const functions: Record<string, Signature> = {};
    // Public surface only — never publish #local / synthetic definitions.
    const publicFns = [...this.fns.values()].filter((d) => d.public);
    for (const def of publicFns) {
      const args = def.params.map<Abs>((p, i) => {
        const node = def.paramNodes?.[i];
        // Defaulted formals are absent at the public entry so the bind uses
        // the default (case 1). Seeding PLAIN is indistinguishable from
        // `helper(1)` and would skip a capability default.
        if (node !== undefined && paramDefaultExpr(node) !== undefined) return BOTTOM;
        // A non-defaulted public formal may be omitted, which is JS
        // undefined. PLAIN ⊔ UNDEF is case 3 so `run(x){return helper(x)}`
        // still publishes the default's write.
        return joinAbs(PLAIN, UNDEF);
      });
      // A parametric declaration's result reaches only its callers, which
      // instantiate it with their own arguments and own the escape of what it
      // returns. Invoking that result here with unknown future arguments
      // would only invent authority that no call supplies.
      const summary = this.instantiatePublic(
        def.name,
        args,
        this.isCallableMode() || !this.isParametricPublicFn(def.name),
      );
      functions[def.name] = {
        name: def.name,
        effects: summary.effects,
      };
      if (this.isLinkedAnalysis()) {
        this.linkedDirectFunctions.set(def.name, {
          name: def.name,
          effects: [...summary.directEffects],
        });
      }
    }

    if (this.isLinkedAnalysis()) {
      // A class is one linked definition. A caller in another module that
      // constructs it, or holds the class or an instance, can run any
      // member, so its row charges every member: the class is held at a
      // Karst entry, which constructs it and runs each static member on the
      // class and each instance member on the constructed receiver.
      for (const name of this.classes.keys()) {
        const entry = this.moduleWalk(`#class-entry:${name}`, cloneStore(this.moduleStore), {
          kind: "definition",
          localName: name,
        });
        entry.escapeEntryValue(this.classFnAbs(classCtorId(name)));
        entry.recloseAndReprobe();
        this.linkedDirectFunctions.set(name, {
          name,
          effects: mergeEffectLists(
            this.classDirectEffects.get(name) ?? [],
            entry.drainDirectEffects(),
          ),
        });
      }
      // A module value another module reads is held by code this analysis cannot read, which
      // may run any function it holds, with unmodelled data, and each method of a record with
      // the record as `this`. Its row charges all of that to the value's definition.
      for (const name of this.linkedHeldValues) {
        const loc = this.moduleLocs.get(name);
        const value = loc === undefined ? undefined : this.moduleStore.get(loc);
        if (value === undefined) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `${name}: a module value another module reads has no top-level binding`,
          );
        }
        const entry = this.moduleWalk(`#value-entry:${name}`, cloneStore(this.moduleStore), {
          kind: "definition",
          localName: name,
        });
        entry.escapeHeldValue(value);
        entry.recloseAndReprobe();
        this.linkedDirectFunctions.set(name, {
          name,
          effects: mergeEffectLists(
            this.linkedDirectFunctions.get(name)?.effects ?? [],
            entry.drainDirectEffects(),
          ),
        });
      }
    }
    const callEdges = this.publicCallEdges();
    for (const name of this.bindingsReadingUnmodeledCells(root, callEdges)) {
      delete functions[name];
    }
    return {
      functions,
      callEdges,
      moduleState: [...this.moduleLets].sort().map((n) => `module:${n}`),
    };
  }

  /**
   * The top-level bindings whose effects an unmodeled module cell can hide: a cell, every
   * binding whose declaration reads a hidden binding (a function body, or an alias or
   * container initializer), and every definition that reaches a hidden one through a call.
   * Their signatures are omitted, which impact reports as unknown. The check is syntactic,
   * so a shadowing local only widens it; a plain `cell = value` write reads nothing.
   */
  private bindingsReadingUnmodeledCells(
    root: NormNodeOf<"Module">,
    callEdges: readonly (readonly [string, string])[],
  ): ReadonlySet<string> {
    const hidden = new Set(this.unmodeledModuleCells);
    if (hidden.size === 0) return hidden;
    const reads = (stmt: NormNode): boolean => {
      const pending = [stmt];
      while (pending.length > 0) {
        const node = pending.pop()!;
        if (node.kind === "Ident" && hidden.has(Ident.name(node))) return true;
        const write = Assign.is(node) && Assign.op(node) === "=" ? Assign.target(node) : undefined;
        for (let i = 0; i < childCount(node); i += 1) {
          const child = childAt(node, i);
          if (child !== write || child.kind !== "Ident") pending.push(child);
        }
      }
      return false;
    };
    const statements = Array.from({ length: Module.statementCount(root) }, (_, i) =>
      Module.statement(root, i),
    );
    for (let grew = true; grew;) {
      grew = false;
      for (const stmt of statements) {
        const names = declarationLocalNames(stmt);
        if (names.every((name) => hidden.has(name)) || !reads(stmt)) continue;
        for (const name of names) hidden.add(name);
        grew = true;
      }
    }
    // Public call edges are already transitive.
    for (const [caller, callee] of callEdges) if (hidden.has(callee)) hidden.add(caller);
    return hidden;
  }

  /**
   * A top-level declaration whose result reaches only its callers. A global
   * read that this analysis resolves to a module binding could carry authority
   * that no argument supplies, so the declaration then keeps its return escape.
   * A binding this analysis cannot see resolves as the global here too; callers
   * refuse it through `ProjectFunctionImport.moduleBindings`.
   */
  private isParametricPublicFn(name: string): boolean {
    const globals = this.parametricPublicGlobals.get(name);
    return globals !== undefined && !globals.some((global) => this.bindsModuleName(global));
  }

  private collectTopLevel(stmt: NormNode): void {
    // Split kind: InlineServerFunction cannot reach here (expression position only; this reads Module statements).
    if (FuncDecl.is(stmt) || InlineServerCallableDecl.is(stmt)) {
      const name = FuncDecl.is(stmt) ? FuncDecl.name(stmt) : InlineServerCallableDecl.name(stmt);
      if (FuncDecl.is(stmt)) {
        assertKnownFunctionDeclarationFlavor(stmt, `module function '${name}'`);
      }
      const paramNodes = callParams(FunctionLike.params(stmt));
      this.fns.set(name, {
        name,
        params: paramFirstNames(paramNodes),
        paramNodes,
        body: FunctionLike.body(stmt),
        ...functionFlavorFields(stmt),
        public: true,
        owner: { kind: "definition", localName: name },
      });
      this.ownerPolicies.set(name, ambientAuthorityPolicyForTop(stmt));
      const globals = parametricFunctionGlobals(stmt);
      if (globals !== null) this.parametricPublicGlobals.set(name, globals);
      return;
    }
    if (ClassDecl.is(stmt)) {
      this.collectClass(stmt);
      return;
    }
    if (EnumDecl.is(stmt)) {
      // An object of primitives: shadows ambient bindings.
      this.moduleNonFns.add(EnumDecl.name(stmt));
      return;
    }
    if (stmt.kind === "ComponentDecl") {
      const name = ComponentDecl.name(stmt);
      this.fns.set(name, {
        name,
        params: componentDeclParamNames(ComponentDecl.params(stmt)),
        body: ComponentDecl.body(stmt),
        public: true,
        owner: { kind: "definition", localName: name },
      });
      this.ownerPolicies.set(name, ambientAuthorityPolicyForTop(stmt));
      return;
    }
    if (
      this.isLinkedAnalysis() &&
      QUERY_DECL_KINDS.includes(stmt.kind as (typeof QUERY_DECL_KINDS)[number])
    ) {
      // Linked analysis reads only server projections: an ESM server callable's module
      // (`analyzeProjectCallables`) or an interpreted server unit. There a module-level Router
      // query is read only for `key`/`keyFor(...)` (the query census refuses any other server-code
      // reference, KST_ROUTER_QUERY_SOURCE_INVALID), and neither runs the source: plain data with no effect.
      for (const name of declarationLocalNames(stmt)) this.moduleNonFns.add(name);
      return;
    }
    if (isNonExecutingModuleDeclaration(stmt)) {
      return;
    }
    if (stmt.kind === "VarDecl") {
      const target = VarDecl.target(stmt);
      const init = VarDecl.init(stmt);
      const names = bindingNames(target);
      if (VarDecl.declKind(stmt) === "let") {
        for (const name of names) {
          this.moduleLets.add(name); // Module state applies regardless of initializer shape.
          this.moduleMutableCells.add(name);
        }
      }
      if (target.kind === "Ident" && init !== undefined && this.isModuleFunctionValue(init)) {
        assertKnownFunctionValueFlavor(init, `module function '${names[0]}'`);
        const name = names[0]!;
        const paramNodes = callParams(FunctionLike.params(init));
        this.fns.set(name, {
          name,
          params: paramFirstNames(paramNodes),
          paramNodes,
          body: FunctionLike.body(init),
          lexicalThis: init.kind === "Arrow",
          ...selfNameField(init),
          ...functionFlavorFields(init),
          public: true,
          owner: { kind: "definition", localName: name },
        });
        this.ownerPolicies.set(name, ambientAuthorityPolicyForTop(stmt));
      } else {
        // top-level non-function: shadows ambient bindings; let also is module state.
        for (const name of names) this.moduleNonFns.add(name);
        if (this.functionRecordName(stmt) !== undefined) {
          this.ownerPolicies.set(names[0]!, ambientAuthorityPolicyForTop(stmt));
        }
      }
      return;
    }
    // Top-level expression and control-flow statements are evaluated by module initialization.
    if (stmt.kind === "ExprStmt" || MODULE_INIT_STATEMENT_KINDS.has(stmt.kind)) return;
    // The module's assembly record is metadata: it evaluates nothing.
    if (stmt.kind === "Assembly") return;
    // Ordinary and linked module preflight evaluate only the supported shapes
    // above. Any other executable statement may reach foreign authority or
    // mutate module state, so it must refuse rather than disappear.
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `module initialization: unsupported top-level statement '${stmt.kind}'`,
    );
  }

  /**
   * Register a class: its construction def and one def per method or
   * accessor, all owned by the class's top-level definition. Member bodies
   * are ordinary module code, under the executor policy of the declaration.
   */
  private collectClass(stmt: NormNodeOf<"ClassDecl">): void {
    const name = ClassDecl.name(stmt);
    const owner: LinkedEffectOwner = { kind: "definition", localName: name };
    this.ownerPolicies.set(name, ambientAuthorityPolicyForTop(stmt));
    const instance = new Map<string, ClassMemberSlot>();
    const statics = new Map<string, ClassMemberSlot>();
    const instanceFields: NormNodeOf<"ClassField">[] = [];
    const staticFields: NormNodeOf<"ClassField">[] = [];
    const computed: ClassComputedDef[] = [];
    const computedFields: NormNodeOf<"ClassComputedField">[] = [];
    const privateNames = new Set<string>();
    let ctor: NormNodeOf<"FunctionExpr"> | undefined;
    const indexSuper = (root: NormNode, isStatic: boolean): void => {
      const pending = [root];
      while (pending.length > 0) {
        const node = pending.pop()!;
        if (node.kind === "Super") this.superHomes.set(node, { className: name, static: isStatic });
        for (let i = 0; i < childCount(node); i += 1) {
          if (isRuntimeChild(node, i)) pending.push(childAt(node, i));
        }
      }
    };
    for (const member of ClassDecl.members(stmt)) {
      if (ClassField.is(member)) {
        (ClassField.static(member) ? staticFields : instanceFields).push(member);
        if (ClassField.key(member).startsWith("#")) privateNames.add(ClassField.key(member));
        const value = ClassField.value(member);
        if (value !== undefined) indexSuper(value, ClassField.static(member));
        continue;
      }
      if (ClassConstructor.is(member)) {
        const method = ClassConstructor.method(member);
        ctor = method;
        indexSuper(method, false);
        continue;
      }
      // An overload signature is erased.
      if (ClassMethodOverload.is(member)) continue;
      if (ClassComputedField.is(member)) {
        computedFields.push(member);
        const value = ClassComputedField.value(member);
        if (value !== undefined) indexSuper(value, false);
        continue;
      }
      if (ClassComputedMethod.is(member)) {
        const fn = ClassComputedMethod.method(member);
        const symbol = Member.name(ClassComputedMethod.key(member) as NormNodeOf<"Member">);
        const id = `#class:${name}:proto:${ClassComputedMethod.role(member)}:[Symbol.${symbol}]`;
        assertKnownFunctionValueFlavor(fn, `class member '${name}[Symbol.${symbol}]'`);
        const paramNodes = callParams(FunctionLike.params(fn));
        this.fns.set(id, {
          name: id,
          params: paramFirstNames(paramNodes),
          paramNodes,
          body: FunctionLike.body(fn),
          lexicalThis: false,
          ...functionFlavorFields(fn),
          public: false,
          owner,
          classMember: { className: name, static: false },
        });
        indexSuper(fn, false);
        computed.push({ id, role: ClassComputedMethod.role(member), node: member });
        continue;
      }
      const key = ClassMethod.key(member);
      if (key.startsWith("#")) privateNames.add(key);
      const role = ClassMethod.role(member);
      const isStatic = ClassMethod.static(member);
      const fn = ClassMethod.method(member);
      assertKnownFunctionValueFlavor(fn, `class member '${name}.${key}'`);
      const id = `#class:${name}:${isStatic ? "static" : "proto"}:${role}:${key}`;
      const paramNodes = callParams(FunctionLike.params(fn));
      this.fns.set(id, {
        name: id,
        params: paramFirstNames(paramNodes),
        paramNodes,
        body: FunctionLike.body(fn),
        lexicalThis: false,
        ...functionFlavorFields(fn),
        public: false,
        owner,
        classMember: { className: name, static: isStatic },
      });
      indexSuper(fn, isStatic);
      const table = isStatic ? statics : instance;
      // A later definition of the key replaces the earlier one; a getter and
      // setter of one key form one accessor.
      const previous = role === "method" ? {} : (table.get(key) ?? {});
      table.set(
        key,
        role === "method"
          ? { method: id }
          : { get: previous.get, set: previous.set, [role]: id, method: undefined },
      );
      const byKey = this.classMembersByKey.get(key) ?? [];
      byKey.push({ id, role });
      this.classMembersByKey.set(key, byKey);
    }
    const ctorId = classCtorId(name);
    const paramNodes = ctor === undefined ? [] : callParams(FunctionLike.params(ctor));
    this.fns.set(ctorId, {
      name: ctorId,
      params: paramFirstNames(paramNodes),
      paramNodes,
      body:
        ctor === undefined
          ? { kind: "Missing", atoms: [], children: [], id: `#class-ctor:${name}` }
          : FunctionLike.body(ctor),
      lexicalThis: false,
      usesThis: true,
      ...(ctor === undefined ? {} : functionFlavorFields(ctor)),
      public: false,
      owner,
      classCtor: name,
    });
    const info: ClassInfo = {
      name,
      node: stmt,
      ctorId,
      heritage: ClassDecl.heritage(stmt),
      instance,
      statics,
      instanceFields,
      staticFields,
      computed,
      computedFields,
      privateNames,
    };
    if (computed.length > 0 || computedFields.length > 0) this.computedClassMembers = true;
    this.classes.set(name, info);
    this.classByCtorId.set(ctorId, info);
  }

  classInfo(name: string): ClassInfo | undefined {
    return this.classes.get(name);
  }

  classOfCtor(id: string): ClassInfo | undefined {
    return this.classByCtorId.get(id);
  }

  superHome(node: NormNode): { className: string; static: boolean } | undefined {
    return this.superHomes.get(node);
  }

  /** The authored base class, when the heritage is an identifier naming one. */
  classBase(info: ClassInfo): ClassInfo | undefined {
    const heritage = info.heritage;
    return heritage?.kind === "Ident" ? this.classes.get(Ident.name(heritage)) : undefined;
  }

  /** The class chain from `name` up through authored heritage, refusing a cycle. */
  classChain(name: string): ClassInfo[] {
    const chain: ClassInfo[] = [];
    for (let info = this.classes.get(name); info !== undefined; info = this.classBase(info)) {
      if (chain.includes(info)) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `class '${name}': cyclic class heritage`,
        );
      }
      chain.push(info);
    }
    return chain;
  }

  /**
   * Resolve `key` on the prototype (or, `isStatic`, the constructor) chain of
   * class `name`. The first class declaring the key wins; past the authored
   * chain, a heritage the analysis cannot read (`Error`, an imported class) is
   * `host`. `undefined` means the authored chain ends without the key.
   */
  classLookup(name: string, key: string, isStatic: boolean): ClassLookup {
    const chain = this.classChain(name);
    for (const info of chain) {
      if (isStatic && info.staticFields.some((field) => ClassField.key(field) === key)) {
        return { kind: "static-field", className: info.name };
      }
      const slot = (isStatic ? info.statics : info.instance).get(key);
      if (slot !== undefined) return { kind: "slot", className: info.name, slot };
    }
    return chain.at(-1)!.heritage === undefined ? undefined : { kind: "host" };
  }

  /** Every member def id on the chain of class `name`, overridden and computed ones included. */
  classChainMemberIds(name: string, isStatic: boolean): string[] {
    const ids: string[] = [];
    for (const info of this.classChain(name)) {
      for (const slot of (isStatic ? info.statics : info.instance).values()) {
        for (const id of [slot.method, slot.get, slot.set]) if (id !== undefined) ids.push(id);
      }
      if (!isStatic) ids.push(...info.computed.map((def) => def.id));
    }
    return ids;
  }

  /** Whether an instance of class `name` may hold a computed (well-known symbol) member. */
  classChainHasComputed(name: string): boolean {
    return this.classChain(name).some(
      (info) => info.computed.length > 0 || info.computedFields.length > 0,
    );
  }

  /**
   * The computed methods iterating an instance of class `name` may call, or `undefined` when its
   * chain holds a computed field or accessor, whose protocol the analysis does not read.
   */
  classIterationMethods(name: string): readonly ClassComputedDef[] | undefined {
    const methods: ClassComputedDef[] = [];
    for (const info of this.classChain(name)) {
      if (info.computedFields.length > 0) return undefined;
      for (const def of info.computed) {
        if (def.role !== "method") return undefined;
        methods.push(def);
      }
    }
    return methods;
  }

  /** Every authored member def of `role` named `key` (any key when null), in any class. */
  classMembersNamed(key: string | null, role: ClassMemberRole): string[] {
    const rows =
      key === null ? [...this.classMembersByKey.values()].flat() : this.classMembersByKey.get(key);
    return (rows ?? []).filter((row) => row.role === role).map((row) => row.id);
  }

  /** The class iteration methods running now ({@link FnWalk.iteratedProtocol}), by def id. */
  readonly runningIterationMethods = new Set<string>();

  hasClasses(): boolean {
    return this.classes.size > 0;
  }

  /** A module function value for a class member or construction def. */
  classFnAbs(id: string): FnAbs {
    return { t: "fn", id, caps: this.capturesFor(id, this.moduleLocs) };
  }

  /**
   * `caps` without the module function bindings that the code of definition `id` never names.
   * Such a binding holds a function for good (reassigning one refuses), so naming it is the only
   * way to reach it; every other binding may hold a container that an argument aliases, and stays.
   * A summary key then encodes no function its definition cannot call. A class's code is its whole
   * declaration: a construction runs field initializers and heritage.
   */
  capturesFor(id: string, caps: ReadonlyMap<string, LocId>): Map<string, LocId> {
    const def = this.fns.get(id);
    if (def === undefined) return new Map(caps);
    let names = def.captureNames;
    if (names === undefined) {
      const className = def.classCtor ?? def.classMember?.className;
      if (className === undefined) {
        names = runtimeAtoms([def.body, ...(def.paramNodes ?? [])]);
      } else {
        const info = this.classes.get(className);
        if (info === undefined) return new Map(caps);
        names = runtimeAtoms([info.node]);
      }
      def.captureNames = names;
    }
    const out = new Map<string, LocId>();
    for (const [name, loc] of caps) {
      if (
        names.has(name) ||
        this.fns.get(name)?.public !== true ||
        this.moduleMutableCells.has(name) ||
        this.moduleLocs.get(name) !== loc
      ) {
        out.set(name, loc);
      }
    }
    return out;
  }

  /** Linked analysis: charge a class member's direct effects to its class definition. */
  recordClassDirectEffects(def: FnDef | undefined, effects: readonly EffectEdge[]): void {
    if (!this.isLinkedAnalysis() || def === undefined) return;
    const className = def.classCtor ?? def.classMember?.className;
    if (className === undefined) return;
    const root = this.chargeToRoot();
    const previous = root.classDirectEffects.get(className) ?? [];
    root.classDirectEffects.set(className, mergeEffectLists(previous, effects));
  }

  /**
   * Module-level destructuring reads keys without a walk to run getters in:
   * refuse a key of an instance or class, or a key an authored getter
   * declares when the value may be an instance whose class was lost.
   */
  private assertModulePatternReadsNoClassMember(value: Abs, key: string): void {
    if (!this.hasClasses()) return;
    const refuse = (): never => {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `module initialization: destructuring '${key}' of a class instance or class cannot be analyzed`,
      );
    };
    const getterNamed = this.classMembersNamed(key, "get").length > 0;
    for (const atom of flattenAlts(value)) {
      if (atom.t === "struct" && atom.classMark !== undefined) refuse();
      if (atom.t === "fn" && this.classByCtorId.has(atom.id)) refuse();
      if (
        getterNamed &&
        (atom.t === "plain" ||
          atom.t === "unknown" ||
          atom.t === "foreign" ||
          (atom.t === "struct" && atom.shape === "object"))
      ) {
        refuse();
      }
    }
  }

  /** Module-store location of a static field. */
  staticFieldLoc(className: string, key: string): LocId {
    return this.allocLoc("#module", `ClassStatic:${className}`, key);
  }

  private bindModuleTarget(target: NormNode, value: Abs): void {
    if (target.kind === "Ident") {
      const name = Ident.name(target);
      const loc = this.moduleLocs.get(name);
      if (loc) this.moduleStore.set(loc, value);
      return;
    }
    if (target.kind === "ArrayPattern") {
      rejectHandWrittenIterator(value, "module initialization", true);
      const count = ArrayPattern.elementCount(target);
      for (let i = 0; i < count; i++) {
        const slot = ArrayPattern.element(target, i);
        if (slot.kind === "Missing") continue;
        if (slot.kind === "RestElement") {
          this.bindModuleTarget(RestElement.target(slot), absArrayRest(value, i));
          continue;
        }
        // Split kind: a keyed PatternProp cannot reach here (array-pattern elements are unkeyed).
        if (PatternDefault.is(slot)) {
          this.bindModuleTarget(PatternDefault.target(slot), absAtIndex(value, i));
          continue;
        }
        this.bindModuleTarget(slot, absAtIndex(value, i));
      }
      return;
    }
    if (target.kind === "ObjectPattern") {
      const extracted = new Set<string>();
      const count = ObjectPattern.propertyCount(target);
      for (let i = 0; i < count; i++) {
        const child = ObjectPattern.property(target, i);
        // Split kind: PatternDefault cannot reach here (object-pattern properties are keyed).
        if (PatternProp.is(child)) {
          const key = PatternProp.key(child);
          extracted.add(key);
          this.assertModulePatternReadsNoClassMember(value, key);
          this.bindModuleTarget(PatternProp.target(child), absAtKey(value, key));
        } else if (child.kind === "RestElement") {
          this.bindModuleTarget(RestElement.target(child), absRest(value, extracted));
        }
      }
    }
  }

  /**
   * A top-level `const` whose initializer builds data from literals alone, directly or through
   * earlier such `const`s, holds no authority. When its value has more than
   * {@link MAX_EXACT_LITERAL_DATA_NODES} containers and strings, a summarizing analysis keeps only
   * its outer container: same shape and identity, every member plain data, as an importer reads
   * the `const`. An exact analysis does nothing here ({@link withLiteralDataFallback}).
   */
  private summarizeLargeLiteralData(stmt: NormNodeOf<"VarDecl">, value: Abs): Abs {
    const summarized = this.summarizedLiteralData;
    if (summarized === undefined) return value;
    const target = VarDecl.target(stmt);
    const init = VarDecl.init(stmt);
    if (
      VarDecl.declKind(stmt) === "let" ||
      target.kind !== "Ident" ||
      init === undefined ||
      !this.isLiteralData(init)
    ) {
      return value;
    }
    this.literalDataConsts.add(Ident.name(target));
    if (value.t !== "struct" || !absStructsExceed(value, MAX_EXACT_LITERAL_DATA_NODES)) {
      return value;
    }
    summarized.add(Ident.name(target));
    return copyStruct(value, new Map(), LITERAL_DATA_MEMBER, false);
  }

  /** A top-level initializer's value; a too-large value's refusal names the declaration. */
  private evalModuleInit(walk: FnWalk, init: NormNode, label: string): Abs {
    return label === "pattern"
      ? walk.evalExpr(init)
      : withValueTooLargeOwner(label, this.linkedModulePath, () => walk.evalExpr(init));
  }

  /** Whether `init` builds data from literals and earlier literal-data `const`s alone. */
  private isLiteralData(init: NormNode): boolean {
    const pending = [init];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (Ident.is(node)) {
        const name = Ident.name(node);
        if (this.literalDataConsts.has(name)) continue;
        if (!LITERAL_DATA_GLOBALS.has(name) || this.moduleLocs.has(name)) return false;
        continue;
      }
      if (!LITERAL_DATA_KINDS.has(node.kind)) return false;
      for (let i = 0; i < childCount(node); i += 1) {
        if (isRuntimeChild(node, i)) pending.push(childAt(node, i));
      }
    }
    return true;
  }

  private publishModuleTarget(
    target: NormNode,
    value: Abs,
    isLet: boolean,
    preflight: Analyzer,
  ): void {
    if (target.kind === "Ident") {
      const name = Ident.name(target);
      const loc = this.moduleLocs.get(name)!;
      if (isLet) {
        preflight.validateDiscardPublic(value, name);
        this.publishDiscardObligation(name, value);
        this.moduleStore.set(loc, PLAIN);
        preflight.moduleStore.set(loc, PLAIN);
      } else {
        this.assertTopLevelValueSupported(value, name);
        this.moduleStore.set(loc, cloneAbs(value));
        preflight.moduleStore.set(loc, cloneAbs(value));
      }
      return;
    }
    if (target.kind === "ArrayPattern") {
      rejectHandWrittenIterator(value, "module initialization", true);
      const count = ArrayPattern.elementCount(target);
      for (let i = 0; i < count; i++) {
        const slot = ArrayPattern.element(target, i);
        if (slot.kind === "Missing") continue;
        if (slot.kind === "RestElement") {
          this.publishModuleTarget(
            RestElement.target(slot),
            absArrayRest(value, i),
            isLet,
            preflight,
          );
          continue;
        }
        // Split kind: a keyed PatternProp cannot reach here (array-pattern elements are unkeyed).
        if (PatternDefault.is(slot)) {
          this.publishModuleTarget(
            PatternDefault.target(slot),
            absAtIndex(value, i),
            isLet,
            preflight,
          );
          continue;
        }
        this.publishModuleTarget(slot, absAtIndex(value, i), isLet, preflight);
      }
      return;
    }
    if (target.kind === "ObjectPattern") {
      const extracted = new Set<string>();
      const count = ObjectPattern.propertyCount(target);
      for (let i = 0; i < count; i++) {
        const child = ObjectPattern.property(target, i);
        // Split kind: PatternDefault cannot reach here (object-pattern properties are keyed).
        if (PatternProp.is(child)) {
          const key = PatternProp.key(child);
          extracted.add(key);
          this.assertModulePatternReadsNoClassMember(value, key);
          this.publishModuleTarget(
            PatternProp.target(child),
            absAtKey(value, key),
            isLet,
            preflight,
          );
        } else if (child.kind === "RestElement") {
          this.publishModuleTarget(
            RestElement.target(child),
            absRest(value, extracted),
            isLet,
            preflight,
          );
        }
      }
    }
  }

  /**
   * Callable-module top-level evaluation with two-phase hoist:
   * 1. Allocate every cell; FuncDecl closures initialized with full peer/self caps;
   *    Arrow/const/let stay TDZ until their statement.
   * 2. Execute statements in order; skip the final callable expression (resolved
   *    and analyzed exactly once by analyzeFinalCallable).
   * One sequential module execution state {store, EscapeSession} spans all walks.
   */
  private evaluateModuleEnv(root: NormNodeOf<"Module">): void {
    const count = Module.statementCount(root);
    // Phase 1 — allocate every top-level cell.
    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl") {
        const name = FuncDecl.name(stmt);
        const loc = this.allocLoc("#module", `FuncDecl:${name}`, name);
        this.moduleLocs.set(name, loc);
        this.moduleStore.set(loc, TDZ);
      } else if (stmt.kind === "VarDecl") {
        for (const name of bindingNames(VarDecl.target(stmt))) {
          const loc = this.allocLoc("#module", `VarDecl:${name}`, name);
          this.moduleLocs.set(name, loc);
          this.moduleStore.set(loc, TDZ);
        }
      } else if (ClassDecl.is(stmt)) {
        const name = ClassDecl.name(stmt);
        const loc = this.allocLoc("#module", `ClassDecl:${name}`, name);
        this.moduleLocs.set(name, loc);
        this.moduleStore.set(loc, TDZ);
      } else if (EnumDecl.is(stmt)) {
        // Plain data from the start, as a class value is bound early: a use before the
        // declaration throws at runtime, so this only over-approximates.
        const name = EnumDecl.name(stmt);
        const loc = this.allocLoc("#module", `EnumDecl:${name}`, name);
        this.moduleLocs.set(name, loc);
        this.moduleStore.set(loc, PLAIN);
      }
    }
    // Initialize every FuncDecl with complete peer/self module environment.
    // A class value is bound here too: a use before its declaration throws at
    // runtime, so analyzing it as the class only over-approximates.
    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl") {
        const name = FuncDecl.name(stmt);
        const loc = this.moduleLocs.get(name)!;
        this.moduleStore.set(loc, {
          t: "fn",
          id: name,
          caps: this.capturesFor(name, this.moduleLocs),
        });
      } else if (ClassDecl.is(stmt)) {
        const name = ClassDecl.name(stmt);
        this.moduleStore.set(this.moduleLocs.get(name)!, this.classFnAbs(classCtorId(name)));
      }
    }
    // Phase 2 — sequential execution; skip final callable ExprStmt.
    const lastIdx = count - 1;
    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl") {
        // Already initialized during phase 1 hoisting. The source statement is
        // a no-op; reinitializing here would erase an earlier assignment.
        continue;
      }
      if (ClassDecl.is(stmt)) {
        this.evaluateStaticFields(stmt, (label, thisValue) =>
          this.moduleWalk(label, this.moduleStore, { kind: "module-init" }, thisValue),
        );
        continue;
      }
      if (stmt.kind === "VarDecl") {
        const target = VarDecl.target(stmt);
        const init = VarDecl.init(stmt);
        if (target.kind === "Ident" && init !== undefined && this.isModuleFunctionValue(init)) {
          const name = Ident.name(target);
          assertKnownFunctionValueFlavor(init, `module function '${name}'`);
          const loc = this.moduleLocs.get(name)!;
          this.moduleStore.set(loc, {
            t: "fn",
            id: name,
            caps: this.capturesFor(name, this.moduleLocs),
          });
          continue;
        }
        if (init === undefined) {
          // `let x;` initializes the binding to `undefined`.
          this.bindModuleTarget(target, UNDEF);
          continue;
        }
        const label = target.kind === "Ident" ? Ident.name(target) : "pattern";
        const walk = this.moduleWalk(`#module-init:${label}`, this.moduleStore, {
          kind: "module-init",
        });
        const value = this.summarizeLargeLiteralData(stmt, this.evalModuleInit(walk, init, label));
        this.moduleInitEffects = mergeEffectLists(this.moduleInitEffects, walk.drainEffects());
        walk.applyStoreTo(this.moduleStore);
        this.commitModuleWalk(walk);
        this.bindModuleTarget(target, value);
        this.recloseModuleSession();
        continue;
      }
      if (stmt.kind === "ExprStmt") {
        const inner = ExprStmt.expression(stmt);
        // Final callable expression: resolve/analyze exactly once later — skip here.
        if (i === lastIdx && (isFunctionValueExpression(inner) || inner.kind === "Ident")) {
          continue;
        }
        const walk = this.moduleWalk("#module-stmt", this.moduleStore, { kind: "module-init" });
        walk.evalExpr(inner);
        walk.observeValue(walk.lastValue ?? PLAIN);
        this.moduleInitEffects = mergeEffectLists(this.moduleInitEffects, walk.drainEffects());
        walk.applyStoreTo(this.moduleStore);
        this.commitModuleWalk(walk);
        this.recloseModuleSession();
        continue;
      }
      if (MODULE_INIT_STATEMENT_KINDS.has(stmt.kind)) {
        const walk = this.moduleWalk("#module-stmt", this.moduleStore, { kind: "module-init" });
        walk.evalStatement(stmt);
        this.moduleInitEffects = mergeEffectLists(this.moduleInitEffects, walk.drainEffects());
        walk.applyStoreTo(this.moduleStore);
        this.commitModuleWalk(walk);
        this.recloseModuleSession();
        continue;
      }
      if (isNonExecutingModuleDeclaration(stmt)) {
        continue;
      }
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `callable module: unsupported top-level statement '${stmt.kind}'`,
      );
    }
  }

  /**
   * Run a class's static field initializers in order, at the declaration's
   * position, with the class as `this`, and store each value in its module
   * cell. Static fields are never written after this: a member write on a
   * class value refuses, except through a static setter. Ordinary analysis
   * walks the isolated `preflight` fork and publishes validated values only.
   */
  private evaluateStaticFields(
    stmt: NormNodeOf<"ClassDecl">,
    walkFor: (label: string, thisValue: Abs) => FnWalk,
    preflight?: Analyzer,
  ): void {
    const name = ClassDecl.name(stmt);
    const info = this.classes.get(name)!;
    const classValue = this.moduleStore.get(this.moduleLocs.get(name)!) ?? TDZ;
    for (const field of info.staticFields) {
      const key = ClassField.key(field);
      const label = `#class-static:${name}.${key}`;
      const init = ClassField.value(field);
      const walk = walkFor(label, classValue);
      const value = init === undefined ? UNDEF : walk.evalExpr(init);
      const loc = this.staticFieldLoc(name, key);
      if (preflight === undefined) {
        this.moduleInitEffects = mergeEffectLists(this.moduleInitEffects, walk.drainEffects());
        walk.applyStoreTo(this.moduleStore);
        this.commitModuleWalk(walk);
        this.moduleStore.set(loc, value);
        this.recloseModuleSession();
        continue;
      }
      this.recordLinkedModuleInitDirect(walk.drainDirectEffects());
      this.adoptLinkedCalls(preflight);
      walk.applyStoreTo(preflight.moduleStore);
      preflight.commitModuleWalkPublic(walk);
      this.assertTopLevelValueSupported(value, `${name}.${key}`);
      this.moduleStore.set(loc, cloneAbs(value));
      preflight.moduleStore.set(loc, cloneAbs(value));
    }
  }

  /**
   * Ordinary analyzeModule top-level: sequential abstract value environment for
   * immutable initializers/aliases/containers, and discard-obligation validation
   * for mutable module-let initializers. Unsupported shapes coded-refuse rather
   * than collapse to PLAIN.
   *
   * Ordinary-only sequential initializer/alias/container preflight runs in an
   * isolated Analyzer fork (no speculative effects/caches/allocations on the
   * production analyzer). Only validated immutable abstract values and required
   * semantic discard obligations are published back in controlled form.
   */
  private evaluateOrdinaryModuleEnv(root: NormNodeOf<"Module">): void {
    const count = Module.statementCount(root);
    const forwardSensitive: Array<{
      readonly name: string;
      readonly init: NormNode;
      readonly initialValue: Abs;
    }> = [];
    // Bindings whose published Abs arrived through a Call of a defined
    // member that returned an authority-bearing element). The forward check
    // re-admits PLAIN/UNKNOWN-vs-that-Abs; a modelled Ident/Index/fn-call
    // that publishes the same tag is still KST_UNSUPPORTED_SOURCE_FORM.
    const t2Origin = new Set<string>();
    // Allocate production cells (stable LocIds) for every top-level binding.
    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl" || stmt.kind === "ComponentDecl") {
        const name = functionOrComponentName(stmt);
        if (!this.moduleLocs.has(name)) {
          const loc = this.allocLoc("#module", `${stmt.kind}:${name}`, name);
          this.moduleLocs.set(name, loc);
        }
        this.moduleStore.set(this.moduleLocs.get(name)!, TDZ);
      } else if (stmt.kind === "VarDecl") {
        for (const name of bindingNames(VarDecl.target(stmt))) {
          if (!this.moduleLocs.has(name)) {
            const loc = this.allocLoc("#module", `VarDecl:${name}`, name);
            this.moduleLocs.set(name, loc);
          }
          this.moduleStore.set(this.moduleLocs.get(name)!, TDZ);
        }
      } else if (ClassDecl.is(stmt)) {
        const name = ClassDecl.name(stmt);
        if (!this.moduleLocs.has(name)) {
          this.moduleLocs.set(name, this.allocLoc("#module", `ClassDecl:${name}`, name));
        }
        this.moduleStore.set(this.moduleLocs.get(name)!, TDZ);
      } else if (EnumDecl.is(stmt)) {
        // Plain data from the start (see `evaluateModuleEnv`).
        const name = EnumDecl.name(stmt);
        if (!this.moduleLocs.has(name)) {
          this.moduleLocs.set(name, this.allocLoc("#module", `EnumDecl:${name}`, name));
        }
        this.moduleStore.set(this.moduleLocs.get(name)!, PLAIN);
      }
    }
    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl" || stmt.kind === "ComponentDecl") {
        const name = functionOrComponentName(stmt);
        this.moduleStore.set(this.moduleLocs.get(name)!, {
          t: "fn",
          id: name,
          caps: this.capturesFor(name, this.moduleLocs),
        });
      } else if (ClassDecl.is(stmt)) {
        const name = ClassDecl.name(stmt);
        this.moduleStore.set(this.moduleLocs.get(name)!, this.classFnAbs(classCtorId(name)));
      }
    }

    // Isolated provenance preflight — shares meters + FnDefs/source paths only.
    const preflight = this.createProbeFork();
    for (const [name, loc] of this.moduleLocs) {
      preflight.moduleLocs.set(name, loc);
      preflight.moduleStore.set(loc, cloneAbs(this.moduleStore.get(loc) ?? TDZ));
    }

    for (let i = 0; i < count; i++) {
      const stmt = Module.statement(root, i);
      if (stmt.kind === "FuncDecl" || stmt.kind === "ComponentDecl") continue;
      if (ClassDecl.is(stmt)) {
        this.evaluateStaticFields(
          stmt,
          (label, thisValue) =>
            preflight.moduleWalkPublic(label, { kind: "module-init" }, thisValue),
          preflight,
        );
        continue;
      }
      if (stmt.kind === "VarDecl") {
        const target = VarDecl.target(stmt);
        const init = VarDecl.init(stmt);
        const isLet = VarDecl.declKind(stmt) === "let";
        if (target.kind === "Ident" && init !== undefined && this.isModuleFunctionValue(init)) {
          const name = Ident.name(target);
          assertKnownFunctionValueFlavor(init, `module function '${name}'`);
          const loc = this.moduleLocs.get(name)!;
          const fnAbs: Abs = { t: "fn", id: name, caps: this.capturesFor(name, this.moduleLocs) };
          if (isLet) {
            // Validate discard on isolated preflight; publish obligation only.
            preflight.validateDiscardPublic(fnAbs, name);
            this.publishDiscardObligation(name, fnAbs);
            this.moduleStore.set(loc, PLAIN);
            preflight.moduleStore.set(loc, PLAIN);
          } else {
            this.moduleStore.set(loc, fnAbs);
            preflight.moduleStore.set(loc, fnAbs);
          }
          continue;
        }
        if (init === undefined) {
          // `let x;` initializes the binding to `undefined`.
          this.publishModuleTarget(target, UNDEF, isLet, preflight);
          continue;
        }
        const label = target.kind === "Ident" ? Ident.name(target) : "pattern";
        const record = this.functionRecordName(stmt);
        const walk = preflight.moduleWalkPublic(
          `#module-init:${label}`,
          record === undefined
            ? { kind: "module-init" }
            : { kind: "definition", localName: record },
        );
        const value = this.summarizeLargeLiteralData(stmt, this.evalModuleInit(walk, init, label));
        if (target.kind === "Ident" && walk.usedInertOrdinaryModuleTdz()) {
          forwardSensitive.push({
            name: Ident.name(target),
            init,
            initialValue: cloneAbs(value),
          });
        }
        // Linked analysis retains direct initializer effects alongside validated values. A function
        // record's literal runs nothing; it is a definition that its functions' effects charge.
        if (record === undefined) this.recordLinkedModuleInitDirect(walk.drainDirectEffects());
        else this.recordLinkedDefinition(record, walk.drainDirectEffects());
        this.adoptLinkedCalls(preflight);
        // Do not apply speculative store growth to production; keep preflight only.
        walk.applyStoreTo(preflight.moduleStore);
        preflight.commitModuleWalkPublic(walk);
        if (
          !isLet &&
          target.kind === "Ident" &&
          isCallOfMember(init) &&
          absCarriesAuthority(value)
        ) {
          t2Origin.add(Ident.name(target));
          this.adoptBareForkFn(preflight, value);
        }
        if (record !== undefined) this.adoptObjectLiteralFns(preflight, init, value);
        this.publishModuleTarget(target, value, isLet, preflight);
        continue;
      }
      if (stmt.kind === "ExprStmt" || MODULE_INIT_STATEMENT_KINDS.has(stmt.kind)) {
        // Preflight foreign statements for refusals and subsequent initializer
        // state; linked analysis also retains their direct effects and lexical calls.
        if (this.foreignByLocal.size === 0 && !this.isLinkedAnalysis()) continue;
        const walk = preflight.moduleWalkPublic("#module-stmt", { kind: "module-init" });
        if (stmt.kind === "ExprStmt") walk.evalExpr(ExprStmt.expression(stmt));
        else walk.evalStatement(stmt);
        this.recordLinkedModuleInitDirect(walk.drainDirectEffects());
        this.adoptLinkedCalls(preflight);
        walk.applyStoreTo(preflight.moduleStore);
        preflight.commitModuleWalkPublic(walk);
        continue;
      }
      if (isNonExecutingModuleDeclaration(stmt)) {
        continue;
      }
    }

    // A forward declarative reference may be treated as inert only when its
    // completed module environment produces the same abstract value. This
    // admits graph-style self/forward references whose provenance stays plain,
    // while coded-refusing a later callable/container that would otherwise be
    // laundered through the temporary PLAIN placeholder.
    //
    // A Call of a defined member makes `[remove].at(0)` complete to the element fn. The placeholder
    // was UNKNOWN (Call-of-PLAIN while `remove` was TDZ) or the alias was
    // PLAIN (inert TDZ of that cell). Re-admit that pair only when the
    // authority arrived through such a Call, then publish the completed Abs
    // (#900). A modelled Index / Ident / fn-call that lands the same tag
    // still refuses.
    for (const pending of forwardSensitive) {
      const walk = preflight.moduleWalkPublic(`#module-forward-check:${pending.name}`);
      const completedValue = walk.evalExpr(pending.init);
      walk.drainEffects();
      if (
        absForwardProvenanceKey(completedValue) !== absForwardProvenanceKey(pending.initialValue)
      ) {
        if (!this.forwardT2Readmit(pending.init, pending.initialValue, completedValue, t2Origin)) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `top-level: forward binding '${pending.name}' changes abstract provenance`,
          );
        }
        t2Origin.add(pending.name);
      }
    }
    this.publishForwardCompleted(forwardSensitive, preflight);
  }

  /**
   * #900: PLAIN/UNKNOWN placeholder vs an authority-bearing completion
   * is the Call-of-defined-member pair (or an alias of one). Everything
   * else that changes provenance still refuses.
   */
  private forwardT2Readmit(
    init: NormNode,
    initialValue: Abs,
    completedValue: Abs,
    t2Origin: ReadonlySet<string>,
  ): boolean {
    if (!absCarriesAuthority(completedValue)) return false;
    const initialKey = absForwardProvenanceKey(initialValue);
    if (
      initialKey !== absForwardProvenanceKey(PLAIN) &&
      initialKey !== absForwardProvenanceKey(UNKNOWN)
    ) {
      return false;
    }
    if (isCallOfMember(init)) return true;
    return init.kind === "Ident" && t2Origin.has(Ident.name(init));
  }

  /**
   * Production published the TDZ placeholder. After the forward check
   * admits, write the completed Abs so `alias(ctx)` sees the fn, not PLAIN.
   */
  private publishForwardCompleted(
    pending: ReadonlyArray<{ readonly name: string; readonly init: NormNode }>,
    preflight: Analyzer,
  ): void {
    if (pending.length === 0) return;
    for (let round = 0; round < ENV_JOIN_BOUND; round++) {
      let changed = false;
      for (const item of pending) {
        if (this.moduleLets.has(item.name)) continue;
        const walk = preflight.moduleWalkPublic(`#module-forward-publish:${item.name}`);
        const completed = walk.evalExpr(item.init);
        walk.drainEffects();
        walk.applyStoreTo(preflight.moduleStore);
        preflight.commitModuleWalkPublic(walk);
        const loc = this.moduleLocs.get(item.name)!;
        const current = this.moduleStore.get(loc) ?? BOTTOM;
        if (absKey(completed) === absKey(current)) continue;
        this.adoptBareForkFn(preflight, completed);
        this.assertTopLevelValueSupported(completed, item.name);
        this.moduleStore.set(loc, cloneAbs(completed));
        preflight.moduleStore.set(loc, cloneAbs(completed));
        changed = true;
      }
      if (!changed) return;
    }
    // A binding still changing would keep the placeholder another definition calls through.
    throw budgetRefusal(
      `top-level: forward bindings did not converge within ${ENV_JOIN_BOUND} join rounds`,
    );
  }

  /**
   * A Call of `.at` / `.pop` over an inline Arrow registers the fn on the
   * preflight fork only. Hole 4 publishes that bare fn; copy it so
   * assertTopLevelValueSupported does not refuse a fork-local id. A struct's
   * fields are adopted only for a function record (`adoptObjectLiteralFns`).
   */
  private adoptBareForkFn(preflight: Analyzer, value: Abs): void {
    for (const atom of flattenAlts(value)) {
      if (atom.t !== "fn") continue;
      if (this.fns.has(atom.id)) continue;
      const def = preflight.fns.get(atom.id);
      if (def !== undefined) this.fns.set(atom.id, def);
    }
  }

  /** The binding a module `const` of a function record (`isFunctionRecordInitializer`) declares. */
  private functionRecordName(stmt: NormNodeOf<"VarDecl">): string | undefined {
    const target = VarDecl.target(stmt);
    const init = VarDecl.init(stmt);
    return VarDecl.declKind(stmt) === "const" &&
      target.kind === "Ident" &&
      init !== undefined &&
      isFunctionRecordInitializer(init)
      ? Ident.name(target)
      : undefined;
  }

  /** A linked row for a top-level definition that is not a function (a function record). */
  private recordLinkedDefinition(name: string, effects: readonly EffectEdge[]): void {
    if (!this.isLinkedAnalysis()) return;
    this.linkedDirectFunctions.set(name, { name, effects: [...effects] });
  }

  /**
   * A function record's function literals and methods (`{ h: () => act(), m() {} }`, nested
   * records included) close over the module scope, as `const h = () => act(); const o = { h }`
   * does, so their fork definitions are adopted like a bare one. Any other literal holding a
   * function literal keeps the fork-local refusal: a spread or computed key may replace a field
   * with a value a call made, and a field a call made has a closure that is not the module's.
   */
  private adoptObjectLiteralFns(preflight: Analyzer, init: NormNode, value: Abs): void {
    const literal = unwrapExprNode(init);
    if (!ObjectLit.is(literal)) return;
    const fields = new Map<string, NormNode>();
    for (let index = 0; index < ObjectLit.propertyCount(literal); index++) {
      const prop = ObjectLit.property(literal, index);
      if (MethodProp.is(prop)) fields.set(MethodProp.key(prop), MethodProp.method(prop));
      else if (Prop.is(prop)) fields.set(Prop.key(prop), unwrapExprNode(Prop.value(prop)));
      else return;
    }
    for (const atom of flattenAlts(value)) {
      if (atom.t !== "struct") continue;
      for (const [key, field] of fields) {
        const held = atom.fields.get(key);
        if (held === undefined) continue;
        if (field.kind === "Arrow" || field.kind === "FunctionExpr")
          this.adoptBareForkFn(preflight, held);
        else this.adoptObjectLiteralFns(preflight, field, held);
      }
    }
  }

  /** Publish a discard obligation already proven authority-free by preflight. */
  private publishDiscardObligation(name: string, value: Abs): void {
    const walk = this.moduleWalk(`#module-discard:${name}`);
    walk.registerDiscardObligationTrusted(value, name);
    this.commitModuleWalk(walk);
  }

  /** Preflight-facing discard validation without retaining production obligations. */
  validateDiscardPublic(value: Abs, name: string): void {
    const walk = this.moduleWalk(`#module-discard-validate:${name}`);
    // Probe only — register then drop the preflight session.
    walk.registerDiscardObligation(value, name);
    // Intentionally do not commit: production publishes via publishDiscardObligation.
  }

  moduleWalkPublic(name: string, owner?: LinkedEffectOwner, thisValue?: Abs): FnWalk {
    return this.moduleWalk(name, this.moduleStore, owner, thisValue);
  }

  commitModuleWalkPublic(walk: FnWalk): void {
    this.commitModuleWalk(walk);
  }

  /** Seed an isolated fork's module store cell (probe isolation). */
  seedStoreCell(loc: LocId, value: Abs): void {
    this.moduleStore.set(loc, cloneAbs(value));
  }

  /**
   * Const top-level cells retain analyzable values (fn/plain/struct/alt of those).
   * Authority-bearing or unmodeled shapes refuse rather than launder to PLAIN.
   */
  private assertTopLevelValueSupported(value: Abs, name: string): void {
    for (const atom of flattenAlts(value)) {
      switch (atom.t) {
        case "bottom":
        case "plain":
        case "null":
        case "undef":
        case "bool":
        case "tdz":
        case "unknown":
        case "unknown-throw":
        case "ctor":
          break;
        case "fn":
          // Projected `__h_` handlers are registered module-level in `this.fns`
          // by registerLocalFn (occurrence-keyed); an unprojected fork-local
          // callable is not. Project analysis may also explicitly prove a
          // linked callable identity; no content-id fallback is permitted.
          if (
            !this.fns.has(atom.id) &&
            !isLinkedCallableKind(this.linkedImports.get(linkedImportLocal(atom.id) ?? "")?.kind)
          ) {
            throw new EffectsRejectError(
              "KST_UNSUPPORTED_SOURCE_FORM",
              `top-level: unsupported fork-local callable in binding '${name}'`,
              { name },
            );
          }
          break;
        case "struct":
          for (const v of atom.fields.values()) this.assertTopLevelValueSupported(v, name);
          if (atom.residual.t !== "bottom") {
            this.assertTopLevelValueSupported(atom.residual, name);
          }
          break;
        case "foreign":
          // A module-level alias of a foreign binding keeps the taint; reach is
          // charged where it is called, iterated or escaped, never at the alias.
          break;
        case "cap":
        case "bound-effect":
        case "unknown-arg":
        case "unresolved":
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `top-level: unsupported value shape in binding '${name}' (${atom.t})`,
          );
        default:
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `top-level: unsupported value shape in binding '${name}'`,
          );
      }
    }
  }

  private snapshotModuleCaps(): Map<string, LocId> {
    return new Map(this.moduleLocs);
  }

  private moduleWalk(
    name: string,
    store: Map<LocId, Abs> = this.moduleStore,
    owner?: LinkedEffectOwner,
    /** `this` of a static field initializer: its class. */
    thisValue?: Abs,
  ): FnWalk {
    // Synthetic def so top-level walks share the supplied store / module
    // locations and the sequential module EscapeSession. Public-entry return
    // escape passes supply their isolated entry store instead.
    const def: FnDef = {
      name,
      params: [],
      body: { kind: "Missing", atoms: [], children: [], id: "#module-walk" },
      public: false,
      ...(owner === undefined ? {} : { owner }),
    };
    const caps = this.snapshotModuleCaps();
    if (thisValue !== undefined) {
      const loc = this.allocLoc("#module", `this:${name}`, THIS_BINDING);
      store.set(loc, thisValue);
      caps.set(THIS_BINDING, loc);
    }
    return new FnWalk(
      this,
      def,
      [],
      store,
      caps,
      true,
      undefined,
      [`module:${name}`],
      cloneSession(this.moduleSession),
    );
  }

  /** Commit a finished module walk's session into the sequential module state. */
  private commitModuleWalk(walk: FnWalk): void {
    this.moduleSession = walk.exportSession();
  }

  /** Reclose/re-probe the module session against the live module store. */
  private recloseModuleSession(): void {
    if (sessionIsEmpty(this.moduleSession)) {
      return;
    }
    const walk = this.moduleWalk("#module-reclose");
    walk.recloseAndReprobe();
    this.moduleInitEffects = mergeEffectLists(this.moduleInitEffects, walk.drainEffects());
    walk.applyStoreTo(this.moduleStore);
    this.commitModuleWalk(walk);
  }

  /** Charge one escape/discard application against the analyzer-global budget. */
  chargeSessionApp(defName: string): void {
    const root = this.chargeToRoot();
    root.sessionApps += 1;
    if (root.sessionApps > MAX_SESSION_APPS) {
      throw budgetRefusal(
        `${defName}: escape/discard application budget exceeded (${MAX_SESSION_APPS})`,
      );
    }
  }

  workForTest(): AnalysisWorkForTest {
    const root = this.chargeToRoot();
    return {
      sessionApplications: root.sessionApps,
      summaryIterations: root.summaryIters,
      summaryKeys: root.summaries.size,
    };
  }

  /**
   * True nonpublishing probe/preflight fork. Shares immutable FnDefs, source
   * paths, bindings, and cumulative global work meters. Isolates callEdges,
   * summaries/contexts/inputs/deps/queues, knownArgs, weakLocs, regionOwners,
   * locCache/allocation registries, local-function registration, module
   * store/session, and effect sinks. Speculative work never publishes.
   */
  createProbeFork(): Analyzer {
    const fork = new Analyzer(this.opts, {
      bindings: this.bindings,
      strictFreeCalls: this.strictFreeCalls,
      runtimeFreeCalls: this.runtimeFreeCalls,
      summarizedLiteralData: this.summarizedLiteralData,
      ...(this.linkedModulePath === undefined
        ? {}
        : {
            linked: {
              modulePath: this.linkedModulePath,
              imports: [...this.linkedImports.values()],
            },
          }),
    });
    // Share immutable-ish definition tables by copying Map entries (defs themselves
    // are not mutated after registration). Local registration uses fork maps only.
    for (const [k, v] of this.fns) fork.fns.set(k, v);
    fork.moduleRoot = this.moduleRoot;
    fork.storedParameterMap = this.storedParameterMap;
    fork.classes = this.classes;
    fork.computedClassMembers = this.computedClassMembers;
    fork.classByCtorId = this.classByCtorId;
    fork.classMembersByKey = this.classMembersByKey;
    fork.superHomes = this.superHomes;
    for (const [k, v] of this.ownerPolicies) fork.ownerPolicies.set(k, v);
    for (const n of this.moduleLets) fork.moduleLets.add(n);
    for (const n of this.moduleMutableCells) fork.moduleMutableCells.add(n);
    for (const n of this.moduleNonFns) fork.moduleNonFns.add(n);
    // Source paths are immutable after index — share the WeakMap identity.
    fork.sourcePathByNode = this.sourcePathByNode;
    fork.templatePropReads = this.templatePropReads;
    fork.sourcePathsIndexed = this.sourcePathsIndexed;
    fork.admittedCallableIdByNode = this.admittedCallableIdByNode;
    for (const identity of this.admittedCallableIds) {
      fork.admittedCallableIds.add(identity);
    }
    // Fresh isolated mutable surfaces (already empty on construction):
    // callEdges, summaries, contexts, deps, knownArgs, weakLocs, regionOwners,
    // locCache, localFnByNode, moduleStore/session, pending queues.
    // Seed module locations/store as a private clone so probes can resolve cells
    // without mutating production registries.
    for (const [name, loc] of this.moduleLocs) fork.moduleLocs.set(name, loc);
    for (const [loc, val] of this.moduleStore) fork.moduleStore.set(loc, cloneAbs(val));
    fork.moduleSession = emptySession();
    // Share parent meter sink so charge* on fork advances the production counters.
    fork.meterParent = this;
    fork.unmodeledModuleCells = this.unmodeledModuleCells;
    return fork;
  }

  /**
   * Whether ordinary analysis (preview impact) records module cell `name` as unmodeled
   * instead of refusing the value written there. Every definition that reads the cell
   * then has no signature, an impact gap. Callable and linked analysis refuse.
   */
  recordsUnmodeledModuleCell(name: string): boolean {
    if (this.isCallableMode() || this.isLinkedAnalysis()) return false;
    this.unmodeledModuleCells.add(name);
    // A container the cell holds is reachable through every binding that holds it.
    const loc = this.moduleLocs.get(name);
    const containers = moduleValueContainerIds(
      loc === undefined ? undefined : this.moduleStore.get(loc),
    );
    for (const holder of this.moduleContainerBindings(containers)) {
      this.unmodeledModuleCells.add(holder);
    }
    return true;
  }

  /** When set, meter charges forward to the production analyzer. */
  private meterParent: Analyzer | null = null;

  private chargeToRoot(): Analyzer {
    return this.meterParent ? this.meterParent.chargeToRoot() : this;
  }

  /** Charge one summary worklist iteration to the production analyzer. */
  private chargeSummaryIteration(defName: string): void {
    const root = this.chargeToRoot();
    root.summaryIters += 1;
    if (root.summaryIters > root.budgets.summaryIterations) {
      throw budgetRefusal(
        `${defName}: abstract summary iteration bound exceeded (${root.budgets.summaryIterations})`,
      );
    }
  }

  /**
   * Public entry: instantiate a named public function under args, with SCC
   * worklist fixpoint so recursive effects propagate to every member.
   * Returned authority is escaped here — this is the genuine entry boundary
   * (nested calls propagate returns without fabricating execution).
   */
  instantiatePublic(name: string, args: Abs[], escapeReturn = true): FnSummary {
    const def = this.fns.get(name);
    if (!def) throw new Error(`effects: unknown function ${name}`);
    const caps = this.capturesFor(name, this.moduleLocs);
    const entryStore = cloneStore(this.moduleStore);
    const entryBindings = [
      ...new Set([...(this.opts.entryCapabilityBindings?.get(name) ?? [])]),
    ].sort();
    for (const binding of entryBindings) {
      const loc = this.allocLoc("#public-entry", name, binding);
      this.bindScope(caps, binding, loc, name);
      entryStore.set(loc, CAP_ROOT);
    }
    const fnAbs: Abs = { t: "fn", id: name, caps };
    const summary = this.requestSummary(undefined, fnAbs, args, entryStore, [`public:${name}`]);
    const escapeStore = cloneStore(entryStore);
    for (const [loc, value] of summary.postStore) {
      escapeStore.set(loc, cloneAbs(value));
    }
    const esc = this.moduleWalk(`#entry-escape:${name}`, escapeStore, {
      kind: "definition",
      localName: name,
    });
    esc.composeSession(summary.session);
    esc.recloseAndReprobe();
    if (escapeReturn) {
      esc.escapeValue(summary.returns);
      esc.recloseAndReprobe();
    }
    const escapeEffects = esc.drainEffects();
    const escapeDirectEffects = esc.drainDirectEffects();
    return {
      effects: mergeEffectLists(summary.effects, escapeEffects),
      directEffects: mergeEffectLists(summary.directEffects, escapeDirectEffects),
      returns: summary.returns,
      thrown: summary.thrown,
      postStore: summary.postStore,
      firstParamValue: summary.firstParamValue,
      reentryStore: summary.reentryStore,
      session: esc.exportSession(),
    };
  }

  /**
   * Compute (or recompute) one summary key. When a recursive dependency is
   * encountered mid-compute, the current provisional summary is used — never a
   * terminal empty answer that permanently narrows other SCC members.
   * Always walks a fresh clone of the pre-call store.
   */
  private computeSummary(key: string): FnSummary {
    const ctx = this.summaryContexts.get(key);
    if (!ctx) {
      return this.summaries.get(key) ?? emptySummary();
    }
    const def = this.fns.get(ctx.fnId);
    if (!def) return emptySummary();

    this.inProgress.add(key);
    const activeFactKey = ctx.currentFactKey;
    if (activeFactKey !== undefined) {
      this.activeEscapedSummaryFacts.set(
        activeFactKey,
        (this.activeEscapedSummaryFacts.get(activeFactKey) ?? 0) + 1,
      );
    }
    try {
      return this.withInterpretFrame(def.name, undefined, () => {
        // Fresh store every recompute so prior walks cannot poison the pre-call state.
        const walk = new FnWalk(
          this,
          def,
          ctx.args,
          cloneStore(ctx.store),
          ctx.caps,
          false,
          key,
          ctx.callContext,
          ctx.initialSession,
          ctx.deferPrefixAtExit,
          ctx.deferSessionReentry,
          ctx.fnId,
        );
        return walk.runSummary();
      });
    } catch (error) {
      if (
        error instanceof EffectsRejectError &&
        error.meta?.localName === undefined &&
        def.owner?.kind === "definition"
      ) {
        throw ownedRefusal(error, def.owner.localName, this.linkedModulePath, def.name);
      }
      throw error;
    } finally {
      if (activeFactKey !== undefined) {
        const remaining = (this.activeEscapedSummaryFacts.get(activeFactKey) ?? 1) - 1;
        if (remaining === 0) this.activeEscapedSummaryFacts.delete(activeFactKey);
        else this.activeEscapedSummaryFacts.set(activeFactKey, remaining);
      }
      this.inProgress.delete(key);
    }
  }

  /** Context needed to recompute a summary key under the worklist. */
  private readonly summaryContexts = new Map<
    string,
    {
      fnId: string;
      args: Abs[];
      store: Map<LocId, Abs>;
      caps: Map<string, LocId>;
      callContext: string[];
      initialSession: EscapeSession;
      currentFactKey?: string;
      deferPrefixAtExit: boolean;
      deferSessionReentry: boolean;
    }
  >();
  /** Caller-owned input locations per summary key; all other post locs are callee-fresh regions. */
  private readonly summaryInputs = new Map<string, ReadonlySet<LocId>>();
  /** Allocation sites known to summarize more than one concrete activation. */
  private readonly weakLocs = new Set<LocId>();

  /**
   * Ensure summary context exists, then return the (possibly provisional)
   * summary for a recursive or first call. Registers dependency from `fromKey`.
   * Monotone worklist: never returns [] as a terminal recursion answer.
   */
  /**
   * Collect locations reachable from seeds through fn.caps, struct fields/residual,
   * and alts via the current store. Iterative + cycle-aware; budget-bounded.
   */
  collectReachableLocs(seeds: Iterable<LocId | Abs>, store: Map<LocId, Abs>): Set<LocId> {
    const locs = new Set<LocId>();
    const absQueue: Abs[] = [];
    const seenAbs = new Set<Abs>();
    const enqueueAbs = (a: Abs) => {
      // Location cycles are cut by `locs`; direct value sharing is cut by
      // identity. Structurally equal but distinct values may be walked twice,
      // which is harmless and avoids serializing their entire closure graphs
      // merely to discover reachable location names.
      if (seenAbs.has(a)) return;
      seenAbs.add(a);
      absQueue.push(a);
    };
    for (const s of seeds) {
      if (typeof s === "string") {
        if (!locs.has(s)) {
          locs.add(s);
          if (locs.size > MAX_REACHABLE_LOCS) {
            throw budgetRefusal(`reachable location budget exceeded (${MAX_REACHABLE_LOCS})`);
          }
          const v = store.get(s);
          if (v) enqueueAbs(v);
        }
      } else {
        enqueueAbs(s);
      }
    }
    while (absQueue.length > 0) {
      const a = absQueue.pop()!;
      if (a.t === "fn") {
        for (const loc of a.caps.values()) {
          if (locs.has(loc)) continue;
          locs.add(loc);
          if (locs.size > MAX_REACHABLE_LOCS) {
            throw budgetRefusal(`reachable location budget exceeded (${MAX_REACHABLE_LOCS})`);
          }
          const v = store.get(loc);
          if (v) enqueueAbs(v);
        }
      } else if (a.t === "foreign") {
        for (const loc of [a.localStateLoc, a.deferredComputeLoc]) {
          if (loc === undefined || locs.has(loc)) continue;
          locs.add(loc);
          if (locs.size > MAX_REACHABLE_LOCS) {
            throw budgetRefusal(`reachable location budget exceeded (${MAX_REACHABLE_LOCS})`);
          }
          const value = store.get(loc);
          if (value) enqueueAbs(value);
        }
      } else if (a.t === "struct") {
        for (const v of a.fields.values()) enqueueAbs(v);
        enqueueAbs(a.residual);
      } else if (a.t === "alt") {
        for (const x of a.alts) enqueueAbs(x);
      }
    }
    return locs;
  }

  /**
   * Caller-owned locations carried by an operational session. Every projected
   * store cell is an input, as are cells reachable from retained facts and
   * discard obligations through that alternative's correlated store.
   */
  collectSessionReachableLocs(session: EscapeSession): Set<LocId> {
    const out = new Set<LocId>();
    for (const alt of session.alts) {
      const seeds: Array<LocId | Abs> = [...alt.store.keys()];
      for (const fact of alt.escaped.values()) seeds.push(fact.value);
      for (const obligation of alt.discards.values()) seeds.push(obligation.value);
      for (const loc of this.collectReachableLocs(seeds, alt.store)) {
        out.add(loc);
        if (out.size > MAX_REACHABLE_LOCS) {
          throw budgetRefusal(
            `summary session reachable location budget exceeded (${MAX_REACHABLE_LOCS})`,
          );
        }
      }
    }
    return out;
  }

  private summaryReachableLocs(
    fn: Extract<Abs, { t: "fn" }>,
    args: readonly Abs[],
    store: Map<LocId, Abs>,
    fullSession: EscapeSession,
  ): { reachable: Set<LocId>; sessionLocs: Set<LocId> } {
    const reachable = this.collectReachableLocs([...fn.caps.values(), ...args], store);
    const sessionLocs = this.collectSessionReachableLocs(fullSession);
    for (const loc of sessionLocs) {
      reachable.add(loc);
      if (reachable.size > MAX_REACHABLE_LOCS) {
        throw budgetRefusal(`summary reachable location budget exceeded (${MAX_REACHABLE_LOCS})`);
      }
    }
    return { reachable, sessionLocs };
  }

  callableStateKey(
    fn: Extract<Abs, { t: "fn" }>,
    args: readonly Abs[],
    store: Map<LocId, Abs>,
    callContext: readonly string[],
    seed: SummarySessionSeed = emptySummarySessionSeed(),
  ): string {
    const { reachable } = this.summaryReachableLocs(fn, args, store, seed.full);
    const vals = new Map<LocId, Abs>();
    for (const loc of reachable) vals.set(loc, store.get(loc) ?? BOTTOM);
    const primaryKey = summaryKey(fn.id, callContext, args, vals);
    const identityKey = sessionStructuralKey(seed.identity);
    return composeStructuralKeys(
      "callable-state-with-session",
      [
        primaryKey,
        seed.currentFactKey === undefined ? "0" : "1",
        seed.currentFactKey ?? "",
        identityKey,
        seed.deferSessionReentry ? "1" : "0",
        seed.deferPrefixAtExit ? "1" : "0",
      ],
      "callable state key",
    );
  }

  /**
   * Project post-state: every input location's post value + newly allocated
   * locations reachable from completion values or from values written into inputs.
   */
  projectPostStore(
    store: Map<LocId, Abs>,
    inputLocs: ReadonlySet<LocId>,
    completions: Abs,
    session: EscapeSession,
  ): Map<LocId, Abs> {
    const post = new Map<LocId, Abs>();
    for (const loc of inputLocs) {
      post.set(loc, cloneAbs(store.get(loc) ?? BOTTOM));
    }
    // Seeds: returned/thrown values, retained escape/discard values (all alts), correlated
    // alt capture stores, and all post values of input locs. A closure captured
    // only by a transported fact must retain its reachable callee-local cells.
    const seeds: Array<LocId | Abs> = [completions];
    for (const alt of session.alts) {
      for (const fact of alt.escaped.values()) seeds.push(fact.value);
      for (const obligation of alt.discards.values()) seeds.push(obligation.value);
      for (const [loc, val] of alt.store) {
        seeds.push(loc);
        seeds.push(val);
      }
    }
    for (const loc of inputLocs) seeds.push(store.get(loc) ?? BOTTOM);
    const reachable = this.collectReachableLocs(seeds, store);
    for (const loc of reachable) {
      if (post.has(loc)) continue;
      post.set(loc, cloneAbs(store.get(loc) ?? BOTTOM));
    }
    // Include correlated alt capture projections so summary transport retains
    // path-local cell values even when main store joined differently.
    for (const alt of session.alts) {
      for (const [loc, val] of alt.store) {
        if (!post.has(loc)) post.set(loc, cloneAbs(val));
        else post.set(loc, joinAbs(post.get(loc) ?? BOTTOM, val));
      }
    }
    return post;
  }

  /**
   * Apply a definite summary. Caller-owned inputs update strongly. Callee-fresh
   * regions install strongly on first abstract application, then weakly join if
   * the bounded invocation context represents multiple concrete activations.
   */
  private applySummaryPostStore(
    store: Map<LocId, Abs>,
    summaryKeyValue: string,
    postStore: ReadonlyMap<LocId, Abs>,
  ): void {
    const inputs = this.summaryInputs.get(summaryKeyValue) ?? new Set<LocId>();
    for (const [loc, val] of postStore) {
      if (!store.has(loc)) {
        store.set(loc, cloneAbs(val));
      } else if (inputs.has(loc) && !this.weakLocs.has(loc)) {
        store.set(loc, cloneAbs(val));
      } else {
        // Reapplying a callee-fresh allocation in the same bounded context
        // proves that the location represents multiple concrete regions. All
        // later writes through closures capturing it must remain weak.
        if (!inputs.has(loc)) this.weakLocs.add(loc);
        store.set(loc, joinAbs(store.get(loc) ?? BOTTOM, val));
      }
    }
  }

  /**
   * May-apply postStore: join each post value with the pre-escape value
   * (opaque callee may or may not invoke the callback).
   */
  mayApplyPostStore(
    store: Map<LocId, Abs>,
    pre: Map<LocId, Abs>,
    postStore: ReadonlyMap<LocId, Abs>,
  ): boolean {
    let changed = false;
    for (const [loc, val] of postStore) {
      const before = pre.get(loc) ?? store.get(loc) ?? BOTTOM;
      const next = joinAbs(before, val);
      if (absKey(before) !== absKey(next)) changed = true;
      store.set(loc, next);
    }
    return changed;
  }

  requestSummary(
    fromKey: string | undefined,
    fn: Extract<Abs, { t: "fn" }>,
    args: readonly Abs[],
    store: Map<LocId, Abs>,
    callContext: readonly string[],
    seed: SummarySessionSeed = emptySummarySessionSeed(),
  ): FnSummary {
    const def = this.fns.get(fn.id);
    if (!def) return emptySummary();

    this.recordKnownArgs(fn.id, def, args);

    // Summary input projection: callable inputs plus every caller-owned location
    // carried by the full operational session.
    const { reachable, sessionLocs } = this.summaryReachableLocs(fn, args, store, seed.full);
    const capVals = new Map<LocId, Abs>();
    for (const loc of reachable) {
      capVals.set(loc, store.get(loc) ?? BOTTOM);
    }
    const key = composeStructuralKeys(
      "summary-with-session",
      [
        summaryKey(fn.id, callContext, args, capVals),
        seed.currentFactKey === undefined ? "0" : "1",
        seed.currentFactKey ?? "",
        sessionStructuralKey(seed.identity),
        seed.deferSessionReentry ? "1" : "0",
        seed.deferPrefixAtExit ? "1" : "0",
      ],
      "callable summary key",
    );
    const activationKey = this.activationContextKey(def.name, callContext);
    const inputLocs = new Set(
      [...reachable].filter(
        (loc) => sessionLocs.has(loc) || this.regionOwners.get(loc) !== activationKey,
      ),
    );
    if (!this.summaryInputs.has(key)) this.summaryInputs.set(key, inputLocs);

    if (this.summaries.size >= MAX_SUMMARY_KEYS && !this.summaries.has(key)) {
      throw budgetRefusal(`${def.name}: abstract summary key bound exceeded (${MAX_SUMMARY_KEYS})`);
    }

    const existingContext = this.summaryContexts.get(key);
    if (!existingContext) {
      // Copy the pre-call context only when installing it. Reusing an exact
      // summary key compares the live projection below without cloning it.
      const ctxStore = abstractStore();
      for (const loc of reachable) {
        ctxStore.set(loc, cloneAbs(store.get(loc) ?? BOTTOM));
      }
      this.summaryContexts.set(key, {
        fnId: fn.id,
        args: args.map(cloneAbs),
        store: ctxStore,
        caps: new Map(fn.caps),
        callContext: [...callContext],
        initialSession: cloneSession(seed.full),
        ...(seed.currentFactKey === undefined ? {} : { currentFactKey: seed.currentFactKey }),
        deferPrefixAtExit: seed.deferPrefixAtExit,
        deferSessionReentry: seed.deferSessionReentry,
      });
    } else if (
      existingContext.store.size !== reachable.size ||
      [...reachable].some(
        (loc) =>
          !existingContext.store.has(loc) ||
          absKey(existingContext.store.get(loc)!) !== absKey(store.get(loc) ?? BOTTOM),
      ) ||
      sessionStructuralKey(existingContext.initialSession) !== sessionStructuralKey(seed.full) ||
      existingContext.deferPrefixAtExit !== seed.deferPrefixAtExit ||
      existingContext.deferSessionReentry !== seed.deferSessionReentry
    ) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${def.name}: summary identity collided for distinct operational sessions`,
      );
    }

    if (!this.summaries.has(key)) {
      this.summaries.set(key, emptySummary());
    }

    if (fromKey) {
      let ds = this.deps.get(fromKey);
      if (!ds) {
        ds = new Set();
        this.deps.set(fromKey, ds);
      }
      ds.add(key);
      let rd = this.rdeps.get(key);
      if (!rd) {
        rd = new Set();
        this.rdeps.set(key, rd);
      }
      rd.add(fromKey);
    }

    if (this.inProgress.has(key)) {
      // Recursive read: return current provisional (bottom on first visit).
      const provisional = this.summaries.get(key) ?? emptySummary();
      // A recursive known call is still definite. Apply every post-state fact
      // discovered so far; the SCC worklist will re-run callers as it grows.
      return this.publishSummary(provisional, fn, store, key);
    }

    // A first escaped-fact application stays eager: the current consumer must
    // observe effects before any transient write. If that same retained fact
    // re-enters while its body is active, use the provisional summary and let
    // the central dependency worklist close the escaped-callback SCC.
    if (this.worklistDepth > 0) {
      if (seed.currentFactKey !== undefined && seed.deferRecursiveEscape) {
        if (!this.memoSummaries.has(key)) this.enqueueSummary(key);
        const current = this.summaries.get(key) ?? emptySummary();
        return this.publishSummary(current, fn, store, key);
      }
      const next = this.computeSummary(key);
      const prev = this.summaries.get(key) ?? emptySummary();
      const joined = joinSummaries(prev, next);
      this.summaries.set(key, joined);
      if (!summaryEqual(joined, prev)) {
        const dependents = this.rdeps.get(key);
        if (dependents) {
          for (const d of dependents) this.enqueueSummary(d);
        }
      }
      return this.publishSummary(joined, fn, store, key);
    }

    // Outermost driver drains the analyzer-central queue to quiescence. Nested
    // computations enqueue every grown dependent, including self-SCC edges.
    this.worklistDepth += 1;
    try {
      this.enqueueSummary(key);
      while (this.pendingSummaries.length > 0) {
        const k = this.pendingSummaries.pop()!;
        this.pendingSummarySet.delete(k);
        this.chargeSummaryIteration(def.name);
        const next = this.computeSummary(k);
        this.memoSummaries.add(k);
        const prev = this.summaries.get(k) ?? emptySummary();
        // Join with previous so SCC growth is monotone (never shrink).
        const joined = joinSummaries(prev, next);
        if (!summaryEqual(joined, prev)) {
          this.summaries.set(k, joined);
          const dependents = this.rdeps.get(k);
          if (dependents) {
            for (const d of dependents) this.enqueueSummary(d);
          }
        } else {
          this.summaries.set(k, joined);
        }
      }
    } finally {
      this.worklistDepth -= 1;
    }

    const summary = this.summaries.get(key) ?? emptySummary();
    return this.publishSummary(summary, fn, store, key);
  }

  /**
   * Request one opaque-retained callback summary. A first application is eager
   * so effects before a transient write are observed immediately. Re-entry of
   * a fact whose body is already being interpreted consumes its provisional
   * summary and lets the central worklist close the escaped-callback SCC.
   */
  requestEscapedSummary(
    fromKey: string | undefined,
    fn: Extract<Abs, { t: "fn" }>,
    args: readonly Abs[],
    store: Map<LocId, Abs>,
    callContext: readonly string[],
    seed: SummarySessionSeed,
  ): FnSummary {
    const currentFactKey = seed.currentFactKey;
    let activeFactDepth = 0;
    for (const depth of this.activeEscapedSummaryFacts.values()) {
      activeFactDepth += depth;
    }
    return this.requestSummary(fromKey, fn, args, store, callContext, {
      ...seed,
      deferRecursiveEscape:
        currentFactKey !== undefined &&
        ((this.activeEscapedSummaryFacts.get(currentFactKey) ?? 0) > 0 || activeFactDepth >= 2),
    });
  }

  /**
   * Apply a cached exact summary into `store` under use-site policy and
   * return the published view. The cache stays exact.
   */
  private publishSummary(
    exact: FnSummary,
    fn: FnAbs,
    store: Map<LocId, Abs>,
    key: string,
  ): FnSummary {
    const published = applyFnAuthorityTier(exact, fn, this.summaryContexts.get(key)?.store);
    this.applySummaryPostStore(store, key, published.postStore);
    return published;
  }

  /** Record one bounded, structurally deduplicated callable instantiation. */
  private recordKnownArgs(fnId: string, def: FnDef, args: readonly Abs[]): void {
    const argKey = argsKey(args);
    let keySet = this.knownArgsKeys.get(fnId);
    if (!keySet) {
      keySet = new Set();
      this.knownArgsKeys.set(fnId, keySet);
    }
    if (!keySet.has(argKey)) {
      if (keySet.size >= MAX_KNOWN_ARGS) {
        throw budgetRefusal(
          `${def.name}: known-args instantiation budget exceeded (${MAX_KNOWN_ARGS})`,
        );
      }
      keySet.add(argKey);
      const list = this.knownArgs.get(fnId) ?? [];
      list.push(args.map(cloneAbs));
      this.knownArgs.set(fnId, list);
    }
  }

  private enqueueSummary(key: string): void {
    if (this.pendingSummarySet.has(key)) return;
    this.pendingSummarySet.add(key);
    this.pendingSummaries.push(key);
  }

  // ---- accessors for FnWalk ----
  fnDef(name: string): FnDef | undefined {
    return this.fns.get(name);
  }
  isModuleMutable(name: string): boolean {
    return this.moduleMutableCells.has(name);
  }
  /**
   * The recorded edges between public identities. An edge through a private admitted node
   * (a callable held by a module-scope value) is replaced by an edge from each public caller
   * that reaches the node to each public callee the node reaches.
   */
  private publicCallEdges(): [string, string][] {
    const successors = new Map<string, string[]>();
    for (const edge of this.callEdges) {
      const [from, to] = edge.split("\x00") as [string, string];
      const list = successors.get(from);
      if (list === undefined) successors.set(from, [to]);
      else list.push(to);
    }
    const isPrivate = (identity: string): boolean => this.admittedCallableIds.has(identity);
    const edges = new Set<string>();
    for (const [from, direct] of successors) {
      if (isPrivate(from)) continue;
      const seen = new Set<string>();
      const pending = [...direct];
      for (let to = pending.pop(); to !== undefined; to = pending.pop()) {
        if (seen.has(to)) continue;
        seen.add(to);
        if (isPrivate(to)) pending.push(...(successors.get(to) ?? []));
        else if (to !== from) edges.add(`${from}\x00${to}`);
      }
    }
    return [...edges].sort().map((edge) => edge.split("\x00") as [string, string]);
  }
  addCallEdge(from: string, to: string): void {
    if (!from || !to) return;
    const publicIdentity = (identity: string): string | undefined => {
      const def = this.fns.get(identity);
      if (def?.public) return identity;
      // A class member's calls are its class declaration's.
      const className = def?.classCtor ?? def?.classMember?.className;
      if (className !== undefined) return className;
      if (!this.admittedCallableIds.has(identity)) return undefined;
      // A callable held by a module-scope value (`const api = { press: () => save() }`, a function
      // record's member included) has no authored subject of its own. It stays a private node
      // here and `publicCallEdges` charges its callees to each public caller that reaches it.
      if (def?.owner?.kind === "definition") {
        const owner = this.fns.get(def.owner.localName);
        if (owner === undefined) return identity;
        return owner.public ? def.owner.localName : undefined;
      }
      return def?.owner?.kind === "module-init" ? identity : undefined;
    };
    const publicFrom = publicIdentity(from);
    const publicTo = publicIdentity(to);
    if (publicFrom === undefined || publicTo === undefined || publicFrom === publicTo) return;
    this.callEdges.add(`${publicFrom}\x00${publicTo}`);
  }
  lookupBinding(name: string): BindingEffectDecl | undefined {
    // Declared record authority: own properties only (never inherited prototype keys).
    if (!Object.hasOwn(this.bindings, name)) return undefined;
    return this.bindings[name];
  }
  isPlainGlobal(name: string): boolean {
    return this.opts.plainGlobals?.has(name) === true;
  }
  /** A directly imported package binding by its module-scope local name. */
  lookupForeign(name: string): ForeignImport | undefined {
    return this.foreignByLocal.get(name);
  }
  /** A publisher-minted capability binding by its module-scope local name. */
  lookupCapabilityImport(name: string): CapabilityImport | undefined {
    return this.capabilityByLocal.get(name);
  }
  lookupTableImport(name: string): string | undefined {
    return this.tableByLocal.get(name);
  }
  tableImports(): readonly TableImport[] {
    return this.opts.tableImports ?? [];
  }
  lookupDrizzleOperator(name: string): DrizzleOperatorImport["operator"] | undefined {
    return this.drizzleOperatorByLocal.get(name);
  }
  drizzleOperatorImports(): readonly DrizzleOperatorImport[] {
    return [...this.drizzleOperatorByLocal].map(([local, operator]) => ({ local, operator }));
  }
  collectionOperationImports(): readonly CollectionOperationImport[] {
    return this.opts.collectionOperationImports ?? [];
  }
  lookupCollectionOperation(name: string): CollectionOperationImport | undefined {
    const matches = this.collectionOperationImports().filter((binding) => binding.local === name);
    return matches.length === 1 ? matches[0] : undefined;
  }
  /** The roster by name, reporting each lookup to `collectionRead`. */
  collectionsNamed(): CollectionsNamedV1 {
    const named = collectionsNamedV1(this.opts.collections ?? NO_COLLECTIONS);
    const read = this.opts.collectionRead;
    return read === undefined
      ? named
      : (name) => {
          read(name);
          return named(name);
        };
  }
  databaseImports(): readonly CapabilityImport[] {
    return [...this.capabilityByLocal]
      .filter(([, binding]) => binding.path.length === 1 && binding.path[0] === "db")
      .map(([, binding]) => binding);
  }
  grants(): readonly GrantDecl[] {
    return this.opts.grants ?? UNSTATED_GRANTS;
  }
  isModuleNonFn(name: string): boolean {
    return this.moduleNonFns.has(name);
  }
  /** Module-scope lexical binding: a public function, import local, or other top-level declaration. */
  isLexicallyBoundName(name: string): boolean {
    if (this.moduleImportLocals.has(name)) return true;
    if (this.lookupLinkedImport(name) !== undefined) return true;
    if (this.lookupCapabilityImport(name) !== undefined) return true;
    if (this.lookupTableImport(name) !== undefined) return true;
    if (this.lookupDrizzleOperator(name) !== undefined) return true;
    if (this.lookupCollectionOperation(name) !== undefined) return true;
    if (this.lookupForeign(name) !== undefined) return true;
    if (this.lookupBinding(name) !== undefined) return true;
    const root = this.moduleRoot;
    if (root === undefined) return false;
    const statementCount = Module.statementCount(root);
    for (let i = 0; i < statementCount; i++) {
      const stmt = Module.statement(root, i);
      if (
        (stmt.kind === "FuncDecl" || stmt.kind === "ComponentDecl") &&
        functionOrComponentName(stmt) === name
      ) {
        return true;
      }
      if (stmt.kind === "VarDecl" && bindingNames(VarDecl.target(stmt)).includes(name)) {
        return true;
      }
      if (ClassDecl.is(stmt) && ClassDecl.name(stmt) === name) return true;
    }
    return false;
  }
  /**
   * Any module-scope binding that `FnWalk.ident` consults before its global
   * fallbacks, so a free read of `name` would not reach the global.
   */
  bindsModuleName(name: string): boolean {
    return (
      this.isLexicallyBoundName(name) ||
      this.fns.get(name)?.public === true ||
      this.isModuleMutable(name) ||
      this.moduleLoc(name) !== undefined ||
      this.isModuleNonFn(name) ||
      this.projectFunctionByLocal.has(name)
    );
  }
  /** Whether data passed on must go to a callee proven to consume it ({@link AnalyzeOptions}). */
  provesDataConsumed(): boolean {
    return this.opts.provesDataConsumed === true;
  }
  /** What a module function may keep in module state ({@link storedParameters}). */
  storedParametersOf(name: string): StoredParametersV1 | undefined {
    if (this.opts.storedParameters !== undefined) return this.opts.storedParameters(name);
    if (this.moduleRoot === undefined) return undefined;
    this.storedParameterMap ??= storedParameters(this.moduleRoot);
    return this.storedParameterMap(name);
  }
  moduleLoc(name: string): LocId | undefined {
    return this.moduleLocs.get(name);
  }
  moduleStoreGet(loc: LocId): Abs | undefined {
    return this.moduleStore.get(loc);
  }

  /**
   * Module binding that holds the identified container, when one does.
   * Public definitions are instantiated independently from the module
   * environment, so a write into such a container is not visible to any
   * other definition's reads.
   */
  moduleContainerBinding(containerId: LocId): string | undefined {
    return this.moduleContainerBindings(new Set([containerId]))[0];
  }

  /** Module bindings, sorted, whose initial value reaches one of `containerIds`. */
  private moduleContainerBindings(containerIds: ReadonlySet<LocId>): string[] {
    const names: string[] = [];
    for (const [name, loc] of this.moduleLocs) {
      const reached = moduleValueContainerIds(this.moduleStore.get(loc));
      if ([...reached].some((id) => containerIds.has(id))) names.push(name);
    }
    return names.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  }

  /**
   * Whether writes into module-held containers must be discardable. The
   * final-expression callable module runs one live module environment and
   * keeps them; ordinary and linked analysis instantiate each public
   * definition from the initial module environment.
   */
  discardsModuleContainerWrites(): boolean {
    return !this.isCallableMode() || this.isLinkedAnalysis();
  }
  rejectsFreeCallRoots(): boolean {
    return this.strictFreeCalls && !this.runtimeFreeCalls;
  }
  recordReentrantOpaque(fnId: string): void {
    this.reentrantOpaqueFns.add(fnId);
  }
  isCallableMode(): boolean {
    return this.strictFreeCalls;
  }
  isOpenClientOwner(owner: LinkedEffectOwner | undefined): boolean {
    return (
      owner?.kind === "definition" &&
      this.ownerPolicies.get(owner.localName) === "compiled-client-open"
    );
  }
  isServerModuleOwner(owner: LinkedEffectOwner | undefined): boolean {
    return (
      owner?.kind === "definition" &&
      this.ownerPolicies.get(owner.localName) === "server-module-permissive"
    );
  }

  private admittedOccurrenceMismatch(detail: string): never {
    throw new EffectsRejectError(
      "KST_INLINE_HANDLER_ID_MISMATCH",
      `admitted callable occurrence: ${detail}`,
      {
        reason: "provenance-mismatch",
        diagnostic: {
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: { reason: "provenance-mismatch" },
          },
        },
      },
    );
  }

  /**
   * Bind authenticated canonical occurrence paths to complete callable bodies.
   * This is a static source walk: no initializer or callback is invoked here.
   */
  private registerAdmittedCallableOccurrences(root: NormNodeOf<"Module">): void {
    const admitted = this.opts.admittedCallableOccurrences;
    if (admitted === undefined) return;
    const entries = [...admitted.facts].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    for (const [suppliedKey, fact] of entries) {
      const occurrence = fact.occurrence;
      const expectedKey = canonicalClosureOccurrenceKey(occurrence);
      if (
        suppliedKey !== expectedKey ||
        occurrence.owner.modulePath !== admitted.modulePath ||
        occurrence.role !== "callable" ||
        fact.disposition !== "retained-compiled"
      ) {
        this.admittedOccurrenceMismatch("key, module, role, or disposition disagrees");
      }
      let owner: NormNode | undefined;
      for (let i = 0; i < Module.statementCount(root); i++) {
        const candidate = Module.statement(root, i);
        if (declarationLocalNames(candidate)[0] === occurrence.owner.localName) {
          owner = candidate;
          break;
        }
      }
      if (owner === undefined) {
        this.admittedOccurrenceMismatch(
          `owner ${JSON.stringify(occurrence.owner.localName)} is absent`,
        );
      }
      let callable = owner;
      for (const index of occurrence.occurrencePath) {
        // A child-index path: raw indexes of every child, type edges included.
        if (!Number.isSafeInteger(index) || index < 0 || index >= childCount(callable)) {
          this.admittedOccurrenceMismatch(`path ${occurrence.occurrencePath.join(".")} is absent`);
        }
        callable = childAt(callable, index);
      }
      if (
        callable.kind !== "Arrow" &&
        callable.kind !== "FunctionExpr" &&
        callable.kind !== "FuncDecl"
      ) {
        this.admittedOccurrenceMismatch(
          `path ${occurrence.occurrencePath.join(".")} is ${callable.kind}, not a retained callable`,
        );
      }
      if (this.opts.liftedHandlerNodes?.has(callable)) {
        this.admittedOccurrenceMismatch("one occurrence claims retained and projected placement");
      }
      const prior = this.admittedCallableIdByNode.get(callable);
      const identity = `#admitted:${expectedKey}`;
      if (prior !== undefined && prior !== identity) {
        this.admittedOccurrenceMismatch("one source node has competing canonical identities");
      }
      this.admittedCallableIdByNode.set(callable, identity);
      this.admittedCallableIds.add(identity);
      const paramNodes = callParams(FunctionLike.params(callable));
      this.registerLocalFn(
        callable,
        paramFirstNames(paramNodes),
        FunctionLike.body(callable),
        undefined,
        paramNodes,
        { kind: "definition", localName: occurrence.owner.localName },
      );
    }
  }

  /**
   * Register a nested Arrow/FuncDecl with a deterministic private identity.
   * Identity is stable per source node so abstract loop fixpoints converge.
   * Closures carry capture maps separately as Abs values — not mutated here.
   */
  registerLocalFn(
    node: NormNode,
    params: string[],
    body: NormNode,
    hint?: string,
    paramNodes?: readonly NormNode[],
    owner?: LinkedEffectOwner,
  ): string {
    const existing = this.localFnByNode.get(node);
    if (existing) return existing;
    const admittedId = this.admittedCallableIdByNode.get(node);
    if (admittedId !== undefined) {
      const def = {
        name: admittedId,
        params,
        paramNodes,
        body,
        lexicalThis: node.kind === "Arrow",
        ...selfNameField(node),
        ...functionFlavorFields(node),
        public: false as const,
        ...(owner === undefined ? {} : { owner }),
      };
      this.fns.set(admittedId, def);
      const root = this.chargeToRoot();
      if (root !== this) root.fns.set(admittedId, def);
      this.localFnByNode.set(node, admittedId);
      return admittedId;
    }
    // Projected `__h_` handler (occurrence-keyed): treat as module-level
    // supported fn (mirror collectTopLevel FuncDecl) so
    // assertTopLevelValueSupported accepts the embedded Arrow in a top-level
    // element descriptor. Membership is by the exact NF
    // node, so an identical-body *unprojected* Arrow is NOT laundered.
    if (this.opts.liftedHandlerNodes?.has(node)) {
      // fn id = the arrow's content-id. Byte-identical occurrences SHARE a
      // content-id (a `b3:` hash), so they register the same structurally-identical
      // FnDef — overwriting is safe (closure captures stay per `Abs.fn`).
      // Alpha-equivalent handlers (e.g. `item.n` / `row.n`) differ in raw
      // content-id, so distinct-body handlers get distinct ids. A canonical NF
      // arrow always carries a content-id. public:false — not a module entry;
      // presence in this.fns is enough for assertTopLevelValueSupported.
      const liftId =
        typeof (node as { id?: unknown }).id === "string"
          ? (node as { id: string }).id
          : this.sourceSite(node, "");
      if (liftId) {
        const def = {
          name: liftId,
          params,
          paramNodes,
          body,
          lexicalThis: node.kind === "Arrow",
          ...selfNameField(node),
          ...functionFlavorFields(node),
          public: false as const,
          ...(owner === undefined ? {} : { owner }),
        };
        this.fns.set(liftId, def);
        // Preflight fork registers locals only on the fork; mirror onto the
        // production analyzer so production assertTopLevelValueSupported sees it.
        const root = this.chargeToRoot();
        if (root !== this) root.fns.set(liftId, def);
        this.localFnByNode.set(node, liftId);
        return liftId;
      }
    }
    const sourceSite = this.sourceSite(node, "");
    if (!sourceSite) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        "callable analysis: local function lacks a deterministic source occurrence",
      );
    }
    const id = `#local:${sourceSite}${hint ? `:${hint}` : ""}`;
    this.fns.set(id, {
      name: id,
      params,
      paramNodes,
      body,
      lexicalThis: node.kind === "Arrow",
      ...selfNameField(node),
      ...functionFlavorFields(node),
      public: false,
      ...(owner === undefined ? {} : { owner }),
    });
    this.localFnByNode.set(node, id);
    return id;
  }

  registerBoundFn(node: NormNode, target: FnAbs, leadingCount: number): string {
    const original = this.fns.get(target.id)!;
    const id = `#bound:${JSON.stringify([this.sourceSite(node, "bind"), target.id, leadingCount])}`;
    if (!this.fns.has(id))
      this.fns.set(id, {
        name: id,
        params: original.params.slice(leadingCount),
        body: node,
        lexicalThis: true,
        bound: true,
        public: false,
        ...(original.owner === undefined ? {} : { owner: original.owner }),
      });
    return id;
  }

  /**
   * Escape of a parameterized module function: union of known instantiations.
   * Generic opaque invocations retain unknown-arg; code the analysis cannot
   * read supplies unmodelled data ("foreign-data"); open-client element
   * callbacks receive recursively readable/callable browser data. Known
   * instantiations remain joined beside either seed so capability and setter
   * facts cannot disappear. Imported capability roots are module-scope, not
   * parameter-seeded.
   */
  escapeArgsFor(fnId: string, invocation: EscapeInvocation = "opaque"): Abs[] {
    const def = this.fns.get(fnId);
    if (!def) return [];
    // Native Promise handlers have a fixed actual tuple, including rest and
    // missing-parameter defaults. Other calls retain their own summary keys.
    if (invocation === "promise-value") return [UNKNOWN];
    if (invocation === "promise-finally") return [];
    if (invocation === "foreign-data") return def.params.map(() => UNCHARGED);
    const known = this.knownArgs.get(fnId) ?? [];
    return def.params.map((_p, i) => {
      // Every opaque escape may be invoked later with an unknown argument,
      // even when earlier direct calls supplied known instantiations. The
      // Karst final-entry invocation is modeled separately by FnWalk so this
      // policy never leaks to a later escape of the same callable identity.
      let joined: Abs =
        i === 0 && invocation === "owned-draft"
          ? structAbs(new Map(), false, UNKNOWN, "owned-draft")
          : invocation === "owned-value"
            ? PLAIN
            : invocation === "open-client-data"
              ? openClientPropAbs()
              : UNKNOWN_ARG;
      for (const inst of known) {
        joined = joinAbs(joined, inst[i] ?? PLAIN);
      }
      return joined;
    });
  }

  /** Collect top-level decls (shared by analyze / analyzeCallable). */
  collectModule(root: NormNode): asserts root is NormNodeOf<"Module"> {
    if (root.kind !== "Module") throw new Error("effects: expected a Module root");
    this.moduleRoot = root;
    this.moduleImportLocals = moduleImportLocalsOf(root) ?? new Set();
    if (!this.sourcePathsIndexed) {
      const pending: Array<{
        node: NormNode;
        path: string;
        templateRoots: ReadonlySet<string>;
      }> = [{ node: root, path: "root", templateRoots: new Set() }];
      while (pending.length > 0) {
        const { node, path, templateRoots } = pending.pop()!;
        this.chargeInterpretStep("callable module source index", node.kind);
        this.sourcePathByNode.set(node, path);
        if (node.kind === "PropRead" && templateRoots.has(PropRead.root(node))) {
          this.templatePropReads.add(node);
        }
        const inheritedRoots =
          InlineServerCallableDecl.is(node) || InlineServerFunction.is(node)
            ? new Set<string>()
            : templateRoots;
        for (let i = childCount(node) - 1; i >= 0; i--) {
          if (!isRuntimeChild(node, i)) continue;
          const child = childAt(node, i);
          let childRoots = inheritedRoots;
          // Only the authenticated platform For contract owns its callback
          // arguments. An ordinary component's function child remains an
          // opaque callback and therefore keeps normal parameter provenance.
          if (isPlatformForElement(node) && child.kind === "Arrow") {
            const grownRoots = new Set(inheritedRoots);
            for (const name of paramListBindingNames(Arrow.params(child))) grownRoots.add(name);
            childRoots = grownRoots;
          }
          pending.push({ node: child, path: `${path}.${i}`, templateRoots: childRoots });
        }
      }
      this.sourcePathsIndexed = true;
    }
    this.registerAdmittedCallableOccurrences(root);
    for (let i = 0; i < Module.statementCount(root); i++)
      this.collectTopLevel(Module.statement(root, i));
    this.refuseRedeclaredPrivateNames();
  }

  /**
   * The class model keys a private member `#name` over the class chain, so a subclass's `#m`
   * would hide its base's, which the engine keeps apart. A class redeclaring a private name its
   * authored base chain declares refuses instead of keying each private name by its class.
   */
  private refuseRedeclaredPrivateNames(): void {
    for (const info of this.classes.values()) {
      if (info.privateNames.size === 0) continue;
      for (const base of this.classChain(info.name).slice(1)) {
        const shared = [...info.privateNames].find((key) => base.privateNames.has(key));
        if (shared !== undefined)
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `class '${info.name}' redeclares ${shared}, which its base class '${base.name}' declares; rename one of them`,
          );
      }
    }
  }

  /**
   * Resolve a final inline function value or Ident naming a top-level
   * callable; analyze under a private collision-free key, public name separate.
   */
  analyzeFinalCallable(root: NormNode, entryName: string): Signature {
    this.collectModule(root);
    this.evaluateModuleEnv(root);

    // evaluateModuleEnv deliberately skips the final callable ExprStmt.
    // Resolve the entry and instantiate it once with live module store/captures.
    const entry = resolveFinalCallable(root, this.fns, entryName);

    let fnAbs: Abs;
    let entryResolutionEffects: EffectEdge[] = [];
    if (entry.analysisName.startsWith("#callable:")) {
      // Inline final function value: register as private, capture full module locs.
      if (!this.fns.has(entry.analysisName)) {
        this.fns.set(entry.analysisName, {
          name: entryName, // diagnostics use public name
          params: entry.params,
          body: entry.body,
          ...(entry.selfName === undefined ? {} : { selfName: entry.selfName }),
          public: false,
          owner: { kind: "definition", localName: entryName },
        });
      }
      fnAbs = {
        t: "fn",
        id: entry.analysisName,
        caps: this.capturesFor(entry.analysisName, this.moduleLocs),
      };
    } else {
      // Evaluate the final Ident exactly once at entry resolution. This uses
      // the live cell value (including reassignment) and records module-state reads of
      // module-level lets without treating the expression as module init.
      // resolveFinalCallable checked that the last statement is an ExprStmt.
      const last = Module.statement(
        root,
        Module.statementCount(root) - 1,
      ) as NormNodeOf<"ExprStmt">;
      const resolutionWalk = this.moduleWalk("#entry-resolve");
      fnAbs = resolutionWalk.evalExpr(ExprStmt.expression(last));
      entryResolutionEffects = resolutionWalk.drainEffects();
    }

    const entryAlts = flattenAlts(fnAbs);
    if (entryAlts.length === 0 || entryAlts.some((a) => a.t !== "fn")) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${entryName}: final expression does not resolve exclusively to analyzable callables`,
      );
    }

    // Karst invokes the persistent entry with an ordinary payload. Returned,
    // nested, and opaque escapes remain ordinary escapes even when they resolve
    // to the same callable identity.
    const walk = this.moduleWalk("#entry");
    walk.escapeEntryValue(fnAbs);
    const effects = mergeEffectLists(
      mergeEffectLists(this.moduleInitEffects, entryResolutionEffects),
      walk.drainEffects(),
    );
    return { name: entryName, effects };
  }
}

/** Private analysis key — not a legal JS Ident, so it never collides with source names. */
function callableAnalysisKey(publicName: string): string {
  return `#callable:${publicName}`;
}

/**
 * Final-expression resolution for callable modules.
 * Accepts only: (1) inline final Arrow/FunctionExpr, (2) final Ident naming a
 * top-level callable value.
 * Returns an analysisName distinct from options.name so synthetic registration never
 * overwrites a real module function or ambient-looking Ident.
 */
function resolveFinalCallable(
  root: NormNode,
  fns: Map<string, FnDef>,
  entryName: string,
): { analysisName: string; params: string[]; body: NormNode; selfName?: string } {
  if (root.kind !== "Module" || Module.statementCount(root) === 0) {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      "callable module: missing final expression",
    );
  }
  const last = Module.statement(root, Module.statementCount(root) - 1);
  if (last.kind !== "ExprStmt") {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      "callable module: final statement is not an expression",
    );
  }
  const expr = ExprStmt.expression(last);
  if (isFunctionValueExpression(expr)) {
    assertKnownFunctionValueFlavor(expr, "callable module final expression");
    return {
      analysisName: callableAnalysisKey(entryName),
      params: paramFirstNames(callParams(FunctionLike.params(expr))),
      body: FunctionLike.body(expr),
      ...selfNameField(expr),
      ...functionFlavorFields(expr),
    };
  }
  if (expr.kind === "Ident") {
    const named = Ident.name(expr);
    const def = fns.get(named);
    if (!def) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `callable module: final identifier '${named}' does not name a top-level callable`,
      );
    }
    // Keep the original module function name so recursion/helpers stay intact.
    return { analysisName: def.name, params: def.params, body: def.body };
  }
  throw new EffectsRejectError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    "callable module: final expression is not an inline function value or named top-level callable",
  );
}

// ---------------------------------------------------------------------------
// FnWalk — one function-body abstract interpretation
// ---------------------------------------------------------------------------

/** Walk state snapshot (scopes + store + declared). Effects accumulate globally (may-paths). */
interface WalkState {
  readonly scopes: Map<string, LocId>[];
  readonly store: Map<LocId, Abs>;
  readonly declared: ReadonlySet<LocId>;
  readonly session: EscapeSession;
}

/** One evaluation of a callee expression, including its final JS reference. */
interface EvaluatedCallee {
  readonly value: Abs;
  readonly receiverAbs: Abs | null;
  readonly memberKey: string | null;
}

/**
 * Statement completion lanes. Absence is control-flow bottom (not plain).
 * Blocks feed only the normal lane to later statements and accumulate abrupt lanes.
 */
interface Completion {
  readonly normal?: WalkState;
  readonly returned?: { readonly state: WalkState; readonly value: Abs };
  readonly broken?: WalkState;
  readonly continued?: WalkState;
  /** An interpreted exception (a throw). Try consumes this; it is not a return. */
  readonly thrown?: { readonly state: WalkState; readonly value: Abs };
}

/** One function-body walk: location scopes + store + effect accumulator. */
class FnWalk {
  /** Lexical environment stack (innermost last): name → LocId. */
  private readonly scopes: Map<string, LocId>[] = [];
  /** `const` bindings of an owned draft's part (`const q = d.quotes[s]`), by binding location. */
  private readonly draftAliases = new Map<
    LocId,
    { readonly root: string; readonly rootLoc: LocId; readonly path: readonly OwnedDraftKey[] }
  >();
  /** Abstract store for this activation (shared cells with caller for captures). */
  private store: Map<LocId, Abs>;
  /** kind|subject → tier (strongest wins on dedupe). */
  private readonly acc = new Map<string, Tier>();
  /** Direct simple effects only; callee merges never write this accumulator. */
  private readonly directAcc = new Map<string, Tier>();
  /** Joined return abstract value. */
  private returns: Abs = BOTTOM;
  /** Caller-owned input locations at entry (caps + arg-reachable). */
  private readonly inputLocs: ReadonlySet<LocId>;
  /** Last expression value (for module-stmt observe). */
  lastValue: Abs | undefined;
  /**
   * Thrown Abs accumulated while evaluating the current expression. `call()`
   * joins each callee summary's thrown lane here; the containing statement
   * lifts it into a completion. Not part of WalkState — restore must not
   * drop a throw that already executed on this path.
   */
  private exprThrown: Abs = BOTTOM;
  /** Context key for location allocation (summary key or module). */
  private readonly locContext: string;
  /**
   * Locations whose declarator has executed. Pre-allocated block cells start
   * undeclared (TDZ); assignment before declaration rejects. Params/captures
   * are declared at entry.
   */
  private readonly declared = new Set<LocId>();
  /**
   * Path-local EscapeSession (escaped facts + discard obligations). Part of
   * WalkState so exclusive branches stay path-local; module walks seed from
   * Analyzer.moduleSession. Nested helper escapes arrive via summary import.
   */
  private session: EscapeSession = emptySession();
  /** May-state at opaque scheduling points delegated to the caller's worklist. */
  private reentryStore: Map<LocId, Abs> = abstractStore();
  /** Nested escapeAbs depth — suppress outer reclose while the fixpoint runs. */
  private escapeDepth = 0;
  /** Containers a retained callback returned to an opaque holder in this fixpoint round. */
  private foreignHeldReturns: Set<string> | undefined;
  /** Ordinary module preflight observed an exact same-scope TDZ placeholder. */
  private inertOrdinaryModuleTdzUsed = false;
  /** Scope depth below a class construction's parameter frames. */
  private classFieldScopeDepth = 0;

  constructor(
    private readonly host: Analyzer,
    private readonly def: FnDef,
    private readonly entryArgs: readonly Abs[],
    outerStore: Map<LocId, Abs>,
    caps: ReadonlyMap<string, LocId>,
    /** When true, this is a module-init walk (no param frame; uses module locs). */
    private readonly moduleLevel: boolean,
    private readonly summaryKey?: string,
    private readonly callContext: readonly string[] = [],
    initialSession?: EscapeSession,
    private readonly deferPrefixAtExit = false,
    private readonly deferSessionReentry = false,
    callableId?: string,
  ) {
    const args = this.entryArgs;
    this.store = outerStore;
    this.session = initialSession ? cloneSession(initialSession) : emptySession();
    this.locContext = host.activationContextKey(def.name, callContext);
    // Seed capture names into an outer frame so free lookups hit shared cells.
    if (caps.size > 0) {
      this.scopes.push(new Map(caps));
      for (const loc of caps.values()) this.declared.add(loc);
    }
    if (!moduleLevel && functionUsesThis(def) && !caps.has(THIS_BINDING)) {
      const loc = host.allocRegionLoc(this.locContext, "receiver", THIS_BINDING);
      // A construction without a bound receiver (`new C()`, or code the
      // analysis cannot read constructing an escaped class) allocates one.
      this.store.set(
        loc,
        def.classCtor !== undefined
          ? this.freshClassReceiver(def.classCtor)
          : def.lexicalThis
            ? UNDEF
            : UNKNOWN_ARG,
      );
      this.scopes.push(new Map([[THIS_BINDING, loc]]));
      this.declared.add(loc);
    }
    // Field initializers see the module and `this`, never constructor parameters.
    this.classFieldScopeDepth = this.scopes.length;
    if (!moduleLevel && def.selfName !== undefined) {
      if (callableId === undefined) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${def.name}: named FunctionExpr lacks a callable identity`,
        );
      }
      const selfFrame = new Map<string, LocId>();
      const selfLoc = host.allocRegionLoc(
        this.locContext,
        `function-self:${def.name}`,
        def.selfName,
      );
      host.bindScope(selfFrame, def.selfName, selfLoc, def.name);
      this.store.set(selfLoc, { t: "fn", id: callableId, caps: new Map(caps) });
      this.declared.add(selfLoc);
      this.scopes.push(selfFrame);
    }
    // Input locations: captures/args plus caller-owned cells carried by the
    // operational session. These must remain strong summary inputs even when
    // their allocation context happens to match this bounded activation. Collected before the
    // defaults run: what they bind or allocate belongs to this activation.
    const seeds: Array<LocId | Abs> = [...caps.values(), ...args];
    const inputLocs = host.collectReachableLocs(seeds, this.store);
    for (const loc of host.collectSessionReachableLocs(this.session)) {
      inputLocs.add(loc);
      if (inputLocs.size > MAX_REACHABLE_LOCS) {
        throw budgetRefusal(
          `${def.name}: summary input location budget exceeded (${MAX_REACHABLE_LOCS})`,
        );
      }
    }
    if (!moduleLevel) {
      const params = new Map<string, LocId>();
      const nodes = def.paramNodes;
      if (nodes && nodes.length > 0) {
        for (const p of nodes) {
          for (const name of paramBoundNames(p)) {
            const loc = host.allocRegionLoc(this.locContext, `param:${def.name}`, name);
            host.bindScope(params, name, loc, def.name);
            // A default can read a parameter bound after it, which JS refuses at run time.
            this.store.set(loc, TDZ);
            this.declared.add(loc);
          }
        }
        this.scopes.push(params);
        const boundArg = (defExpr: NormNode | undefined, i: number): Abs => {
          const arg = args[i];
          if (defExpr === undefined || (arg !== undefined && absCertainlyDefined(arg))) {
            return arg ?? UNDEF;
          }
          return bindParamDefault(arg, this.evalDefault(defExpr, arg));
        };
        nodes.forEach((p, i) => {
          if (Param.is(p)) {
            // A call in the default replaces `this.store`, so read it only after the default ran.
            // The write also reaches the session alternatives a default's escape checkpointed.
            const bound = boundArg(Param.default(p), i);
            this.envSet(Param.name(p), bound);
            return;
          }
          if (!PatternParam.is(p)) unsupportedParam(p);
          const pattern = PatternParam.pattern(p);
          if (pattern.kind === "RestElement") {
            this.bindPattern(pattern, absArgRest(args, i));
            return;
          }
          this.bindPattern(pattern, boundArg(PatternParam.default(p), i));
        });
      } else {
        def.params.forEach((p, i) => {
          const loc = host.allocRegionLoc(this.locContext, `param:${def.name}`, p);
          host.bindScope(params, p, loc, def.name);
          this.store.set(loc, args[i] ?? UNDEF);
          this.declared.add(loc);
        });
        this.scopes.push(params);
      }
    } else if (caps.size === 0) {
      this.scopes.push(new Map());
    }
    // Module locations are declared once their init runs; treat module caps as declared.
    if (moduleLevel) {
      for (const loc of caps.values()) this.declared.add(loc);
    }

    this.inputLocs = inputLocs;
  }

  private stableLoc(node: NormNode, name: string, tag: string): LocId {
    const siteKey = this.host.sourceSite(node, tag);
    return this.host.allocRegionLoc(this.locContext, siteKey, name);
  }

  runSummary(): FnSummary {
    // Param defaults may call; collect that thrown before walking the body.
    let thrown: Abs = this.takeExprThrown();
    const classInfo =
      this.def.classCtor === undefined ? undefined : this.host.classInfo(this.def.classCtor);
    // A constructor's `return` of an object replaces the receiver.
    let explicitReturn: Abs = BOTTOM;
    if (classInfo !== undefined) {
      // A base class initializes its fields before its body; a derived one
      // after `super()` returns, and without a constructor it forwards its
      // arguments to `super(...)`.
      if (classInfo.heritage === undefined) this.initClassFields(classInfo);
      else if (this.def.body.kind === "Missing") {
        this.superCall(classInfo.node, classInfo, {
          args: [...this.entryArgs],
          unknownArity: false,
          residual: BOTTOM,
        });
      }
      thrown = joinAbs(thrown, this.takeExprThrown());
    }
    if (this.def.bound) {
      const leading = spliceCompleteArrayAbs(this.envGet(BOUND_ARGS_BINDING)!);
      if (leading === null)
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: malformed bound arguments`,
        );
      this.returns = this.callEvaluated(
        this.def.body,
        this.def.body,
        this.envGet(BOUND_TARGET_BINDING)!,
        [],
        this.envGet(THIS_BINDING) ?? UNDEF,
        null,
        { args: [...leading, ...this.entryArgs], unknownArity: false, residual: BOTTOM },
      );
      thrown = joinAbs(thrown, this.takeExprThrown());
    } else if (this.def.body.kind === "Block") {
      const body = this.def.body;
      const c = this.withBlockC(body, () => this.stmtsC(body));
      this.returns = BOTTOM;
      let exitState: WalkState | null = null;
      if (c.returned) {
        this.returns = joinAbs(this.returns, c.returned.value);
        explicitReturn = c.returned.value;
        exitState = c.returned.state;
      }
      if (c.normal) {
        // Reachable normal fallthrough is JS undefined.
        this.returns = joinAbs(this.returns, UNDEF);
        exitState = exitState ? this.joinWalkState(exitState, c.normal) : c.normal;
      }
      // Thrown is not a return. Recording it on the summary lets Call join
      // the lane; joining it into `returns` would reopen the laundering hole
      // (`function g() { throw ctx; }` would look like it returns a capability).
      if (c.thrown) thrown = joinAbs(thrown, c.thrown.value);
      // Join return and normal lanes with their corresponding stores AND sessions.
      if (exitState) this.restoreState(exitState);
      // broken/continued should not escape a function body
    } else if (this.def.body.kind !== "Missing") {
      // expression-bodied arrow: the value is returned; a callee throw is not.
      this.returns = this.expr(this.def.body);
      thrown = joinAbs(thrown, this.takeExprThrown());
    }
    if (classInfo !== undefined) {
      // `new` yields the receiver, or an object the constructor returns. A
      // returned value that is not definitely `undefined` may be that object.
      this.returns = joinAbs(
        this.envGet(THIS_BINDING) ?? BOTTOM,
        ...flattenAlts(explicitReturn).filter((atom) => atom.t !== "undef"),
      );
    }
    // An async body's throw rejects its Promise. The analysis keeps no
    // rejection with the Promise value, and any handler or `await` may observe
    // it later, so the authority escapes at the throw, whatever invoked the body.
    if (this.def.async && isAuthorityThrow(thrown)) this.escapeAbs(thrown, "opaque");
    // A caller or the host may convert a thrown cell's value.
    this.rejectModuleCellCode(thrown);
    // A generator's return value reaches its consumer through `next()`, which
    // this analysis does not connect to the body: it escapes at the return.
    if (this.def.generator) {
      const returned = flattenAlts(this.returns).filter(
        (atom) => atom.t !== "unknown-arg" && absCarriesAuthority(atom),
      );
      if (returned.length > 0) this.escapeAbs(joinAbs(...returned), "opaque");
    }
    if (this.returns.t === "bottom") this.returns = PLAIN;
    // Unseeded/public summaries close normally. A seeded summary defers its
    // inherited prefix (and any exit-only additions) to its explicit consumer:
    // known callers apply post-state then absorb+reclose; escaped consumers
    // import/enqueue facts, may-apply post-state, and finish the same fixpoint.
    if (!this.deferPrefixAtExit) this.recloseAndReprobe();
    const postStore = this.host.projectPostStore(
      this.store,
      this.inputLocs,
      joinAbs(this.returns, thrown),
      this.session,
    );
    const firstParam = this.def.paramNodes?.[0];
    const firstParamNames =
      firstParam === undefined ? this.def.params.slice(0, 1) : paramBoundNames(firstParam);
    const firstParamLoc =
      firstParamNames.length === 1 ? this.envLoc(firstParamNames[0]!) : undefined;
    // Reentry is consumed by the caller's retained-session worklist, so only
    // caller-owned cells belong in this returned delta. Keep full checkpoints
    // while walking: the local session and postStore still need fresh cells at
    // their actual escape points. Returning an earlier local TDZ checkpoint
    // would otherwise poison the same cell after its declarator initialized.
    const reentryStore = new Map<LocId, Abs>();
    for (const loc of this.inputLocs) {
      const value = this.reentryStore.get(loc);
      if (value !== undefined) reentryStore.set(loc, cloneAbs(value));
    }
    return {
      effects: this.drainEffects(),
      directEffects: this.drainDirectEffects(),
      returns: this.returns,
      thrown,
      postStore,
      firstParamValue:
        firstParamLoc === undefined ? BOTTOM : (this.store.get(firstParamLoc) ?? BOTTOM),
      reentryStore,
      session: cloneSession(this.session),
    };
  }

  /** Public expr evaluation for module-init. */
  evalExpr(n: NormNode): Abs {
    const v = this.expr(n);
    this.lastValue = v;
    return v;
  }

  /** Execute one supported module-init statement through the statement walker. */
  evalStatement(n: NormNode): void {
    const completion = this.stmtC(n);
    if (completion.normal !== undefined) {
      this.restoreState(completion.normal);
      return;
    }
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `module initialization: '${n.kind}' has no analyzable normal completion`,
    );
  }

  usedInertOrdinaryModuleTdz(): boolean {
    return this.inertOrdinaryModuleTdzUsed;
  }

  applyStoreTo(target: Map<LocId, Abs>): void {
    for (const [k, v] of this.store) target.set(k, cloneAbs(v));
  }

  observeValue(a: Abs): void {
    this.observe(a);
  }

  escapeValue(a: Abs): void {
    this.escapeAbs(a);
  }

  /** Hand a module value to code this analysis cannot read, which passes it unmodelled data. */
  escapeHeldValue(a: Abs): void {
    this.escapeAbs(a, "foreign-data");
  }

  /** Close a persistent Karst entry under repeated plain-payload invocation. */
  escapeEntryValue(a: Abs): void {
    this.escapeAbs(a, "entry");
  }

  /** Export a clone of the walk EscapeSession (module commit). */
  exportSession(): EscapeSession {
    return cloneSession(this.session);
  }

  /** Compose a later work item's session with this sequential walk state. */
  composeSession(later: EscapeSession): void {
    this.session = composeSessions(this.session, later, this.def.name);
  }

  /** Reclose escapes and re-probe discard obligations against the live store. */
  recloseAndReprobe(): void {
    if (this.deferSessionReentry) this.recordReentryCheckpoint();
    // `this.session` contains only facts created by this local summary when
    // reentry is deferred. They must still run before the continuation; only
    // the inherited caller session is delegated to the outer worklist.
    this.recloseEscapes();
    this.reprobeDiscards();
  }

  /**
   * Join one opaque scheduling point into this summary's local delta. The
   * caller applies it to its retained-session worklist after this body returns;
   * storing the may-join is sufficient because the consumer already joins
   * callback post-state into one correlated alternative.
   */
  private recordReentryCheckpoint(store: ReadonlyMap<LocId, Abs> = this.store): void {
    this.reentryStore = joinStores(this.reentryStore, new Map(store));
  }

  /** Apply a callee's scheduling delta here, or propagate it to our caller. */
  private applyOrDeferReentry(store: ReadonlyMap<LocId, Abs>): void {
    if (store.size === 0) return;
    if (this.deferSessionReentry) {
      this.recordReentryCheckpoint(store);
      if (sessionIsEmpty(this.session)) return;
    }
    for (const [loc, value] of store) {
      const joined = joinAbs(this.store.get(loc) ?? BOTTOM, value);
      this.store.set(loc, joined);
      this.propagateSequentialWrite(loc, joined);
    }
    this.recloseAndReprobe();
  }

  /**
   * Probe-isolated discard of a value into an ordinary module-state channel.
   * On success, retain a DiscardObligation in the path-local session.
   */
  registerDiscardObligation(value: Abs, cellName: string): void {
    this.assertModuleCellValueDiscardable(value, cellName);
  }

  /**
   * Install a discard obligation after an isolated preflight already proved the
   * value is authority-free. Does not re-probe.
   */
  registerDiscardObligationTrusted(value: Abs, cellName: string): void {
    const captureKey = this.captureStateKey(value, this.store);
    this.addDiscardToSession(value, cellName, captureKey);
  }

  /** Drain accumulated effects. */
  drainEffects(): EffectEdge[] {
    const out: EffectEdge[] = [];
    for (const [key, tier] of this.acc) {
      const sep = key.indexOf("|");
      out.push({ kind: key.slice(0, sep) as EffectKind, subject: key.slice(sep + 1), tier });
    }
    out.sort((a, b) => {
      const ra = renderEffect(a);
      const rb = renderEffect(b);
      return ra < rb ? -1 : ra > rb ? 1 : 0;
    });
    this.acc.clear();
    return out;
  }

  /** Drain effects emitted by this owner itself, excluding merged callees. */
  drainDirectEffects(): EffectEdge[] {
    const out: EffectEdge[] = [];
    for (const [key, tier] of this.directAcc) {
      const sep = key.indexOf("|");
      out.push({
        kind: key.slice(0, sep) as EffectKind,
        subject: key.slice(sep + 1),
        tier,
      });
    }
    out.sort((left, right) =>
      renderEffect(left) < renderEffect(right)
        ? -1
        : renderEffect(left) > renderEffect(right)
          ? 1
          : 0,
    );
    this.directAcc.clear();
    return out;
  }

  /** Snapshot name→loc for all visible bindings (closure capture of locations). */
  private snapshotCaps(): Map<string, LocId> {
    const cap = new Map<string, LocId>();
    for (const frame of this.scopes) {
      for (const [k, loc] of frame) this.host.bindScope(cap, k, loc, this.def.name);
    }
    return cap;
  }

  private snapshotFunctionCaps(node: NormNode, id: string): Map<string, LocId> {
    const caps = this.snapshotCaps();
    caps.delete(BOUND_TARGET_BINDING);
    caps.delete(BOUND_ARGS_BINDING);
    if (node.kind !== "Arrow") caps.delete(THIS_BINDING);
    return this.host.capturesFor(id, caps);
  }

  private joinWalkState(a: WalkState, b: WalkState): WalkState {
    if (a.scopes.length !== b.scopes.length) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        "callable analysis: environment depth mismatch on control-flow join",
      );
    }
    const store = joinStores(a.store, b.store);
    const scopes: Map<string, LocId>[] = [];
    for (let i = 0; i < a.scopes.length; i++) {
      const fa = a.scopes[i]!;
      const fb = b.scopes[i]!;
      const frame = new Map(fa);
      for (const [n, loc] of fb) {
        if (!frame.has(n)) frame.set(n, loc);
      }
      scopes.push(frame);
    }
    const declared = new Set<LocId>([...a.declared, ...b.declared]);
    const aEmpty = sessionIsEmpty(a.session);
    const bEmpty = sessionIsEmpty(b.session);
    let session: EscapeSession;
    if (aEmpty && bEmpty) {
      session = emptySession();
    } else if (aEmpty) {
      // Retain the feasible factless path so a later common-suffix escape is
      // evaluated against this side's own pre-join store.
      session = joinSessions(
        { alts: [{ store: cloneStore(a.store), escaped: new Map(), discards: new Map() }] },
        b.session,
        this.def.name,
      );
    } else if (bEmpty) {
      session = joinSessions(
        a.session,
        { alts: [{ store: cloneStore(b.store), escaped: new Map(), discards: new Map() }] },
        this.def.name,
      );
    } else {
      // Both sides already carry exact path alternatives; preserve their union.
      session = joinSessions(a.session, b.session, this.def.name);
    }
    return { scopes, store, declared, session };
  }

  /** Structural key of locations reachable from a value through `store`. */
  private captureStateKey(value: Abs, store: Map<LocId, Abs>): string {
    const locs = this.host.collectReachableLocs([value], store);
    const budget: AbsBudget = { nodes: 0 };
    const entries = [...locs]
      .sort()
      .map((loc) => [loc, absCanonical(store.get(loc) ?? BOTTOM, 0, budget)] as const);
    return checkedStructuralKey(["capstate", entries], "discard capture state key");
  }

  private takeExprThrown(): Abs {
    const thrown = this.exprThrown;
    this.exprThrown = BOTTOM;
    return thrown;
  }

  /** Lift an expression-eval thrown Abs onto a statement completion (may-throw). */
  private withExprThrown(c: Completion, thrown: Abs, state?: WalkState): Completion {
    if (thrown.t === "bottom") return c;
    return this.joinCompletion(c, {
      thrown: { state: state ?? this.cloneState(), value: thrown },
    });
  }

  private joinCompletion(a: Completion, b: Completion): Completion {
    const joinOpt = (x?: WalkState, y?: WalkState): WalkState | undefined => {
      if (!x) return y;
      if (!y) return x;
      return this.joinWalkState(x, y);
    };
    const joinRet = (
      x?: { state: WalkState; value: Abs },
      y?: { state: WalkState; value: Abs },
    ): { state: WalkState; value: Abs } | undefined => {
      if (!x) return y;
      if (!y) return x;
      return { state: this.joinWalkState(x.state, y.state), value: joinAbs(x.value, y.value) };
    };
    return {
      normal: joinOpt(a.normal, b.normal),
      returned: joinRet(a.returned, b.returned),
      broken: joinOpt(a.broken, b.broken),
      continued: joinOpt(a.continued, b.continued),
      thrown: joinRet(a.thrown, b.thrown),
    };
  }

  /** Join every present completion lane, falling back to `fallback` if none. */
  private joinIncomingStates(c: Completion, fallback: WalkState): WalkState {
    const parts: WalkState[] = [];
    if (c.normal) parts.push(c.normal);
    if (c.returned) parts.push(c.returned.state);
    if (c.broken) parts.push(c.broken);
    if (c.continued) parts.push(c.continued);
    if (c.thrown) parts.push(c.thrown.state);
    if (parts.length === 0) return fallback;
    let acc = parts[0]!;
    for (let i = 1; i < parts.length; i++) acc = this.joinWalkState(acc, parts[i]!);
    return acc;
  }

  /** Strip the innermost scope frame from a walk state (after block exit). */
  private stripOneFrame(st: WalkState): WalkState {
    return {
      scopes: st.scopes.slice(0, -1),
      store: st.store,
      declared: st.declared,
      session: st.session,
    };
  }

  private stripCompletionFrame(c: Completion): Completion {
    const strip = (st?: WalkState): WalkState | undefined =>
      st ? this.stripOneFrame(st) : undefined;
    return {
      normal: strip(c.normal),
      returned: c.returned
        ? { state: this.stripOneFrame(c.returned.state), value: c.returned.value }
        : undefined,
      broken: strip(c.broken),
      continued: strip(c.continued),
      thrown: c.thrown
        ? { state: this.stripOneFrame(c.thrown.state), value: c.thrown.value }
        : undefined,
    };
  }

  /**
   * Block setup with completion: hoist nested FuncDecl; VarDecl starts TDZ.
   * Location identities are stable per (context, block site, name).
   * Completion states are returned with the block frame stripped so callers
   * can join with outer states of equal depth.
   */
  private withBlockC(block: NormNodeOf<"Block">, body: () => Completion): Completion {
    const frame = new Map<string, LocId>();
    const count = Block.statementCount(block);
    for (let i = 0; i < count; i++) {
      const s = Block.statement(block, i);
      if (s.kind === "VarDecl") {
        for (const name of bindingNames(VarDecl.target(s))) {
          const loc = this.stableLoc(block, name, `blk:${name}`);
          this.host.bindScope(frame, name, loc, this.def.name);
          this.store.set(loc, TDZ);
        }
      } else if (s.kind === "FuncDecl") {
        const name = FuncDecl.name(s);
        const loc = this.stableLoc(block, name, `blkfn:${name}`);
        this.host.bindScope(frame, name, loc, this.def.name);
        this.store.set(loc, TDZ);
      } else {
        for (const name of declarationLocalNames(s)) {
          const loc = this.stableLoc(block, name, `blkdecl:${name}`);
          this.host.bindScope(frame, name, loc, this.def.name);
          this.store.set(loc, TDZ);
        }
      }
    }
    this.scopes.push(frame);
    try {
      for (let i = 0; i < count; i++) {
        const s = Block.statement(block, i);
        if (s.kind === "FuncDecl") {
          assertKnownFunctionDeclarationFlavor(s, this.def.name);
          const name = FuncDecl.name(s);
          const loc = frame.get(name)!;
          this.declared.add(loc);
          const paramNodes = callParams(FuncDecl.params(s));
          const id = this.host.registerLocalFn(
            s,
            paramFirstNames(paramNodes),
            FuncDecl.body(s),
            name,
            paramNodes,
            this.def.owner,
          );
          this.store.set(loc, { t: "fn", id, caps: this.snapshotFunctionCaps(s, id) });
        }
      }
      return this.stripCompletionFrame(body());
    } finally {
      this.scopes.pop();
    }
  }

  /**
   * Sequence of statements (a list, or a Block's statements read in place):
   * feed only normal lane forward; accumulate abrupt.
   */
  private stmtsC(stmts: StatementList): Completion {
    let acc: Completion = { normal: this.cloneState() };
    const count = statementListCount(stmts);
    for (let index = 0; index < count; index++) {
      if (!acc.normal) break; // no normal path continues
      const s = statementListAt(stmts, index);
      this.restoreState(acc.normal);
      const c = this.stmtC(s);
      acc = {
        normal: c.normal,
        returned: this.joinCompletion({ returned: acc.returned }, { returned: c.returned })
          .returned,
        broken: this.joinCompletion({ broken: acc.broken }, { broken: c.broken }).broken,
        continued: this.joinCompletion({ continued: acc.continued }, { continued: c.continued })
          .continued,
        thrown: this.joinCompletion({ thrown: acc.thrown }, { thrown: c.thrown }).thrown,
      };
    }
    return acc;
  }

  private envHas(name: string): boolean {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i]!.has(name)) return true;
    }
    return false;
  }

  private envLoc(name: string): LocId | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const frame = this.scopes[i]!;
      if (frame.has(name)) return frame.get(name);
    }
    return undefined;
  }

  /**
   * Records `name`, declared with `init` (`constant` when by `const`), as an alias of the owned draft
   * path `init` reads (`const q = d.quotes[s]`), so a write through it writes that path; forgets
   * any earlier alias at its location otherwise.
   */
  private noteDraftAlias(name: string, init: NormNode, constant: boolean): void {
    const loc = this.envLoc(name);
    if (loc === undefined) return;
    this.draftAliases.delete(loc);
    if (!constant) return;
    const path = this.ownedDraftPath(init);
    const rootLoc = path === null ? undefined : this.envLoc(path.root);
    if (path === null || rootLoc === undefined) return;
    if (!flattenAlts(this.store.get(rootLoc) ?? BOTTOM).some(isOwnedDraftStruct)) return;
    this.draftAliases.set(loc, { root: path.root, rootLoc, path: path.path });
  }

  /** `ownedDraftAssignPath` with this walk's draft aliases, while their roots are in scope. */
  private ownedDraftPath(n: NormNode): OwnedDraftPath | null {
    return ownedDraftAssignPath(n, (name) => {
      const loc = this.envLoc(name);
      const alias = loc === undefined ? undefined : this.draftAliases.get(loc);
      return alias !== undefined && this.envLoc(alias.root) === alias.rootLoc ? alias : undefined;
    });
  }

  private envGet(name: string): Abs | undefined {
    const loc = this.envLoc(name);
    if (loc === undefined) return undefined;
    return this.store.get(loc);
  }

  /**
   * Pattern / array-element default. Observe the default (it always runs
   * abstractly) and JOIN it with the keyed value — observe-without-join
   * binds PLAIN when the source is `{}` / missing, so a later write
   * publishes `[]`. Over-tainting when the key is present is the
   * conservative publish-path answer.
   */
  private bindWithDefault(target: NormNode, keyed: Abs, def: NormNode | undefined): void {
    if (def === undefined || def.kind === "Missing") {
      this.bindPattern(target, keyed);
      return;
    }
    this.bindPattern(target, joinAbs(keyed, this.evalDefault(def, keyed)));
  }

  /**
   * Value of a parameter or pattern default for `actual`, the value it replaces. Unless `actual`
   * is certainly `undefined`, the default may not run, so state it writes joins the state before it.
   */
  private evalDefault(def: NormNode, actual: Abs | undefined): Abs {
    const skipped =
      actual === undefined || actual.t === "bottom" || actual.t === "undef"
        ? undefined
        : this.cloneState();
    const value = this.expr(def);
    this.observe(value);
    if (skipped !== undefined) this.restoreState(this.joinWalkState(this.cloneState(), skipped));
    return value;
  }

  /** Binding arm for Ident / ArrayPattern / ObjectPattern. */
  private bindPattern(target: NormNode, value: Abs): void {
    if (target.kind === "Ident") {
      const name = Ident.name(target);
      const loc = this.envLoc(name);
      if (loc) this.declared.add(loc);
      this.envSet(name, value);
      return;
    }
    if (target.kind === "ObjectPattern") this.rejectModuleCellCode(value);
    if (target.kind === "ArrayPattern") {
      if (this.iteratedProtocol(value)) value = joinAbs(this.withoutClassIterators(value), UNKNOWN);
      const count = ArrayPattern.elementCount(target);
      for (let i = 0; i < count; i++) {
        const slot = ArrayPattern.element(target, i);
        if (slot.kind === "Missing") continue;
        if (slot.kind === "RestElement") {
          this.bindPattern(slot, this.stampRestContainer(slot, absArrayRest(value, i), "array"));
          continue;
        }
        // Split kind: a keyed PatternProp cannot reach here (array-pattern elements are unkeyed).
        if (PatternDefault.is(slot)) {
          this.bindWithDefault(
            PatternDefault.target(slot),
            absAtIndex(value, i),
            PatternDefault.default(slot),
          );
          continue;
        }
        this.bindPattern(slot, absAtIndex(value, i));
      }
      return;
    }
    if (target.kind === "ObjectPattern") {
      const extracted = new Set<string>();
      const count = ObjectPattern.propertyCount(target);
      for (let i = 0; i < count; i++) {
        const child = ObjectPattern.property(target, i);
        // Split kind: PatternDefault cannot reach here (object-pattern properties are keyed).
        if (PatternProp.is(child)) {
          const key = PatternProp.key(child);
          extracted.add(key);
          this.bindWithDefault(
            PatternProp.target(child),
            // Destructuring reads each key as a member access does: getters run.
            (this.detachRelaxedMember(value, key),
            this.readMember(value, key, child, (atom) =>
              atom.t === "struct" ? this.structMember(atom, key) : absAtKey(atom, key),
            )),
            PatternProp.default(child),
          );
          continue;
        }
        if (child.kind === "RestElement") {
          this.bindPattern(
            child,
            this.stampRestContainer(child, absRest(value, extracted), "object"),
          );
        }
      }
      return;
    }
    if (target.kind === "RestElement") {
      this.bindPattern(RestElement.target(target), value);
      return;
    }
    if (PatternProp.is(target)) {
      this.bindWithDefault(PatternProp.target(target), value, PatternProp.default(target));
      return;
    }
    if (PatternDefault.is(target)) {
      this.bindWithDefault(PatternDefault.target(target), value, PatternDefault.default(target));
      return;
    }
    if (target.kind === "Missing") return;
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${this.def.name}: unsupported binding target kind '${target.kind}'`,
    );
  }

  private envSet(name: string, value: Abs): void {
    const loc = this.envLoc(name);
    if (loc !== undefined) {
      this.store.set(loc, value);
      this.propagateSequentialWrite(loc, value);
      return;
    }
    // Synthetic fallback for malformed/unhoisted input; deterministic within
    // the bounded activation rather than discovery-order minted.
    const frame = this.scopes[this.scopes.length - 1]!;
    const fresh = this.host.allocRegionLoc(this.locContext, `fallback-bind:${name}`, name);
    frame.set(name, fresh);
    this.store.set(fresh, value);
    this.propagateSequentialWrite(fresh, value);
  }

  private emit(kind: EffectKind, subject: string, tier: Tier, direct = true): void {
    const key = `${kind}|${subject}`;
    const prev = this.acc.get(key);
    this.acc.set(key, prev ? strongestTier(prev, tier) : tier);
    if (direct) {
      const directPrev = this.directAcc.get(key);
      this.directAcc.set(key, directPrev ? strongestTier(directPrev, tier) : tier);
    }
  }

  private mergeCallee(effects: readonly EffectEdge[]): void {
    for (const e of effects) this.emit(e.kind, e.subject, e.tier, false);
  }

  /**
   * A nested callable has no independent linked definition. Its own direct
   * effects therefore belong to the enclosing top-level owner's direct
   * signature. A public module helper remains a separate graph node and is
   * deliberately excluded here; its effects reach the owner through the
   * lexical call edge instead.
   */
  private mergeOwnerLocalCallee(callee: FnDef | undefined, effects: readonly EffectEdge[]): void {
    if (
      callee === undefined ||
      callee.public ||
      callee.owner === undefined ||
      this.def.owner === undefined ||
      callee.owner.kind !== this.def.owner.kind ||
      (callee.owner.kind === "definition" &&
        (this.def.owner.kind !== "definition" ||
          callee.owner.localName !== this.def.owner.localName))
    ) {
      if (callee !== undefined && !callee.public && callee.owner?.kind === "definition") {
        this.host.recordLinkedCallbackDirect(callee.owner.localName, effects);
      }
      return;
    }
    for (const effect of effects) {
      this.emit(effect.kind, effect.subject, effect.tier);
    }
  }

  private cloneState(): WalkState {
    return {
      scopes: this.scopes.map((f) => new Map(f)),
      store: cloneStore(this.store),
      declared: new Set(this.declared),
      session: cloneSession(this.session),
    };
  }

  private restoreState(snap: WalkState): void {
    this.scopes.length = 0;
    for (const f of snap.scopes) this.scopes.push(new Map(f));
    // Always clone so mutating this.store cannot corrupt saved snapshots.
    this.store = cloneStore(snap.store);
    this.declared.clear();
    for (const loc of snap.declared) this.declared.add(loc);
    this.session = cloneSession(snap.session);
  }

  private liveLocs(scopes: Map<string, LocId>[]): Set<LocId> {
    const s = new Set<LocId>();
    for (const frame of scopes) {
      for (const loc of frame.values()) s.add(loc);
    }
    return s;
  }

  private stateEqual(a: WalkState, b: WalkState): boolean {
    if (a.scopes.length !== b.scopes.length) return false;
    for (let i = 0; i < a.scopes.length; i++) {
      const fa = a.scopes[i]!;
      const fb = b.scopes[i]!;
      if (fa.size !== fb.size) return false;
      for (const [n, loc] of fa) {
        if (fb.get(n) !== loc) return false;
      }
    }
    // A closure value can remain stable while the cell behind one of its
    // captured location ids keeps growing. Convergence must therefore compare
    // the reachable store graph, not only locations named directly by scopes.
    const aLive = this.liveLocs(a.scopes);
    const bLive = this.liveLocs(b.scopes);
    const locs = new Set<LocId>([
      ...this.host.collectReachableLocs(aLive, a.store),
      ...this.host.collectReachableLocs(bLive, b.store),
    ]);
    for (const loc of locs) {
      const va = a.store.get(loc) ?? BOTTOM;
      const vb = b.store.get(loc) ?? BOTTOM;
      if (absKey(va) !== absKey(vb)) return false;
      if (a.declared.has(loc) !== b.declared.has(loc)) return false;
    }
    return sessionEqual(a.session, b.session);
  }

  // ---- statements (completion lanes) ----
  private stmtC(n: NormNode): Completion {
    return this.host.withInterpretFrame(this.def.name, n.kind, () => this.stmtCInner(n));
  }

  private stmtCInner(n: NormNode): Completion {
    switch (n.kind) {
      case "VarDecl": {
        const target = VarDecl.target(n);
        const init = VarDecl.init(n);
        // TDZ lasts until the declarator executes. An absent initializer then
        // yields `undefined`, so a later nested assignment or read (ref
        // cells) is not an eager pre-declaration TDZ use.
        if (init === undefined) {
          this.bindPattern(target, UNDEF);
          return { normal: this.cloneState() };
        }
        // Observe init for historical data (array/object of caps) without fabricating fn calls.
        const v = this.expr(init);
        this.observe(v);
        const initThrown = this.takeExprThrown();
        this.bindPattern(target, v);
        if (target.kind === "Ident")
          this.noteDraftAlias(Ident.name(target), init, VarDecl.declKind(n) === "const");
        return this.withExprThrown({ normal: this.cloneState() }, initThrown);
      }
      case "ExprStmt": {
        const inner = ExprStmt.expression(n);
        this.observe(this.expr(inner));
        return this.withExprThrown({ normal: this.cloneState() }, this.takeExprThrown());
      }
      case "Return": {
        const operand = Return.value(n);
        const value = operand === undefined ? UNDEF : this.expr(operand);
        const returnThrown = this.takeExprThrown();
        return this.withExprThrown({ returned: { state: this.cloneState(), value } }, returnThrown);
      }
      case "Throw": {
        // Evaluate the operand: calls and capability uses inside it are real
        // effects. Then the statement is abrupt — no normal successor, and the
        // value is NOT a return. Treating throw as `return <value>` would put a
        // thrown capability on the function's result (the Await-shaped hole:
        // `function f() { throw ctx; }` would look like it returns a capability
        // and `function f() { throw 1; return ctx.storage.grantUpload(a); }`
        // would record the unreachable grant). The thrown lane carries the
        // Abs so Try can bind it; an uncaught throw still does not become a
        // return (runSummary publishes this lane on FnSummary.thrown, never
        // into `returns`). A Call operand also contributes the callee's thrown
        // lane: `throw g()` throws what g threw, not only g's PLAIN return.
        const value = this.expr(Throw.value(n));
        this.observe(value);
        const fromCall = this.takeExprThrown();
        return { thrown: { state: this.cloneState(), value: joinAbs(fromCall, value) } };
      }
      case "Try": {
        const catchBinding = Try.catchBinding(n);
        const catchBlock = Try.catchBlock(n);
        const finallyBlock = Try.finallyBlock(n);
        const before = this.cloneState();
        this.restoreState(before);
        const tryC = this.stmtC(Try.block(n));

        // Catch is a may-path. Copying If (same pre-state both arms, PLAIN
        // catch binding) would open the measured laundering hole:
        //
        //   try { throw ctx; } catch (e) { return e.storage.grantUpload(a); }
        //
        // observe+PLAIN on the binding → effects [] — a function that mints
        // upload grants declaring none. The catch binding therefore carries
        // the thrown Abs, and catch entry is the throw-point store (mutations
        // before the throw are visible).
        //
        // Bind UNKNOWN_THROW unless the thrown Abs is already authority
        // (a capability, unknown-throw, foreign, fn, bound-effect, or an alt containing any).
        // Call joins the callee summary's thrown lane, so a helper that
        // throws a capability is exact on `try { g(); }`, `throw g()`, and
        // `const x = g(); throw x`. The closed default stays: no thrown
        // lane, or a thrown Abs that is not authority (`throw 1`, an opaque
        // callee), still binds UNKNOWN_THROW — never []. Over-taint is
        // accepted and deliberate: `throw 1; catch (e) { return e.foo(); }`
        // gains an envelope effect it does not need. Observation and escape
        // stay silent, so `catch (e) { log(e); }` still analyzes.
        let catchC: Completion = {};
        if (catchBlock !== undefined) {
          this.restoreState(tryC.thrown?.state ?? before);
          const frame = new Map<string, LocId>();
          this.scopes.push(frame);
          try {
            if (catchBinding !== undefined) {
              for (const name of bindingNames(catchBinding)) {
                const loc = this.stableLoc(n, name, `catch:${name}`);
                this.host.bindScope(frame, name, loc, this.def.name);
              }
              const thrown = tryC.thrown?.value;
              // A destructured binding projects the same thrown Abs per key;
              // the pattern projections keep unknown-throw authority.
              this.bindPattern(
                catchBinding,
                thrown !== undefined && isAuthorityThrow(thrown) ? thrown : UNKNOWN_THROW,
              );
            }
            catchC = this.stripCompletionFrame(this.stmtC(catchBlock));
          } finally {
            this.scopes.pop();
          }
        }

        // Catch consumes the try thrown lane. Without a catch, the throw
        // stays abrupt (uncaught — not a return).
        const tryOut: Completion =
          catchBlock !== undefined
            ? {
                normal: tryC.normal,
                returned: tryC.returned,
                broken: tryC.broken,
                continued: tryC.continued,
              }
            : tryC;
        let joined = this.joinCompletion(tryOut, catchC);

        if (finallyBlock !== undefined) {
          // Finally runs on every completion (analysis has no meter). Walk it
          // from the join of every incoming lane so values assigned on either
          // path are visible. An abrupt finally replaces pending (as in JS).
          const incoming = this.joinIncomingStates(joined, before);
          this.restoreState(incoming);
          const finC = this.stmtC(finallyBlock);
          if (finC.returned || finC.broken || finC.continued || finC.thrown) {
            const surviving = finC.normal
              ? {
                  normal: joined.normal,
                  returned: joined.returned,
                  broken: joined.broken,
                  continued: joined.continued,
                  thrown: joined.thrown,
                }
              : {};
            joined = this.joinCompletion(surviving, finC);
          } else if (finC.normal) {
            const after = finC.normal;
            joined = {
              normal: joined.normal ? this.joinWalkState(joined.normal, after) : undefined,
              returned: joined.returned
                ? {
                    state: this.joinWalkState(joined.returned.state, after),
                    value: joined.returned.value,
                  }
                : undefined,
              broken: joined.broken ? this.joinWalkState(joined.broken, after) : undefined,
              continued: joined.continued ? this.joinWalkState(joined.continued, after) : undefined,
              thrown: joined.thrown
                ? {
                    state: this.joinWalkState(joined.thrown.state, after),
                    value: joined.thrown.value,
                  }
                : undefined,
            };
          }
        }
        return joined;
      }
      case "If": {
        const condition = this.expr(If.test(n));
        this.observe(condition);
        const condThrown = this.takeExprThrown();
        const afterCond = this.cloneState();
        const alternatives = flattenAlts(condition);
        const definitelyFalse =
          this.admitsNativeArrayCallbacks() &&
          alternatives.length > 0 &&
          alternatives.every(
            (value) =>
              value.t === "undef" || value.t === "null" || (value.t === "bool" && !value.value),
          );
        const alternate = If.alternate(n);
        if (definitelyFalse) {
          const branch = alternate !== undefined ? this.stmtC(alternate) : { normal: afterCond };
          return this.withExprThrown(branch, condThrown, afterCond);
        }
        this.restoreState(afterCond);
        const thenC = this.stmtC(If.consequent(n));
        this.restoreState(afterCond);
        const elseC = alternate !== undefined ? this.stmtC(alternate) : { normal: afterCond };
        return this.withExprThrown(this.joinCompletion(thenC, elseC), condThrown, afterCond);
      }
      case "While":
        return this.whileC(n);
      case "ForOf":
        return this.forOfC(n);
      case "For":
        return this.forC(n);
      case "SwitchStmt":
        return this.switchC(n);
      case "Block":
        return this.withBlockC(n, () => this.stmtsC(n));
      case "Break":
        return { broken: this.cloneState() };
      case "Continue":
        return { continued: this.cloneState() };
      case "CoreActionDecl":
      case "RouterClientActionDecl":
      case "RouterServerActionDecl":
      case "RouterClientQueryDecl":
      case "RouterServerQueryDecl": {
        const value = this.expr(
          n.kind === "CoreActionDecl" ? CoreActionDecl.call(n) : RouterDeclaration.call(n),
        );
        // The five semantic leaves are structural wrappers around one exact
        // Call. Evaluate that Call generically, retain its returned value, and
        // bind only an unknown wrapper result. Leaf/source identity carries no
        // executable authority in @karst/nf-effects.
        this.escapeAbs(value);
        this.bindDeclaration(n, UNKNOWN);
        return this.withExprThrown({ normal: this.cloneState() }, this.takeExprThrown());
      }
      // A type declaration in a block is erased.
      case "TypeAliasDecl":
      case "InterfaceDecl":
        return { normal: this.cloneState() };
      case "FuncDecl": {
        // withBlockC initialized the hoisted closure before statement
        // execution. Encountering its source statement must not reset a prior
        // assignment in the same block.
        return { normal: this.cloneState() };
      }
      default:
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported statement kind '${n.kind}'`,
        );
    }
  }

  /** Initialize every name carried by a declaration in the current block. */
  private bindDeclaration(node: NormNode, value: Abs): void {
    for (const name of declarationLocalNames(node)) {
      const loc = this.envLoc(name);
      if (loc !== undefined) this.declared.add(loc);
      this.envSet(name, value);
    }
  }

  /**
   * Switch may-analysis with JavaScript's one shared clause scope. Case tests
   * are evaluated in source order until a possible match; each possible match
   * then executes its body and later bodies by fallthrough without re-running
   * their tests. A switch-local break becomes a normal switch exit.
   */
  private switchC(n: NormNodeOf<"SwitchStmt">): Completion {
    this.observe(this.expr(SwitchStmt.discriminant(n)));
    const discriminantThrown = this.takeExprThrown();

    const clauses = SwitchStmt.clauses(n);
    const statementsOf = (clause: (typeof clauses)[number]): readonly NormNode[] =>
      Case.is(clause) ? Case.statements(clause) : Default.statements(clause);

    const frame = new Map<string, LocId>();
    for (const clause of clauses) {
      for (const statement of statementsOf(clause)) {
        if (statement.kind === "VarDecl") {
          for (const name of bindingNames(VarDecl.target(statement))) {
            const loc = this.stableLoc(n, name, `switch:${name}`);
            this.host.bindScope(frame, name, loc, this.def.name);
            this.store.set(loc, TDZ);
          }
        } else if (statement.kind === "FuncDecl") {
          const name = FuncDecl.name(statement);
          const loc = this.stableLoc(n, name, `switch-fn:${name}`);
          this.host.bindScope(frame, name, loc, this.def.name);
          this.store.set(loc, TDZ);
        } else {
          for (const name of declarationLocalNames(statement)) {
            const loc = this.stableLoc(n, name, `switch-decl:${name}`);
            this.host.bindScope(frame, name, loc, this.def.name);
            this.store.set(loc, TDZ);
          }
        }
      }
    }

    this.scopes.push(frame);
    try {
      for (const clause of clauses) {
        for (const statement of statementsOf(clause)) {
          if (statement.kind !== "FuncDecl") continue;
          assertKnownFunctionDeclarationFlavor(statement, this.def.name);
          const name = FuncDecl.name(statement);
          const loc = frame.get(name)!;
          this.declared.add(loc);
          const paramNodes = callParams(FuncDecl.params(statement));
          const id = this.host.registerLocalFn(
            statement,
            paramFirstNames(paramNodes),
            FuncDecl.body(statement),
            name,
            paramNodes,
            this.def.owner,
          );
          this.store.set(loc, { t: "fn", id, caps: this.snapshotFunctionCaps(statement, id) });
        }
      }

      let unmatched = this.cloneState();
      let out: Completion =
        discriminantThrown.t === "bottom"
          ? {}
          : { thrown: { state: unmatched, value: discriminantThrown } };
      const selected = new Map<number, WalkState>();
      let defaultIndex: number | undefined;

      for (const [index, clause] of clauses.entries()) {
        if (Default.is(clause)) {
          defaultIndex = index;
          continue;
        }
        this.restoreState(unmatched);
        this.observe(this.expr(Case.test(clause)));
        const testThrown = this.takeExprThrown();
        const afterTest = this.cloneState();
        if (testThrown.t !== "bottom") {
          out = this.joinCompletion(out, {
            thrown: { state: afterTest, value: testThrown },
          });
        }
        selected.set(index, afterTest);
        unmatched = afterTest;
      }

      if (defaultIndex === undefined) {
        out = this.joinCompletion(out, { normal: unmatched });
      } else {
        selected.set(defaultIndex, unmatched);
      }

      for (const [start, startState] of selected) {
        let normal: WalkState | undefined = startState;
        for (let index = start; index < clauses.length && normal !== undefined; index++) {
          this.restoreState(normal);
          const body = this.stmtsC(statementsOf(clauses[index]!));
          if (body.returned) out = this.joinCompletion(out, { returned: body.returned });
          if (body.thrown) out = this.joinCompletion(out, { thrown: body.thrown });
          if (body.continued) out = this.joinCompletion(out, { continued: body.continued });
          if (body.broken) out = this.joinCompletion(out, { normal: body.broken });
          normal = body.normal;
        }
        if (normal !== undefined) out = this.joinCompletion(out, { normal });
      }

      return this.stripCompletionFrame(out);
    } finally {
      this.scopes.pop();
    }
  }

  /**
   * while: evaluate condition before zero-body exit and each round;
   * continue → head; break → exit; return outward.
   */
  private whileC(n: NormNodeOf<"While">): Completion {
    return this.loopC(While.test(n), While.body(n), undefined);
  }

  /**
   * Conventional `for`: the init runs once in a loop frame, then the loop
   * walks like `while` with the update on every re-entry. An absent test never
   * exits on its own. Per-iteration `let` copies share one abstract location.
   */
  private forC(n: NormNodeOf<"For">): Completion {
    const declarations = For.initDeclarations(n);
    const frame = new Map<string, LocId>();
    for (const init of declarations) {
      for (const name of bindingNames(VarDecl.target(init))) {
        const loc = this.stableLoc(n, name, `forinit:${name}`);
        this.host.bindScope(frame, name, loc, this.def.name);
        this.store.set(loc, TDZ);
      }
    }
    this.scopes.push(frame);
    try {
      let initC: Completion;
      const initExpression = For.initExpression(n);
      if (declarations.length > 0) {
        initC = this.stmtsC(declarations);
      } else if (initExpression !== undefined) {
        this.observe(this.expr(initExpression));
        initC = this.withExprThrown({ normal: this.cloneState() }, this.takeExprThrown());
      } else {
        initC = { normal: this.cloneState() };
      }
      if (!initC.normal) return this.stripCompletionFrame(initC);
      this.restoreState(initC.normal);
      const loop = this.loopC(For.test(n), For.body(n), For.update(n));
      return this.stripCompletionFrame(
        initC.thrown ? this.joinCompletion(loop, { thrown: initC.thrown }) : loop,
      );
    } finally {
      this.scopes.pop();
    }
  }

  private loopC(
    test: NormNode | undefined,
    body: NormNode,
    update: NormNode | undefined,
  ): Completion {
    let head = this.cloneState();
    let exitNormal: WalkState | undefined;
    let returned: Completion["returned"];
    let thrown: Completion["thrown"];
    for (let round = 0; round < ENV_JOIN_BOUND; round++) {
      this.restoreState(head);
      if (test !== undefined) this.observe(this.expr(test));
      const condThrown = this.takeExprThrown();
      const afterCond = this.cloneState();
      if (condThrown.t !== "bottom") {
        thrown = thrown
          ? {
              state: this.joinWalkState(thrown.state, afterCond),
              value: joinAbs(thrown.value, condThrown),
            }
          : { state: afterCond, value: condThrown };
      }
      // Zero-iteration / condition-false path exits here.
      if (test !== undefined) {
        exitNormal = exitNormal ? this.joinWalkState(exitNormal, afterCond) : afterCond;
      }
      // Body may-path.
      this.restoreState(afterCond);
      const bodyC = this.stmtC(body);
      if (bodyC.returned) {
        returned = returned
          ? {
              state: this.joinWalkState(returned.state, bodyC.returned.state),
              value: joinAbs(returned.value, bodyC.returned.value),
            }
          : bodyC.returned;
      }
      if (bodyC.thrown) {
        thrown = thrown
          ? {
              state: this.joinWalkState(thrown.state, bodyC.thrown.state),
              value: joinAbs(thrown.value, bodyC.thrown.value),
            }
          : bodyC.thrown;
      }
      if (bodyC.broken) {
        exitNormal = exitNormal ? this.joinWalkState(exitNormal, bodyC.broken) : bodyC.broken;
      }
      // Continue and normal body completion both re-enter the head.
      let nextHead: WalkState | undefined;
      if (bodyC.normal) nextHead = bodyC.normal;
      if (bodyC.continued) {
        nextHead = nextHead ? this.joinWalkState(nextHead, bodyC.continued) : bodyC.continued;
      }
      if (!nextHead) {
        // No path re-enters; done.
        break;
      }
      if (update !== undefined) {
        // A `for` update runs on every re-entry, after normal and continue alike.
        this.restoreState(nextHead);
        this.observe(this.expr(update));
        const updateThrown = this.takeExprThrown();
        nextHead = this.cloneState();
        if (updateThrown.t !== "bottom") {
          thrown = thrown
            ? {
                state: this.joinWalkState(thrown.state, nextHead),
                value: joinAbs(thrown.value, updateThrown),
              }
            : { state: nextHead, value: updateThrown };
        }
      }
      const joinedHead = this.joinWalkState(head, nextHead);
      if (this.stateEqual(joinedHead, head)) {
        head = joinedHead;
        break;
      }
      head = joinedHead;
      if (round === ENV_JOIN_BOUND - 1) {
        throw budgetRefusal(
          `${this.def.name}: abstract environment did not converge within ${ENV_JOIN_BOUND} join rounds`,
        );
      }
    }
    if (exitNormal) {
      this.restoreState(exitNormal);
      return { normal: exitNormal, returned, thrown };
    }
    if (returned) return { returned, thrown };
    if (thrown) return { thrown };
    return { normal: this.cloneState() };
  }

  /**
   * for-of: evaluate iterable once; bind joined element authority (known fields
   * + residual); include zero iterations; route abrupt lanes.
   */
  private forOfC(n: NormNodeOf<"ForOf">): Completion {
    // The flavor (plain or `await`) is a validated flag; `await` awaits each element.
    const iterable = this.expr(ForOf.iterable(n));
    this.observe(iterable);
    const iterThrown = this.takeExprThrown();
    // A known empty collection has zero runtime iterations. Walking the
    // body with a dummy element would publish local-container writes (push)
    // the loop never performs.
    if (isDefinitelyEmptyCollection(iterable, this.store)) {
      const state = this.cloneState();
      return {
        normal: state,
        ...(iterThrown.t === "bottom" ? {} : { thrown: { state, value: iterThrown } }),
      };
    }
    const element = this.iterableElement(iterable);
    const liveMap = flattenAlts(iterable).some((atom) => nativeMapCell(atom) !== undefined);
    const target = ForOf.target(n);
    const names = bindingNames(target);
    const start = this.cloneState();
    // Zero-iteration path.
    let exitNormal: WalkState = start;
    let returned: Completion["returned"];
    let thrown: Completion["thrown"] =
      iterThrown.t !== "bottom" ? { state: start, value: iterThrown } : undefined;
    let head = start;
    for (let round = 0; round < ENV_JOIN_BOUND; round++) {
      this.restoreState(head);
      const loopFrame = new Map<string, LocId>();
      for (const bindName of names) {
        const loopLoc = this.stableLoc(n, bindName, `for:${bindName}`);
        this.host.bindScope(loopFrame, bindName, loopLoc, this.def.name);
      }
      this.scopes.push(loopFrame);
      const next = liveMap ? this.iterableElement(iterable) : element;
      // `for await` awaits each element exactly as `await` does.
      this.bindPattern(target, ForOf.await(n) ? this.awaited(next) : next);
      let bodyC: Completion;
      try {
        bodyC = this.stmtC(ForOf.body(n));
      } finally {
        this.scopes.pop();
      }
      // Pop frame from completion states for join with outer scopes.
      const strip = (st: WalkState): WalkState => ({
        scopes: st.scopes.slice(0, start.scopes.length),
        store: st.store,
        declared: st.declared,
        session: st.session,
      });
      if (bodyC.returned) {
        const rs = strip(bodyC.returned.state);
        returned = returned
          ? {
              state: this.joinWalkState(returned.state, rs),
              value: joinAbs(returned.value, bodyC.returned.value),
            }
          : { state: rs, value: bodyC.returned.value };
      }
      if (bodyC.thrown) {
        const ts = strip(bodyC.thrown.state);
        thrown = thrown
          ? {
              state: this.joinWalkState(thrown.state, ts),
              value: joinAbs(thrown.value, bodyC.thrown.value),
            }
          : { state: ts, value: bodyC.thrown.value };
      }
      if (bodyC.broken) {
        exitNormal = this.joinWalkState(exitNormal, strip(bodyC.broken));
      }
      let nextHead: WalkState | undefined;
      if (bodyC.normal) nextHead = strip(bodyC.normal);
      if (bodyC.continued) {
        const cs = strip(bodyC.continued);
        nextHead = nextHead ? this.joinWalkState(nextHead, cs) : cs;
      }
      if (!nextHead) break;
      // The iterator may be exhausted after this normal/continue iteration.
      exitNormal = this.joinWalkState(exitNormal, nextHead);
      // Always join zero path.
      exitNormal = this.joinWalkState(exitNormal, start);
      const joinedHead = this.joinWalkState(head, nextHead);
      if (this.stateEqual(joinedHead, head)) {
        head = joinedHead;
        break;
      }
      head = joinedHead;
      if (round === ENV_JOIN_BOUND - 1) {
        throw budgetRefusal(
          `${this.def.name}: abstract environment did not converge within ${ENV_JOIN_BOUND} join rounds`,
        );
      }
    }
    this.restoreState(exitNormal);
    return { normal: exitNormal, returned, thrown };
  }

  /** Joined element authority from an iterable Abs (array/struct fields + residual). */
  private iterableElement(iter: Abs): Abs {
    if (iter.t === "alt") {
      const atoms = flattenAlts(iter);
      // Public/omitted-or-defined formal is PLAIN ⊔ UNDEF. The defined arm is
      // an unknown value, so elements may be undefined. Walking each atom
      // would keep iterableElement(PLAIN) as PLAIN (strings, numbers) and
      // hide that unknown-defined arm.
      if (atoms.some((a) => a.t === "plain") && atoms.some((a) => a.t === "undef")) {
        return joinAbs(PLAIN, UNDEF);
      }
      return joinAbs(...atoms.map((a) => this.iterableElement(a)));
    }
    if (iter.t === "struct") {
      if (this.withoutClassIterators(iter).t === "bottom") {
        this.iteratedProtocol(iter);
        return UNKNOWN;
      }
      const parts: Abs[] = [...iter.fields.values()];
      if (this.iteratedProtocol(iter)) parts.push(UNKNOWN);
      if (iter.residual.t !== "bottom") parts.push(iter.residual);
      // Empty complete array: zero iterations at runtime. Walking the body
      // with UNDEF would publish a write the loop never performs.
      if (parts.length === 0) return PLAIN;
      return joinAbs(...parts);
    }
    // An element of uncharged data is uncharged, as a member read of it is.
    if (iter.t === "unknown") return iter;
    if (iter.t === "unknown-arg") return UNKNOWN_ARG;
    if (iter.t === "unknown-throw") return { t: "unknown-throw", path: [...iter.path, "*"] };
    if (iter.t === "unresolved") {
      this.rejectModuleCellCode(iter);
      return iter;
    }
    if (iter.t === "foreign") {
      const mapCell = nativeMapCell(iter);
      if (mapCell !== undefined) return this.store.get(mapCell) ?? BOTTOM;
      // The iterator protocol runs foreign code: reach, element unknown.
      this.emitForeign(iter);
      return joinAbs(PLAIN, UNDEF);
    }
    if (iter.t === "cap" || iter.t === "bound-effect" || iter.t === "fn") {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: authority-bearing value used as an unsupported iterable`,
      );
    }
    // Bare PLAIN / UNDEF / bottom: string chars are defined; iterating a
    // non-iterable throws. Do not convert these to UNDEF.
    return PLAIN;
  }

  /**
   * Iterating a value (`for…of`, `for await`, array destructuring, array and
   * argument spread) may run its hand-written iteration protocol. An object
   * that may have one refuses ({@link rejectHandWrittenIterator}). For an
   * array, each callable a computed-key write or an append left in it may be
   * that protocol: the engine calls it on the array and calls the `next` it
   * returns, so the array escapes as the receiver of code the analysis
   * cannot read ({@link escapeMethodReceiver}). What they yield escapes there
   * (charged at envelope).
   * Returns whether elements may come from such a protocol: they are then
   * also unknown.
   */
  private iteratedProtocol(value: Abs): boolean {
    this.rejectModuleCellCode(value);
    // A computed-key write or append may have installed the cell as the protocol.
    for (const atom of flattenAlts(value)) {
      if (
        atom.t === "struct" &&
        !atom.complete &&
        (atom.shape === "object" || atom.shape === "array")
      )
        this.rejectModuleCellCode(atom.residual);
    }
    rejectHandWrittenIterator(value, this.def.name);
    // An instance of a class with a `Symbol.iterator` member iterates through it: the engine calls
    // it with the instance as `this`, so each computed method may run here on the instance, and
    // what it yields is unknown (a yield escapes its authority). A computed field or accessor holds
    // a protocol the analysis does not read: the instance escapes, its members running as a
    // foreign holder's would.
    const instances: Abs[] = [];
    const escaped: Abs[] = [];
    for (const atom of this.host.computedClassMembers ? flattenAlts(value) : []) {
      if (
        atom.t !== "struct" ||
        atom.classMark === undefined ||
        !this.host.classChainHasComputed(atom.classMark)
      )
        continue;
      instances.push(atom);
      const methods = this.host.classIterationMethods(atom.classMark);
      const running = this.host.runningIterationMethods;
      // A method iterating what may be its own receiver again escapes it instead of recursing.
      if (methods === undefined || methods.some((method) => running.has(method.id))) {
        escaped.push(atom);
        continue;
      }
      for (const method of methods) {
        running.add(method.id);
        try {
          this.invokeClassMembers(method.node, [{ id: method.id, receiver: atom }], []);
        } finally {
          running.delete(method.id);
        }
      }
    }
    if (escaped.length > 0) this.escapeAbs(joinAbs(...escaped), "foreign-data");
    const arrays = flattenAlts(value).filter((atom) => possibleIterators(atom, "array").length > 0);
    if (arrays.length === 0) return instances.length > 0;
    // The engine calls the iterator with the array as `this`.
    this.escapeMethodReceiver("iterator", joinAbs(...arrays));
    return true;
  }

  /**
   * `value` without the instances that iterate through their class's computed member: iteration
   * reads none of their own fields, only what the protocol yields ({@link iteratedProtocol}).
   */
  private withoutClassIterators(value: Abs): Abs {
    if (!this.host.computedClassMembers) return value;
    const atoms = flattenAlts(value);
    const kept = atoms.filter(
      (atom) =>
        atom.t !== "struct" ||
        atom.classMark === undefined ||
        !this.host.classChainHasComputed(atom.classMark),
    );
    return kept.length === atoms.length ? value : joinAbs(...kept);
  }

  // ---- expressions ----
  private expr(n: NormNode): Abs {
    return this.host.withInterpretFrame(this.def.name, n.kind, () => this.exprInner(n));
  }

  private exprInner(n: NormNode): Abs {
    // Split forms dispatch before the kind switch.
    // Runtime value of `x as T` and `x!` is the operand; installed types own the annotation.
    if (AsExpr.is(n)) return this.expr(AsExpr.operand(n));
    if (NonNull.is(n)) return this.expr(NonNull.operand(n));
    // The one admitted nested form is server-only projection data,
    // not a client module-init closure. The Router-query gate already
    // resolves and screens its body through the canonical server envelope.
    if (InlineServerFunction.is(n)) {
      // In a server body the form is an ordinary local function: a call of it runs here.
      if (!this.host.isLinkedAnalysis() || this.def.owner?.kind !== "definition") return PLAIN;
      const paramNodes = callParams(FunctionLike.params(n));
      const id = this.host.registerLocalFn(
        n,
        paramFirstNames(paramNodes),
        FunctionLike.body(n),
        undefined,
        paramNodes,
        this.def.owner,
      );
      return { t: "fn", id, caps: this.snapshotFunctionCaps(n, id) };
    }
    if (CollectionDecl.is(n)) return this.collectionDeclaration(n);
    switch (n.kind) {
      case "NumLit":
        return emptyStruct(true, "number");
      case "StrLit":
        return stringLitAbs(StrLit.value(n));
      case "BoolLit":
        return BoolLit.value(n) === "true" ? BOOL_TRUE : BOOL_FALSE;
      case "NullLit":
        return NULL;
      // `new RegExp(pattern, flags)` with the realm's own constructor: a fresh object that holds
      // no authority, whatever a local `RegExp` binding names.
      case "RegexLit":
        return PLAIN;
      case "TemplateLit":
        for (let i = 0; i < TemplateLit.substitutionCount(n); i++) {
          this.coerce(this.expr(TemplateLit.substitution(n, i)));
        }
        return PLAIN;
      case "TaggedTemplate": {
        const tag = TaggedTemplate.tag(n);
        const template = TaggedTemplate.template(n);
        if (
          tag.kind === "Ident" &&
          this.importLocalVisible(Ident.name(tag)) &&
          this.host.lookupDrizzleOperator(Ident.name(tag)) === "sql"
        ) {
          // Drizzle's `sql` tag constructs a query fragment locally. It is pure
          // package code, but each interpolation still executes and may carry
          // authority. Database decoding separately widens the fragment's read
          // reach to db.* when it appears in a builder expression.
          for (let i = 0; i < TemplateLit.substitutionCount(template); i++) {
            this.coerce(this.expr(TemplateLit.substitution(template, i)));
          }
          return PLAIN;
        }
        // A generic tag receives `(TemplateStringsArray, ...substitutions)`, not
        // one ordinary template value. Until that calling convention has an
        // exact abstract model, accepting another tag would let an
        // authority-bearing substitution disappear inside a synthetic call.
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: tagged templates are admitted only for a direct drizzle-orm sql import`,
        );
      }
      case "Ident":
        return this.ident(Ident.name(n));
      case "This":
        // Known native calls seed the exact receiver. Unknown callback
        // receivers remain unknown authority, never silently plain data.
        return (
          this.envGet(THIS_BINDING) ??
          (this.def.lexicalThis || this.moduleLevel ? UNDEF : UNKNOWN_ARG)
        );
      case "ImportMetaEnv":
        // `import.meta.env` is data: the public environment object, no authority. Each
        // executor decides what it binds (docs/specs/execution.md).
        return PLAIN;
      case "Member": {
        if (Member.object(n).kind === "Super") {
          return this.superRead(Member.object(n), Member.name(n), n);
        }
        const obj = this.expr(Member.object(n));
        this.detachRelaxedMember(obj, Member.name(n));
        return this.member(obj, Member.name(n), "exact", n);
      }
      // `o.#name`: the class model keys a private member `#name`, which no string key spells.
      case "PrivateMember": {
        const obj = this.expr(PrivateMember.object(n));
        const key = `#${PrivateMember.name(n)}`;
        this.detachRelaxedMember(obj, key);
        return this.member(obj, key, "exact", n);
      }
      case "Index": {
        const keyNode = Index.index(n);
        if (Index.object(n).kind === "Super") {
          this.coerce(this.expr(keyNode));
          return this.superRead(Index.object(n), literalKeyText(keyNode) ?? null, n);
        }
        const obj = this.expr(Index.object(n));
        this.coerce(this.expr(keyNode));
        return this.indexAbs(obj, keyNode);
      }
      case "OptionalChain":
        return this.optionalChainEvaluated(n).value;
      case "Unary": {
        // Only numeric `+`, `-` and `~` convert their operand; `!`, `typeof` and `void` read it.
        const operand = this.expr(Unary.operand(n));
        if (Unary.op(n) === "+" || Unary.op(n) === "-" || Unary.op(n) === "~") this.coerce(operand);
        else this.observe(operand);
        // `void` is JS undefined. Other unaries (`!`, `typeof`, `+`, `-`, `~`)
        // produce a defined primitive.
        if (Unary.op(n) === "void") return UNDEF;
        return PLAIN;
      }
      case "DynamicImport": {
        if (
          !this.host.isServerModuleOwner(this.def.owner) ||
          !this.admitsNativeArrayCallbacks() ||
          this.host.constantImportSpecifier(n) !== "karst/db"
        ) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `${this.def.name}: dynamic import requires a constant reserved DB module in compiled server code`,
          );
        }
        return localConsumerAbs("database-import-promise");
      }
      case "Await":
        // TRANSPARENT — the abstract value flows THROUGH, rather than
        // being observed and discarded the way `Unary` does it. Copying the
        // `Unary` arm here is the obvious move and it opens a capability
        // LAUNDERING hole, measured rather than reasoned:
        //
        //   const c = await ctx;                  observe+PLAIN → effects []
        //   return c.storage.grantUpload(view);   transparent   → calls
        //                                                         storage.grantUpload
        //                                                         (exact)
        //
        // An empty envelope on a function that mints upload grants is not a
        // cosmetic loss: the envelope is what `narrowCtx` narrows against. `await`
        // on a non-thenable is the identity, so the analysis must be the
        // identity too. A foreign value may be a thenable whose `then` runs
        // foreign code, so awaiting one is a reach; the value flows on.
        return this.awaited(this.expr(Await.operand(n)));
      case "Yield":
        // Representation-only.
        // Unreachable on the interpreted tier — generators run on the compiled
        // Solid vehicle as ordinary JS. The operand still executes on that
        // vehicle, so walk it: a `yield ctx.storage.grantUpload(view)` must
        // not vanish from the envelope the way an unhandled kind would refuse
        // at the default arm, and copying Await's transparent flow-through
        // would claim the resume value *is* the operand. The value of `yield`
        // is the resume argument, not the operand — nothing flows through.
        // A missing operand is a no-op. The resume value is unknown and may
        // be undefined (`g.next()` with no argument).
        if (Yield.delegate(n)) {
          // `yield*` drives the operand's iterator and evaluates to the
          // delegate's RETURN value. A generator call is summarized by its
          // body's returned Abs, so the operand flows through: PLAIN here
          // would launder `const c = yield* g()` where g returns a capability.
          // Driving a foreign iterator runs foreign code: a reach.
          const delegate = this.expr(Yield.operand(n)!);
          this.observe(delegate);
          this.rejectModuleCellCode(delegate);
          for (const atom of flattenAlts(delegate)) {
            if (atom.t === "foreign") this.emitForeign(atom);
          }
          // A delegated generator call is modelled as its return value; its own
          // yields escaped in its body. A collection delegate yields its elements.
          const collections = flattenAlts(delegate).filter((atom) => atom.t === "struct");
          if (collections.length > 0)
            this.escapeYielded(this.iterableElement(joinAbs(...collections)));
          return joinAbs(delegate, PLAIN, UNDEF);
        }
        {
          const operand = Yield.operand(n);
          if (operand !== undefined) {
            const yielded = this.expr(operand);
            this.observe(yielded);
            this.escapeYielded(yielded);
          }
        }
        return joinAbs(PLAIN, UNDEF);
      case "Spread":
        // Not a value and not a pass-through of the operand *as* the result.
        // The child executes and its abstract value is what the container
        // splices (ObjectLit residual, ArrayLit residual, Call args). Returning
        // the child's Abs lets those three sites join it; copying Unary's
        // observe-and-PLAIN would drop a capability packed in `[ctx]`.
        return this.expr(Spread.value(n));
      case "Binary":
        if (Binary.op(n) === ",") {
          this.observe(this.expr(Binary.left(n)));
          return this.expr(Binary.right(n));
        }
        {
          // Strict equality and `instanceof` convert neither operand; `in` converts only its key.
          const op = Binary.op(n);
          const converts = op !== "===" && op !== "!==" && op !== "instanceof";
          const left = this.expr(Binary.left(n));
          if (converts) this.coerce(left);
          else this.observe(left);
          const right = this.expr(Binary.right(n));
          if (converts && op !== "in") this.coerce(right);
          else this.observe(right);
          // A Proxy's `has` and `getPrototypeOf` traps run for the object of `in` and the left
          // operand of `instanceof`.
          if (op === "in") this.rejectModuleCellCode(right);
          if (op === "instanceof") {
            this.rejectModuleCellCode(left);
            this.hasInstance(left, right, this.isGlobalIdent(Binary.right(n)));
          }
        }
        return PLAIN;
      case "Logical": {
        // May-analysis: evaluate LHS; clone for RHS; join skipped-LHS and
        // evaluated-RHS stores and values.
        const a = this.expr(Logical.left(n));
        this.observe(a);
        const afterLhs = this.cloneState();
        const b = this.expr(Logical.right(n));
        this.observe(b);
        const afterRhs = this.cloneState();
        this.restoreState(this.joinWalkState(afterLhs, afterRhs));
        return joinAbs(a, b);
      }
      case "Cond": {
        this.observe(this.expr(Cond.test(n)));
        const afterCond = this.cloneState();
        const a = this.expr(Cond.consequent(n));
        const thenSt = this.cloneState();
        this.restoreState(afterCond);
        const b = this.expr(Cond.alternate(n));
        const elseSt = this.cloneState();
        this.restoreState(this.joinWalkState(thenSt, elseSt));
        return joinAbs(a, b);
      }
      case "Assign":
      case "Update":
        return this.assign(n);
      case "ObjectLit": {
        const fields = new Map<string, Abs>();
        let complete = true;
        let residual: Abs = BOTTOM;
        const propertyCount = ObjectLit.propertyCount(n);
        for (let index = 0; index < propertyCount; index++) {
          const prop = ObjectLit.property(n, index);
          // A method property stores its FunctionExpr value, as it did when
          // methods were Prop/ComputedProp with the method marker.
          if (Prop.is(prop) || MethodProp.is(prop)) {
            const v = this.expr(Prop.is(prop) ? Prop.value(prop) : MethodProp.method(prop));
            // `__proto__: value` sets the prototype, whose members (an inherited
            // `then`) this struct cannot represent. A null or undefined value
            // inherits nothing either way; a shorthand data key looks the same.
            if (
              Prop.is(prop) &&
              Prop.key(prop) === "__proto__" &&
              !flattenAlts(v).every((atom) => atom.t === "null" || atom.t === "undef")
            ) {
              throw new EffectsRejectError(
                "KST_UNSUPPORTED_SOURCE_FORM",
                `${this.def.name}: object literal __proto__ key sets the prototype; ` +
                  `use a computed ["__proto__"] key for a data property`,
              );
            }
            // Property initializers execute even when a later duplicate key
            // overwrites the stored value; retain their historical reads.
            this.observe(v);
            // simple-structure alias → entity
            fields.set(Prop.is(prop) ? Prop.key(prop) : MethodProp.key(prop), degradeToEntity(v));
          } else if (ComputedProp.is(prop) || ComputedMethodProp.is(prop)) {
            complete = false;
            this.coerce(
              this.expr(
                ComputedProp.is(prop) ? ComputedProp.key(prop) : ComputedMethodProp.key(prop),
              ),
            );
            const raw = this.expr(
              ComputedProp.is(prop) ? ComputedProp.value(prop) : ComputedMethodProp.method(prop),
            );
            this.observe(raw);
            const v = degradeToEntity(raw);
            // Unknown key may overwrite any existing own field, including with
            // undefined. Join that into stored fields so a later read of a
            // known key still sees the may-undefined arm.
            for (const [k, val] of fields) fields.set(k, joinAbs(val, v, UNDEF));
            residual = joinAbs(residual, v);
          } else {
            // Spread: copy complete-struct own keys; otherwise mark incomplete
            // and join UNDEF into existing fields (post-spread writes reseal).
            const v = this.expr(prop);
            this.observe(v);
            this.rejectModuleCellCode(v);
            const next = applyObjectSpread(fields, complete, residual, v);
            complete = next.complete;
            residual = next.residual;
          }
        }
        return this.stampLocalContainer(n, structAbs(fields, complete, residual, "object"));
      }
      case "ArrayLit": {
        // Preserve element authorities under numeric string keys for index access.
        // A spread makes the array incomplete: later children are not runtime
        // indices (the spread splices an unknown count). Store only pre-spread
        // children — those indices are exact. Post-spread values join residual.
        // `length` / interp array methods stay defined via shape.
        const fields = new Map<string, Abs>();
        let complete = true;
        let residual: Abs = BOTTOM;
        let sawSpread = false;
        const elementCount = ArrayLit.elementCount(n);
        for (let i = 0; i < elementCount; i++) {
          const el = ArrayLit.element(n, i);
          const value = this.expr(el);
          this.observe(value); // every element expression executes, selected or not
          if (el.kind === "Spread") {
            sawSpread = true;
            complete = false;
            residual = joinAbs(
              residual,
              spreadResidualAbs(this.withoutClassIterators(value)),
              this.iteratedProtocol(value) ? UNKNOWN : BOTTOM,
            );
          } else if (!sawSpread) {
            fields.set(String(i), value);
          } else {
            residual = joinAbs(residual, value);
          }
        }
        return this.stampLocalContainer(n, structAbs(fields, complete, residual, "array"));
      }
      case "Element":
        if (this.host.isCallableMode()) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `${this.def.name}: unsupported expression kind 'Element'`,
          );
        }
        return this.elementDescriptor(n);
      case "Fragment":
        if (this.host.isCallableMode()) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `${this.def.name}: unsupported expression kind 'Fragment'`,
          );
        }
        return this.fragmentDescriptor(n);
      case "Arrow":
      case "FunctionExpr": {
        assertKnownFunctionValueFlavor(n, this.def.name);
        const paramNodes = callParams(FunctionLike.params(n));
        const id = this.host.registerLocalFn(
          n,
          paramFirstNames(paramNodes),
          FunctionLike.body(n),
          undefined,
          paramNodes,
          this.def.owner,
        );
        return { t: "fn", id, caps: this.snapshotFunctionCaps(n, id) };
      }
      case "InlineServerCallableDecl":
        // The named declaration form; InlineServerFunction returned above.
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported expression kind 'InlineServerCallableDecl'`,
        );
      case "Call":
      case "New":
        // CollectionDecl returned above. Type arguments are never runtime operands.
        return this.call(n);
      case "PropRead":
        // Template-item reads are a distinct authority. Only a component-prop
        // origin carries the provenance needed for the component-prop open-client write
        // policy; aliases of a template item retain the ordinary refusal.
        return this.host.isTemplatePropRead(n) ? PLAIN : openClientPropAbs();
      case "ArrayPattern":
      case "ObjectPattern":
      // Split kind: PatternDefault cannot reach here (binding position only, never an expression child).
      case "PatternProp":
      case "RestElement":
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: ${n.kind} is a binding position, not an expression`,
        );
      default:
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported expression kind '${n.kind}'`,
        );
    }
  }

  /**
   * A collection declaration evaluates as a call of an unbound callee with its
   * name and fields as arguments. No binding or import can spell
   * `COLLECTION_DECLARATION_CALLEE` (a reserved derived prefix) and
   * normalization refuses a reference that spells it (KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE), so the callee
   * is never a capability, function or foreign value; the declaration node
   * stands in for the callee node.
   */
  private collectionDeclaration(n: NormNodeOf<"CollectionDecl">): Abs {
    const callee = this.host.withInterpretFrame(this.def.name, "Ident", () =>
      this.ident(COLLECTION_DECLARATION_CALLEE),
    );
    const options = CollectionDecl.options(n);
    return this.callEvaluated(
      n,
      n,
      callee,
      options === undefined
        ? [CollectionDecl.name(n), CollectionDecl.fields(n)]
        : [CollectionDecl.name(n), CollectionDecl.fields(n), options],
    );
  }

  /**
   * Analyze one continuous optional chain. `activeState` is the path still
   * evaluating segments; `shortState` is the joined path that already produced
   * undefined. Continuous segments never run on the short-circuited path.
   */
  private optionalChainEvaluated(n: NormNodeOf<"OptionalChain">): EvaluatedCallee {
    const base = OptionalChain.base(n);
    const evaluatedBase = this.evaluateCallee(base);
    let value = evaluatedBase.value;
    let receiverAbs = evaluatedBase.receiverAbs;
    let memberKey = evaluatedBase.memberKey;
    let activeState = this.cloneState();
    let shortState: WalkState | undefined;
    let definitelyNullish = isDefinitelyNullishAbs(value);

    const segmentCount = OptionalChain.segmentCount(n);
    for (let index = 0; index < segmentCount; index++) {
      const segment = OptionalChain.segment(n, index);
      const mode = ChainSegment.mode(segment);
      if (mode !== "optional" && mode !== "continuous") {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported optional-chain mode '${String(mode)}'`,
        );
      }
      if (mode === "optional") {
        shortState =
          shortState === undefined ? activeState : this.joinWalkState(shortState, activeState);
        if (definitelyNullish) {
          this.restoreState(shortState);
          return { value: UNDEF, receiverAbs: null, memberKey: null };
        }
        // Segment evaluation is the non-nullish continuation only. Keeping a
        // NULL/UNDEF atom here would dispatch it as an opaque callee and let a
        // callback argument escape on a path where JavaScript never calls.
        value = withoutNullishAbs(value);
      }

      this.restoreState(activeState);
      if (segment.kind === "ChainMember") {
        receiverAbs = value;
        memberKey = ChainMember.name(segment);
        value = this.member(value, memberKey, "exact", segment);
      } else if (segment.kind === "ChainIndex") {
        const key = ChainIndex.index(segment);
        receiverAbs = value;
        this.coerce(this.expr(key));
        memberKey = literalKeyText(key) ?? null;
        value = this.indexAbs(value, key);
      } else if (segment.kind === "ChainCall") {
        value = this.callEvaluated(
          segment,
          segment,
          value,
          ChainCall.args(segment),
          receiverAbs,
          memberKey,
        );
        receiverAbs = null;
        memberKey = null;
      } else {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported optional-chain segment '${(segment as NormNode).kind}'`,
        );
      }
      activeState = this.cloneState();
      definitelyNullish = isDefinitelyNullishAbs(value);
    }

    if (shortState === undefined) {
      this.restoreState(activeState);
      return { value, receiverAbs, memberKey };
    }
    this.restoreState(this.joinWalkState(shortState, activeState));
    return { value: joinAbs(value, UNDEF), receiverAbs, memberKey };
  }

  /**
   * Ordinary-module Elements are inert values with the same observable shape
   * as the interpreter's descriptor. Preserve Attr and nested-child abstract
   * values so a later member/index access cannot launder embedded authority.
   * Callable-module preflight deliberately refuses before reaching this seam.
   */
  private elementDescriptor(n: NormNodeOf<"Element">): Abs {
    // A JSX tag that is a foreign import local is a reach: the
    // component body runs at render. Charge it before walking attrs/children
    // so a later refuse cannot drop the tag itself.
    const tag = Element.tag(n);
    const platformFor = isPlatformForElement(n);
    const foreignTag = this.host.lookupForeign(tag);
    if (foreignTag) {
      this.emitForeign({
        t: "foreign",
        specifier: foreignTag.specifier,
        imported: foreignTag.imported,
      });
    }

    const attrFields = new Map<string, Abs>();
    let attrsComplete = true;
    let attrsResidual: Abs = BOTTOM;
    const childFields = new Map<string, Abs>();
    let childIndex = 0;

    // Attributes precede the optional RefWire and the content children, so
    // walking attrs then content keeps child order. The RefWire is a reserved
    // structural wire that carries no callable effects.
    const attrCount = Element.attrCount(n);
    for (let attrIndex = 0; attrIndex < attrCount; attrIndex++) {
      const child = Element.attr(n, attrIndex);
      if (child.kind === "Attr") {
        const attrName = Attr.name(child);
        const raw = Attr.value(child);
        // Solid's native `ref={binding}` form assigns the host element to the
        // binding. The identifier is an assignment target, not an eager value
        // read; treating it as an expression incorrectly trips TDZ analysis on
        // the canonical `let binding; <button ref={binding} />` spelling.
        // Callback refs remain expressions and keep their inferred effects.
        if (isNativeIntrinsicTagName(tag) && attrName === "ref" && raw.kind === "Ident") {
          attrFields.set(attrName, PLAIN);
          continue;
        }
        // Solid invokes a keyed selector while reconciling. Analyze its body at
        // that eventual invocation boundary, while keeping the descriptor field
        // inert because callers do not receive the selector itself.
        if (platformFor && raw.kind === "Arrow" && attrName === "keyed") {
          const keyedValue = this.invokeOwnedCallback(this.expr(raw), "owned-value", UNKNOWN);
          this.observe(keyedValue);
          attrFields.set(attrName, PLAIN);
          continue;
        }
        const value = this.expr(raw);
        this.observe(value);
        // A custom component may retain this callable. Its invocation follows
        // the owning executor policy; merely naming a prop `keyed` cannot opt
        // into For's stronger owned-value boundary.
        if (!platformFor && raw.kind === "Arrow" && attrName === "keyed") {
          this.escapeAbs(value, this.elementCallbackInvocation());
        }
        // Keep the callable in the descriptor so a later known call
        // (`view.attrs.onTap(ctx)`) still sees it. Escape treats branded
        // bind-position (`on[A-Z]`) attrs as handlers (PLAIN event args) —
        // see fieldEscapeInvocation.
        attrFields.set(attrName, degradeToEntity(value));
      } else {
        const value = this.expr(SpreadAttr.value(child));
        this.observe(value);
        // Enumerating an opaque foreign bag can run getters/proxy traps.
        // Keep the copied callback values and uncertainty in the props carrier.
        for (const atom of flattenAlts(value)) {
          if (atom.t === "foreign") this.emitForeign(atom);
        }
        const merged = applyObjectSpread(attrFields, attrsComplete, attrsResidual, value);
        attrsComplete = merged.complete;
        attrsResidual = merged.residual;
      }
    }

    for (const child of Element.content(n)) {
      if (child.kind === "Element") {
        const value = this.expr(child);
        this.observe(value);
        childFields.set(String(childIndex++), value);
      } else if (child.kind === "JsxText") {
        childFields.set(String(childIndex++), PLAIN);
      } else if (child.kind === "PropRead") {
        // Bare item / prop-path children inside templates.
        childFields.set(String(childIndex++), PLAIN);
      } else if (child.kind === "Arrow") {
        // A For callback receives its platform-owned value. Other component
        // function children follow the owning executor policy because their
        // host controls invocation and supplies the callback data.
        const callable = this.expr(child);
        if (platformFor) {
          const value = this.invokeOwnedCallback(callable, "owned-value", UNKNOWN);
          this.observe(value);
          childFields.set(String(childIndex++), value);
        } else {
          this.escapeAbs(callable, this.elementCallbackInvocation());
          childFields.set(String(childIndex++), callable);
        }
      } else {
        // Everything above is a STRUCTURAL child kind that needs its own
        // handling. Everything else in a children list is an expression in view
        // position — `{n()}`, the bare `{name}` the surface absorbs to the same
        // reference, `{n() * 2}`, `{!busy()}` — and belongs to `expr`.
        //
        // Enumerating those kinds one at a time is what broke: the first pass
        // listed `Call` and `Ident`, and `<Text>hi {n()} {n() * 2} {props.x}</Text>`
        // still refused KST_MALFORMED_WIRE_INPUT/KST_UNSUPPORTED_SOURCE_FORM `unsupported Element child kind 'Binary'`
        // at preview, so the revision never prepared. `Unary`, `Member`, `Cond`
        // and the literals were queued behind it.
        //
        // This cannot regress anything, and the reason is structural rather than
        // empirical: this arm THREW unconditionally a moment ago, so every input
        // that reaches it is an input the analyzer already rejected. `exprInner`
        // keeps its own coded `default:` — an unknown kind still refuses KST_UNSUPPORTED_SOURCE_FORM,
        // now saying `unsupported expression kind` — so the fail-closed edge
        // moves rather than opening.
        //
        // `expr` rather than PLAIN because charging component-body reach is the
        // entire reason the walk widened; a read that lands here PLAIN is the
        // understated blast radius again, one level in.
        const value = this.expr(child);
        this.observe(value);
        childFields.set(String(childIndex++), value);
      }
    }

    // An element descriptor is an ordinary object as far as member resolution
    // goes (`shape: "object"`). Brand rides the `structAbs` slot so a later
    // rebuild (`eraseUnknownPrecision`, `absRest`) cannot drop it.
    const attrs: Abs = structAbs(
      attrFields,
      attrsComplete,
      attrsResidual,
      "object",
      "element-attrs",
    );
    const children: Abs = structAbs(childFields, true, BOTTOM, "object");
    return structAbs(
      new Map<string, Abs>([
        ["$element", PLAIN],
        ["attrs", attrs],
        ["children", children],
      ]),
      true,
      BOTTOM,
      "object",
      "element",
    );
  }

  /** Callback values retained by this element's host under its owning executor policy. */
  private elementCallbackInvocation(): EscapeInvocation {
    return this.host.isOpenClientOwner(this.def.owner) ? "open-client-data" : "opaque";
  }

  /**
   * Compiled open-client native Array/local-container slice, including member
   * assignment. Identified local-array `push` uses
   * {@link FnWalk.admitsIdentifiedLocalArrayWrites}.
   */
  private admitsCompiledClientNativeSlice(): boolean {
    return (
      (!this.host.isCallableMode() ||
        (this.host.isLinkedAnalysis() && !this.host.rejectsFreeCallRoots())) &&
      this.host.isOpenClientOwner(this.def.owner)
    );
  }

  /**
   * The callee is the executor's ambient `ReadableStream` constructor itself: an unshadowed free
   * name the selected executor supplies as a plain global (Node intrinsics, or the relaxed
   * server table's rows).
   */
  private isAmbientStreamConstructor(callee: NormNode, alts: readonly Abs[]): boolean {
    if (alts.length !== 1 || alts[0]!.t !== "plain" || callee.kind !== "Ident") return false;
    const name = Ident.name(callee);
    return name === "ReadableStream" && this.isGlobalIdent(callee) && this.host.isPlainGlobal(name);
  }

  /** An identifier that names a realm global, not a local or module binding. */
  private isGlobalIdent(n: NormNode): boolean {
    if (n.kind !== "Ident") return false;
    const name = Ident.name(n);
    return !this.envHas(name) && !this.host.bindsModuleName(name);
  }

  /** Compiled server modules share the native Array callback argument model. */
  private admitsNativeArrayCallbacks(): boolean {
    return (
      this.admitsCompiledClientNativeSlice() ||
      ((!this.host.isCallableMode() || this.host.isLinkedAnalysis()) &&
        this.host.isServerModuleOwner(this.def.owner))
    );
  }

  /**
   * Native local objects use the same closed alias model as client literals, and so does module
   * initialization: a top-level member write is analyzed as a function body's is.
   */
  private admitsNativeLocalObjectWrites(): boolean {
    return (
      this.admitsNativeArrayCallbacks() ||
      ((!this.host.isCallableMode() || this.host.isLinkedAnalysis()) &&
        this.def.owner?.kind === "module-init")
    );
  }

  /**
   * A class receiver is allocated by `new` and reached only through `this`
   * and the aliases the analysis tracks, so its writes admit wherever local
   * array writes do, linked interpreted analysis included. Generic callable
   * mode keeps refusing them, as it refuses local object writes.
   */
  private admitsClassReceiverWrites(): boolean {
    return (
      this.admitsNativeLocalObjectWrites() ||
      this.host.isLinkedAnalysis() ||
      !this.host.isCallableMode()
    );
  }

  /**
   * Whether this walk admits writes into these local objects. Linked analysis admits every
   * local object write on the same alias model as local arrays; generic callable analysis
   * admits only class receivers outside the native slice.
   */
  private admitsObjectWritesTo(atoms: readonly Abs[]): boolean {
    return (
      this.admitsNativeLocalObjectWrites() ||
      this.host.isLinkedAnalysis() ||
      (this.admitsClassReceiverWrites() &&
        atoms.every((atom) => atom.t === "struct" && atom.classMark !== undefined))
    );
  }

  /** Rest allocates only its outer container; nested values retain their aliases. */
  private stampRestContainer(node: NormNode, value: Abs, shape: "object" | "array"): Abs {
    return joinAbs(
      ...flattenAlts(value).map((atom) => {
        // Pure non-struct alternatives carry no authority. On a continuing
        // destructuring path their remainder is a fresh ordinary container.
        const copy = atom.t === "plain" ? structAbs(new Map(), false, PLAIN, shape) : atom;
        return copy.t === "struct" ? this.stampLocalContainer(node, copy) : copy;
      }),
    );
  }

  /**
   * Identified local-array writes: the compiled-client native slice, ordinary
   * analysis of server-tier callables, and the linked analysis context used by
   * analyzeLinkedModuleFacts (including server route projection). Generic
   * final-expression callable analysis and other injected declaration analysis
   * stay outside this admission. `isCallableMode()` is not the discriminator:
   * both generic callable analysis and linked analysis set it.
   */
  private admitsIdentifiedLocalArrayWrites(): boolean {
    if (this.admitsCompiledClientNativeSlice() || this.host.isLinkedAnalysis()) return true;
    return !this.host.isCallableMode() && this.host.isServerModuleOwner(this.def.owner);
  }

  /**
   * Stamp a source-site identity on a freshly allocated local array/object so
   * later aliases share member writes. Distinct literals stay distinct.
   * Module initialization stamps before a callable owner is active because
   * compiled-client and linked functions may later mutate the same container.
   * The write gates still decide whether that later owner may use the identity.
   */
  private stampLocalContainer(
    node: NormNode,
    value: Extract<Abs, { t: "struct" }>,
  ): Extract<Abs, { t: "struct" }> {
    if (value.shape === "array") {
      if (!this.moduleLevel && !this.admitsIdentifiedLocalArrayWrites()) return value;
    } else if (value.shape === "object") {
      if (!this.moduleLevel && !this.admitsObjectWritesTo([value])) return value;
    } else {
      return value;
    }
    if (value.containerId !== undefined) return value;
    return structAbs(
      value.fields,
      value.complete,
      value.residual,
      value.shape,
      value.brand,
      this.stableLoc(node, "local-container", `${value.shape}-lit`),
      value.classMark,
    );
  }

  /**
   * A value written into a container held by a module binding is not seen by
   * other definitions, which start from the module's initial environment. It
   * must be discardable like a module-let write; otherwise a retained
   * callback's authority would disappear.
   */
  private discardIntoModuleContainer(containerId: LocId, value: Abs): void {
    if (!this.host.discardsModuleContainerWrites()) return;
    const binding = this.host.moduleContainerBinding(containerId);
    if (binding !== undefined) this.assertModuleCellValueDiscardable(value, binding);
  }

  /** Strong-update every alias of one identified local container. */
  private rewriteIdentifiedLocalContainer(
    containerId: LocId,
    next: Abs,
    store = this.store,
    propagate = true,
  ): boolean {
    let changed = false;
    for (const loc of [...store.keys()]) {
      const before = store.get(loc);
      if (before === undefined) continue;
      const rewritten = rewriteLocalContainerAbs(before, containerId, next);
      if (absKey(rewritten) === absKey(before)) continue;
      changed = true;
      store.set(loc, rewritten);
      if (propagate && store === this.store) this.propagateSequentialWrite(loc, rewritten);
    }
    return changed;
  }

  /** Rewrite every owned-draft identity present in `root` through live aliases. */
  private rewriteOwnedDraftTree(root: Abs): void {
    const byId = new Map<LocId, Abs>();
    collectOwnedDraftsByContainerId(root, byId);
    for (const [id, value] of byId) {
      this.rewriteIdentifiedLocalContainer(id, value);
    }
  }

  /**
   * After a helper mutates an owned-draft argument, rewrite the caller's
   * aliases of those identities. Bounded to native store draft/proxy trees.
   */
  private rewriteOwnedDraftArgs(args: readonly Abs[], summary: FnSummary): void {
    const argIds = new Set<LocId>();
    for (const arg of args) collectOwnedDraftIds(arg, argIds);
    if (argIds.size === 0) return;
    const byId = new Map<LocId, Abs>();
    collectOwnedDraftsByContainerId(summary.firstParamValue, byId);
    for (const value of summary.postStore.values()) {
      collectOwnedDraftsByContainerId(value, byId);
    }
    collectOwnedDraftsByContainerId(summary.returns, byId);
    for (const id of argIds) {
      const next = byId.get(id);
      if (next !== undefined) this.rewriteIdentifiedLocalContainer(id, next);
    }
  }

  /** Receiver writes must reach caller aliases even outside the method's captures. */
  private rewriteReceiverAliases(
    fn: FnAbs,
    before: ReadonlyMap<LocId, Abs>,
    store = this.store,
    propagate = true,
  ): boolean {
    const loc = fn.caps.get(THIS_BINDING);
    if (loc === undefined) return false;
    const value = store.get(loc) ?? BOTTOM;
    if (absKey(value) === absKey(before.get(loc) ?? BOTTOM)) return false;
    const containers = new Map<LocId, Abs>();
    const pending = [value];
    const seen = new Set<Abs>();
    while (pending.length > 0) {
      const atom = pending.pop()!;
      if (seen.has(atom)) continue;
      seen.add(atom);
      chargeAbstractValueWork();
      if (atom.t === "alt") pending.push(...atom.alts);
      else if (atom.t === "struct") {
        if (atom.containerId !== undefined)
          containers.set(
            atom.containerId,
            joinAbs(containers.get(atom.containerId) ?? BOTTOM, atom),
          );
        pending.push(...atom.fields.values(), atom.residual);
      }
    }
    let changed = false;
    for (const [id, container] of containers) {
      changed = this.rewriteIdentifiedLocalContainer(id, container, store, propagate) || changed;
    }
    return changed;
  }

  /**
   * A Solid fragment is an ordered array-like value. Every component-value
   * child executes in place, and nested render nodes retain their authority
   * so returning or embedding the fragment cannot hide effects.
   */
  private fragmentDescriptor(n: NormNodeOf<"Fragment">): Abs {
    const childFields = new Map<string, Abs>();
    const count = Fragment.contentChildCount(n);
    for (let index = 0; index < count; index++) {
      const child = Fragment.contentChild(n, index);
      if (child.kind === "JsxText" || child.kind === "PropRead") {
        childFields.set(String(index), PLAIN);
        continue;
      }
      const value = this.expr(child);
      this.observe(value);
      childFields.set(String(index), value);
    }
    return structAbs(childFields, true, BOTTOM, "array");
  }

  private indexAbs(obj: Abs, keyNode: NormNode): Abs {
    if (!this.host.hasClasses()) return this.indexAbsAtom(obj, keyNode);
    return this.readMember(obj, literalKeyText(keyNode) ?? null, keyNode, (atom) =>
      this.indexAbsAtom(atom, keyNode),
    );
  }

  private indexAbsAtom(obj: Abs, keyNode: NormNode): Abs {
    if (obj.t === "alt") {
      return joinAbs(...flattenAlts(obj).map((a) => this.indexAbsAtom(a, keyNode)));
    }
    if (obj.t === "unknown") return this.readCallbackData(obj);
    if (obj.t === "unknown-arg") {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: unknown future callback argument used for index authority extraction`,
      );
    }
    if (obj.t === "unknown-throw") return { t: "unknown-throw", path: [...obj.path, "*"] };
    if (obj.t === "cap") return { t: "cap", path: [...obj.path, "*"], tier: "envelope" };
    if (obj.t === "unresolved") {
      this.rejectModuleCellCode(obj);
      return obj; // free-root taint survives index
    }
    if (obj.t === "bound-effect") return obj;
    if (
      nativeMapCell(obj) !== undefined ||
      (obj.t === "ctor" && obj.name === "Array") ||
      (obj.t === "foreign" &&
        obj.specifier === LOCAL_CONSUMER_SPECIFIER &&
        (obj.imported === "array-from" || obj.imported.startsWith("native-map:")))
    ) {
      if (keyNode.kind === "StrLit") return this.memberAtom(obj, StrLit.value(keyNode), "exact");
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: dynamic native collection property is outside the analyzable slice`,
      );
    }
    if (collectionPromiseAdapter(obj) !== undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: Promise adapter property cannot be analyzed`,
      );
    }
    if (isCollectionPromiseMethod(obj)) {
      if (keyNode.kind === "StrLit") return this.memberAtom(obj, StrLit.value(keyNode), "exact");
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: dynamic Promise method property cannot be analyzed`,
      );
    }
    if (isCollectionPromise(obj)) {
      return keyNode.kind === "StrLit"
        ? this.memberAtom(obj, StrLit.value(keyNode), "exact")
        : UNKNOWN;
    }
    if (obj.t === "foreign") {
      const literalKey = literalKeyText(keyNode);
      if (isForeignNamespace(obj) && literalKey !== undefined) {
        return { t: "foreign", specifier: obj.specifier, imported: literalKey };
      }
      this.emitForeign(obj); // indexed read: getter / proxy trap, as for member
      return obj;
    }
    if (obj.t === "fn") return this.linkedClassRead(obj) ?? joinAbs(obj, UNDEF);
    if (obj.t === "struct") {
      if (obj.shape === "open-client-prop") {
        // Only a static key remains inside the admitted nested-prop slice.
        // Dynamic computed paths retain the existing local-container refusal.
        return keyNode.kind === "StrLit" || keyNode.kind === "NumLit"
          ? openClientPropAbs()
          : UNKNOWN;
      }
      const literalKey = literalKeyText(keyNode);
      if (literalKey !== undefined) {
        this.detachRelaxedMember(obj, literalKey);
        return this.structMember(obj, literalKey);
      }
      // Dynamic index: join all known fields + residual + missing/undefined.
      // FILE (COMMENT): a computed key naming a native member (`xs[k](cb)`, `k` = `reduceRight`)
      // reads no member here, so unit analysis loses `cb`. The route's callable analysis keeps it.
      const parts: Abs[] = [...obj.fields.values()];
      if (obj.residual.t !== "bottom") parts.push(obj.residual);
      parts.push(UNDEF);
      for (const v of obj.fields.values()) this.observe(v);
      if (obj.residual.t !== "bottom") this.observe(obj.residual);
      return joinAbs(...parts);
    }
    return unshapedMember(obj);
  }

  /** `key` of a struct. On a native tier a member the engine serves is defined, not absent. */
  private structMember(obj: Extract<Abs, { t: "struct" }>, key: string): Abs {
    const value = structAtKey(obj, key);
    return !obj.fields.has(key) &&
      this.admitsNativeArrayCallbacks() &&
      (isRelaxedMemberName(obj.shape, key) ||
        (obj.shape === "array" && NATIVE_ONLY_ARRAY_METHODS.has(key)))
      ? joinAbs(value, PLAIN)
      : value;
  }

  /**
   * FILE (COMMENT): the same holds for a modelled member (`const f = [ctx].at`), which this does not
   * escape on any tier, so the value `f` returns has no capability effect and the narrowed route
   * does not hold it.
   *
   * A relaxed member read as a value stays bound to its receiver in the interpreter, and may run
   * wherever the value goes: the receiver escapes as `this`, as for a call the analysis cannot read.
   * The callable analysis, which does not select per executor, treats every native tier so.
   */
  private detachRelaxedMember(obj: Abs, key: string): void {
    if (!activeRelaxedMembers && !this.admitsNativeArrayCallbacks()) return;
    const receivers = flattenAlts(obj).filter(
      (atom) =>
        atom.t === "struct" && !atom.fields.has(key) && isRelaxedMemberName(atom.shape, key),
    );
    if (receivers.length > 0) this.escapeMethodReceiver("detached-member", joinAbs(...receivers));
  }

  private rejectTdz(name: string, kind: "read" | "assignment"): never {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${this.def.name}: temporal dead zone ${kind} of '${name}'`,
      { name },
    );
  }

  private checkTdz(name: string, v: Abs, kind: "read" | "assignment"): void {
    if (v.t === "tdz" || mayTdz(v)) this.rejectTdz(name, kind);
  }

  /**
   * Ordinary analysis preflights top-level declaration values for authority
   * provenance; it does not execute the module. A same-scope forward read can
   * only be the pre-collected binding's TDZ value, never an ambient authority.
   * Keep callable-module execution and every function/block walk strict.
   */
  private isInertOrdinaryModuleTdz(v: Abs): boolean {
    if (!(this.moduleLevel && !this.host.isCallableMode() && v.t === "tdz")) {
      return false;
    }
    this.inertOrdinaryModuleTdzUsed = true;
    return true;
  }

  private ident(name: string): Abs {
    // Strict code cannot bind `arguments`, so the name is always the activation's
    // `arguments` object, which the analysis does not model. Client code refuses
    // it as an unresolved reference at normalization; server code refuses here.
    if (name === "arguments") {
      throw new EffectsRejectError(
        "KST_UNRESOLVED_IDENTIFIER",
        `unresolved identifier arguments in function ${this.def.name}: the arguments object is not supported; declare a rest parameter`,
        {
          name,
          diagnostic: {
            fault: "user",
            repair: { id: "declare-element-reference", params: { name } },
          },
        },
      );
    }
    // Lexical shadow: parameter / local / capture wins over module fn / ambient.
    if (this.envHas(name)) {
      const stored = this.envGet(name)!;
      if (this.isInertOrdinaryModuleTdz(stored)) return PLAIN;
      // Top-level statements initialize a module binding once and in order, so a later top-level
      // read's TDZ alternative is a stale snapshot, joined back by a call earlier in the module.
      const v =
        this.moduleLevel && stored.t === "alt" && this.envLoc(name) === this.host.moduleLoc(name)
          ? joinAbs(...flattenAlts(stored).filter((atom) => atom.t !== "tdz"))
          : stored;
      this.checkTdz(name, v, "read");
      // A module-level let is an implicit entity even when live-cell-captured.
      if (this.host.isModuleMutable(name)) {
        this.emit("reads", `module:${name}`, "exact");
      }
      return v;
    }
    // Module-local function (ordinary analyzeModule without live module store).
    if (this.host.fnDef(name)?.public) {
      const loc = this.host.moduleLoc(name);
      if (loc !== undefined) {
        const v = this.host.moduleStoreGet(loc) ?? this.store.get(loc);
        if (v) {
          if (this.isInertOrdinaryModuleTdz(v)) return PLAIN;
          this.checkTdz(name, v, "read");
          return v;
        }
      }
      return { t: "fn", id: name, caps: new Map() };
    }
    if (this.host.isModuleMutable(name)) {
      this.emit("reads", `module:${name}`, "exact"); // implicit entity, read edge
      return PLAIN;
    }
    // Module location in callable mode (non-fn binding).
    const mloc = this.host.moduleLoc(name);
    if (mloc !== undefined) {
      // Prefer walk store (may have been updated), else module store.
      const v = this.store.get(mloc) ?? this.host.moduleStoreGet(mloc);
      if (v !== undefined) {
        this.checkTdz(name, v, "read");
        return v;
      }
    }
    // Top-level non-function declaration shadows ambient (const x = 1; … x()).
    if (this.host.isModuleNonFn(name)) return PLAIN;
    // Imported parametric project function: instantiated at each call.
    const projectFunction = this.host.lookupProjectFunction(name, this.def.owner);
    if (projectFunction !== undefined) return { t: "fn", id: projectFunction, caps: new Map() };
    // Linker-resolved callable import. It carries lexical identity only; linked
    // projection resolves the exact slot and supplies transitive effects.
    const linkedImport = this.host.lookupLinkedImport(name);
    if (linkedImport !== undefined) {
      if (linkedImport.kind === "plain") return PLAIN;
      // Project-callable analysis charges the declaring module's row of the value to this reader;
      // what the value holds runs elsewhere, so it stays out of this module's state.
      if (linkedImport.kind === "value") return unchargedFrom(name);
      if (linkedImport.kind === "unsupported" || linkedImport.kind === "cell") {
        return { t: "unresolved", name };
      }
      return { t: "fn", id: linkedImportFnId(linkedImport.local), caps: new Map() };
    }
    // Publisher-minted capability import: the import binding starts at the
    // same cap path the legacy `ctx.<capability>` member walk produced.
    const capabilityImport = this.host.lookupCapabilityImport(name);
    const collectionImport = this.host.lookupCollectionOperation(name);
    if (collectionImport?.operation === "transaction") return DB_TRANSACTION_CAP;
    if (capabilityImport) {
      const capability: Abs = {
        t: "cap",
        path: capabilityImport.path,
        tier: "exact",
      };
      if (capabilityImport.namespaceExport === undefined) return capability;
      const members = new Map<string, Abs>([[capabilityImport.namespaceExport, capability]]);
      if (capabilityImport.namespaceExport === "currentUser") {
        members.set("asSystem", AS_SYSTEM_CAP);
      }
      if (collectionImport?.operation === "*") {
        for (const operation of COLLECTION_OPERATION_NAMES) {
          members.set(operation, {
            t: "cap",
            path: ["db", "collection", operation],
            tier: "entity",
          });
        }
        members.set("transaction", DB_TRANSACTION_CAP);
      }
      return structAbs(members, true, BOTTOM, "object");
    }
    if (collectionImport !== undefined) {
      if (collectionImport.operation !== "*") {
        return { t: "cap", path: ["db", "collection", collectionImport.operation], tier: "entity" };
      }
      return structAbs(
        new Map<string, Abs>([
          ...COLLECTION_OPERATION_NAMES.map((operation): [string, Abs] => [
            operation,
            { t: "cap", path: ["db", "collection", operation], tier: "entity" },
          ]),
          ["transaction", DB_TRANSACTION_CAP],
        ]),
        true,
        BOTTOM,
        "object",
      );
    }
    // Generated-schema tables and admitted Drizzle operators are data, not
    // ambient authority or opaque foreign calls. The syntax decoder consumes
    // their identity; ordinary value evaluation remains plain.
    if (this.host.lookupTableImport(name) !== undefined) return PLAIN;
    if (this.host.lookupDrizzleOperator(name) !== undefined) return PLAIN;
    // Directly imported package binding: module scope, so every lexical
    // and top-level declaration above has already had its chance to shadow it.
    const foreign = this.host.lookupForeign(name);
    if (foreign) return { t: "foreign", specifier: foreign.specifier, imported: foreign.imported };
    const binding = this.host.lookupBinding(name);
    if (binding) return { t: "bound-effect", effect: binding };
    if (
      name === "Promise" &&
      (this.host.isOpenClientOwner(this.def.owner) || this.host.isServerModuleOwner(this.def.owner))
    ) {
      return PROMISE_CTOR;
    }
    if (this.admitsNativeArrayCallbacks()) {
      if (name === "Map") return MAP_CTOR;
      if (name === "Array") return ARRAY_CTOR;
    }
    if (this.host.isPlainGlobal(name)) return PLAIN;
    // Global `undefined` is its own atom, not PLAIN and not `unknown-arg`.
    // A lexical or module binding of the same name already returned above.
    // Do not reuse `unknown-arg` — member already rejects that with KST_UNSUPPORTED_SOURCE_FORM.
    if (name === "undefined") return UNDEF;
    // The linker and interpreter share this exact lexical-root roster. Linked
    // callable analysis must not reinterpret an admitted deterministic root as
    // an undeclared call. Set keeps a ctor identity so aliases still model its
    // collection result; the remaining roots are plain, authority-free values.
    if (name === "Set") return SET_CTOR;
    if (DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name)) return PLAIN;
    if (
      this.host.isOpenClientOwner(this.def.owner) &&
      OPEN_CLIENT_AMBIENT_OBJECT_NAMES.has(name) &&
      !this.host.isLexicallyBoundName(name)
    ) {
      return openClientPropAbs();
    }
    // Free name: ordinary analysis stays plain; callable analysis tracks
    // unresolved so a free call root can reject with KST_AMBIENT_AUTHORITY_FORBIDDEN rather than vanish.
    if (this.host.rejectsFreeCallRoots()) return { t: "unresolved", name };
    return PLAIN;
  }

  // -------------------------------------------------------------------------
  // Classes
  // -------------------------------------------------------------------------

  /** A fresh receiver of class `name`, identified under this walk's tier gate. */
  private freshClassReceiver(name: string): Abs {
    const info = this.host.classInfo(name)!;
    return this.stampLocalContainer(
      info.node,
      structAbs(new Map(), true, BOTTOM, "object", undefined, undefined, name),
    );
  }

  /** The value of the class named by a mark or construction def. */
  private classValue(name: string): Abs {
    return this.host.classFnAbs(classCtorId(name));
  }

  private classOfAtom(atom: Abs): ClassInfo | undefined {
    return atom.t === "fn" ? this.host.classOfCtor(atom.id) : undefined;
  }

  /**
   * A value that may be an authored-class instance whose class the analysis
   * lost (read back from a parameter, server result or code it cannot read).
   * Member access on it by a name some class declares runs every authored
   * member of that name.
   */
  private isUnmarkedCandidate(atom: Abs): boolean {
    switch (atom.t) {
      case "plain":
      case "unknown":
      case "unknown-throw":
        return true;
      case "foreign":
        return atom.specifier !== LOCAL_CONSUMER_SPECIFIER;
      case "struct":
        return (
          atom.classMark === undefined &&
          (atom.shape === "object" ||
            atom.shape === "owned-draft" ||
            atom.shape === "open-client-prop") &&
          atom.brand !== "element" &&
          atom.brand !== "element-attrs" &&
          atom.brand !== "open-arg-tail"
        );
      default:
        return false;
    }
  }

  /**
   * The receiver an unmarked candidate supplies to a member run by name: an
   * object is itself; any other value is an instance the analysis cannot see,
   * modelled as a container code it cannot read holds (writes admit and escape).
   */
  private byNameReceiver(atoms: readonly Abs[], site: NormNode): Abs {
    return joinAbs(
      ...atoms.map((atom) =>
        atom.t === "struct"
          ? atom
          : structAbs(
              new Map(),
              false,
              UNKNOWN,
              "object",
              "foreign-held",
              this.stableLoc(site, "class-unknown-receiver", "class-unknown-receiver"),
            ),
      ),
    );
  }

  /** Member function values with `this` bound to a per-site receiver cell (joined). */
  private boundClassMembers(
    site: NormNode,
    calls: ReadonlyArray<{ readonly id: string; readonly receiver: Abs }>,
  ): Abs[] {
    const siteKey = this.host.sourceSite(site, "class-member");
    return calls.map(({ id, receiver }) => {
      const fn = this.host.classFnAbs(id);
      const def = this.host.fnDef(id);
      if (def === undefined || !functionUsesThis(def)) return fn;
      const loc = this.host.allocRegionLoc(
        this.locContext,
        `${siteKey}:class-receiver:${id}`,
        THIS_BINDING,
      );
      this.store.set(loc, joinAbs(this.store.get(loc) ?? BOTTOM, receiver));
      this.declared.add(loc);
      return { ...fn, caps: new Map([...fn.caps, [THIS_BINDING, loc]]) };
    });
  }

  /**
   * Run class members, each on its receiver, as one may-call: the state
   * joins with the path where none runs.
   */
  private invokeClassMembers(
    site: NormNode,
    calls: ReadonlyArray<{ readonly id: string; readonly receiver: Abs }>,
    args: readonly Abs[],
    restArgs: Abs = BOTTOM,
  ): Abs {
    if (calls.length === 0) return BOTTOM;
    const callee = joinAbs(...this.boundClassMembers(site, calls));
    const pre = this.cloneState();
    const ret = this.dispatchCall(site, site, callee, [], null, null, {
      args: [...args],
      unknownArity: restArgs.t !== "bottom",
      residual: restArgs,
    });
    this.restoreState(this.joinWalkState(this.cloneState(), pre));
    return ret;
  }

  /** Members of `role` named `key` (any key when null) run on unmarked candidates. */
  private byNameCalls(
    atoms: readonly Abs[],
    key: string | null,
    role: ClassMemberRole,
    site: NormNode,
  ): Array<{ id: string; receiver: Abs }> {
    const candidates = atoms.filter((atom) => this.isUnmarkedCandidate(atom));
    if (candidates.length === 0) return [];
    const ids = this.host.classMembersNamed(key, role);
    if (ids.length === 0) return [];
    const receiver = this.byNameReceiver(candidates, site);
    return ids.map((id) => ({ id, receiver }));
  }

  private computedClassAccess(): never {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${this.def.name}: a computed member of a class instance or class cannot be analyzed`,
    );
  }

  private classPrototypeRead(): never {
    throw new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      `${this.def.name}: a class prototype is readable only as Object.setPrototypeOf(this, X.prototype)`,
    );
  }

  /** `key` of an instance of its marked class; a getter found is queued on `getters`. */
  private instanceRead(
    atom: Extract<Abs, { t: "struct" }>,
    key: string | null,
    getters: Array<{ id: string; receiver: Abs }>,
  ): Abs {
    if (key === null) this.computedClassAccess();
    if (atom.fields.has(key)) return structAtKey(atom, key);
    // Own members a holder added may shadow the prototype.
    const added = atom.complete ? BOTTOM : atom.residual;
    if (key === "constructor") return joinAbs(this.classValue(atom.classMark!), added);
    const found = this.host.classLookup(atom.classMark!, key, false);
    if (found === undefined) return structAtKey(atom, key);
    if (found.kind === "host") return UNKNOWN;
    if (found.kind === "static-field") return UNKNOWN;
    if (found.slot.method !== undefined) {
      return joinAbs(this.host.classFnAbs(found.slot.method), added);
    }
    if (found.slot.get !== undefined) getters.push({ id: found.slot.get, receiver: atom });
    return joinAbs(found.slot.get === undefined ? UNDEF : BOTTOM, added);
  }

  /** `key` of a class value: a static field, method or accessor, or a function property. */
  private staticRead(
    atom: FnAbs,
    info: ClassInfo,
    key: string | null,
    getters: Array<{ id: string; receiver: Abs }>,
  ): Abs {
    if (key === null) this.computedClassAccess();
    if (key === "prototype") this.classPrototypeRead();
    const held = atom.foreignHeld ? UNKNOWN : BOTTOM;
    const found = this.host.classLookup(info.name, key, true);
    if (found === undefined || found.kind === "host") {
      // The class function's own `name` and `length` precede its heritage.
      if (key === "name" || key === "length") return joinAbs(PLAIN, held);
      if (found?.kind === "host") {
        // A static of the heritage (an imported class's static method, field or getter) is that
        // heritage's code, which the class's own row charges through its `super(...)`.
        this.host.recordLinkedCall(this.def.name, classCtorId(info.name), "direct-call");
        return UNKNOWN;
      }
      // `call`, `apply`, `bind` and other function properties keep the class.
      return joinAbs(atom, held);
    }
    if (found.kind === "static-field") {
      const loc = this.host.staticFieldLoc(found.className, key);
      return joinAbs(this.store.get(loc) ?? this.host.moduleStoreGet(loc) ?? UNDEF, held);
    }
    if (found.slot.method !== undefined) {
      return joinAbs(this.host.classFnAbs(found.slot.method), held);
    }
    if (found.slot.get !== undefined) getters.push({ id: found.slot.get, receiver: atom });
    return joinAbs(found.slot.get === undefined ? UNDEF : BOTTOM, held);
  }

  /**
   * Read `key` (null: a computed key) from every atom of `obj`: an instance
   * or class through its class, any other atom through `base`. Getters run
   * on their receivers; on an unmarked candidate every authored getter of
   * the name runs.
   */
  private readMember(obj: Abs, key: string | null, site: NormNode, base: (atom: Abs) => Abs): Abs {
    const results: Abs[] = [];
    const getters: Array<{ id: string; receiver: Abs }> = [];
    const atoms = flattenAlts(obj);
    for (const atom of atoms) {
      const info = this.classOfAtom(atom);
      if (atom.t === "struct" && atom.classMark !== undefined) {
        results.push(this.instanceRead(atom, key, getters));
      } else if (info !== undefined && atom.t === "fn") {
        results.push(this.staticRead(atom, info, key, getters));
      } else {
        results.push(base(atom));
      }
    }
    getters.push(...this.byNameCalls(atoms, key, "get", site));
    results.push(this.invokeClassMembers(site, getters, []));
    // A method of the name, bound to the value: called in place or detached.
    results.push(...this.boundClassMembers(site, this.byNameCalls(atoms, key, "method", site)));
    return joinAbs(...results);
  }

  /** The receiver of the current class code. */
  private currentReceiver(): Abs {
    const receiver = this.envGet(THIS_BINDING);
    if (receiver === undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: super outside a class receiver`,
      );
    }
    return receiver;
  }

  /** `super.key` / `super[key]`: the home class's heritage chain, on the current receiver. */
  private superRead(superNode: NormNode, key: string | null, site: NormNode): Abs {
    const home = this.host.superHome(superNode);
    if (home === undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: super outside a class member`,
      );
    }
    if (key === null) this.computedClassAccess();
    const info = this.host.classInfo(home.className)!;
    const base = this.host.classBase(info);
    // Past the authored chain: a host heritage, `Object.prototype` or `Function.prototype`.
    if (base === undefined) return UNKNOWN;
    const receiver = this.currentReceiver();
    const getters: Array<{ id: string; receiver: Abs }> = [];
    let value: Abs;
    const found = this.host.classLookup(base.name, key, home.static);
    if (found === undefined) value = UNDEF;
    else if (found.kind === "host") value = UNKNOWN;
    else if (found.kind === "static-field") {
      const loc = this.host.staticFieldLoc(found.className, key);
      value = this.store.get(loc) ?? this.host.moduleStoreGet(loc) ?? UNDEF;
    } else if (found.slot.method !== undefined) {
      value = this.host.classFnAbs(found.slot.method);
    } else {
      if (found.slot.get !== undefined) getters.push({ id: found.slot.get, receiver });
      value = found.slot.get === undefined ? UNDEF : BOTTOM;
    }
    return joinAbs(value, this.invokeClassMembers(site, getters, []));
  }

  /**
   * `super(...)`: an authored base constructs on the same receiver; a heritage
   * the analysis cannot read (`Error`, an imported class) receives the
   * receiver as `this`, so it escapes and is held foreign. `this` becomes
   * the result, then the home class's fields initialize.
   */
  private superCall(
    site: NormNode,
    info: ClassInfo,
    args: { args: Abs[]; unknownArity: boolean; residual: Abs },
  ): Abs {
    if (this.def.classCtor !== info.name) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: super(...) outside its constructor body cannot be analyzed`,
      );
    }
    const receiver = this.currentReceiver();
    const base = this.host.classBase(info);
    let result: Abs;
    if (base !== undefined) {
      const loc = this.stableLoc(site, THIS_BINDING, `super:${base.ctorId}`);
      this.store.set(loc, receiver);
      this.declared.add(loc);
      const fn = this.host.classFnAbs(base.ctorId);
      result = this.dispatchCall(
        site,
        site,
        { ...fn, caps: new Map([...fn.caps, [THIS_BINDING, loc]]) },
        [],
        null,
        null,
        args,
      );
    } else {
      const heritage = info.heritage!;
      const heritageValue = this.expr(heritage);
      if (flattenAlts(heritageValue).some((atom) => this.classOfAtom(atom) !== undefined)) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: a class extends an authored class only by its declared name`,
        );
      }
      this.callEvaluated(site, heritage, heritageValue, [], null, null, args);
      this.escapeMethodReceiver(this.host.sourceSite(site, "super-receiver"), receiver);
      result = this.currentReceiver();
    }
    this.envSet(THIS_BINDING, result);
    this.initClassFields(info);
    return this.currentReceiver();
  }

  /** Define each instance field on the receiver, in order, with define semantics. */
  private initClassFields(info: ClassInfo): void {
    const hidden = this.scopes.splice(this.classFieldScopeDepth);
    try {
      for (const field of info.instanceFields) {
        const init = ClassField.value(field);
        const value = init === undefined ? UNDEF : this.expr(init);
        this.defineReceiverField(ClassField.key(field), value);
      }
      // A symbol-keyed field is reached only through iteration, a computed read (refused) or a
      // foreign holder: its value escapes. Field order across the two kinds does not matter here,
      // since neither reads the other.
      for (const field of info.computedFields) {
        const init = ClassComputedField.value(field);
        if (init !== undefined) this.escapeAbs(this.expr(init), "foreign-data");
      }
    } finally {
      this.scopes.push(...hidden);
    }
  }

  /** An own data property on every receiver container; a foreign holder's receives it too. */
  private defineReceiverField(key: string, value: Abs): void {
    this.observe(value);
    const updates = new Map<LocId, Abs>();
    const atoms = flattenAlts(this.currentReceiver());
    for (const atom of atoms) {
      if (atom.t !== "struct" || atom.containerId === undefined) {
        localContainerWriteReject(this.def.name);
      }
      const fields = new Map(atom.fields);
      fields.set(key, isForeignHeld(atom) ? joinAbs(value, UNKNOWN) : value);
      const next = copyStruct(atom, fields);
      updates.set(
        atom.containerId,
        joinAbs(
          updates.get(atom.containerId) ?? BOTTOM,
          atoms.length > 1 ? joinAbs(atom, next) : next,
        ),
      );
    }
    for (const [id, next] of updates) {
      this.discardIntoModuleContainer(id, value);
      this.rewriteIdentifiedLocalContainer(id, next);
    }
    if (atoms.some(isForeignHeld)) this.escapeAbs(value, "foreign-data");
    this.recloseAndReprobe();
  }

  /**
   * `Object.setPrototypeOf(target, X.prototype)` with `X` an authored class
   * re-marks each target container as `X`. Undefined when the call has
   * another shape.
   */
  private setPrototypeOfClass(n: NormNode): Abs | undefined {
    if (!Call.is(n) || !this.host.hasClasses()) return undefined;
    const callee = Call.callee(n);
    const args = Call.args(n);
    const calleeObject = callee.kind === "Member" ? Member.object(callee) : undefined;
    if (
      callee.kind !== "Member" ||
      Member.name(callee) !== "setPrototypeOf" ||
      calleeObject?.kind !== "Ident" ||
      Ident.name(calleeObject) !== "Object" ||
      this.envHas("Object") ||
      this.host.bindsModuleName("Object") ||
      args.length !== 2 ||
      args[1]!.kind !== "Member" ||
      Member.name(args[1]!) !== "prototype"
    ) {
      return undefined;
    }
    const target = this.expr(args[0]!);
    const classes = flattenAlts(this.expr(Member.object(args[1]!)));
    const infos = classes.map((atom) => this.classOfAtom(atom));
    if (infos.length !== 1 || infos[0] === undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: Object.setPrototypeOf to a prototype other than one authored class`,
      );
    }
    const mark = infos[0].name;
    const updates = new Map<LocId, Abs>();
    for (const atom of flattenAlts(target)) {
      if (atom.t !== "struct" || atom.containerId === undefined || atom.shape !== "object") {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: Object.setPrototypeOf on a value other than a local object`,
        );
      }
      const next = structAbs(
        atom.fields,
        atom.complete,
        atom.residual,
        atom.shape,
        atom.brand,
        atom.containerId,
        mark,
      );
      updates.set(atom.containerId, joinAbs(updates.get(atom.containerId) ?? BOTTOM, next));
    }
    for (const [id, next] of updates) this.rewriteIdentifiedLocalContainer(id, next);
    this.recloseAndReprobe();
    return joinAbs(...updates.values());
  }

  private member(obj: Abs, prop: string, tier: Tier, site?: NormNode): Abs {
    if (!this.host.hasClasses()) return this.memberAtom(obj, prop, tier);
    return this.readMember(obj, prop, site ?? this.classSiteNode(`member:${prop}`), (atom) =>
      this.memberAtom(atom, prop, tier),
    );
  }

  /**
   * Engine code (`Number`, `Math.max`, `Object.assign`, `Promise.resolve`,
   * `JSON.stringify`, a built-in method) given a value whose class was lost,
   * as the receiver, an argument or nested in one, may convert it, resolve
   * it, serialize it or read and write its accessors: every authored
   * `toString`, `valueOf`, `then`, `toJSON`, getter and setter runs on it.
   * Code the analysis cannot read may run any authored member on it. A
   * marked instance escapes to both, which runs its own chain.
   */
  private classArgumentProtocols(
    callee: Abs,
    receiver: Abs | null,
    evaluated: { args: Abs[]; unknownArity: boolean; residual: Abs },
    site: NormNode,
  ): void {
    if (!this.host.hasClasses()) return;
    let engine = false;
    let opaque = false;
    for (const atom of flattenAlts(callee)) {
      if (
        atom.t === "foreign" ||
        atom.t === "unknown" ||
        atom.t === "unknown-throw" ||
        (atom.t === "fn" && this.host.fnDef(atom.id) === undefined)
      ) {
        opaque = true;
      } else if (
        atom.t === "plain" ||
        atom.t === "ctor" ||
        atom.t === "bool" ||
        atom.t === "unresolved"
      ) {
        engine = true;
      }
    }
    if (!engine && !opaque) return;
    const nested: Abs[] = [];
    const pending: Abs[] = [...evaluated.args, evaluated.residual];
    if (receiver !== null) pending.push(receiver);
    const seen = new Set<Abs>();
    while (pending.length > 0) {
      for (const atom of flattenAlts(pending.pop()!)) {
        if (seen.has(atom)) continue;
        seen.add(atom);
        nested.push(atom);
        if (atom.t === "struct" && atom.classMark === undefined) {
          pending.push(...atom.fields.values(), atom.residual);
        }
      }
    }
    const calls: Array<{ id: string; receiver: Abs }> = [];
    if (opaque) {
      for (const role of ["method", "get", "set"] as const) {
        calls.push(...this.byNameCalls(nested, null, role, site));
      }
    } else {
      for (const key of ["toString", "valueOf", "then", "toJSON"]) {
        calls.push(...this.byNameCalls(nested, key, "method", site));
      }
      calls.push(...this.byNameCalls(nested, null, "get", site));
      calls.push(...this.byNameCalls(nested, null, "set", site));
    }
    // The engine and foreign code pass data they hold: unknown, of any arity.
    this.invokeClassMembers(site, dedupeClassCalls(calls), [], UNKNOWN);
  }

  /** ToPrimitive of a value whose class was lost: every authored `toString` and `valueOf`. */
  private convertByName(value: Abs, site: NormNode): void {
    const atoms = flattenAlts(value);
    for (const key of ["toString", "valueOf"]) {
      for (const role of ["get", "method"] as const) {
        this.invokeClassMembers(site, this.byNameCalls(atoms, key, role, site), []);
      }
    }
  }

  /** A deterministic call site for analyzer-initiated member invocations without a node. */
  private classSiteNode(tag: string): NormNode {
    return { kind: "Missing", atoms: [], children: [], id: `#class-site:${tag}` } as NormNode;
  }

  private memberAtom(obj: Abs, prop: string, tier: Tier): Abs {
    if (obj.t === "alt") {
      return joinAbs(...flattenAlts(obj).map((a) => this.memberAtom(a, prop, tier)));
    }
    if (obj.t === "unknown") return this.readCallbackData(obj);
    if (obj.t === "ctor" && obj.name === "Array" && prop === "from")
      return localConsumerAbs("array-from");
    const mapCell = nativeMapCell(obj);
    if (mapCell !== undefined) {
      if (prop === "size") return PLAIN;
      if (NATIVE_MAP_METHODS.has(prop))
        return localConsumerAbs(`native-map:${prop}`, { localStateLoc: mapCell });
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: native Map property ${prop} is outside the analyzable slice`,
      );
    }
    if (
      obj.t === "foreign" &&
      obj.specifier === LOCAL_CONSUMER_SPECIFIER &&
      (obj.imported === "array-from" || obj.imported.startsWith("native-map:"))
    ) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: native collection method adapter is outside the analyzable slice`,
      );
    }
    if (obj.t === "unknown-arg") {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: unknown future callback argument used for member authority extraction`,
      );
    }
    if (obj.t === "unknown-throw") return { t: "unknown-throw", path: [...obj.path, prop] };
    if (obj.t === "cap")
      return { t: "cap", path: [...obj.path, prop], tier: weakestTier(obj.tier, tier) };
    if (obj.t === "struct") {
      return obj.shape === "open-client-prop" ? openClientPropAbs() : this.structMember(obj, prop);
    }
    // Free-root / bound-effect / fn taint survives member access.
    if (obj.t === "unresolved") {
      this.rejectModuleCellCode(obj);
      return obj;
    }
    if (obj.t === "bound-effect") return obj;
    if (collectionPromiseAdapter(obj) !== undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: Promise adapter property cannot be analyzed`,
      );
    }
    if (isCollectionPromiseMethod(obj) && obj.t === "foreign") {
      if (prop === "call" || prop === "apply") return localConsumerAbs(`${obj.imported}:${prop}`);
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: Promise method property ${prop} cannot be analyzed`,
      );
    }
    if (isCollectionPromise(obj)) {
      return prop === "then" || prop === "catch" || prop === "finally"
        ? localConsumerAbs(`collection-promise:${prop}`)
        : UNKNOWN;
    }
    if (obj.t === "foreign") {
      // ESM namespace objects (`import * as Solid`) expose static exports as
      // own properties. Refine the imported name; do not charge a reach for the
      // namespace object itself. Ordinary foreign objects may still run getters.
      if (isForeignNamespace(obj)) {
        return { t: "foreign", specifier: obj.specifier, imported: prop };
      }
      this.emitForeign(obj);
      return obj;
    }
    if (obj.t === "fn") return this.linkedClassRead(obj) ?? joinAbs(obj, UNDEF);
    return unshapedMember(obj);
  }

  /**
   * A read from a linked class (`C.kind`, `C.make`, `C.prototype`) may run a static getter and
   * yields a static value. Both are the class's code, so the read uses the class, and the value
   * is a class member: calling or holding it uses the class too, never the class value itself.
   */
  private linkedClassRead(atom: FnAbs): Abs | undefined {
    const local = linkedImportLocal(atom.id);
    if (local === undefined) return undefined;
    // An unclassified linked callable may be a class.
    const kind = this.host.lookupLinkedImport(local)?.kind;
    if (kind !== "class" && kind !== undefined) return undefined;
    this.refuseUnchargedInProbe(atom);
    this.host.recordLinkedCall(this.def.name, atom.id, "direct-call");
    return { t: "fn", id: `${LINKED_CLASS_MEMBER_PREFIX}${local}`, caps: new Map() };
  }

  /**
   * `Assign` and `Update`. An update is the compound assignment of a number:
   * `x++` reads and writes `x` exactly as `x += 1` does.
   */
  private assign(n: NormNodeOf<"Assign"> | NormNodeOf<"Update">): Abs {
    const target = n.kind === "Update" ? Update.target(n) : Assign.target(n);
    const valueNode = n.kind === "Update" ? undefined : Assign.value(n);
    const op = n.kind === "Update" ? `${Update.op(n)[0]}=` : Assign.op(n);
    if (AssignArrayPattern.is(target) || AssignObjectPattern.is(target)) {
      // A destructuring assignment's value is its source; each leaf is a plain `=` write.
      const value = this.expr(valueNode!);
      this.assignPattern(target, value);
      return value;
    }
    // Evaluated once: a class setter and an ordinary write may both consume it.
    let rhs: Abs | undefined;
    const assignedValue = (): Abs =>
      (rhs ??= valueNode === undefined ? emptyStruct(true, "number") : this.expr(valueNode));
    return this.writeReference(target, op, assignedValue, valueNode !== undefined);
  }

  /**
   * A destructuring assignment, read in JavaScript's order per element: the leaf's reference (a
   * member leaf's object and key), then the element read, then the default, then the store. The
   * binding pattern of a declaration is the counterpart (`bindPattern`).
   */
  private assignPattern(target: NormNode, value: Abs): void {
    const leaf = (node: NormNode, read: () => Abs, def: NormNode | undefined): void => {
      // `writeReference` evaluates the reference before it asks for the value; once, as a class
      // setter and an ordinary write may both consume it.
      let written: Abs | undefined;
      const assigned = (): Abs => {
        if (written !== undefined) return written;
        const keyed = read();
        return (written =
          def === undefined || def.kind === "Missing"
            ? keyed
            : joinAbs(keyed, this.evalDefault(def, keyed)));
      };
      if (AssignArrayPattern.is(node) || AssignObjectPattern.is(node)) {
        this.assignPattern(node, assigned());
      } else if (Ident.is(node) || Member.is(node) || Index.is(node)) {
        this.writeReference(node, "=", assigned, true);
      } else {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unsupported assignment-pattern target kind '${node.kind}'`,
        );
      }
    };
    if (AssignArrayPattern.is(target)) {
      if (this.iteratedProtocol(value)) value = joinAbs(this.withoutClassIterators(value), UNKNOWN);
      AssignArrayPattern.elements(target).forEach((slot: NormNode, i) => {
        if (slot.kind === "Missing") return;
        if (AssignRest.is(slot)) {
          leaf(
            AssignRest.target(slot),
            () => this.stampRestContainer(slot, absArrayRest(value, i), "array"),
            undefined,
          );
        } else if (AssignDefault.is(slot)) {
          leaf(AssignDefault.target(slot), () => absAtIndex(value, i), AssignDefault.default(slot));
        } else {
          leaf(slot, () => absAtIndex(value, i), undefined);
        }
      });
      return;
    }
    if (!AssignObjectPattern.is(target)) return leaf(target, () => value, undefined);
    this.rejectModuleCellCode(value);
    const extracted = new Set<string>();
    for (const child of AssignObjectPattern.properties(target) as readonly NormNode[]) {
      if (AssignPatternProp.is(child)) {
        const key = AssignPatternProp.key(child);
        extracted.add(key);
        // Destructuring reads each key as a member access does: getters run.
        const read = (): Abs => {
          this.detachRelaxedMember(value, key);
          return this.readMember(value, key, child, (atom) =>
            atom.t === "struct" ? this.structMember(atom, key) : absAtKey(atom, key),
          );
        };
        leaf(AssignPatternProp.target(child), read, AssignPatternProp.default(child));
      } else if (AssignRest.is(child)) {
        leaf(
          AssignRest.target(child),
          () => this.stampRestContainer(child, absRest(value, extracted), "object"),
          undefined,
        );
      }
    }
  }

  /**
   * A write of `assignedValue()` through `op` into one reference (`Ident`, member or prop path).
   * The reference (a member target's object and key expression) is evaluated before
   * `assignedValue()` is.
   */
  private writeReference(
    target: NormNodeOf<"Ident" | "Member" | "PrivateMember" | "Index" | "PropRead">,
    op: string,
    assignedValue: () => Abs,
    hasValue: boolean,
  ): Abs {
    if (target.kind === "Ident") {
      const name = Ident.name(target);
      // Eager assignment before declarator (cell exists but not yet declared) rejects.
      if (this.envHas(name)) {
        const loc = this.envLoc(name)!;
        const moduleLoc = this.host.moduleLoc(name);
        if (moduleLoc === loc && !this.host.isModuleMutable(name)) {
          throw new EffectsRejectError(
            "KST_UNSUPPORTED_SOURCE_FORM",
            `${this.def.name}: assignment to immutable module binding '${name}'`,
            { name },
          );
        }
        if (!this.declared.has(loc)) {
          this.rejectTdz(name, "assignment");
        }
        // A source assignment never initializes a lexical declaration: VarDecl
        // evaluation does that directly. Any may-TDZ target is therefore an
        // eager pre-declaration assignment and must reject.
        const cur = this.envGet(name)!;
        if (op !== "=") this.checkTdz(name, cur, "read");
        else if (mayTdz(cur)) this.checkTdz(name, cur, "assignment");
        // `x++`, `x--` and arithmetic compound assignment convert the old
        // value exactly as the binary operator does (`valueOf`, `toString`).
        if (convertsOperands(op)) this.coerce(cur);
      } else {
        const mloc = this.host.moduleLoc(name);
        if (mloc !== undefined) {
          const cur = this.store.get(mloc) ?? this.host.moduleStoreGet(mloc);
          if (cur !== undefined && (cur.t === "tdz" || mayTdz(cur))) {
            // Module cell still TDZ (declaration not reached) → reject assignment.
            this.rejectTdz(name, "assignment");
          }
          if (cur !== undefined && convertsOperands(op)) this.coerce(cur);
        }
      }
      const value = assignedValue();
      if (hasValue && convertsOperands(op)) this.coerce(value);
      if (this.envHas(name) && this.host.isModuleMutable(name) && this.host.isCallableMode()) {
        if (this.host.discardsModuleContainerWrites() && this.holdsUncharged(value, false)) {
          this.assertModuleCellValueDiscardable(value, name);
        }
        // Callable analysis models top-level lets as live cells. Preserve the
        // assigned abstract value so retained callbacks can observe later
        // module-statement growth, while still publishing the module-state edges.
        this.envSet(name, value);
        if (op !== "=") this.emit("reads", `module:${name}`, "exact");
        this.emit("writes", `module:${name}`, "exact");
        this.recloseAndReprobe();
        return value;
      }
      // Ordinary module lets are effect channels, not value cells — even when
      // the cell is live in the module capture frame. Discard + PLAIN store.
      if (this.host.isModuleMutable(name)) {
        this.assertModuleCellValueDiscardable(value, name);
        if (op !== "=") this.emit("reads", `module:${name}`, "exact");
        this.emit("writes", `module:${name}`, "exact");
        this.observe(value);
        if (this.envHas(name)) {
          this.envSet(name, PLAIN);
        }
        // Discard may register an obligation; growth later re-probes.
        this.recloseAndReprobe();
        return PLAIN;
      }
      if (this.envHas(name)) {
        this.envSet(name, value); // local rebinding: alias
        this.recloseAndReprobe();
        return value;
      }
      // Module-level location assignment (callable mode top-level / capture).
      const mloc = this.host.moduleLoc(name);
      if (mloc !== undefined) {
        this.store.set(mloc, value);
        this.propagateSequentialWrite(mloc, value);
        this.recloseAndReprobe();
        return value;
      }
      this.observe(value);
      return PLAIN;
    }
    // Member/Index and contextual component PropRead targets. A PropRead target
    // carries `[root, ...receiverPath, finalKey]`; the final atom is not read
    // for plain `=`, while compound assignment reads it before the RHS.
    const contextualPropTarget = target.kind === "PropRead";
    const objectNode =
      target.kind === "Member"
        ? Member.object(target)
        : target.kind === "PrivateMember"
          ? PrivateMember.object(target)
          : target.kind === "Index"
            ? Index.object(target)
            : undefined;
    const objAbs =
      objectNode === undefined ? openClientPropAbs() : this.assignmentObject(objectNode);
    if (flattenAlts(objAbs).some((atom) => nativeMapCell(atom) !== undefined)) {
      localContainerWriteReject(this.def.name);
    }
    const indexKey = target.kind === "Index" ? Index.index(target) : undefined;
    const keyAbs = indexKey === undefined ? undefined : this.expr(indexKey);
    // ToPropertyKey: a compound assignment converts the key before the right side, `=` at the
    // store, after it.
    if (keyAbs !== undefined && op !== "=") this.coerce(keyAbs);
    let stored: Abs | undefined;
    const valueAtStore =
      keyAbs === undefined || op !== "="
        ? assignedValue
        : (): Abs => {
            if (stored !== undefined) return stored;
            stored = assignedValue();
            this.coerce(keyAbs);
            return stored;
          };
    const targetKey =
      target.kind === "PropRead"
        ? propReadFinalName(target)
        : target.kind === "Member"
          ? Member.name(target)
          : target.kind === "PrivateMember"
            ? `#${PrivateMember.name(target)}`
            : indexKey !== undefined
              ? literalKeyText(indexKey)
              : undefined;
    if (targetKey === "__proto__") {
      // Sets the prototype, whose members (an inherited `then`) a struct
      // cannot represent; see the object literal `__proto__` key.
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: assignment to __proto__ sets the prototype and cannot be analyzed`,
      );
    }
    if (op !== "=" && targetKey !== undefined) {
      this.coerce(
        target.kind === "Index" && indexKey !== undefined
          ? this.indexAbs(objAbs, indexKey)
          : this.member(objAbs, targetKey, "exact", target),
      );
    }
    const write = (objAbs: Abs): Abs =>
      this.writeMemberTarget(
        objAbs,
        objectNode,
        target,
        indexKey,
        targetKey,
        op,
        valueAtStore,
        contextualPropTarget,
      );
    if (!this.host.hasClasses()) return write(objAbs);
    // A class setter receives the value instead of an own property write.
    const { calls, remaining } = this.classSetterCalls(objAbs, targetKey ?? null, target);
    if (calls.length === 0) {
      if (remaining.t !== "bottom") return write(remaining);
      // Only getter-only accessors: the strict-mode write throws.
      this.observe(valueAtStore());
      return PLAIN;
    }
    const value = valueAtStore();
    if (op !== "=") this.coerce(value);
    const setterArg = op === "=" ? value : PLAIN;
    if (remaining.t === "bottom") {
      this.observe(value);
      this.invokeClassMembers(target, calls, [setterArg]);
      return setterArg;
    }
    // Each target either runs a setter or takes an ordinary write.
    const pre = this.cloneState();
    this.invokeClassMembers(target, calls, [setterArg]);
    const setterState = this.cloneState();
    this.restoreState(pre);
    const written = write(remaining);
    this.restoreState(this.joinWalkState(this.cloneState(), setterState));
    return joinAbs(written, setterArg);
  }

  /**
   * The object of a member assignment. A class's `prototype` there refuses:
   * the analysis reads every inherited member from the class declaration.
   */
  private assignmentObject(objectNode: NormNode): Abs {
    // A module-initialization write to an unshadowed `globalThis` (`globalThis.flag = 1`) writes
    // the host realm, as a browser write through an open-client root does: the value escapes.
    const realm = unwrapAsExpr(objectNode);
    if (
      this.def.owner?.kind === "module-init" &&
      Ident.is(realm) &&
      Ident.name(realm) === "globalThis" &&
      !this.host.isLexicallyBoundName("globalThis")
    ) {
      return openClientPropAbs();
    }
    if (
      this.host.hasClasses() &&
      objectNode.kind === "Member" &&
      Member.name(objectNode) === "prototype" &&
      Member.object(objectNode).kind !== "Super"
    ) {
      const owner = this.expr(Member.object(objectNode));
      if (flattenAlts(owner).some((atom) => this.classOfAtom(atom) !== undefined)) {
        localContainerWriteReject(this.def.name);
      }
      return this.member(owner, "prototype", "exact", objectNode);
    }
    return this.expr(objectNode);
  }

  /**
   * Split assignment targets into setter calls (an accessor on an instance's
   * or class's chain; on an unmarked candidate, every authored setter of the
   * name) and the targets that take an ordinary write. An accessor without a
   * setter takes neither: the strict-mode write throws.
   */
  private classSetterCalls(
    objAbs: Abs,
    key: string | null,
    site: NormNode,
  ): { calls: Array<{ id: string; receiver: Abs }>; remaining: Abs } {
    const calls: Array<{ id: string; receiver: Abs }> = [];
    const remaining: Abs[] = [];
    const atoms = flattenAlts(objAbs);
    for (const atom of atoms) {
      const info = this.classOfAtom(atom);
      const mark = atom.t === "struct" ? atom.classMark : info?.name;
      if (mark === undefined) {
        remaining.push(atom);
        continue;
      }
      if (key === null) this.computedClassAccess();
      if (atom.t === "struct" && atom.fields.has(key)) {
        remaining.push(atom);
        continue;
      }
      const found = this.host.classLookup(mark, key, atom.t === "fn");
      if (found?.kind !== "slot" || found.slot.method !== undefined) {
        remaining.push(atom);
        continue;
      }
      if (found.slot.set !== undefined) calls.push({ id: found.slot.set, receiver: atom });
      // A holder may have added an own property that takes the write.
      if (atom.t === "struct" && !atom.complete) remaining.push(atom);
    }
    calls.push(...this.byNameCalls(atoms, key, "set", site));
    return { calls, remaining: joinAbs(...remaining) };
  }

  /** The ordinary (own property) write of a Member, Index or PropRead assignment. */
  private writeMemberTarget(
    objAbs: Abs,
    objectNode: NormNode | undefined,
    target: NormNode,
    indexKey: NormNode | undefined,
    targetKey: string | undefined,
    op: string,
    assignedValue: () => Abs,
    contextualPropTarget: boolean,
  ): Abs {
    // Native local containers carry allocation identity. A computed key may
    // update any property, so it joins rather than replacing unrelated fields.
    // An UNKNOWN target beside a local container is a member a foreign holder
    // may have replaced: the write reaches that holder's value instead.
    const nativeTargets = flattenAlts(objAbs).filter(
      (atom) => atom.t !== "null" && atom.t !== "undef",
    );
    const containerTargets = nativeTargets.filter((atom) => atom.t !== "unknown");
    if (
      this.admitsObjectWritesTo(containerTargets) &&
      containerTargets.length > 0 &&
      containerTargets.every(
        (atom) =>
          atom.t === "struct" &&
          atom.containerId !== undefined &&
          (atom.shape === "object" || atom.shape === "array"),
      )
    ) {
      const rhs = assignedValue();
      let stored = rhs;
      if (op !== "=") {
        if (targetKey === undefined && indexKey !== undefined)
          this.coerce(this.indexAbs(objAbs, indexKey));
        this.coerce(rhs);
        stored = PLAIN; // arithmetic/string compound assignment produces data.
      } else this.observe(rhs);
      const updates = new Map<LocId, Abs>();
      const possibleIds = new Set(
        nativeTargets.flatMap((atom) =>
          atom.t === "struct" && atom.containerId !== undefined ? [atom.containerId] : [],
        ),
      );
      const unknownTarget = nativeTargets.length > containerTargets.length;
      for (const atom of nativeTargets) {
        if (atom.t !== "struct" || atom.containerId === undefined) continue;
        // A foreign holder may replace the member again at any time.
        const member = isForeignHeld(atom) ? joinAbs(stored, UNKNOWN) : stored;
        const fields = new Map(atom.fields);
        if (targetKey !== undefined) fields.set(targetKey, member);
        else for (const [key, value] of fields) fields.set(key, joinAbs(value, member));
        const next = copyStruct(
          atom,
          fields,
          targetKey === undefined ? joinAbs(atom.residual, member) : atom.residual,
          targetKey === undefined ? false : atom.complete,
        );
        updates.set(
          atom.containerId,
          joinAbs(
            updates.get(atom.containerId) ?? BOTTOM,
            possibleIds.size > 1 || unknownTarget ? joinAbs(atom, next) : next,
          ),
        );
      }
      for (const [id, next] of updates) {
        this.discardIntoModuleContainer(id, stored);
        this.rewriteIdentifiedLocalContainer(id, next);
      }
      // A value written into a container a foreign holder can read reaches
      // that holder. Escaping after the write holds it in place too.
      if (unknownTarget || nativeTargets.some(isForeignHeld)) {
        this.escapeAbs(stored, "foreign-data");
      }
      this.recloseAndReprobe();
      return stored;
    }
    const ownedDraftName =
      objectNode?.kind === "This"
        ? THIS_BINDING
        : objectNode?.kind === "Ident"
          ? Ident.name(objectNode)
          : undefined;
    const ownedDraftKey = targetKey;
    const assignPath = !contextualPropTarget && op === "=" ? this.ownedDraftPath(target) : null;
    const ownedRootAbs =
      assignPath !== null && assignPath.path.length > 0 ? this.envGet(assignPath.root) : undefined;
    const ownedRootWrite =
      ownedRootAbs !== undefined && flattenAlts(ownedRootAbs).some(isOwnedDraftStruct);
    let hasUnsupportedTarget = false;
    let hasLiteralDataTarget = false;
    let hasOwnedDraftTarget = false;
    let hasOpenClientPropTarget = false;
    for (const atom of flattenAlts(objAbs)) {
      if (atom.t === "cap") {
        this.escapeCap(atom, "writes");
      } else if (
        atom.t === "struct" &&
        atom.shape === "open-client-prop" &&
        ownedDraftKey !== undefined
      ) {
        hasOpenClientPropTarget = true;
      } else if (
        atom.t === "struct" &&
        op === "=" &&
        (ownedRootWrite ||
          (ownedDraftName !== undefined &&
            ownedDraftKey !== undefined &&
            (atom.shape === "owned-draft" ||
              (this.admitsObjectWritesTo([atom]) &&
                (atom.shape === "array" || atom.shape === "object")))))
      ) {
        hasOwnedDraftTarget = true;
      } else {
        // Function objects, declared ambient functions, unresolved values,
        // and local structs/scalars can all carry mutable properties at
        // runtime. Without a heap model, every non-capability arm must refuse.
        hasUnsupportedTarget = true;
        if (atom.t === "plain" && atom.literalData === true) hasLiteralDataTarget = true;
      }
    }
    const value = assignedValue();
    if (hasOpenClientPropTarget) {
      // The receiver is externally reachable. Anything stored into it may be
      // used later by browser code, so retain callable/capability/foreign
      // authority instead of treating the RHS as a dead local observation.
      this.escapeAbs(value);
    } else {
      this.observe(value);
    }
    if (ownedRootWrite && assignPath !== null && ownedRootAbs !== undefined) {
      const updated = restampOwnedDraftRoot(
        writeOwnedDraftPath(ownedRootAbs, assignPath.path, value),
      );
      this.envSet(assignPath.root, updated);
      this.rewriteOwnedDraftTree(updated);
      this.recloseAndReprobe();
    } else if (hasOwnedDraftTarget && ownedDraftName !== undefined && ownedDraftKey !== undefined) {
      const updated = flattenAlts(objAbs).map((atom): Abs => {
        if (
          atom.t !== "struct" ||
          (atom.shape !== "owned-draft" && atom.shape !== "array" && atom.shape !== "object")
        ) {
          return atom;
        }
        const fields = new Map(atom.fields);
        fields.set(ownedDraftKey, asOwnedNestedDraft(value));
        return copyStruct(atom, fields);
      });
      const nextDraft = joinAbs(...updated);
      this.envSet(ownedDraftName, nextDraft);
      this.rewriteOwnedDraftTree(nextDraft);
      if (this.admitsObjectWritesTo(flattenAlts(objAbs).filter((atom) => atom.t === "struct"))) {
        const ids = new Set<LocId>();
        for (const atom of flattenAlts(objAbs)) {
          if (
            atom.t === "struct" &&
            atom.containerId !== undefined &&
            (atom.shape === "array" || atom.shape === "object")
          ) {
            ids.add(atom.containerId);
          }
        }
        for (const id of ids) {
          this.discardIntoModuleContainer(id, value);
          const next = joinAbs(
            ...updated.filter((atom) => atom.t === "struct" && atom.containerId === id),
          );
          if (next.t === "bottom") continue;
          this.rewriteIdentifiedLocalContainer(id, next);
        }
      }
      this.recloseAndReprobe();
    }
    // Local object/array member assignment: coded refuse (no silent drop).
    // Capability member writes retain envelope behavior above.
    if (hasUnsupportedTarget && !ownedRootWrite) {
      localContainerWriteReject(this.def.name, hasLiteralDataTarget);
    }
    // JavaScript plain assignment evaluates to the RHS. Compound operators
    // evaluate to the computed scalar in this abstract model.
    return (hasOpenClientPropTarget || hasOwnedDraftTarget) && op === "=" ? value : PLAIN;
  }

  /**
   * Ordinary analyzeModule models module lets as effect channels, not value
   * cells. Before discarding a stored abstract value to PLAIN, probe it under
   * arbitrary opaque use in a fully isolated Analyzer fork. Pure data/callables
   * remain admissible; any future invocation, capability escape, bound effect,
   * or unknown-argument rejection proves that discarding the
   * value would lose authority. On success, retain a DiscardObligation.
   */
  private assertModuleCellValueDiscardable(value: Abs, name: string): void {
    this.probeDiscardValue(value, name, /*register*/ true);
  }

  /**
   * Isolated discard probe on a true Analyzer fork. Speculative work cannot
   * publish call edges, mutate production store/session/summaries/caches, or
   * register local functions on the live analyzer.
   */
  private probeDiscardValue(
    value: Abs,
    name: string,
    register: boolean,
    correlatedStore: Map<LocId, Abs> = this.store,
  ): void {
    const captureKey = this.captureStateKey(value, correlatedStore);
    const fork = this.host.createProbeFork();
    // Seed fork module store with this walk's live capture cells so closure
    // probes observe the same abstract values without sharing mutable maps.
    for (const [loc, val] of correlatedStore) fork.seedStoreCell(loc, val);
    const probeWalk = new FnWalk(
      fork,
      this.def,
      [],
      cloneStore(correlatedStore),
      new Map(),
      true,
      undefined,
      [`probe:${this.def.name}`],
      emptySession(),
    );
    try {
      probeWalk.escapeValueForProbe(value);
      const effects = probeWalk.drainEffects();
      if (effects.length > 0) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: authority-bearing value stored in unmodeled module cell '${name}'`,
        );
      }
    } catch (error) {
      if (error instanceof EffectsRejectError) {
        // The written value may be called later by a definition that starts from the
        // initial module environment, where the analysis cannot follow it.
        const detail = `${this.def.name}: value cannot cross unmodeled module cell '${name}': ${error.message}`;
        if (budgetRefusals.has(error)) throw budgetRefusal(detail, error.code as never);
        if (this.host.recordsUnmodeledModuleCell(name)) return;
        throw new EffectsRejectError("KST_VALUE_HELD_IN_MODULE_STATE", detail, {
          cell: name,
          diagnostic: {
            fault: "user",
            repair: { id: "keep-value-out-of-module-state", params: { cell: name } },
          },
        });
      }
      throw error;
    }
    // Fork is discarded; only pass/reject (and optional obligation) publishes.
    if (register) {
      this.addDiscardToSession(value, name, captureKey);
    }
  }

  /** Insert a discard obligation into every current path alternative (or create one). */
  private addDiscardToSession(value: Abs, cellName: string, captureKey: string): void {
    const obl: DiscardObligation = {
      value: cloneAbs(value),
      cellName,
      lastCaptureKey: captureKey,
    };
    const key = discardObligationKey(obl);
    if (this.session.alts.length === 0) {
      const alt = emptyAlt();
      this.projectAltStore(alt, [value]);
      alt.discards.set(key, obl);
      this.session = { alts: [alt] };
      chargeAltBudget(this.session.alts, this.def.name);
      return;
    }
    for (const alt of this.session.alts) {
      if (!alt.discards.has(key)) {
        alt.discards.set(key, cloneDiscardObligation(obl));
      }
      this.projectAltStore(alt, [value]);
    }
    chargeAltBudget(this.session.alts, this.def.name);
  }

  /** Re-probe every discard obligation whose reachable capture state grew. */
  private reprobeDiscards(): void {
    if (this.escapeDepth > 0 || sessionIsEmpty(this.session)) return;
    for (const alt of this.session.alts) {
      const pending = [...alt.discards.values()];
      for (const d of pending) {
        const key = this.captureStateKey(d.value, alt.store);
        if (key === d.lastCaptureKey) continue;
        this.probeDiscardValue(d.value, d.cellName, /*register*/ false, alt.store);
        d.lastCaptureKey = key;
        alt.discards.set(discardObligationKey(d), d);
      }
    }
  }

  /**
   * Propagate one sequential write into every alternative that can observe it.
   * Never pull the joined main store wholesale into alts (that would Cartesian-
   * cross exclusive may-writes with other paths' facts).
   */
  private propagateSequentialWrite(loc: LocId, value: Abs): void {
    for (const alt of this.session.alts) {
      if (this.altObservesLoc(alt, loc)) {
        alt.store.set(loc, cloneAbs(value));
      }
    }
  }

  private altObservesLoc(alt: EscapeAlt, loc: LocId): boolean {
    if (alt.store.has(loc)) return true;
    const seeds: Array<LocId | Abs> = [];
    for (const f of alt.escaped.values()) seeds.push(f.value);
    for (const d of alt.discards.values()) seeds.push(d.value);
    if (seeds.length === 0) return false;
    // Temporarily include the loc so reachability can see newly relevant cells
    // (e.g. a capture written for the first time after escape).
    const probe = cloneStore(alt.store);
    if (!probe.has(loc)) probe.set(loc, this.store.get(loc) ?? BOTTOM);
    const reachable = this.host.collectReachableLocs(seeds, probe);
    return reachable.has(loc);
  }

  /**
   * Seed/refresh alt.store from the *current path* main store for locs
   * reachable from the alt's facts. Used at escape registration time on the
   * live path — not after exclusive joins.
   */
  private projectAltStore(alt: EscapeAlt, extraSeeds: Abs[] = []): void {
    const seeds: Array<LocId | Abs> = [...extraSeeds];
    for (const f of alt.escaped.values()) seeds.push(f.value);
    for (const d of alt.discards.values()) seeds.push(d.value);
    if (seeds.length === 0) return;
    const base = cloneStore(alt.store);
    for (const [loc, val] of this.store) {
      if (!base.has(loc)) base.set(loc, cloneAbs(val));
    }
    const reachable = this.host.collectReachableLocs(seeds, base);
    for (const loc of reachable) {
      const v = alt.store.get(loc) ?? this.store.get(loc) ?? BOTTOM;
      alt.store.set(loc, cloneAbs(v));
    }
  }

  /**
   * Unified call dispatch: evaluate callee then arguments left-to-right exactly
   * once. Run each callee alternative from that same post-argument state and
   * join its complete post-state:
   * - known fn: apply postStore (strong)
   * - bound/cap/plain/opaque: contributes unchanged local state (+ effects)
   * - unresolved/TDZ: reject before dispatch
   */
  /**
   * Expand call arguments the way the interpreter splices, with a conservative
   * fallback. A complete array-shaped operand becomes its elements
   * (`use(...[c])` is `use(c)`). Anything else is unknown arity: the residual
   * joins every formal parameter. Going fully opaque here would skip the
   * callee body and drop `storage exact` — the measured under-taint.
   */
  private expandCallArgs(argNodes: readonly NormNode[]): {
    args: Abs[];
    unknownArity: boolean;
    residual: Abs;
  } {
    const args: Abs[] = [];
    let unknownArity = false;
    let residual: Abs = BOTTOM;
    for (const a of argNodes) {
      const v = this.expr(a);
      this.observeArgument(v);
      if (a.kind !== "Spread") {
        args.push(v);
        continue;
      }
      const protocol = this.iteratedProtocol(v);
      const source = this.withoutClassIterators(v);
      const spliced = spliceCompleteArrayAbs(source);
      if (spliced !== null) {
        args.push(...spliced);
      } else {
        unknownArity = true;
        residual = joinAbs(residual, spreadResidualAbs(source), protocol ? UNKNOWN : BOTTOM);
      }
    }
    return { args, unknownArity, residual };
  }

  /**
   * Pad unknown-arity arguments to `paramCount`, each joined with the spread residual. A callee
   * with a rest parameter also gets an open tail ({@link absArgRest}): its rest array has no
   * known length.
   */
  private overlayUnknownArity(
    args: readonly Abs[],
    residual: Abs,
    paramCount: number,
    hasRest = false,
  ): Abs[] {
    const n = Math.max(args.length, paramCount - (hasRest ? 1 : 0));
    const out: Abs[] = [];
    for (let i = 0; i < n; i++) out.push(joinAbs(args[i] ?? BOTTOM, residual));
    if (hasRest) out.push(openArgTail(residual));
    return out;
  }

  /**
   * Copy the caller's ambient capability cells into the callee's capture map.
   * Module-level `fn` Abs values carry empty caps; a free `ctx` in the callee
   * must see the same cell the caller holds — which is what the runtime does
   * when the caller is the entry. A callee parameter of the same name still
   * shadows (so `g(ctx) { throw ctx }` called as `g(1)` throws PLAIN).
   * Do not copy the callee's public-entry endowment: that ignores this call's
   * arguments and invents an exact effect `g(1)` does not have.
   */
  private overlayCallerAmbientCaps(caps: ReadonlyMap<string, LocId>): Map<string, LocId> {
    const out = new Map(caps);
    for (const name of this.host.capabilityBindingNames()) {
      if (out.has(name)) continue;
      const loc = this.envLoc(name);
      if (loc !== undefined) out.set(name, loc);
    }
    return out;
  }

  /** Module-import identity is available only when no authored binding shadows it. */
  private importLocalVisible(name: string): boolean {
    return (
      !this.envHas(name) &&
      !this.host.fnDef(name)?.public &&
      !this.host.isModuleMutable(name) &&
      this.host.moduleLoc(name) === undefined &&
      !this.host.isModuleNonFn(name)
    );
  }

  /**
   * A generated table may be an imported binding or an EntityDecl local in
   * this module. Both are exact only while no function-local binding shadows
   * the module identity.
   */
  private tableLocalVisible(name: string): boolean {
    if (!this.host.isModuleNonFn(name)) return this.importLocalVisible(name);
    const visible = this.envLoc(name);
    return visible === undefined || visible === this.host.moduleLoc(name);
  }

  /** Arguments of a Drizzle builder chain in JavaScript evaluation order. */
  private databaseCallArguments(n: NormNode): readonly NormNode[] {
    // Split kind: CollectionDecl cannot reach here (only decoded Drizzle calls arrive).
    if (!Call.is(n)) return [];
    const callee = Call.callee(n);
    if (callee.kind !== "Member") return Call.args(n);
    const receiver = Member.object(callee);
    return [...(Call.is(receiver) ? this.databaseCallArguments(receiver) : []), ...Call.args(n)];
  }

  private replaceCapabilityNamespaceRoot(node: NormNode, binding: CapabilityImport): NormNode {
    if (
      binding.namespaceExport !== undefined &&
      node.kind === "Member" &&
      Member.name(node) === binding.namespaceExport
    ) {
      const object = Member.object(node);
      if (object.kind === "Ident" && Ident.name(object) === binding.local) {
        return { kind: "Ident", atoms: [binding.local], children: [], id: node.id };
      }
    }
    // Runtime rewrite: type-edge children stay as they are.
    let changed = false;
    const children = mapChildren(node, (child, index) => {
      if (!isRuntimeChild(node, index)) return child;
      const next = this.replaceCapabilityNamespaceRoot(child, binding);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  }

  private decodeDrizzleCall(
    node: NormNode,
    databaseImports: readonly CapabilityImport[],
    tables: readonly TableImport[],
    operators: readonly DrizzleOperatorImport[],
  ): ReturnType<typeof decodeDatabaseCall> {
    for (const binding of databaseImports) {
      const candidate =
        binding.namespaceExport === undefined
          ? node
          : this.replaceCapabilityNamespaceRoot(node, binding);
      const decoded = decodeDatabaseCall(candidate, {
        databaseLocals: [binding.local],
        tables,
        operators,
        argsRoots: this.def.params.filter((name) => !this.isCtxRoot(name)),
      });
      if (decoded !== null) return decoded;
    }
    return null;
  }

  /**
   * Decode a complete Drizzle expression before generic member-call dispatch.
   * Otherwise `db.update(tasks)` would be misread as the legacy entity named
   * "update" and the later `.set/.where` calls would lose the table argument.
   */
  private drizzleCall(n: NormNode): Abs | null {
    const databaseImports = this.host
      .databaseImports()
      .filter((binding) => this.importLocalVisible(binding.local));
    if (databaseImports.length === 0) return null;
    const tables = this.host.tableImports().filter((row) => this.tableLocalVisible(row.local));
    const operators = this.host
      .drizzleOperatorImports()
      .filter((row) => this.importLocalVisible(row.local));
    const decoded = this.decodeDrizzleCall(n, databaseImports, tables, operators);
    if (!decoded) return null;
    if (decoded.literalInsertRows === 0) {
      throw new EffectsRejectError(
        NATIVE_INSERT_ROWS_REFUSAL,
        `${this.def.name}: native Drizzle insert supplies no rows to values(); ` +
          "skip the insert when there are no rows",
        { diagnostic: { fault: "user", repair: { id: "skip-empty-insert" } } },
      );
    }

    return this.applyDecodedDatabaseCall(n, decoded);
  }

  /** Named collection calls and namespace members share the Drizzle effect carrier. */
  private collectionCall(n: NormNode): Abs | null {
    const imports = this.host
      .collectionOperationImports()
      .filter((binding) => this.importLocalVisible(binding.local));
    if (imports.length === 0) return null;
    const decoded = decodeCollectionCall(n, {
      imports,
      collectionsNamed: this.host.collectionsNamed(),
    });
    if (decoded === null) return null;
    const value = this.applyDecodedDatabaseCall(n, decoded);
    return this.admitsNativeArrayCallbacks() ? localConsumerAbs("collection-promise") : value;
  }

  private applyDecodedDatabaseCall(n: NormNode, decoded: DecodedDatabaseCall): Abs {
    // The decoder owns only database structure. Payload expressions still run
    // through the abstract interpreter so capability calls inside values or
    // predicates cannot disappear.
    for (const argument of this.databaseCallArguments(n)) {
      this.observeArgument(this.expr(argument));
    }
    this.emitDecodedDatabaseCall(decoded);
    return UNKNOWN;
  }

  private emitDecodedDatabaseCall(decoded: DecodedDatabaseCall): void {
    for (const effect of decoded.effects) {
      if (
        effect.kind === "writes" &&
        effect.fields &&
        effect.fields.length > 0 &&
        effect.subject !== "db.*"
      ) {
        for (const field of effect.fields)
          this.emit("writes", `${effect.subject}.${field}`, effect.tier);
      } else if (
        effect.kind === "writes" &&
        decoded.operation === "update" &&
        !effect.fields &&
        effect.subject !== "db.*"
      ) {
        this.emit("writes", effect.subject, weakestTier(effect.tier, "entity"));
      } else {
        this.emit(effect.kind, effect.subject, effect.tier);
      }
    }
  }

  /** Evaluate a callee once while retaining its final receiver/key reference. */
  private evaluateCallee(n: NormNode): EvaluatedCallee {
    if (AsExpr.is(n)) return this.evaluateCallee(AsExpr.operand(n));
    if (NonNull.is(n)) return this.evaluateCallee(NonNull.operand(n));
    if (
      n.kind === "PropRead" &&
      PropRead.pathSegmentCount(n) > 0 &&
      this.admitsNativeArrayCallbacks()
    ) {
      // Lowered prop paths still call their final member with its receiver.
      // Keep template data distinct from open component-prop write authority.
      const receiverAbs = this.host.isTemplatePropRead(n) ? PLAIN : openClientPropAbs();
      return { value: this.expr(n), receiverAbs, memberKey: propReadFinalName(n) };
    }
    if (n.kind === "Member") {
      const object = Member.object(n);
      const memberKey = Member.name(n);
      if (object.kind === "Super") {
        return {
          value: this.superRead(object, memberKey, n),
          receiverAbs: this.currentReceiver(),
          memberKey,
        };
      }
      const receiverAbs = this.expr(object);
      return {
        value: this.member(receiverAbs, memberKey, "exact", n),
        receiverAbs,
        memberKey,
      };
    }
    if (n.kind === "PrivateMember") {
      // `this.#m(…)`: the private method runs on its object, keyed `#m` in the class model.
      const receiverAbs = this.expr(PrivateMember.object(n));
      const memberKey = `#${PrivateMember.name(n)}`;
      return { value: this.member(receiverAbs, memberKey, "exact", n), receiverAbs, memberKey };
    }
    if (n.kind === "Index") {
      const object = Index.object(n);
      const key = Index.index(n);
      if (object.kind === "Super") {
        this.coerce(this.expr(key));
        const memberKey = literalKeyText(key) ?? null;
        return {
          value: this.superRead(object, memberKey, n),
          receiverAbs: this.currentReceiver(),
          memberKey,
        };
      }
      const receiverAbs = this.expr(object);
      this.coerce(this.expr(key));
      const memberKey = literalKeyText(key) ?? null;
      return {
        value: this.indexAbs(receiverAbs, key),
        receiverAbs,
        memberKey,
      };
    }
    if (n.kind === "OptionalChain") return this.optionalChainEvaluated(n);
    return { value: this.expr(n), receiverAbs: null, memberKey: null };
  }

  private call(n: NormNode): Abs {
    const collection = this.collectionCall(n);
    if (collection !== null) return collection;
    const drizzle = this.drizzleCall(n);
    if (drizzle !== null) return drizzle;
    if (Call.is(n) && Call.callee(n).kind === "Super") {
      const home = this.host.superHome(Call.callee(n));
      const info = home === undefined ? undefined : this.host.classInfo(home.className);
      if (info === undefined) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: super(...) outside a class`,
        );
      }
      return this.superCall(n, info, this.expandCallArgs(Call.args(n)));
    }
    const prototypeSet = this.setPrototypeOfClass(n);
    if (prototypeSet !== undefined) return prototypeSet;
    // Split kind: CollectionDecl cannot reach here (exprInner dispatches it first).
    let calleeNode: NormNode;
    let argNodes: readonly NormNode[];
    if (Call.is(n)) {
      calleeNode = Call.callee(n);
      argNodes = Call.args(n);
    } else if (New.is(n)) {
      calleeNode = New.callee(n);
      argNodes = New.args(n);
    } else {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: malformed ${n.kind} cannot be analyzed`,
      );
    }
    const evaluated = this.evaluateCallee(calleeNode);
    return this.callEvaluated(
      n,
      calleeNode,
      evaluated.value,
      argNodes,
      evaluated.receiverAbs,
      evaluated.memberKey,
    );
  }

  /** Dispatch an already-evaluated callee; optional chains use this seam so
   * their base/receiver is evaluated once and their arguments stay conditional. */
  private callEvaluated(
    n: NormNode,
    calleeNode: NormNode,
    callee: Abs,
    argNodes: readonly NormNode[],
    receiverAbs: Abs | null = null,
    memberKey: string | null = null,
    evaluatedArgs?: { args: Abs[]; unknownArity: boolean; residual: Abs },
  ): Abs {
    const evaluated = evaluatedArgs ?? this.expandCallArgs(argNodes);
    const passed = [...evaluated.args, ...(evaluated.unknownArity ? [evaluated.residual] : [])];
    const carried = passed.filter((value) => this.holdsUncharged(value));
    if (carried.length > 0) {
      this.storeCallbackDataThroughCall(
        calleeNode,
        argNodes,
        receiverAbs,
        memberKey,
        passed,
        callee,
      );
      this.refuseDataPassedOn(calleeNode, callee, receiverAbs, memberKey, evaluated, argNodes);
      if (!flattenAlts(callee).every((atom) => atom.t === "fn")) {
        this.holdContainersUncharged(passed.filter((value) => !this.holdsUncharged(value)));
      }
    }
    // An iteration method calls a function it is given (`[h].forEach(reg)`) with the receiver's
    // elements and the receiver; a function literal is walked with them where it is called.
    const callback = argNodes[0];
    if (
      memberKey !== null &&
      ITERATION_METHODS.has(memberKey) &&
      receiverAbs !== null &&
      callback !== undefined &&
      !FunctionLike.is(callback) &&
      callback.kind !== "Spread" &&
      evaluated.args[0] !== undefined &&
      this.holdsUncharged(receiverAbs, false)
    ) {
      this.refuseDataPassedOn(callback, evaluated.args[0], null, null, {
        args: [],
        unknownArity: true,
        residual: receiverAbs,
      });
    }
    const result = this.callEvaluatedInner(
      n,
      calleeNode,
      callee,
      argNodes,
      receiverAbs,
      memberKey,
      evaluated,
    );
    // What a call makes from uncharged authority is uncharged, except a
    // primitive conversion (`String(x)`, `JSON.stringify(x)`). An imported
    // function called, or called on (`C.make()`), is charged to this caller;
    // one given to a built-in array method runs there and stays out of its
    // result.
    const nativeCallback =
      memberKey !== null &&
      NON_STORING_METHODS.has(memberKey) &&
      receiverAbs !== null &&
      flattenAlts(receiverAbs).every((atom) => atom.t === "struct");
    const marks =
      (nativeCallback
        ? passed.some((value) => holdsUncharged(value, () => false))
        : carried.length > 0) ||
      holdsUncharged(callee, () => false) ||
      (receiverAbs !== null &&
        flattenAlts(receiverAbs).some((atom) => atom.t !== "fn" && this.holdsUncharged(atom)));
    if (marks && !this.isPrimitiveConversion(calleeNode)) {
      const from = [callee, ...(receiverAbs === null ? [] : [receiverAbs]), ...passed]
        .map(unchargedOrigin)
        .find((origin) => origin !== undefined);
      return joinAbs(result, unchargedFrom(from));
    }
    return result;
  }

  /**
   * Refuses passing data a route is not charged for (another module's function or class, a value
   * made from another module's value, callback data; {@link holdsUncharged}, a closure's captures
   * aside) to a callee not proven to consume it: a project function whose position for it
   * {@link definitionPositions} or the project's stores show keeps neither it nor its call's
   * result, a Karst capability or data operation, a built-in method of a built-in array, Map or
   * Set that keeps nothing, or a primitive conversion. Any other callee may keep it where a later
   * route runs it unseen; callback data only refuses at such a project function, since the code
   * that handed it in may hold it already.
   */
  private refuseDataPassedOn(
    calleeNode: NormNode,
    callee: Abs,
    receiverAbs: Abs | null,
    memberKey: string | null,
    evaluated: { args: Abs[]; unknownArity: boolean; residual: Abs },
    argNodes: readonly NormNode[] = [],
  ): void {
    if (!this.host.provesDataConsumed()) return;
    const data = evaluated.args.flatMap((value, index) =>
      this.holdsUncharged(value, false) ? [index] : [],
    );
    const residual = evaluated.unknownArity && this.holdsUncharged(evaluated.residual, false);
    if (data.length === 0 && !residual) return;
    if (this.isPrimitiveConversion(calleeNode)) return;
    if (
      memberKey !== null &&
      receiverAbs !== null &&
      (NON_STORING_METHODS.has(memberKey) || ARRAY_LOCAL_WRITE_METHODS.has(memberKey)) &&
      flattenAlts(receiverAbs).every(
        (atom) =>
          atom.t === "struct" &&
          atom.brand === undefined &&
          atom.classMark === undefined &&
          !atom.fields.has(memberKey) &&
          (ARRAY_LOCAL_WRITE_METHODS.has(memberKey)
            ? atom.shape === "array" && atom.containerId !== undefined
            : atom.shape !== "object"),
      )
    ) {
      return;
    }
    const consumes = (positions: StoredPositionsV1): boolean =>
      data.every((index) => !keepsArgument(positions, index) && !keepsResult(positions, index)) &&
      (!residual ||
        (positions.indexes.length === 0 &&
          positions.from === undefined &&
          (positions.results ?? []).length === 0));
    // Another module's function, class or value goes nowhere code may keep it. Callback data,
    // which code outside the project handed in and may hold already, only into project code
    // that could put it in module state.
    const imported = (value: Abs): string | undefined =>
      importedFunctionIn(value, (local) => this.host.lookupLinkedImport(local)?.own !== true);
    const values = [
      ...data.map((index) => evaluated.args[index]!),
      ...(residual ? [evaluated.residual] : []),
    ];
    const value =
      values.find((at) => imported(at) !== undefined || unchargedOrigin(at) !== undefined) ??
      values[0]!;
    const importedLocal = imported(value);
    const origin = unchargedOrigin(value);
    const callbackData = importedLocal === undefined && origin === undefined;
    const atoms = flattenAlts(callee);
    let cell: string | undefined;
    let iterated = false;
    const proven = atoms.every((atom) => {
      // Karst's own capabilities and data operations use what they are given and keep no function.
      if (atom.t === "cap" || atom.t === "bound-effect") return true;
      if (atom.t !== "fn") return callbackData;
      if (atom.id.startsWith(LINKED_CLASS_MEMBER_PREFIX)) return false;
      const linked = linkedImportLocal(atom.id);
      if (linked !== undefined) {
        const stored = this.host.storedParametersOf(linked);
        if (stored === undefined) return false;
        if (consumes(stored.positions)) return true;
        cell ??= stored.cells[0]?.cell;
        iterated ||= data.some((index) => stored.positions.iterated?.includes(index) === true);
        return false;
      }
      const def = this.host.fnDef(atom.id);
      if (def?.paramNodes === undefined || def.bound === true || def.classCtor !== undefined) {
        return false;
      }
      return consumes(definitionPositionsOf(def));
    });
    if (proven) return;
    const owner = this.def.owner;
    const name =
      owner?.kind === "definition"
        ? owner.localName
        : owner?.kind === "module-init" || this.def.name.startsWith("#")
          ? "top-level"
          : this.def.name;
    // A static read (`C.kind`) is the class's code, not the class: name the read and its class.
    const argNode = argNodes[evaluated.args.indexOf(value)];
    const argText =
      argNode !== undefined && (Ident.is(argNode) || Member.is(argNode))
        ? calleeText(argNode)
        : undefined;
    const staticRead = importedLocal !== undefined && readsLinkedClassMember(value, importedLocal);
    const passed = staticRead
      ? `${argText === undefined ? "" : `${argText}, `}a static of imported '${importedLocal}'${argText === undefined ? "" : ","}`
      : importedLocal !== undefined
        ? `imported '${importedLocal}'`
        : origin !== undefined
          ? `a value made from imported '${origin}'`
          : "callback data";
    const target = calleeText(calleeNode);
    const hint = iterated && target.startsWith("'") ? iterationHint(target.slice(1, -1)) : "";
    if (cell !== undefined) {
      throw new EffectsRejectError(
        "KST_VALUE_HELD_IN_MODULE_STATE",
        `${name}: passes ${passed} to ${target}, which stores it in module value '${cell}'${hint}; a route's effects cannot follow a function held in module state`,
        {
          cell,
          localName: name,
          diagnostic: {
            fault: "user",
            repair: { id: "keep-value-out-of-module-state", params: { cell } },
          },
        },
      );
    }
    const detail = `${name}: passes ${passed} to ${target}, which is not shown to only call it${hint}, so it may keep it where a route's effects cannot follow it; pass it only to a project function that calls it without keeping it`;
    if (importedLocal !== undefined) {
      const repair = staticRead
        ? `, or call it here, or pass a primitive made from it, such as String(${argText?.slice(1, -1) ?? "…"})`
        : `, or call '${importedLocal}' directly`;
      throw new EffectsRejectError("KST_HELPER_CALL_TARGET_UNRESOLVED", `${detail}${repair}`, {
        localName: name,
        diagnostic: {
          fault: "user",
          repair: {
            id: "call-project-helper-directly",
            params: { route: name, helper: importedLocal },
          },
        },
      });
    }
    throw new EffectsRejectError("KST_UNSUPPORTED_SOURCE_FORM", `${detail}, or use it here`, {
      localName: name,
    });
  }

  /** `String(x)`, `Number(x)`, `JSON.stringify(x)` and the like, named as realm globals. */
  private isPrimitiveConversion(calleeNode: NormNode): boolean {
    if (Ident.is(calleeNode)) {
      return this.isGlobalIdent(calleeNode) && PRIMITIVE_CONVERSIONS.has(Ident.name(calleeNode));
    }
    if (!Member.is(calleeNode) || Member.name(calleeNode) !== "stringify") return false;
    const object: NormNode = Member.object(calleeNode);
    return Ident.is(object) && Ident.name(object) === "JSON" && this.isGlobalIdent(object);
  }

  /**
   * A call that may keep its arguments in a module-held value is a write into
   * it: a method other than {@link NON_STORING_METHODS} on it (`box.set(k, x)`,
   * `box.splice(0, 0, x)`), any call given it first (`Object.assign(box,
   * { v: x })`), or a call of an unmodelled function reached from it. Uncharged
   * authority written there refuses in the discard probe.
   */
  private storeCallbackDataThroughCall(
    calleeNode: NormNode,
    argNodes: readonly NormNode[],
    receiverAbs: Abs | null,
    memberKey: string | null,
    passed: readonly Abs[],
    callee: Abs,
  ): void {
    if (!this.host.discardsModuleContainerWrites()) return;
    // A function made from module state that the analysis does not model (`box.push.bind(box)`,
    // or a module binding holding one) may keep what it is given there.
    if (!flattenAlts(callee).every((atom) => atom.t === "fn")) {
      let root: NormNode = calleeNode;
      while (Member.is(root) || Index.is(root) || Call.is(root)) {
        root = Member.is(root)
          ? Member.object(root)
          : Index.is(root)
            ? Index.object(root)
            : Call.callee(root);
      }
      // A method call on module state is the receiver rule below.
      if (Call.is(calleeNode) || Ident.is(calleeNode)) {
        const cell = Ident.is(root) ? this.moduleHeldCell(root, BOTTOM) : undefined;
        if (cell !== undefined) {
          this.assertModuleCellValueDiscardable(joinAbs(...passed), cell);
          return;
        }
      }
    }
    const receiverNode = Member.is(calleeNode)
      ? Member.object(calleeNode)
      : PrivateMember.is(calleeNode)
        ? PrivateMember.object(calleeNode)
        : Index.is(calleeNode)
          ? Index.object(calleeNode)
          : undefined;
    if (
      receiverNode !== undefined &&
      receiverAbs !== null &&
      (memberKey === null || !NON_STORING_METHODS.has(memberKey))
    ) {
      const cell = this.moduleHeldCell(receiverNode, receiverAbs);
      if (cell !== undefined) this.assertModuleCellValueDiscardable(joinAbs(...passed), cell);
    }
    const first = argNodes[0];
    if (first !== undefined && passed.length > 1) {
      const cell = this.moduleHeldCell(first, passed[0]!);
      if (cell !== undefined)
        this.assertModuleCellValueDiscardable(joinAbs(...passed.slice(1)), cell);
    }
  }

  /** The module binding whose value `node` (evaluated to `value`) is or reaches, if any. */
  private moduleHeldCell(node: NormNode, value: Abs): string | undefined {
    let root: NormNode = node;
    for (;;) {
      if (Member.is(root)) root = Member.object(root);
      else if (Index.is(root)) root = Index.object(root);
      else break;
    }
    if (Ident.is(root)) {
      const name = Ident.name(root);
      const module = this.host.moduleLoc(name);
      const local = this.envLoc(name);
      if (module !== undefined && (local === undefined || local === module)) return name;
    }
    const ids = new Set<string>();
    collectLocalContainerIds(value, ids);
    for (const id of ids) {
      if (!id.startsWith("container:")) continue;
      const binding = this.host.moduleContainerBinding(id.slice("container:".length));
      if (binding !== undefined) return binding;
    }
    return undefined;
  }

  private callEvaluatedInner(
    n: NormNode,
    calleeNode: NormNode,
    callee: Abs,
    argNodes: readonly NormNode[],
    receiverAbs: Abs | null,
    memberKey: string | null,
    evaluated: { args: Abs[]; unknownArity: boolean; residual: Abs },
  ): Abs {
    let result = this.dispatchCall(
      n,
      calleeNode,
      callee,
      argNodes,
      receiverAbs,
      memberKey,
      evaluated,
    );
    this.classArgumentProtocols(callee, receiverAbs, evaluated, n);
    if (receiverAbs === null || memberKey === null) return result;
    const receivers = flattenAlts(receiverAbs);
    // Whether an instance's class chain declares `key` (its own members win over the engine's).
    const classDeclares = (atom: Abs, key: string): boolean =>
      atom.t === "struct" &&
      atom.classMark !== undefined &&
      this.host.classLookup(atom.classMark, key, false) !== undefined;
    // An object without its own `valueOf` inherits `Object.prototype.valueOf`,
    // which returns the receiver itself.
    if (memberKey === "valueOf" && n.kind !== "New") {
      const inherited = receivers.filter(
        (atom) =>
          atom.t === "struct" &&
          atom.shape === "object" &&
          !atom.fields.has("valueOf") &&
          !classDeclares(atom, "valueOf"),
      );
      if (inherited.length > 0) result = joinAbs(result, ...inherited);
    }
    // Engine code the analysis does not model gets the receiver as `this`.
    const builtin =
      (this.admitsNativeArrayCallbacks() || activeRelaxedMembers) && n.kind !== "New"
        ? receivers.filter(
            (atom) => isUnmodelledBuiltinMethod(atom, memberKey) && !classDeclares(atom, memberKey),
          )
        : [];
    if (builtin.length > 0) this.escapeMethodReceiver("builtin-method", joinAbs(...builtin));
    // A relaxed member on any other receiver (a string held as plain data, a record) keeps its
    // result, and its arguments reach engine code: a callback runs, an object converts.
    if (
      builtin.length === 0 &&
      this.isRelaxedMemberCall(n, callee, memberKey) &&
      !receivers.some(isForeignHeld)
    ) {
      const root = joinAbs(...evaluated.args, evaluated.unknownArity ? evaluated.residual : BOTTOM);
      if (root.t !== "bottom") this.escapeAbs(root, "foreign-data");
      return result;
    }
    // A foreign holder may have replaced any method of its container, built-in
    // names included: the call may run its code with these arguments.
    if (builtin.length === 0 && !receivers.some(isForeignHeld)) return result;
    const root = joinAbs(...evaluated.args, evaluated.unknownArity ? evaluated.residual : BOTTOM);
    if (root.t !== "bottom") this.escapeAbs(root, "foreign-data");
    return joinAbs(result, UNKNOWN);
  }

  /** A call the relaxed evaluator serves, not modelled as a native array callback. */
  private isRelaxedMemberCall(n: NormNode, callee: Abs, memberKey: string): boolean {
    return (
      activeRelaxedMembers &&
      n.kind !== "New" &&
      !NATIVE_ONLY_ARRAY_METHODS.has(memberKey) &&
      (RELAXED_NATIVE_MEMBERS.string.has(memberKey) ||
        RELAXED_NATIVE_MEMBERS.array.has(memberKey) ||
        RELAXED_NATIVE_MEMBERS.object.has(memberKey) ||
        RELAXED_NATIVE_MEMBERS.number.has(memberKey)) &&
      flattenAlts(callee).some((atom) => atom.t === "plain")
    );
  }

  private dispatchCall(
    n: NormNode,
    calleeNode: NormNode,
    callee: Abs,
    argNodes: readonly NormNode[],
    receiverAbs: Abs | null,
    memberKey: string | null,
    evaluatedArgs: { args: Abs[]; unknownArity: boolean; residual: Abs },
  ): Abs {
    const { args, unknownArity, residual } = evaluatedArgs;

    const alts = flattenAlts(callee);
    for (const a of alts) {
      if (a.t === "unresolved") this.rejectUnresolved(a.name);
      if (a.t === "unknown-arg") {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: unknown future callback argument invoked as callable`,
        );
      }
      if (a.t === "tdz") {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: temporal dead zone call`,
        );
      }
    }
    // Empty alts (bottom callee) → no dispatch.
    if (alts.length === 0) return PLAIN;

    if (n.kind === "New" && alts.length === 1) {
      if (alts[0]!.t === "ctor" && alts[0]!.name === "Map") {
        const cell = this.stableLoc(n, "native-map", "entries");
        // Later arguments can mutate the iterable before construction starts.
        const input = this.refreshNativeContainers(args[0] ?? UNDEF);
        const entries =
          input.t === "undef" ||
          input.t === "null" ||
          isDefinitelyEmptyCollection(input, this.store)
            ? BOTTOM
            : this.iterableElement(input);
        this.store.set(cell, entries);
        return localConsumerAbs("native-map", { localStateLoc: cell });
      }
      const promise = this.constructedPromiseAbs(alts[0]!, args);
      if (promise !== null) return promise;
    }
    if (n.kind === "New" && this.isAmbientStreamConstructor(calleeNode, alts)) {
      // `new ReadableStream(source, strategy)`: the realm's stream calls the source's callbacks
      // with its own controller (and `size` with a chunk), host data without Karst authority.
      // The callbacks escape as may-call with plain arguments, so their effects stay the
      // caller's; a later call runs under the HTTP response-stream lifetime or refuses there.
      this.host.recordReentrantOpaque(this.def.name);
      const root = joinAbs(...args, unknownArity ? residual : BOTTOM);
      if (root.t !== "bottom") this.escapeAbs(root, "owned-value");
      else this.recloseAndReprobe();
      this.reprobeDiscards();
      return PLAIN;
    }

    const settledStruct =
      (n.kind === "Call" || n.kind === "ChainCall") &&
      receiverAbs !== null &&
      memberKey !== null &&
      NATIVE_PROMISE_METHODS.has(memberKey) &&
      this.admitsNativeArrayCallbacks()
        ? settledStructPromiseValue(receiverAbs, memberKey)
        : null;
    if (settledStruct !== null) {
      return this.settledStructPromiseCall(
        n,
        settledStruct,
        memberKey!,
        unknownArity ? this.overlayUnknownArity(args, residual, 2) : args,
      );
    }

    // `join` converts each element of the array, as `"" + array` does. Its arguments
    // reach the native method below like any other.
    if (n.kind === "Call" && receiverAbs !== null && memberKey === "join") {
      for (const atom of flattenAlts(receiverAbs)) {
        if (atom.t === "struct" && atom.shape === "array" && !atom.fields.has("join")) {
          this.coerce(this.nativeArrayCallbackItem(atom, BOTTOM));
        }
      }
    }

    // Split kind: a CollectionDecl `n` fails the kind test; it has no receiver.
    if (
      n.kind === "Call" &&
      receiverAbs !== null &&
      memberKey !== null &&
      ARRAY_LOCAL_WRITE_METHODS.has(memberKey)
    ) {
      const receiverAtoms = flattenAlts(receiverAbs);
      if (
        receiverAtoms.length > 0 &&
        receiverAtoms.every((atom) => atom.t === "struct" && atom.shape === "array")
      ) {
        return this.nativeArrayPushCall(receiverAbs, args, unknownArity, residual);
      }
    }

    let ret: Abs = BOTTOM;
    const preCall = this.cloneState();
    let joinedStore: WalkState | null = null;
    let anyOpaque = false;
    let transientOwnedDraftOpaque = false;
    let transientOwnedValueOpaque = false;
    let nonProjectionOpaque = false;
    let openClientDataOpaque = false;
    let strictOpaque = false;
    let unreadMethodCall = false;
    let importedMethodCall = false;
    let analyzerOwnedOpaque = false;
    let unreadableCallee = false;

    for (const a of alts) {
      this.restoreState(preCall);
      switch (a.t) {
        case "fn": {
          const linkedLocal = linkedImportLocal(a.id);
          if (linkedLocal !== undefined) {
            this.refuseUnchargedInProbe(a);
            this.host.recordLinkedCall(this.def.name, a.id, "direct-call");
            // Callback data given to a parameter the callee stores in module state.
            if (this.host.discardsModuleContainerWrites()) {
              // Such a callee keeps every argument at a position it keeps.
              const stored = this.host.storedParametersOf(linkedLocal);
              const carried =
                stored === undefined
                  ? []
                  : [
                      // A kept argument, or one whose call result it keeps (callback data's
                      // result is callback data).
                      ...args.filter(
                        (_, index) =>
                          keepsArgument(stored.positions, index) ||
                          keepsResult(stored.positions, index),
                      ),
                      ...(unknownArity &&
                      (keepsArgument(stored.positions, args.length, args.length) ||
                        keepsResult(stored.positions, args.length, args.length))
                        ? [residual]
                        : []),
                    ].filter((value) => this.holdsUncharged(value));
              for (const { cell } of carried.length === 0 ? [] : stored!.cells) {
                this.assertModuleCellValueDiscardable(joinAbs(...carried), cell);
              }
            }
            // A linked callee's callback contract is not available to this
            // module-local analysis. Its callable arguments therefore follow
            // the existing opaque may-call path; the projector supplies the
            // callee's own exact effect summary separately.
            anyOpaque = true;
            nonProjectionOpaque = true;
            strictOpaque = true;
            ret = joinAbs(ret, UNKNOWN);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          this.host.recordLinkedCall(this.def.name, a.id, "direct-call");
          this.host.addCallEdge(this.def.name, a.id);
          const def = this.host.fnDef(a.id);
          let suppliedArgs = args;
          let callUnknownArity = unknownArity;
          let callResidual = residual;
          let dynamicReceiver = receiverAbs;
          const functionMember =
            receiverAbs !== null && flattenAlts(receiverAbs).every((atom) => atom.t === "fn");
          if (functionMember && def !== undefined && memberKey === "bind") {
            if (unknownArity)
              throw new EffectsRejectError(
                "KST_UNSUPPORTED_SOURCE_FORM",
                `${this.def.name}: bind argument arity is unknown`,
              );
            const leading = args.slice(1);
            const boundId = this.host.registerBoundFn(n, a, leading.length);
            const caps = new Map<string, LocId>();
            const values: Array<[string, Abs]> = [
              [THIS_BINDING, args[0] ?? UNDEF],
              [BOUND_TARGET_BINDING, a],
              [
                BOUND_ARGS_BINDING,
                structAbs(
                  new Map(leading.map((arg, i) => [String(i), arg])),
                  true,
                  BOTTOM,
                  "array",
                ),
              ],
            ];
            for (const [name, value] of values) {
              const loc = this.stableLoc(n, name, `bind:${a.id}:${name}`);
              this.store.set(loc, value);
              caps.set(name, loc);
            }
            ret = joinAbs(ret, { t: "fn", id: boundId, caps });
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (functionMember && (memberKey === "call" || memberKey === "apply")) {
            dynamicReceiver = unknownArity ? UNKNOWN_ARG : (args[0] ?? UNDEF);
            suppliedArgs = args.slice(1);
            if (memberKey === "apply") {
              const tuple = args[1] ?? UNDEF;
              const elements = spliceCompleteArrayAbs(tuple);
              if (tuple.t === "null" || tuple.t === "undef") suppliedArgs = [];
              else if (elements !== null) suppliedArgs = elements;
              else {
                suppliedArgs = [];
                callUnknownArity = true;
                callResidual = spreadResidualAbs(tuple);
              }
            }
          }
          const callArgs = callUnknownArity
            ? this.overlayUnknownArity(
                suppliedArgs,
                callResidual,
                def?.params.length ?? suppliedArgs.length,
                def?.paramNodes?.some(
                  (param) =>
                    PatternParam.is(param) && PatternParam.pattern(param).kind === "RestElement",
                ),
              )
            : suppliedArgs;
          if (n.kind === "New" && def?.bound)
            throw new EffectsRejectError(
              "KST_UNSUPPORTED_SOURCE_FORM",
              `${this.def.name}: bound constructor receiver is not modeled`,
            );
          const calleeFn = copyFn(a, this.overlayCallerAmbientCaps(a.caps));
          if (
            def !== undefined &&
            functionUsesThis(def) &&
            !def.lexicalThis &&
            // A construction binds its own receiver; a class member the analysis
            // bound to its receiver keeps it.
            def.classCtor === undefined &&
            !(def.classMember !== undefined && a.caps.has(THIS_BINDING))
          ) {
            const caps = new Map(calleeFn.caps);
            const receiverLoc = this.stableLoc(n, THIS_BINDING, `receiver:${a.id}`);
            this.store.set(
              receiverLoc,
              n.kind === "New" ? UNKNOWN_ARG : (dynamicReceiver ?? UNDEF),
            );
            caps.set(THIS_BINDING, receiverLoc);
            calleeFn.caps = caps;
          }
          const calleeContext = this.host.extendCallContext(
            this.callContext,
            this.host.sourceSite(n, `call:${this.def.name}`),
          );
          const calleeSeed: SummarySessionSeed = {
            // The caller owns the retained-session worklist. The callee
            // returns only new facts plus joined reentry checkpoints, so one
            // opaque point cannot recursively re-interpret the inherited set.
            full: emptySession(),
            identity: emptySession(),
            deferRecursiveEscape: false,
            deferSessionReentry: true,
            deferPrefixAtExit: true,
          };
          const seenReentryInputs = new Set<string>();
          while (true) {
            const entryKey = this.host.callableStateKey(
              calleeFn,
              callArgs,
              this.store,
              calleeContext,
              calleeSeed,
            );
            if (seenReentryInputs.has(entryKey)) break;
            seenReentryInputs.add(entryKey);
            const iterationPre = cloneStore(this.store);
            const summary = applyFnAuthorityTier(
              this.host.requestSummary(
                this.summaryKey,
                calleeFn,
                callArgs,
                this.store,
                calleeContext,
                calleeSeed,
              ),
              calleeFn,
              iterationPre,
            );
            this.mergeOwnerLocalCallee(def, summary.directEffects);
            this.host.recordClassDirectEffects(def, summary.directEffects);
            this.mergeCallee(summary.effects);
            // requestSummary already strong-applied the published postStore.
            for (const [loc, val] of summary.postStore) {
              this.propagateSequentialWrite(loc, this.store.get(loc) ?? val);
            }
            this.rewriteOwnedDraftArgs(callArgs, summary);
            this.rewriteReceiverAliases(calleeFn, iterationPre);
            const beforeReentryKey = this.host.callableStateKey(
              calleeFn,
              callArgs,
              this.store,
              calleeContext,
              calleeSeed,
            );
            // Apply this callee's scheduling checkpoint through the caller's
            // retained set. If it grows a callee input, replay the callee from
            // that new input so its remaining continuation sees the callback
            // post-state. Repeated structural inputs terminate locally; global
            // summary/session budgets remain the only work ceilings.
            this.absorbEscaped(summary.session, summary.reentryStore);
            ret = joinAbs(ret, summary.returns.t === "bottom" ? PLAIN : summary.returns);
            this.exprThrown = joinAbs(this.exprThrown, summary.thrown);
            const afterReentryKey = this.host.callableStateKey(
              calleeFn,
              callArgs,
              this.store,
              calleeContext,
              calleeSeed,
            );
            if (beforeReentryKey === afterReentryKey) break;
          }
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        }
        case "bound-effect":
          this.emitBound(a.effect);
          // A declared ambient callable has no no-callback contract. Its
          // authority-bearing arguments escape and may be invoked repeatedly.
          anyOpaque = true;
          unreadMethodCall = true;
          nonProjectionOpaque = true;
          strictOpaque = true;
          // Unchanged local state; return plain.
          ret = joinAbs(ret, PLAIN);
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        case "cap":
          if (runsItsCallback(a.path)) {
            // The callback runs with no arguments, and its effects are retained, as a `finally`
            // handler's are: its returned and thrown authority closes in the same worklist.
            ret = joinAbs(
              ret,
              this.settledStructPromiseCall(
                n,
                UNDEF,
                "finally",
                unknownArity ? this.overlayUnknownArity(args, residual, 1) : args,
              ),
            );
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          this.capabilityCallAbs(
            a,
            unknownArity
              ? this.overlayUnknownArity(args, residual, Math.max(args.length, 1))
              : args,
            unknownArity ? undefined : { callee: calleeNode!, args: argNodes },
          );
          ret = joinAbs(
            ret,
            this.admitsNativeArrayCallbacks() &&
              a.path.length === 3 &&
              a.path[0] === "db" &&
              a.path[1] === "collection" &&
              COLLECTION_OPERATION_NAMES.some((operation) => operation === a.path[2])
              ? localConsumerAbs("collection-promise")
              : PLAIN,
          );
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        case "unknown-throw":
          // Member-call on an unknown throw: envelope-tier may-effect, never
          // []. Path is whatever the source wrote; the throw itself is not
          // known to be ctx. Do not mark opaque — that would escape args as
          // if this were an unknown callee. capabilityCallAbs already walks
          // the args.
          this.capabilityCallAbs({ t: "cap", path: a.path, tier: "envelope" }, args);
          ret = joinAbs(ret, PLAIN);
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        case "foreign":
          // Opaque by construction: charge the reach and its grants, let the
          // arguments escape (closures may-invoked, authority widened). What it
          // returns is foreign too — a client object's methods are that
          // package's code — so a module-scope `const client = createClient()`
          // cannot launder later `client.get()` calls into plain ones.
          this.emitForeign(a);
          const adapter = collectionPromiseAdapter(a);
          if (adapter !== undefined) {
            if (unknownArity)
              throw new EffectsRejectError(
                "KST_UNSUPPORTED_SOURCE_FORM",
                `${this.def.name}: Promise method argument arity is unknown`,
              );
            const forwarded =
              adapter.mode === "call"
                ? args.slice(1)
                : args[1] === undefined || isDefinitelyNullishAbs(args[1])
                  ? []
                  : spliceCompleteArrayAbs(args[1]);
            if (forwarded === null)
              throw new EffectsRejectError(
                "KST_UNSUPPORTED_SOURCE_FORM",
                `${this.def.name}: Promise method apply tuple cannot be analyzed`,
              );
            const result = this.callEvaluated(
              n,
              calleeNode,
              localConsumerAbs(adapter.method),
              [],
              args[0] ?? UNDEF,
              null,
              { args: forwarded, unknownArity: false, residual: BOTTOM },
            );
            ret = joinAbs(ret, result);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (
            a.specifier === LOCAL_CONSUMER_SPECIFIER &&
            (a.imported === "array-from" || a.imported.startsWith("native-map:"))
          ) {
            if (unknownArity)
              throw new EffectsRejectError(
                "KST_UNSUPPORTED_SOURCE_FORM",
                `${this.def.name}: native collection call has unknown argument arity`,
              );
            ret = joinAbs(ret, this.nativeCollectionCall(n, a, args, receiverAbs));
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          // Only a native collection result supplies data to these handlers.
          // Retain may-invocations, rather than a synchronous call: the callback
          // can run after captured cells change, and its no-call path survives.
          // Returned/thrown authority closes in that same retained worklist.
          if (
            a.specifier === LOCAL_CONSUMER_SPECIFIER &&
            (a.imported === "collection-promise:then" ||
              a.imported === "collection-promise:catch" ||
              a.imported === "collection-promise:finally")
          ) {
            const mode =
              a.imported === "collection-promise:finally" ? "promise-finally" : "promise-value";
            const callbacks = unknownArity ? this.overlayUnknownArity(args, residual, 2) : args;
            for (const callback of callbacks.slice(
              0,
              a.imported === "collection-promise:then" ? 2 : 1,
            )) {
              for (const atom of flattenAlts(callback)) {
                if (atom.t === "fn") {
                  const def = this.host.fnDef(atom.id);
                  const caps = new Map(atom.caps);
                  if (def !== undefined && !def.lexicalThis && functionUsesThis(def)) {
                    const loc = this.stableLoc(n, THIS_BINDING, `promise:${atom.id}:receiver`);
                    this.store.set(loc, UNDEF);
                    caps.set(THIS_BINDING, loc);
                  }
                  this.escapeAbs({ ...atom, caps }, mode);
                } else if (
                  atom.t === "foreign" ||
                  atom.t === "cap" ||
                  atom.t === "bound-effect" ||
                  atom.t === "unresolved" ||
                  atom.t === "unknown-arg"
                ) {
                  this.escapeAbs(atom, mode);
                }
              }
            }
            ret = joinAbs(ret, localConsumerAbs("collection-promise"));
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER && a.imported === "signal-getter") {
            // A minted Solid accessor ignores leftover arguments. Invoking it
            // is not a Solid reach and must not re-run retained callbacks.
            ret = joinAbs(ret, this.readSolidAccessor(a));
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER && a.imported === "signal-setter") {
            const current =
              a.localStateLoc === undefined
                ? UNKNOWN
                : cloneAbs(this.store.get(a.localStateLoc) ?? UNDEF);
            const next =
              args[0] === undefined
                ? UNDEF
                : this.invokeOwnedCallback(args[0], "owned-value", current);
            if (a.localStateLoc !== undefined) {
              this.store.set(a.localStateLoc, next);
              this.propagateSequentialWrite(a.localStateLoc, next);
              this.recloseAndReprobe();
            }
            ret = joinAbs(ret, next);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER && a.imported === "store-setter") {
            const current =
              a.localStateLoc === undefined
                ? ownedDraftFromSeed(undefined)
                : cloneAbs(this.store.get(a.localStateLoc) ?? ownedDraftFromSeed(undefined));
            const next =
              args[0] === undefined
                ? current
                : this.invokeOwnedCallback(args[0], "owned-draft", current);
            if (a.localStateLoc !== undefined) {
              const committed = commitStoreState(next, current, a.localStateLoc);
              this.store.set(a.localStateLoc, committed);
              this.propagateSequentialWrite(a.localStateLoc, committed);
              this.rewriteOwnedDraftTree(committed);
              this.recloseAndReprobe();
            }
            ret = joinAbs(ret, UNDEF);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER && a.imported === "reaction-arm") {
            // rc.5: `(tracking: () => void) => void`. Tracking runs when armed
            // for its body effects and dependencies; its return is ignored and
            // must not escape. The arming function itself returns undefined.
            if (args[0] !== undefined) {
              this.invokeOwnedCallback(args[0], "owned-value");
            }
            ret = joinAbs(ret, UNDEF);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (
            a.specifier === LOCAL_CONSUMER_SPECIFIER &&
            (a.imported === "error-reset" || a.imported === "promise-reject")
          ) {
            // Exact reset/reject callbacks return void. Leftover arguments are
            // not invoked; calling the UNDEF result follows definite
            // non-callable handling. A rejection reason reaches any later
            // handler, so its authority escapes.
            if (a.imported === "promise-reject" && args.length > 0) {
              this.escapeAbs(joinAbs(...args), "opaque");
            }
            ret = joinAbs(ret, UNDEF);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER && a.imported === "promise-resolve") {
            // Promise resolution assimilates a thenable. Escape the supplied
            // value so foreign/capability-backed `then` authority cannot
            // disappear merely because the resolver itself is exact.
            if (args.length > 0) this.escapeAbs(joinAbs(...args), "opaque");
            ret = joinAbs(ret, UNDEF);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          const solidResult = this.nativeSolidCallResult(n, a, args);
          if (solidResult !== null) {
            ret = joinAbs(ret, solidResult);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          anyOpaque = true;
          if (a.callbackInvocation === "owned-draft") {
            transientOwnedDraftOpaque = true;
          } else if (a.callbackInvocation === "owned-value") {
            transientOwnedValueOpaque = true;
          } else {
            nonProjectionOpaque = true;
            strictOpaque = true;
          }
          if (a.specifier === LOCAL_CONSUMER_SPECIFIER) {
            unreadMethodCall = true;
            analyzerOwnedOpaque = true;
          } else importedMethodCall = true;
          const foreignReturn =
            a.specifier === LOCAL_CONSUMER_SPECIFIER
              ? UNKNOWN
              : (this.optimisticViewResult(n, calleeNode, a) ?? cloneAbs(a));
          ret = joinAbs(ret, foreignReturn);
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        case "null":
        case "undef":
          // Definite non-callables throw after JavaScript evaluates the
          // argument expressions. They never receive or retain those argument
          // values, so do not fabricate opaque callback escape.
          ret = joinAbs(ret, PLAIN);
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        case "bool":
        case "plain":
        case "struct":
        case "ctor":
        case "bottom":
        case "unknown": {
          // A member a foreign holder may have replaced is that code.
          if (a.t === "unknown") importedMethodCall = true;
          // Split kind: a CollectionDecl `n` fails the kind test; it has no receiver.
          if (
            (n.kind === "Call" || n.kind === "ChainCall") &&
            receiverAbs !== null &&
            memberKey !== null &&
            ARRAY_CALLBACK_METHODS.has(memberKey) &&
            // A load-time callback runs now, over the receiver's items: it is not a later escape.
            // So does one in any function of a relaxed unit, on a helper's parameter too.
            (this.moduleLevel || this.admitsNativeArrayCallbacks() || activeRelaxedMembers)
          ) {
            ret = joinAbs(
              ret,
              this.nativeArrayCallbackCall(
                n,
                receiverAbs,
                memberKey,
                unknownArity ? this.overlayUnknownArity(args, residual, 2) : args,
                unknownArity,
              ),
            );
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          if (
            a.t === "plain" &&
            receiverAbs !== null &&
            memberKey !== null &&
            this.isRelaxedMemberCall(n, a, memberKey)
          ) {
            // callEvaluated gives the arguments their native calling convention.
            ret = joinAbs(ret, PLAIN);
            joinedStore =
              joinedStore === null
                ? this.cloneState()
                : this.joinWalkState(joinedStore, this.cloneState());
            break;
          }
          // Opaque/plain: unchanged state + may-escape of arguments.
          // `new` of a roster constructor is a defined instance. A Call
          // result is unmodelled — UNKNOWN, not PLAIN — so a defaulted
          // imported capability binding degrades to envelope instead of suppressing
          // the write (`helper([undefined].at(0))`). This is not the
          // `known ?? UNDEF` fallback; defined members stay PLAIN.
          // A defined member of an authority-bearing receiver returns
          // the element Abs when known (`[ctx].at(0)`), else UNKNOWN.
          anyOpaque = true;
          nonProjectionOpaque = true;
          // A computed key may name any inherited built-in (`a[k](cb)`).
          if (
            a.t === "unknown" ||
            (receiverAbs !== null && memberKey === null) ||
            (a.t === "plain" && !inheritedMember(receiverAbs, memberKey))
          ) {
            unreadableCallee = true;
          }
          const isOpenClientData = a.t === "struct" && a.shape === "open-client-prop";
          if (isOpenClientData) openClientDataOpaque = true;
          else strictOpaque = true;
          if (a.t === "unknown") this.readCallbackData(a);
          let minted: Abs =
            n.kind === "New"
              ? PLAIN
              : isOpenClientData
                ? openClientPropAbs()
                : a.t === "unknown"
                  ? a
                  : UNKNOWN;
          if (n.kind !== "New" && receiverAbs !== null && memberKey !== null) {
            const modelled = definedMemberCallResult(receiverAbs, memberKey);
            if (modelled !== null) minted = modelled;
          }
          ret = joinAbs(ret, minted);
          joinedStore =
            joinedStore === null
              ? this.cloneState()
              : this.joinWalkState(joinedStore, this.cloneState());
          break;
        }
        case "unknown-arg":
          // Already rejected as callee above; treat as unreachable arm.
          break;
        case "alt":
        case "unresolved":
        case "tdz":
          break;
      }
    }

    if (joinedStore !== null) this.restoreState(joinedStore);
    else this.restoreState(preCall);

    // Opaque callee may invoke escaped closures: merge possible effects, join
    // callback post-state with unchanged pre-escape state (may-call).
    if (anyOpaque) {
      // One shared escape fixpoint: callbacks may be invoked in any order, so
      // state growth from a later argument must requeue earlier arguments.
      if (transientOwnedDraftOpaque && args[0] !== undefined) {
        this.invokeOwnedCallback(args[0], "owned-draft");
      }
      if (transientOwnedValueOpaque && args[0] !== undefined) {
        this.invokeOwnedCallback(args[0], "owned-value");
      }
      if (nonProjectionOpaque) this.host.recordReentrantOpaque(this.def.name);
      // Code this analysis does not read here, called through a receiver
      // (`o.m()`, `o[k]()`, `o.m?.()`), runs with it as `this`.
      const receiverEscapes = (importedMethodCall || unreadableCallee) && receiverAbs !== null;
      if (receiverEscapes) {
        this.escapeMethodReceiver(this.host.sourceSite(n, "method-receiver"), receiverAbs);
      } else if (unreadMethodCall && receiverAbs !== null && memberKey !== null) {
        this.holdUnreadReceiver(receiverAbs);
      }
      const opaqueArgs = nonProjectionOpaque ? args : args.slice(1);
      const opaqueRoot = joinAbs(...opaqueArgs, unknownArity ? residual : BOTTOM);
      if (opaqueRoot.t !== "bottom") {
        // Code the analysis cannot read calls the escaped callbacks with what
        // it holds: what escaped here or earlier, so unmodelled data. An
        // analyzer-owned consumer, or a method whose receiver did not escape
        // (a built-in borrowed as `then: [].forEach`), may pass the
        // receiver's authority instead.
        const receiverKept =
          !receiverEscapes && receiverAbs !== null && absCarriesAuthority(receiverAbs);
        this.escapeAbs(
          opaqueRoot,
          openClientDataOpaque && !strictOpaque
            ? "open-client-data"
            : analyzerOwnedOpaque || receiverKept
              ? "opaque"
              : "foreign-data",
        );
      } else if (nonProjectionOpaque) {
        this.recloseAndReprobe();
      }
      this.reprobeDiscards();
      // Each callback post-store is already may-joined with its pre-invocation
      // store by runEscapeFixpoint. Retained facts mean the opaque consumer may
      // hold that authority, not that it definitely invokes it, so adding the
      // pre-escape session as a separate factless alternative would duplicate
      // the same zero-invocation behavior and form a power set across calls.
    }

    // Ambient `new Set(iterable)` is a collection of that iterable's elements.
    // A lexical Set already dispatched as fn and its return stands.
    // Gate on the resolved callee Abs, not the Ident spelling (`const S = Set`).
    if (n.kind === "New" && alts.length === 1) {
      const collection = this.constructedSetAbs(alts[0]!, args);
      if (collection !== null) return collection;
    }
    if (this.mintsNativePromise(n, calleeNode, alts, receiverAbs, memberKey)) {
      return localConsumerAbs("collection-promise");
    }
    return ret.t === "bottom" ? PLAIN : ret;
  }

  /**
   * Code the analysis cannot read, called as a method, receives its receiver
   * as `this`: the receiver's containers are held foreign
   * ({@link holdContainersForeign}). The receiver's authority does not escape.
   */
  private holdUnreadReceiver(receiver: Abs): void {
    const held = new Set<string>();
    collectLocalContainerIds(receiver, held);
    if (this.holdContainersForeign(held)) this.recloseAndReprobe();
  }

  /**
   * Code the analysis cannot read, invoked as a method (an imported or
   * unknown callee, a conversion method, an array's iterator), runs with its
   * receiver as `this` and can reach every member: the receiver's authored
   * objects escape, and so are held. Their members run as that code would
   * call them: with unmodelled data arguments ("foreign-data"), and
   * `this`-using methods with that same receiver.
   */
  private escapeMethodReceiver(site: string, receiver: Abs): void {
    const structs = flattenAlts(receiver).flatMap((atom) =>
      atom.t === "struct" && atom.shape !== "open-client-prop" ? [atom] : [],
    );
    if (structs.length === 0) return;
    const value = joinAbs(...structs);
    const bind = (member: Abs): Abs =>
      joinAbs(
        ...flattenAlts(member).map((atom): Abs => {
          if (atom.t !== "fn" || atom.caps.has(THIS_BINDING)) return atom;
          const def = this.host.fnDef(atom.id);
          if (def === undefined || def.lexicalThis || !functionUsesThis(def)) return atom;
          const loc = this.host.allocRegionLoc(
            this.locContext,
            `${site}:${atom.id}:receiver`,
            THIS_BINDING,
          );
          this.store.set(loc, joinAbs(this.store.get(loc) ?? BOTTOM, value));
          return { ...atom, caps: new Map([...atom.caps, [THIS_BINDING, loc]]) };
        }),
      );
    this.escapeAbs(
      joinAbs(
        ...structs.map((struct) =>
          copyStruct(
            struct,
            new Map([...struct.fields].map(([key, field]) => [key, bind(field)])),
            bind(struct.residual),
          ),
        ),
      ),
      "foreign-data",
    );
  }

  /**
   * `Promise.resolve/reject/all/...` and the ambient `fetch` return a native
   * Promise. Their arguments already escaped above, so the settled value is
   * unmodelled data, exactly as `await` of the call's result gives.
   */
  private mintsNativePromise(
    n: NormNode,
    calleeNode: NormNode,
    alts: readonly Abs[],
    receiverAbs: Abs | null,
    memberKey: string | null,
  ): boolean {
    if ((n.kind !== "Call" && n.kind !== "ChainCall") || !this.admitsNativeArrayCallbacks())
      return false;
    if (alts.length !== 1 || alts[0]!.t !== "plain") return false;
    if (receiverAbs !== null && memberKey !== null) {
      const receivers = flattenAlts(receiverAbs);
      return (
        NATIVE_PROMISE_STATICS.has(memberKey) &&
        receivers.length === 1 &&
        receivers[0]!.t === "ctor" &&
        receivers[0]!.name === "Promise"
      );
    }
    return (
      calleeNode.kind === "Ident" &&
      Ident.name(calleeNode) === "fetch" &&
      !this.envHas("fetch") &&
      !this.host.bindsModuleName("fetch")
    );
  }

  /**
   * Native Solid result shapes keyed by resolved `solid-js` export identity.
   * Type arguments are never operands: the caller passes runtime arguments only.
   * Returns null for unknown exports so they stay on the opaque foreign path.
   */
  private nativeSolidCallResult(
    n: NormNode,
    factory: Extract<Abs, { t: "foreign" }>,
    args: readonly Abs[],
  ): Abs | null {
    if (factory.specifier !== "solid-js") return null;
    switch (factory.imported) {
      case "createSignal":
      case "createOptimistic":
        return this.mintSolidSignalPair(n, args);
      case "createStore":
      case "createOptimisticStore":
        return this.mintSolidStorePair(n, args);
      case "createProjection":
        return this.mintSolidProjection(n, args);
      case "createMemo":
        return this.mintSolidMemoAccessor(n, args);
      case "createEffect":
        return this.mintSolidTwoPhaseEffect(args, "effect");
      case "createRenderEffect":
        return this.mintSolidTwoPhaseEffect(args, "render-effect");
      case "createTrackedEffect":
        return this.mintSolidTrackedEffect(args);
      case "createErrorBoundary":
        return this.mintSolidErrorBoundary(n, args);
      case "createLoadingBoundary":
        if (args[0] !== undefined) {
          this.invokeOwnedCallback(args[0], "owned-value");
          this.escapeAbs(args[0], "owned-value");
        }
        if (args[1] !== undefined) {
          this.invokeOwnedCallback(args[1], "owned-value");
          this.escapeAbs(args[1], "owned-value");
        }
        if (args[2] !== undefined) this.escapeAbs(args[2], "opaque");
        return localConsumerAbs("signal-getter");
      case "createRevealOrder":
        if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
        return args[0] === undefined ? UNDEF : this.invokeOwnedCallback(args[0], "owned-value");
      case "createRoot":
        if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
        return args[0] === undefined
          ? UNDEF
          : this.invokeOwnedCallback(args[0], "owned-value", PLAIN);
      case "runWithOwner":
        return args[1] === undefined ? UNDEF : this.invokeOwnedCallback(args[1], "owned-value");
      case "untrack":
        return args[0] === undefined ? UNDEF : this.invokeOwnedCallback(args[0], "owned-value");
      case "createReaction":
        if (args[0] !== undefined) this.escapeAbs(args[0], "opaque");
        if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
        return localConsumerAbs("reaction-arm", { callbackInvocation: "owned-value" });
      default:
        return null;
    }
  }

  /**
   * The public optimistic list view exposes platform-owned display rows.
   * Only the exact installed helper in an open client owns this result;
   * unrelated package objects keep their opaque callback contract. Its call,
   * grants, and retained arguments still follow the foreign path above.
   */
  private optimisticViewResult(
    node: NormNode,
    calleeNode: NormNode,
    factory: Extract<Abs, { t: "foreign" }>,
  ): Abs | null {
    if (
      !this.admitsCompiledClientNativeSlice() ||
      factory.specifier !== "karst/reactive-data" ||
      factory.imported !== "createOptimisticView"
    )
      return null;
    const callee = unwrapAsExpr(calleeNode);
    const receiver =
      callee.kind === "Member" && Member.name(callee) === "createOptimisticView"
        ? Member.object(callee)
        : undefined;
    const local =
      callee.kind === "Ident"
        ? Ident.name(callee)
        : receiver?.kind === "Ident"
          ? Ident.name(receiver)
          : undefined;
    if (local === undefined || !this.importLocalVisible(local)) return null;
    const binding = this.host.lookupForeign(local);
    if (
      binding?.specifier !== factory.specifier ||
      binding.imported !== (callee.kind === "Ident" ? factory.imported : "*")
    )
      return null;
    const stateLoc = this.stableLoc(node, "display-rows", "optimistic-view:rows");
    this.declared.add(stateLoc);
    this.store.set(stateLoc, structAbs(new Map(), false, openClientPropAbs(), "array"));
    return structAbs(
      new Map([["rows", localConsumerAbs("signal-getter", { localStateLoc: stateLoc })]]),
      false,
      cloneAbs(factory),
      "object",
    );
  }

  /**
   * rc.5 two-phase effects: compute runs, then apply receives that result.
   * Missing apply is the deprecated one-argument form — do not fabricate it.
   * Apply may return cleanup, which runs on disposal. The factory returns void.
   */
  private mintSolidTwoPhaseEffect(args: readonly Abs[], kind: "effect" | "render-effect"): Abs {
    if (args[2] !== undefined) this.escapeAbs(args[2], "opaque");
    const compute = args[0];
    const applyArg = args[1];
    if (compute === undefined) return UNDEF;
    const apply =
      applyArg === undefined
        ? undefined
        : kind === "effect"
          ? solidEffectApply(applyArg)
          : solidRenderEffectApply(applyArg);
    if (apply === undefined) return UNDEF;

    const thrownBefore = this.exprThrown;
    this.exprThrown = BOTTOM;
    const computed = this.invokeOwnedCallback(compute, "owned-value");
    const caught = this.takeExprThrown();
    this.exprThrown = thrownBefore;

    const afterCompute = this.cloneState();
    const cleanup = this.invokeOwnedCallback(apply, "owned-value", computed);
    this.invokeReturnedCleanup(cleanup);

    if (kind === "effect" && applyArg !== undefined) {
      const error = solidEffectError(applyArg);
      if (error !== undefined) {
        const afterApply = this.cloneState();
        this.restoreState(afterCompute);
        const err = caught.t !== "bottom" && isAuthorityThrow(caught) ? caught : UNKNOWN_THROW;
        this.invokeOwnedCallback(error, "owned-value", err);
        this.restoreState(this.joinWalkState(afterApply, this.cloneState()));
      }
    }
    return UNDEF;
  }

  /** rc.5 tracked effect: one callback, optional cleanup return, void factory. */
  private mintSolidTrackedEffect(args: readonly Abs[]): Abs {
    if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
    if (args[0] === undefined) return UNDEF;
    const cleanup = this.invokeOwnedCallback(args[0], "owned-value");
    this.invokeReturnedCleanup(cleanup);
    return UNDEF;
  }

  private invokeReturnedCleanup(cleanup: Abs): void {
    if (!flattenAlts(cleanup).some(isComputeAtom)) return;
    this.invokeOwnedCallback(cleanup, "owned-value");
  }

  private mintSolidProjection(n: NormNode, args: readonly Abs[]): Abs {
    const stateLoc = this.stableLoc(n, "projection-state", "projection:state");
    this.declared.add(stateLoc);
    const seed = stampOwnedDraftIdentities(ownedDraftFromSeed(args[1]), stateLoc);
    const projected =
      args[0] === undefined ? seed : this.invokeOwnedCallback(args[0], "owned-draft", seed);
    if (args[2] !== undefined) this.escapeAbs(args[2], "opaque");
    const proxy = commitStoreState(projected, seed, stateLoc);
    this.store.set(stateLoc, proxy);
    this.recloseAndReprobe();
    return proxy;
  }

  /**
   * rc.5 wrapper is `(fn, fallback) => Accessor<T | U>`. Fallback is
   * conditional: join the success arm with possible fallback effects/values.
   * The success callback's thrown lane is consumed and fed to `error()`;
   * fallback throws stay uncaught. Reset is exact `() => void`.
   */
  private mintSolidErrorBoundary(n: NormNode, args: readonly Abs[]): Abs {
    const thrownBefore = this.exprThrown;
    this.exprThrown = BOTTOM;
    let success: Abs = UNDEF;
    if (args[0] !== undefined) {
      success = this.invokeOwnedCallback(args[0], "owned-value");
      this.escapeAbs(args[0], "owned-value");
    }
    const caught = this.takeExprThrown();
    this.exprThrown = thrownBefore;
    let cell = success;
    if (args[1] !== undefined) {
      const errorLoc = this.stableLoc(n, "error-boundary-error", "error-boundary:error");
      this.declared.add(errorLoc);
      this.store.set(
        errorLoc,
        caught.t !== "bottom" && isAuthorityThrow(caught) ? caught : UNKNOWN_THROW,
      );
      const afterSuccess = this.cloneState();
      const error = localConsumerAbs("signal-getter", { localStateLoc: errorLoc });
      const reset = localConsumerAbs("error-reset");
      const fallback = this.invokeOwnedCallback(args[1], "owned-value", undefined, [error, reset]);
      cell = joinAbs(success, fallback);
      this.restoreState(this.joinWalkState(afterSuccess, this.cloneState()));
    }
    const stateLoc = this.stableLoc(n, "error-boundary-state", "error-boundary:state");
    this.declared.add(stateLoc);
    this.store.set(stateLoc, cell);
    this.recloseAndReprobe();
    return localConsumerAbs("signal-getter", { localStateLoc: stateLoc });
  }

  private mintSolidSignalPair(n: NormNode, args: readonly Abs[]): Abs {
    const initial = args[0] ?? UNDEF;
    const computed: Abs[] = [];
    const values: Abs[] = [];
    for (const atom of flattenAlts(initial)) {
      if (isComputeAtom(atom)) computed.push(atom);
      else values.push(atom);
    }
    const lazyMode = computed.length > 0 ? callOptionsLazyMode(n, args, 1) : "eager";
    const runEager = computed.length > 0 && (lazyMode === "eager" || lazyMode === "both");
    const keepDeferred = computed.length > 0 && (lazyMode === "deferred" || lazyMode === "both");
    let cell: Abs = BOTTOM;
    let deferredCompute: Abs | undefined;
    if (computed.length > 0) {
      const compute = joinAbs(...computed);
      if (runEager) {
        const beforeEager = this.cloneState();
        try {
          cell = joinAbs(cell, this.invokeOwnedCallback(compute, "owned-value"));
        } catch (e) {
          if (lazyMode !== "both" || !isTdzReject(e)) throw e;
          this.restoreState(beforeEager);
        }
      }
      if (keepDeferred) deferredCompute = compute;
    }
    if (values.length > 0) cell = joinAbs(cell, ...values);
    if (cell.t === "bottom" && deferredCompute === undefined) cell = UNDEF;
    if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
    const stateLoc = this.stableLoc(n, "signal-state", "signal:state");
    this.declared.add(stateLoc);
    if (cell.t !== "bottom") this.store.set(stateLoc, cell);
    let computeLoc: LocId | undefined;
    if (deferredCompute !== undefined) {
      computeLoc = this.stableLoc(n, "signal-compute", "signal:compute");
      this.declared.add(computeLoc);
      this.store.set(computeLoc, deferredCompute);
    }
    this.recloseAndReprobe();
    return structAbs(
      new Map([
        [
          "0",
          localConsumerAbs("signal-getter", {
            localStateLoc: stateLoc,
            ...(computeLoc === undefined ? {} : { deferredComputeLoc: computeLoc }),
          }),
        ],
        [
          "1",
          localConsumerAbs("signal-setter", {
            callbackInvocation: "owned-value",
            localStateLoc: stateLoc,
          }),
        ],
      ]),
      true,
      BOTTOM,
      "array",
    );
  }

  private mintSolidStorePair(n: NormNode, args: readonly Abs[]): Abs {
    const first = args[0];
    const derived = first !== undefined && flattenAlts(first).some(isComputeAtom);
    const stateLoc = this.stableLoc(n, "store-state", "store:state");
    this.declared.add(stateLoc);
    const setter = localConsumerAbs("store-setter", {
      callbackInvocation: "owned-draft",
      localStateLoc: stateLoc,
    });
    let snapshot: Abs;
    if (derived) {
      const seed = stampOwnedDraftIdentities(ownedDraftFromSeed(args[1]), stateLoc);
      snapshot = this.invokeOwnedCallback(first!, "owned-draft", seed);
      if (args[2] !== undefined) this.escapeAbs(args[2], "opaque");
    } else {
      if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
      snapshot = ownedDraftFromSeed(first);
    }
    const proxy = commitStoreState(
      snapshot,
      derived ? ownedDraftFromSeed(args[1]) : ownedDraftFromSeed(first),
      stateLoc,
    );
    this.store.set(stateLoc, proxy);
    this.recloseAndReprobe();
    return structAbs(
      new Map([
        ["0", proxy],
        ["1", setter],
      ]),
      true,
      BOTTOM,
      "array",
    );
  }

  private mintSolidMemoAccessor(n: NormNode, args: readonly Abs[]): Abs {
    const lazyMode = callOptionsLazyMode(n, args, 1);
    if (args[1] !== undefined) this.escapeAbs(args[1], "opaque");
    if (args[0] === undefined) return localConsumerAbs("signal-getter");
    const runEager = lazyMode === "eager" || lazyMode === "both";
    const keepDeferred = lazyMode === "deferred" || lazyMode === "both";
    const stateLoc = this.stableLoc(n, "memo-state", "memo:state");
    this.declared.add(stateLoc);
    if (runEager) {
      const beforeEager = this.cloneState();
      try {
        this.store.set(stateLoc, this.invokeOwnedCallback(args[0], "owned-value"));
      } catch (e) {
        if (lazyMode !== "both" || !isTdzReject(e)) throw e;
        this.restoreState(beforeEager);
      }
    }
    let computeLoc: LocId | undefined;
    if (keepDeferred) {
      computeLoc = this.stableLoc(n, "memo-compute", "memo:compute");
      this.declared.add(computeLoc);
      this.store.set(computeLoc, args[0]);
    }
    this.recloseAndReprobe();
    return localConsumerAbs("signal-getter", {
      localStateLoc: stateLoc,
      ...(computeLoc === undefined ? {} : { deferredComputeLoc: computeLoc }),
    });
  }

  /** Read a minted Solid accessor, running a deferred compute on first demand. */
  private readSolidAccessor(getter: Extract<Abs, { t: "foreign" }>): Abs {
    let result: Abs = BOTTOM;
    if (getter.localStateLoc !== undefined && this.store.has(getter.localStateLoc)) {
      result = joinAbs(result, this.store.get(getter.localStateLoc) ?? UNDEF);
    }
    let ranDeferred = false;
    if (getter.deferredComputeLoc !== undefined) {
      const compute = this.store.get(getter.deferredComputeLoc);
      if (compute !== undefined && compute.t !== "bottom") {
        result = joinAbs(result, this.invokeOwnedCallback(compute, "owned-value"));
        ranDeferred = true;
      }
    }
    if (result.t === "bottom") {
      return getter.localStateLoc === undefined && getter.deferredComputeLoc === undefined
        ? UNKNOWN
        : UNDEF;
    }
    if (ranDeferred && getter.localStateLoc !== undefined) {
      this.store.set(getter.localStateLoc, result);
      this.propagateSequentialWrite(getter.localStateLoc, result);
      this.recloseAndReprobe();
    }
    return result;
  }

  /** Invoke an exact owned updater and return its resulting value/draft. */
  private invokeOwnedCallback(
    root: Abs,
    invocation: "owned-draft" | "owned-value",
    ownedInput?: Abs,
    ownedArgs?: readonly Abs[],
    receiver: Abs = UNKNOWN_ARG,
  ): Abs {
    // A function-valued setter argument, an executor or a callback is called.
    this.rejectModuleCellCode(root);
    let result: Abs = BOTTOM;
    for (const atom of flattenAlts(root)) {
      if (atom.t === "foreign") {
        // Solid invokes function-valued setters/updaters. An imported function
        // is executable authority even though it has no local FnDef.
        this.emitForeign(atom);
        result = joinAbs(result, cloneAbs(atom));
        continue;
      }
      if (atom.t === "bound-effect") {
        this.emitBound(atom.effect);
        result = joinAbs(result, PLAIN);
        continue;
      }
      if (atom.t !== "fn") {
        // Non-callable setter arguments are direct replacement values.
        result = joinAbs(
          result,
          invocation === "owned-draft" ? ownedDraftFromSeed(atom) : cloneAbs(atom),
        );
        continue;
      }
      const def = this.host.fnDef(atom.id);
      if (def === undefined) {
        result = joinAbs(result, UNKNOWN);
        continue;
      }
      this.host.recordLinkedCall(this.def.name, atom.id, "direct-call");
      this.host.addCallEdge(this.def.name, atom.id);
      const callback = copyFn(atom, this.overlayCallerAmbientCaps(atom.caps));
      if (functionUsesThis(def) && !def.lexicalThis) {
        const caps = new Map(callback.caps);
        const loc = this.host.allocRegionLoc(
          this.locContext,
          `${invocation}:${atom.id}:receiver`,
          THIS_BINDING,
        );
        this.store.set(loc, receiver);
        caps.set(THIS_BINDING, loc);
        callback.caps = caps;
      }
      const pre = cloneStore(this.store);
      const callbackArgs = this.host.escapeArgsFor(atom.id, invocation);
      if (invocation === "owned-draft") callbackArgs[0] = ownedDraftFromSeed(ownedInput);
      else if (ownedInput !== undefined)
        callbackArgs[0] = withoutContainerIds(cloneAbs(ownedInput));
      if (ownedArgs !== undefined) {
        // These native callback protocols supply an exact tuple. Extra formal
        // parameters are absent (and may select defaults), not future values.
        callbackArgs.length = ownedArgs.length;
        for (let i = 0; i < ownedArgs.length; i++) {
          callbackArgs[i] = cloneAbs(ownedArgs[i]!);
        }
      }
      const callbackContext = this.host.extendCallContext(
        this.callContext,
        `${invocation}:${atom.id}`,
      );
      const summary = applyFnAuthorityTier(
        this.host.requestSummary(
          this.summaryKey,
          callback,
          callbackArgs,
          this.store,
          callbackContext,
        ),
        callback,
        pre,
      );
      this.mergeOwnerLocalCallee(def, summary.directEffects);
      this.mergeCallee(summary.effects);
      for (const [loc, value] of summary.postStore) {
        this.propagateSequentialWrite(loc, this.store.get(loc) ?? value);
      }
      this.rewriteReceiverAliases(callback, pre);
      this.absorbEscaped(summary.session, summary.reentryStore);
      if (invocation === "owned-draft") {
        const draft =
          summary.firstParamValue.t === "bottom"
            ? ownedDraftFromSeed(ownedInput)
            : summary.firstParamValue;
        const returned = summary.returns;
        if (isStoreVoidReturn(returned)) {
          result = joinAbs(result, draft);
        } else if (isStoreReplacementReturn(returned)) {
          result = joinAbs(result, ownedDraftFromSeed(returned));
        } else {
          result = joinAbs(result, draft, ownedDraftFromSeed(returned));
        }
      } else {
        result = joinAbs(result, summary.returns.t === "bottom" ? UNDEF : summary.returns);
      }
      this.exprThrown = joinAbs(this.exprThrown, summary.thrown);
    }
    return result.t === "bottom" ? UNDEF : result;
  }

  /**
   * Identified local-array `push`: store arguments on the identified array in
   * evaluation order and rewrite every alias. Generic callable and injected
   * owners refuse rather than opaque-escaping the payload (no silent
   * observe-and-drop). Server-callable and linked analysis admit identified
   * arrays.
   */
  private nativeArrayPushCall(
    receiver: Abs,
    args: readonly Abs[],
    unknownArity: boolean,
    spreadResidual: Abs,
  ): Abs {
    if (!this.admitsIdentifiedLocalArrayWrites()) {
      localContainerWriteReject(this.def.name);
    }
    const extras = unknownArity ? [...args, spreadResidual] : args;
    const byId = new Map<LocId, Abs[]>();
    for (const atom of flattenAlts(receiver)) {
      if (atom.t !== "struct" || atom.shape !== "array" || atom.containerId === undefined) {
        localContainerWriteReject(this.def.name);
      }
      const next = pushOntoArrayAbs(atom, extras, unknownArity);
      const group = byId.get(atom.containerId) ?? [];
      group.push(next);
      byId.set(atom.containerId, group);
    }
    if (byId.size === 0) localContainerWriteReject(this.def.name);
    for (const [id, nexts] of byId) {
      if (extras.length > 0) this.discardIntoModuleContainer(id, joinAbs(...extras));
      this.rewriteIdentifiedLocalContainer(id, joinAbs(...nexts));
    }
    this.recloseAndReprobe();
    return PLAIN;
  }

  /**
   * `await` assimilates a thenable: the engine calls its `then` with resolve
   * and reject. An authored `then` runs with the exact settle callbacks, whose
   * arguments escape; the awaited value is then unmodelled data. A struct
   * whose `then` may be absent also settles as itself.
   */
  /**
   * A yielded value reaches whoever iterates the generator, which this analysis
   * does not connect to the `yield`: its authority escapes at the yield. An
   * unknown argument is the opaque caller's own value echoed back.
   */
  private escapeYielded(value: Abs): void {
    const authority = flattenAlts(value).filter(
      (atom) => atom.t !== "unknown-arg" && absCarriesAuthority(atom),
    );
    if (authority.length > 0) this.escapeAbs(joinAbs(...authority), "opaque");
  }

  /** The value `await` of `value` produces (also each `for await` element). */
  private awaited(value: Abs): Abs {
    // Another module's `let` may hold a thenable whose `then` would run.
    this.rejectModuleCellCode(value);
    for (const atom of flattenAlts(value)) {
      if (atom.t === "foreign" && !isDatabaseImportPromise(atom)) this.emitForeign(atom);
    }
    // A value whose class was lost may be an instance whose `then` runs.
    let byName: Abs = BOTTOM;
    if (this.host.hasClasses()) {
      const site = this.classSiteNode("await");
      const atoms = flattenAlts(value).filter(
        (atom) => !isDatabaseImportPromise(atom) && !isCollectionPromise(atom),
      );
      const settle = [localConsumerAbs("promise-resolve"), localConsumerAbs("promise-reject")];
      for (const role of ["get", "method"] as const) {
        const calls = this.byNameCalls(atoms, "then", role, site);
        if (calls.length > 0) {
          this.invokeClassMembers(site, calls, role === "method" ? settle : []);
          byName = UNKNOWN;
        }
      }
    }
    return joinAbs(
      byName,
      ...flattenAlts(value).map((atom) =>
        isDatabaseImportPromise(atom)
          ? databaseModuleNamespace()
          : isCollectionPromise(atom)
            ? UNKNOWN
            : atom.t === "struct"
              ? this.awaitAuthoredThenable(atom)
              : atom,
      ),
    );
  }

  private awaitAuthoredThenable(atom: Extract<Abs, { t: "struct" }>): Abs {
    if (atom.shape === "open-client-prop") return atom;
    // An instance's `then` is its class's.
    const thenMember =
      atom.classMark === undefined
        ? structAtKey(atom, "then")
        : this.readMember(atom, "then", this.classSiteNode("await"), (other) => other);
    this.rejectModuleCellCode(thenMember);
    const then = flattenAlts(thenMember);
    const callable = then.filter(
      (part) =>
        part.t === "fn" || part.t === "foreign" || part.t === "bound-effect" || part.t === "cap",
    );
    // A `then` this analysis cannot read (a built-in such as `[].forEach`,
    // or a parameter another module's caller filled) receives the thenable
    // as `this` and settles with what it reaches: unmodelled data. A
    // capability may call into it with authority of its own.
    const unread = then.filter(
      (part) => isUnreadableCallable(part) || part.t === "cap" || part.t === "unknown-arg",
    );
    if (unread.length > 0 && absCarriesAuthority(atom)) {
      this.escapeAbs(atom, unread.some((part) => part.t === "cap") ? "opaque" : "foreign-data");
    }
    if (callable.length === 0 && unread.length === 0) return atom;
    const settle = [localConsumerAbs("promise-resolve"), localConsumerAbs("promise-reject")];
    for (const part of callable) {
      if (part.t === "cap") this.escapeAbs(part, "opaque");
      else this.invokeOwnedCallback(part, "owned-value", undefined, settle, atom);
    }
    const settles = then.every(
      (part) => unread.includes(part) || callable.some((known) => known === part),
    );
    return settles ? UNKNOWN : joinAbs(UNKNOWN, atom);
  }

  /**
   * Native `Promise.prototype.then/catch/finally` on an authored async call's
   * settled struct, possibly joined with native Promises
   * ({@link settledStructPromiseValue}). A fulfilment handler receives the
   * joined settled value, as `await` of the receiver gives; a rejection
   * handler receives an unknown throw or unmodelled data, since every
   * rejection's authority already escaped where it was thrown (an async
   * function body, a Promise executor, `reject`, or a retained handler);
   * `finally` receives nothing. Each
   * handler is retained as a later may-invocation of
   * `handler.bind(undefined, value)` with no further arguments, so it sees one
   * argument and its defaults, and its returned and thrown authority closes in
   * the promise escape worklist. Every handler alternative owns its bound
   * locations. A passed-through value escapes; the successor is a native
   * Promise of unmodelled data.
   */
  private settledStructPromiseCall(
    callNode: NormNode,
    settled: Abs,
    method: string,
    args: readonly Abs[],
  ): Abs {
    const reason = joinAbs(UNKNOWN_THROW, UNKNOWN);
    const handlers: Array<[Abs | undefined, Abs | null, string]> =
      method === "then"
        ? [
            [args[0], settled, "fulfilled"],
            [args[1], reason, "rejected"],
          ]
        : method === "catch"
          ? [[args[0], reason, "rejected"]]
          : [[args[0], null, "finally"]];
    const site = this.host.sourceSite(callNode, "promise");
    for (const [handler, value, role] of handlers) {
      if (handler === undefined) continue;
      flattenAlts(handler).forEach((atom, index) => {
        const slot = (name: string) =>
          this.host.allocRegionLoc(this.locContext, site, `promise:${role}:${index}:${name}`);
        if (atom.t === "fn" && this.host.fnDef(atom.id) !== undefined && value !== null) {
          const boundId = this.host.registerBoundFn(callNode, atom, 1);
          const caps = new Map<string, LocId>();
          const values: Array<[string, Abs]> = [
            [THIS_BINDING, UNDEF],
            [BOUND_TARGET_BINDING, atom],
            [BOUND_ARGS_BINDING, structAbs(new Map([["0", value]]), true, BOTTOM, "array")],
          ];
          for (const [name, bound] of values) {
            const loc = slot(name);
            this.store.set(loc, bound);
            caps.set(name, loc);
          }
          this.escapeAbs({ t: "fn", id: boundId, caps }, "promise-finally");
        } else if (atom.t === "fn") {
          const def = this.host.fnDef(atom.id);
          const caps = new Map(atom.caps);
          if (def !== undefined && !def.lexicalThis && functionUsesThis(def)) {
            const loc = slot(THIS_BINDING);
            this.store.set(loc, UNDEF);
            caps.set(THIS_BINDING, loc);
          }
          this.escapeAbs({ ...atom, caps }, value === null ? "promise-finally" : "promise-value");
          // A linked callee has no local definition to receive the value.
          if (value !== null && def === undefined) this.escapeAbs(value, "foreign-data");
        } else if (
          atom.t === "foreign" ||
          atom.t === "cap" ||
          atom.t === "bound-effect" ||
          atom.t === "unresolved" ||
          atom.t === "unknown-arg"
        ) {
          this.escapeAbs(atom, value === null ? "promise-finally" : "promise-value");
          // Code this analysis cannot read receives the settled value; a
          // capability may call into it with authority of its own.
          if (value !== null) this.escapeAbs(value, atom.t === "cap" ? "opaque" : "foreign-data");
        }
      });
    }
    // Only an authored handler's (escaped) result replaces the value; anything
    // else passes it on, or received it above.
    const replaced =
      method === "then" &&
      args[0] !== undefined &&
      flattenAlts(args[0]).every(
        (atom) => atom.t === "fn" && this.host.fnDef(atom.id) !== undefined,
      );
    if (!replaced && absCarriesAuthority(settled)) this.escapeAbs(settled, "foreign-data");
    return localConsumerAbs("collection-promise");
  }

  /**
   * Native item callbacks: invoke with known elements (or
   * PLAIN when the receiver is an open-client/updater value). Do not escape
   * the callback as UNKNOWN_ARG. Filter keeps item identity; map stores the
   * callback result. Find returns an item or undefined, never the predicate's
   * result. Empty receivers still may-invoke so later signal writes
   * cannot hide callback effects.
   */
  private nativeArrayCallbackCall(
    callNode: NormNode,
    receiver: Abs,
    method: string,
    args: readonly Abs[],
    unknownArity: boolean,
  ): Abs {
    if (method === "toReversed" || method === "with" || method === "toSpliced") {
      // A new array of the receiver's elements plus any inserted values.
      for (const arg of args) this.observe(arg);
      const inserted =
        method === "with" ? args.slice(1, 2) : method === "toSpliced" ? args.slice(2) : [];
      const elements = joinAbs(
        this.nativeArrayCallbackItem(receiver, BOTTOM),
        ...inserted,
        unknownArity ? UNKNOWN : BOTTOM,
      );
      return this.stampLocalContainer(callNode, structAbs(new Map(), false, elements, "array"));
    }
    for (let i = 1; i < args.length; i++) this.observe(args[i]!);
    const item = this.nativeArrayCallbackItem(receiver);
    const callback = args[0];
    // `toSorted` sorts a copy; modelling it as `sort` only widens the receiver's positions.
    if (method === "sort" || method === "toSorted")
      return this.nativeArraySortCall(receiver, callback);
    if (method === "reduce" || method === "reduceRight") {
      // With no initial value, the first item is the initial accumulator.
      // The fixed point retains that zero-callback path and feeds every
      // possible returned accumulator into subsequent callback invocations.
      let accumulator = args.length > 1 ? args[1]! : item;
      if (unknownArity) accumulator = joinAbs(accumulator, item);
      if (callback === undefined) return accumulator;
      let head = this.cloneState();
      for (let round = 0; round < ENV_JOIN_BOUND; round++) {
        this.restoreState(head);
        const currentReceiver = this.refreshNativeContainers(receiver);
        const nextAccumulator = joinAbs(
          accumulator,
          this.invokeNativeArrayCallback(
            callback,
            [
              this.refreshNativeContainers(accumulator),
              this.nativeArrayCallbackItem(currentReceiver),
              PLAIN,
              currentReceiver,
            ],
            UNDEF,
          ),
        );
        const next = this.joinWalkState(head, this.cloneState());
        const stable =
          absKey(nextAccumulator) === absKey(accumulator) && this.stateEqual(next, head);
        accumulator = nextAccumulator;
        this.restoreState(next);
        if (stable) return accumulator;
        head = next;
      }
      throw budgetRefusal(
        `${this.def.name}: native array reduction did not converge within ${ENV_JOIN_BOUND} join rounds`,
      );
    }
    let mapped: Abs = UNDEF;
    const thisArg = unknownArity ? joinAbs(args[1] ?? BOTTOM, UNDEF) : (args[1] ?? UNDEF);
    if (callback !== undefined) {
      let head = this.cloneState();
      mapped = BOTTOM;
      for (let round = 0; round < ENV_JOIN_BOUND; round++) {
        this.restoreState(head);
        const currentReceiver = this.refreshNativeContainers(receiver);
        mapped = joinAbs(
          mapped,
          this.invokeNativeArrayCallback(
            callback,
            [this.nativeArrayCallbackItem(currentReceiver), PLAIN, currentReceiver],
            thisArg,
          ),
        );
        // Native item callbacks may run zero or multiple times. Retain the
        // no-call state and re-evaluate capture growth for subsequent items.
        const next = this.joinWalkState(head, this.cloneState());
        const stable = this.stateEqual(next, head);
        this.restoreState(next);
        if (stable) break;
        head = next;
        if (round === ENV_JOIN_BOUND - 1) {
          throw budgetRefusal(
            `${this.def.name}: native array callback did not converge within ${ENV_JOIN_BOUND} join rounds`,
          );
        }
      }
    }
    if (method === "find" || method === "findLast") {
      return joinAbs(
        this.nativeArrayCallbackItem(this.refreshNativeContainers(receiver), BOTTOM),
        UNDEF,
      );
    }
    if (
      method === "every" ||
      method === "some" ||
      method === "findIndex" ||
      method === "findLastIndex"
    )
      return PLAIN;
    if (method === "forEach") return UNDEF;
    if (method === "flatMap") {
      // Flatten exactly one array level; scalar results and nested containers
      // keep their authority. The output length/positions depend on callbacks.
      const elements = flattenAlts(mapped).map((atom) =>
        atom.t === "struct" && atom.shape === "array"
          ? (knownCollectionElement(atom) ?? BOTTOM)
          : atom,
      );
      return this.stampLocalContainer(
        callNode,
        structAbs(new Map(), false, joinAbs(...elements), "array"),
      );
    }
    return this.stampLocalContainer(
      callNode,
      this.nativeArrayCallbackResult(
        this.refreshNativeContainers(receiver),
        method === "map" ? mapped : item,
        method !== "map",
      ),
    );
  }

  private invokeNativeArrayCallback(callback: Abs, args: readonly Abs[], thisArg: Abs): Abs {
    this.rejectModuleCellCode(callback);
    const results: Abs[] = [];
    for (const atom of flattenAlts(callback)) {
      if (atom.t === "cap") {
        this.capabilityCallAbs(atom, args);
        this.escapeAbs(thisArg);
        results.push(UNKNOWN);
      } else if (atom.t === "fn" && this.host.fnDef(atom.id) === undefined) {
        this.host.recordLinkedCall(this.def.name, atom.id, "direct-call");
        this.escapeAbs(joinAbs(...args, thisArg), "foreign-data");
        results.push(UNKNOWN);
      } else {
        if (isUnreadableCallable(atom)) {
          // An external callback may retain/invoke its receiver or any
          // supplied argument; none is plain by default.
          this.escapeAbs(joinAbs(...args, thisArg), "foreign-data");
        }
        results.push(this.invokeOwnedCallback(atom, "owned-value", undefined, args, thisArg));
      }
    }
    return joinAbs(...results);
  }

  /** Sort compares pairs, coerces the result, and permutes the same array. */
  private nativeArraySortCall(receiver: Abs, callback: Abs | undefined): Abs {
    let head = this.cloneState();
    for (let round = 0; round < ENV_JOIN_BOUND; round++) {
      this.restoreState(head);
      const current = this.refreshNativeContainers(receiver);
      const item = this.nativeArrayCallbackItem(current);
      for (const comparator of flattenAlts(callback ?? UNDEF)) {
        const compared =
          comparator.t === "undef"
            ? item
            : this.invokeNativeArrayCallback(comparator, [item, item], UNDEF);
        // Native default comparison converts items to strings; an explicit
        // comparator result is converted to a number, running its authored
        // conversion methods.
        this.coerce(compared);
      }
      const next = this.joinWalkState(head, this.cloneState());
      const stable = this.stateEqual(next, head);
      this.restoreState(next);
      if (stable) {
        const result = joinAbs(
          ...flattenAlts(this.refreshNativeContainers(receiver)).map((atom) => {
            if (atom.t !== "struct" || atom.shape !== "array") return atom;
            const elements = knownCollectionElement(atom) ?? BOTTOM;
            const fields = new Map([...atom.fields.keys()].map((key) => [key, elements]));
            // Sorting a sparse array can fill positions absent from its old
            // field map. Keep those possible destinations in the residual.
            return copyStruct(atom, fields, elements, elements.t === "bottom" && atom.complete);
          }),
        );
        // Positions are no longer known, but allocation and element identities
        // remain exact. Rewriting aliases also preserves the returned receiver.
        const byId = new Map<LocId, Abs>();
        for (const atom of flattenAlts(result)) {
          if (atom.t === "struct" && atom.containerId !== undefined)
            byId.set(atom.containerId, joinAbs(byId.get(atom.containerId) ?? BOTTOM, atom));
        }
        for (const [id, value] of byId) this.rewriteIdentifiedLocalContainer(id, value);
        this.recloseAndReprobe();
        return this.refreshNativeContainers(result);
      }
      head = next;
    }
    throw budgetRefusal(
      `${this.def.name}: native array sort did not converge within ${ENV_JOIN_BOUND} join rounds`,
    );
  }

  /** Re-read allocated containers after callbacks may have rewritten their aliases. */
  private refreshNativeContainers(value: Abs): Abs {
    const wanted = new Set<LocId>();
    const walk = (root: Abs, visit: (atom: Extract<Abs, { t: "struct" }>) => void): void => {
      const pending = [root];
      const seen = new Set<Abs>();
      while (pending.length > 0) {
        const atom = pending.pop()!;
        if (seen.has(atom)) continue;
        seen.add(atom);
        chargeAbstractValueWork();
        if (atom.t === "alt") pending.push(...atom.alts);
        else if (atom.t === "struct") {
          visit(atom);
          pending.push(...atom.fields.values(), atom.residual);
        }
      }
    };
    walk(value, (atom) => {
      if (atom.containerId !== undefined) wanted.add(atom.containerId);
    });
    if (wanted.size === 0) return value;
    const current = new Map<LocId, Abs>();
    for (const stored of this.store.values())
      walk(stored, (atom) => {
        if (atom.containerId !== undefined && wanted.has(atom.containerId))
          current.set(atom.containerId, joinAbs(current.get(atom.containerId) ?? BOTTOM, atom));
      });
    let result = value;
    for (const [id, next] of current) result = rewriteLocalContainerAbs(result, id, next);
    return result;
  }

  private nativeArrayCallbackItem(receiver: Abs, empty: Abs = PLAIN): Abs {
    const parts: Abs[] = [];
    for (const atom of flattenAlts(receiver)) {
      if (atom.t === "struct" && atom.shape === "array") {
        parts.push(knownCollectionElement(atom) ?? empty);
      } else if (atom.t === "struct" && atom.shape === "open-client-prop") {
        parts.push(openClientPropAbs());
      } else {
        // An element of an unshaped value may be `undefined`, as a member read's value may.
        parts.push(joinAbs(PLAIN, UNDEF));
      }
    }
    return parts.length === 0 ? PLAIN : joinAbs(...parts);
  }

  private nativeArrayCallbackResult(
    receiver: Abs,
    element: Abs,
    keepItems: boolean,
  ): Extract<Abs, { t: "struct" }> {
    const fields = new Map<string, Abs>();
    let complete = true;
    let residual: Abs = BOTTOM;
    let anyArray = false;
    for (const atom of flattenAlts(receiver)) {
      if (atom.t !== "struct" || atom.shape !== "array") {
        complete = false;
        residual = joinAbs(residual, element);
        continue;
      }
      anyArray = true;
      for (const [key, value] of atom.fields) {
        fields.set(key, joinAbs(fields.get(key) ?? BOTTOM, keepItems ? value : element));
      }
      if (!atom.complete) {
        complete = false;
        residual = joinAbs(residual, element);
      }
    }
    if (!anyArray) return structAbs(new Map(), false, element, "array");
    return structAbs(fields, complete, residual, "array");
  }

  /** Exact native collection consumers, backed by the existing location/summary model. */
  private nativeCollectionCall(
    node: NormNode,
    method: Extract<Abs, { t: "foreign" }>,
    args: readonly Abs[],
    receiver: Abs | null,
  ): Abs {
    const cell = method.localStateLoc;
    if (method.imported !== "array-from") {
      const exactReceiver =
        receiver === null
          ? undefined
          : flattenAlts(receiver).find((atom) => nativeMapCell(atom) === cell);
      if (cell === undefined || exactReceiver === undefined) {
        throw new EffectsRejectError(
          "KST_UNSUPPORTED_SOURCE_FORM",
          `${this.def.name}: native Map method requires its exact receiver`,
        );
      }
      receiver = exactReceiver;
      const entries = this.store.get(cell) ?? BOTTOM;
      if (method.imported === "native-map:get") return joinAbs(absAtIndex(entries, 1), UNDEF);
      if (method.imported === "native-map:has") return PLAIN;
      if (method.imported === "native-map:set") {
        const pair = structAbs(
          new Map([
            ["0", args[0] ?? UNDEF],
            ["1", args[1] ?? UNDEF],
          ]),
          true,
          BOTTOM,
          "array",
        );
        const next = joinAbs(entries, pair);
        this.store.set(cell, next);
        this.propagateSequentialWrite(cell, next);
        this.recloseAndReprobe();
        return receiver;
      }
    }
    const from = method.imported === "array-from";
    const iterable = from ? this.refreshNativeContainers(args[0] ?? UNDEF) : receiver!;
    // Callee and arguments have already been evaluated. A definitely empty
    // input neither invokes its callback nor changes any captured cells.
    if (isDefinitelyEmptyCollection(iterable, this.store)) {
      return from ? this.stampLocalContainer(node, emptyStruct(true, "array")) : UNDEF;
    }
    const callback = from ? args[1] : args[0];
    const thisArg = (from ? args[2] : args[1]) ?? UNDEF;
    let result: Abs = BOTTOM;
    let head = this.cloneState();
    for (let round = 0; round < ENV_JOIN_BOUND; round++) {
      this.restoreState(head);
      // Map iterators are live: a callback can add entries before the next visit.
      const item = from
        ? this.iterableElement(this.refreshNativeContainers(args[0] ?? UNDEF))
        : (this.store.get(cell!) ?? BOTTOM);
      if (callback === undefined) result = joinAbs(result, item);
      else {
        for (const part of flattenAlts(callback)) {
          if (part.t === "undef") {
            if (from) result = joinAbs(result, item);
            continue;
          }
          const tuple = from
            ? [item, PLAIN]
            : [absAtIndex(item, 1), absAtIndex(item, 0), receiver!];
          result = joinAbs(result, this.invokeNativeArrayCallback(part, tuple, thisArg));
        }
      }
      const next = this.joinWalkState(head, this.cloneState());
      const stable = this.stateEqual(next, head);
      this.restoreState(next);
      if (stable)
        return from
          ? this.stampLocalContainer(node, structAbs(new Map(), false, result, "array"))
          : UNDEF;
      head = next;
    }
    throw budgetRefusal(
      `${this.def.name}: native collection callback did not converge within ${ENV_JOIN_BOUND} join rounds`,
    );
  }

  /** `new Set(src)` — empty when no src, else an incomplete collection of src's elements. */
  private constructedSetAbs(callee: Abs, args: readonly Abs[]): Abs | null {
    if (callee.t !== "ctor" || callee.name !== "Set") return null;
    if (args.length === 0) return emptyStruct(true, "set");
    return structAbs(new Map(), false, this.iterableElement(args[0]!), "set");
  }

  /**
   * The authenticated native-tier Promise constructor synchronously invokes
   * its executor with two standard settle callbacks. Those callbacks may be
   * retained and invoked later; they are not opaque future authority.
   */
  private constructedPromiseAbs(callee: Abs, args: readonly Abs[]): Abs | null {
    if (callee.t !== "ctor" || callee.name !== "Promise") return null;
    if (args[0] !== undefined) {
      const resolve = localConsumerAbs("promise-resolve");
      const reject = localConsumerAbs("promise-reject");
      // The constructor turns an executor throw into the Promise's rejection,
      // which any later handler may observe: its authority escapes.
      const thrownBefore = this.exprThrown;
      this.exprThrown = BOTTOM;
      this.invokeOwnedCallback(args[0], "owned-value", undefined, [resolve, reject]);
      const rejected = this.takeExprThrown();
      this.exprThrown = thrownBefore;
      if (isAuthorityThrow(rejected)) this.escapeAbs(rejected, "opaque");
    }
    return this.admitsNativeArrayCallbacks() ? localConsumerAbs("collection-promise") : PLAIN;
  }

  private emitBound(effect: BindingEffectDecl): void {
    this.emit(effect.kind, effect.subject, effect.tier ?? "exact");
  }

  /**
   * Foreign code was reached — a call, a property or index read (getter /
   * proxy trap), iteration, `await` (thenable), value coercion, or escape into
   * an opaque callee: record the callee and charge every grant the module
   * holds, all at envelope tier — the grant-derived bound for code the gate
   * cannot read. A bare reference and a truthiness test are not reaches; the
   * analyzer's own escape rules decide when a held value may later run.
   */
  private emitForeign(f: Extract<Abs, { t: "foreign" }>): void {
    if (nativeMapCell(f) !== undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: native Map used outside its collection protocol`,
      );
    }
    if (isDatabaseImportPromise(f)) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: dynamic DB import Promise must be awaited before its module authority is consumed`,
      );
    }
    if (f.specifier === LOCAL_CONSUMER_SPECIFIER) return;
    this.emit("calls", foreignSubject(f.specifier, f.imported), "envelope");
    for (const g of this.host.grants()) this.emit("calls", grantSubject(g.grant), "envelope");
  }

  private rejectUnresolved(name: string): never {
    if (this.host.lookupLinkedImport(name)?.kind === "cell") {
      // Another module's `let`: what it holds was written where this analysis cannot see it.
      throw new EffectsRejectError(
        "KST_VALUE_HELD_IN_MODULE_STATE",
        `${this.def.name}: value cannot cross unmodeled module cell '${name}' of another module`,
        {
          cell: name,
          diagnostic: {
            fault: "user",
            repair: { id: "keep-value-out-of-module-state", params: { cell: name } },
          },
        },
      );
    }
    if (this.host.lookupLinkedImport(name)?.kind === "unsupported") {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${this.def.name}: imported '${name}' is not a function, class or top-level const this analysis follows (a component or other client declaration)`,
        { name },
      );
    }
    throw new EffectsRejectError(
      "KST_AMBIENT_AUTHORITY_FORBIDDEN",
      `${this.def.name}: free undeclared call root '${name}'`,
      { name },
    );
  }

  /**
   * Another module's `let` may hold a function, an object with authored methods, accessors
   * (`Object.defineProperty`) or a Proxy, written where this analysis cannot see it. Any use that
   * may run what it holds refuses that cell as a call of it does: a callback or executor, a
   * member read or destructuring (a getter or trap), a conversion method, `Symbol.hasInstance`,
   * `in` and `instanceof` (traps), an iterator, `then`, and a throw out of the function.
   */
  private rejectModuleCellCode(value: Abs | undefined): void {
    if (value === undefined) return;
    for (const atom of flattenAlts(value)) {
      if (atom.t === "unresolved" && this.host.lookupLinkedImport(atom.name)?.kind === "cell") {
        this.rejectUnresolved(atom.name);
      }
    }
  }

  /** A call through a capability member path — apply the effect vocabulary (args pre-evaluated). */
  private capabilityCallAbs(
    cap: Extract<Abs, { t: "cap" }>,
    args: readonly Abs[],
    syntax?: { readonly callee: NormNode; readonly args: readonly NormNode[] },
  ): void {
    const p = cap.path;
    const emitArgs = () => {
      this.escapeAbs(joinAbs(...args));
    };

    if (p.length === 0) {
      this.escapeCap(cap, "both");
      emitArgs();
      return;
    }

    // Resolved aliases retain exact operation identity. Decode available call
    // syntax without evaluating its already-observed arguments a second time.
    if (p[0] === "db" && p[1] === "collection" && p.length === 3) {
      if (
        syntax !== undefined &&
        COLLECTION_OPERATION_NAMES.includes(p[2] as CollectionOperationName)
      ) {
        for (const argument of args) this.observeArgument(argument);
        this.emitDecodedDatabaseCall(
          decodeCollectionOperationArguments(p[2] as CollectionOperationName, syntax.args, {
            collectionsNamed: this.host.collectionsNamed(),
          }),
        );
        return;
      }
      this.emit("reads", "db.*", "envelope");
      if (
        ["create", "createMany", "update", "remove", "updateMany", "removeMany"].includes(p[2]!)
      ) {
        this.emit("writes", "db.*", "envelope");
      }
      emitArgs();
      return;
    }

    // A Drizzle database root survives ordinary local aliases and
    // destructuring as an abstract capability path. Syntax-only decoding
    // cannot recover the table expression at that point, so fail wide to
    // `db.*`. In particular, never treat a Drizzle method name as an entity.
    if (p[0] === "db" && p.length === 2) {
      const method = p[1]!;
      if (DRIZZLE_ROOT_READ_OPS.has(method)) {
        this.emit("reads", "db.*", weakestTier(cap.tier, "entity"));
        emitArgs();
        return;
      }
      if (DRIZZLE_ROOT_WRITE_OPS.has(method)) {
        this.emit("writes", "db.*", weakestTier(cap.tier, "entity"));
        emitArgs();
        return;
      }
      if (method === "execute") {
        this.emit("reads", "db.*", "envelope");
        this.emit("writes", "db.*", "envelope");
        emitArgs();
        return;
      }
    }
    // Relations-v2 access through an aliased DB root has the retained shape
    // `db.query.<export>.<method>`. Generated relation metadata belongs to
    // step 5, so the step-4 upper bound is the database-wide read.
    if (p[0] === "db" && p[1] === "query" && p.length >= 4) {
      this.emit("reads", "db.*", weakestTier(cap.tier, "entity"));
      emitArgs();
      return;
    }
    if (p[0] === "db") {
      this.escapeCap(cap, "both");
      emitArgs();
      return;
    }

    if (p[0] === "storage") {
      if (p.length < 2) {
        this.escapeCap(cap, "both");
        emitArgs();
        return;
      }
      const op = p[1]!;
      if (STORAGE_READ_OPS.has(op)) {
        this.emit("reads", "storage", cap.tier);
      } else if (STORAGE_EXTERNAL_OPS.has(op)) {
        this.emit("calls", "storage.grantUpload", cap.tier);
      } else {
        this.escapeCap(cap, "both"); // unknown storage op: widen
      }
      emitArgs();
      return;
    }

    // external service call: calls <path>
    this.emit("calls", p.join("."), cap.tier);
    emitArgs();
  }

  /** Is `name` bound to the injected capability root (the request `ctx`)? */
  private isCtxRoot(name: string): boolean {
    const a = this.envGet(name);
    return !!a && a.t === "cap" && a.path.length === 0;
  }

  /**
   * Value observation — historical capability/data observation without treating
   * function references as calls. Restores Logical/Cond/Array width ≥ 6b35226
   * for data paths while never fabricating execution of bare fn values.
   */
  private observe(a: Abs): void {
    if (
      a.t === "bottom" ||
      a.t === "tdz" ||
      a.t === "plain" ||
      a.t === "null" ||
      a.t === "undef" ||
      a.t === "bool" ||
      a.t === "unknown" ||
      a.t === "unknown-arg" ||
      a.t === "unknown-throw"
    ) {
      return;
    }
    if (a.t === "alt") {
      for (const x of a.alts) this.observe(x);
      return;
    }
    if (a.t === "cap") {
      if (isDataPath(a.path)) {
        this.emit("reads", renderDataSubject(a.path), a.tier);
      } else if (a.path.length === 0) {
        // bare capability root observed in data position: not a call
      } else if (a.path[0] === "db") {
        // observing a db handle without calling — no effect (call sites emit)
      } else {
        // non-data authority path observed — conservative data-position envelope read
        this.escapeCap(a, "both");
      }
      return;
    }
    if (a.t === "bound-effect" || a.t === "foreign") {
      // Observation of a bound-effect / foreign value (not a call) does not
      // emit — emission happens on call or true escape.
      return;
    }
    if (a.t === "fn") {
      // Bare function reference is not fabricated as a call.
      return;
    }
    if (a.t === "unresolved") {
      // Observation alone does not reject; call/escape sites reject.
      return;
    }
    if (a.t === "struct") {
      for (const v of a.fields.values()) this.observe(v);
      this.observe(a.residual);
    }
  }

  /**
   * Value coercion — template interpolation, unary and binary operators, a
   * computed property key. Beyond ordinary observation, ToPrimitive on a
   * foreign value runs its `toString` / `valueOf` / `Symbol.toPrimitive`, so a
   * foreign atom in this position IS a reach into foreign code. A
   * container is walked too: `{ toString: open } + ""` and `` `${[open]}` ``
   * both run the held foreign value, and without a heap model the walk cannot
   * tell which fields a conversion consults — conservative over precise.
   */
  private coerce(a: Abs): void {
    this.observe(a);
    this.coerceReach(a, true);
  }

  /**
   * `converted`: the value itself is converted (the operand, or an element of
   * a converted array, which `join` converts), so its authored conversion
   * methods run. Other nested values are walked only for foreign reach.
   */
  private coerceReach(a: Abs, converted: boolean): void {
    // A converted value whose class was lost runs every authored conversion method.
    if (converted && this.host.hasClasses()) {
      this.convertByName(a, this.classSiteNode("conversion"));
    }
    for (const atom of flattenAlts(a)) {
      // Another module's `let` may hold an object whose authored conversion methods would run.
      if (converted) this.rejectModuleCellCode(atom);
      if (atom.t === "foreign") this.emitForeign(atom);
      else if (atom.t === "struct") {
        if (atom.classMark !== undefined) {
          // An instance converts through its class chain; a heritage the
          // analysis cannot read converts with the receiver as `this`.
          if (
            ["toString", "valueOf"].some(
              (key) => this.host.classLookup(atom.classMark!, key, false)?.kind === "host",
            )
          ) {
            this.escapeMethodReceiver("conversion", atom);
          }
          if (converted) this.runClassConversion(atom);
        } else if (atom.shape !== "open-client-prop") {
          // A conversion method (`toString`, `valueOf`, a computed
          // `Symbol.toPrimitive`) the analysis cannot read runs with the object as `this`.
          if (
            [
              atom.fields.get("toString"),
              atom.fields.get("valueOf"),
              atom.shape === "array" ? atom.fields.get("join") : undefined,
              atom.residual,
            ].some(
              (member) => member !== undefined && flattenAlts(member).some(isUnreadableCallable),
            )
          ) {
            this.escapeMethodReceiver("conversion", atom);
          }
          if (converted) this.runAuthoredConversion(atom);
        }
        const elementsConverted = converted && atom.shape === "array";
        for (const v of atom.fields.values()) this.coerceReach(v, elementsConverted);
        this.coerceReach(atom.residual, elementsConverted);
      }
    }
  }

  /**
   * ToPrimitive runs an object's own conversion methods with the object as
   * `this`, as an explicit `String(o)` does: `toString` and `valueOf` with no
   * arguments, an array's own `join`, which the realm's `Array.prototype.toString`
   * calls, and a computed-key method (a possible `Symbol.toPrimitive`)
   * with the hint string. Code the analysis cannot read is handled by
   * {@link escapeMethodReceiver} instead.
   */
  private runAuthoredConversion(atom: Extract<Abs, { t: "struct" }>): void {
    const keys = atom.shape === "array" ? ["toString", "valueOf", "join"] : ["toString", "valueOf"];
    for (const key of keys) {
      const methods = this.conversionCallables(atom.fields.get(key));
      if (methods !== undefined) this.observe(this.invokeNativeArrayCallback(methods, [], atom));
    }
    const computed = this.conversionCallables(atom.residual);
    if (computed !== undefined) {
      this.observe(this.invokeNativeArrayCallback(computed, [PLAIN], atom));
    }
  }

  /** ToPrimitive of an instance: its class's `toString` and `valueOf`, with it as `this`. */
  private runClassConversion(atom: Extract<Abs, { t: "struct" }>): void {
    const site = this.classSiteNode("conversion");
    for (const key of ["toString", "valueOf"]) {
      const member = this.readMember(atom, key, site, (other) => other);
      const methods = this.conversionCallables(member);
      if (methods !== undefined) this.observe(this.invokeNativeArrayCallback(methods, [], atom));
    }
  }

  /**
   * `left instanceof right` calls the right operand's `Symbol.hasInstance`
   * (a computed-key method) with the left value. An authored one runs; code
   * the analysis cannot read receives the left value.
   */
  private hasInstance(left: Abs, right: Abs, global: boolean): void {
    this.rejectModuleCellCode(right);
    let unreadable = false;
    for (const atom of flattenAlts(right)) {
      // A realm global (`Object`) is plain but runs no authored code.
      if (isUnreadableCallable(atom) && !(global && atom.t === "plain")) unreadable = true;
      if (atom.t !== "struct" || atom.shape === "open-client-prop") continue;
      if (flattenAlts(atom.residual).some(isUnreadableCallable)) unreadable = true;
      const methods = this.conversionCallables(atom.residual);
      if (methods !== undefined) {
        this.observe(this.invokeNativeArrayCallback(methods, [left], atom));
      }
    }
    if (unreadable) this.escapeAbs(left, "foreign-data");
  }

  /**
   * The functions and capabilities among `member`'s alternatives, or undefined
   * when there are none. Unreadable callables are excluded: their receiver
   * escapes instead. Another module's `let` among them refuses.
   */
  private conversionCallables(member: Abs | undefined): Abs | undefined {
    if (member === undefined) return undefined;
    this.rejectModuleCellCode(member);
    const callables = flattenAlts(member).filter((atom) => atom.t === "fn" || atom.t === "cap");
    return callables.length === 0 ? undefined : joinAbs(...callables);
  }

  /**
   * Observe an evaluated call argument. A data leaf is a value read even when
   * the callee ignores it, while a root data container remains a capability
   * handle whose uses are interpreted by a known callee.
   */
  private observeArgument(a: Abs): void {
    if (a.t === "alt") {
      for (const x of a.alts) this.observeArgument(x);
      return;
    }
    if (a.t === "struct") {
      for (const v of a.fields.values()) this.observeArgument(v);
      this.observeArgument(a.residual);
      return;
    }
    if (a.t === "cap" && isDataPath(a.path) && a.path.length === 1) return;
    this.observe(a);
  }

  /**
   * Close escaped authority under zero-or-more consumer invocations. The
   * worklist is iterative (never recursive), state-keyed, and bounded. Every
   * escaped callable is re-evaluated whenever its correlated capture store
   * grows, so opaque callbacks, returned handlers, and persistent final entries
   * reach the same may-state/effect fixpoint within one path alternative. All
   * applications join pre/post state on that alternative: escape never
   * fabricates a definite callback invocation or erases the no-call arm.
   *
   * The retained set is a bounded disjunction of path-correlated alternatives
   * (EscapeSession). Probe isolation uses a true Analyzer fork.
   */
  private escapeAbs(root: Abs, rootInvocation: EscapeInvocation = "opaque"): void {
    // Publish into every current path alternative (common suffix after joins),
    // or create a single correlated alternative when the session is empty.
    const seedFact: EscapeFact = {
      value: cloneAbs(root),
      invocation: rootInvocation,
      origin: this.def.name,
      ...(this.def.owner === undefined ? {} : { linkedOwner: this.def.owner }),
      lastStateKey: "",
    };
    if (this.session.alts.length === 0) {
      const alt = emptyAlt();
      this.session = { alts: [alt] };
    }
    for (const alt of this.session.alts) {
      this.ingestSeedIntoAlt(alt, seedFact);
      this.projectAltStore(alt, [root]);
    }
    if (rootInvocation === "opaque" || rootInvocation === "foreign-data") {
      const held = new Set<string>();
      collectLocalContainerIds(root, held);
      this.holdContainersForeign(held);
    }
    chargeAltBudget(this.session.alts, this.def.name);
    if (this.deferSessionReentry) this.recordReentryCheckpoint();
    // These are facts created inside this summary, not the inherited caller
    // session. Close them now so their post-state reaches the continuation.
    this.runEscapeFixpoint(/*probe*/ false);
  }

  /** Probe-only escape: never publishes into the live session or call edges. */
  /**
   * A module-cell discard probe that reaches callback data refuses: the value
   * a callback received from code this analysis cannot read would cross module
   * state, where a later reader cannot follow it.
   */
  /**
   * A module-cell discard probe that reaches another module's function or class refuses: its row
   * is charged to a reader of the value that holds it, and a later reader of module state is not.
   */
  private refuseUnchargedInProbe(atom: Abs): void {
    if (!this.callContext[0]?.startsWith("probe:")) return;
    if (this.holdsUncharged(atom))
      throw unknownArgumentEscaped(this.def.name, unchargedOrigin(atom));
  }

  /** {@link holdsUncharged}, with this module's own linked functions charged here. */
  private holdsUncharged(value: Abs, captures = true): boolean {
    return holdsUncharged(
      value,
      (local) => this.host.lookupLinkedImport(local)?.own !== true,
      captures ? (loc) => this.store.get(loc) : () => undefined,
    );
  }

  /**
   * Code the analysis does not walk may keep a value it is given in any local container it is
   * also given (`Object.defineProperty(o, "g", { get: () => x })`): each such container then
   * holds {@link UNCHARGED} in its residual, at every alias.
   */
  private holdContainersUncharged(values: readonly Abs[]): void {
    const held = new Set<string>();
    for (const value of values) {
      for (const atom of flattenAlts(value)) {
        const key = heldKey(atom);
        if (key !== undefined && atom.t === "struct") held.add(key);
      }
    }
    if (held.size === 0) return;
    const mark = (value: Abs): Abs => {
      if (value.t === "alt") return joinAbs(...value.alts.map(mark));
      if (value.t !== "struct") return value;
      const fields = new Map([...value.fields].map(([key, field]) => [key, mark(field)]));
      const key = heldKey(value);
      const residual = mark(value.residual);
      return copyStruct(
        value,
        fields,
        key !== undefined && held.has(key) ? joinAbs(residual, UNCHARGED) : residual,
      );
    };
    const rewrite = (store: Map<LocId, Abs>): void => {
      for (const [loc, before] of store) {
        const after = mark(before);
        if (absKey(after) !== absKey(before)) store.set(loc, after);
      }
    };
    rewrite(this.store);
    for (const alt of this.session.alts) rewrite(alt.store);
  }

  private readCallbackData<T extends Abs>(atom: T): T {
    if (atom.t === "unknown" && atom.uncharged && this.callContext[0]?.startsWith("probe:")) {
      throw unknownArgumentEscaped(this.def.name, atom.from);
    }
    return atom;
  }

  escapeValueForProbe(root: Abs): void {
    const alt = emptyAlt();
    alt.escaped.set(
      escapeFactKey({
        value: root,
        invocation: "opaque",
        origin: this.def.name,
        ...(this.def.owner === undefined ? {} : { linkedOwner: this.def.owner }),
      }),
      {
        value: cloneAbs(root),
        invocation: "opaque",
        origin: this.def.name,
        ...(this.def.owner === undefined ? {} : { linkedOwner: this.def.owner }),
        lastStateKey: "",
      },
    );
    this.projectAltStore(alt, [root]);
    this.session = { alts: [alt] };
    this.runEscapeFixpoint(/*probe*/ true);
  }

  private ingestSeedIntoAlt(alt: EscapeAlt, seed: EscapeFact): void {
    const enqueueAtoms = (
      value: Abs,
      invocation: EscapeInvocation,
      origin: string,
      linkedOwner?: LinkedEffectOwner,
    ): void => {
      if (
        value.t === "bottom" ||
        value.t === "plain" ||
        value.t === "tdz" ||
        value.t === "unknown" ||
        value.t === "unknown-throw"
      ) {
        if (value.t === "unknown") this.readCallbackData(value);
        return;
      }
      if (value.t === "unknown-arg") {
        throw unknownArgumentEscaped(this.def.name);
      }
      if (value.t === "alt") {
        for (const atom of value.alts) enqueueAtoms(atom, invocation, origin, linkedOwner);
        return;
      }
      if (value.t === "struct") {
        const bound = this.escapedRecordReceiver(value, invocation, [this.store, alt.store]);
        for (const [name, field] of bound.fields) {
          enqueueAtoms(
            field,
            fieldEscapeInvocation(
              value,
              name,
              invocation,
              this.host.isOpenClientOwner(this.def.owner),
            ),
            origin,
            linkedOwner,
          );
        }
        enqueueAtoms(bound.residual, invocation, origin, linkedOwner);
        // The holder can run every member of the instance's class on it.
        if (value.classMark !== undefined) {
          for (const member of this.escapedClassMembers(value, [this.store, alt.store])) {
            enqueueAtoms(member, classMemberInvocation(invocation), origin, linkedOwner);
          }
          // Through `constructor` it also holds the class, as a Karst entry holds it.
          enqueueAtoms(
            this.host.classFnAbs(classCtorId(value.classMark)),
            "entry",
            origin,
            linkedOwner,
          );
        }
        return;
      }
      if (
        value.t === "fn" ||
        value.t === "cap" ||
        value.t === "bound-effect" ||
        value.t === "foreign" ||
        value.t === "unresolved"
      ) {
        const fact: EscapeFact = {
          value: cloneAbs(value),
          invocation,
          origin,
          ...(linkedOwner === undefined ? {} : { linkedOwner }),
          lastStateKey: "",
        };
        const key = escapeFactKey(fact);
        if (!alt.escaped.has(key)) {
          alt.escaped.set(key, fact);
        }
      }
    };
    enqueueAtoms(seed.value, seed.invocation, seed.origin, seed.linkedOwner);
  }

  /**
   * Code the analysis cannot read that holds an object ("opaque",
   * "foreign-data") holds it foreign, so every later member read of it is also
   * unknown, and can run each of its own `this`-using functions as its method
   * (`o.m()`). Returns the object with each such field and residual function
   * bound, in `stores`, to the unbound object as `this`, as
   * {@link escapedClassMembers} binds a class's members: a member that holder
   * replaced is unknown there, so calling it escapes its arguments. The binding
   * lives only on these escape facts; no alias of the object holds a bound
   * function, so one that escapes alone (`first(o.m)`) gets no receiver. Other
   * holders bind nothing: a stream source the realm holds stays an ordinary
   * object whose members later code may replace unseen by its methods, and an
   * element handler runs with the element as `this`.
   */
  private escapedRecordReceiver(
    value: Extract<Abs, { t: "struct" }>,
    invocation: EscapeInvocation,
    stores: readonly Map<LocId, Abs>[],
  ): Extract<Abs, { t: "struct" }> {
    if (
      (invocation !== "opaque" && invocation !== "foreign-data") ||
      value.shape === "open-client-prop" ||
      value.brand === "element" ||
      value.brand === "element-attrs"
    ) {
      return value;
    }
    const identity = value.containerId ?? "record";
    const locs: LocId[] = [];
    const bind = (member: Abs): Abs =>
      joinAbs(
        ...flattenAlts(member).map((atom): Abs => {
          if (atom.t !== "fn" || atom.caps.has(THIS_BINDING)) return atom;
          const def = this.host.fnDef(atom.id);
          if (
            def === undefined ||
            def.lexicalThis ||
            def.classCtor !== undefined ||
            !functionUsesThis(def)
          ) {
            return atom;
          }
          const loc = this.host.allocRegionLoc(
            this.locContext,
            `record-escape:${identity}:${atom.id}`,
            THIS_BINDING,
          );
          locs.push(loc);
          return { ...atom, caps: new Map([...atom.caps, [THIS_BINDING, loc]]) };
        }),
      );
    const bound = copyStruct(
      value,
      new Map([...value.fields].map(([key, field]) => [key, bind(field)])),
      bind(value.residual),
    );
    if (locs.length === 0) return value;
    for (const loc of locs) {
      for (const store of stores) store.set(loc, joinAbs(store.get(loc) ?? BOTTOM, value));
    }
    return bound;
  }

  /**
   * Every member on the class chain of an escaped instance (or, for a class
   * value, its static members), bound to that value as `this` in `stores`;
   * for a class value, also every static field's value.
   */
  private escapedClassMembers(value: Abs, stores: readonly Map<LocId, Abs>[]): Abs[] {
    const info = this.classOfAtom(value);
    const isStatic = info !== undefined;
    const name = info?.name ?? (value.t === "struct" ? value.classMark : undefined);
    if (name === undefined) return [];
    const identity =
      value.t === "struct" && value.containerId !== undefined ? value.containerId : name;
    // The holder of a class reads every static field and may run or pass on what it holds.
    const staticValues = isStatic
      ? this.host.classChain(name).flatMap((chainInfo) =>
          chainInfo.staticFields.map((field) => {
            const loc = this.host.staticFieldLoc(chainInfo.name, ClassField.key(field));
            return (
              stores.find((store) => store.has(loc))?.get(loc) ??
              this.host.moduleStoreGet(loc) ??
              UNDEF
            );
          }),
        )
      : [];
    const members = this.host.classChainMemberIds(name, isStatic).map((id): Abs => {
      const fn = this.host.classFnAbs(id);
      const def = this.host.fnDef(id);
      if (def === undefined || !functionUsesThis(def)) return fn;
      const loc = this.host.allocRegionLoc(
        this.locContext,
        `class-escape:${isStatic ? "static" : "instance"}:${identity}:${id}`,
        THIS_BINDING,
      );
      for (const store of stores) store.set(loc, joinAbs(store.get(loc) ?? BOTTOM, value));
      return { ...fn, caps: new Map([...fn.caps, [THIS_BINDING, loc]]) };
    });
    return [...members, ...staticValues];
  }

  /** Re-may-invoke every retained escape against its correlated capture store. */
  private recloseEscapes(): void {
    if (this.escapeDepth > 0 || sessionIsEmpty(this.session)) return;
    // Sequential writes already propagated into known alt cells at write sites.
    // Later closure replacement can make additional cells reachable, so refresh
    // missing capture locations without overwriting path-correlated values.
    for (const alt of this.session.alts) this.projectAltStore(alt);
    this.runEscapeFixpoint(false);
  }

  /**
   * Import callee-escaped session after a known call; preserve alternative
   * correlation and original origins. Then reclose/re-probe.
   */
  private absorbEscaped(calleeSession: EscapeSession, reentryStore: ReadonlyMap<LocId, Abs>): void {
    if (!sessionIsEmpty(calleeSession)) {
      this.session = composeSessions(this.session, calleeSession, this.def.name);
    }
    this.applyOrDeferReentry(reentryStore);
    // An empty recursive provisional must not erase the caller's retained work;
    // new facts still close once even when no explicit checkpoint was emitted.
    this.recloseAndReprobe();
  }

  /**
   * Containers handed to code the analysis cannot read (an opaque escape)
   * keep no authored member values: see {@link foreignHeldContainersAbs}.
   * Rewrites every alias in the walk store and in each escape alternative's
   * store, so retained callbacks see the same members. Returns whether any
   * value changed.
   */
  private holdContainersForeign(held: ReadonlySet<string>): boolean {
    if (held.size === 0) return false;
    let changed = false;
    const holds = (value: Abs): boolean =>
      flattenAlts(value).some((atom) => {
        const key = heldKey(atom);
        if (key !== undefined && held.has(key)) return true;
        return (
          atom.t === "struct" && ([...atom.fields.values()].some(holds) || holds(atom.residual))
        );
      });
    const rewrite = (store: Map<LocId, Abs>): void => {
      for (const [loc, before] of store) {
        if (!holds(before)) continue;
        const after = foreignHeldContainersAbs(before, held);
        if (absKey(after) === absKey(before)) continue;
        store.set(loc, after);
        changed = true;
      }
    };
    rewrite(this.store);
    for (const alt of this.session.alts) rewrite(alt.store);
    return changed;
  }

  /**
   * Shared escape fixpoint over path-correlated alternatives.
   * Each alternative closes against its own capture-store projection; effects
   * and may-writes join into the main walk store afterward. Facts that share
   * an alternative still requeue in arbitrary order (sink(first); sink(second)).
   * Probe uses the ephemeral session without publishing call edges.
   */
  private runEscapeFixpoint(probe: boolean): void {
    this.escapeDepth += 1;
    try {
      // A retained callback that returns a container hands it to its opaque
      // holder; it is held foreign before the next round reads it.
      for (;;) {
        const held = new Set<string>();
        const outer = this.foreignHeldReturns;
        this.foreignHeldReturns = probe ? undefined : held;
        try {
          this.runEscapeFixpointRound(probe);
        } finally {
          this.foreignHeldReturns = outer;
        }
        if (probe || !this.holdContainersForeign(held)) break;
      }
      chargeAltBudget(this.session.alts, this.def.name);
    } finally {
      this.escapeDepth -= 1;
    }
  }

  private runEscapeFixpointRound(probe: boolean): void {
    for (const alt of this.session.alts) {
      this.runEscapeFixpointOnAlt(alt, probe);
      // May-join correlated alt store growth into the main walk store.
      if (!probe) {
        const receivers = [...alt.escaped.values()].flatMap((fact) =>
          fact.value.t === "fn" && fact.value.caps.has(THIS_BINDING) ? [fact.value] : [],
        );
        const beforeReceiverJoin = receivers.length === 0 ? undefined : cloneStore(this.store);
        for (const [loc, val] of alt.store) {
          const before = this.store.get(loc) ?? BOTTOM;
          this.store.set(loc, joinAbs(before, val));
        }
        if (beforeReceiverJoin !== undefined)
          for (const receiver of receivers) {
            this.rewriteReceiverAliases(receiver, beforeReceiverJoin, this.store, false);
          }
      }
    }
  }

  private runEscapeFixpointOnAlt(alt: EscapeAlt, probe: boolean): void {
    type EscapeWork = EscapeFact & { readonly openClientOwner: boolean };
    const queue: EscapeWork[] = [];
    const queued = new Set<string>();
    const seen = new Set<string>();
    const workStore = alt.store;
    let steps = 0;

    const enqueue = (
      value: Abs,
      invocation: EscapeInvocation = "opaque",
      origin: string = this.def.name,
      linkedOwner: LinkedEffectOwner | undefined = this.def.owner,
      openClientOwner: boolean = this.host.isOpenClientOwner(this.def.owner),
    ): void => {
      if (
        value.t === "bottom" ||
        value.t === "plain" ||
        value.t === "tdz" ||
        value.t === "unknown" ||
        value.t === "unknown-throw"
      ) {
        if (value.t === "unknown") this.readCallbackData(value);
        return;
      }
      if (value.t === "unknown-arg") {
        throw unknownArgumentEscaped(this.def.name);
      }
      if (value.t === "alt") {
        for (const atom of value.alts) {
          enqueue(atom, invocation, origin, linkedOwner, openClientOwner);
        }
        return;
      }
      const fact = {
        value,
        invocation,
        origin,
        ...(linkedOwner === undefined ? {} : { linkedOwner }),
      };
      const key = `${openClientOwner ? "open-client" : "closed"}:${escapeFactKey(fact)}`;
      if (queued.has(key)) return;
      queued.add(key);
      queue.push({ ...fact, lastStateKey: "", openClientOwner });
    };

    for (const seed of alt.escaped.values()) {
      enqueue(seed.value, seed.invocation, seed.origin, seed.linkedOwner);
    }

    while (queue.length > 0) {
      steps += 1;
      if (steps > MAX_ESCAPE_STEPS) {
        throw budgetRefusal(
          `${this.def.name}: escaped authority fixpoint exceeded ${MAX_ESCAPE_STEPS} steps`,
        );
      }

      const workItem = queue.shift()!;
      const { value, invocation, origin, linkedOwner, openClientOwner } = workItem;
      const factKey = escapeFactKey(workItem);
      const workKey = `${openClientOwner ? "open-client" : "closed"}:${factKey}`;
      queued.delete(workKey);

      if (value.t === "cap") {
        const key = `cap:${absKey(value)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (isDataPath(value.path)) {
          this.emit("reads", renderDataSubject(value.path), value.tier);
        } else {
          this.escapeCap(value, "both");
        }
        continue;
      }
      if (value.t === "bound-effect") {
        const key = `bound:${absKey(value)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.emitBound(value.effect);
        continue;
      }
      if (value.t === "foreign") {
        // An escaped foreign binding may be invoked by whoever holds it.
        const isLocalGetter =
          value.specifier === LOCAL_CONSUMER_SPECIFIER &&
          (value.imported === "signal-getter" || nativeMapCell(value) !== undefined);
        const localGetterValue =
          isLocalGetter && value.localStateLoc !== undefined
            ? workStore.get(value.localStateLoc)
            : undefined;
        const deferredCompute =
          isLocalGetter && value.deferredComputeLoc !== undefined
            ? workStore.get(value.deferredComputeLoc)
            : undefined;
        const key = `foreign:${openClientOwner ? "open-client" : "closed"}:${absKey(value)}:${
          localGetterValue === undefined ? "" : absKey(localGetterValue)
        }:${deferredCompute === undefined ? "" : absKey(deferredCompute)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (localGetterValue !== undefined || deferredCompute !== undefined) {
          // Transport itself does not read; the escape alternative follows
          // invocation into the same analyzer-owned cells, including a deferred
          // lazy compute that has not run yet.
          if (localGetterValue !== undefined) {
            enqueue(localGetterValue, "opaque", origin, linkedOwner, openClientOwner);
          }
          if (deferredCompute !== undefined) {
            enqueue(deferredCompute, "owned-value", origin, linkedOwner, openClientOwner);
          }
          continue;
        }
        this.emitForeign(value);
        continue;
      }
      if (value.t === "unresolved") this.rejectUnresolved(value.name);
      if (value.t === "struct") {
        const key = `struct:${workKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (
          (invocation === "opaque" || invocation === "foreign-data") &&
          this.foreignHeldReturns !== undefined
        ) {
          collectLocalContainerIds(value, this.foreignHeldReturns);
        }
        const bound = this.escapedRecordReceiver(value, invocation, [workStore]);
        for (const [name, field] of bound.fields) {
          enqueue(
            field,
            fieldEscapeInvocation(value, name, invocation, openClientOwner),
            origin,
            linkedOwner,
            openClientOwner,
          );
        }
        enqueue(bound.residual, invocation, origin, linkedOwner, openClientOwner);
        // The holder can run every member of the instance's class on it.
        if (value.classMark !== undefined) {
          // Through `constructor` it also holds the class, as a Karst entry holds it.
          enqueue(
            this.host.classFnAbs(classCtorId(value.classMark)),
            "entry",
            origin,
            linkedOwner,
            openClientOwner,
          );
          for (const member of this.escapedClassMembers(value, [workStore])) {
            enqueue(
              member,
              classMemberInvocation(invocation),
              origin,
              linkedOwner,
              openClientOwner,
            );
          }
        }
        continue;
      }
      if (value.t !== "fn") continue;
      if (
        (invocation === "opaque" || invocation === "foreign-data") &&
        this.foreignHeldReturns !== undefined
      ) {
        this.foreignHeldReturns.add(heldKey(value)!);
      }

      this.host.recordLinkedCall(origin, value.id, "may-call", linkedOwner);
      const def = this.host.fnDef(value.id);
      if (def === undefined && linkedImportLocal(value.id) !== undefined) {
        this.refuseUnchargedInProbe(value);
        // Exact slot resolution and effect propagation belong to the linked
        // projector. Retaining the may-call fact is the complete local fact.
        continue;
      }
      const args = def
        ? invocation === "entry"
          ? def.params.map(() => PLAIN)
          : this.host.escapeArgsFor(value.id, invocation)
        : [];
      // Code the analysis cannot read supplies `this` as well: unmodelled data.
      let invoked: FnAbs = value;
      if (
        invocation === "foreign-data" &&
        def !== undefined &&
        def.classCtor === undefined &&
        !def.lexicalThis &&
        !value.caps.has(THIS_BINDING) &&
        functionUsesThis(def)
      ) {
        const loc = this.host.allocRegionLoc(
          this.locContext,
          `foreign-data:${value.id}:receiver`,
          THIS_BINDING,
        );
        workStore.set(loc, UNCHARGED);
        invoked = { ...value, caps: new Map([...value.caps, [THIS_BINDING, loc]]) };
      }
      // Retained invocations use a stable callable-local activation context.
      // Parent/session identity is already explicit in currentFactKey plus the
      // masked ambient; inheriting the parent call string minted a fresh set of
      // local regions on each opaque reentry and enumerated their power set.
      const escapeContext = this.host.extendCallContext([], `${invocation}:${value.id}`);

      // Persist the callable (not a state-keyed snapshot) so later growth recloses it.
      if (!alt.escaped.has(factKey)) {
        if (sessionFactCount(this.session) >= MAX_ESCAPE_FACTS) {
          throw budgetRefusal(
            `${this.def.name}: escape fact budget exceeded (${MAX_ESCAPE_FACTS})`,
          );
        }
        alt.escaped.set(factKey, {
          value: cloneAbs(value),
          invocation,
          origin,
          ...(linkedOwner === undefined ? {} : { linkedOwner }),
          lastStateKey: "",
        });
      }
      const retained = alt.escaped.get(factKey)!;
      // Callback summaries are local deltas. The outer alternative owns the
      // retained fact set and captured store, so sibling identity never rides
      // through a nested summary key. Store growth plus the exact current fact
      // are sufficient to requeue the callable losslessly.
      const stateSeed: SummarySessionSeed = {
        full: emptySession(),
        identity: emptySession(),
        currentFactKey: factKey,
        deferRecursiveEscape: false,
        deferSessionReentry: true,
        deferPrefixAtExit: true,
      };
      const stateKey = this.host.callableStateKey(
        invoked,
        args,
        workStore,
        escapeContext,
        stateSeed,
      );

      // Skip re-application when this capture-state was already applied on this alt.
      if (retained.lastStateKey === stateKey || seen.has(`fn:${factKey}:${stateKey}`)) {
        retained.lastStateKey = stateKey;
        continue;
      }
      seen.add(`fn:${factKey}:${stateKey}`);
      retained.lastStateKey = stateKey;

      this.host.chargeSessionApp(this.def.name);
      // Publish dependency against the original source origin — never fabricate
      // a transport-time caller→escaped-callback edge.
      if (!probe) {
        this.host.addCallEdge(
          linkedOwner?.kind === "definition" ? linkedOwner.localName : origin,
          value.id,
        );
      }
      const pre = cloneStore(workStore);
      const work = cloneStore(workStore);
      // Opaque points return their intermediate store on `reentryStore`; this
      // outer worklist joins it and requeues siblings/self after the local body
      // completes. That preserves transient reentrancy without recursive
      // whole-session interpretation.
      const summarySeed: SummarySessionSeed = {
        full: emptySession(),
        identity: emptySession(),
        currentFactKey: factKey,
        deferRecursiveEscape: false,
        deferSessionReentry: true,
        deferPrefixAtExit: true,
      };
      const summary = applyFnAuthorityTier(
        this.host.requestEscapedSummary(
          this.summaryKey,
          invoked,
          args,
          work,
          escapeContext,
          summarySeed,
        ),
        invoked,
        pre,
      );
      this.mergeOwnerLocalCallee(def, summary.directEffects);
      this.host.recordClassDirectEffects(def, summary.directEffects);
      this.mergeCallee(summary.effects);
      let workStoreChanged = this.host.mayApplyPostStore(workStore, pre, summary.postStore);
      workStoreChanged = this.rewriteReceiverAliases(value, pre, workStore) || workStoreChanged;
      for (const [loc, val] of summary.reentryStore) {
        const before = workStore.get(loc) ?? BOTTOM;
        const next = joinAbs(before, val);
        if (absKey(before) !== absKey(next)) workStoreChanged = true;
        workStore.set(loc, next);
      }

      // Nested escapes discovered while summarizing this callback — keep origin.
      if (!probe) {
        for (const nestedAlt of summary.session.alts) {
          for (const f of nestedAlt.escaped.values()) {
            const k = escapeFactKey(f);
            if (!alt.escaped.has(k)) {
              if (sessionFactCount(this.session) >= MAX_ESCAPE_FACTS) {
                throw budgetRefusal(
                  `${this.def.name}: escape fact budget exceeded (${MAX_ESCAPE_FACTS})`,
                );
              }
              alt.escaped.set(k, cloneEscapeFact({ ...f, lastStateKey: f.lastStateKey || "" }));
            }
            enqueue(f.value, f.invocation, f.origin, f.linkedOwner);
          }
          for (const d of nestedAlt.discards.values()) {
            const k = discardObligationKey(d);
            if (!alt.discards.has(k)) {
              if (sessionDiscardCount(this.session) >= MAX_DISCARD_OBLIGATIONS) {
                throw budgetRefusal(
                  `${this.def.name}: discard obligation budget exceeded (${MAX_DISCARD_OBLIGATIONS})`,
                );
              }
              alt.discards.set(k, cloneDiscardObligation(d));
            }
          }
          // Merge nested correlated capture cells into this alt's projection.
          for (const [loc, val] of nestedAlt.store) {
            const before = workStore.get(loc) ?? BOTTOM;
            const next = joinAbs(before, val);
            if (absKey(before) !== absKey(next)) workStoreChanged = true;
            workStore.set(loc, next);
          }
        }
      }

      // Opaque summary return to the same consumer: UNKNOWN_ARG is the consumer's
      // own argument echoed back — not Karst authority. On the discard-probe
      // channel, sanitize so pure identity remains discardable. Live escape still
      // treats returned unknown-arg as an escaped authority fact (refuses).
      // Member/call/storage of UNKNOWN_ARG elsewhere still rejects.
      const ret = probe ? sanitizeOpaqueReturn(summary.returns) : summary.returns;
      // The returned value was constructed under the invoked callable's
      // executor policy, not this outer transport walk's policy. Preserve that
      // owner only while traversing branded element fields; a directly returned
      // callable remains an ordinary opaque escape.
      // A holder that constructs a class at a Karst entry holds the instance there too.
      // A callback of code the analysis cannot read returns to that code.
      enqueue(
        ret,
        def?.classCtor !== undefined && invocation === "entry"
          ? "entry"
          : invocation === "foreign-data"
            ? "foreign-data"
            : "opaque",
        origin,
        linkedOwner,
        this.host.isOpenClientOwner(def?.owner),
      );
      // A holder of a class can also run its static members.
      if (def?.classCtor !== undefined) {
        for (const member of this.escapedClassMembers(value, [workStore])) {
          enqueue(member, classMemberInvocation(invocation), origin, linkedOwner, openClientOwner);
        }
      }

      // Promise chains can expose either callback completion to a later
      // consumer. Close that authority in this same correlated store before
      // treating the successor Promise's payload as unmodeled data.
      if (invocation === "promise-value" || invocation === "promise-finally") {
        enqueue(summary.thrown, "opaque", origin, linkedOwner);
      }

      // Callbacks on one path share state and may run in any order. Requeue
      // existing siblings only when their input store grew. Newly discovered
      // facts and returned callables were enqueued directly above; scheduling
      // the unchanged sibling set merely recomputed identical state keys.
      if (workStoreChanged) {
        for (const escaped of alt.escaped.values()) {
          enqueue(escaped.value, escaped.invocation, escaped.origin, escaped.linkedOwner);
        }
      }
    }
  }

  /** Widen an escaping authority handle to the envelope of what it grants. */
  private escapeCap(cap: Extract<Abs, { t: "cap" }>, mode: "writes" | "both"): void {
    const p = cap.path;
    let subject: string;
    if (p.length === 0) subject = "ctx.*";
    else if (p[0] === "db") subject = "db.*";
    // storage is ONE namespace with a closed op vocabulary (metadata/grantUpload) — an
    // unknown op is not a sub-namespace, so widen to the capability root. The generic
    // `path.*` fallback below would emit `storage.<op>.*`, which under-approximates by
    // implying the effect is confined to a sub-namespace that does not exist.
    else if (p[0] === "storage") subject = "storage.*";
    else if (isDataPath(p)) {
      this.emit("reads", renderDataSubject(p), cap.tier); // data cannot be written through
      return;
    } else subject = `${p.join(".")}.*`;
    if (mode === "both") this.emit("reads", subject, "envelope");
    this.emit("writes", subject, "envelope");
  }
}

function degradeToEntity(a: Abs): Abs {
  if (a.t === "alt") return joinAbs(...flattenAlts(a).map(degradeToEntity));
  if (a.t === "cap") return { t: "cap", path: a.path, tier: weakestTier(a.tier, "entity") };
  // bound-effect / fn / unresolved / struct: aliasing through object fields keeps the value
  return a;
}

/**
 * Bind-position (`on[A-Z]`) attrs on a branded element-attrs struct are
 * platform handlers: the host delivers event data (PLAIN). The brand is set
 * only by `elementDescriptor`; an authored ObjectLit that reuses `$element`
 * cannot opt in. Under the canonical open-client policy, an element's attrs
 * and children carry library-supplied browser data. Other fields retain the
 * incoming mode. One brand does not paint unrelated nested structs.
 */
const HANDLER_ATTR = /^on[A-Z]/;

/**
 * Mutable object roots supplied by the compiled open-client browser realm.
 * An unshadowed root reads as `open-client-prop`, so member writes through it
 * (`window.location.href = "/"`) are external browser writes whose RHS escapes.
 * A local, module or import binding of the same spelling is never a root.
 */
const OPEN_CLIENT_AMBIENT_OBJECT_NAMES: ReadonlySet<string> = new Set([
  "console",
  "document",
  "globalThis",
  "location",
  "self",
  "window",
]);

function fieldEscapeInvocation(
  parent: Extract<Abs, { t: "struct" }>,
  fieldName: string,
  incoming: EscapeInvocation,
  openClientOwner: boolean,
): EscapeInvocation {
  if (parent.brand === "element-attrs" && HANDLER_ATTR.test(fieldName)) return "entry";
  if (
    openClientOwner &&
    parent.brand === "element" &&
    (fieldName === "attrs" || fieldName === "children")
  ) {
    return "open-client-data";
  }
  return incoming;
}

/** One call per member id; receivers of the same member join. */
function dedupeClassCalls(
  calls: ReadonlyArray<{ readonly id: string; readonly receiver: Abs }>,
): Array<{ id: string; receiver: Abs }> {
  const byId = new Map<string, Abs>();
  for (const { id, receiver } of calls) {
    byId.set(id, joinAbs(byId.get(id) ?? BOTTOM, receiver));
  }
  return [...byId].map(([id, receiver]) => ({ id, receiver }));
}

/** How a holder of an escaped instance or class invokes its members. */
function classMemberInvocation(invocation: EscapeInvocation): EscapeInvocation {
  return invocation === "entry" ||
    invocation === "foreign-data" ||
    invocation === "open-client-data"
    ? invocation
    : "opaque";
}

function isDataPath(p: readonly string[]): boolean {
  return p.length > 0 && DATA_ROOTS.has(p[0]!);
}

function renderDataSubject(p: readonly string[]): string {
  return p[0] === "env" ? p.join(".") : `ctx.${p.join(".")}`;
}

/** Analyze a normalized module. */
export function analyzeModule(root: NormNode, opts: AnalyzeOptions = {}): ModuleEffects {
  return withLiteralDataFallback(root, (summarizedLiteralData) =>
    withAbstractValueWorkMeter(() =>
      withRelaxedMembers(opts.relaxedMembers, () =>
        new Analyzer(opts, { summarizedLiteralData }).analyze(root),
      ),
    ),
  );
}

/** Analyze one admitted module while retaining direct and lexical linked facts. */
export function analyzeLinkedModuleFacts(
  root: NormNode,
  options: AnalyzeOptions & {
    readonly modulePath: string;
    readonly linkedImports: readonly LinkedModuleImport[];
    /** Top-level `const`s of this module that other modules read: each gets a row. */
    readonly heldValues?: readonly string[];
    readonly freeCallRoots?: "reject" | "runtime";
  },
): LinkedModuleEffectFacts {
  const { modulePath, linkedImports, heldValues, freeCallRoots, ...opts } = options;
  return withLiteralDataFallback(root, (summarizedLiteralData) =>
    withAbstractValueWorkMeter(() => {
      const analyzer = new Analyzer(opts, {
        strictFreeCalls: true,
        runtimeFreeCalls: freeCallRoots === "runtime",
        linked: {
          modulePath,
          imports: linkedImports,
          ...(heldValues === undefined ? {} : { heldValues }),
        },
        summarizedLiteralData,
      });
      return withRelaxedMembers(opts.relaxedMembers, () => {
        analyzer.analyze(root);
        return analyzer.linkedFacts(modulePath);
      });
    }),
  );
}

/**
 * Analyze a final-expression callable module under injected ambient bindings.
 * Ordinary {@link analyzeModule} is unchanged (no bindings, free calls stay plain).
 */
export function analyzeCallableEntry(root: NormNode, opts: AnalyzeCallableEntryOptions): Signature {
  return withLiteralDataFallback(root, (summarizedLiteralData) =>
    withAbstractValueWorkMeter(() =>
      new Analyzer(
        {
          ...(opts.foreignImports === undefined ? {} : { foreignImports: opts.foreignImports }),
          ...(opts.grants === undefined ? {} : { grants: opts.grants }),
        },
        { bindings: opts.bindings, strictFreeCalls: true, summarizedLiteralData },
      ).analyzeFinalCallable(root, opts.name),
    ),
  );
}

/** Deterministic work-meter seam for analyzer regression tests. */
export function analyzeCallableEntryWithWorkForTest(
  root: NormNode,
  opts: AnalyzeCallableEntryOptions,
): { readonly signature: Signature; readonly work: AnalysisWorkForTest } {
  const analyzer = new Analyzer(
    {
      ...(opts.foreignImports === undefined ? {} : { foreignImports: opts.foreignImports }),
      ...(opts.grants === undefined ? {} : { grants: opts.grants }),
    },
    { bindings: opts.bindings, strictFreeCalls: true },
  );
  const signature = withAbstractValueWorkMeter(() =>
    analyzer.analyzeFinalCallable(root, opts.name),
  );
  return { signature, work: analyzer.workForTest() };
}

/** The prop whose single direct-child read `childrenReadOnce` proves. */
const CHILDREN_PROP_NAME = "children";

/**
 * A JSX container whose direct children are rendered by this component itself:
 * an intrinsic element, a fragment, or a platform control whose children slot
 * is ordinary element children (`Show`, `Switch`, `Loading`, `Errored`).
 *
 * `For` is excluded by the same test — its children slot is a `template`, so
 * its child is an arrow that Solid may run once per row. A user component tag
 * is excluded too: passing children on to another receiver is that receiver's
 * link, not a direct render here.
 */
function rendersDirectJsxChildren(node: NormNode): boolean {
  if (node.kind === "Fragment") return true;
  if (!Element.is(node)) return false;
  const tag = Element.tag(node);
  if (PLATFORM_CONTROLS.has(tag)) return platformSlotOf(tag, "children")?.kind === "children";
  return isNativeIntrinsicTagName(tag);
}

/**
 * The `childrenReadOnce` position rule. The chain runs ComponentDecl · body Block · Return · one
 * or more render containers · the read. Anything else — a read reached through
 * a local binding, an `If` statement, a conditional expression, an attribute
 * value, a nested arrow, a helper or `children()` — is unproved.
 */
function isDirectJsxChildChain(ancestors: readonly NormNode[]): boolean {
  if (ancestors.length < 4) return false;
  if (ancestors[1]!.kind !== "Block") return false;
  if (ancestors[2]!.kind !== "Return") return false;
  for (let index = 3; index < ancestors.length; index += 1) {
    if (!rendersDirectJsxChildren(ancestors[index]!)) return false;
  }
  return true;
}

interface ChildrenReadScan {
  /** Syntactic `props.<children>…` reads anywhere in the definition. */
  readonly reads: number;
  /** `props` itself referenced as a value: aliased, spread, passed, indexed. */
  readonly escaped: boolean;
  /** Ancestor chain of the one bare `props.children` read, root first. */
  readonly chain: readonly NormNode[] | null;
}

/**
 * One walk of the component subtree for both halves of `childrenReadOnce`.
 *
 * A prop-path read lowers to `PropRead [children]`; the props LOCAL is erased
 * from it. So a surviving `Ident` carrying the props local name is `props`
 * used as a value — `const p = props`, `f(props)`, `{ ...props }`,
 * `splitProps(props, …)`, `props[k]`, `const { children } = props`, `return
 * props`. Every one of those escapes, and one test catches them all. A nested
 * binder that shadows the name is caught by the same test, which costs a reset
 * draft and never a wrong transfer.
 */
function scanChildrenReads(component: NormNode, propsLocal: string): ChildrenReadScan {
  interface Frame {
    readonly node: NormNode;
    readonly parent: Frame | null;
  }
  const stack: Frame[] = [{ node: component, parent: null }];
  let reads = 0;
  let chain: readonly NormNode[] | null = null;
  while (stack.length > 0) {
    const frame = stack.pop()!;
    const node = frame.node;
    if (node.kind === "Ident" && Ident.name(node) === propsLocal) {
      return { reads, escaped: true, chain: null };
    }
    if (node.kind === "PropRead" && PropRead.root(node) === CHILDREN_PROP_NAME) {
      reads += 1;
      // A longer path (`props.children.length`) is still one getter read, so it
      // counts; it is not the bare `{props.children}` child `childrenReadOnce` proves.
      if (PropRead.pathSegmentCount(node) === 0) {
        const ancestors: NormNode[] = [];
        for (let up = frame.parent; up !== null; up = up.parent) ancestors.push(up.node);
        chain = ancestors.reverse();
      }
    }
    // Content ids may make two equal subtrees one object; walking child slots
    // (never a node-identity set) keeps both occurrences counted. Runtime
    // children only: a type subtree reads no prop at runtime.
    const count = childCount(node);
    for (let i = 0; i < count; i++) {
      if (isRuntimeChild(node, i)) stack.push({ node: childAt(node, i), parent: frame });
    }
  }
  return { reads, escaped: false, chain };
}

/**
 * `childrenReadOnce`: is this definition a component that reads `props.children` exactly once,
 * as a direct JSX child of its own returned markup, without letting `props`
 * escape? Everything else — a non-component, a destructured or zero-parameter
 * parameter list, zero reads, two reads, a read in a callback or an attribute
 * — is `false`.
 */
function childrenReadOnce(definition: NormNode): boolean {
  if (definition.kind !== "ComponentDecl") return false;
  const params = ComponentDecl.params(definition);
  // The single-identifier `props` form only.
  if (params === undefined || !ComponentPropsParam.is(params)) return false;
  const propsLocal = ComponentPropsParam.local(params);
  const scan = scanChildrenReads(definition, propsLocal);
  if (scan.escaped || scan.reads !== 1 || scan.chain === null) return false;
  return isDirectJsxChildChain(scan.chain);
}

/**
 * `childrenReadOnce` facts per top-level definition, keyed by local name. A missing entry
 * means unproved.
 *
 * `childrenReadOnce: true` is a claim the runtime acts on — it seeds a carried
 * value into a signal before its first read — so anything unproved is `false`,
 * which costs a reset draft.
 */
export function analyzeSignalContinuityFacts(
  root: NormNode,
): Readonly<Record<string, SignalContinuityDefinitionFacts>> {
  if (root.kind !== "Module") throw new Error("effects: expected a Module root");
  const facts: Record<string, SignalContinuityDefinitionFacts> = {};
  const statementCount = Module.statementCount(root);
  for (let i = 0; i < statementCount; i++) {
    const child = Module.statement(root, i);
    // A definition: a component, a function, or a `const` arrow or function expression.
    if (
      child.kind !== "ComponentDecl" &&
      child.kind !== "FuncDecl" &&
      declaredFunction(child) === undefined
    )
      continue;
    const name = declarationLocalNames(child)[0];
    if (name === undefined) continue;
    facts[name] = Object.freeze(
      // A repeated top-level name is not a legal module; report it unproved
      // rather than picking one of the two declarations.
      Object.prototype.hasOwnProperty.call(facts, name)
        ? { childrenReadOnce: false }
        : { childrenReadOnce: childrenReadOnce(child) },
    );
  }
  return Object.freeze(facts);
}
