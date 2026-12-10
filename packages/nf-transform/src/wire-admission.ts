/**
 * Wire / NF ingress admission. Project-level congruence is the law for
 * untrusted NF (`parse(print(g)) ≅ g`). After
 * `decode`/`validateNode`, {@link admitWireProject} requires recompute-and-compare
 * and a project fixpoint through the honest {@link normalizeProjectModules}
 * (no parser variant, no permissive flags).
 *
 * Failures are {@link NormalizeError}: `wire` → KST_MALFORMED_WIRE_INPUT user/`refuse-wire`;
 * `internal` → KST_INTERNAL_FAULT system/`report-system-fault`.
 */
import {
  assignmentWrites,
  buildDeclIndex,
  childAt,
  childCount,
  collectInlineServerFunctionSites,
  declarationLocalNames,
  deepEqualNode,
  isActionDecl,
  isRuntimeChild,
  isQueryDecl,
  mapChildren,
  resolveBinding,
  walkLexicalScopes,
  type DeclIndex,
  type InlineServerFunctionSite,
  type NormNode,
  deriveImportManifestV1,
  moduleValueDeclarationsV1,
  moduleValueReadsV1,
  resolutionCacheV1,
  settledImportModeV1,
  resolveValueV1,
  walkBindingsV1,
  type ResolvedValueV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  Assign,
  Block,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  ComponentDecl,
  CoreActionDecl,
  DynamicImport,
  FunctionLike,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  Module,
  NamespaceImportDecl,
  OptionalChain,
  Param,
  ParamList,
  PatternParam,
  RouterDeclaration,
  StrLit,
  Update,
  VarDecl,
} from "@karst/nf-core/nodes";
import { type ModuleProjectId } from "@karst/atlas";

import { assignIds } from "./hash";
import {
  classifyModuleDataDeclarationsV1,
  type ModuleDataClassificationV1,
} from "./native-data-classification";
import { packageCalleeOfV1, type PackageCalleeV1 } from "./package-callee";
import type { ImportBinding } from "./normalize";
import { printProject } from "./print-project";
import { catalogRecordsOfModulesV1 } from "./catalog-record-nodes";
import {
  normalizeProjectModules,
  projectIdOf,
  type NormalizeProjectOptions,
  type NormFile,
  type NormProject,
} from "./project";
import { projectPathSet, resolveSpecifier, moduleStatements } from "@karst/nf-core";
import { proto, type ProtoNode } from "./proto";
import { NormalizeError } from "./proto";

/**
 * Ingress provenance selects the refusal's code, fault and repair.
 * - `wire` — untrusted channel (LadderClient decode): KST_MALFORMED_WIRE_INPUT user / refuse-wire
 * - `internal` — honest pipeline (service derive over normalize output):
 *   KST_INTERNAL_FAULT system / report-system-fault
 */
export type WireAdmissionProvenance = "wire" | "internal";

/**
 * One file presented to project-level admission. Admission derives each file's import manifest
 * from its recomputed import nodes, routed across the claimed project. `imports`, when
 * present, is a claim: it must equal that derivation (KST_MALFORMED_WIRE_INPUT), so a manifest cannot rebind an
 * alias under byte-identical NF (#133).
 */
export type WireAdmissionFile = {
  readonly path: string;
  readonly nf: NormNode;
  readonly imports?: ReadonlyArray<ImportBinding>;
};

/**
 * Internal honest-re-lower options; untrusted wire admission cannot supply any
 * of them (`admitWireProject` refuses the argument outright for `"wire"`).
 *
 * These are forwarded WHOLE to `normalizeProjectModules` for the fixpoint
 * re-lower, so every option the source path injects must be listed here or the
 * re-lower runs stricter than the derive that produced the project — a project
 * the project service admitted would then fail its own fixpoint on the strict ingress
 * path only.
 */
export interface InternalWireAdmissionOptions {
  /**
   * Full source checkpoint re-admission before shared projection qualification.
   * This selects source correspondence, not executable package authority. The
   * compact wire boundary cannot supply this option; the host still qualifies
   * the owned projection against its exact installed bindings after admission.
   */
  readonly retainedSource?: true;
  readonly isDeferredCapabilityNamespace?: (name: string) => boolean;
  readonly admitsServerTierSpecifier?: (specifier: string) => boolean;
  /**
   * The vehicle peer of {@link admitsServerTierSpecifier}. `normalizeOptionsForDerive`
   * puts this on the object it hands to `admitWireProject`, so a solid project's
   * foreign imports already survive the re-lower at runtime — the object is
   * forwarded whole and never rebuilt, so the property rides through untyped.
   * Declaring it is what stops that from being an accident: the comment above
   * requires every source-path option to be listed, and the one obvious cleanup
   * (rebuilding the options object here) would otherwise start refusing legal
   * vehicle projects with a system-fault code on the strict ingress path only.
   */
  readonly admitsVehicleSpecifier?: (specifier: string) => boolean;
  /** Installed export membership paired with the vehicle specifier gate. */
  readonly authorImportableMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The source path's authored Node builtin import policy (`NormalizeProjectOptions`). */
  readonly nodeBuiltinImports?: "admitted" | "refused";
  /** The source path's database engine (`NormalizeProjectOptions`). */
  readonly databaseEngine?: "sqlite";
}

