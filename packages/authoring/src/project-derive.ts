/**
 * Project derivation: normalize once, derive each file, and expose authored ownership,
 * component resolution, export rows and admission facts.
 * Owner: `<path>#<decl>` for every top-level declaration.
 */
import {
  admitWireProject,
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  normalizeProjectModules,
  normalizeProject,
  projectIdOf,
  type DeferredProjectImportResolutionV1,
  type ImportBinding,
  type NativeFactsViewV1,
  type NormalizeProjectOptions,
  type NormFile,
  type NormProject,
  type NormalizedProjectInput,
  type ProjectRewrite,
  type ProjectSource,
  type StyledNormProject,
} from "@karst/nf-transform";
import {
  childAt,
  childCount,
  isRuntimeChild,
  someChild,
  moduleStatements,
  nodeAtPath,
  NO_CATALOG_RECORDS_V1,
  type CatalogRecordResolverV1,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  COMPONENT_FACTORIES,
  initializerPackageCalleeV1,
  normalizeProjectModulesForColdDerivation,
  outsideImportsOfV1,
  type LoweredProjectOptionsV1,
} from "@karst/nf-transform/project";
import { type ModuleProjectId, type StyledProjectId } from "@karst/atlas";
import { NODE_ESM_INTRINSICS } from "@karst/app-host/publication";
import { isPinnedOpenClientAmbientName } from "@karst/nf-core";
import {
  bindingNames,
  buildDeclIndex,
  canonicalDeclKey,
  captureTargetCanonicalKey,
  componentParamBindings,
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  lexicalBindingsForChild,
  declarationLocalNames,
  declImportResolves,
  deriveRetainedCallableFacts,
  elementAttributeFacts,
  IrError,
  isNativeIntrinsicTagName,
  isActionDecl,
  isProjectSpecifier,
  isQueryDecl,
  PLATFORM_CONTROLS,
  resolveSpecifier,
  walkLexicalScopes,
  type DeclIndex,
  type DeclKey,
  type BodyDeclTarget,
  type ClosureAnalysisResult,
} from "@karst/nf-core";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  Block,
  Call,
  ComponentDecl,
  CoreActionDecl,
  Element,
  FuncDecl,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  NamespaceImportDecl,
  ObjectLit,
  Prop,
  RouterDeclaration,
  VarDecl,
} from "@karst/nf-core/nodes";
import { canonicalBytewiseCompare } from "@karst/crypto";
import type { EntityStatement, NormNode, ProjectPathLookup } from "@karst/nf-core";
import { SolidCatalogSurface } from "./solid-catalog-surface.js";
import {
  projectTemplateFillNormalFormV1,
  type ProjectOperationsDerivationV1,
} from "./project-template-fill.js";

import type { GateDiagnostic } from "./diagnostics";
import type { ColdFactSnapshot } from "./project-revision-preparer.js";
import {
  elementBindingRefusalDiagnostic,
  liftedNodeAdmissionDiagnostic,
  ViewStateError,
} from "./diagnostics";
import {
  entityStatementFromNode,
  projectFileAtPathV1 as projectFileAtPath,
} from "./entity-statement";
import { isAmbientAuthorityNamespaceName } from "./ambient-namespaces";
import {
  nativeSolidResolutionOf,
  nativeSolidAuthoredBindingsInModule,
  nativeSolidReadableBinding,
  nativeSolidReadableOfBinding,
} from "./native-solid-ownership";
import { deriveModuleFromNorm, type DerivedModule } from "./module";
import { type NativeServerReferenceProjection } from "./native-server-references";
import { type NativeRouterActionProjection } from "./native-router-actions";
import {
  NativeRouterQueryProjectionError,
  type NativeRouterQueryCensus,
  type NativeSolidDataCompileWitness,
} from "./native-router-query-census";
import { type NativeRouterQueryReferenceProjection } from "./native-router-query-references";
import { type ArtifactPins, type ServerOperationArtifactRow } from "./server-operation-derive";
import { projectExecutableProjectionV1 } from "./project-executable-projection.js";
import type { ProjectCallableAnalysis } from "@karst/nf-effects";

export interface DerivedProject {
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly module: DerivedModule;
    /** Runtime import projection; any type-authority subset is authenticated by ImportDecl nodes. */
    readonly imports: ReadonlyArray<ImportBinding>;
  }>;
  /** Session-head project identity (`projectIdOf`). */
  readonly id: ModuleProjectId;
  readonly autofixCount: number;
  readonly rewrites: NormProject["rewrites"];
  /**
   * Canonical operation rows. PRESENT (possibly empty) exactly when the caller
   * supplied explicit `artifactPins`; absent means "not derived". An empty array
   * means "derived, and the complete project declares no server callable" — the
   * two must stay distinguishable or the `operation-artifacts-missing` refusal
   * is unreliable in both directions.
   */
  readonly serverOperations?: readonly ServerOperationArtifactRow[];
  /** Canonical project-callable closure shared by route and operation projection. */
  readonly serverCallableAnalysis?: ProjectCallableAnalysis;
  /**
   * Compiler-mediated server-reference projection. Present exactly when
   * `artifactPins` were supplied (possibly empty). Absent means not derived.
   */
  readonly nativeServerReferences?: NativeServerReferenceProjection;
  /** The complete accepted query projection; present (possibly empty) with pins. */
  readonly nativeRouterQueries?: NativeRouterQueryCensus;
  /** Exact immutable source-fact/NF/server-reference proof re-admitted at every compile and retry. */
  readonly nativeSolidDataCompileWitness?: NativeSolidDataCompileWitness;
  /** Router-action candidate rows and exact action/reference emission facts; not ReleaseImage admission. */
  readonly nativeRouterActions?: NativeRouterActionProjection;
  /** Exact query-transport references and source target -> NF occurrence joins. */
  readonly nativeRouterQueryReferences?: NativeRouterQueryReferenceProjection;
  /** Internal query-source subset merged into the one published operation catalog. */
  readonly nativeRouterQueryCallables?: readonly ServerOperationArtifactRow[];
}

type DerivedProjectFileV1 = DerivedProject["files"][number];

/**
 * Private provenance from a derived carrier to the exact normalized file that
 * produced it.  Consumers need the producer-issued NormFile: reconstructing a
 * lookalike from DerivedModule would discard NF/source-use authenticity.
 */
const NORMALIZED_SOURCE_FILE = new WeakMap<object, NormFile>();

function normalizedSourceMismatch(normalized: NormFile, file: DerivedProjectFileV1): string | null {
  if (normalized.path !== file.path) return "path";
  if (normalized.nf.id !== file.module.nf.id) return "NF";
  // One object encodes to itself; the id compare above already checked its canonical form.
  if (normalized.nf !== file.module.nf) {
    const normalizedBytes = encodeRetainedNfModule(normalized.nf);
    const derivedBytes = encodeRetainedNfModule(file.module.nf);
    if (
      normalizedBytes.byteLength !== derivedBytes.byteLength ||
      normalizedBytes.some((byte, index) => byte !== derivedBytes[index])
    )
      return "NF structure";
  }
  if (authenticatedAuthoredSourceTextOf(normalized) !== file.module.source) return "source";
  // The manifest is derived from the import nodes the NF compare above covers; a carried copy
  // must still be that derivation.
  if (
    normalized.imports.length !== file.imports.length ||
    !normalized.imports.every((binding, index) => {
      const current = file.imports[index];
      return (
        current !== undefined &&
        current.local === binding.local &&
        current.imported === binding.imported &&
        binding.specifier === current.specifier
      );
    })
  )
    return "import manifest";
  return null;
}

export function normalizedSourceFileForDerivedV1(file: DerivedProjectFileV1): NormFile {
  const normalized = NORMALIZED_SOURCE_FILE.get(file);
  if (normalized === undefined) {
    throw new TypeError("derived project file has no normalized-source provenance");
  }
  const mismatch = normalizedSourceMismatch(normalized, file);
  if (mismatch !== null) {
    throw new TypeError(`derived project file normalized-source ${mismatch} mismatch`);
  }
  return normalized;
}

/** Rebind validated serialized NF provenance after disposable analysis restore. */
export function bindNormalizedSourceFileForDerivedV1(
  normalized: NormFile,
  target: DerivedProjectFileV1,
): void {
  const mismatch = normalizedSourceMismatch(normalized, target);
  if (mismatch !== null) {
    throw new TypeError(`normalized-source provenance ${mismatch} mismatch`);
  }
  NORMALIZED_SOURCE_FILE.set(target, normalized);
}

/**
 * Locals of the value import bindings cold derivation retained unresolved: an `unresolved` import
 * target, or a project module that does not export the imported name (admission's record; the
 * target kind alone cannot say that). Import locals are unique per module.
 */
export function unresolvedImportLocalsV1(
  file: Pick<NormFile, "nf" | "unresolvedProjectImports">,
): ReadonlySet<string> {
  const locals = new Set<string>();
  for (const binding of file.unresolvedProjectImports ?? []) locals.add(binding.local);
  for (const statement of moduleStatements(file.nf)) {
    if (
      !ImportDecl.is(statement) ||
      statement.exported === true ||
      ImportDecl.targetKind(statement) !== "unresolved"
    )
      continue;
    for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
      locals.add(ImportDecl.bindingLocal(statement, index));
    }
  }
  return locals;
}

/** The file's import manifest, each binding marked resolved unless cold derivation retained it unresolved. */
function resolvedImportBindingsV1(
  file: Pick<NormFile, "nf" | "imports" | "unresolvedProjectImports">,
): ReadonlyArray<ImportBinding & { readonly resolved: boolean }> {
  const unresolved = unresolvedImportLocalsV1(file);
  return file.imports.map((binding) => ({ ...binding, resolved: !unresolved.has(binding.local) }));
}

/** Preserve producer provenance when an immutable derived carrier is copied. */
export function transferNormalizedSourceFileForDerivedV1(
  source: DerivedProjectFileV1,
  target: DerivedProjectFileV1,
): void {
  const normalized = normalizedSourceFileForDerivedV1(source);
  if (source.path !== target.path) {
    throw new TypeError("normalized-source provenance path mismatch");
  }
  bindNormalizedSourceFileForDerivedV1(normalized, target);
}

const ROUTER_QUERY_DECLARATION_KINDS: ReadonlySet<string> = new Set([
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
]);
const ROUTER_ACTION_DECLARATION_KINDS: ReadonlySet<string> = new Set([
  "RouterClientActionDecl",
  "RouterServerActionDecl",
]);

/**
 * `DeclKey`s of the module-level Router declarations of `kinds` in `norm`, plus those deferred
 * project imports name. The declarations are the statements classification wrote.
 */
function nativeRouterDeclarationKeys(
  norm: Pick<NormProject, "files">,
  kinds: ReadonlySet<string>,
  deferredProjectImports: readonly DeferredProjectImportResolutionV1[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const row of deferredProjectImports) {
    if (row.imported === null || row.declaration === null || row.targetLocalName === null) continue;
    if (kinds.has(row.declaration.kind)) {
      keys.add(canonicalDeclKey({ modulePath: row.target.path, localName: row.targetLocalName }));
    }
  }
  for (const file of norm.files) {
    for (const statement of moduleStatements(file.nf)) {
      if (!kinds.has(statement.kind)) continue;
      const names = declarationLocalNames(statement);
      if (names.length === 1)
        keys.add(canonicalDeclKey({ modulePath: file.path, localName: names[0]! }));
    }
  }
  return keys;
}

