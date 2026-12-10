/**
 * The semantic-invalidation rule set.
 *
 * One implementation serves two owners. The application preparer (`project-revision-preparer.ts`)
 * runs the redrive loop and scheduler below over its `ColdFactSnapshot` state; a program
 * runs them over a `SemanticInvalidationBasisV1`, a plain retained object over authored NF.
 * Re-deriving a module is caller-owned (`renormalize`), so each caller keeps its normalization
 * options. There is no second scheduler.
 *
 * Exports below the "Service-internal rules" heading are the extracted preparer rules; only the
 * service itself uses them.
 */
import { hashCanonicalId } from "@karst/crypto";
import {
  canonicalBytewiseCompare,
  exportedValueNamesV1,
  nativeFactsViewV1,
  nativeTargetKeyV1,
  selectReclassificationV1,
  type DeferredProjectImportResolutionV1,
  type ImportBinding,
  type NativeFactsViewV1,
  type NormFile,
  type NormProject,
  type OutsideImportResolutionV1,
  type OutsideImportV1,
} from "@karst/nf-transform";
import { outsideImportsOfV1 } from "@karst/nf-transform/project";
import {
  DEFAULT_EXPORT_NAME,
  declarationLocalNames,
  defaultExportLocalNameV1,
  deriveImportManifestV1,
  exactImportSpecifier,
  forEachChild,
  importTargetOf,
  isImportStatement,
  mayReturnSolidPrimitiveV1,
  moduleStatements,
  plainRelativeSpecifier,
  resolveProjectSpecifier,
  routeImportBindingV1,
  type NormNode,
  type ProjectPathLookup,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  ComponentDecl,
  DynamicImport,
  ExprStmt,
  FuncDecl,
  Ident,
  ImportDecl,
  ImportType,
  InterfaceDecl,
  Module,
  NamespaceImportDecl,
  SideEffectImport,
  TypeAliasDecl,
  VarDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";

import type { InterpretedFactsPortV1, InterpretedSelectionV1 } from "./interpreted-successor.js";
import { encodeProjectAnalysisValueV1 } from "./project-analysis-snapshot.js";
import {
  normalizeBoundedProjectSourcesForDerive,
  type NormalizeForDeriveOptions,
} from "./project-derive.js";
import {
  bindResolutionIndexV1,
  constructResolutionQueryV1,
  incomingResolutionEdges,
  queriesForCandidate,
  queriesForSource,
  resolutionIndexMatchesAuthority,
  resolutionQueryKey,
  resolutionTargetIdentityV1,
  sameResolutionQuery,
  updateResolutionIndexV1,
  type ResolutionEdgeV1,
  type ResolutionIndexStateV1,
  type ResolutionQueryV1,
  type ResolutionWorkObserver,
} from "./project-resolution-index.js";
import {
  findSortedPath,
  persistentMap,
  persistentSortedArray,
  resolutionRowsAtPathV1,
} from "./project-sorted-path-internal.js";

export type { ResolutionWork, ResolutionWorkObserver } from "./project-resolution-index.js";
/** The interpreted successor a program runs over its basis. */
export {
  interpretedResolutionOfPortV1,
  interpretedSuccessorV1,
  type InterpretedFactsPortV1,
  type InterpretedModuleContextV1,
  type InterpretedModuleRowsV1,
  type InterpretedPreparationReportV1,
  type InterpretedProjectionOwnershipV1,
  type InterpretedProjectionProducerV1,
  type InterpretedSelectionV1,
  type InterpretedSuccessorBasisV1,
  type InterpretedSuccessorResultV1,
} from "./interpreted-successor.js";

// ---------------------------------------------------------------------------------------------
// Public seam
// ---------------------------------------------------------------------------------------------

export type InvalidationReasonV1 =
  | Readonly<{ kind: "source-content"; owner: string }>
  | Readonly<{ kind: "asset-content"; owner: string }>
  | Readonly<{
      kind: "semantic-reference";
      owner: string;
      source: string;
    }>
  | Readonly<{ kind: "resolution-change"; owner: string }>
  | Readonly<{
      kind: "dependency";
      owner: string;
      dependency: string;
      dependencyKind: ResolutionEdgeV1["kind"];
    }>;

export interface InvalidationWorkItemV1 {
  readonly owner: string;
  readonly reasons: readonly InvalidationReasonV1[];
}

/**
 * The authority a basis's resolution index is bound to. `basisId` fills the index's snapshot id;
 * a program caller derives it in its own hash domain, so it never equals an application snapshot id.
 * A successor keeps its predecessor's `importResolution`.
 */
export interface SemanticBasisAuthorityV1 {
  readonly basisId: string;
  readonly derivationContextId: string;
  readonly importResolution: string;
}

/** One module of a basis, in the shape `nativeFactsViewV1` and the rules read. */
export interface SemanticBasisFileV1 {
  readonly path: string;
  readonly module: { readonly nf: NormNode };
  readonly imports: readonly ImportBinding[];
  /** The caller-issued normalized file. */
  readonly file: NormFile;
}

/**
 * Retained semantic-invalidation state over authored NF: the files (path order) and, held privately, the resolution index and per-module public contract ids. Only
 * `bindSemanticInvalidationBasisV1` and `semanticInvalidationSuccessorV1` issue bases. Incremental
 * native facts require unchanged modules to keep their `NormNode` objects across bases.
 */
export interface SemanticInvalidationBasisV1 {
  readonly authority: SemanticBasisAuthorityV1;
  readonly files: readonly SemanticBasisFileV1[];
}

/** The current successor during a redrive: what `renormalize` normalizes against. */
export interface SemanticSuccessorViewV1 {
  /** The complete prospective path set. */
  readonly knownPaths: ProjectPathLookup;
  /** A module's current NF: re-derived earlier in this successor, else the predecessor's. */
  file(path: string): NormFile | undefined;
}

/** A coded refusal the redrive found (KST_UNRESOLVED_IMPORT: an import the change made ambiguous). */
export class SemanticInvalidationRefusalV1 extends Error {
  constructor(readonly diagnostic: SemanticRedriveDiagnosticV1) {
    super(diagnostic.message);
    this.name = "SemanticInvalidationRefusalV1";
  }
}

export interface SemanticRedriveDiagnosticV1 {
  readonly code: string;
  readonly fault: "user";
  readonly message: string;
  readonly repair: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>;
}

interface BasisStateV1 {
  readonly index: ResolutionIndexStateV1;
  /** Public contract id per module path. */
  readonly contracts: ReadonlyMap<string, string>;
}

const BASIS_STATE = new WeakMap<SemanticInvalidationBasisV1, BasisStateV1>();
const BASIS_FILES = new WeakMap<NormFile, SemanticBasisFileV1>();

function basisFileOf(file: NormFile): SemanticBasisFileV1 {
  let entry = BASIS_FILES.get(file);
  if (entry === undefined) {
    entry = Object.freeze({
      path: file.path,
      module: Object.freeze({ nf: file.nf }),
      imports: file.imports,
      file,
    });
    BASIS_FILES.set(file, entry);
  }
  return entry;
}

function basisStateOf(basis: SemanticInvalidationBasisV1): BasisStateV1 {
  const state = BASIS_STATE.get(basis);
  if (state === undefined)
    throw new TypeError("semantic invalidation basis was not issued by this module");
  if (!resolutionIndexMatchesAuthority(state.index, indexAuthority(basis.authority))) {
    throw new TypeError("semantic invalidation basis index does not match its authority");
  }
  return state;
}

function indexAuthority(authority: SemanticBasisAuthorityV1) {
  return {
    snapshotId: authority.basisId,
    derivationContextId: authority.derivationContextId,
    importResolution: authority.importResolution,
  };
}

function issueBasis(
  authority: SemanticBasisAuthorityV1,
  files: readonly SemanticBasisFileV1[],
  state: BasisStateV1,
): SemanticInvalidationBasisV1 {
  const basis = Object.freeze({ authority: Object.freeze({ ...authority }), files });
  BASIS_STATE.set(basis, state);
  return basis;
}

/** Cold: bind every module's resolution queries, the index and the public contract ids. */
export function bindSemanticInvalidationBasisV1(input: {
  readonly authority: SemanticBasisAuthorityV1;
  /** Authored NF of every module (any order; paths unique). */
  readonly files: readonly NormFile[];
  readonly observe?: ResolutionWorkObserver;
}): SemanticInvalidationBasisV1 {
  const observe = input.observe ?? (() => {});
  const files = Object.freeze(
    [...input.files]
      .sort((left, right) => canonicalBytewiseCompare(left.path, right.path))
      .map(basisFileOf),
  );
  for (let index = 1; index < files.length; index += 1) {
    if (files[index - 1]!.path === files[index]!.path) {
      throw new TypeError(
        `semantic invalidation basis names ${JSON.stringify(files[index]!.path)} twice`,
      );
    }
  }
  const project = { files };
  const paths = new Set(files.map((file) => file.path));
  const contracts = resolutionTargetIdentities(
    files.map((file) => ({ path: file.path, kind: "module" as const })),
    project,
    observe,
  );
  const queries = resolutions(project, contracts, (path) => paths.has(path), observe);
  const index = bindResolutionIndexV1({ ...indexAuthority(input.authority), queries }, observe);
  return issueBasis(input.authority, files, { index, contracts });
}

/**
 * Warm: apply the changed modules, re-derive exactly the modules the change reaches (through
 * `renormalize`), update the resolution index and schedule. The rules are the application preparer's
 * (`redriveSemanticSuccessorV1`, `scheduleSemanticInvalidationV1`).
 */
export async function semanticInvalidationSuccessorV1(
  before: SemanticInvalidationBasisV1,
  input: {
    readonly authority: SemanticBasisAuthorityV1;
    /** Changed modules' new NF (covered fills pass trusted NF); null = removed. */
    readonly changed: ReadonlyMap<string, NormFile | null>;
    /**
     * Re-normalize unchanged modules the redrive must re-derive: importers whose import target,
     * re-export routing or imported public contract changed, data reclassification, twin
     * ambiguity. Returns each
     * existing requested path's new NF; a refusal throws.
     */
    readonly renormalize: (
      paths: readonly string[],
      view: SemanticSuccessorViewV1,
    ) => Promise<ReadonlyMap<string, NormFile>>;
    readonly changedAssetPaths?: readonly string[];
    readonly observe?: ResolutionWorkObserver;
    readonly signal?: AbortSignal;
  },
): Promise<{
  readonly basis: SemanticInvalidationBasisV1;
  readonly affected: readonly InvalidationWorkItemV1[];
  /** Paths `renormalize` was asked for, sorted. */
  readonly redriven: readonly string[];
}> {
  if (input.authority.importResolution !== before.authority.importResolution)
    throw new TypeError("a semantic basis successor changes import resolution");
  const state = basisStateOf(before);
  const observe = input.observe ?? (() => {});
  const beforeFile = (path: string) => findSortedPath(before.files, path);
  const contractBefore = (path: string): string | null =>
    beforeFile(path) === undefined ? null : (state.contracts.get(path) ?? null);
  const sourcePathAfter = (path: string): boolean => {
    const changed = input.changed.get(path);
    return changed === undefined ? beforeFile(path) !== undefined : changed !== null;
  };
  const supplied = new Map<string, SemanticBasisFileV1>();
  for (const [path, file] of input.changed) {
    if (file === null) continue;
    if (file.path !== path)
      throw new TypeError(`changed module ${JSON.stringify(path)} names another path`);
    supplied.set(path, basisFileOf(file));
  }
  const parsed = new Map<string, SemanticBasisFileV1>();
  const parsedContracts = new Map<string, string>();
  const parsedContract = (path: string): string | null => {
    const file = parsed.get(path);
    if (file === undefined) return null;
    let id = parsedContracts.get(path);
    if (id === undefined) {
      id = publicContractIdForModuleV1(path, "module", file.module.nf, observe, input.signal);
      parsedContracts.set(path, id);
    }
    return id;
  };
  const view: SemanticSuccessorViewV1 = Object.freeze({
    knownPaths: Object.freeze({ has: sourcePathAfter }),
    file: (path: string) =>
      !sourcePathAfter(path) ? undefined : (parsed.get(path) ?? beforeFile(path))?.file,
  });
  const requested = new Set<string>();
  const ownerNf = (path: string) => (parsed.get(path) ?? beforeFile(path))?.module.nf;
  const outcome = await redriveSemanticSuccessorV1({
    index: state.index,
    changed: [...input.changed.keys()],
    removed: (path) => input.changed.get(path) === null,
    sourcePathAfter,
    existsAfter: (path) => {
      const exists = sourcePathAfter(path);
      if (!input.changed.has(path)) observe("candidateDomainReads");
      return exists;
    },
    existsBefore: (path) => beforeFile(path) !== undefined,
    fileBefore: beforeFile,
    contractBefore,
    parsedFile: (path) => parsed.get(path),
    parsedContract,
    exportNamesAfter: (path) => {
      const nf = ownerNf(path);
      return sortedUniqueNames([
        ...exportNamesFor(nf),
        ...(nf === undefined
          ? []
          : semanticDeclarationFactsV1(nf).flatMap((row) => (row.exported ? [row.name] : []))),
      ]);
    },
    currentExportNames: (path) => {
      if (!sourcePathAfter(path)) return Object.freeze([]);
      const nf = ownerNf(path);
      // `exportNamesFor` already reads exported type declarations.
      return exportNamesFor(nf);
    },
    async parse(paths) {
      const files: SemanticBasisFileV1[] = [];
      const others: string[] = [];
      for (const path of paths) {
        const first = supplied.get(path);
        if (first !== undefined) {
          supplied.delete(path);
          files.push(first);
        } else if (sourcePathAfter(path)) others.push(path);
      }
      if (others.length > 0) {
        for (const path of others) requested.add(path);
        const normalized = await input.renormalize(Object.freeze(others), view);
        for (const path of others) {
          const file = normalized.get(path);
          if (file === undefined || file.path !== path) {
            throw new TypeError(`renormalize supplied no module for ${JSON.stringify(path)}`);
          }
          files.push(basisFileOf(file));
        }
      }
      if (input.signal?.aborted) throw new DOMException("preparation cancelled", "AbortError");
      if (files.length === 0) return undefined;
      files.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
      const ownerPaths = Object.freeze(files.map((file) => file.path));
      return Object.freeze({
        files: Object.freeze(files),
        inputPaths: new Set(ownerPaths),
        ownerPaths,
      });
    },
    absorb(batch) {
      for (const file of batch?.files ?? []) {
        parsed.set(file.path, file);
        parsedContracts.delete(file.path);
      }
    },
    refuse(diagnostic) {
      throw new SemanticInvalidationRefusalV1(diagnostic);
    },
    observe,
  });
  if (outcome.kind === "declined") {
    throw new TypeError(
      "semantic invalidation successor re-derived no module for its redriven paths",
    );
  }
  // One successor of the file roster: the last mutation of a path decides it.
  const fileMutations = new Map<string, SemanticBasisFileV1 | null>();
  const contractMutations = new Map<string, string | null>();
  for (const path of [...input.changed.keys()].sort(canonicalBytewiseCompare)) {
    if (input.changed.get(path) !== null) continue;
    fileMutations.set(path, null);
    contractMutations.set(path, null);
  }
  for (const path of outcome.redriven) {
    if (!outcome.rederived(path)) continue;
    const next = sourcePathAfter(path) ? parsed.get(path) : null;
    if (next === undefined)
      throw new TypeError(`re-derived module ${JSON.stringify(path)} has no NF`);
    fileMutations.set(path, next);
    contractMutations.set(path, next === null ? null : parsedContract(path));
  }
  const files = persistentSortedArray(
    before.files,
    [...fileMutations].map(([key, after]) => ({ key, after })),
    (file) => file.path,
  );
  const contracts = persistentMap(state.contracts, contractMutations);
  const index = Object.freeze({
    ...outcome.index,
    bound: Object.freeze({ ...outcome.index.bound, ...indexAuthority(input.authority) }),
  });
  const affected = scheduleSemanticInvalidationV1(
    [...input.changed.keys()],
    input.changedAssetPaths ?? [],
    outcome.scheduledResolutionOwners,
    state.index,
    index,
    nativeFactsViewV1({ files: before.files }),
    nativeFactsViewV1({ files }),
    observe,
  );
  return Object.freeze({
    basis: issueBasis(input.authority, files, { index, contracts }),
    affected,
    redriven: Object.freeze([...requested].sort(canonicalBytewiseCompare)),
  });
}

/**
 * Normalize `files` as derivation does, bounded: imports of modules outside `files` resolve and
 * spell against `fullProjectPaths` and are answered by `resolveOutsideImports`.
 */
export async function normalizeBoundedForDeriveV1(
  files: Parameters<typeof normalizeBoundedProjectSourcesForDerive>[0],
  options: NormalizeForDeriveOptions & {
    readonly resolveOutsideImports: NonNullable<
      Parameters<typeof normalizeBoundedProjectSourcesForDerive>[1]["resolveOutsideImports"]
    >;
    /** Every current module outside `files` (KST_SERVER_FUNCTION_INVALID placement is judged over the whole project). */
    readonly outsideModules: NonNullable<
      Parameters<typeof normalizeBoundedProjectSourcesForDerive>[1]["outsideModules"]
    >;
    readonly fullProjectPaths: ProjectPathLookup;
  },
): Promise<NormProject> {
  return normalizeBoundedProjectSourcesForDerive(files, options);
}

/** Names `module` re-exports with `export { name } from`: an import of one routes onward. */
function reExportedNames(module: NormNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const node of moduleStatements(module)) {
    if (node.exported !== true || !ImportDecl.is(node)) continue;
    for (let index = 0; index < ImportDecl.bindingCount(node); index += 1)
      names.add(ImportDecl.bindingImported(node, index));
  }
  return names;
}