const SOLID_ROUTER_SPECIFIER = "@solidjs/router";
const REACTIVE_DATA_SPECIFIER = "karst/reactive-data";
const PROGRAMS_SPECIFIER = "karst/programs";
const CHAT_SPECIFIER = "karst/chat";
const SOLID_CORE_SPECIFIER = "solid-js";
const SOLID_SERVER_FUNCTIONS_SPECIFIER = "@solidjs/web/server-functions";
const SOLID_ROUTER_QUERY_EXPORT = "query";
const SOLID_ROUTER_ACTION_EXPORT = "action";
type InlineRouterCarrierExport =
  | typeof SOLID_ROUTER_QUERY_EXPORT
  | typeof SOLID_ROUTER_ACTION_EXPORT;
type InlineRouterCarrierShape = InlineRouterCarrierExport | "invalid";

/** Native data leaves with their occurrences: top-level and component-body statements. */
function nativeDataLeaves(
  root: NormNode,
): readonly { readonly leaf: NormNode; readonly at: readonly number[] }[] {
  const leaves: { readonly leaf: NormNode; readonly at: readonly number[] }[] = [];
  const add = (node: NormNode, at: readonly number[]): void => {
    if (isActionDecl(node) || isQueryDecl(node)) leaves.push({ leaf: node, at });
  };
  moduleStatements(root).forEach((statement, at) => {
    add(statement, [at]);
    if (!ComponentDecl.is(statement)) return;
    Block.statements(ComponentDecl.body(statement)).forEach((declaration, bodyAt) =>
      add(declaration, [at, ComponentDecl.bodySlot(statement), bodyAt]),
    );
  });
  return leaves;
}

/** The `call` field of a native data leaf (`CoreActionDecl` or a router declaration). */
function nativeDataLeafCall(leaf: NormNode): NormNode | undefined {
  if (CoreActionDecl.is(leaf)) return CoreActionDecl.call(leaf);
  return RouterDeclaration.is(leaf) ? RouterDeclaration.call(leaf) : undefined;
}

/** The occurrence of a native data leaf's `call` field (`CoreActionDecl` or a router declaration). */
function nativeDataLeafCallOccurrence(
  leaf: NormNode,
  at: readonly number[],
): readonly number[] | undefined {
  if (CoreActionDecl.is(leaf)) return [...at, CoreActionDecl.slots.call];
  return RouterDeclaration.is(leaf) ? [...at, RouterDeclaration.slots.call] : undefined;
}

function refuseAdmission(detail: string, provenance: WireAdmissionProvenance): never {
  if (provenance === "internal") {
    throw new NormalizeError(
      "KST_INTERNAL_FAULT",
      detail,
      { id: "report-system-fault" },
      {
        fault: "system",
      },
    );
  }
  throw new NormalizeError(
    "KST_MALFORMED_WIRE_INPUT",
    detail,
    { id: "refuse-wire" },
    {
      fault: "user",
    },
  );
}

/** Translate declaration-index validation failures at the admission boundary. */
function buildAdmissionDeclIndex(
  files: readonly NormFile[],
  provenance: WireAdmissionProvenance,
): DeclIndex {
  try {
    return buildDeclIndex(
      files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports.map(({ local, imported, specifier }) => ({
          local,
          imported,
          specifier,
        })),
      })),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    refuseAdmission(
      `wire module fails canonical re-validation (declaration index failed: ${message})`,
      provenance,
    );
  }
}

/**
 * Cheap structural walk: bind-handler exact parameter / non-Element gates only.
 * Congruence is **not** per-node — see project-level laws in {@link admitWireProject}.
 * Structural walker: a validity gate over every node of the untrusted tree, like
 * `validateNode`, so it visits every child.
 */
async function walkStructuralGates(
  node: NormNode,
  provenance: WireAdmissionProvenance,
): Promise<void> {
  // Both forms of the split: the named callable and the inline `InlineServerFunction`. Arity is
  // the generated validator's; this gate checks the field kinds.
  if (InlineServerFunction.is(node) || InlineServerCallableDecl.is(node)) {
    const params = FunctionLike.params(node);
    const returnType = FunctionLike.returnType(node);
    const typeParams = FunctionLike.typeParams(node);
    const malformedParam = (parameter: NormNode): boolean => {
      if (!Param.is(parameter) && !PatternParam.is(parameter)) return true;
      const type = Param.is(parameter) ? Param.type(parameter) : PatternParam.type(parameter);
      return type !== undefined && type.kind !== "TypeAnn";
    };
    if (
      params?.kind !== "ParamList" ||
      (returnType !== undefined && returnType.kind !== "TypeAnn") ||
      (typeParams !== undefined && typeParams.kind !== "TypeParams") ||
      ParamList.params(params).some(malformedParam) ||
      FunctionLike.body(node)?.kind !== "Block"
    ) {
      refuseAdmission(
        "wire module fails canonical re-validation (malformed InlineServerCallableDecl)",
        provenance,
      );
    }
  }
  if (isActionDecl(node) || isQueryDecl(node)) {
    const call = nativeDataLeafCall(node);
    // Split kind: CollectionDecl cannot reach here as a valid leaf (a native data declaration
    // holds a Call; a collection declaration in its call field is malformed).
    if (call === undefined || !Call.is(call)) {
      refuseAdmission(
        "wire module fails canonical re-validation (malformed native Solid data declaration)",
        provenance,
      );
    }
  }
  for (let index = 0; index < childCount(node); index += 1) {
    await walkStructuralGates(childAt(node, index), provenance);
  }
}

/**
 * Deep-strip content ids → ProtoNode. Preserves both identity-bearing module
 * export bindings (honest normalize or wire-v2 decode → derive).
 * Structural walker: a deep copy of every node, atoms included verbatim.
 */
function stripIds(n: NormNode | ProtoNode): ProtoNode {
  const flags = {
    ...(n.exported === true ? { exported: true as const } : {}),
    ...(n.defaultExport === true ? { defaultExport: true as const } : {}),
  };
  return proto(
    n.kind,
    [...n.atoms],
    mapChildren<NormNode | ProtoNode, ProtoNode>(n, stripIds),
    flags,
  );
}