/** Exact Router query declarations whose reads the query census and Router tree later project. */
function nativeRouterQueryDeclarationKeys(
  norm: Pick<NormProject, "files">,
  deferredProjectImports: readonly DeferredProjectImportResolutionV1[] = [],
): ReadonlySet<string> {
  return nativeRouterDeclarationKeys(norm, ROUTER_QUERY_DECLARATION_KINDS, deferredProjectImports);
}

/** Exact Router action declarations retained as opaque authored values. */
function nativeRouterActionDeclarationKeys(
  norm: Pick<NormProject, "files">,
  deferredProjectImports: readonly DeferredProjectImportResolutionV1[] = [],
): ReadonlySet<string> {
  return nativeRouterDeclarationKeys(norm, ROUTER_ACTION_DECLARATION_KINDS, deferredProjectImports);
}

/**
 * Exact component-body bindings initialized by a `useAction(actionRoot)` call: the call is the
 * whole initializer of a `VarDecl` its module-level component owns, and its argument names a
 * module-level Router action declaration. Keep ownership separate from immutability so event
 * admission can refuse an authenticated mutable invoker without treating an ordinary factory
 * result as a Router-owned handler.
 */
function nativeRouterActionInvokerBindingKeys(
  view: NativeFactsViewV1,
  norm: Pick<NormProject, "files">,
  actions: ReadonlySet<string>,
): Readonly<{
  authenticated: ReadonlySet<string>;
  immutable: ReadonlySet<string>;
}> {
  const authenticated = new Set<string>();
  const immutable = new Set<string>();
  for (const file of norm.files) {
    // A `useAction` binding lives in a module-level component body.
    if (!moduleStatements(file.nf).some((statement) => ComponentDecl.is(statement))) continue;
    const actionArguments = new Map(
      view
        .argumentSites(file.path)
        .filter((row) => row.role === "action" && row.index === 0)
        .map((row) => [row.call.join("."), row.target] as const),
    );
    for (const call of view.calls(file.path)) {
      if (
        call.native?.kind !== "native" ||
        call.native.package !== "@solidjs/router" ||
        call.native.export !== "useAction" ||
        !call.native.declaration ||
        call.occurrence.length < 3 ||
        call.owner.length !== 1 ||
        call.owner[0] !== call.occurrence[0]
      )
        continue;
      const action = actionArguments.get(call.occurrence.join("."));
      if (
        action?.kind !== "decl" ||
        action.within.length !== 0 ||
        !actions.has(canonicalDeclKey(action.key))
      )
        continue;
      const occurrence = nodeAtPath(file.nf, call.occurrence);
      const bodyDeclaration = nodeAtPath(file.nf, call.occurrence.slice(0, -1));
      const component = nodeAtPath(file.nf, call.occurrence.slice(0, 1));
      // CollectionDecl cannot reach here (the occurrence is a component-body useAction(...) call).
      if (
        occurrence === undefined ||
        !Call.is(occurrence) ||
        bodyDeclaration === undefined ||
        !VarDecl.is(bodyDeclaration) ||
        VarDecl.init(bodyDeclaration) !== occurrence ||
        component === undefined ||
        !ComponentDecl.is(component)
      )
        continue;
      const binding = VarDecl.target(bodyDeclaration);
      if (!Ident.is(binding)) continue;
      const target: BodyDeclTarget = {
        kind: "body-decl",
        component: { modulePath: file.path, localName: ComponentDecl.name(component) },
        localName: Ident.name(binding),
      };
      const key = captureTargetCanonicalKey(target);
      authenticated.add(key);
      if (VarDecl.declKind(bodyDeclaration) === "const") immutable.add(key);
    }
  }
  return Object.freeze({ authenticated, immutable });
}

/** Service projection of the staged v4 project; the selected v3 shape stays unchanged. */
export interface DerivedStyledProject extends Omit<DerivedProject, "id"> {
  readonly id: StyledProjectId;
  readonly stylesheet: StyledNormProject["stylesheet"];
  readonly candidateHarvest: StyledNormProject["candidateHarvest"];
}

/**
 * One entity name visible at a source path.
 * `owningPath` is the file that declares the entity; the visible name is a
 * local or an import alias.
 */
export interface ProjectEntityBinding {
  readonly owningPath: string;
  readonly statement: EntityStatement;
}

/**
 * Full-project, path-aware expansion context. Built from the
 * Session's already-derived project — never from `checkpointText()` / main-only.
 */
export interface ProjectExpansionContext {
  readonly projectId: ModuleProjectId;
  /**
   * Lexical entity environment at every committed source path. Inner key is the
   * name visible at that path; `owningPath` identifies the declaration.
   */
  readonly entitiesBySourcePath: ReadonlyMap<string, ReadonlyMap<string, ProjectEntityBinding>>;
  /** Every committed top-level declaration name → sorted owning project paths. */
  readonly occupiedNames: ReadonlyMap<string, readonly string[]>;
}

/** Reconstruct an entity statement from a DeclIndex key, or null if not an entity. */
function entityBindingAt(project: DerivedProject, key: DeclKey): ProjectEntityBinding | null {
  const file = project.files.find((entry) => entry.path === key.modulePath);
  if (!file) return null;
  const node = file.module.entityNodes.get(key.localName);
  if (!node) return null;
  const statement = entityStatementFromNode(key.localName, node);
  if (!statement) return null;
  return { owningPath: key.modulePath, statement };
}

/**
 * Resolve the entity binding visible under `name` at `modulePath` using the
 * project's path/import model (local shadows import — same order as
 * {@link resolveBinding}'s decl layers, without language/component layers which
 * never introduce entities). A name with no local and no import is unbound.
 */
function resolveEntityAtPath(
  project: DerivedProject,
  declIndex: DeclIndex,
  modulePath: string,
  name: string,
): ProjectEntityBinding | null {
  // Local wins over import (innermost last in resolveBinding).
  const localKey = declIndex.locals.get(modulePath)?.get(name);
  if (localKey !== undefined) return entityBindingAt(project, localKey);

  const importKey = declIndex.imports.get(modulePath)?.get(name);
  if (importKey !== undefined) return entityBindingAt(project, importKey);

  return null;
}

/** All entity declaration names present anywhere in the project (for resolution fan-out). */
function projectEntityNames(project: DerivedProject): string[] {
  const names = new Set<string>();
  for (const { module } of project.files) {
    for (const name of module.entityNodes.keys()) names.add(name);
  }
  // Import aliases may differ from the exported local name; also consider every
  // import local that resolves to an entity so aliased names surface.
  for (const { imports } of project.files) {
    for (const binding of imports) names.add(binding.local);
  }
  return [...names];
}

/**
 * Occupied top-level declaration names across every file: functions, entities,
 * views, components, and app-state. Paths per name are
 * sorted deterministically so same-named privates in different files both survive.
 */
export function projectOccupiedNames(
  project: DerivedProject,
): ReadonlyMap<string, readonly string[]> {
  const acc = new Map<string, string[]>();
  const add = (name: string, path: string): void => {
    const paths = acc.get(name);
    if (paths) paths.push(path);
    else acc.set(name, [path]);
  };
  const files = nativeSolidResolutionOf(project.files);
  for (const { path, module } of project.files) {
    for (const name of module.fnNodes.keys()) add(name, path);
    for (const name of module.entityNodes.keys()) add(name, path);
    for (const name of module.componentNodes.keys()) add(name, path);
    for (const binding of nativeSolidAuthoredBindingsInModule(files, path, module.nf)) {
      add(binding.name, path);
    }
  }
  const out = new Map<string, readonly string[]>();
  const names = [...acc.keys()].sort(canonicalBytewiseCompare);
  for (const name of names) {
    const paths = acc.get(name)!;
    out.set(name, Object.freeze([...paths].sort(canonicalBytewiseCompare)));
  }
  return out;
}

/**
 * Build the full-project expansion context from an already-derived project
 * Pure over `project` — no Session mutation, no source envelopes.
 */
export function buildProjectExpansionContext(project: DerivedProject): ProjectExpansionContext {
  const declIndex = buildDeclIndex(
    project.files.map((file) => ({
      path: file.path,
      module: file.module.nf,
      imports: file.imports.map((binding) => ({
        local: binding.local,
        imported: binding.imported,
        specifier: binding.specifier,
      })),
    })),
  );
  const candidateNames = projectEntityNames(project);
  const entitiesBySourcePath = new Map<string, ReadonlyMap<string, ProjectEntityBinding>>();

  for (const { path } of project.files) {
    const bindings = new Map<string, ProjectEntityBinding>();
    for (const name of candidateNames) {
      const binding = resolveEntityAtPath(project, declIndex, path, name);
      if (binding) bindings.set(name, binding);
    }
    entitiesBySourcePath.set(path, bindings);
  }

  return {
    projectId: project.id,
    entitiesBySourcePath,
    occupiedNames: projectOccupiedNames(project),
  };
}

/** Wire-v2 export flag on a normalized top-level declaration. */
function isExportedDecl(node: NormNode): boolean {
  return node.exported === true;
}

/** Top-level FuncDecl / VarDecl name → exported? */
function topLevelExportFlags(module: DerivedModule): Map<string, boolean> {
  const flags = new Map<string, boolean>();
  for (const child of moduleStatements(module.nf)) {
    if (FuncDecl.is(child)) {
      flags.set(FuncDecl.name(child), isExportedDecl(child));
    } else if (VarDecl.is(child)) {
      for (const name of bindingNames(VarDecl.target(child))) {
        flags.set(name, isExportedDecl(child));
      }
    } else if (InlineServerCallableDecl.is(child)) {
      // InlineServerFunction cannot reach here (an expression, never a module statement).
      flags.set(InlineServerCallableDecl.name(child), isExportedDecl(child));
    } else if (isActionDecl(child) || isQueryDecl(child)) {
      const name = CoreActionDecl.is(child)
        ? CoreActionDecl.name(child)
        : RouterDeclaration.name(child);
      flags.set(name, isExportedDecl(child));
    } else if (ComponentDecl.is(child)) {
      // Component definitions: named, hashed `exported` flag.
      flags.set(ComponentDecl.name(child), isExportedDecl(child));
    }
  }
  return flags;
}