/** The exported declaration of `name` in `module` (the default export for `"default"`). */
export function exportDeclarationOfV1(module: NormNode, name: string): NormNode | undefined {
  if (reExportedNames(module).has(name)) return undefined;
  return moduleStatements(module).find(
    (node) =>
      !isImportStatement(node) &&
      (name === "default"
        ? node.defaultExport === true
        : node.exported === true &&
          (declarationLocalNames(node).includes(name) || typeDeclarationName(node) === name)),
  );
}

const NO_PATHS: ProjectPathLookup = Object.freeze({ has: () => false });
const IMPORT_TARGETS = new WeakMap<NormFile, readonly string[]>();

/** Every project module `file` imports (statements, re-exports, `import()` and import types). */
export function importTargetsOf(file: NormFile, knownPaths: ProjectPathLookup): readonly string[] {
  let targets = IMPORT_TARGETS.get(file);
  if (targets === undefined) {
    targets = Object.freeze([
      ...new Set(
        outsideImportsOfV1(file.path, file.nf, NO_PATHS, knownPaths).map((row) => row.target),
      ),
    ]);
    IMPORT_TARGETS.set(file, targets);
  }
  return targets;
}

/**
 * The outside-import answer of one bounded normalization: rows for the declarations the batch
 * imports from modules outside it, and every module those imports read through, once each.
 */
export function boundedOutsideImportsResolverV1(
  fileAt: (path: string) => NormFile | undefined,
  batch: ReadonlySet<string>,
  knownPaths: ProjectPathLookup,
): (path: string, imports: readonly OutsideImportV1[]) => OutsideImportResolutionV1 {
  const supportVisited = new Set<string>();
  const moduleAt = (target: string): NormNode | undefined =>
    batch.has(target) ? undefined : fileAt(target)?.nf;
  return (path, imports) => {
    const rows = new Map<string, DeferredProjectImportResolutionV1>();
    for (const { target: imported, imported: name } of imports) {
      const declaring = name === null ? imported : routeImportBindingV1(imported, name, moduleAt);
      if (declaring === null || batch.has(declaring) || rows.has(`${declaring}\0${name ?? ""}`))
        continue;
      const target = fileAt(declaring);
      if (target === undefined) continue;
      const declaration = name === null ? null : exportDeclarationOfV1(target.nf, name);
      if (declaration === undefined) continue;
      const locals =
        declaration === null
          ? []
          : TypeAliasDecl.is(declaration) || InterfaceDecl.is(declaration)
            ? [typeDeclarationName(declaration)].flatMap((local) =>
                local === undefined ? [] : [local],
              )
            : declarationLocalNames(declaration);
      const targetLocalName =
        name === "default"
          ? locals.length === 1
            ? locals[0]
            : undefined
          : locals.find((local) => local === name);
      if (declaration !== null && targetLocalName === undefined) continue;
      rows.set(
        `${declaring}\0${name ?? ""}`,
        Object.freeze({
          path,
          imported: name,
          target,
          targetLocalName: declaration === null ? null : targetLocalName!,
          declaration,
        }),
      );
    }
    // The imported modules and everything they import, each supplied once per derivation. A batch
    // module's own imports are asked for when it is normalized, so the walk stops there.
    const support: NormFile[] = [];
    const pending = imports.map((row) => row.target);
    while (pending.length > 0) {
      const targetPath = pending.shift()!;
      if (supportVisited.has(targetPath) || batch.has(targetPath)) continue;
      supportVisited.add(targetPath);
      const target = fileAt(targetPath);
      if (target === undefined) continue;
      support.push(target);
      pending.push(...importTargetsOf(target, knownPaths));
    }
    return Object.freeze({
      rows: Object.freeze([...rows.values()]),
      support: Object.freeze(support),
    });
  };
}

