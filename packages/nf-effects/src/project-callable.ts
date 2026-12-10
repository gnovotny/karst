import {
  atomAt,
  atomCount,
  buildDeclIndex,
  canonicalDeclKey,
  childAt,
  childCount,
  resolveSpecifier,
  type DeclKey,
  declarationLocalNames,
  declarationReferences,
  isDeclTarget,
  isServerModuleExport,
  serverModuleExportCallable,
  resolveBinding,
  serverModuleProjectionOmissions,
  walkLexicalScopes,
  type AdmittedCallableOccurrenceFact,
  type DeclImport,
  type DeclIndex,
  type DeclNode,
  type DeclRecord,
  type NormNode,
  type EntityStatement,
  moduleStatements,
  forEachRuntimeChild,
  QUERY_DECL_KINDS,
  someChild,
} from "@karst/nf-core";
import { Call, FunctionLike, Ident, New, VarDecl } from "@karst/nf-core/nodes";
import {
  collectionsNamedV1,
  type CollectionOperationImport,
  type DrizzleOperatorImport,
  type TableImport,
} from "@karst/db";

import {
  analyzeLinkedModuleFacts,
  EffectsRejectError,
  isFunctionRecordInitializer,
  withValueTooLargeOwner,
} from "./analyze";
import {
  combineModuleStores,
  iterationHint,
  keepsArgument,
  keepsResult,
  returnedValues,
  letHoldsOnlyPrimitives,
  mayHoldFunction,
  moduleConstClassifier,
  moduleStoreSummary,
  projectStoresOf,
  type CombinedStoresDataV1,
  type ModuleConstKind,
  type ModuleStoreSummaryV1,
  type ProjectStoresV1,
  type StoredParametersV1,
} from "./module-cell";
import type {
  CapabilityImport,
  EffectEdge,
  ForeignImport,
  GrantDecl,
  LinkedModuleImport,
  Signature,
} from "./model";
import { renderEffect } from "./model";
import { unionSignatures } from "./callable";
import type { ReachedTopLevelStatement } from "./reference-reach";

export interface ProjectCallableRoot {
  readonly modulePath: string;
  readonly localName: string;
}

export interface ProjectCallableImportAuthority {
  readonly capabilityImports?: readonly CapabilityImport[];
  readonly tableImports?: readonly TableImport[];
  readonly drizzleOperatorImports?: readonly DrizzleOperatorImport[];
  readonly collectionOperationImports?: readonly CollectionOperationImport[];
  readonly foreignImports?: readonly ForeignImport[];
  readonly grants?: readonly GrantDecl[];
  readonly liftedHandlerNodes?: ReadonlySet<NormNode>;
  /** Exact retained-source callable facts for this file; never projection data. */
  readonly admittedCallableOccurrences?: ReadonlyMap<string, AdmittedCallableOccurrenceFact>;
  readonly plainGlobals?: ReadonlySet<string>;
  /** Whether unresolved call roots belong to the selected native executor. */
  readonly freeCallRoots?: "reject" | "runtime";
}

export interface ProjectCallableFile {
  readonly path: string;
  readonly module: NormNode;
  readonly imports: readonly DeclImport[];
  readonly authority: ProjectCallableImportAuthority;
}

export interface ReachedProjectCallable {
  readonly modulePath: string;
  readonly localName: string;
  readonly declarationId: string;
  readonly runtimeIdentity: string;
}

export interface ProjectCallableClosure {
  readonly root: ProjectCallableRoot;
  readonly declarationId: string;
  readonly runtimeIdentity: string;
  readonly effects: Readonly<{
    readonly direct: readonly string[];
    readonly transitive: readonly string[];
  }>;
  readonly envelope: Signature;
  readonly reachedDeclarations: readonly ReachedProjectCallable[];
  /**
   * Off mode only, when non-empty: reached top-level statements that declare no name (reference
   * reach). An operation version covers their ids too (`closureReachableIds`).
   */
  readonly reachedStatements?: readonly ReachedTopLevelStatement[];
  readonly capabilityImports: readonly CapabilityImport[];
  readonly tableImports: readonly TableImport[];
  readonly drizzleOperatorImports: readonly DrizzleOperatorImport[];
  /**
   * When non-empty: what the closure's refusals read of the project's stores (whether a module
   * value it reads is unfollowable, what a helper it passes values to keeps), each with the value
   * read. The closure holds while every read reads the same (`analyzeProjectCallables`' `previous`).
   */
  readonly moduleStateReads?: readonly (readonly [read: string, value: string])[];
  /**
   * When non-empty: each collection name the closure's analysis looked up in the project's roster
   * (`analyzeProjectCallables`' `collections`), with the declarations it found
   * (`collectionReadText`). The closure holds while every name reads the same, so a collection it
   * never named does not change it.
   */
  readonly collectionReads?: readonly (readonly [name: string, declarations: string])[];
}

export interface ProjectCallableAnalysis {
  readonly closures: readonly ProjectCallableClosure[];
  /**
   * When set: every module's store summary, which a restart restores so that no module's summary
   * is derived again.
   */
  readonly storeSummaries?: readonly (readonly [path: string, summary: ModuleStoreSummaryV1])[];
  /**
   * When set: the project's combined stores this analysis read, retained for the next analysis
   * (`previousStores`).
   */
  readonly stores?: CombinedProjectStoresV1;
}

/**
 * The project's combined stores with what they were combined from: every module's summary, and
 * each import local resolution they read, with the modules that decide it.
 */
export interface CombinedProjectStoresV1 extends CombinedStoresDataV1 {
  readonly summaries: readonly (readonly [path: string, summary: ModuleStoreSummaryV1])[];
  readonly resolutions: readonly (readonly [
    path: string,
    local: string,
    answer: string,
    reads: readonly string[],
  ])[];
}

const NO_COLLECTIONS: readonly EntityStatement[] = Object.freeze([]);

const DECL_KEY_TEXT = { encoder: new TextEncoder(), decoder: new TextDecoder() };

/**
 * The modules of the module values a closure's refusals read (its `cell` store reads). Checking a
 * module value follows the plain data it is built from (`refuseUnfollowable`), which may lie past
 * every module the closure reaches and their imports: a key of what the closure read names these
 * modules too.
 */
export function closureStateReadModulesV1(closure: ProjectCallableClosure): readonly string[] {
  const modules = new Set<string>();
  for (const [read] of closure.moduleStateReads ?? []) {
    const [kind, key] = JSON.parse(read) as [string, string];
    if (kind !== "cell") continue;
    // `canonicalDeclKey`: the module path's UTF-8 length, `:`, the path, then the name.
    const colon = key.indexOf(":");
    const bytes = DECL_KEY_TEXT.encoder.encode(key.slice(colon + 1));
    modules.add(DECL_KEY_TEXT.decoder.decode(bytes.subarray(0, Number(key.slice(0, colon)))));
  }
  return [...modules];
}

/** A stored-parameter read's value (`moduleStateReads`). */
/**
 * The text a `params` store read is re-checked by: every field of the stored positions, since the
 * refusals read each of them (`results` through `keepsResult`, `iterated` in the hint text).
 */
function storedParametersText(stored: StoredParametersV1 | undefined): string {
  if (stored === undefined) return "";
  const { positions } = stored;
  return JSON.stringify([
    stored.cells.map(({ path, cell }) => [path, cell]).sort(),
    positions.indexes,
    positions.from ?? null,
    positions.results ?? null,
    positions.iterated ?? null,
    positions.returned ?? null,
    positions.via ?? null,
  ]);
}

/**
 * KST_HELPER_CALL_TARGET_UNRESOLVED `call-project-helper-directly`: an authority flow analysis cannot follow.
 * KST_SERVER_READS_CLIENT_ONLY_CODE `move-server-data-out-of-client-code`: the route reads a declaration the server module omits.
 */
export class ProjectCallableAnalysisError extends Error {
  readonly code: "KST_HELPER_CALL_TARGET_UNRESOLVED" | "KST_SERVER_READS_CLIENT_ONLY_CODE";
  readonly fault = "user" as const;
  readonly repair: Readonly<{
    readonly id: "call-project-helper-directly" | "move-server-data-out-of-client-code";
    readonly params: Readonly<{ readonly route: string; readonly helper: string }>;
  }>;