/** Optional derive inputs. */
export type DeriveProjectOptions = {
  readonly templateFill?: ProjectOperationsDerivationV1;
  /** Explicit immutable artifact identity pins; never ambient process state. */
  readonly artifactPins?: ArtifactPins;
  /**
   * HTTP handler functions of route files (the retained inventory's roots): analyzed server
   * entry roots of the executable projection. Read only with `artifactPins`.
   */
  readonly httpRoots?: readonly { readonly modulePath: string; readonly localName: string }[];
  /** `data.database.commit`: the project default of a function without a directive. */
  readonly defaultCommit?: "autocommit";
  /** `admission.effectsAnalysis`; absent is on. */
  readonly effectsAnalysis?: boolean;
  /**
   * Classified named-export membership for author-importable `karst/`
   * packages. Absent is fail-closed: the specifier roster alone does not admit
   * a name.
   */
  readonly authorImportableMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Exact component-only subset used by JSX tag resolution. */
  readonly solidCatalogMembership?: {
    readonly packageSpecifier: string;
    readonly componentNames: readonly string[];
  };
  /** Effective auto-repair for the import roster; absent is off. */
  readonly autoRepair?: boolean;
  /** Program JSX ambient names (`NormalizeProjectOptions.programAmbient`); absent is off. */
  readonly programAmbient?: NormalizeProjectOptions["programAmbient"];
  /**
   * Authored Node builtin import policy; absent refuses. The project gate
   * supplies it from its admission configuration; re-reads of admitted source pass `"admitted"`.
   */
  readonly nodeBuiltinImports?: NormalizeProjectOptions["nodeBuiltinImports"];
  /** The admission configuration's database engine (`NormalizeProjectOptions.databaseEngine`). */
  readonly databaseEngine?: NormalizeProjectOptions["databaseEngine"];
  /** The URL import rule (`NormalizeProjectOptions.urlImports`); absent is not checked. */
  readonly urlImports?: NormalizeProjectOptions["urlImports"];
  /** A re-read of admitted source (`NormalizeProjectOptions.rereadAdmitted`): no placement check. */
  readonly rereadAdmitted?: true;
  /**
   * The admission configuration's `routing`; undefined, no route directory. The shared admission
   * projects routes from it, and normalization reads it to treat the HTTP handlers of route files
   * as server entry roots for server-only import placement. Every caller that passes options
   * states it.
   */
  readonly routing: RoutingConfigurationV1 | undefined;
  /** The project scope of file-route ids; file pages require it. */
  readonly projectScope?: string;
  /**
   * The source owner's catalog record resolver (`NormalizeProjectOptions.catalogRecords`).
   * Optional only for `deriveProject` and `deriveStyledProject`, which no service path calls:
   * absent, the source names no record. Every other entry that normalizes text requires it.
   */
  readonly catalogRecords?: CatalogRecordResolverV1;
};

/**
 * Normalization projects no routes. It reads `routing` only to treat route-file HTTP handlers as
 * server entry roots (`NormalizeProjectOptions.routing`); absent, no module is a route file.
 */
export type NormalizeForDeriveOptions = LoweredForDeriveOptions & {
  /** The source owner's catalog record resolver, over the digests the parsed texts name. */
  readonly catalogRecords: CatalogRecordResolverV1;
};

/** Derive options without the record resolver: checks that read already-normalized NF. */
export type LoweredForDeriveOptions = Omit<
  DeriveProjectOptions,
  "routing" | "projectScope" | "catalogRecords"
> & {
  readonly routing?: NormalizeProjectOptions["routing"];
};

/** Semantic derivation projects no executable routes; its `routing` reaches normalization only. */
type ColdSemanticDeriveOptions = Omit<
  DeriveProjectOptions,
  "artifactPins" | "routing" | "projectScope" | "catalogRecords"
> & {
  readonly routing?: NormalizeProjectOptions["routing"];
  /** The source owner's catalog record resolver, over the digests the parsed texts name. */
  readonly catalogRecords: CatalogRecordResolverV1;
  /**
   * With `autoRepair`, stop after normalization succeeds and throw
   * `AuthoringRepairsRequiredV1` when it recorded any repair. The caller edits
   * the agent's source and derives the repaired paths again.
   */
  readonly reportAuthoringRepairs?: boolean;
  /**
   * With `reportAuthoringRepairs`, canonical print of the files
   * this change replaces, over the normalized agent bytes. It returns only the
   * files whose printed text differs from their bytes; any row stops
   * derivation like a repair does.
   */
  readonly authoringReprint?: (norm: NormProject) => ReadonlyMap<string, AuthoringReprintedFileV1>;
  /**
   * A bounded derivation's answer for imports of modules outside `files`: deferred rows and the
   * exact unchanged modules type, classification and retained-callable closure analysis read.
   */
  readonly resolveOutsideImports?: NormalizeProjectOptions["resolveOutsideImports"];
  /** A bounded derivation's answer for the modules outside `files` that export a value name. */
  readonly outsideExportOwners?: NormalizeProjectOptions["outsideExportOwners"];
  /** A bounded derivation's every current module outside `files` (KST_SERVER_FUNCTION_INVALID placement). */
  readonly outsideModules?: NormalizeProjectOptions["outsideModules"];
  /** A bounded derivation's complete project path set: import targets resolve and spell against it. */
  readonly fullProjectPaths?: ProjectPathLookup;
  readonly observeParseVisit?: (
    visit: Readonly<{
      kind: "normalization" | "normalization-probe";
      path: string;
    }>,
  ) => void;
};

/**
 * The server tier's specifier policy: **permissive**, any specifier (decision 1
 * — no allow-list; the trust tier is policy, not a switch). `node:`
 * builtins are decided earlier by `nodeBuiltinImports` (KST_NODE_BUILTIN_IMPORT),
 * not here. The roster question — is this
 * package actually resolvable where the version runs — belongs to the publisher,
 * which owns the link set, not to normalization, which cannot see it.
 *
 * **Publisher, not normalize, owns the link set.** A server-tier file may
 * import a package; normalization admits it, and publication closes the native
 * ESM graph against the executed roster. An undeclared package refuses at
 * publish (KST_IMPORT_NOT_DIRECT_DEPENDENCY), a release package with no server copy KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE, and an
 * unavailable entry KST_SERVER_MODULE_UNAVAILABLE. There is no path on which the import is admitted and then
 * quietly does nothing.
 */
const serverTierAdmitsAnySpecifier = (): boolean => true;

/**
 * The client vehicle's specifier policy (no allow-list).
 * Before the executor field was removed this seam was supplied only when the project's
 * `executor` resolved to `"solid"`; with one client backend it is supplied
 * always, so a client-tier file's non-project import is no longer KST_UNRESOLVED_IMPORT.
 * Relative specifiers never reach here — rule 3's existence half refuses them
 * first.
 *
 * Exported because every path that re-normalizes an already-admitted project
 * (format-4 rematerialize, replay's WAL fold) must supply the SAME seam derive
 * supplies. Omitting it there would refuse on replay exactly the import
 * admission accepted, which is the disagreement this stage exists to remove.
 */
export const admitsVehicleSpecifier = (): boolean => true;

/**
 * The one normalization option projection shared by fresh and retained-NF derive, without the
 * record resolver: a parse adds its owner's (`NormalizeProjectOptions.catalogRecords`).
 */
export function normalizeOptionsForDerive(
  options?: LoweredForDeriveOptions,
): LoweredProjectOptionsV1 {
  return {
    // Normalization knows no executor tier, so it defers only an ambient root that some default
    // tier admits as a global (`process`, `window`); later checks judge its placement. An ambient
    // root no tier holds (`require`) refuses as unbound, so no accepted module reads it (#1243).
    isDeferredCapabilityNamespace: (name: string): boolean =>
      isAmbientAuthorityNamespaceName(name) &&
      (NODE_ESM_INTRINSICS.has(name) || isPinnedOpenClientAmbientName(name)),
    admitsServerTierSpecifier: serverTierAdmitsAnySpecifier,
    // The client vehicle admits any non-project specifier, and
    // with one client backend every client project is on it, so this seam is unconditional.
    admitsVehicleSpecifier,
    ...(options?.authorImportableMembership === undefined
      ? {}
      : { authorImportableMembership: options.authorImportableMembership }),
    ...(options?.autoRepair === true ? { autoRepair: true } : {}),
    ...(options?.programAmbient === undefined ? {} : { programAmbient: options.programAmbient }),
    ...(options?.nodeBuiltinImports === undefined
      ? {}
      : { nodeBuiltinImports: options.nodeBuiltinImports }),
    ...(options?.databaseEngine === undefined ? {} : { databaseEngine: options.databaseEngine }),
    ...(options?.urlImports === undefined ? {} : { urlImports: options.urlImports }),
    ...(options?.rereadAdmitted === true ? { rereadAdmitted: true as const } : {}),
    ...(options?.routing === undefined ? {} : { routing: options.routing }),
  };
}

/** Fail closed before any retained-NF admission when owned source paths diverge. */
function retainedSourceJoin(
  sources: ProjectSource,
  norm: NormProject,
): ReadonlyMap<string, string> {
  const sourceByPath = new Map<string, string>();
  const duplicateSourcePaths = new Set<string>();
  for (const source of sources) {
    if (sourceByPath.has(source.path)) duplicateSourcePaths.add(source.path);
    else sourceByPath.set(source.path, source.source);
  }
  if (duplicateSourcePaths.size > 0) {
    const path = [...duplicateSourcePaths].sort(canonicalBytewiseCompare)[0]!;
    throw new Error(
      `deriveProject: duplicate source path in retained-NF join ${JSON.stringify(path)}`,
    );
  }

  const normPaths = new Set<string>();
  const duplicateNormPaths = new Set<string>();
  for (const file of norm.files) {
    if (normPaths.has(file.path)) duplicateNormPaths.add(file.path);
    else normPaths.add(file.path);
  }
  if (duplicateNormPaths.size > 0) {
    const path = [...duplicateNormPaths].sort(canonicalBytewiseCompare)[0]!;
    throw new Error(
      `deriveProject: duplicate normal-form path in retained-NF join ${JSON.stringify(path)}`,
    );
  }

  const missing = [...normPaths]
    .filter((path) => !sourceByPath.has(path))
    .sort(canonicalBytewiseCompare);
  const extra = [...sourceByPath.keys()]
    .filter((path) => !normPaths.has(path))
    .sort(canonicalBytewiseCompare);
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      "deriveProject: retained-NF path-set mismatch " +
        `(missing source paths: ${JSON.stringify(missing)}; extra source paths: ${JSON.stringify(extra)})`,
    );
  }
  return sourceByPath;
}

/**
 * Normalization of the agent's bytes succeeded under effective
 * auto-repair and recorded these repairs. Derivation stopped before module
 * derivation so the caller can apply them as span edits.
 */
export class AuthoringRepairsRequiredV1 extends Error {
  constructor(
    readonly rewrites: readonly ProjectRewrite[],
    /** Auto-reprinted files, which replace span repairs of the same path. */
    readonly reprinted: ReadonlyMap<string, AuthoringReprintedFileV1> = new Map(),
  ) {
    super(
      `authoring repairs required in ${[
        ...new Set([...rewrites.map((row) => row.path), ...reprinted.keys()]),
      ].join(", ")}`,
    );
    this.name = "AuthoringRepairsRequiredV1";
  }
}

/** One file's canonical print and the internal form it was printed from. */
export interface AuthoringReprintedFileV1 {
  readonly text: string;
  readonly nfId: string;
}

/**
 * Whole-project derive: `normalizeProjectModules` once, then per-file module walk on
 * the already content-addressed NFs (no second normalize/hash stack).
 */
export async function deriveProject(
  files: ProjectSource,
  options?: DeriveProjectOptions,
): Promise<DerivedProject> {
  return deriveProjectWithMode(
    files,
    options,
    options?.catalogRecords ?? NO_CATALOG_RECORDS_V1,
    false,
  );
}