/**
 * The interpreted successor's facts port over a basis: module NF and carried import
 * rows by path, and importers from the basis's reverse resolution edges. The
 * source owner supplies its execution selection and the key of the configuration it reads.
 */
export function interpretedFactsPortOfBasisV1(
  basis: SemanticInvalidationBasisV1,
  options: {
    readonly configurationKey: string;
    readonly selection: (path: string, module: NormNode) => InterpretedSelectionV1;
  },
): InterpretedFactsPortV1 {
  const state = basisStateOf(basis);
  const fileAt = (path: string) => findSortedPath(basis.files, path);
  return Object.freeze({
    configurationKey: options.configurationKey,
    paths: () => basis.files.map((file) => file.path),
    module: (path: string) => fileAt(path)?.module.nf,
    imports: (path: string) => fileAt(path)?.imports,
    importers: (path: string) =>
      Object.freeze(
        [
          ...new Set(
            incomingResolutionEdges(state.index, path, () => {}).flatMap((edge) =>
              edge.kind === "module" ? [edge.from] : [],
            ),
          ),
        ].sort(canonicalBytewiseCompare),
      ),
    selection: (path: string) => {
      const file = fileAt(path);
      if (file === undefined) throw new Error(`interpreted selection: no module ${path}`);
      return options.selection(path, file.module.nf);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Service-internal rules (extracted from the application preparer)
// ---------------------------------------------------------------------------------------------

const UTF8 = new TextEncoder();

/** Domain-separated canonical digest of an analysis value. */
export function semanticFactDigestV1(domain: string, value: unknown): `b3:${string}` {
  const domainBytes = UTF8.encode(`${domain}\0`);
  const valueBytes = encodeProjectAnalysisValueV1(value);
  const bytes = new Uint8Array(domainBytes.byteLength + valueBytes.byteLength);
  bytes.set(domainBytes);
  bytes.set(valueBytes, domainBytes.byteLength);
  return hashCanonicalId("b3:", bytes) as `b3:${string}`;
}

type SemanticCallTargetV1 = Readonly<{
  readonly owner: string;
  readonly identity: string;
}>;

/**
 * Typed least-fixed-point scheduler. Cache presence is deliberately absent
 * from its input and therefore cannot decide semantic correctness.
 */
export function scheduleInvalidationV1(
  changedSourcePaths: readonly string[],
  changedAssetPaths: readonly string[],
  edges: readonly ResolutionEdgeV1[] | ReadonlyMap<string, readonly ResolutionEdgeV1[]>,
  extensions?: Readonly<{
    seeds?: readonly InvalidationReasonV1[];
    reverseEdges?: (dependency: string) => readonly ResolutionEdgeV1[];
    semanticTargetsBefore?: (owner: string) => readonly string[];
    semanticTargetsAfter?: (owner: string) => readonly string[];
    semanticCallTargetsBefore?: (owner: string) => readonly SemanticCallTargetV1[];
    semanticCallTargetsAfter?: (owner: string) => readonly SemanticCallTargetV1[];
  }>,
): readonly InvalidationWorkItemV1[] {
  const reverse = "get" in edges ? edges : reverseDependencies(edges);
  const reasons = new Map<string, InvalidationReasonV1[]>();
  const queue: string[] = [];
  const reverseQueued = new Set<string>();
  const reversePropagated = new Set<string>();
  const semanticChecked = new Set<string>();
  const add = (owner: string, reason: InvalidationReasonV1): void => {
    const current = reasons.get(owner);
    if (current === undefined) {
      reasons.set(owner, [reason]);
      queue.push(owner);
      if (reason.kind !== "semantic-reference") reverseQueued.add(owner);
      return;
    }
    const encoded = JSON.stringify(reason);
    if (!current.some((candidate) => JSON.stringify(candidate) === encoded)) {
      current.push(reason);
      if (reason.kind !== "semantic-reference" && !reverseQueued.has(owner)) {
        reverseQueued.add(owner);
        queue.push(owner);
      }
    }
  };
  for (const owner of [...new Set(changedSourcePaths)].sort(canonicalBytewiseCompare)) {
    add(owner, Object.freeze({ kind: "source-content", owner }));
  }
  for (const owner of [...new Set(changedAssetPaths)].sort(canonicalBytewiseCompare)) {
    add(owner, Object.freeze({ kind: "asset-content", owner }));
  }
  for (const reason of extensions?.seeds ?? []) add(reason.owner, reason);
  for (let index = 0; index < queue.length; index += 1) {
    const dependency = queue[index]!;
    const ownerReasons = reasons.get(dependency) ?? [];
    // A changed reference only addresses its old/new endpoint.  Do not walk
    // that endpoint's importers unless an independent change upgrades it to a
    // real dependency/resolution/source reason; the upgrade requeues it here.
    if (
      !reversePropagated.has(dependency) &&
      ownerReasons.some((reason) => reason.kind !== "semantic-reference")
    ) {
      reversePropagated.add(dependency);
      const seenEdges = new Set<string>();
      for (const edge of [
        ...(reverse.get(dependency) ?? []),
        ...(extensions?.reverseEdges?.(dependency) ?? []),
      ]) {
        const key = `${edge.from}\0${edge.to}\0${edge.kind}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        add(
          edge.from,
          Object.freeze({
            kind: "dependency",
            owner: edge.from,
            dependency,
            dependencyKind: edge.kind,
          }),
        );
      }
    }
    if (semanticChecked.has(dependency)) continue;
    semanticChecked.add(dependency);
    const beforeTargets = extensions?.semanticTargetsBefore?.(dependency) ?? [];
    const afterTargets = extensions?.semanticTargetsAfter?.(dependency) ?? [];
    const changedTargets = semanticTargetDelta(beforeTargets, afterTargets);
    const beforeCallTargets = extensions?.semanticCallTargetsBefore?.(dependency) ?? [];
    const afterCallTargets = extensions?.semanticCallTargetsAfter?.(dependency) ?? [];
    const changedCallTargets = semanticCallTargetDelta(beforeCallTargets, afterCallTargets);
    if (changedTargets.length === 0 && changedCallTargets.length === 0) continue;
    for (const owner of [...new Set([...changedTargets, ...changedCallTargets])].sort(
      canonicalBytewiseCompare,
    )) {
      add(owner, Object.freeze({ kind: "semantic-reference", owner, source: dependency }));
    }
  }
  return Object.freeze(
    [...reasons]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([owner, ownerReasons]) =>
        Object.freeze({
          owner,
          reasons: Object.freeze(
            [...ownerReasons].sort((left, right) =>
              canonicalBytewiseCompare(JSON.stringify(left), JSON.stringify(right)),
            ),
          ),
        }),
      ),
  );
}

export function reverseDependencies(edges: readonly ResolutionEdgeV1[]) {
  const result = new Map<string, ResolutionEdgeV1[]>();
  for (const edge of edges) {
    const rows = result.get(edge.to) ?? [];
    rows.push(edge);
    result.set(edge.to, rows);
  }
  return result;
}

/**
 * The modules `path`'s resolved native facts read (`view.reads`: every module a reference, call
 * or route of `path` resolves through or to) and its resolved import targets.
 */
export function semanticReferenceTargetsAtPath(
  view: NativeFactsViewV1,
  resolutions: readonly ResolutionQueryV1[],
  path: string,
): readonly string[] {
  // Side-effect imports bind nothing, but adding or removing one still changes whether its
  // target contributes project claims (notably CSS).
  const importedTargets = resolutionRowsAtPathV1(resolutions, path).flatMap((row) =>
    row.targetPath === null || row.targetPath === path ? [] : [row.targetPath],
  );
  return Object.freeze(
    [...new Set([...view.reads(path), ...importedTargets])].sort(canonicalBytewiseCompare),
  );
}

/** Call edges of `path` into other modules, by edge kind and target key (never by span). */
export function semanticCallTargetsAtPath(
  view: NativeFactsViewV1,
  path: string,
): readonly SemanticCallTargetV1[] {
  return Object.freeze(
    view.calls(path).flatMap((call) => {
      const target = call.edge?.target;
      return target?.kind === "decl" && target.key.modulePath !== path
        ? [
            Object.freeze({
              owner: target.key.modulePath,
              identity: `${call.edge!.kind}\0${nativeTargetKeyV1(target)}`,
            }),
          ]
        : [];
    }),
  );
}

function semanticCallTargetDelta(
  before: readonly SemanticCallTargetV1[],
  after: readonly SemanticCallTargetV1[],
): readonly string[] {
  const beforeByIdentity = new Map(before.map((target) => [target.identity, target.owner]));
  const afterByIdentity = new Map(after.map((target) => [target.identity, target.owner]));
  return Object.freeze(
    [
      ...new Set([
        ...before
          .filter((target) => !afterByIdentity.has(target.identity))
          .map((target) => target.owner),
        ...after
          .filter((target) => !beforeByIdentity.has(target.identity))
          .map((target) => target.owner),
      ]),
    ].sort(canonicalBytewiseCompare),
  );
}

function semanticTargetDelta(
  before: readonly string[],
  after: readonly string[],
): readonly string[] {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return Object.freeze(
    [
      ...new Set([
        ...before.filter((target) => !afterSet.has(target)),
        ...after.filter((target) => !beforeSet.has(target)),
      ]),
    ].sort(canonicalBytewiseCompare),
  );
}

/** Typed least fixed point over resolution and changed semantic references. */
export function scheduleSemanticInvalidationV1(
  changedSourcePaths: readonly string[],
  changedAssetPaths: readonly string[],
  resolutionChangedOwners: readonly string[],
  beforeResolutionIndex: ResolutionIndexStateV1,
  prospectiveResolutionIndex: ResolutionIndexStateV1,
  beforeView: NativeFactsViewV1,
  prospectiveView: NativeFactsViewV1,
  observe: ResolutionWorkObserver,
): readonly InvalidationWorkItemV1[] {
  return scheduleInvalidationV1(changedSourcePaths, changedAssetPaths, [], {
    seeds: Object.freeze(
      [...new Set(resolutionChangedOwners)]
        .sort(canonicalBytewiseCompare)
        .map((owner) => Object.freeze({ kind: "resolution-change" as const, owner })),
    ),
    reverseEdges: (dependency) =>
      Object.freeze([
        ...incomingResolutionEdges(beforeResolutionIndex, dependency, observe),
        ...incomingResolutionEdges(prospectiveResolutionIndex, dependency, observe),
      ]),
    semanticTargetsBefore: (owner) =>
      semanticReferenceTargetsAtPath(beforeView, beforeResolutionIndex.bound.queries, owner),
    semanticTargetsAfter: (owner) =>
      semanticReferenceTargetsAtPath(
        prospectiveView,
        prospectiveResolutionIndex.bound.queries,
        owner,
      ),
    semanticCallTargetsBefore: (owner) => semanticCallTargetsAtPath(beforeView, owner),
    semanticCallTargetsAfter: (owner) => semanticCallTargetsAtPath(prospectiveView, owner),
  });
}

export type ResolutionInputOperationV1 = Readonly<{
  readonly kind: "source-parsed" | "public-summary-normalized";
  readonly path: string;
}>;

let resolutionInputObserver: ((operation: ResolutionInputOperationV1) => void) | undefined;

/** Test/telemetry seam at the real parser and public-summary normalization completions. */
export async function observeResolutionInputOperationsV1<T>(
  observe: (operation: ResolutionInputOperationV1) => void,
  operation: () => Promise<T>,
): Promise<T> {
  if (resolutionInputObserver !== undefined) {
    throw new TypeError("resolution input observation cannot be nested");
  }
  resolutionInputObserver = observe;
  try {
    return await operation();
  } finally {
    resolutionInputObserver = undefined;
  }
}

export function completeResolutionInputOperation(
  operation: ResolutionInputOperationV1,
  observe: ResolutionWorkObserver,
): void {
  observe(operation.kind === "source-parsed" ? "resolutionParseUnits" : "resolutionNormalizeUnits");
  resolutionInputObserver?.(Object.freeze(operation));
}

export interface SemanticDeclarationFactV1 {
  readonly name: string;
  readonly kind: string;
  readonly exported: boolean;
  readonly publicSummaryId: `b3:${string}`;
}

/** A module file the resolution rules read: its path and NF. */
export interface SemanticModuleFileV1 {
  readonly path: string;
  readonly module: { readonly nf: NormNode };
}

export function exportNamesFor(module: NormNode | undefined): readonly string[] {
  if (module === undefined) return Object.freeze([]);
  const names: string[] = [];
  for (const statement of moduleStatements(module)) {
    if (statement.defaultExport === true) names.push("default");
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        names.push(ImportDecl.bindingLocal(statement, index));
      }
    } else if (NamespaceImportDecl.is(statement)) {
      names.push(NamespaceImportDecl.local(statement));
    } else {
      names.push(...declarationLocalNames(statement));
      const typeName = typeDeclarationName(statement);
      if (typeName !== undefined) names.push(typeName);
    }
  }
  return sortedUniqueNames(names);
}

export function sortedUniqueNames(names: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(names)].sort(canonicalBytewiseCompare));
}

/** A type declaration, a class or an enum: its name is also a type an exported signature can name. */
export function contributesToTypeContract(row: SemanticDeclarationFactV1): boolean {
  return (
    row.kind === "TypeAliasDecl" ||
    row.kind === "InterfaceDecl" ||
    row.kind === "ClassDecl" ||
    row.kind === "EnumDecl"
  );
}

/** The `Module` atoms a public contract reads: the `"use server"` directive and the references. */
function moduleContractAtomsV1(module: NormNode): readonly string[] {
  if (!Module.is(module)) return Object.freeze([]);
  const atoms: string[] = Module.serverDirective(module) ? ["use server"] : [];
  for (let index = 0; index < Module.referenceCount(module); index += 1) {
    atoms.push(`${Module.referenceKind(module, index)}:${Module.referenceTarget(module, index)}`);
  }
  return Object.freeze(atoms);
}

/**
 * A module's public contract id from its NF: its exported names, the public summaries of exported
 * and type declarations, and the module atoms.
 */
export function publicContractIdForModuleV1(
  path: string,
  kind: "module" | "stylesheet",
  module: NormNode | undefined,
  observe: ResolutionWorkObserver,
  signal?: AbortSignal,
): string {
  if (kind === "stylesheet") {
    return resolutionTargetIdentityV1(
      {
        path,
        kind: "stylesheet",
        exports: Object.freeze([]),
        publicSummaries: Object.freeze([]),
        moduleAtoms: Object.freeze([]),
      },
      observe,
    );
  }
  const declarations =
    module === undefined
      ? Object.freeze([])
      : semanticDeclarationFactsV1(module, () => {
          completeResolutionInputOperation({ kind: "public-summary-normalized", path }, observe);
        });
  const completeExports = sortedUniqueNames([
    ...exportedNames(module),
    ...declarations.flatMap((row) => (row.exported ? [row.name] : [])),
  ]);
  const exported = new Set(completeExports);
  if (signal?.aborted) throw new DOMException("preparation cancelled", "AbortError");
  return resolutionTargetIdentityV1(
    {
      path,
      kind: "module",
      exports: completeExports,
      publicSummaries: Object.freeze(
        declarations
          .filter(
            (row) => (row.exported && exported.has(row.name)) || contributesToTypeContract(row),
          )
          .map((row) =>
            Object.freeze({
              name: row.name,
              kind: row.kind,
              publicSummaryId: row.publicSummaryId,
            }),
          ),
      ),
      moduleAtoms: module === undefined ? Object.freeze([]) : moduleContractAtomsV1(module),
    },
    observe,
  );
}

export function resolutionTargetIdentities(
  files: readonly { readonly path: string; readonly kind: "module" | "stylesheet" }[],
  project: { readonly files: readonly SemanticModuleFileV1[] },
  observe: ResolutionWorkObserver,
  signal?: AbortSignal,
): ReadonlyMap<string, string> {
  const identities = new Map<string, string>();
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  for (const file of files) {
    identities.set(
      file.path,
      publicContractIdForModuleV1(file.path, file.kind, modules.get(file.path), observe, signal),
    );
    if (signal?.aborted) throw new DOMException("preparation cancelled", "AbortError");
  }
  return identities;
}

export interface ResolutionOwnerInputV1 {
  readonly sourcePath: string;
  readonly specifier: string;
  readonly imported: string | null;
  /** The local an import binds; null for a whole-module row and for a re-export, which binds none. */
  readonly local: string | null;
}

/** Unique query inputs in key order. */
function resolutionInputRowsV1(
  owner: string,
  each: (add: (specifier: string, imported: string | null, local: string | null) => void) => void,
): readonly ResolutionOwnerInputV1[] {
  const rows = new Map<string, ResolutionOwnerInputV1>();
  each((specifier, imported, local) => {
    const row = Object.freeze({ sourcePath: owner, specifier, imported, local });
    const key = resolutionQueryKey(row);
    if (!rows.has(key)) rows.set(key, row);
  });
  return Object.freeze(
    [...rows.values()].sort((left, right) =>
      canonicalBytewiseCompare(resolutionQueryKey(left), resolutionQueryKey(right)),
    ),
  );
}

/**
 * The resolution queries of one owner, read from its NF: import nodes, `ImportType` targets and
 * `Module` path references are keyed by their target (`exactImportSpecifier`), so no key depends on
 * which twins exist; a constant dynamic import (`constantImportSpecifierV1`) keeps its text.
 */
export function resolutionOwnerInputsV1(
  owner: string,
  file: { readonly module: { readonly nf: NormNode } } | undefined,
): readonly ResolutionOwnerInputV1[] {
  return resolutionInputRowsV1(owner, (add) => {
    if (file === undefined) return;
    const module = file.module.nf;
    if (Module.is(module)) {
      for (let index = 0; index < Module.referenceCount(module); index += 1) {
        if (Module.referenceKind(module, index) === "path") {
          add(plainRelativeSpecifier(owner, Module.referenceTarget(module, index)), null, null);
        }
      }
    }
    const spelled = (node: NormNode): string => exactImportSpecifier(importTargetOf(node)!, owner);
    for (const statement of moduleStatements(file.module.nf)) {
      if (!isImportStatement(statement)) continue;
      const specifier = spelled(statement);
      if (ImportDecl.is(statement)) {
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          add(
            specifier,
            ImportDecl.bindingImported(statement, index),
            statement.exported === true ? null : ImportDecl.bindingLocal(statement, index),
          );
        }
      } else if (NamespaceImportDecl.is(statement)) {
        add(specifier, "*", NamespaceImportDecl.local(statement));
      }
      add(specifier, null, null);
    }
    // `ImportType` is a semantic dependency anywhere in the tree; `import()` never sits below a type edge.
    const walk = (node: NormNode): void => {
      if (ImportType.is(node)) add(spelled(node), null, null);
      else if (DynamicImport.is(node)) {
        const specifier = constantImportSpecifierV1(module, node);
        if (specifier !== undefined) add(specifier, null, null);
      }
      forEachChild(node, walk);
    };
    walk(file.module.nf);
  });
}

function constructOwnerResolutionQueriesV1(
  owner: string,
  file: SemanticModuleFileV1,
  exists: (path: string) => boolean,
  exportNames: (path: string) => readonly string[],
  targetIdentity: (path: string) => string | null,
  observe: ResolutionWorkObserver,
  generatedModules: boolean,
): readonly ResolutionQueryV1[] {
  const rows: ResolutionQueryV1[] = [];
  for (const { sourcePath, specifier, imported, local } of resolutionOwnerInputsV1(owner, file)) {
    rows.push(
      constructResolutionQueryV1(
        {
          sourcePath,
          specifier,
          imported,
          local,
          exists,
          exportNames,
          targetIdentity,
          generatedModules,
        },
        observe,
      ),
    );
  }
  return Object.freeze(rows);
}

/**
 * Cold resolution queries of every module of `project`, in key order. `generatedModules`: the
 * admission configuration selects file pages, so the generated-module domain answers.
 */
export function resolutions(
  project: { readonly files: readonly SemanticModuleFileV1[] },
  identities: ReadonlyMap<string, string>,
  exists: (path: string) => boolean,
  observe: ResolutionWorkObserver,
  generatedModules = false,
): readonly ResolutionQueryV1[] {
  const rows: ResolutionQueryV1[] = [];
  for (const file of project.files) {
    rows.push(
      ...constructOwnerResolutionQueriesV1(
        file.path,
        file,
        exists,
        (path) => semanticProjectExportNames(project, path),
        (path) => identities.get(path) ?? null,
        observe,
        generatedModules,
      ),
    );
  }
  rows.sort((a, b) => canonicalBytewiseCompare(resolutionQueryKey(a), resolutionQueryKey(b)));
  return Object.freeze(rows);
}

const EXPORTED_VALUE_NAMES = new WeakMap<NormNode, ReadonlySet<string>>();

/**
 * Whether `module` declares and exports the value `name` (an export belongs to its module).
 * `default` is its default declaration.
 */
export function moduleExportsValueV1(module: NormNode | undefined, name: string): boolean {
  if (module === undefined) return false;
  if (name === DEFAULT_EXPORT_NAME) return defaultExportLocalNameV1(module) !== undefined;
  let names = EXPORTED_VALUE_NAMES.get(module);
  if (names === undefined)
    EXPORTED_VALUE_NAMES.set(module, (names = new Set(exportedValueNamesV1(module))));
  return names.has(name);
}

/** The value names `module` exports from its own declarations, sorted. */
export function exportedNames(module: NormNode | undefined): readonly string[] {
  return module === undefined ? Object.freeze([]) : sortedUniqueNames(exportedValueNamesV1(module));
}

function semanticProjectExportNames(
  project: { readonly files: readonly SemanticModuleFileV1[] },
  path: string,
): readonly string[] {
  const file = project.files.find((candidate) => candidate.path === path);
  return sortedUniqueNames([
    ...exportNamesFor(file?.module.nf),
    ...(file === undefined
      ? []
      : moduleStatements(file.module.nf).flatMap((node) => {
          if (node.exported !== true) return [];
          if (node.kind === "TypeAliasDecl" || node.kind === "InterfaceDecl") {
            const name = typeDeclarationName(node);
            return name === undefined ? [] : [name];
          }
          return declarationLocalNames(node);
        })),
  ]);
}

/** The name of a type alias or interface declaration; undefined for any other node. */
export function typeDeclarationName(node: NormNode): string | undefined {
  return TypeAliasDecl.is(node)
    ? TypeAliasDecl.name(node)
    : InterfaceDecl.is(node)
      ? InterfaceDecl.name(node)
      : undefined;
}

/** FuncDecl's stored atom list `[name, "server"?, flavor?]`, read through its fields. */
function funcDeclHeaderAtoms(node: SplitNodeOf<"FuncDecl">): readonly string[] {
  const flavor = FuncDecl.flavor(node);
  return [
    FuncDecl.name(node),
    ...(FuncDecl.serverTier(node) ? ["server"] : []),
    ...(flavor === undefined ? [] : [flavor]),
  ];
}

const SEMANTIC_DECLARATION_FACTS = new WeakMap<NormNode, readonly SemanticDeclarationFactV1[]>();

/**
 * The declaration rows of a module, from its NF: one per name a top-level declaration binds, and
 * one per binding of an `export { name } from` re-export. `kind` is the NF kind. A public summary
 * is what an importer's derivation reads of the declaration. For a `FuncDecl` or `ComponentDecl`
 * it is the header, the node without its body: no importer derivation reads a body (the type
 * checker does, and its scope is the invalidation schedule, not the contract), except signal
 * detection through a function that may return a Solid primitive, whose summary keeps the body
 * (`callableSummary`). An exported variable's public summary is its node id and the node ids of the
 * module's private declarations it names, through private variables: an importer's value
 * resolution follows `export const KEY = base` to `base`'s initializer. A variable initialized
 * with a function that may return a Solid primitive also follows private functions and holds the
 * module's import statements, as such a function does. Any other declaration's is its node id.
 */
export function semanticDeclarationFactsV1(
  module: NormNode,
  completed?: () => void,
): readonly SemanticDeclarationFactV1[] {
  const cached = SEMANTIC_DECLARATION_FACTS.get(module);
  if (cached !== undefined) return cached;
  const rows: SemanticDeclarationFactV1[] = [];
  const push = (name: string, kind: string, exported: boolean, publicText: unknown): void => {
    rows.push(
      Object.freeze({
        name,
        kind,
        exported,
        publicSummaryId: semanticFactDigestV1("semantic-public-summary", {
          name,
          kind,
          exported,
          text: publicText,
        }),
      }),
    );
  };
  const privateDeclarations = new Map<string, NormNode>();
  const privateImports: string[] = [];
  for (const node of moduleStatements(module)) {
    if (isImportStatement(node)) {
      if (node.exported !== true) privateImports.push(node.id);
      continue;
    }
    if (ExprStmt.is(node) || node.exported === true || node.defaultExport === true) continue;
    for (const name of declarationLocalNames(node)) privateDeclarations.set(name, node);
  }
  privateImports.sort(canonicalBytewiseCompare);
  /**
   * `node`'s id, then the ids of the private declarations it names, through private variables
   * (and private functions when `throughFunctions`).
   */
  const withNamedPrivateDeclarations = (
    node: NormNode,
    throughFunctions = false,
  ): readonly string[] => {
    const reached = new Set<NormNode>();
    const walk = (at: NormNode): void => {
      if (Ident.is(at)) {
        const declaration = privateDeclarations.get(Ident.name(at));
        if (declaration !== undefined && !reached.has(declaration)) {
          reached.add(declaration);
          if (VarDecl.is(declaration) || (throughFunctions && FuncDecl.is(declaration)))
            walk(declaration);
        }
      }
      forEachChild(at, walk);
    };
    walk(node);
    return [
      node.id,
      ...[...reached].map((declaration) => declaration.id).sort(canonicalBytewiseCompare),
    ];
  };
  /**
   * A function's or component's public summary: its header, everything but the body. A function
   * whose body can decide a Solid primitive capture in an importer (`mayReturnSolidPrimitiveV1`)
   * keeps the body, the private declarations it names and the module's import statements.
   */
  const callableSummary = (
    node: SplitNodeOf<"FuncDecl"> | SplitNodeOf<"ComponentDecl">,
  ): readonly unknown[] => {
    if (FuncDecl.is(node) && mayReturnSolidPrimitiveV1(node))
      return [...withNamedPrivateDeclarations(node, true), ...privateImports];
    const [named, slots] = FuncDecl.is(node)
      ? [
          funcDeclHeaderAtoms(node),
          [
            FuncDecl.params(node),
            FuncDecl.returnType(node),
            FuncDecl.typeParams(node),
            FuncDecl.instance(node),
          ],
        ]
      : [
          [ComponentDecl.name(node), ...(ComponentDecl.arrow(node) ? ["arrow"] : [])],
          [
            ComponentDecl.params(node),
            ComponentDecl.returnType(node),
            ComponentDecl.typeParams(node),
            ComponentDecl.declaratorType(node),
            ComponentDecl.instance(node),
          ],
        ];
    return [
      {
        kind: node.kind,
        atoms: named,
        exported: node.exported === true,
        defaultExport: node.defaultExport === true,
        children: slots.map((child) => child?.id ?? null),
      },
    ];
  };
  for (const node of moduleStatements(module)) {
    if (ImportDecl.is(node)) {
      if (node.exported !== true) continue;
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        push(ImportDecl.bindingLocal(node, index), node.kind, true, [node.id]);
      }
      continue;
    }
    if (isImportStatement(node) || ExprStmt.is(node)) continue;
    const typeName = typeDeclarationName(node);
    const names = typeName === undefined ? declarationLocalNames(node) : [typeName];
    const exported = node.exported === true || node.defaultExport === true;
    const publicText =
      FuncDecl.is(node) || ComponentDecl.is(node)
        ? callableSummary(node)
        : exported && VarDecl.is(node)
          ? mayReturnSolidPrimitiveV1(node)
            ? [...withNamedPrivateDeclarations(node, true), ...privateImports]
            : withNamedPrivateDeclarations(node)
          : [node.id];
    for (const name of names) push(name, node.kind, exported, publicText);
  }
  const declarations = Object.freeze(
    rows.sort((left, right) => canonicalBytewiseCompare(left.name, right.name)),
  );
  SEMANTIC_DECLARATION_FACTS.set(module, declarations);
  completed?.();
  return declarations;
}

/** Every export of a module: its module atoms changed, or a read names no export. */
const EVERY_EXPORT = "every";
type ExportNamesV1 = ReadonlySet<string> | typeof EVERY_EXPORT;

/** The atoms of `node`'s subtree: a name the node may refer to is spelled among them. */
const SPELLED_ATOMS = new WeakMap<NormNode, ReadonlySet<string>>();
function spelledAtoms(node: NormNode): ReadonlySet<string> {
  let atoms = SPELLED_ATOMS.get(node);
  if (atoms !== undefined) return atoms;
  const found = new Set<string>();
  const walk = (at: NormNode): void => {
    for (const atom of at.atoms) found.add(atom);
    forEachChild(at, walk);
  };
  walk(node);
  SPELLED_ATOMS.set(node, (atoms = found));
  return atoms;
}

/**
 * The exports of one module whose public contract differs between two of its NFs. A name changes
 * when its contract rows (`publicContractIdForModuleV1`'s summaries, a private type's included) or
 * its existence as an export differ, `default` when its declaration does, and transitively every
 * declaration that spells a changed name, so a signature naming a changed type or an alias of a
 * changed export changes too. A changed module atom (`"use server"`, a reference) changes every
 * export. Only called for two NFs whose public contract ids differ.
 */
function changedPublicExportsV1(
  before: NormNode | undefined,
  after: NormNode | undefined,
): ExportNamesV1 {
  if (before === undefined || after === undefined || !Module.is(before) || !Module.is(after)) {
    return EVERY_EXPORT;
  }
  if (moduleContractAtomsV1(before).join("\0") !== moduleContractAtomsV1(after).join("\0")) {
    return EVERY_EXPORT;
  }
  const contractRows = (module: NormNode): ReadonlyMap<string, string> => {
    const rows = new Map<string, string[]>();
    const add = (name: string, row: string) => {
      const list = rows.get(name);
      if (list === undefined) rows.set(name, [row]);
      else list.push(row);
    };
    for (const row of semanticDeclarationFactsV1(module)) {
      if (row.exported || contributesToTypeContract(row)) add(row.name, row.publicSummaryId);
    }
    for (const name of exportedNames(module)) add(name, "export");
    return new Map([...rows].map(([name, list]) => [name, list.sort().join("\0")]));
  };
  const prior = contractRows(before);
  const next = contractRows(after);
  const changed = new Set<string>();
  for (const name of new Set([...prior.keys(), ...next.keys()])) {
    if (prior.get(name) !== next.get(name)) changed.add(name);
  }
  if (defaultExportLocalNameV1(before) !== defaultExportLocalNameV1(after)) {
    changed.add(DEFAULT_EXPORT_NAME);
  }
  if (changed.size === 0) return EVERY_EXPORT;
  const declarations = [...moduleStatements(before), ...moduleStatements(after)].flatMap((node) => {
    if (isImportStatement(node) || ExprStmt.is(node)) return [];
    const typeName = typeDeclarationName(node);
    const names = typeName === undefined ? declarationLocalNames(node) : [typeName];
    return [{ node, names: node.defaultExport === true ? [...names, DEFAULT_EXPORT_NAME] : names }];
  });
  for (let grew = true; grew;) {
    grew = false;
    for (const { node, names } of declarations) {
      if (names.every((name) => changed.has(name))) continue;
      const atoms = spelledAtoms(node);
      if (!names.some((name) => changed.has(name)) && ![...changed].some((name) => atoms.has(name)))
        continue;
      for (const name of names) changed.add(name);
      grew = true;
    }
  }
  return changed;
}

/** Per importer NF: the export names it reads from each project module it names. */
const IMPORTER_READS = new WeakMap<NormNode, ReadonlyMap<string, ExportNamesV1> | null>();

/**
 * The exports of `target` that the module `nf` reads: the names its import declarations bind from
 * it (`default` included). A namespace or side-effect import, an `import()` type of it, a dynamic
 * import or a path reference anywhere in the module, or no statement naming it, reads every export.
 */
function importerReadsV1(nf: NormNode, target: string): ExportNamesV1 {
  let reads = IMPORTER_READS.get(nf);
  if (reads === undefined) {
    const byTarget = new Map<string, Set<string> | typeof EVERY_EXPORT>();
    let every = false;
    const readAll = (path: string) => byTarget.set(path, EVERY_EXPORT);
    if (Module.is(nf)) {
      for (let index = 0; index < Module.referenceCount(nf); index += 1) {
        if (Module.referenceKind(nf, index) === "path") every = true;
      }
    }
    for (const statement of moduleStatements(nf)) {
      if (!isImportStatement(statement)) continue;
      const imported = importTargetOf(statement)!;
      if (imported.kind !== "project") continue;
      const prior = byTarget.get(imported.target);
      if (!ImportDecl.is(statement) || ImportDecl.bindingCount(statement) === 0) {
        readAll(imported.target);
        continue;
      }
      if (prior === EVERY_EXPORT) continue;
      const names = prior ?? new Set<string>();
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        names.add(ImportDecl.bindingImported(statement, index));
      }
      byTarget.set(imported.target, names);
    }
    const walk = (node: NormNode): void => {
      if (ImportType.is(node)) readAll(ImportType.target(node));
      else if (DynamicImport.is(node)) every = true;
      forEachChild(node, walk);
    };
    walk(nf);
    reads = every ? null : byTarget;
    IMPORTER_READS.set(nf, reads);
  }
  return reads?.get(target) ?? EVERY_EXPORT;
}

/** Whether an importer reading `reads` reads one of `changed`. */
function readsChangedExportV1(reads: ExportNamesV1, changed: ExportNamesV1): boolean {
  if (reads === EVERY_EXPORT || changed === EVERY_EXPORT) return true;
  for (const name of reads) if (changed.has(name)) return true;
  return false;
}

export function sameImportManifest(
  left: readonly ImportBinding[],
  right: readonly ImportBinding[],
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index]!;
      return (
        row.local === other.local &&
        row.imported === other.imported &&
        row.specifier === other.specifier
      );
    })
  );
}

// ---------------------------------------------------------------------------------------------
// The redrive loop
// ---------------------------------------------------------------------------------------------

/** One module as the redrive reads it: its NF and routed import manifest. */
export interface SemanticRedriveFileV1 {
  readonly path: string;
  readonly module: { readonly nf: NormNode };
  readonly imports: readonly ImportBinding[];
}

/** One re-derivation batch, before the owner absorbs it. */
export interface SemanticRedriveBatchV1<B extends SemanticRedriveFileV1 = SemanticRedriveFileV1> {
  /** The batch's derived modules. */
  readonly files: readonly B[];
  /** The paths the batch derived: a query resolving inside them is local to the batch. */
  readonly inputPaths: ProjectPathLookup;
  /** Every path the batch made current. */
  readonly ownerPaths: readonly string[];
}

export interface SemanticPreflightResolutionsV1 {
  readonly rows: readonly ResolutionQueryV1[];
  readonly localTargetPaths: readonly string[];
  readonly complete: boolean;
}

/**
 * What the redrive reads from and asks of its owner. Predecessor reads describe the accepted
 * state; `parsed*` reads describe a path the redrive has re-derived (`absorb`ed).
 */
export interface SemanticRedrivePortV1<
  Batch extends SemanticRedriveBatchV1 = SemanticRedriveBatchV1,
> {
  /** The predecessor's resolution index. */
  readonly index: ResolutionIndexStateV1;
  /** Content-changed source paths, including removals. */
  readonly changed: readonly string[];
  /** Whether the change removes `path`. */
  readonly removed: (path: string) => boolean;
  /** The admission configuration selects file pages: the generated-module domain answers. */
  readonly generatedModules?: boolean;
  /** Whether a source module or stylesheet exists after the change. */
  readonly sourcePathAfter: (path: string) => boolean;
  /** `sourcePathAfter`, counting candidate-domain reads as the owner does. */
  readonly existsAfter: (path: string) => boolean;
  readonly existsBefore: (path: string) => boolean;
  readonly fileBefore: (path: string) => SemanticRedriveFileV1 | undefined;
  /** The predecessor's public contract id; null without a source unit. */
  readonly contractBefore: (path: string) => string | null;
  /** The re-derived module of a parsed path; undefined for a stylesheet. */
  readonly parsedFile: (path: string) => SemanticRedriveFileV1 | undefined;
  readonly parsedContract: (path: string) => string | null;
  /** Export names a query construction reads for a target (current unit and NF). */
  readonly exportNamesAfter: (path: string) => readonly string[];
  /** Export names a batch preflight reads for a target (current owner facts). */
  readonly currentExportNames: (path: string) => readonly string[];
  /**
   * Re-derive `paths` (sorted, unique) against the current successor; undefined when none
   * exists. Called once per redrive round, also with no paths.
   */
  readonly parse: (
    paths: readonly string[],
    preflightAt: (path: string) => SemanticPreflightResolutionsV1 | undefined,
  ) => Promise<Batch | undefined>;
  /** Make a batch current. Called after its preflight rows are recorded. */
  readonly absorb: (batch: Batch | undefined) => void;
  /** Maps a failure of `parse` or its preflight; returns the error to throw. */
  readonly parseFailure?: (error: unknown) => unknown;
  readonly refuse: (diagnostic: SemanticRedriveDiagnosticV1) => never;
  readonly observe: ResolutionWorkObserver;
}

export type SemanticRedriveOutcomeV1 =
  | Readonly<{ kind: "declined" }>
  | Readonly<{
      kind: "redriven";
      /** The successor resolution index (predecessor authority). */
      index: ResolutionIndexStateV1;
      queryMutations: readonly Readonly<{
        key: string;
        before: ResolutionQueryV1 | undefined;
        after: ResolutionQueryV1 | null;
      }>[];
      resolutionChangedOwners: ReadonlySet<string>;
      /**
       * The owners whose resolution rows differ from the predecessor's in the successor index,
       * sorted: what the invalidation schedule seeds, a function of the two endpoints. An owner a
       * later requery restored is in `resolutionChangedOwners` only.
       */
      scheduledResolutionOwners: readonly string[];
      /** Re-derived owners, sorted: re-driven, re-routed and propagated. */
      redriven: readonly string[];
      /** Whether a redriven path publishes its re-derived module. */
      rederived: (path: string) => boolean;
    }>;

/**
 * The query-mutation and redrive loop of a warm successor (extracted from the application
 * preparer's resolution successor). It re-derives, through `port.parse`, exactly the modules a
 * change reaches: owners of a changed import-resolution authority, importers of a module that
 * appeared or disappeared or whose twin did, dependents of a changed public contract, data
 * reclassification, re-routed importers of a changed re-export, and importers whose import
 * target changed; then it applies the resulting query mutations to the index.
 */
export async function redriveSemanticSuccessorV1<Batch extends SemanticRedriveBatchV1>(
  port: SemanticRedrivePortV1<Batch>,
): Promise<SemanticRedriveOutcomeV1> {
  const { observe, sourcePathAfter, existsAfter } = port;
  const existing = port.index;
  let index = existing;
  const contentChanged = new Set(port.changed);
  const removed = (path: string): boolean => contentChanged.has(path) && port.removed(path);
  const toRedrive = new Set<string>();
  const reevaluate = new Set<string>();
  /**
   * Importers of a module that appeared or disappeared: each import naming it resolves to another
   * target or status, so the importer's NF (its import node's target) changes and it is re-derived.
   * Until then its accepted NF is stale for classification (`stale` below).
   */
  const existenceDependents = new Set<string>();
  const seedDependents = (path: string, into?: Set<string>): void => {
    for (const query of queriesForCandidate(index, path, observe)) {
      reevaluate.add(query.sourcePath);
      into?.add(query.sourcePath);
    }
    for (const edge of incomingResolutionEdges(index, path, observe)) {
      reevaluate.add(edge.from);
      into?.add(edge.from);
    }
  };
  for (const path of contentChanged) {
    const prior = port.existsBefore(path);
    const exists = existsAfter(path);
    const existenceChanged = prior !== exists;
    if (exists) {
      toRedrive.add(path);
      reevaluate.add(path);
    } else if (prior) reevaluate.add(path);
    if (existenceChanged) seedDependents(path, existenceDependents);
  }
  /** Paths a batch made current, in absorption order. */
  const parsed = new Set<string>();
  const preflightResolutions = new Map<string, SemanticPreflightResolutionsV1>();
  const preflightAt = (path: string) => preflightResolutions.get(path);
  const contractAfter = (path: string): string | null =>
    parsed.has(path) ? port.parsedContract(path) : port.contractBefore(path);
  /** Modules parsed on a complete request (and edited modules): each is compared for contract changes. */
  const completeOwners = new Set<string>();
  const isComplete = (path: string): boolean =>
    contentChanged.has(path) || completeOwners.has(path);
  /**
   * Re-derive `paths` against the current successor. A module re-derived to re-key its queries
   * (`complete: false`) is published only when another reason re-derives it. Each re-derived
   * module's resolution queries outside the batch are constructed against the current successor
   * before the batch is absorbed.
   */
  const parseOwners = async (paths: readonly string[], complete = true): Promise<void> => {
    if (complete) for (const path of paths) completeOwners.add(path);
    let batch: Batch | undefined;
    try {
      batch = await port.parse([...new Set(paths)].sort(canonicalBytewiseCompare), preflightAt);
      for (const file of batch?.files ?? []) {
        const inputs = resolutionOwnerInputsV1(file.path, file);
        const localTargetPaths = new Set<string>();
        const deferredInputs = inputs.filter((row) => {
          const resolution = resolveProjectSpecifier(file.path, row.specifier, batch!.inputPaths);
          if (resolution.kind !== "resolved" || !batch!.inputPaths.has(resolution.path))
            return true;
          localTargetPaths.add(resolution.path);
          return false;
        });
        preflightResolutions.set(
          file.path,
          Object.freeze({
            rows: Object.freeze(
              deferredInputs.map((row) =>
                constructResolutionQueryV1(
                  {
                    ...row,
                    exists: existsAfter,
                    exportNames: port.currentExportNames,
                    targetIdentity: contractAfter,
                    generatedModules: port.generatedModules === true,
                  },
                  observe,
                ),
              ),
            ),
            localTargetPaths: Object.freeze([...localTargetPaths].sort(canonicalBytewiseCompare)),
            complete: deferredInputs.length === inputs.length,
          }),
        );
      }
    } catch (failure) {
      throw port.parseFailure === undefined ? failure : port.parseFailure(failure);
    }
    port.absorb(batch);
    for (const path of batch?.ownerPaths ?? []) parsed.add(path);
  };
  for (const path of existenceDependents) {
    if (contentChanged.has(path) || !sourcePathAfter(path)) existenceDependents.delete(path);
  }
  const initialParse = [...toRedrive].sort(canonicalBytewiseCompare);
  // An edited module is complete; one re-driven for a resolution authority change only re-keys
  // its queries unless they change.
  await parseOwners(initialParse, false);
  const identityFor = contractAfter;
  const publicContractDependents = new Set<string>();
  /** Importers of a module re-derived with a changed contract whose rows only re-key (`requeried`). */
  const rekeyed = new Set<string>();
  /**
   * The importers of `target` that read one of its `changed` exports, and every module that
   * imports one of them, transitively: a barrel's importers read through it. Another importer
   * only re-keys its rows to the new contract id: in `rekey` when its rows are not re-evaluated.
   */
  const addPublicContractDependents = (
    target: string,
    changed: ExportNamesV1,
    rekey?: Set<string>,
  ): void => {
    const visited = new Set([target]);
    const pending: string[] = [];
    for (const edge of incomingResolutionEdges(index, target, observe)) {
      if (visited.has(edge.from)) continue;
      const nfs = [
        parsed.has(edge.from) ? port.parsedFile(edge.from)?.module.nf : undefined,
        port.fileBefore(edge.from)?.module.nf,
      ].filter((nf) => nf !== undefined);
      if (
        nfs.length > 0 &&
        !nfs.some((nf) => readsChangedExportV1(importerReadsV1(nf, target), changed))
      ) {
        rekey?.add(edge.from);
        continue;
      }
      visited.add(edge.from);
      publicContractDependents.add(edge.from);
      pending.push(edge.from);
    }
    while (pending.length > 0) {
      const dependency = pending.shift()!;
      for (const edge of incomingResolutionEdges(index, dependency, observe)) {
        if (visited.has(edge.from)) continue;
        visited.add(edge.from);
        publicContractDependents.add(edge.from);
        pending.push(edge.from);
      }
    }
  };
  for (const path of contentChanged) {
    if (
      port.existsBefore(path) &&
      !port.removed(path) &&
      parsed.has(path) &&
      port.contractBefore(path) !== port.parsedContract(path)
    ) {
      seedDependents(path);
      addPublicContractDependents(
        path,
        changedPublicExportsV1(port.fileBefore(path)?.module.nf, port.parsedFile(path)?.module.nf),
      );
    }
  }
  for (const path of publicContractDependents) {
    toRedrive.add(path);
    reevaluate.add(path);
  }
  // Unchanged modules whose data declaration kinds, or whose reads of an imported kind,
  // the change reaches are re-derived in this admission, in the same parse as contract dependents.
  const nfAfter = (path: string): NormNode | undefined => {
    if (removed(path)) return undefined;
    return (
      (parsed.has(path) ? port.parsedFile(path) : undefined)?.module.nf ??
      port.fileBefore(path)?.module.nf
    );
  };
  // An importer of a module that appeared or disappeared has a stale accepted NF (its import
  // node's target changes) until it is re-derived, which the propagation rounds below do. When a
  // classification reads one, it is re-derived first, complete, and the selection runs again over
  // every module whose NF this admission changed so far.
  const stale = (path: string): boolean => existenceDependents.has(path) && !parsed.has(path);
  let selection: ReturnType<typeof selectReclassificationV1>;
  for (;;) {
    const nfChanged = [
      ...new Set([
        ...contentChanged,
        ...[...parsed].filter((path) => nfAfter(path)?.id !== port.fileBefore(path)?.module.nf.id),
      ]),
    ];
    selection = selectReclassificationV1({
      changed: nfChanged.sort(canonicalBytewiseCompare).map((path) => {
        const prior = port.fileBefore(path)?.module.nf;
        const next = nfAfter(path);
        return {
          path,
          ...(prior === undefined ? {} : { before: prior }),
          ...(next === undefined ? {} : { after: next }),
        };
      }),
      importersOf: (path) => queriesForCandidate(existing, path, observe),
      moduleAt: nfAfter,
      stale,
      observeCheck: () => observe("dataReclassificationChecks"),
    });
    if (selection.staleReads.size === 0) break;
    const current = [...selection.staleReads].sort(canonicalBytewiseCompare);
    for (const path of current) toRedrive.add(path);
    await parseOwners(current);
  }
  const classificationRedrives = new Set(
    [...selection.reclassified, ...selection.kindDependents].filter(
      (path) => !contentChanged.has(path) && sourcePathAfter(path),
    ),
  );
  for (const path of classificationRedrives) {
    toRedrive.add(path);
    reevaluate.add(path);
  }
  await parseOwners(
    [...new Set([...publicContractDependents, ...classificationRedrives])]
      .filter((path) => !parsed.has(path))
      .sort(canonicalBytewiseCompare),
  );
  const constructOwner = (owner: string): readonly ResolutionQueryV1[] => {
    const preflight = preflightResolutions.get(owner);
    if (preflight?.complete === true) return preflight.rows;
    const derivedFile = parsed.has(owner) ? port.parsedFile(owner) : port.fileBefore(owner);
    const retained = new Map((preflight?.rows ?? []).map((row) => [resolutionQueryKey(row), row]));
    return Object.freeze(
      resolutionOwnerInputsV1(owner, derivedFile).map(
        (row) =>
          retained.get(resolutionQueryKey(row)) ??
          constructResolutionQueryV1(
            {
              ...row,
              exists: existsAfter,
              exportNames: port.exportNamesAfter,
              targetIdentity: identityFor,
              generatedModules: port.generatedModules === true,
            },
            observe,
          ),
      ),
    );
  };
  const initiallyRedriven = [...toRedrive].sort(canonicalBytewiseCompare);
  if (parsed.size === 0 && initiallyRedriven.length > 0) return DECLINED;
  const queryMutations: {
    readonly key: string;
    readonly before: ResolutionQueryV1 | undefined;
    readonly after: ResolutionQueryV1 | null;
  }[] = [];
  const seenKeys = new Set<string>();
  const recordMutation = (
    beforeRow: ResolutionQueryV1 | undefined,
    afterRow: ResolutionQueryV1 | null,
  ): void => {
    const key =
      afterRow !== null
        ? resolutionQueryKey(afterRow)
        : beforeRow === undefined
          ? ""
          : resolutionQueryKey(beforeRow);
    if (key.length === 0 || seenKeys.has(key)) return;
    seenKeys.add(key);
    if (beforeRow !== undefined && afterRow !== null && sameResolutionQuery(beforeRow, afterRow))
      return;
    queryMutations.push({ key, before: beforeRow, after: afterRow });
  };
  for (const owner of [...reevaluate].sort(canonicalBytewiseCompare)) {
    const priorRows = queriesForSource(index, owner, observe);
    if (removed(owner)) {
      for (const row of priorRows) recordMutation(row, null);
      continue;
    }
    const nextRows = constructOwner(owner);
    const priorByKey = new Map(priorRows.map((row) => [resolutionQueryKey(row), row]));
    const nextKeys = new Set(nextRows.map(resolutionQueryKey));
    for (const row of nextRows) recordMutation(priorByKey.get(resolutionQueryKey(row)), row);
    for (const row of priorRows) {
      if (!nextKeys.has(resolutionQueryKey(row))) recordMutation(row, null);
    }
  }
  if (queryMutations.length > 0) {
    index = updateResolutionIndexV1(
      index,
      queryMutations.map((row) =>
        Object.freeze({
          key: row.key,
          before: row.before,
          after: row.after,
        }),
      ),
      observe,
    );
  }
  const resolutionChangedOwners = new Set(
    queryMutations.flatMap((mutation) => {
      const query = mutation.after ?? mutation.before;
      return query === undefined ? [] : [query.sourcePath];
    }),
  );
  // An import node stores the module its specifier resolves to, and a query is keyed by
  // that module, so an owner whose whole-specifier query appears, disappears or changes target or
  // status has a different NF. These owners join the first re-derivation round below.
  const importTargetRedrives = new Set<string>();
  for (const mutation of queryMutations) {
    const { before: prior, after: next } = mutation;
    const row = next ?? prior;
    if (row === undefined || row.imported !== null || toRedrive.has(row.sourcePath)) continue;
    if (
      prior === undefined ||
      next === null ||
      prior.targetPath !== next.targetPath ||
      prior.status !== next.status
    ) {
      importTargetRedrives.add(row.sourcePath);
    }
  }
  // Routing (`routeImportBindingV1`) follows re-export statements, so a module whose re-export
  // statements changed (or which appeared or disappeared) re-routes every importer whose binding
  // passes it, transitively through re-exporters. Each such importer's manifest is re-derived
  // without a parse; one whose manifest differs is re-normalized, as its admission facts (unresolved
  // locals, the derived module) read the routed manifest.
  const derivedFileAfter = (path: string): SemanticRedriveFileV1 | undefined => {
    if (removed(path)) return undefined;
    return parsed.has(path) ? port.parsedFile(path) : port.fileBefore(path);
  };
  const reExportIds = (file: SemanticRedriveFileV1 | undefined): string =>
    file === undefined
      ? ""
      : moduleStatements(file.module.nf)
          .flatMap((statement) =>
            ImportDecl.is(statement) && statement.exported === true ? [statement.id] : [],
          )
          .join("\0");
  const rerouted = new Set<string>();
  /** Modules re-derived because a module they depend on changed its contract or import target. */
  const propagated = new Set<string>();
  const compared = new Set<string>();
  const importersOf = (path: string): readonly string[] =>
    [
      ...new Set(
        (index === existing ? [existing] : [existing, index]).flatMap((state) =>
          incomingResolutionEdges(state, path, observe).map((edge) => edge.from),
        ),
      ),
    ].sort(canonicalBytewiseCompare);
  // Each round starts from the modules re-derived last. It re-routes their importers and finds
  // what else their changes reach: the dependents of a changed public contract (an import target's
  // identity). All of these are re-derived (requested, complete) in one parse and seed the next
  // round, so work stays bounded by the modules a change reaches.
  for (let seeds = [...new Set([...contentChanged, ...toRedrive])]; seeds.length > 0;) {
    const next = new Set<string>();
    const reroutedNow = new Set<string>();
    const routingSeeds = seeds.filter(
      (path) => reExportIds(port.fileBefore(path)) !== reExportIds(derivedFileAfter(path)),
    );
    const reached = new Set(routingSeeds);
    for (const pending = [...routingSeeds]; pending.length > 0;) {
      const target = pending.pop()!;
      for (const from of importersOf(target)) {
        if (reached.has(from)) continue;
        reached.add(from);
        const importer = derivedFileAfter(from);
        if (importer === undefined) continue;
        if (reExportIds(importer).length > 0) pending.push(from);
        observe("importManifestsDerived");
        const manifest = deriveImportManifestV1(
          importer.path,
          importer.module.nf,
          (path) => derivedFileAfter(path)?.module.nf,
        );
        // A module re-derived before this round is re-derived again once, against the routes now.
        if (!sameImportManifest(manifest, importer.imports) && !rerouted.has(importer.path)) {
          rerouted.add(importer.path);
          reroutedNow.add(importer.path);
        }
      }
    }
    for (const path of [...seeds].sort(canonicalBytewiseCompare)) {
      if (compared.has(path) || !isComplete(path)) continue;
      compared.add(path);
      // A content change seeded its contract dependents above.
      if (
        !contentChanged.has(path) &&
        port.existsBefore(path) &&
        port.contractBefore(path) !== identityFor(path)
      ) {
        const known = new Set(publicContractDependents);
        addPublicContractDependents(
          path,
          changedPublicExportsV1(
            port.fileBefore(path)?.module.nf,
            derivedFileAfter(path)?.module.nf,
          ),
          rekeyed,
        );
        for (const dependent of publicContractDependents)
          if (!known.has(dependent)) next.add(dependent);
      }
    }
    const reachedNow = [...next, ...importTargetRedrives].filter(
      (path) => sourcePathAfter(path) && !isComplete(path) && !reroutedNow.has(path),
    );
    importTargetRedrives.clear();
    for (const path of reachedNow) propagated.add(path);
    // A module this successor already parsed is current; it is published without another parse.
    const propagatedNow = reachedNow.filter((path) => !parsed.has(path));
    const owners = [...new Set([...reroutedNow, ...propagatedNow])].sort(canonicalBytewiseCompare);
    await parseOwners(owners);
    if (parsed.size === 0 && owners.length > 0) return DECLINED;
    seeds = owners;
  }
  const routedRedrives = [...rerouted].sort(canonicalBytewiseCompare);
  const propagatedRedrives = [...propagated].sort(canonicalBytewiseCompare);
  // A re-normalized owner is queried again: its parse supplies its complete query rows.
  const requeried = [
    ...new Set([...routedRedrives, ...propagatedRedrives, ...[...rekeyed].filter(sourcePathAfter)]),
  ].sort(canonicalBytewiseCompare);
  if (requeried.length > 0) {
    const requeriedOwners = new Set(requeried);
    const indexMutations: {
      readonly key: string;
      readonly before: ResolutionQueryV1 | null;
      readonly after: ResolutionQueryV1 | null;
    }[] = [];
    const retainedMutations = queryMutations.filter(
      (mutation) => !requeriedOwners.has((mutation.after ?? mutation.before)!.sourcePath),
    );
    queryMutations.length = 0;
    queryMutations.push(...retainedMutations);
    for (const owner of requeried) {
      const nextRows = constructOwner(owner);
      const nextByKey = new Map(nextRows.map((row) => [resolutionQueryKey(row), row]));
      for (const [rows, record] of [
        [
          queriesForSource(index, owner, observe),
          (key: string, prior: ResolutionQueryV1 | undefined, next: ResolutionQueryV1 | null) => {
            if (prior !== next) indexMutations.push({ key, before: prior ?? null, after: next });
          },
        ],
        [
          queriesForSource(existing, owner, observe),
          (key: string, prior: ResolutionQueryV1 | undefined, next: ResolutionQueryV1 | null) => {
            if (prior === undefined || next === null || !sameResolutionQuery(prior, next)) {
              queryMutations.push({ key, before: prior, after: next });
            }
          },
        ],
      ] as const) {
        const priorByKey = new Map(rows.map((row) => [resolutionQueryKey(row), row]));
        for (const [key, row] of nextByKey) record(key, priorByKey.get(key), row);
        for (const [key, row] of priorByKey) if (!nextByKey.has(key)) record(key, row, null);
      }
    }
    if (indexMutations.length > 0) index = updateResolutionIndexV1(index, indexMutations, observe);
    for (const mutation of queryMutations)
      resolutionChangedOwners.add((mutation.after ?? mutation.before)!.sourcePath);
  }
  // As cold derivation (`assertImportTargetsResolve`): a side-effect import whose target did not
  // resolve refuses KST_UNRESOLVED_IMPORT.
  for (const owner of [...new Set([...reevaluate, ...requeried])].sort(canonicalBytewiseCompare)) {
    const file = existsAfter(owner) ? derivedFileAfter(owner) : undefined;
    if (file === undefined) continue;
    for (const statement of moduleStatements(file.module.nf)) {
      if (!SideEffectImport.is(statement)) continue;
      const target = importTargetOf(statement)!;
      if (target.kind !== "unresolved") continue;
      const specifier = plainRelativeSpecifier(owner, target.target);
      port.refuse(
        Object.freeze({
          code: "KST_UNRESOLVED_IMPORT",
          fault: "user",
          message: `static import ${JSON.stringify(specifier)} does not resolve to a project module`,
          repair: Object.freeze({
            id: "fix-import",
            params: Object.freeze({ name: specifier, candidates: Object.freeze([]) }),
          }),
        }),
      );
    }
  }
  const redriven = Object.freeze(
    [...new Set([...toRedrive, ...routedRedrives, ...propagatedRedrives])].sort(
      canonicalBytewiseCompare,
    ),
  );
  // A path whose derived module is re-derived publishes its re-derived unit.
  const rederived = (path: string): boolean =>
    contentChanged.has(path) ||
    resolutionChangedOwners.has(path) ||
    publicContractDependents.has(path) ||
    classificationRedrives.has(path) ||
    existenceDependents.has(path) ||
    rerouted.has(path) ||
    propagated.has(path);
  const sameRows = (owner: string): boolean => {
    const before = queriesForSource(existing, owner, observe);
    const after = queriesForSource(index, owner, observe);
    if (before.length !== after.length) return false;
    const priorByKey = new Map(before.map((row) => [resolutionQueryKey(row), row]));
    return after.every((row) => {
      const prior = priorByKey.get(resolutionQueryKey(row));
      return prior !== undefined && sameResolutionQuery(prior, row);
    });
  };
  return Object.freeze({
    kind: "redriven",
    index,
    queryMutations,
    resolutionChangedOwners,
    scheduledResolutionOwners: Object.freeze(
      [...resolutionChangedOwners]
        .filter((owner) => !sameRows(owner))
        .sort(canonicalBytewiseCompare),
    ),
    redriven,
    rederived,
  });
}

const DECLINED = Object.freeze({ kind: "declined" as const });