  constructor(
    root: ProjectCallableRoot,
    helper: string,
    readonly detail: string,
    id: ProjectCallableAnalysisError["repair"]["id"] = "call-project-helper-directly",
  ) {
    super(
      id === "call-project-helper-directly"
        ? `native route ${JSON.stringify(root.localName)} has an unsupported project-helper authority flow: ` +
            `${detail}; call the imported helper directly`
        : `native route ${JSON.stringify(root.localName)}: ${detail}; keep the data the server ` +
            "reads in a declaration without JSX or other client code",
    );
    this.name = "ProjectCallableAnalysisError";
    this.code =
      id === "call-project-helper-directly"
        ? "KST_HELPER_CALL_TARGET_UNRESOLVED"
        : "KST_SERVER_READS_CLIENT_ONLY_CODE";
    this.repair = Object.freeze({ id, params: Object.freeze({ route: root.localName, helper }) });
  }
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function rootKey(root: ProjectCallableRoot): string {
  return canonicalDeclKey(root);
}

function mergeRenderedEffects(target: Set<string>, effects: readonly EffectEdge[]): void {
  for (const effect of effects) target.add(renderEffect(effect));
}

function callEffect(runtimeIdentity: string): string {
  return renderEffect({ kind: "calls", subject: runtimeIdentity, tier: "exact" });
}

function isAnalyzedCallableDeclaration(node: DeclNode): boolean {
  // Split kind: InlineServerFunction cannot reach here (expression position only; these are module declarations).
  // A class is one callable: its row charges construction and every member.
  if (
    node.kind === "FuncDecl" ||
    node.kind === "InlineServerCallableDecl" ||
    node.kind === "ClassDecl"
  ) {
    return true;
  }
  return isServerModuleExport(node);
}

/** A class is a callable whose members a static read or static method call reaches. */
function linkedCallableKind(node: DeclNode): "callable" | "class" {
  return node.kind === "ClassDecl" ? "class" : "callable";
}

function isOpaqueEvaluatedServerExport(node: DeclNode): boolean {
  return isServerModuleExport(node) && serverModuleExportCallable(node) === undefined;
}

/**
 * A statement another declaration's analysis module leaves out and links by name and kind only
 * (`callableAnalysisModule`): a function, inline server function or class, unless it is a
 * function that owns admitted callable occurrences. Its body is read only by its own analysis.
 */
function isLinkedSiblingStatement(
  candidate: NormNode,
  admittedCallableOwners: ReadonlySet<string>,
): boolean {
  if (
    candidate.kind === "FuncDecl" &&
    admittedCallableOwners.has(declarationLocalNames(candidate)[0] ?? "")
  ) {
    return false;
  }
  return (
    candidate.kind === "FuncDecl" ||
    candidate.kind === "InlineServerCallableDecl" ||
    candidate.kind === "ClassDecl"
  );
}

const LIFTED_SITES = new WeakMap<ReadonlySet<NormNode>, WeakMap<NormNode, string>>();

/**
 * The child-index paths of the lifted handler nodes under `statement`. Membership is by node and
 * decided by the module's derivation, not by the statement's content, so a read key names it.
 */
function liftedSitesOf(lifted: ReadonlySet<NormNode> | undefined, statement: NormNode): string {
  if (lifted === undefined || lifted.size === 0) return "";
  let known = LIFTED_SITES.get(lifted);
  if (known === undefined) LIFTED_SITES.set(lifted, (known = new WeakMap()));
  const cached = known.get(statement);
  if (cached !== undefined) return cached;
  const sites: string[] = [];
  const pending: (readonly [NormNode, string])[] = [[statement, ""]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, path] = next;
    if (lifted.has(node)) sites.push(path);
    for (let index = 0; index < childCount(node); index += 1) {
      pending.push([childAt(node, index), `${path}.${index}`]);
    }
  }
  const text = sites.sort(compareText).join(" ");
  known.set(statement, text);
  return text;
}

/** The local names of a module's functions that own admitted callable occurrences. */
function admittedCallableOwnersOf(file: ProjectCallableFile): ReadonlySet<string> {
  return new Set(
    [...(file.authority.admittedCallableOccurrences?.values() ?? [])].map(
      (fact) => fact.occurrence.owner.localName,
    ),
  );
}

/**
 * The general module analyzer treats retained interpreted declarations as
 * projection data. For callable closure analysis their body has the same
 * parameter/result/body slots as a function, so expose only that analysis
 * view while keeping the canonical declaration and its identity in DeclIndex.
 */
function callableAnalysisModule(
  module: NormNode,
  declaration: NormNode,
  imports: readonly DeclImport[],
  admittedCallableOwners: ReadonlySet<string>,
): NormNode | undefined {
  const omitted = new Set(
    serverModuleProjectionOmissions(module, imports).map((row) => row.declaration),
  );
  if (omitted.has(declaration)) return undefined;
  const retained = moduleStatements(module).flatMap((candidate): NormNode[] => {
    if (omitted.has(candidate)) return [];
    // Split kind: InlineServerFunction cannot reach here (expression position only; these are
    // Module statements), so an InlineServerCallableDecl below is always the named form. Its
    // layout is a plain `FuncDecl`'s (atoms `[name]`; params, returnType, body, typeParams), so
    // the view keeps every atom, child and the declaration's id.
    if (candidate === declaration) {
      return [
        candidate.kind === "InlineServerCallableDecl"
          ? Object.freeze({ ...candidate, kind: "FuncDecl" as const })
          : candidate,
      ];
    }
    if (isOpaqueEvaluatedServerExport(candidate)) return [];
    // Other callables, classes included, are linked siblings.
    return isLinkedSiblingStatement(candidate, admittedCallableOwners) ? [] : [candidate];
  });
  const children = withoutValuesBuiltFromRoot(retained, declaration);
  return Object.freeze({ ...module, children: Object.freeze(children) });
}

/** Whether an initializer computes its value by a call, outside any function it holds. */
function computedByCall(node: NormNode): boolean {
  if (node.kind === "Call" || node.kind === "New") return true;
  if (FunctionLike.is(node)) return false;
  return someChild(node, computedByCall);
}

/** The names a statement reads, following module values and stopping at linked siblings. */
function valueReach(start: NormNode, values: ReadonlyMap<string, NormNode>): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending = [start];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    for (const { name } of declarationReferences(node, { mode: "construction" })) {
      if (reached.has(name)) continue;
      reached.add(name);
      const value = values.get(name);
      if (value !== undefined) pending.push(value);
    }
  }
  return reached;
}

/**
 * Other analyses see a module value built from this root as opaque, because the root is their linked
 * sibling. Here the root is local, so evaluating that value would inline it: leave out each value
 * that no retained code outside the module values reads.
 */
function withoutValuesBuiltFromRoot(
  retained: readonly NormNode[],
  root: NormNode,
): readonly NormNode[] {
  const rootName = declarationLocalNames(root)[0];
  if (rootName === undefined) return retained;
  const values = new Map(
    retained.flatMap((statement) =>
      statement.kind === "VarDecl" && statement !== root
        ? declarationLocalNames(statement).map((local) => [local, statement] as const)
        : [],
    ),
  );
  if (values.size === 0) return retained;
  const read = new Set<string>();
  for (const statement of retained) {
    if (statement.kind === "VarDecl" && statement !== root) continue;
    for (const name of valueReach(statement, values)) read.add(name);
  }
  return retained.filter(
    (statement) =>
      statement.kind !== "VarDecl" ||
      statement === root ||
      declarationLocalNames(statement).some((local) => read.has(local)) ||
      !valueReach(statement, values).has(rootName),
  );
}

function usedImportLocals(file: ProjectCallableFile, declaration: NormNode): ReadonlySet<string> {
  const used = new Set<string>();
  const importLocals = new Set(file.imports.map((binding) => binding.local));
  const authorityLocals = new Set([
    ...importLocals,
    ...(file.authority.capabilityImports ?? []).map((binding) => binding.local),
    ...(file.authority.tableImports ?? []).map((binding) => binding.local),
    ...(file.authority.drizzleOperatorImports ?? []).map((binding) => binding.local),
    ...(file.authority.collectionOperationImports ?? []).map((binding) => binding.local),
    ...(file.authority.foreignImports ?? []).map((binding) => binding.local),
  ]);
  walkLexicalScopes(
    declaration,
    (node, _bound, _topLevel, _ancestors, boundBelowRoot) => {
      if (node.kind !== "Ident") return;
      const local = Ident.name(node);
      if (!authorityLocals.has(local) || boundBelowRoot(local)) return;
      used.add(local);
    },
    { importLocals: authorityLocals },
  );
  return new Set([...used].sort(compareText));
}