/** Package-private oracle entry: source facts only, before artifact pins. */
export async function deriveColdSemanticProject(
  files: ProjectSource,
  options: ColdSemanticDeriveOptions,
): Promise<DerivedProject> {
  if (Reflect.has(options, "artifactPins")) {
    throw new TypeError("cold semantic derivation cannot accept artifact pins");
  }
  return deriveProjectWithMode(files, options, options.catalogRecords, true);
}

/**
 * Recompute the project-sensitive retained-callable overlay from already
 * normalized files. Callers select the files whose closures root the analysis and, in `support`,
 * the files those closures read but do not root there (the roots' outgoing import closure); no
 * source parsing or module derivation occurs here.
 */
export function retainedCallableClosuresForDerivedProjectV1(
  project: Pick<DerivedProject, "files">,
  view: NativeFactsViewV1,
  support: Pick<DerivedProject, "files">["files"] = [],
): ReadonlyMap<
  string,
  Extract<
    ClosureAnalysisResult,
    {
      readonly status: "admitted";
      readonly disposition: "retained-compiled";
    }
  >
> {
  const files = project.files.map((file) => normalizedSourceFileForDerivedV1(file));
  const supportFiles = support.map((file) => normalizedSourceFileForDerivedV1(file));
  // Router query, action and invoker keys name declarations any analyzed closure may reach.
  const norm = { files: supportFiles.length === 0 ? files : [...files, ...supportFiles] };
  const nativeRouterQueryDeclKeys = nativeRouterQueryDeclarationKeys(norm);
  const nativeRouterActions = nativeRouterActionDeclarationKeys(norm);
  const nativeRouterActionInvokerBindings = nativeRouterActionInvokerBindingKeys(
    view,
    norm,
    nativeRouterActions,
  );
  const result = deriveRetainedCallableFacts({
    // Each binding carries its resolution, as the parse-time index reads it (#1060).
    files: files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: resolvedImportBindingsV1(file),
    })),
    ...(supportFiles.length === 0
      ? {}
      : {
          supportFiles: supportFiles.map((file) => ({
            path: file.path,
            module: file.nf,
            imports: resolvedImportBindingsV1(file),
          })),
        }),
    projectFacts: {
      isCapabilityNamespace: isAmbientAuthorityNamespaceName,
      isProjectedAmbientName: (name) => NODE_ESM_INTRINSICS.has(name),
      isNativeRouterQueryTarget: (target) =>
        nativeRouterQueryDeclKeys.has(canonicalDeclKey(target)),
      isNativeRouterActionTarget: (target) => nativeRouterActions.has(canonicalDeclKey(target)),
      isNativeRouterActionInvokerTarget: (target) =>
        nativeRouterActionInvokerBindings.immutable.has(captureTargetCanonicalKey(target)),
    },
  });
  if (result.status === "refused") {
    const diagnostic = result.refusal.diagnostic;
    throw new ViewStateError(
      liftedNodeAdmissionDiagnostic(
        "retained callable reclassification disagrees with the admitted project",
        {
          reason: diagnostic.reason,
          ...(diagnostic.code === "KST_INLINE_HANDLER_INVALID" && diagnostic.name !== undefined
            ? { name: diagnostic.name }
            : {}),
        },
      ),
    );
  }
  return result.retainedClosures;
}

async function deriveProjectWithMode(
  files: ProjectSource,
  options:
    | (Omit<DeriveProjectOptions, "routing"> & {
        readonly routing?: RoutingConfigurationV1 | undefined;
        readonly observeParseVisit?: ColdSemanticDeriveOptions["observeParseVisit"];
        readonly resolveOutsideImports?: ColdSemanticDeriveOptions["resolveOutsideImports"];
        readonly outsideExportOwners?: ColdSemanticDeriveOptions["outsideExportOwners"];
        readonly outsideModules?: ColdSemanticDeriveOptions["outsideModules"];
        readonly fullProjectPaths?: ProjectPathLookup;
        readonly reportAuthoringRepairs?: boolean;
        readonly authoringReprint?: ColdSemanticDeriveOptions["authoringReprint"];
      })
    | undefined,
  catalogRecords: CatalogRecordResolverV1,
  deferExecutableProjection: boolean,
): Promise<DerivedProject> {
  if (deferExecutableProjection && options?.artifactPins !== undefined) {
    throw new TypeError("cold semantic derivation cannot project executable artifacts");
  }
  // Normalization's answers for outside imports are the retained derivation's deferred rows and support.
  const deferredProjectImports: DeferredProjectImportResolutionV1[] = [];
  const deferredSupportFiles: NormFile[] = [];
  const resolveOutsideImports = options?.resolveOutsideImports;
  const norm = await normalizeProjectForDerive(
    files,
    resolveOutsideImports === undefined
      ? options
      : {
          ...options,
          resolveOutsideImports(path, imports) {
            const answer = resolveOutsideImports(path, imports);
            deferredProjectImports.push(...answer.rows);
            deferredSupportFiles.push(...answer.support);
            return answer;
          },
        },
    catalogRecords,
    deferExecutableProjection,
  );
  if (options?.reportAuthoringRepairs === true && options.autoRepair === true) {
    const reprinted =
      options.authoringReprint?.(norm) ?? new Map<string, AuthoringReprintedFileV1>();
    if (norm.rewrites.length > 0 || reprinted.size > 0) {
      throw new AuthoringRepairsRequiredV1(norm.rewrites, reprinted);
    }
  }
  return deriveProjectFromRetainedNormImpl(
    { sources: files, norm },
    resolveOutsideImports === undefined || options === undefined
      ? options
      : { ...options, deferredProjectImports, deferredSupportFiles },
    "trusted-owned",
    deferExecutableProjection,
  );
}

/**
 * Normalize complete project sources exactly as fresh derivation does (derive
 * options and refusal mapping), without analyzing or deriving. For admission
 * paths that need the project's normal form under production rules.
 */
export async function normalizeProjectSourcesForDerive(
  files: ProjectSource,
  options: NormalizeForDeriveOptions,
): Promise<NormProject> {
  return normalizeProjectForDerive(files, options, options.catalogRecords, false);
}

/**
 * Normalize some of a project's sources as a bounded derivation does: import targets resolve and
 * spell against `fullProjectPaths`, and imports of modules outside `files` are answered by
 * `resolveOutsideImports`, so bounded and full normalization issue the same NF.
 */
export async function normalizeBoundedProjectSourcesForDerive(
  files: ProjectSource,
  options: NormalizeForDeriveOptions & {
    readonly resolveOutsideImports: NonNullable<ColdSemanticDeriveOptions["resolveOutsideImports"]>;
    readonly outsideModules: NonNullable<ColdSemanticDeriveOptions["outsideModules"]>;
    readonly outsideExportOwners?: ColdSemanticDeriveOptions["outsideExportOwners"];
    readonly fullProjectPaths: ProjectPathLookup;
  },
): Promise<NormProject> {
  return normalizeProjectForDerive(
    files,
    { ...options, observeParseVisit: () => {} },
    options.catalogRecords,
    true,
  );
}

type NormalizeProjectForDeriveOptions =
  | (LoweredForDeriveOptions & {
      readonly observeParseVisit?: ColdSemanticDeriveOptions["observeParseVisit"];
      readonly resolveOutsideImports?: ColdSemanticDeriveOptions["resolveOutsideImports"];
      readonly outsideExportOwners?: ColdSemanticDeriveOptions["outsideExportOwners"];
      readonly outsideModules?: ColdSemanticDeriveOptions["outsideModules"];
      readonly fullProjectPaths?: ProjectPathLookup;
    })
  | undefined;

async function normalizeProjectForDerive(
  files: ProjectSource,
  options: NormalizeProjectForDeriveOptions,
  catalogRecords: CatalogRecordResolverV1,
  observeColdWork: boolean,
): Promise<NormProject> {
  const observeParseVisit = options?.observeParseVisit;
  const resolveOutsideImports = options?.resolveOutsideImports;
  const filled = projectTemplateFillNormalFormV1(files, options?.templateFill);
  if (filled !== undefined) {
    // A fill's normal form is not normalized again; its outside imports are asked from its nodes.
    if (resolveOutsideImports !== undefined) {
      const paths = new Set(filled.files.map((file) => file.path));
      for (const file of filled.files) {
        const imports = outsideImportsOfV1(
          file.path,
          file.nf,
          paths,
          options?.fullProjectPaths ?? paths,
        );
        if (imports.length > 0) resolveOutsideImports(file.path, imports);
      }
    }
    return filled;
  }
  const normalizeOptions: NormalizeProjectOptions = {
    ...normalizeOptionsForDerive(options),
    catalogRecords,
    ...(resolveOutsideImports === undefined ? {} : { resolveOutsideImports }),
    ...(options?.outsideExportOwners === undefined
      ? {}
      : { outsideExportOwners: options.outsideExportOwners }),
    ...(options?.outsideModules === undefined ? {} : { outsideModules: options.outsideModules }),
  };
  return observeColdWork && observeParseVisit !== undefined
    ? await normalizeProjectModulesForColdDerivation(
        files,
        normalizeOptions,
        (path) => observeParseVisit({ kind: "normalization", path }),
        (path) => observeParseVisit({ kind: "normalization-probe", path }),
        options?.fullProjectPaths,
      )
    : await normalizeProjectModules(files, normalizeOptions);
}

/**
 * Complete post-normalization derive path shared by trusted source output and
 * strict retained-NF ingress. Only the strict arm revalidates through graph's
 * wire admission; every source join and downstream gate is common.
 */