/**
 * Full-module recompute from the exact decoded grammar, including wire-v2's
 * explicit export flags. One canonical merkle walk checks the whole carrier.
 */
async function recomputeCanonicalModule(module: NormNode): Promise<NormNode> {
  return assignIds(stripIds(module));
}

/**
 * An import binding of a statement that is no `import type` whose mode is not the one its use gives
 * it (`settledImportModeV1`): a value binding no value position reads, or a read type binding.
 */
function unsettledImportBinding(
  module: NormNode,
): { readonly local: string; readonly mode: string } | undefined {
  let reads: ReadonlySet<string> | undefined;
  let declared: ReadonlySet<string> | undefined;
  for (const statement of moduleStatements(module)) {
    if (!ImportDecl.is(statement) || statement.exported === true) continue;
    if (ImportDecl.typeOnly(statement)) continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      const mode = ImportDecl.bindingMode(statement, at);
      const local = ImportDecl.bindingLocal(statement, at);
      reads ??= moduleValueReadsV1(module);
      declared ??= moduleValueDeclarationsV1(module);
      if (settledImportModeV1(mode, local, reads, declared) !== mode) return { local, mode };
    }
  }
  return undefined;
}

function byPathOrder(files: ReadonlyArray<WireAdmissionFile>): WireAdmissionFile[] {
  return [...files].sort((a, b) => {
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    return 0;
  });
}

/**
 * Top-level declaration names: `VarDecl` holds them in its target; every other
 * named declaration kind in its `name` field. Mirrors project.ts `topLevelDecls`
 * and ladder-client `hasTopLevelName`.
 */
function topLevelDeclNames(stmt: NormNode): readonly string[] {
  return declarationLocalNames(stmt);
}

/**
 * Result of a successful {@link admitWireProject}.
 *
 * `exportsByPath` is the wire-carried, canonically self-consistent export set:
 * wire v2 restores the top-level flags and the one merkle recomputation proves
 * they agree with every claimed content id. Runtime identity qualification
 *  reads an exported decl as a bare id and a private decl as
 * `path#name`.
 *
 * Every admitted file path is present (files with no exports map to an empty
 * set). Cross-file exported-name collisions never reach here — the project
 * fixpoint (`normalizeProjectModules`) refuses them before this returns.
 */
export interface ProjectAdmission {
  /** Canonically recomputed project identity computed inside the admission door. */
  readonly projectId: ModuleProjectId;
  readonly exportsByPath: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Admit decoded (or otherwise untrusted) NF at the wire boundary — project
 * scope.
 *
 * Requires each entry to be a `Module` root. Enforces per-file recompute-and-
 * compare + whole-project fixpoint through honest `normalizeProjectModules`. Throws
 * {@link NormalizeError} KST_MALFORMED_WIRE_INPUT (`wire`) or KST_INTERNAL_FAULT (`internal`).
 *
 * Call sites:
 * - service `deriveProject` / `deriveModuleFromNorm` → `provenance: "internal"`
 */
export function admitWireProject(
  files: ReadonlyArray<WireAdmissionFile>,
  provenance: "wire",
): Promise<ProjectAdmission>;
export function admitWireProject(
  files: ReadonlyArray<WireAdmissionFile>,
  provenance: "internal",
  normalizeOptions?: InternalWireAdmissionOptions,
): Promise<ProjectAdmission>;
export async function admitWireProject(
  files: ReadonlyArray<WireAdmissionFile>,
  provenance: WireAdmissionProvenance,
  normalizeOptions?: InternalWireAdmissionOptions,
): Promise<ProjectAdmission> {
  if (provenance === "wire" && normalizeOptions !== undefined) {
    refuseAdmission(
      "wire module fails canonical re-validation (untrusted admission cannot inject normalization options)",
      provenance,
    );
  }
  return admitAuthenticatedWireProject(
    await authenticateWireRoots(files, provenance),
    provenance,
    normalizeOptions,
  );
}

type AuthenticatedWireRoots = {
  readonly files: readonly NormFile[];
  readonly admission: ProjectAdmission;
};

function sameImports(left: readonly ImportBinding[], right: readonly ImportBinding[]): boolean {
  return (
    left.length === right.length &&
    left.every((binding, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        binding.local === candidate.local &&
        binding.imported === candidate.imported &&
        binding.specifier === candidate.specifier
      );
    })
  );
}

function sameInlineServerFunctionSites(
  left: readonly InlineServerFunctionSite[],
  right: readonly InlineServerFunctionSite[],
): boolean {
  return (
    left.length === right.length &&
    left.every((site, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        site.declarationId === candidate.declarationId &&
        site.nodePath.length === candidate.nodePath.length &&
        site.nodePath.every((step, stepIndex) => step === candidate.nodePath[stepIndex]) &&
        site.subject.modulePath === candidate.subject.modulePath &&
        site.subject.ownerName === candidate.subject.ownerName &&
        site.subject.slot === candidate.subject.slot
      );
    })
  );
}

/** The name and initializer of `const <name> = <init>` with a bare identifier target. */
function constIdentDeclaration(
  statement: NormNode,
): { readonly name: string; readonly init: NormNode } | undefined {
  if (!VarDecl.is(statement) || VarDecl.declKind(statement) !== "const") return undefined;
  const target = VarDecl.target(statement);
  const init = VarDecl.init(statement);
  return Ident.is(target) && init !== undefined ? { name: Ident.name(target), init } : undefined;
}