function appendUnique<T>(
  target: Map<string, T>,
  additions: readonly T[],
  localOf: (value: T) => string,
  equal: (left: T, right: T) => boolean,
  root: ProjectCallableRoot,
  helper: string,
): void {
  for (const addition of additions) {
    const local = localOf(addition);
    const prior = target.get(local);
    if (prior === undefined) {
      target.set(local, addition);
    } else if (!equal(prior, addition)) {
      throw new ProjectCallableAnalysisError(
        root,
        helper,
        `reached declarations bind import local ${JSON.stringify(local)} to different authority`,
      );
    }
  }
}

/** A project module as {@link projectImportKinds} reads it. */
export interface ImportKindModule {
  readonly path: string;
  readonly module: NormNode;
  readonly imports: readonly DeclImport[];
}

export interface ProjectImportKinds {
  readonly index: DeclIndex;
  /** The project declaration `name` binds in module `modulePath`, if any. */
  readonly resolveIn: (modulePath: string, name: string) => DeclRecord | undefined;
  /** How a reader in another module is charged for a top-level `const` (`moduleConstClassifier`). */
  readonly constKind: (target: DeclRecord) => ModuleConstKind;
  /** How a reader in another module sees a declaration: the linked kind its analysis gets. */
  readonly importKind: (target: DeclRecord) => NonNullable<LinkedModuleImport["kind"]>;
}

/**
 * The one classifier of imported declarations: route callable analysis and publish's interpreted
 * units both read it, so a read of another module's declaration means the same on every executor.
 */
export function projectImportKinds(files: readonly ImportKindModule[]): ProjectImportKinds {
  const moduleByPath = new Map(files.map((file) => [file.path, file.module] as const));
  const index = buildDeclIndex(
    files.map((file) => ({ path: file.path, module: file.module, imports: file.imports })),
  );
  const resolveIn = (modulePath: string, name: string): DeclRecord | undefined => {
    const resolution = resolveBinding({ modulePath, declIndex: index }, name);
    return resolution.status === "bound" && isDeclTarget(resolution.target)
      ? index.decls.get(resolution.target)
      : undefined;
  };
  const constKind = moduleConstClassifier<DeclRecord>(
    (record) => record.declaration as NormNode,
    (record, name) => {
      const target = resolveIn(record.ownerPath, name);
      if (target === undefined) return undefined;
      return target.bindingKind === "const" && !isAnalyzedCallableDeclaration(target.declaration)
        ? target
        : "other";
    },
  );
  const importKind = (target: DeclRecord): NonNullable<LinkedModuleImport["kind"]> => {
    // Server code reads an imported Router query only for `key`/`keyFor(...)` (the query census
    // refuses any other server-code reference, KST_ROUTER_QUERY_SOURCE_INVALID): plain data, as in its own module.
    // A `let` is a cell its own module may rewrite, possibly with a function: plain data only
    // when that module provably stores primitives in it.
    if (isAnalyzedCallableDeclaration(target.declaration)) {
      return linkedCallableKind(target.declaration);
    }
    if ((QUERY_DECL_KINDS as readonly string[]).includes(target.declaration.kind)) return "plain";
    if (target.bindingKind === "let") {
      const declaringModule = moduleByPath.get(target.ownerPath);
      return declaringModule !== undefined &&
        letHoldsOnlyPrimitives(declaringModule, target.localName)
        ? "plain"
        : "cell";
    }
    if (target.bindingKind !== "const") return "unsupported";
    const kind = constKind(target);
    return kind === "function" ? "callable" : kind;
  };
  return { index, resolveIn, constKind, importKind };
}

/**
 * Canonical project-callable closure over admitted normal form.
 *
 * Callers independently derive each file's import authority. Carried operation
 * and route rosters are deliberately absent from this input.
 */