async function deriveProjectFromRetainedNormImpl(
  input: {
    readonly sources: ProjectSource;
    readonly norm: NormProject;
  },
  options:
    | (Omit<DeriveProjectOptions, "routing"> & {
        readonly routing?: RoutingConfigurationV1 | undefined;
        readonly observeParseVisit?: ColdSemanticDeriveOptions["observeParseVisit"];
        readonly deferredProjectImports?: readonly DeferredProjectImportResolutionV1[];
        readonly deferredSupportFiles?: readonly NormFile[];
      })
    | undefined,
  trust: "strict" | "trusted-owned",
  deferExecutableProjection = false,
): Promise<DerivedProject> {
  const files = input.sources;
  const norm = input.norm;
  const sourceByPath = retainedSourceJoin(files, norm);
  const deferredCapabilityOptions = normalizeOptionsForDerive(options);
  const isEmptyProject = norm.files.length === 0;

  // graph's wire-module admission intentionally has no empty module to
  // authenticate. The project service nevertheless has a sanctioned empty project
  // state, so admit that state by checking every remaining NormProject
  // invariant explicitly before continuing through the ordinary project gates.
  if (isEmptyProject) {
    if (norm.autofixCount !== 0) {
      throw new Error("deriveProject: empty normal form has non-zero autofix count");
    }
  }

  const derivedFiles: Array<{
    path: string;
    module: DerivedModule;
    imports: ReadonlyArray<ImportBinding>;
  }> = [];

  // Project-level ingress once for the whole set (honest normalizeProjectModules
  // fixpoint with import manifests threaded so cross-file refs resolve).
  // Per-file walks below never re-admit.
  if (!isEmptyProject && trust === "strict") {
    await admitWireProject(
      norm.files.map((f) => ({
        path: f.path,
        nf: f.nf,
        imports: f.imports,
      })),
      "internal",
      deferredCapabilityOptions,
    );
  }

  const resolvedProjectImports = norm.files.map((file) => ({
    path: file.path,
    imports: resolvedImportBindingsV1(file),
  }));
  const resolvedProjectImportsByPath = new Map(
    resolvedProjectImports.map((file) => [file.path, file.imports]),
  );
  const deferredDeclarations = [
    ...new Map(
      (options?.deferredProjectImports ?? []).map((row) => [
        `${row.target.path}\0${row.imported ?? "*"}`,
        row,
      ]),
    ).values(),
  ].flatMap((row) => {
    if (
      row.imported === null ||
      row.targetLocalName === null ||
      row.declaration === null ||
      row.declaration.kind === "TypeAliasDecl" ||
      row.declaration.kind === "InterfaceDecl"
    )
      return [];
    return [
      {
        modulePath: row.target.path,
        exportedName: row.imported,
        localName: row.targetLocalName,
        declaration: row.declaration,
        imports: resolvedImportBindingsV1(row.target),
      },
    ];
  });
  const retainedSupportByPath = new Map<string, NormFile>();
  const retainSupport = (file: NormFile): void => {
    if (resolvedProjectImportsByPath.has(file.path)) return;
    const prior = retainedSupportByPath.get(file.path);
    if (prior !== undefined && prior.nf.id !== file.nf.id) {
      throw new TypeError(`deferred retained owner module disagrees at ${file.path}`);
    }
    retainedSupportByPath.set(file.path, file);
  };
  for (const row of options?.deferredProjectImports ?? []) retainSupport(row.target);
  for (const file of options?.deferredSupportFiles ?? []) retainSupport(file);
  // The change being derived may have removed what a support module imports. That import is marked
  // unresolved: it binds no declaration in the index, and closure analysis takes it as an external
  // import (`resolvedImportLocalPredicate`) rather than refusing. The change still refuses through
  // the project type check and that module's own re-derivation.
  const supportModules = new Map<string, NormNode>([
    ...norm.files.map((file) => [file.path, file.nf] as const),
    ...[...retainedSupportByPath.values()].map((file) => [file.path, file.nf] as const),
  ]);
  const supportFiles = [...retainedSupportByPath.values()].map((file) => ({
    path: file.path,
    module: file.nf,
    imports: resolvedImportBindingsV1(file).map((binding) => ({
      ...binding,
      resolved: binding.resolved && declImportResolves(file.path, binding, supportModules),
    })),
  }));
  // Support modules join the index so closure analysis follows a reached callable's own imports
  // past the first hop (#1061). The canonical retained derivation below reuses this index.
  const declIndex = buildDeclIndex(
    [
      ...norm.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: resolvedProjectImportsByPath.get(file.path)!,
      })),
      ...supportFiles,
    ],
    deferredDeclarations.filter((row) => !retainedSupportByPath.has(row.modulePath)),
  );
  const nativeRouterQueryDeclKeys = nativeRouterQueryDeclarationKeys(
    norm,
    options?.deferredProjectImports,
  );
  const nativeRouterActions = nativeRouterActionDeclarationKeys(
    norm,
    options?.deferredProjectImports,
  );
  // Normalized and support modules: a `useAction` argument resolves through either.
  const nativeRouterActionInvokerBindings = nativeRouterActionInvokerBindingKeys(
    nativeFactsViewV1({
      files: [...norm.files, ...retainedSupportByPath.values()].map((file) => ({
        path: file.path,
        module: { nf: file.nf },
      })),
    }),
    norm,
    nativeRouterActions,
  );

  // Capture planning runs before the ambient-authority gate. Injected-only code defers ambient
  // roots to that gate; closure analysis applies the deferral to injected-only code alone.
  // Deferral is not a grant: each downstream gate remains authoritative.
  const isCapabilityNamespace = (name: string): boolean => isAmbientAuthorityNamespaceName(name);

  const canonicalRetainedCallables = deriveRetainedCallableFacts({
    files: norm.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: resolvedProjectImportsByPath.get(file.path)!,
    })),
    externalExports: deferredDeclarations,
    supportFiles,
    index: declIndex,
    projectFacts: {
      isCapabilityNamespace,
      isProjectedAmbientName: (name) => NODE_ESM_INTRINSICS.has(name),
      isNativeRouterQueryTarget: (target) =>
        nativeRouterQueryDeclKeys.has(canonicalDeclKey(target)),
      isNativeRouterActionTarget: (target) => nativeRouterActions.has(canonicalDeclKey(target)),
      isNativeRouterActionInvokerTarget: (target) =>
        nativeRouterActionInvokerBindings.immutable.has(captureTargetCanonicalKey(target)),
    },
  });
  if (canonicalRetainedCallables.status === "refused") {
    const diagnostic = canonicalRetainedCallables.refusal.diagnostic;
    throw new ViewStateError(
      liftedNodeAdmissionDiagnostic(
        "canonical retained callable derivation disagrees with the admitted project",
        {
          reason: diagnostic.reason,
          ...(diagnostic.code === "KST_INLINE_HANDLER_INVALID" && diagnostic.name !== undefined
            ? { name: diagnostic.name }
            : {}),
        },
      ),
    );
  }

  // A closure's reached callable may live in a support module, so its imports bind there as
  // they do when that module is derived (#1481).
  const closureImports = [
    ...resolvedProjectImports,
    ...supportFiles.map((file) => ({ path: file.path, imports: file.imports })),
  ];
  for (const file of norm.files) {
    const source = sourceByPath.get(file.path);
    if (source === undefined) {
      throw new Error(`deriveProject: missing source for path ${JSON.stringify(file.path)}`);
    }
    // Declaration spans index `source` by normalization's own occurrences; a file normalization
    // did not issue for exactly this text has none to index by.
    const authoredOccurrences = authenticatedAuthoredSourceOccurrencesOf(file);
    if (authoredOccurrences === null || authenticatedAuthoredSourceTextOf(file) !== source) {
      throw Object.assign(
        new Error(
          `deriveProject: file ${JSON.stringify(file.path)} has no authenticated authored occurrences` +
            (authoredOccurrences === null ? "" : " for its source text"),
        ),
        { code: "KST_MODULE_DERIVATION_INVARIANT_BROKEN", fault: "system" as const },
      );
    }
    const derivedFile = {
      path: file.path,
      module: await deriveModuleFromNorm(source, file.nf, file.path, {
        authoredOccurrences,
        ...(options?.observeParseVisit === undefined
          ? {}
          : {
              // Lift naming re-lowers a printed snippet: normalization's own probe.
              observeParse: () =>
                options.observeParseVisit!({ kind: "normalization-probe", path: file.path }),
            }),
        // Thread import locals so lifted free-ref scope includes aliases (KST_INLINE_HANDLER_INVALID).
        imports: resolvedProjectImportsByPath.get(file.path)!,
        declIndex,
        isCapabilityNamespace,
        isNativeRouterQueryBinding: (target) =>
          nativeRouterQueryDeclKeys.has(canonicalDeclKey(target)),
        isNativeRouterActionBinding: (target) => nativeRouterActions.has(canonicalDeclKey(target)),
        isNativeRouterActionInvokerBinding: (target) =>
          nativeRouterActionInvokerBindings.immutable.has(captureTargetCanonicalKey(target)),
        isNativeRouterActionInvokerOwnerBinding: (target) =>
          nativeRouterActionInvokerBindings.authenticated.has(captureTargetCanonicalKey(target)),
        projectImports: closureImports,
        canonicalRetainedClosures: canonicalRetainedCallables.retainedClosures,
      }),
      imports: file.imports,
    };
    NORMALIZED_SOURCE_FILE.set(derivedFile, file);
    derivedFiles.push(derivedFile);
  }

  const id = await projectIdOf(norm);
  let project: DerivedProject = {
    files: Object.freeze(derivedFiles),
    id,
    autofixCount: norm.autofixCount,
    rewrites: norm.rewrites,
  };
  if (options?.artifactPins === undefined && !deferExecutableProjection) {
    const serverQueryFile = norm.files.find((file) =>
      moduleStatements(file.nf).some((statement) => statement.kind === "RouterServerQueryDecl"),
    );
    if (serverQueryFile !== undefined)
      throw new NativeRouterQueryProjectionError(serverQueryFile.path);
  }
  if (options?.artifactPins !== undefined) {
    // Complete-project derivation, then the SHARED admission — the same function
    // `buildPartitionedVersionArtifact` runs on the publish side, so the gate and the publisher cannot silently disagree.
    // Both collections are attached unconditionally, INCLUDING when empty:
    // "derived, none declared" and "never derived" are different facts.
    const view = nativeFactsViewV1(project);
    const paths = norm.files.map((file) => file.path);
    const routing = nativeRouteRoutingOfProjectV1(
      view,
      paths,
      options.routing,
      options.projectScope,
    );
    const executable = await projectExecutableProjectionV1({
      sources: files,
      normalizedProject: norm,
      derivedProject: project,
      view,
      declarationIndex: declIndex,
      pins: options.artifactPins,
      routing,
      routes: nativeRouteProjectionV1({ view, paths, ...routing }),
      ...(options.httpRoots === undefined ? {} : { httpRoots: options.httpRoots }),
      defaultCommit: options.defaultCommit,
      ...(options.effectsAnalysis === undefined
        ? {}
        : { effectsAnalysis: options.effectsAnalysis }),
    });
    project = {
      ...project,
      ...executable,
    };
  }

  return project;
}

/**
 * Derive the staged stylesheet-bearing project from graph-normalized input.
 * This is parallel migration scaffolding: callers cannot select it through the
 * live session until the coordinated cutover.
 */
export async function deriveStyledProject(
  input: NormalizedProjectInput,
  provenance: {
    readonly origin: "session" | "end-user";
    readonly generationTier: "workspace-author" | "end-user";
  },
  options?: DeriveProjectOptions,
): Promise<DerivedStyledProject> {
  const styled = await normalizeProject(input, {
    ...normalizeOptionsForDerive(options),
    catalogRecords: options?.catalogRecords ?? NO_CATALOG_RECORDS_V1,
    ...provenance,
  });
  const norm: NormProject = {
    files: styled.files,
    autofixCount: styled.autofixCount,
    rewrites: styled.rewrites,
    classDegrades: [],
  };
  const derived = await deriveProjectFromRetainedNormImpl(
    { sources: input.modules, norm },
    options,
    "trusted-owned",
  );
  return {
    ...derived,
    id: styled.projectId,
    stylesheet: styled.stylesheet,
    candidateHarvest: styled.candidateHarvest,
  };
}

/**
 * Trusted source-normalization path. Call only for a NormProject produced from
 * these exact owned sources by the direct normalizeProjectModules path.
 */
export async function deriveProjectFromTrustedRetainedNorm(
  input: { readonly sources: ProjectSource; readonly norm: NormProject },
  options?: DeriveProjectOptions,
): Promise<DerivedProject> {
  return deriveProjectFromRetainedNormImpl(input, options, "trusted-owned");
}