/**
 * Direct module-scope const initializers; patterns and duplicate names fail
 * closed.
 */
function moduleScopeConstInitializers(module: NormNode): ReadonlyMap<string, NormNode> {
  const initializers = new Map<string, NormNode>();
  const duplicates = new Set<string>();
  for (const statement of moduleStatements(module)) {
    const declaration = constIdentDeclaration(statement);
    if (declaration === undefined) continue;
    if (initializers.has(declaration.name)) duplicates.add(declaration.name);
    else initializers.set(declaration.name, declaration.init);
  }
  for (const name of duplicates) initializers.delete(name);
  return initializers;
}

function moduleBindingIsAssigned(module: NormNode, name: string): boolean {
  let assigned = false;
  walkLexicalScopes(module, (node, _bound, _topLevelChild, _ancestors, boundBelowRoot) => {
    const target = Assign.is(node)
      ? Assign.target(node)
      : Update.is(node)
        ? Update.target(node)
        : undefined;
    const writes = target === undefined ? [] : assignmentWrites(target);
    if (
      writes.some((write) => Ident.is(write) && Ident.name(write) === name) &&
      !boundBelowRoot(name)
    ) {
      assigned = true;
      return true;
    }
  });
  return assigned;
}

function resolvesWireConstString(
  file: NormFile,
  expression: NormNode,
  filesByPath: ReadonlyMap<string, NormFile>,
  knownPaths: ReadonlySet<string>,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (StrLit.is(expression)) return StrLit.value(expression).length > 0;
  if (!Ident.is(expression)) return false;
  const name = Ident.name(expression);
  const visit = `${file.path}\0${name}`;
  if (seen.has(visit)) return false;
  const next = new Set([...seen, visit]);
  const initializer = moduleScopeConstInitializers(file.nf).get(name);
  if (initializer !== undefined) {
    if (moduleBindingIsAssigned(file.nf, name)) return false;
    return resolvesWireConstString(file, initializer, filesByPath, knownPaths, next);
  }
  if (moduleStatements(file.nf).some((statement) => topLevelDeclNames(statement).includes(name))) {
    return false;
  }

  const bindings = file.imports.filter((binding) => binding.local === name);
  if (bindings.length !== 1) return false;
  if (moduleBindingIsAssigned(file.nf, name)) return false;
  const binding = bindings[0]!;
  const targetPath = resolveSpecifier(file.path, binding.specifier, knownPaths);
  if (targetPath === null) return false;
  const targetFile = filesByPath.get(targetPath);
  if (targetFile === undefined) return false;
  let targetInitializer: NormNode | undefined;
  for (const statement of moduleStatements(targetFile.nf)) {
    const declaration = statement.exported === true ? constIdentDeclaration(statement) : undefined;
    if (declaration?.name === binding.imported) {
      targetInitializer = declaration.init;
      break;
    }
  }
  return (
    targetInitializer !== undefined &&
    !moduleBindingIsAssigned(targetFile.nf, binding.imported) &&
    resolvesWireConstString(targetFile, targetInitializer, filesByPath, knownPaths, next)
  );
}

/**
 * Every marked inline-server carrier shape grouped by its direct callee local. This
 * establishes only the source-image shape. The import manifest below proves
 * that the local denotes Router's matching real export before project re-lower
 * receives vehicle admission.
 */
function inlineRouterCarrierCalleeLocals(
  file: NormFile,
  filesByPath: ReadonlyMap<string, NormFile>,
  knownPaths: ReadonlySet<string>,
): ReadonlyMap<string, readonly InlineRouterCarrierShape[]> {
  const locals = new Map<string, InlineRouterCarrierShape[]>();
  const module = file.nf;
  if (!Module.is(module)) return locals;
  for (const statement of Module.statements(module)) {
    if (!VarDecl.is(statement) || VarDecl.declKind(statement) !== "const") continue;
    const call = VarDecl.init(statement);
    // Split kind: CollectionDecl needs no branch (its first operand is a name, never an inline
    // server function, so it is never a carrier).
    if (call === undefined || !Call.is(call)) continue;
    const callee = Call.callee(call);
    const args = Call.args(call);
    const source = args[0];
    if (Ident.is(callee) && source !== undefined && InlineServerFunction.is(source)) {
      const shape: InlineRouterCarrierShape =
        args.length === 1
          ? SOLID_ROUTER_ACTION_EXPORT
          : args.length === 2 &&
              args[1] !== undefined &&
              resolvesWireConstString(file, args[1], filesByPath, knownPaths)
            ? SOLID_ROUTER_QUERY_EXPORT
            : "invalid";
      const shapes = locals.get(Ident.name(callee)) ?? [];
      shapes.push(shape);
      locals.set(Ident.name(callee), shapes);
    }
  }
  return locals;
}

/** Runtime-analysis walker: a dynamic import is executed code, never inside a type. */
function carriesDynamicRouterImport(root: NormNode): boolean {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (DynamicImport.is(node) && constantImportSpecifierV1(root, node) === SOLID_ROUTER_SPECIFIER)
      return true;
    for (let index = 0; index < childCount(node); index += 1) {
      if (isRuntimeChild(node, index)) pending.push(childAt(node, index));
    }
  }
  return false;
}

type BoundedWireVehicleAdmission = {
  readonly normalizeOptions: InternalWireAdmissionOptions | undefined;
};

type NativePackageCallAllowance = {
  /** Check-mode classification of every module holding a data declaration. */
  readonly classifications: ReadonlyMap<string, ModuleDataClassificationV1>;
  readonly allowedServerFunctionImports: ReadonlySet<string>;
};