export function analyzeProjectCallables(
  input: Readonly<{
    readonly files: readonly ProjectCallableFile[];
    readonly roots: readonly ProjectCallableRoot[];
    /** The project's complete collection roster, which the analysis reads by name. */
    readonly collections?: readonly EntityStatement[];
    /**
     * The roots whose closures to derive, a subset of `roots`; default `roots`. A closure reads
     * only its reached declarations, so a caller holding the other closures supplies them itself.
     */
    readonly closureRoots?: readonly ProjectCallableRoot[];
    /**
     * A retained closure of a root, reused while its `moduleStateReads` and `collectionReads` read
     * the same; any other root is analyzed. `readKey` gives a closure's read key in this analysis (`analyzed`): a
     * caller that retained the closure under a read key returns it only while the two are equal.
     */
    readonly previous?: (
      root: ProjectCallableRoot,
      readKey: (closure: ProjectCallableClosure) => string | undefined,
    ) => ProjectCallableClosure | undefined;
    /**
     * Receives each closure this analysis derived and its read key: a text of every input its
     * analysis read except the project's stores and collections, which `moduleStateReads` and
     * `collectionReads` re-check. An analysis whose read key, store reads and collection reads are
     * equal derives an equal closure. Undefined when an input
     * has no content id.
     */
    readonly analyzed?: (closure: ProjectCallableClosure, readKey: string | undefined) => void;
    /** A module's store summary, retained by the caller; default derived once per module node. */
    readonly storeSummaryOf?: (file: ProjectCallableFile) => ModuleStoreSummaryV1;
    /** The stores a previous analysis combined (its `stores`), reused while they hold. */
    readonly previousStores?: CombinedProjectStoresV1;
    /**
     * Whether a module, or a module its imports name, changed since `previousStores`; default
     * every module.
     */
    readonly changed?: (path: string) => boolean;
    /** Observes each combine of the project's stores (a work counter). */
    readonly onCombine?: () => void;
  }>,
): ProjectCallableAnalysis {
  const files = [...input.files].sort((left, right) => compareText(left.path, right.path));
  const fileByPath = new Map(files.map((file) => [file.path, file] as const));
  const { index, resolveIn, constKind, importKind } = projectImportKinds(files);
  const recordsByKey = new Map(
    [...index.decls.values()].map((record) => [canonicalDeclKey(record.key), record] as const),
  );
  const directByKey = new Map<string, Signature>();
  const calleesByKey = new Map<string, ReadonlySet<string>>();
  const exactCalleesByKey = new Map<string, ReadonlySet<string>>();
  const usedByKey = new Map<string, ReadonlySet<string>>();
  const opaqueDependenciesByKey = new Map<string, readonly string[]>();
  type Declaration = DeclRecord;
  /** A `const` of another module that a reader's closure reaches as a row of its own. */
  const isConstRow = (target: Declaration): boolean =>
    target.bindingKind === "const" &&
    !isAnalyzedCallableDeclaration(target.declaration) &&
    constKind(target) !== "plain";
  const importTargetOf = (file: ProjectCallableFile, local: string): Declaration | undefined => {
    const key = index.imports.get(file.path)?.get(local);
    return key === undefined ? undefined : index.decls.get(key);
  };
  /** Whether a declaration is a module value: a `let`, or a `const` that holds no function. */
  const isModuleValue = (target: Declaration): boolean =>
    target.bindingKind === "let" ||
    (target.bindingKind === "const" &&
      !isAnalyzedCallableDeclaration(target.declaration) &&
      constKind(target) !== "function");
  /** Whether an imported value holds only built-in data: plain data or a built-in collection. */
  const importedBuiltin = (file: ProjectCallableFile, local: string): boolean => {
    const target = importTargetOf(file, local);
    if (target === undefined || target.bindingKind !== "const") return false;
    const declaration = target.declaration as NormNode;
    const init = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
    if (init !== undefined && New.is(init)) {
      const callee: NormNode = New.callee(init);
      return (
        Ident.is(callee) &&
        ["Array", "Map", "Set", "WeakMap", "WeakSet"].includes(Ident.name(callee))
      );
    }
    return !isAnalyzedCallableDeclaration(target.declaration) && constKind(target) === "plain";
  };
  const summaryOf = input.storeSummaryOf ?? ((file) => moduleStoreSummary(file.module));
  /** The modules a declaration's `const` classification reads: its own, then each `const` it names. */
  const constReadsOf = (target: Declaration): readonly string[] => {
    const reads = new Set<string>();
    const pending = [target];
    for (let record = pending.pop(); record !== undefined; record = pending.pop()) {
      if (reads.has(`${record.ownerPath}\0${record.localName}`)) continue;
      reads.add(`${record.ownerPath}\0${record.localName}`);
      const declaration = record.declaration as NormNode;
      const init = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
      if (record.bindingKind !== "const" || init === undefined) continue;
      const visit = (node: NormNode): void => {
        if (Ident.is(node)) {
          const next = resolveIn(record!.ownerPath, Ident.name(node));
          if (next !== undefined) pending.push(next);
        }
        forEachRuntimeChild(node, (child) => visit(child as NormNode));
      };
      visit(init);
    }
    return [...new Set([...reads].map((read) => read.slice(0, read.indexOf("\0"))))].sort();
  };
  /** How the stores read an import local: its target and kinds, and the modules that decide them. */
  const resolutionOf = (
    file: ProjectCallableFile,
    local: string,
  ): readonly [answer: string, reads: readonly string[]] => {
    const target = importTargetOf(file, local);
    if (target === undefined) return ["", []];
    const answer = JSON.stringify([
      target.ownerPath,
      target.localName,
      isModuleValue(target),
      importKind(target) !== "plain",
      importedBuiltin(file, local),
    ]);
    return [answer, constReadsOf(target)];
  };
  const changed = input.changed ?? (() => true);
  /**
   * The caller's retained stores, when they hold: the same summaries, and the same resolution of
   * each import local they read whose module, or a module deciding it, changed.
   */
  const heldStores = (): CombinedProjectStoresV1 | undefined => {
    const previous = input.previousStores;
    if (previous === undefined || previous.summaries.length !== files.length) return undefined;
    let summaries = previous.summaries;
    for (const [at, [path, summary]] of previous.summaries.entries()) {
      const file = fileByPath.get(path);
      if (file === undefined) return undefined;
      const now = summaryOf(file);
      if (now === summary) continue;
      if (JSON.stringify(now) !== JSON.stringify(summary)) return undefined;
      if (summaries === previous.summaries) summaries = [...summaries];
      (summaries as (readonly [string, ModuleStoreSummaryV1])[])[at] = [path, now];
    }
    let resolutions = previous.resolutions;
    for (const [at, [path, local, answer, reads]] of previous.resolutions.entries()) {
      if (!changed(path) && !reads.some(changed)) continue;
      const [now, nowReads] = resolutionOf(fileByPath.get(path)!, local);
      if (now !== answer) return undefined;
      if (nowReads.join("\0") === reads.join("\0")) continue;
      if (resolutions === previous.resolutions) resolutions = [...resolutions];
      (resolutions as (readonly [string, string, string, readonly string[]])[])[at] = [
        path,
        local,
        now,
        nowReads,
      ];
    }
    return summaries === previous.summaries && resolutions === previous.resolutions
      ? previous
      : Object.freeze({ ...previous, summaries, resolutions });
  };
  /** Combine every module's summary, recording each import resolution read. */
  const combineStores = (): CombinedProjectStoresV1 => {
    input.onCombine?.();
    const summaries = files.map((file) => [file.path, summaryOf(file)] as const);
    const resolutions = new Map<string, readonly [string, string, string, readonly string[]]>();
    const answer = (file: ProjectCallableFile, local: string) => {
      const key = `${file.path}\0${local}`;
      let known = resolutions.get(key);
      if (known === undefined) {
        const [text, reads] = resolutionOf(file, local);
        known = Object.freeze([file.path, local, text, Object.freeze(reads)] as const);
        resolutions.set(key, known);
      }
      return known[2] === ""
        ? undefined
        : (JSON.parse(known[2]) as [string, string, boolean, boolean, boolean]);
    };
    const data = combineModuleStores(
      files.map((file, at) => ({
        path: file.path,
        summary: summaries[at]![1],
        target: (local: string) => {
          const known = answer(file, local);
          return known === undefined ? undefined : { path: known[0], name: known[1] };
        },
        isValue: (local: string) => answer(file, local)?.[2] === true,
        isCallable: (local: string) => answer(file, local)?.[3] === true,
        isBuiltin: (local: string) => answer(file, local)?.[4] === true,
      })),
    );
    return Object.freeze({
      ...data,
      summaries: Object.freeze(summaries),
      resolutions: Object.freeze([...resolutions.values()]),
    });
  };
  /** The project's stores: the retained ones while they hold, else combined, on first use. */
  let combined: CombinedProjectStoresV1 | undefined;
  const combinedStores = (): CombinedProjectStoresV1 =>
    (combined ??= heldStores() ?? combineStores());
  let projectStores: ProjectStoresV1 | undefined;
  const storesOfProject = (): ProjectStoresV1 => {
    if (projectStores !== undefined) return projectStores;
    const stores = combinedStores();
    const summaries = new Map(stores.summaries);
    const functionsOf = new Map(
      stores.summaries.map(([path, summary]) => [
        path,
        new Set(summary.functions.map(([name]) => name)),
      ]),
    );
    projectStores = projectStoresOf(
      stores,
      (path, local) => {
        if (functionsOf.get(path)?.has(local) === true) return { path, name: local };
        const file = fileByPath.get(path);
        const target = file === undefined ? undefined : importTargetOf(file, local);
        return target === undefined
          ? undefined
          : { path: target.ownerPath, name: target.localName };
      },
      (path) => summaries.get(path),
    );
    return projectStores;
  };
  /** Each module value, by declaration key, that some module clearly stores a function in. */
  let unfollowableByKey: ReadonlyMap<string, string> | undefined;
  const unfollowableOfKey = (declKey: string): string | undefined => {
    if (unfollowableByKey === undefined) {
      const found = new Map<string, string>();
      for (const { path, cell, store, from } of storesOfProject().unfollowable) {
        const record = resolveIn(path, cell);
        if (record === undefined) continue;
        const key = canonicalDeclKey(record.key);
        if (!found.has(key))
          found.set(key, record.ownerPath === from ? store : `${store}, in ${from}`);
      }
      unfollowableByKey = found;
    }
    return unfollowableByKey.get(declKey);
  };
  /** The value a `moduleStateReads` read reads now. */
  const storeReadNow = (read: string): string => {
    const [kind, first, second] = JSON.parse(read) as [string, string, string?];
    return kind === "cell"
      ? (unfollowableOfKey(first) ?? "")
      : storedParametersText(storesOfProject().storedParameters(first, second!));
  };
  const collectionsNamed = collectionsNamedV1(input.collections ?? NO_COLLECTIONS);
  const collectionTexts = new Map<string, string>();
  /**
   * What a `collectionReads` name reads now: every declaration of that name, whole. The decoder
   * reads a declaration's fields, relations, title and access, and follows a relation or a rule
   * path only by looking up its target's name, which it then records too.
   */
  const collectionReadNow = (name: string): string => {
    let text = collectionTexts.get(name);
    if (text === undefined) {
      text = JSON.stringify(collectionsNamed(name));
      collectionTexts.set(name, text);
    }
    return text;
  };
  /**
   * A closure's read key (`analyzed`). A declaration's analysis reads, of its own module, the
   * analysis module `callableAnalysisModule` builds (every statement but the linked siblings,
   * which it names by name and kind, and the statements the server module omits) and the module's
   * import and authority rows; of other modules, how each import resolves and what kind its target
   * is; of the project's collections, only those it looks up by name (`collectionReads`); and the
   * bodies of the declarations it reaches, which are the closure's `reachedDeclarations`. So the key holds, for the root's module, each reached declaration's
   * module and every module their imports name, that module's read view (`moduleReadView`); and
   * each reached declaration's id. A sibling's or omitted statement's body is in none of them.
   * `refuseUnfollowable` also follows the plain data a module value is built from, past those
   * modules; each declaration it visits is a `cell` store read, so the key holds its module's view
   * and its id too.
   */
  const readKey = (closure: ProjectCallableClosure): string | undefined => {
    const modules = new Set<string>();
    const cells: DeclRecord[] = [];
    for (const [read] of closure.moduleStateReads ?? []) {
      const [kind, key] = JSON.parse(read) as [string, string];
      if (kind !== "cell") continue;
      const record = recordsByKey.get(key);
      if (record === undefined) return undefined;
      modules.add(record.ownerPath);
      cells.push(record);
    }
    for (const path of [
      closure.root.modulePath,
      ...closure.reachedDeclarations.map((row) => row.modulePath),
      ...(closure.reachedStatements ?? []).map((row) => row.modulePath),
    ]) {
      const file = fileByPath.get(path);
      if (file === undefined) return undefined;
      modules.add(path);
      for (const binding of file.imports) {
        const target = resolveSpecifier(path, binding.specifier, fileByPath);
        if (target !== null) modules.add(target);
      }
    }
    const parts: unknown[] = [
      "callable-read-key-v1",
      closure.root.modulePath,
      closure.root.localName,
    ];
    for (const path of [...modules].sort(compareText)) {
      const view = moduleReadView(path);
      if (view === undefined) return undefined;
      parts.push(path, view);
    }
    for (const row of closure.reachedDeclarations) {
      const declaration = index.decls.get({ modulePath: row.modulePath, localName: row.localName })
        ?.declaration as NormNode | undefined;
      if (declaration?.id === undefined) return undefined;
      const lifted = fileByPath.get(row.modulePath)!.authority.liftedHandlerNodes;
      parts.push(row.modulePath, row.localName, declaration.id, liftedSitesOf(lifted, declaration));
    }
    for (const cell of cells) {
      if (cell.declaration.id === undefined) return undefined;
      parts.push(cell.ownerPath, cell.localName, cell.declaration.id);
    }
    return JSON.stringify(parts);
  };
  const readViews = new Map<string, string | undefined>();
  /**
   * What any declaration's analysis reads of module `path` besides the bodies of linked siblings
   * (`isLinkedSiblingStatement`) and of the statements the server module omits (every component
   * among them), which no analysis module holds (`callableAnalysisModule`): every other
   * statement's id and lifted handler sites, each linked or omitted statement's kind, names and
   * export flags; which statements the server module omits; the import rows, what each resolves to
   * and its target's kind; the kind a reader in another module sees for each declaration
   * (`importKind`, which covers a `const`'s kind and whether a `let` holds only primitives); and
   * the authority, less the admitted callable occurrences an omitted statement owns: an analysis
   * reads only those of the statements its module holds.
   */
  const moduleReadView = (path: string): string | undefined => {
    if (readViews.has(path)) return readViews.get(path);
    const file = fileByPath.get(path);
    let view: string | undefined;
    if (file !== undefined) {
      const owners = admittedCallableOwnersOf(file);
      const lifted = file.authority.liftedHandlerNodes;
      const statements = moduleStatements(file.module);
      const omissions = serverModuleProjectionOmissions(file.module, file.imports);
      const omitted = new Set(omissions.map((row) => row.declaration as NormNode));
      /** The local names of the statements an analysis module may hold. */
      const held = new Set<string>();
      const statementRows: unknown[] = [];
      let complete = true;
      for (const statement of statements) {
        if (!omitted.has(statement)) {
          for (const name of declarationLocalNames(statement)) held.add(name);
        }
        if (omitted.has(statement) || isLinkedSiblingStatement(statement, owners)) {
          statementRows.push([
            statement.kind,
            declarationLocalNames(statement),
            statement.exported === true,
            statement.defaultExport === true,
          ]);
        } else if (statement.id === undefined) {
          complete = false;
          break;
        } else {
          statementRows.push([statement.id, liftedSitesOf(lifted, statement)]);
        }
      }
      if (complete) {
        const at = new Map(statements.map((statement, position) => [statement, position] as const));
        const kindOf = (key: DeclKey): string => {
          const target = index.decls.get(key);
          return target === undefined ? "absent" : importKind(target);
        };
        const authority = file.authority;
        view = JSON.stringify([
          file.module.kind,
          Array.from({ length: atomCount(file.module) }, (_, at) => atomAt(file.module, at)),
          statementRows,
          omissions.map((row) => [at.get(row.declaration as NormNode) ?? -1, row.reason]),
          file.imports.map((binding) => [
            binding.local,
            binding.imported,
            binding.specifier,
            binding.resolved !== false,
          ]),
          [...(index.imports.get(path) ?? [])].map(([local, key]) => [
            local,
            canonicalDeclKey(key),
            kindOf(key),
          ]),
          [...(index.locals.get(path) ?? [])].map(([local, key]) => [local, kindOf(key)]),
          [
            authority.capabilityImports ?? null,
            authority.tableImports ?? null,
            authority.drizzleOperatorImports ?? null,
            authority.collectionOperationImports ?? null,
            authority.foreignImports ?? null,
            authority.grants ?? null,
            authority.admittedCallableOccurrences === undefined
              ? null
              : [...authority.admittedCallableOccurrences].filter(([, fact]) =>
                  held.has(fact.occurrence.owner.localName),
                ),
            authority.plainGlobals === undefined ? null : [...authority.plainGlobals],
            authority.freeCallRoots ?? null,
          ],
        ]);
      }
    }
    readViews.set(path, view);
    return view;
  };
  /** What each analyzed declaration's refusals read of the project's stores. */
  const storeReadsByKey = new Map<string, Map<string, string>>();
  /** The collection names each analyzed declaration's analysis looked up. */
  const collectionReadsByKey = new Map<string, Set<string>>();
  const analyzeDeclaration = (key: string, root: ProjectCallableRoot): readonly string[] => {
    if (directByKey.has(key)) return [...(calleesByKey.get(key) ?? [])];
    const reads = new Map<string, string>();
    storeReadsByKey.set(key, reads);
    const collectionNames = new Set<string>();
    collectionReadsByKey.set(key, collectionNames);
    const record = recordsByKey.get(key);
    if (record === undefined) return [];
    // Only another module's reader reaches a `const` row (`isConstRow`): this module's own readers
    // run a module-scope function value or value in place.
    const isValueRow = isConstRow(record) && constKind(record) === "value";
    if (!isAnalyzedCallableDeclaration(record.declaration) && !isConstRow(record)) return [];
    const file = fileByPath.get(record.ownerPath);
    if (file === undefined) return [];
    const declaration = moduleStatements(file.module).find(
      (candidate) => candidate === record.declaration,
    );
    if (declaration === undefined) return [];
    if (isOpaqueEvaluatedServerExport(declaration)) {
      const dependencies = new Set<string>();
      const pending: Array<{ readonly declaration: DeclNode; readonly path: string }> = [
        {
          declaration,
          path: file.path,
        },
      ];
      while (pending.length > 0) {
        const current = pending.shift()!;
        const currentFile = fileByPath.get(current.path);
        if (currentFile === undefined) continue;
        const narrowedAuthorityLocals = new Set(
          [
            ...(currentFile.authority.capabilityImports ?? []),
            ...(currentFile.authority.tableImports ?? []),
            ...(currentFile.authority.drizzleOperatorImports ?? []),
            ...(currentFile.authority.collectionOperationImports ?? []),
          ].map((binding) => binding.local),
        );
        for (const reference of declarationReferences(current.declaration, {
          mode: "construction",
        })) {
          if (narrowedAuthorityLocals.has(reference.name)) {
            throw new ProjectCallableAnalysisError(
              root,
              record.localName,
              "an evaluated server-module export with opaque callable flow cannot prove narrowed Karst capability effects",
            );
          }
          const resolution = resolveBinding(
            { modulePath: current.path, declIndex: index },
            reference.name,
          );
          const target =
            resolution.status === "bound" && isDeclTarget(resolution.target)
              ? index.decls.get(resolution.target)
              : undefined;
          if (target === undefined) continue;
          const targetRecordKey = canonicalDeclKey(target.key);
          if (targetRecordKey === key) continue;
          if (dependencies.has(targetRecordKey)) continue;
          dependencies.add(targetRecordKey);
          pending.push({ declaration: target.declaration, path: target.ownerPath });
        }
      }
      directByKey.set(key, Object.freeze({ name: record.localName, effects: Object.freeze([]) }));
      usedByKey.set(key, new Set());
      opaqueDependenciesByKey.set(key, Object.freeze([...dependencies].sort(compareText)));
      calleesByKey.set(key, new Set());
      exactCalleesByKey.set(key, new Set());
      return [];
    }
    const siblingCallables = moduleStatements(file.module).flatMap((declaration) => {
      const local = declarationLocalNames(declaration)[0];
      return local !== undefined &&
        local !== record.localName &&
        isAnalyzedCallableDeclaration(declaration)
        ? [Object.freeze({ local, kind: linkedCallableKind(declaration), own: true as const })]
        : [];
    });
    const specializedImportLocals = new Set([
      ...(file.authority.capabilityImports ?? []).map((binding) => binding.local),
      ...(file.authority.tableImports ?? []).map((binding) => binding.local),
      ...(file.authority.drizzleOperatorImports ?? []).map((binding) => binding.local),
      ...(file.authority.collectionOperationImports ?? []).map((binding) => binding.local),
      ...(file.authority.foreignImports ?? []).map((binding) => binding.local),
    ]);
    const projectImports = file.imports.flatMap((binding) => {
      if (specializedImportLocals.has(binding.local)) return [];
      const targetKey = index.imports.get(file.path)?.get(binding.local);
      if (targetKey === undefined) return [];
      const target = index.decls.get(targetKey);
      const kind = target === undefined ? ("unsupported" as const) : importKind(target);
      return [Object.freeze({ local: binding.local, kind })];
    });
    const admittedCallableOwners = admittedCallableOwnersOf(file);
    const analysisModule = callableAnalysisModule(
      file.module,
      declaration,
      file.imports,
      admittedCallableOwners,
    );
    if (analysisModule === undefined) {
      if (!isConstRow(record)) return [];
      throw new ProjectCallableAnalysisError(
        root,
        record.localName,
        `${JSON.stringify(record.localName)} of ${record.ownerPath} is client code the server does not load`,
        "move-server-data-out-of-client-code",
      );
    }
    const analyzedCallableOwners = new Set(
      moduleStatements(analysisModule).flatMap((candidate) => declarationLocalNames(candidate)),
    );
    const analyzedCallableOccurrences =
      file.authority.admittedCallableOccurrences === undefined
        ? undefined
        : new Map(
            [...file.authority.admittedCallableOccurrences].filter(([, fact]) =>
              analyzedCallableOwners.has(fact.occurrence.owner.localName),
            ),
          );
    const callTarget = (localName: string): Declaration | undefined =>
      resolveIn(file.path, localName);
    /** What the function a local of this module names may keep in module state, as a read. */
    const storedOf = (local: string): StoredParametersV1 | undefined => {
      const stored = storesOfProject().storedParameters(file.path, local);
      reads.set(JSON.stringify(["params", file.path, local]), storedParametersText(stored));
      return stored;
    };
    /**
     * Refuses a call that passes a function value, or a value holding one, at a position a helper
     * keeps, to a helper that stores it (or a part of it, or passes it on to one that does) in
     * another module's state, or to another module's helper that stores it in any module state:
     * another route, or the helper's module calling it with its own data, would run the stored
     * function's authority unseen (ruling 3 of the effects admission plan). This module's own
     * helpers storing in its own state are `combineModuleStores`'.
     */
    const refuseStoredArguments = (owner: NormNode): void => {
      // The owner's own bindings: a parameter or destructured binding counts as data.
      const locals = new Map<string, NormNode[]>();
      walkLexicalScopes(owner, (node) => {
        if (VarDecl.is(node)) {
          const init = VarDecl.init(node);
          for (const name of declarationLocalNames(node)) {
            if (init !== undefined) locals.set(name, [...(locals.get(name) ?? []), init]);
          }
        } else if (FunctionLike.is(node) && node !== owner) {
          for (const name of declarationLocalNames(node)) {
            locals.set(name, [...(locals.get(name) ?? []), node]);
          }
        }
      });
      walkLexicalScopes(owner, (node, _bound, _top, _ancestors, boundBelowRoot) => {
        if (!Call.is(node)) return;
        const callee: NormNode = Call.callee(node);
        if (!Ident.is(callee) || boundBelowRoot(Ident.name(callee))) return;
        const helper = callTarget(Ident.name(callee));
        if (helper === undefined) return;
        // This module's own helper storing into its own state is `combineModuleStores`' case.
        const kept = storedOf(Ident.name(callee));
        const stored = (kept?.cells ?? []).filter(
          (entry) => helper.ownerPath !== file.path || entry.path !== file.path,
        );
        if (kept === undefined || stored.length === 0) return;
        const visiting = new Set<string>();
        const holdsFunction = (name: string): boolean => {
          if (boundBelowRoot(name)) {
            if (visiting.has(name)) return false;
            visiting.add(name);
            const held = (locals.get(name) ?? []).some((init) =>
              mayHoldFunction(init, holdsFunction),
            );
            visiting.delete(name);
            return held;
          }
          // A package or capability import may be a function; a global is data.
          const target = resolveIn(file.path, name);
          if (target === undefined) return file.imports.some((binding) => binding.local === name);
          return importKind(target) !== "plain";
        };
        // Such a helper counts as storing every argument at a position it keeps.
        const args = Call.args(node) as readonly NormNode[];
        const spread = args.findIndex((candidate) => candidate.kind === "Spread");
        const from = spread < 0 ? undefined : spread;
        // Or a function literal at a position whose call result it keeps, returning a function.
        const argument = args.find(
          (candidate, index) =>
            (keepsArgument(kept.positions, index, from) &&
              mayHoldFunction(candidate, holdsFunction)) ||
            (keepsResult(kept.positions, index, from) &&
              FunctionLike.is(candidate) &&
              returnedValues(candidate).some((value) => mayHoldFunction(value, holdsFunction))),
        );
        if (argument === undefined) return;
        const hint = kept.positions.iterated?.includes(args.indexOf(argument))
          ? iterationHint(helper.localName)
          : "";
        for (const { cell } of stored) {
          const passed = Ident.is(argument)
            ? `${importTargetOf(file, Ident.name(argument)) === undefined ? "" : "imported "}'${Ident.name(argument)}'`
            : "a function value";
          throw new EffectsRejectError(
            "KST_VALUE_HELD_IN_MODULE_STATE",
            `${record.localName}: passes ${passed} to '${helper.localName}', which stores it in module value '${cell}'${hint}; a route's effects cannot follow a function held in module state`,
            {
              cell,
              localName: record.localName,
              modulePath: file.path,
              diagnostic: {
                fault: "user",
                repair: { id: "keep-value-out-of-module-state", params: { cell } },
              },
            },
          );
        }
      });
    };
    // Before the body's own analysis, which may refuse such a callback for another reason.
    refuseStoredArguments(declaration);
    const facts = withValueTooLargeOwner(record.localName, file.path, () =>
      analyzeLinkedModuleFacts(analysisModule, {
        modulePath: file.path,
        storedParameters: storedOf,
        provesDataConsumed: true,
        linkedImports: Object.freeze([...projectImports, ...siblingCallables]),
        ...(isValueRow ? { heldValues: [record.localName] } : {}),
        ...(file.authority.capabilityImports === undefined
          ? {}
          : { capabilityImports: file.authority.capabilityImports }),
        ...(file.authority.tableImports === undefined
          ? {}
          : { tableImports: file.authority.tableImports }),
        ...(file.authority.drizzleOperatorImports === undefined
          ? {}
          : { drizzleOperatorImports: file.authority.drizzleOperatorImports }),
        ...(file.authority.collectionOperationImports === undefined
          ? {}
          : { collectionOperationImports: file.authority.collectionOperationImports }),
        ...(input.collections === undefined ? {} : { collections: input.collections }),
        collectionRead: (name: string) => collectionNames.add(name),
        ...(file.authority.foreignImports === undefined
          ? {}
          : { foreignImports: file.authority.foreignImports }),
        ...(file.authority.grants === undefined ? {} : { grants: file.authority.grants }),
        ...(file.authority.liftedHandlerNodes === undefined
          ? {}
          : { liftedHandlerNodes: file.authority.liftedHandlerNodes }),
        ...(analyzedCallableOccurrences === undefined
          ? {}
          : {
              admittedCallableOccurrences: {
                modulePath: file.path,
                facts: analyzedCallableOccurrences,
              },
            }),
        ...(file.authority.plainGlobals === undefined
          ? {}
          : { plainGlobals: file.authority.plainGlobals }),
        ...(file.authority.freeCallRoots === undefined
          ? {}
          : { freeCallRoots: file.authority.freeCallRoots }),
      }),
    );
    const signature = facts.directFunctions[record.localName];
    if (signature === undefined) return [];
    const used = new Set(usedImportLocals(file, declaration));
    const callees = new Set<string>();
    const exactCallees = new Set<string>();
    const statements = moduleStatements(analysisModule);
    const inAnalysis = (node: DeclNode) => statements.find((candidate) => candidate === node);
    // A module-scope function value has no closure row. This analysis runs its body in place, so
    // its row and calls belong to the declaration that reaches it, and only to that one.
    const reachedValues = new Map<string, NormNode>([[record.localName, declaration]]);
    const reachedSignatures: Signature[] = [signature];
    const reach = (localName: string, node: NormNode): void => {
      if (reachedValues.has(localName)) return;
      reachedValues.set(localName, node);
      for (const local of usedImportLocals(file, node)) used.add(local);
      const row = facts.directFunctions[localName];
      if (row !== undefined) reachedSignatures.push(row);
    };
    // A value computed by a call at module load is opaque here: the declarations it was built from
    // are linked siblings. Each such binding, and each value that aliases or holds one, is a private
    // node that charges what its initializer names to a body that reads it, as `publicCallEdges`
    // charges a held callable to its caller. A value no initializer explains refuses.
    const isOpaque = (value: NormNode, seen = new Set<NormNode>()): boolean => {
      if (seen.has(value)) return false;
      seen.add(value);
      const initializer = VarDecl.is(value) ? VarDecl.init(value) : undefined;
      if (initializer === undefined || FunctionLike.is(initializer)) return false;
      if (computedByCall(initializer)) return true;
      return declarationReferences(value, { mode: "construction" }).some((reference) => {
        const target = callTarget(reference.name);
        const held = target === undefined ? undefined : inAnalysis(target.declaration);
        return held !== undefined && isOpaque(held, seen);
      });
    };
    const loadedValues = new Set<NormNode>();
    const readValues = new Set<NormNode>();
    /** Refuses a module value some module clearly stores a function in, and plain data built on one. */
    const refuseUnfollowable = (target: Declaration, seen = new Set<Declaration>()): void => {
      if (seen.has(target)) return;
      seen.add(target);
      const store = unfollowableOfKey(canonicalDeclKey(target.key));
      reads.set(JSON.stringify(["cell", canonicalDeclKey(target.key)]), store ?? "");
      if (store !== undefined) {
        const of = target.ownerPath === file.path ? "" : ` of ${target.ownerPath}`;
        throw new EffectsRejectError(
          "KST_VALUE_HELD_IN_MODULE_STATE",
          `${record.localName}: reads module value '${target.localName}'${of}, and ${store}; a route's effects cannot follow a function held in module state`,
          {
            cell: target.localName,
            localName: record.localName,
            modulePath: file.path,
            diagnostic: {
              fault: "user",
              repair: {
                id: "keep-value-out-of-module-state",
                params: { cell: target.localName },
              },
            },
          },
        );
      }
      // Plain data of another module reads as data here, so what it is built from is read too.
      if (target.ownerPath === file.path || importKind(target) !== "plain") return;
      for (const reference of declarationReferences(target.declaration, { mode: "construction" })) {
        const next = resolveIn(target.ownerPath, reference.name);
        if (next !== undefined) refuseUnfollowable(next, seen);
      }
    };
    const chargeLoadedValues = (node: NormNode): void => {
      const isLoaded = loadedValues.has(node);
      for (const reference of declarationReferences(node, { mode: "construction" })) {
        const target = callTarget(reference.name);
        if (target === undefined) continue;
        refuseUnfollowable(target);
        if (isAnalyzedCallableDeclaration(target.declaration)) {
          if (!isLoaded) continue;
          const targetKey = canonicalDeclKey(target.key);
          callees.add(targetKey);
          exactCallees.add(targetKey);
          continue;
        }
        if (target.ownerPath !== file.path) {
          // Another module's value. A computed `const` is a row any read reaches; a function
          // value is reached by the calls and value uses the analysis records, or by any use
          // when this value is loaded. Plain data and `let` cells are the analysis' own.
          if (isConstRow(target) && (isLoaded || constKind(target) === "value")) {
            const targetKey = canonicalDeclKey(target.key);
            callees.add(targetKey);
            exactCallees.add(targetKey);
          }
          continue;
        }
        const value = inAnalysis(target.declaration);
        if (value?.kind !== "VarDecl") continue;
        const initializer = VarDecl.init(value);
        if (initializer === undefined) continue;
        if (FunctionLike.is(initializer)) {
          if (isLoaded) reach(target.localName, value);
        } else if (
          VarDecl.declKind(value) === "const" &&
          isFunctionRecordInitializer(initializer)
        ) {
          // A function record is its functions' definition: a body that reads it may call any.
          reach(target.localName, value);
          // Loaded, it is held where its identifier fields may be called too.
          if (isLoaded && !loadedValues.has(value)) {
            loadedValues.add(value);
            chargeLoadedValues(value);
          }
        } else if ((isLoaded || isOpaque(value)) && !loadedValues.has(value)) {
          loadedValues.add(value);
          for (const local of usedImportLocals(file, value)) used.add(local);
          chargeLoadedValues(value);
        } else if (!readValues.has(value)) {
          readValues.add(value);
          chargeLoadedValues(value);
        }
      }
    };
    // Another module holds this value: everything its initializer names may run.
    if (isValueRow) loadedValues.add(declaration);
    for (const [owner, ownerNode] of reachedValues) {
      chargeLoadedValues(ownerNode);
      if (ownerNode !== declaration) refuseStoredArguments(ownerNode);
      for (const fact of facts.lexicalCalls) {
        if (fact.caller.kind !== "definition" || fact.caller.localName !== owner) continue;
        const target = callTarget(fact.calleeLocalName);
        if (target === undefined) continue;
        if (!isAnalyzedCallableDeclaration(target.declaration)) {
          if (target.ownerPath === file.path) {
            const value = inAnalysis(target.declaration);
            if (value?.kind === "VarDecl") reach(target.localName, value);
            continue;
          }
          if (!isConstRow(target)) {
            throw new ProjectCallableAnalysisError(
              root,
              fact.calleeLocalName,
              `imported ${JSON.stringify(fact.calleeLocalName)} is used as a function, but ${target.ownerPath} declares no function or computed value by that name`,
            );
          }
        }
        const targetKey = canonicalDeclKey(target.key);
        // A function used as a value (passed, returned, held) may be called by whoever holds it:
        // its row is reached, with no exact call of it here.
        if (fact.mode !== "direct-call") {
          callees.add(targetKey);
          continue;
        }
        callees.add(targetKey);
        exactCallees.add(targetKey);
      }
    }
    directByKey.set(
      key,
      reachedSignatures.length === 1
        ? signature
        : unionSignatures(record.localName, reachedSignatures),
    );
    usedByKey.set(key, new Set([...used].sort(compareText)));
    const ordered = Object.freeze([...callees].sort(compareText));
    calleesByKey.set(key, new Set(ordered));
    exactCalleesByKey.set(key, new Set([...exactCallees].sort(compareText)));
    return ordered;
  };

  // A retained closure holds while what its refusals read of the project's stores, and each
  // collection it looked up, reads the same.
  const reused = new Map<string, ProjectCallableClosure>();
  const closureRoots = (input.closureRoots ?? input.roots).filter((root) => {
    const previous = input.previous?.(root, readKey);
    if (
      previous === undefined ||
      !(previous.moduleStateReads ?? []).every(([read, value]) => storeReadNow(read) === value) ||
      !(previous.collectionReads ?? []).every(([name, text]) => collectionReadNow(name) === text)
    ) {
      return true;
    }
    reused.set(rootKey(root), previous);
    return false;
  });
  for (const root of closureRoots) {
    const pending = [rootKey(root)];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const key = pending.shift()!;
      if (visited.has(key)) continue;
      visited.add(key);
      for (const callee of analyzeDeclaration(key, root)) {
        if (!visited.has(callee)) pending.push(callee);
      }
      pending.sort(compareText);
    }
  }

  const closures: ProjectCallableClosure[] = [];
  for (const root of [...closureRoots].sort((left, right) =>
    compareText(rootKey(left), rootKey(right)),
  )) {
    const rootRecord = index.decls.get(root);
    const rootSignature = directByKey.get(rootKey(root));
    if (
      rootRecord === undefined ||
      rootRecord.declaration.id === undefined ||
      rootSignature === undefined
    ) {
      throw new ProjectCallableAnalysisError(
        root,
        root.localName,
        `root ${JSON.stringify(root.modulePath)}#${JSON.stringify(root.localName)} is not an analyzed callable`,
      );
    }

    const visited = new Set<string>();
    const pending = [rootKey(root)];
    const ordered: string[] = [];
    while (pending.length > 0) {
      const key = pending.shift()!;
      if (visited.has(key)) continue;
      visited.add(key);
      ordered.push(key);
      for (const callee of calleesByKey.get(key) ?? []) {
        if (!visited.has(callee)) pending.push(callee);
      }
      pending.sort(compareText);
    }

    const reachedDeclarations: ReachedProjectCallable[] = [];
    const reachedDeclarationKeys = new Set<string>();
    const signatures: Signature[] = [];
    const direct = new Set<string>();
    const transitive = new Set<string>();
    const capabilities = new Map<string, CapabilityImport>();
    const tables = new Map<string, TableImport>();
    const operators = new Map<string, DrizzleOperatorImport>();
    const projectCallEffects = new Map<string, EffectEdge>();
    for (const key of ordered) {
      const record = recordsByKey.get(key);
      const signature = directByKey.get(key);
      if (record === undefined || record.declaration.id === undefined || signature === undefined) {
        throw new ProjectCallableAnalysisError(
          root,
          root.localName,
          `reached callable ${JSON.stringify(key)} is absent`,
        );
      }
      signatures.push(signature);
      reachedDeclarationKeys.add(key);
      reachedDeclarations.push(
        Object.freeze({
          modulePath: record.ownerPath,
          localName: record.localName,
          declarationId: record.declaration.id,
          runtimeIdentity: record.runtimeIdentity,
        }),
      );
      const target = key === rootKey(root) ? direct : transitive;
      mergeRenderedEffects(target, signature.effects);
      for (const callee of exactCalleesByKey.get(key) ?? []) {
        const calleeRecord = recordsByKey.get(callee);
        if (calleeRecord !== undefined) {
          const rendered = callEffect(calleeRecord.runtimeIdentity);
          target.add(rendered);
          projectCallEffects.set(
            rendered,
            Object.freeze({
              kind: "calls",
              subject: calleeRecord.runtimeIdentity,
              tier: "exact",
            }),
          );
        }
      }

      const file = fileByPath.get(record.ownerPath)!;
      const used = usedByKey.get(key) ?? new Set<string>();
      const usedOnly = <T extends { readonly local: string }>(
        values: readonly T[] | undefined,
      ): readonly T[] => (values ?? []).filter((value) => used.has(value.local));
      appendUnique(
        capabilities,
        usedOnly(file.authority.capabilityImports),
        (value) => value.local,
        (left, right) =>
          left.namespaceExport === right.namespaceExport &&
          left.path.length === right.path.length &&
          left.path.every((part, index) => part === right.path[index]),
        root,
        record.localName,
      );
      appendUnique(
        tables,
        usedOnly(file.authority.tableImports),
        (value) => `${value.local}\u0000${value.exported ?? ""}`,
        (left, right) => left.entity === right.entity && left.exported === right.exported,
        root,
        record.localName,
      );
      appendUnique(
        operators,
        usedOnly(file.authority.drizzleOperatorImports),
        (value) => value.local,
        (left, right) => left.operator === right.operator,
        root,
        record.localName,
      );
    }
    for (const ownerKey of ordered) {
      for (const key of opaqueDependenciesByKey.get(ownerKey) ?? []) {
        if (reachedDeclarationKeys.has(key)) continue;
        const record = recordsByKey.get(key);
        if (record === undefined || record.declaration.id === undefined) {
          throw new ProjectCallableAnalysisError(
            root,
            root.localName,
            `evaluated-export dependency ${JSON.stringify(key)} is absent`,
          );
        }
        reachedDeclarationKeys.add(key);
        reachedDeclarations.push(
          Object.freeze({
            modulePath: record.ownerPath,
            localName: record.localName,
            declarationId: record.declaration.id,
            runtimeIdentity: record.runtimeIdentity,
          }),
        );
      }
    }
    // The callable version covers every declaration the callable reaches, so
    // follow value reads too: consts, lets and arrow helpers, across imports, transitively.
    // A Router query is read only for its key (KST_ROUTER_QUERY_SOURCE_INVALID), which its own declaration id covers: it
    // is reached, and its source function is not.
    const pendingReads = [...reachedDeclarationKeys];
    while (pendingReads.length > 0) {
      const reader = recordsByKey.get(pendingReads.shift()!)!;
      for (const reference of declarationReferences(reader.declaration, { mode: "construction" })) {
        const resolution = resolveBinding(
          { modulePath: reader.ownerPath, declIndex: index },
          reference.name,
        );
        const record =
          resolution.status === "bound" && isDeclTarget(resolution.target)
            ? index.decls.get(resolution.target)
            : undefined;
        if (record === undefined) continue;
        const key = canonicalDeclKey(record.key);
        if (reachedDeclarationKeys.has(key)) continue;
        if (record.declaration.id === undefined) {
          throw new ProjectCallableAnalysisError(
            root,
            root.localName,
            `read declaration ${JSON.stringify(key)} is absent`,
          );
        }
        reachedDeclarationKeys.add(key);
        if (!(QUERY_DECL_KINDS as readonly string[]).includes(record.declaration.kind))
          pendingReads.push(key);
        reachedDeclarations.push(
          Object.freeze({
            modulePath: record.ownerPath,
            localName: record.localName,
            declarationId: record.declaration.id,
            runtimeIdentity: record.runtimeIdentity,
          }),
        );
      }
    }

    const unioned =
      signatures.length === 1
        ? Object.freeze({ ...signatures[0]!, name: root.localName })
        : unionSignatures(root.localName, signatures);
    const envelopeEffects = new Map(
      unioned.effects.map((effect) => [renderEffect(effect), effect] as const),
    );
    for (const [rendered, effect] of projectCallEffects) envelopeEffects.set(rendered, effect);
    const envelope = Object.freeze({
      ...unioned,
      effects: Object.freeze(
        [...envelopeEffects]
          .sort(([left], [right]) => compareText(left, right))
          .map(([, effect]) => effect),
      ),
    });

    const storeReads = new Map<string, string>();
    for (const key of ordered) {
      for (const [read, value] of storeReadsByKey.get(key) ?? []) storeReads.set(read, value);
    }
    const collectionNames = new Set<string>();
    for (const key of ordered) {
      for (const name of collectionReadsByKey.get(key) ?? []) collectionNames.add(name);
    }
    closures.push(
      Object.freeze({
        root: Object.freeze({ ...root }),
        declarationId: rootRecord.declaration.id,
        runtimeIdentity: rootRecord.runtimeIdentity,
        effects: Object.freeze({
          direct: Object.freeze([...direct].sort(compareText)),
          transitive: Object.freeze([...transitive].sort(compareText)),
        }),
        envelope,
        reachedDeclarations: Object.freeze(reachedDeclarations),
        capabilityImports: Object.freeze(
          [...capabilities.values()].sort((a, b) => compareText(a.local, b.local)),
        ),
        tableImports: Object.freeze(
          [...tables.values()].sort((a, b) => compareText(a.local, b.local)),
        ),
        drizzleOperatorImports: Object.freeze(
          [...operators.values()].sort((a, b) => compareText(a.local, b.local)),
        ),
        ...(storeReads.size === 0
          ? {}
          : {
              moduleStateReads: Object.freeze(
                [...storeReads]
                  .sort(([left], [right]) => compareText(left, right))
                  .map((entry) => Object.freeze(entry)),
              ),
            }),
        ...(collectionNames.size === 0
          ? {}
          : {
              collectionReads: Object.freeze(
                [...collectionNames]
                  .sort(compareText)
                  .map((name) => Object.freeze([name, collectionReadNow(name)] as const)),
              ),
            }),
      }),
    );
  }
  if (input.analyzed !== undefined) {
    for (const closure of closures) input.analyzed(closure, readKey(closure));
  }
  for (const closure of reused.values()) closures.push(closure);
  closures.sort((left, right) => compareText(rootKey(left.root), rootKey(right.root)));

  // Only the stores this analysis read: an analysis without a frame derives the same output.
  return Object.freeze({
    closures: Object.freeze(closures),
    ...(combined === undefined ? {} : { stores: combined, storeSummaries: combined.summaries }),
  });
}