/**
 * Strict retained-NF ingress for callers without trusted source provenance.
 * Revalidates the retained graph before any downstream derivation.
 */
export async function deriveProjectFromRetainedNorm(
  input: { readonly sources: ProjectSource; readonly norm: NormProject },
  options?: DeriveProjectOptions,
): Promise<DerivedProject> {
  return deriveProjectFromRetainedNormImpl(input, options, "strict");
}

/** One row of the wire export table — an exported top-level name and its file. */
export interface ProjectExportRow {
  readonly name: string;
  readonly path: string;
}

const byNameThenPath = (a: ProjectExportRow, b: ProjectExportRow): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The authoritative wire export table. The in-memory
 * `exported` flag is hashed and represented by WireModule v2. A
 * The accepted-project snapshot carries this explicit project table because it
 * correlates each exported name with its defining path. Every top-level
 * exported declaration — function, var (view/entity), and the four app-state
 * kinds — contributes one row.
 * Rows are sorted `(name, path)` for a deterministic, byte-stable wire. Two
 * modules may export one name, so `path` orders rows of equal name.
 */
export function projectExportRows(project: DerivedProject): ProjectExportRow[] {
  const rows: ProjectExportRow[] = [];
  for (const { path, module } of project.files) {
    for (const [name, exported] of topLevelExportFlags(module)) {
      if (exported) rows.push({ name, path });
    }
  }
  return rows.sort(byNameThenPath);
}

/** Project files in canonical (lexicographic path) order — the determinism the
 *  wire `files` array requires, independent of checkpoint/derive insertion order. */
export function projectFilesSorted(project: DerivedProject): DerivedProject["files"] {
  return [...project.files].sort((a, b) => byPath(a.path, b.path));
}

/** Top-level decl name for a Module child (FuncDecl / VarDecl / ComponentDecl /
 *  app-state/server/query decl). */
function declBindsName(node: NormNode, name: string): boolean {
  return declarationLocalNames(node).includes(name);
}

/** Find the top-level Module child declaring `bareName`, if any. */
function findTopLevelDecl(module: DerivedModule, bareName: string): NormNode | null {
  for (const child of moduleStatements(module.nf)) {
    if (declBindsName(child, bareName)) return child;
  }
  return null;
}

/**
 * The exported top-level declaration an import of `imported` binds in `module`, or null. A default
 * import binds the module's default declaration, whatever its name.
 */
function importedTopLevelDecl(module: DerivedModule, imported: string): NormNode | null {
  if (imported === DEFAULT_EXPORT_NAME) {
    const name = defaultExportLocalNameV1(module.nf);
    return name === undefined ? null : findTopLevelDecl(module, name);
  }
  const declaration = findTopLevelDecl(module, imported);
  return declaration?.exported === true ? declaration : null;
}

// ---------------------------------------------------------------------------
// Element-tag resolution ladder
// ---------------------------------------------------------------------------

/** The injected catalog membership predicate the resolution ladder consults —
 *  the structural roster surface, never `@karst/catalog` imported directly. */
export interface CatalogRoster {
  has(component: string): boolean;
}

/** How an element tag resolves under the pinned ladder (platform rung first). */
export type ComponentResolution =
  | {
      readonly kind: "component";
      readonly path: string;
      readonly exported: boolean;
    }
  /** The closed platform control-flow set (`Show`/`For`) — resolves ahead of everything. */
  | { readonly kind: "platform" }
  /**
   * The generated-membership rung: exact
   * `karst/catalog` import + `hasComponent(importedName)`. Streaming Tier-0
   * is roster/syntax only; real prop typing arrives at commitment via the
   * installed checker verdict.
   */
  | { readonly kind: "catalog-membership" }
  | { readonly kind: "intrinsic" }
  /** A lexical value component; the installed Solid verdict owns its JSX type. */
  | { readonly kind: "lexical-component" }
  /** An admitted installed value import; the checker owns JSX callability and props. */
  | { readonly kind: "installed-component" }
  | { readonly kind: "unknown" };

/**
 * Resolve an element tag under the pinned ladder —
 * ONE production authority used by helpers and session admission:
 *   platform → native intrinsic → file scope → explicit project imports
 *   → selected catalog import → admitted installed value import.
 *
 * Cross-file custom components are reachable only through an explicit import
 * binding in the referencing file (no global bare-name scan of project exports).
 * The imported name must resolve to a single exported component definition.
 * Unknown and ambiguous tags fail closed.
 *
 * With selected catalog membership, a tag bound by that package resolves only
 * when its imported name is an exact selected component member. Match on
 * `imported`; resolve on `local`. Missing members and bare names are terminal
 * unknowns.
 */
/**
 * Karst package exports that are ordinary installed components, by exact specifier and imported
 * name. Every other `karst/*` binding is a module value, never a JSX component.
 */
const KARST_INSTALLED_COMPONENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["karst/programs", new Set(["Program"])],
  [
    "karst/chat",
    new Set([
      "Chat",
      "CompactChat",
      "ChatRoot",
      "ChatTranscript",
      "ChatComposer",
      "ChatQueue",
      "ChatStop",
      "ChatRoutePicker",
      "ChatModelPicker",
      "ChatPicks",
      "ChatPageContext",
    ]),
  ],
]);

/** The project module one import row names, or undefined for a non-project or unresolved row. */
function importedModulePath(
  project: Pick<DerivedProject, "files">,
  filePath: string,
  binding: ImportBinding,
): string | undefined {
  if (!isProjectSpecifier(binding.specifier)) return undefined;
  return (
    resolveSpecifier(filePath, binding.specifier, {
      has: (path) => projectFileAtPath(project, path) !== undefined,
    }) ?? undefined
  );
}

/**
 * The authenticated package export a top-level `const Name = factory(…)` calls, if any. A
 * CollectionDecl initializer has no callee naming a package export, so it is left out here.
 */
function constFactoryExport(
  file: DerivedProject["files"][number],
  filePath: string,
  declaration: NonNullable<ReturnType<typeof findTopLevelDecl>>,
): { readonly package: string; readonly export?: string } | undefined {
  if (
    !VarDecl.is(declaration) ||
    VarDecl.declKind(declaration) !== "const" ||
    !Ident.is(VarDecl.target(declaration))
  )
    return undefined;
  const resolution = nativeSolidResolutionOf([file]);
  return (
    initializerPackageCalleeV1(
      resolution.project,
      filePath,
      declaration,
      { cache: resolution.cache },
      true,
    ) ?? undefined
  );
}

/** `const Name = factory(…)` where `factory` is an authenticated {@link COMPONENT_FACTORIES} export. */
function componentFactoryConst(
  file: DerivedProject["files"][number],
  filePath: string,
  declaration: NonNullable<ReturnType<typeof findTopLevelDecl>>,
): boolean {
  const factory = constFactoryExport(file, filePath, declaration);
  return (
    factory?.export !== undefined &&
    COMPONENT_FACTORIES.get(factory.package)?.has(factory.export) === true
  );
}

/**
 * A Router declaration, `const Router = createRouter({ routes })` with `createRouter` authenticated
 * as the `@solidjs/router` export (the call `native-facts-calls` classifies as native): a file-pages
 * root (`routes: fileRoutes(…)`) or a route table. Its authored entry renders `<Router />`. The
 * route facts read its table; one the server matcher cannot read refuses there.
 */
function routerConst(
  file: DerivedProject["files"][number],
  filePath: string,
  declaration: NonNullable<ReturnType<typeof findTopLevelDecl>>,
): boolean {
  const factory = constFactoryExport(file, filePath, declaration);
  if (
    factory?.package !== "@solidjs/router" ||
    factory.export !== "createRouter" ||
    !VarDecl.is(declaration)
  )
    return false;
  const call = VarDecl.init(declaration);
  if (call === undefined || !Call.is(call) || Call.argCount(call) !== 1) return false;
  const options = Call.arg(call, 0);
  return (
    ObjectLit.is(options) &&
    ObjectLit.properties(options).some(
      (property) => Prop.is(property) && Prop.key(property) === "routes",
    )
  );
}