const nativeImportKey = (path: string, local: string, imported: string): string =>
  `${path}\0${local}\0${imported}`;

/**
 * The value an optional-chain segment yields when applied to `value`: a package namespace member
 * for `.name` and `["name"]`, a dynamic member for `[key]`; a call result resolves to nothing.
 */
function valueAfterChainSegment(
  value: ResolvedValueV1<NormNode>,
  segment: NormNode,
): ResolvedValueV1<NormNode> {
  if (value.kind !== "package-namespace") return { kind: "unresolved" };
  const index = ChainIndex.is(segment) ? ChainIndex.index(segment) : undefined;
  const member = ChainMember.is(segment)
    ? ChainMember.name(segment)
    : index !== undefined && StrLit.is(index)
      ? StrLit.value(index)
      : undefined;
  if (member !== undefined)
    return { kind: "package-export", package: value.package, export: member, origin: value.origin };
  return ChainIndex.is(segment)
    ? { kind: "package-member-dynamic", package: value.package, origin: value.origin }
    : { kind: "unresolved" };
}

function enforceNativePackageCallOccurrences(
  files: readonly NormFile[],
  provenance: WireAdmissionProvenance,
  retainedSource: boolean,
): NativePackageCallAllowance | undefined {
  if (!files.some((file) => nativeDataLeaves(file.nf).length > 0)) return undefined;
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const moduleAt = (path: string): NormNode | undefined => filesByPath.get(path)?.nf;
  const declIndex = buildAdmissionDeclIndex(files, provenance);
  // By occurrence: decoded NF shares equal subtrees, so an allowed Call object can also occur
  // where nothing allows it.
  const allowedVehicleCalls = new Set<string>();
  const occurrenceKey = (path: string, occurrence: readonly number[]): string =>
    `${path}\0${occurrence.join(".")}`;
  const allowedServerFunctionImports = new Set<string>();
  const classifications = new Map<string, ModuleDataClassificationV1>();
  for (const file of files) {
    const leaves = nativeDataLeaves(file.nf);
    if (leaves.length === 0) continue;
    for (const { leaf, at } of leaves) {
      const call = nativeDataLeafCallOccurrence(leaf, at);
      // Split kind: CollectionDecl cannot reach here (native data leaves hold a Call).
      if (call !== undefined) allowedVehicleCalls.add(occurrenceKey(file.path, call));
    }
    let classification: ModuleDataClassificationV1;
    try {
      classification = classifyModuleDataDeclarationsV1(file.path, file.nf, moduleAt);
    } catch (error) {
      if (!(error instanceof NormalizeError)) throw error;
      refuseAdmission(
        `wire module fails canonical re-validation (${error.message} at ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    classifications.set(file.path, classification);
    // A query whose source is `GET(<server function>)` from `@solidjs/web/server-functions`
    // authorizes that exact `GET` Call and its import.
    for (const declaration of classification.declarations) {
      const get = declaration.explicitGet;
      if (get === undefined) continue;
      allowedVehicleCalls.add(occurrenceKey(get.path, get.occurrence));
      const imported =
        filesByPath
          .get(get.origin.path)
          ?.imports.find((binding) => binding.local === get.origin.local)?.imported ?? "GET";
      allowedServerFunctionImports.add(
        nativeImportKey(get.origin.path, get.origin.local, imported),
      );
    }
  }
  const project = { moduleAt };
  const cache = resolutionCacheV1();
  for (const file of files) {
    // `stack[i]` is the node at `path.slice(0, i + 1)`: the walk is depth first, pre-order.
    const stack: NormNode[] = [];
    walkBindingsV1(file.nf, (node, path, chain) => {
      stack.length = path.length - 1;
      stack.push(node as NormNode);
      // Split kind: CollectionDecl needs no audit (it has no callee to name a package import, so the
      // audit below never refuses it).
      if (!Call.is(node) && !OptionalChain.is(node)) return;
      const valueAt = (occurrence: readonly number[]) =>
        resolveValueV1(project, file.path, occurrence, { chain, cache }).value;
      const auditCallee = (resolved: PackageCalleeV1 | undefined, allowed: boolean): void => {
        if (
          resolved !== undefined &&
          (resolved.package === SOLID_ROUTER_SPECIFIER ||
            resolved.package === SOLID_SERVER_FUNCTIONS_SPECIFIER) &&
          !retainedSource &&
          !allowed
        ) {
          refuseAdmission(
            `wire module fails canonical re-validation (bounded native-data admission cannot authorize unrelated ${resolved.package} ${resolved.export ?? "dynamic-index"} Call at ${JSON.stringify(file.path)})`,
            provenance,
          );
        }
      };
      if (Call.is(node)) {
        const firstArgument = Call.argCount(node) > 0 ? Call.arg(node, 0) : undefined;
        const resolvedCallee = packageCalleeOfV1(valueAt([...path, Call.slots.callee]));
        const parent = stack.at(-2);
        const component = [...stack].reverse().find(ComponentDecl.is);
        const actionName =
          firstArgument !== undefined && Ident.is(firstArgument)
            ? Ident.name(firstArgument)
            : undefined;
        const actionResolution =
          component === undefined || actionName === undefined
            ? undefined
            : resolveBinding(
                {
                  modulePath: file.path,
                  component: { modulePath: file.path, localName: ComponentDecl.name(component) },
                  declIndex,
                },
                actionName,
              );
        const authenticatedInvoker =
          resolvedCallee?.package === SOLID_ROUTER_SPECIFIER &&
          resolvedCallee.export === "useAction" &&
          parent !== undefined &&
          VarDecl.is(parent) &&
          VarDecl.declKind(parent) === "const" &&
          VarDecl.init(parent) === node &&
          Ident.is(VarDecl.target(parent)) &&
          Call.argCount(node) === 1 &&
          actionResolution?.status === "bound" &&
          !("kind" in actionResolution.target) &&
          (declIndex.decls.get(actionResolution.target)?.declKind === "RouterClientActionDecl" ||
            declIndex.decls.get(actionResolution.target)?.declKind === "RouterServerActionDecl");
        auditCallee(
          resolvedCallee,
          allowedVehicleCalls.has(occurrenceKey(file.path, path)) || authenticatedInvoker,
        );
        return;
      }
      let value = valueAt([...path, OptionalChain.slots.base]);
      for (let index = 0; index < OptionalChain.segmentCount(node); index += 1) {
        const segment = OptionalChain.segment(node, index);
        if (ChainCall.is(segment)) auditCallee(packageCalleeOfV1(value), false);
        value = valueAfterChainSegment(value, segment as NormNode);
      }
    });
  }
  return { classifications, allowedServerFunctionImports };
}

/**
 * Derive the one vehicle opening untrusted inline-server correspondence needs from
 * the manifest derived from the recomputed import nodes. The opening is deliberately narrower than the
 * internal vehicle callback: package Calls must be the exact resolved Call of
 * one native leaf, or the exact GET wrapper owned by a query source. One leaf
 * cannot authorize another Router/server-functions occurrence.
 */
function boundedWireVehicleAdmission(
  files: readonly NormFile[],
  provenance: WireAdmissionProvenance,
  nativeAllowance: NativePackageCallAllowance | undefined,
): BoundedWireVehicleAdmission {
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const knownPaths = projectPathSet(files);
  let admitsRouter = false;
  const boundedSolidTypeMembers = new Set(["Accessor", "createSignal"]);
  const carriedSolidTypeMembers = new Set<string>();
  for (const file of files) {
    for (const node of moduleStatements(file.nf)) {
      if (NamespaceImportDecl.is(node)) {
        if (
          NamespaceImportDecl.targetKind(node) !== "package" ||
          NamespaceImportDecl.target(node) !== SOLID_CORE_SPECIFIER
        )
          continue;
        for (const member of NamespaceImportDecl.members(node)) {
          if (boundedSolidTypeMembers.has(member)) carriedSolidTypeMembers.add(member);
        }
        continue;
      }
      if (
        !ImportDecl.is(node) ||
        ImportDecl.targetKind(node) !== "package" ||
        ImportDecl.target(node) !== SOLID_CORE_SPECIFIER
      )
        continue;
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        const imported = ImportDecl.bindingImported(node, index);
        if (
          ImportDecl.bindingMode(node, index) === "type" &&
          boundedSolidTypeMembers.has(imported)
        ) {
          carriedSolidTypeMembers.add(imported);
        }
      }
    }
  }
  const carriesSolidTypeAuthority = carriedSolidTypeMembers.size > 0;
  const carriesSolidValueImports = files.some((file) =>
    file.imports.some((binding) => binding.specifier === SOLID_CORE_SPECIFIER),
  );
  const admitsSolidCore = carriesSolidTypeAuthority || carriesSolidValueImports;
  const installedTypeMembership = carriesSolidTypeAuthority
    ? new Map<string, ReadonlySet<string>>([[SOLID_CORE_SPECIFIER, carriedSolidTypeMembers]])
    : undefined;
  const hasNativeData = files.some((file) => nativeDataLeaves(file.nf).length > 0);
  if (hasNativeData) {
    if (nativeAllowance === undefined) {
      refuseAdmission(
        "wire module fails canonical re-validation (native package allowance missing)",
        provenance,
      );
    }
    const { classifications, allowedServerFunctionImports } = nativeAllowance;
    for (const file of files) {
      if (carriesDynamicRouterImport(file.nf)) {
        refuseAdmission(
          `wire module fails canonical re-validation (bounded native-data admission cannot authorize a dynamic Router import at ${JSON.stringify(file.path)})`,
          provenance,
        );
      }
      const invalidGetImport = file.imports.find(
        (binding) =>
          binding.specifier === SOLID_SERVER_FUNCTIONS_SPECIFIER &&
          !allowedServerFunctionImports.has(
            nativeImportKey(file.path, binding.local, binding.imported),
          ),
      );
      if (invalidGetImport !== undefined) {
        refuseAdmission(
          `wire module fails canonical re-validation (bounded native-data admission admits only the named GET export used by an explicit-GET query source at ${JSON.stringify(file.path)})`,
          provenance,
        );
      }
      // Every claimed leaf is what the classification pass writes for its call.
      const mismatch = classifications.get(file.path)?.mismatches[0];
      if (mismatch !== undefined) {
        refuseAdmission(
          `wire module fails canonical re-validation (native data leaf ${mismatch.actual} ${JSON.stringify(mismatch.name)} classifies as ${mismatch.expected} at ${JSON.stringify(file.path)})`,
          provenance,
        );
      }
    }
    return {
      normalizeOptions: {
        admitsVehicleSpecifier: (specifier) =>
          specifier === SOLID_ROUTER_SPECIFIER ||
          specifier === SOLID_CORE_SPECIFIER ||
          specifier === SOLID_SERVER_FUNCTIONS_SPECIFIER ||
          specifier === REACTIVE_DATA_SPECIFIER ||
          specifier === PROGRAMS_SPECIFIER ||
          specifier === CHAT_SPECIFIER,
        ...(installedTypeMembership === undefined
          ? {}
          : { authorImportableMembership: installedTypeMembership }),
      },
    };
  }
  for (const file of files) {
    if (carriesDynamicRouterImport(file.nf)) {
      refuseAdmission(
        `wire module fails canonical re-validation (bounded inline-carrier admission cannot authorize a dynamic Router import at ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    const carrierLocals = inlineRouterCarrierCalleeLocals(file, filesByPath, knownPaths);
    const routerImports = file.imports.filter(
      (binding) => binding.specifier === SOLID_ROUTER_SPECIFIER,
    );
    const moduleDeclarationLocals = new Set(
      moduleStatements(file.nf).flatMap((statement) => topLevelDeclNames(statement)),
    );
    for (const binding of routerImports) {
      const localBindings = file.imports.filter((candidate) => candidate.local === binding.local);
      const carrierShapes = carrierLocals.get(binding.local);
      if (
        localBindings.length !== 1 ||
        moduleDeclarationLocals.has(binding.local) ||
        (binding.imported !== SOLID_ROUTER_QUERY_EXPORT &&
          binding.imported !== SOLID_ROUTER_ACTION_EXPORT) ||
        carrierShapes === undefined ||
        carrierShapes.some((shape) => shape !== binding.imported)
      ) {
        refuseAdmission(
          `wire module fails canonical re-validation (Router import manifest does not correspond to an exact inline carrier at ${JSON.stringify(file.path)})`,
          provenance,
        );
      }
      admitsRouter = true;
    }
  }
  return {
    normalizeOptions:
      admitsRouter || admitsSolidCore
        ? {
            admitsVehicleSpecifier: (specifier) =>
              (admitsRouter && specifier === SOLID_ROUTER_SPECIFIER) ||
              (admitsSolidCore && specifier === SOLID_CORE_SPECIFIER),
            ...(installedTypeMembership === undefined
              ? {}
              : { authorImportableMembership: installedTypeMembership }),
          }
        : undefined,
  };
}

async function authenticateWireRoots(
  files: ReadonlyArray<WireAdmissionFile>,
  provenance: WireAdmissionProvenance,
): Promise<AuthenticatedWireRoots> {
  if (files.length === 0) {
    refuseAdmission("wire module fails canonical re-validation (empty project)", provenance);
  }
  const seen = new Set<string>();
  for (const file of files) {
    if ("inlineServerFunctionSites" in file) {
      refuseAdmission(
        "wire module fails canonical re-validation (caller-supplied inline server function sidecar)",
        provenance,
      );
    }
    if (seen.has(file.path)) {
      refuseAdmission(
        `wire module fails canonical re-validation (duplicate project path ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    seen.add(file.path);
  }

  const recomputedByPath = new Map<string, NormNode>();
  const ordered = byPathOrder(files);
  for (const file of ordered) {
    if (file.nf.kind !== "Module") {
      refuseAdmission(
        `wire module fails canonical re-validation (expected Module root at ${JSON.stringify(file.path)}, got ${file.nf.kind})`,
        provenance,
      );
    }
    await walkStructuralGates(file.nf, provenance);
    let recomputed: NormNode;
    try {
      recomputed = await recomputeCanonicalModule(file.nf);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      refuseAdmission(
        `wire module fails canonical re-validation (recompute failed at ${JSON.stringify(file.path)}: ${message})`,
        provenance,
      );
    }
    if (!deepEqualNode(file.nf, recomputed)) {
      refuseAdmission(
        `wire module fails canonical re-validation (module recompute-and-compare at ${JSON.stringify(file.path)}: claimed content ids do not survive recompute)`,
        provenance,
      );
    }
    const unsettled = unsettledImportBinding(recomputed);
    if (unsettled !== undefined) {
      refuseAdmission(
        unsettled.mode === "value"
          ? `wire module fails canonical re-validation (value import binding ${JSON.stringify(unsettled.local)} that no value position reads at ${JSON.stringify(file.path)}; its mode is type)`
          : `wire module fails canonical re-validation (type import binding ${JSON.stringify(unsettled.local)} that a value position reads at ${JSON.stringify(file.path)}; its mode is value)`,
        provenance,
      );
    }
    recomputedByPath.set(file.path, recomputed);
  }

  // The manifest is derived from the recomputed import nodes, routed across the claimed modules
  // as normalization routes across the project; a carried manifest is only a claim about it.
  const moduleAt = (path: string): NormNode | undefined => recomputedByPath.get(path);
  const recomputedFiles: NormFile[] = [];
  for (const file of ordered) {
    const recomputed = recomputedByPath.get(file.path)!;
    const imports: ReadonlyArray<ImportBinding> = Object.freeze([
      ...deriveImportManifestV1(file.path, recomputed, moduleAt),
    ]);
    if (file.imports !== undefined && !sameImports(file.imports, imports)) {
      refuseAdmission(
        `wire module fails canonical re-validation (carried import manifest diverges from the manifest its import nodes derive at ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    recomputedFiles.push({ path: file.path, nf: recomputed, imports });
  }

  const claimedProject: NormProject = {
    files: Object.freeze(recomputedFiles),
    autofixCount: 0,
    rewrites: Object.freeze([]),
    // Empty rather than collected, and the distinction is real: this value is a
    // CLAIM assembled to recompute an identity, not an admission result handed
    // to an author. Degrades are a price on admission and are not
    // inputs to `projectIdOf` — collecting them here would put an advisory
    // diagnostic inside an identity computation. The compact-wire lane emits its
    // own KST_CLASS_STRING_NOT_STATIC through `admitClassName`, which is the emitter for this lane.
    classDegrades: [],
  };
  let projectId: ModuleProjectId;
  try {
    projectId = await projectIdOf(claimedProject);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    refuseAdmission(
      `wire module fails canonical re-validation (project id failed (${message}))`,
      provenance,
    );
  }

  const exportsByPath = new Map<string, ReadonlySet<string>>();
  for (const file of recomputedFiles) {
    const names = new Set<string>();
    for (const statement of moduleStatements(file.nf)) {
      if ((statement as { readonly exported?: true }).exported === true) {
        for (const name of topLevelDeclNames(statement)) names.add(name);
      }
    }
    exportsByPath.set(file.path, names);
  }
  return { files: Object.freeze(recomputedFiles), admission: { projectId, exportsByPath } };
}

async function admitAuthenticatedWireProject(
  authenticated: AuthenticatedWireRoots,
  provenance: WireAdmissionProvenance,
  normalizeOptions?: InternalWireAdmissionOptions,
): Promise<ProjectAdmission> {
  const recomputedFiles = authenticated.files;
  const nativePackageAllowance = enforceNativePackageCallOccurrences(
    recomputedFiles,
    provenance,
    normalizeOptions?.retainedSource === true,
  );
  const boundedWire =
    provenance === "wire"
      ? boundedWireVehicleAdmission(recomputedFiles, provenance, nativePackageAllowance)
      : undefined;
  const baseReLowerOptions = boundedWire?.normalizeOptions ?? normalizeOptions;

  // ── (b) Project fixpoint: print ALL files → honest normalizeProjectModules ────
  const claimedProject: NormProject = {
    files: Object.freeze(recomputedFiles),
    autofixCount: 0,
    rewrites: Object.freeze([]),
    // Empty rather than collected, and the distinction is real: this value is a
    // CLAIM assembled to recompute an identity, not an admission result handed
    // to an author. Degrades are a price on admission and are not
    // inputs to `projectIdOf` — collecting them here would put an advisory
    // diagnostic inside an identity computation. The compact-wire lane emits its
    // own KST_CLASS_STRING_NOT_STATIC through `admitClassName`, which is the emitter for this lane.
    classDegrades: [],
  };

  let printed: ReadonlyArray<{ path: string; text: string }>;
  try {
    printed = printProject(claimedProject);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    refuseAdmission(
      `wire module fails canonical re-validation (project fixpoint: cannot print candidate (${msg}))`,
      provenance,
    );
  }
  // The re-lower runs the classification pass: a claimed data declaration kind the pass
  // would not write changes a content id and fails the fixpoint below. Its markers name the
  // claimed nodes' own records, which the print wrote.
  const claimedRecords = catalogRecordsOfModulesV1(recomputedFiles.map((file) => file.nf));
  const reLowerOptions: NormalizeProjectOptions = {
    ...baseReLowerOptions,
    catalogRecords: (digest) => claimedRecords.get(digest),
  };

  let relowered: NormProject;
  try {
    // HONEST normalize entry — the exact same module normalization the source
    // path runs (normalizeProject calls this layer for its modules). No parser
    // variant or caller-supplied wire flags. The inline-server exception is derived
    // above from the manifest of the recomputed import nodes and admits only a
    // statically imported Router `query` / `action` that directly owns an exact
    // inline carrier. Import nodes print as import statements, so the re-lowered
    // content ids also cover every import; cross-file refs resolve via the
    // project export map inside normalizeProjectModules. The stylesheet is not re-lowered here: graph
    // treats its engine-minted id as opaque, so it cannot drift under a re-print.
    relowered = await normalizeProjectModules(
      printed.map((p) => ({ path: p.path, source: p.text })),
      reLowerOptions,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = e instanceof NormalizeError ? e.code : undefined;
    refuseAdmission(
      `wire module fails canonical re-validation (project fixpoint: re-lower of printed project failed${code ? ` (${code})` : ""}: ${msg})`,
      provenance,
    );
  }

  if (relowered.files.length !== recomputedFiles.length) {
    refuseAdmission(
      "wire module fails canonical re-validation (project fixpoint: file count diverges after re-lower)",
      provenance,
    );
  }

  const claimedByPath = new Map(recomputedFiles.map((f) => [f.path, f]));
  for (const file of relowered.files) {
    const claimed = claimedByPath.get(file.path);
    if (claimed === undefined) {
      refuseAdmission(
        `wire module fails canonical re-validation (project fixpoint: unexpected path after re-lower ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    if (file.nf.id !== claimed.nf.id) {
      refuseAdmission(
        `wire module fails canonical re-validation (project fixpoint: re-lowered content id diverges from recomputed at ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
    if (
      !sameInlineServerFunctionSites(
        collectInlineServerFunctionSites(claimed.nf, file.path),
        collectInlineServerFunctionSites(file.nf, file.path),
      )
    ) {
      refuseAdmission(
        `wire module fails canonical re-validation (project fixpoint: inline server function sites diverge at ${JSON.stringify(file.path)})`,
        provenance,
      );
    }
  }

  let claimedId: string;
  let reloweredId: string;
  try {
    claimedId = await projectIdOf(claimedProject);
    reloweredId = await projectIdOf(relowered);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    refuseAdmission(
      `wire module fails canonical re-validation (project fixpoint: project id failed (${msg}))`,
      provenance,
    );
  }
  if (claimedId !== reloweredId) {
    refuseAdmission(
      "wire module fails canonical re-validation (project fixpoint: re-lowered project id diverges from recomputed)",
      provenance,
    );
  }

  // ── Canonically self-consistent export set ────────────────────────────────
  // Projected from the wire-carried flags after the complete module tree was
  // canonically recomputed once and its claimed ids were checked. Consumers key
  // identity qualification (bare vs `path#name`) off this. See
  // {@link ProjectAdmission}.
  return authenticated.admission;
}