function resolveComponentTagValue(
  project: Pick<DerivedProject, "files">,
  filePath: string,
  tag: string,
  solidCatalog?: DeriveProjectOptions["solidCatalogMembership"],
  resolvedFile?: DerivedProject["files"][number],
  observeLookup?: (visitedPath: string) => void,
  lexicallyBound = false,
): ComponentResolution {
  // Member head `<Root.member>`: the root binding decides. A selected catalog component or an
  // admitted installed import makes the member an admitted value whose JSX callability and props
  // the checker verdict owns (`<Motion.div>`, `<Dialog.Trigger>`); `lexicallyBound` is the root's.
  // A project member root is a value binding, not itself a JSX tag: lowercase names
  // do not denote intrinsics here, and the root need not itself be callable.
  const dot = tag.indexOf(".");
  if (dot > 0) {
    const name = tag.slice(0, dot);
    if (lexicallyBound) return { kind: "lexical-component" };
    const file = resolvedFile ?? projectFileAtPath(project, filePath);
    if (file !== undefined && findTopLevelDecl(file.module, name) !== null) {
      return { kind: "lexical-component" };
    }
    const binding = file?.imports.find(
      (entry) => entry.local === name && isProjectSpecifier(entry.specifier),
    );
    if (binding !== undefined) {
      const ownerPath = importedModulePath(project, filePath, binding);
      observeLookup?.(ownerPath ?? filePath);
      if (ownerPath === undefined) return { kind: "unknown" };
      const owner = projectFileAtPath(project, ownerPath, observeLookup);
      const declaration =
        owner === undefined ? null : importedTopLevelDecl(owner.module, binding.imported);
      return declaration === null ? { kind: "unknown" } : { kind: "lexical-component" };
    }
    const root = resolveComponentTagValue(
      project,
      filePath,
      name,
      solidCatalog,
      resolvedFile,
      observeLookup,
      lexicallyBound,
    );
    if (root.kind === "lexical-component") return root;
    return root.kind === "catalog-membership" || root.kind === "installed-component"
      ? { kind: "installed-component" }
      : { kind: "unknown" };
  }

  // 0. Platform — the closed control-flow set resolves BEFORE user components.
  //    Normalization refuses a project binding of one of these names (KST_RESERVED_BINDING_NAME),
  //    so the only binding a platform tag can have is Solid's own import.
  if (PLATFORM_CONTROLS.has(tag)) return { kind: "platform" };

  // 1. Native JSX keys resolve before value bindings. TypeScript does not let a
  // lowercase import/local shadow an intrinsic tag: `import { value as input }`
  // leaves `<input>` on IntrinsicElements. The mandatory installed verdict owns
  // exact native membership and props after this structural classification.
  if (isNativeIntrinsicTagName(tag)) return { kind: "intrinsic" };

  // 2. A nested lexical value shadows module declarations and imports. Its
  // exact JSX callability and props are decided by the mandatory installed
  // Solid verdict; this cold pass retains only syntax/descriptor screening.
  if (lexicallyBound) return { kind: "lexical-component" };

  // 3. File scope — a component defined in the referencing file itself.
  const file = resolvedFile ?? projectFileAtPath(project, filePath);
  const local = file?.module.componentNodes.get(tag);
  if (local) {
    return { kind: "component", path: filePath, exported: local.exported };
  }
  // A const made by a Solid component factory (a context is its own provider;
  // `lazy` and `dynamic` return components). Keep the ordinary const/Call
  // declaration intact and authenticate the factory's package export,
  // including named import aliases; spelling alone grants nothing.
  const declaration = file === undefined ? null : findTopLevelDecl(file.module, tag);
  if (
    file !== undefined &&
    declaration !== null &&
    (componentFactoryConst(file, filePath, declaration) || routerConst(file, filePath, declaration))
  ) {
    return { kind: "lexical-component" };
  }

  // 4. Explicit imports — local binding `tag` must be authored as an import.
  //    The binding names its declaring module: the tag is that module's
  //    exported component of the imported name, whatever other modules export.
  //
  //    PROJECT bindings only. `NormFile.imports` is one list carrying the whole
  //    authored manifest, so since P0 it can also hold a non-project specifier
  //    (`karst/db`, a package in a server-tier file). Such a binding names a
  //    MODULE, never a project component, so treating it as a failed project
  //    import here would answer `unknown` for a tag the foreign-binding rung below owns.
  const binding = file?.imports.find((b) => b.local === tag && isProjectSpecifier(b.specifier));
  if (binding) {
    const ownerPath = importedModulePath(project, filePath, binding);
    observeLookup?.(ownerPath ?? filePath);
    const ownerFile =
      ownerPath === undefined ? undefined : projectFileAtPath(project, ownerPath, observeLookup);
    // A default import binds the module's default declaration, whatever its local name.
    const isDefault = binding.imported === DEFAULT_EXPORT_NAME;
    const ownerName =
      ownerFile === undefined
        ? undefined
        : isDefault
          ? defaultExportLocalNameV1(ownerFile.module.nf)
          : binding.imported;
    const owner =
      ownerName === undefined ? undefined : ownerFile!.module.componentNodes.get(ownerName);
    if (ownerPath !== undefined && owner !== undefined && (isDefault || owner.exported)) {
      return {
        kind: "component",
        path: ownerPath,
        exported: true,
      };
    }
    // An imported `Router`: the authored entry renders the Router
    // declaration another module declares. Other factory consts resolve in their own file only.
    const ownerDeclaration =
      ownerFile === undefined ? null : importedTopLevelDecl(ownerFile.module, binding.imported);
    if (ownerDeclaration !== null && routerConst(ownerFile!, ownerPath!, ownerDeclaration)) {
      return { kind: "lexical-component" };
    }
    // Import resolves to a non-component export (or missing) — not a component tag.
    return { kind: "unknown" };
  }

  // Foreign bindings: `karst/catalog` is not a project specifier, so it never
  // enters rung 4.
  const foreignBinding = file?.imports.find(
    (b) => b.local === tag && !isProjectSpecifier(b.specifier),
  );
  if (foreignBinding !== undefined) {
    // Generated-membership rung: exact
    // specifier match, membership decided on the IMPORTED name, utilities
    // never resolve as components — even when a hostile closure reports a
    // name as both, the surface's hasComponent answers false for anything
    // its hasUtility claims (enforced centrally in {@link SolidCatalogSurface}).
    // When selected, this membership is terminal.
    if (solidCatalog !== undefined && foreignBinding.specifier === solidCatalog.packageSpecifier) {
      return solidCatalog.componentNames.includes(foreignBinding.imported)
        ? { kind: "catalog-membership" }
        : { kind: "unknown" };
    }
    // Ordinary installed components do not belong to karst/catalog. Their
    // value binding must be retained in canonical NF, not merely asserted by
    // the mutable import projection. Import admission has already selected the
    // package; the mandatory checker verdict owns its callability and props.
    // A Karst export is one only by exact name (`<Program>` from `karst/programs`).
    const installed =
      KARST_INSTALLED_COMPONENTS.get(foreignBinding.specifier)?.has(foreignBinding.imported) ??
      (!foreignBinding.specifier.startsWith("karst/") &&
        !foreignBinding.specifier.startsWith("@karst/"));
    if (
      installed &&
      file !== undefined &&
      moduleStatements(file.module.nf).some((node) => {
        if (node.exported === true) return false;
        if (NamespaceImportDecl.is(node)) {
          return (
            NamespaceImportDecl.targetKind(node) === "package" &&
            NamespaceImportDecl.target(node) === foreignBinding.specifier &&
            NamespaceImportDecl.mode(node) === "value" &&
            foreignBinding.imported === "*" &&
            NamespaceImportDecl.local(node) === tag
          );
        }
        if (
          !ImportDecl.is(node) ||
          ImportDecl.targetKind(node) !== "package" ||
          ImportDecl.target(node) !== foreignBinding.specifier
        )
          return false;
        for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
          if (
            ImportDecl.bindingMode(node, index) === "value" &&
            ImportDecl.bindingImported(node, index) === foreignBinding.imported &&
            ImportDecl.bindingLocal(node, index) === tag
          )
            return true;
        }
        return false;
      })
    )
      return { kind: "installed-component" };
    return { kind: "unknown" };
  }

  return { kind: "unknown" };
}

interface ComponentResolutionOwnerV1 {
  readonly project: Pick<DerivedProject, "files">;
  readonly filePath: string;
  readonly tag: string;
}

const COMPONENT_RESOLUTION_OWNERS_V1 = new WeakMap<object, ComponentResolutionOwnerV1>();

export function resolveComponentTag(
  project: Pick<DerivedProject, "files">,
  filePath: string,
  tag: string,
  solidCatalog?: DeriveProjectOptions["solidCatalogMembership"],
  resolvedFile?: DerivedProject["files"][number],
  observeLookup?: (visitedPath: string) => void,
  lexicallyBound = false,
): ComponentResolution {
  const result = Object.freeze(
    resolveComponentTagValue(
      project,
      filePath,
      tag,
      solidCatalog,
      resolvedFile,
      observeLookup,
      lexicallyBound,
    ),
  );
  COMPONENT_RESOLUTION_OWNERS_V1.set(result, Object.freeze({ project, filePath, tag }));
  return result;
}

/**
 * The first authored element in `project` whose tag resolves to nothing under
 * {@link resolveComponentTag}, as the KST_ELEMENT_BINDING_INVALID refusal the catalog Tier-0 check
 * makes for the same occurrence ({@link elementBindingRefusalDiagnostic}) — or
 * `null`. Lexical pre-order is document order, so two unknown tags name the
 * first. The catalog example gate (`scripts/gen-solid-catalog-roster.mts`) runs
 * it with the candidate Solid catalog membership.
 */
export function unresolvedElementTagDiagnostic(
  project: DerivedProject,
  solidCatalog?: DeriveProjectOptions["solidCatalogMembership"],
): GateDiagnostic | null {
  for (const { path, module } of project.files) {
    let diagnostic: GateDiagnostic | null = null;
    walkLexicalScopes(module.nf, (node, _bound, _top, _ancestors, boundBelowRoot) => {
      if (Element.is(node)) {
        const tag = Element.tag(node) ?? "";
        if (
          resolveComponentTag(
            project,
            path,
            tag,
            solidCatalog,
            undefined,
            undefined,
            boundBelowRoot(tag.split(".", 1)[0]!),
          ).kind === "unknown"
        ) {
          diagnostic = elementBindingRefusalDiagnostic(
            `unknown component "${tag}" for view "${node.id}"`,
            { view: node.id, component: tag, path },
          );
          return true;
        }
      }
      return false;
    });
    if (diagnostic !== null) return diagnostic;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Instantiation Tier-0 — authored-checkpoint props envelope
// ---------------------------------------------------------------------------

/**
 * Authored-checkpoint Tier-0 result. Every resolution shares this shape so
 * KST_ELEMENT_BINDING_INVALID repair payloads carry identical typed issue rows.
 */
interface ElementClaimIssue {
  readonly kind: "missing" | "unknown" | "type" | "handler" | "children";
  readonly path: readonly string[];
  readonly expected?: string;
  readonly actual?: string;
}

export type AuthoredTier0Result =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly ElementClaimIssue[] }
  | { readonly ok: false; readonly unknownComponent: string };

/**
 * Context for platform control-flow Tier-0. The props bag alone
 * cannot carry Call/Arrow structure for `when` or template children; admission
 * passes the Element NF plus project/file so readable resolution can run at
 * the exact authored occurrence.
 *
 * Source occurrence and declaration provenance remain tied to the same
 * candidate; ordinary property types are checked by the installed checker.
 */
export type PlatformTier0Context = {
  readonly project: Pick<DerivedProject, "files">;
  readonly filePath: string;
  readonly element: NormNode;
  /** Exact expression occurrences retained by the compiled client executor.
   * Retained values stay at their authored evaluation site; they are not
   * represented by a projected `$ref` in the Tier-0 props bag. */
  readonly retainedCompiledExpressions?: ReadonlySet<NormNode>;
};

/**
 * Structural attrs excluded from the platform-control attribute check:
 * identity (`id`).
 */
const STRUCTURAL_ATTRS = new Set(["id"]);

/**
 * Run the retained structural claim against a resolved tag (the ONE ladder).
 * Project, lexical, installed and native components and generated catalog
 * members are roster/syntax only here: membership already proved the name, the
 * NF parsed or derivation refused, and real prop typing is the commitment-time
 * installed Solid checker verdict. Platform controls use
 * {@link checkPlatformControlTier0} when `platform` context is supplied;
 * platform without context and unknown tags fail closed.
 */
export function checkResolvedTier0(
  resolved: ComponentResolution,
  component: string,
  platform?: PlatformTier0Context,
): AuthoredTier0Result {
  switch (resolved.kind) {
    case "component":
    case "intrinsic":
    case "lexical-component":
    case "installed-component":
    case "catalog-membership":
      return { ok: true };
    case "platform":
      // Real platform-contract Tier-0. Without the Element NF
      // context the Call/Arrow structure is lost; fail closed rather than guess.
      if (!platform) return { ok: false, unknownComponent: component };
      return checkPlatformControlTier0(component, platform);
    case "unknown":
      return { ok: false, unknownComponent: component };
  }
}

/** One admitted Element occurrence of a {@link checkCatalogTier0V1} pass. */
interface CatalogTier0SiteV1 {
  readonly siteId: `b3:${string}`;
  readonly path: string;
  readonly resolved: ComponentResolution;
  readonly component: string;
  readonly result: AuthoredTier0Result;
}

/** The admitted occurrences of one Tier-0 pass over one fact snapshot. */
export interface CatalogTier0CheckV1 {
  readonly facts: ColdFactSnapshot;
  readonly sites: readonly CatalogTier0SiteV1[];
}

function catalogTier0ProductionRefusal(
  path: string,
  node: NormNode,
  component: string,
  result: Extract<AuthoredTier0Result, { readonly ok: false }>,
): ViewStateError {
  const unknownComponent = "unknownComponent" in result ? result.unknownComponent : undefined;
  const issues =
    "issues" in result
      ? result.issues.map((issue) =>
          Object.freeze({
            kind: issue.kind,
            path: Object.freeze([...issue.path]),
            ...(issue.expected === undefined ? {} : { expected: issue.expected }),
            ...(issue.actual === undefined ? {} : { actual: issue.actual }),
          }),
        )
      : undefined;
  const detail =
    unknownComponent === undefined
      ? "catalog Tier-0 production derivation refused an occurrence"
      : `unknown component "${unknownComponent}" for view "${node.id}"`;
  return new ViewStateError({
    code: "KST_ELEMENT_BINDING_INVALID",
    fault: "user",
    message: `checkpoint element binding violates its component contract: ${detail}`,
    file: path,
    node: node.id,
    repair: Object.freeze({
      id: "fix-element-binding",
      params: Object.freeze({
        view: node.id,
        component: unknownComponent ?? component,
        ...(issues === undefined ? {} : { issues: Object.freeze(issues) }),
      }),
    }),
  });
}

function frozenTier0ClaimResult(result: AuthoredTier0Result): AuthoredTier0Result {
  if (result.ok) return Object.freeze({ ok: true });
  if ("issues" in result)
    return Object.freeze({
      ok: false,
      issues: Object.freeze(
        result.issues.map((issue) =>
          Object.freeze({
            kind: issue.kind,
            path: Object.freeze([...issue.path]),
            ...(issue.expected === undefined ? {} : { expected: issue.expected }),
            ...(issue.actual === undefined ? {} : { actual: issue.actual }),
          }),
        ),
      ),
    });
  return Object.freeze({ ok: false, unknownComponent: result.unknownComponent });
}

/**
 * Catalog Tier-0 check: resolve every JSX Element occurrence of `paths` (`null`: every file)
 * against the configured Solid catalog membership and refuse the first failing occurrence with
 * KST_ELEMENT_BINDING_INVALID. It returns the admitted occurrences.
 */
export function checkCatalogTier0V1(
  solidCatalog: SolidCatalogSurface,
  facts: ColdFactSnapshot,
  paths: readonly string[] | null,
  observe?: (operation: "lookup" | "visit", path: string) => void,
): CatalogTier0CheckV1 {
  if (!(solidCatalog instanceof SolidCatalogSurface)) {
    throw new TypeError("catalog Tier-0 check requires the configured Solid catalog membership");
  }
  const sites: CatalogTier0SiteV1[] = [];
  const visit = (
    path: string,
    file: ColdFactSnapshot["derived"]["files"][number],
    node: NormNode,
    shadowedBinders: ReadonlySet<string>,
  ): void => {
    if (Element.is(node)) {
      observe?.("visit", path);
      const component: string | undefined = Element.tag(node);
      if (component === undefined) {
        throw new TypeError("catalog Tier-0 occurrence has no component tag");
      }
      const resolved = resolveComponentTag(
        facts.derived,
        path,
        component,
        solidCatalog,
        file,
        (visitedPath) => observe?.("lookup", visitedPath),
        shadowedBinders.has(component.split(".", 1)[0]!),
      );
      const platform =
        resolved.kind === "platform"
          ? {
              project: facts.derived,
              filePath: path,
              element: node,
              retainedCompiledExpressions: file.module.retainedCompiledExpressions,
            }
          : undefined;
      const result = frozenTier0ClaimResult(checkResolvedTier0(resolved, component, platform));
      if (!result.ok) {
        throw catalogTier0ProductionRefusal(path, node, component, result);
      }
      sites.push(
        Object.freeze({
          siteId: node.id as `b3:${string}`,
          path,
          resolved,
          component,
          result,
        }),
      );
    }
    // Runtime-analysis walker (JSX classification under lexical shadowing): an Element never
    // sits below a type edge, and binders inside types are not runtime bindings.
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const nested = new Set(shadowedBinders);
      if (node !== file.module.nf) {
        for (const name of lexicalBindingsForChild(node, index)) nested.add(name);
      }
      visit(path, file, childAt(node, index), nested);
    }
  };
  if (paths === null) {
    facts.derived.files.forEach((file) => visit(file.path, file, file.module.nf, new Set()));
  } else {
    for (const path of [...new Set(paths)].sort(canonicalBytewiseCompare)) {
      const file = projectFileAtPath(facts.derived, path, (visitedPath) =>
        observe?.("lookup", visitedPath),
      );
      if (file?.path === path) visit(path, file, file.module.nf, new Set());
    }
  }
  return Object.freeze({ facts, sites: Object.freeze(sites) });
}

// ---------------------------------------------------------------------------
// Platform control-flow Tier-0
// ---------------------------------------------------------------------------

/** Body decls of the ComponentDecl that contains `element` (if any). */
function enclosingComponentBodyScope(
  project: Pick<DerivedProject, "files">,
  filePath: string,
  module: DerivedModule,
  element: NormNode,
): Map<string, { readonly kind: string; readonly nf: NormNode }> {
  const scope = new Map<string, { kind: string; nf: NormNode }>();
  const files = nativeSolidResolutionOf(project.files);
  for (const { nf } of module.componentNodes.values()) {
    // Object identity — never content-hash id (two occurrences can share a merkle id).
    if (!nodeContainsRef(nf, element)) continue;
    if (!ComponentDecl.is(nf))
      throw new IrError(
        "KST_MALFORMED_WIRE_INPUT",
        `expected a structurally complete ComponentDecl, got ${nf.kind}`,
      );
    // Both parameter forms (`ComponentParams`, `ComponentPropsParam`) pass through unresolved;
    // `componentParamBindings` reads each.
    for (const name of componentParamBindings(ComponentDecl.params(nf)).locals) {
      scope.set(name, { kind: "prop", nf });
    }
    for (const decl of Block.statements(ComponentDecl.body(nf))) {
      const readable = nativeSolidReadableBinding(files, filePath, decl);
      for (const name of declarationLocalNames(decl)) {
        if (readable?.name === name) {
          scope.set(name, { kind: readable.kind, nf: readable.nf });
          continue;
        }
        scope.set(name, { kind: decl.kind, nf: decl });
      }
    }
    return scope;
  }
  return scope;
}

/** Structural containment by object identity (occurrence), not content-hash id (structural walker). */
function nodeContainsRef(node: NormNode, target: NormNode): boolean {
  return node === target || someChild(node, childContainsRef, target);
}

function childContainsRef(child: NormNode, _index: number, target: NormNode): boolean {
  return nodeContainsRef(child, target);
}

type ReadResolution =
  | {
      readonly status: "readable";
      readonly name: string;
      readonly kind: "signal" | "memo";
      readonly nf: NormNode;
      readonly via: "decl";
    }
  | { readonly status: "unreadable"; readonly name: string; readonly actual: string }
  | { readonly status: "unknown"; readonly name: string };

/** Resolve only declaration-backed native getters for the Show.when policy. */
function resolveNamedReadable(
  name: string,
  project: Pick<DerivedProject, "files">,
  filePath: string,
  bodyScope: Map<string, { readonly kind: string; readonly nf: NormNode }>,
): ReadResolution {
  const body = bodyScope.get(name);
  if (body) {
    if (body.kind === "signal" || body.kind === "memo") {
      return { status: "readable", name, kind: body.kind, nf: body.nf, via: "decl" };
    }
    return { status: "unreadable", name, actual: body.kind };
  }
  const file = project.files.find((entry) => entry.path === filePath);
  if (!file) return { status: "unknown", name };
  const local = resolveModuleReadable(project, filePath, file.module, name, name);
  if (local) return local;
  const binding = file.imports.find((entry) => entry.local === name);
  if (binding) {
    const ownerPath = isProjectSpecifier(binding.specifier)
      ? resolveSpecifier(filePath, binding.specifier, {
          has: (path) => project.files.some((entry) => entry.path === path),
        })
      : null;
    const owner = project.files.find((entry) => entry.path === ownerPath);
    if (owner && ownerPath) {
      const remote = resolveModuleReadable(
        project,
        ownerPath,
        owner.module,
        binding.imported,
        name,
      );
      if (remote) return remote;
    }
  }
  return { status: "unknown", name };
}

/**
 * What a module-scope name is, for a read slot — or `null` if the module does
 * not declare it.
 *
 * ONE reader for both the local and the cross-file lookup. Native getters are
 * ordinary `VarDecl`/`Call` sites selected by NF package-export identity.
 * `clientHandlerNodes` still names an ordinary `FuncDecl` so a lookup that
 * misses a handler does not degrade the refusal to `actual: "unknown"`.
 */
function resolveModuleReadable(
  project: Pick<DerivedProject, "files">,
  filePath: string,
  module: DerivedModule,
  declaredName: string,
  slotName: string,
): ReadResolution | null {
  const files = nativeSolidResolutionOf(project.files);
  for (const child of moduleStatements(module.nf)) {
    const kind = nativeSolidReadableOfBinding(files, filePath, child, declaredName);
    if (kind === undefined) continue;
    return { status: "readable", name: slotName, kind, nf: child, via: "decl" };
  }
  if (module.clientHandlerNodes.has(declaredName)) {
    return { status: "unreadable", name: slotName, actual: "handler" };
  }
  return null;
}

/**
 * Platform control-flow Tier-0. Validation law.
 * Returns KST_ELEMENT_BINDING_INVALID-shaped issues for structural slot failures. Installed
 * project types adjudicate `each`, callback results, and keyed compatibility.
 */
export function checkPlatformControlTier0(
  component: string,
  ctx: PlatformTier0Context,
): AuthoredTier0Result {
  const contract = PLATFORM_CONTROLS.get(component);
  if (!contract) return { ok: false, unknownComponent: component };

  const file = ctx.project.files.find((f) => f.path === ctx.filePath);
  if (!file) return { ok: false, unknownComponent: component };
  const module = file.module;
  const bodyScope = enclosingComponentBodyScope(ctx.project, ctx.filePath, module, ctx.element);
  // Owning scope is threaded from the occurrence walk — never first-match by content id.

  const attributes = elementAttributeFacts(ctx.element);
  const attrs = new Map(
    [...attributes.known]
      .filter(([name]) => !STRUCTURAL_ATTRS.has(name))
      .map(([name, fact]) => [name, fact.value] as const),
  );
  const content = [...attributes.content];
  const issues: ElementClaimIssue[] = [];

  if (component === "Show") {
    const when = attrs.get("when");
    // Declaration provenance proves a bare native getter needs invocation.
    // An opaque props member may itself be a valid value; the checker owns its type.
    if (when !== undefined && Ident.is(when)) {
      const read = resolveNamedReadable(Ident.name(when), ctx.project, ctx.filePath, bodyScope);
      if (read?.status === "readable") {
        issues.push({ kind: "type", path: ["when"], expected: "read", actual: "uninvoked-getter" });
      }
    }
  }

  if (component === "For" && !attributes.hasSpreads) {
    // Native row identity and lowering require one structural arrow child.
    // The installed declarations own each/keyed/fallback and callback types.
    const arrows = content.filter((child) => child.kind === "Arrow");
    const stray = content.filter((child) => child.kind !== "Arrow");
    if (arrows.length !== 1 || stray.length > 0) {
      issues.push({
        kind: "children",
        path: ["children"],
        expected: "template-arrow",
        actual:
          arrows.length === 0 && stray.length > 0 ? "element-children" : `arrows:${arrows.length}`,
      });
    }
  }

  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}
