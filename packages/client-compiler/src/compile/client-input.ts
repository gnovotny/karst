import { isProxy } from "node:util/types";
import { parseSync, transformFromAstSync, transformSync, types as t } from "@babel/core";
import {
  canonicalBytewiseCompare,
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceMapOccurrencesOf,
  authenticatedSourceCommentsOf,
  entityStatementFromNorm,
  formatNamedImport,
  inlineServerFunctionSitesOf,
  authoredUseMarkerForProjectedOccurrence,
  fileRouteClientFileV1,
  fileRouteClientProjectV1,
  fileRouteMixedClientProjectionV1,
  fileRouteModuleFactsV1,
  fileRouteRootDeclarationsV1,
  isFileRouteGeneratedModuleSpecifierV1,
  isFileRouteModulePathV1,
  nativeFileRouteIdV1,
  nativeFileRouteOutletIdV1,
  NATIVE_GENERATED_ROOT_PATH_V1,
  nativeRouteAuthoredRouterSlotV1,
  nativeRouteDeclarationSlotV1,
  nativeRouteGeneratedEntrySlotV1,
  printModuleDeclaration,
  printTopLevelDeclWithSites,
  type PrintImportSpecifiersV1,
  type NormFile,
  type NormProject,
  type ImportBinding,
} from "@karst/nf-transform";
import {
  attachmentDeclarationFactsV1,
  childAt,
  collectDeclFreeReferences,
  exactImportSpecifier,
  forEachRuntimeChild,
  importTargetOf,
  type AttachmentHostBindingsV1,
  INLINE_SERVER_FUNCTION_SLOT,
  isIssuedContentAddressedNode,
  lazyRouteRowsOfModuleV1,
  unwrapAsExpr,
  lazyRouteTargetSlotV1,
  mapChildren,
  resolutionCacheV1,
  resolveSpecifier,
  someRuntimeChild,
  type DeclNode,
  moduleCodeStatementsV1,
  moduleStatements,
  nodeAtPath,
  type RoutingConfigurationV1,
  staticStringValue,
  moduleStringConstantV1,
} from "@karst/nf-core";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import { nativeDirectiveFunctionId } from "@karst/server-operation/query/native-identity";
import {
  bindingNames,
  compiledServerCallableParts,
  declarationLocalName,
  declarationLocalNames,
  declaredFunction,
  HOIST_EXCLUSIONS,
  collectScopeBindings,
  isActionDecl,
  isImportStatement,
  isServerModuleExport,
  isServerTierFunction,
  isProjectSpecifier,
  opensScope,
  retainedServerCallableParts,
  walkLexicalScopes,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import {
  Arrow,
  Block,
  Call,
  ClassDecl,
  ComponentDecl,
  DynamicImport,
  Element,
  ExprStmt,
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  InlineServerFunction,
  InterfaceDecl,
  SideEffectImport,
  Module,
  NamespaceImportDecl,
  ParamList,
  Param,
  PatternParam,
  RouterDeclaration,
  RouterServerQueryDecl,
  StrLit,
  Try,
  TypeAliasDecl,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  nativeDirectiveBindingName,
  nativeSolidDataOperationsOf,
  nativeServerIdentitiesV1,
  nativeServerReferenceIdOf,
  nativeCallableKeyOf,
  authoredSiteRefKey,
  authoredSiteRosterRowsByRefV1,
  isCanonicalAuthoredSiteRosterV1,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredDeclarationRef,
  validateAuthoredSiteRoster,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type SlotId,
  NATIVE_ROUTER_LEAVE_HOOK_KEY,
  APPLICATION_NAVIGATE_EVENT,
  ROUTER_NAVIGATION_PROBES_KEY,
} from "@karst/atlas";

import {
  ClientCompileError,
  ClientDuplicateBindingError,
  type AdmittedServerOperationStub,
  type AdmittedServerReferenceOccurrence,
  type AdmittedServerReferenceRecord,
  type AdmittedServerReferences,
  type DroppedName,
  type EmitRevisionInput,
  type ClientOwnerCompilationFactsV1,
  type ClientOwnerResolvedTargetInputV1,
  type ClientResolvedProjectSpecifierV1,
  type ClientSourceOriginsV1,
  type NfIdLookup,
  type NfIdRecord,
  type NativeRouterActionEmissionProjectionInput,
  type NativeRouterActionProjectionInput,
  type NativeRouterComponentEmissionInput,
  type NativeRouterTreeProjectionInput,
  type AdmittedNativeRouterActionProjection,
  type NativeRouterQueryCensusInput,
  type NativeRouterQueryReferenceEmissionInput,
  type ManagedQueryReadPlan,
  type NativeActiveKeyDeliveryInput,
  type NativeSingleFlightPublicationPlan,
  type NativeRouterQueryStub,
  ClientReservedBindingError,
  ClientUnloadableSpecifierError,
} from "./contracts";
import { isInternalPartitionSpecifier } from "./ecosystem-specifiers";
import { projectSourceOrigins, sourceMapWarningV1 } from "./source-map";
import { reuseAssertEnabled, workAudit, workCount } from "@karst/crypto/work";
import { type ClientRestoreGuardV1 } from "./compile-job-restore";
import { resolveClientEntry } from "./client-entry";
import { nfIdLookupOfTable, nfIdTableOf } from "./declaration-job";
import { offsetManagedQueryReadPlan, planManagedQueryReads } from "./managed-query-census";
import {
  admitNativeRouterActionEmission,
  admitNativeRouterActionProjection,
  projectedNativeRouterActionUseRecord,
  rebaseNativeRouterActionUse,
  routerServerDeclarationPathsV1,
} from "./native-action-census";
import {
  admitNativeQueryReferences,
  admitNativeRouterTreeProjection,
} from "./native-router-tree-census";
import { attachNativeActiveKeyDelivery, deriveNativeActiveKeyDelivery } from "./native-active-key";
import { deriveNativeSingleFlightPublication } from "./native-single-flight";
import { pickOccupiedLocal } from "./occupancy";
import { NATIVE_ROUTE_ID_INFO_KEY } from "@karst/client-runtime/image-shared";
import {
  HELM_ROOT_SLOT_NAME,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
} from "@karst/client-runtime/image-shared";
import {
  isModuleScopeSlot,
  moduleScopeBindingName,
  moduleScopeSlot,
} from "@karst/client-runtime/image-shared";

interface ModuleScopeRead {
  readonly slot: SlotId;
  readonly names: readonly string[];
  /** The subset of `names` bound by a module `let` or `var`, read through record accessors. */
  readonly live: readonly string[];
  /** Run the scope for its statements (`ModuleScopeReadRow.load`). */
  readonly load?: true;
}

interface ModuleScopeEmission {
  readonly reads: readonly ModuleScopeRead[];
  readonly recordNames: readonly Readonly<{ authored: string; emitted: string; live: boolean }>[];
  /**
   * Project components this declaration calls directly (`Row(props)`). The call runs the callee's
   * current body inside this declaration's own run, so this declaration re-runs when the callee
   * changes, as a scope reader does when its scope is recreated. Present only when not empty.
   */
  readonly calls?: readonly SlotId[];
  /**
   * Set on a module scope that holds an `import()`: its emitted bytes name its file's import
   * table, so the table's id is part of what its readers link against (`linkSourcesOfV1`).
   */
  readonly namesImportTable?: true;
  /**
   * Set on a module scope that declares a class: each run of the scope mints a new class, so a
   * patch that recreates the scope reloads the document (`classScopes`, Reload continuity).
   */
  readonly declaresClass?: true;
}

const MODULE_SCOPE_EMISSION = new WeakMap<
  EmitRevisionInput["declarations"][number],
  ModuleScopeEmission
>();
/**
 * The normalized content id of each component declaration and function slot body. It marks the
 * declaration as one a direct caller links against, and is what the caller's salt reads when the component has no
 * compiled chunk (`linkSourcesOfV1`).
 */
const COMPONENT_LINK_ID = new WeakMap<EmitRevisionInput["declarations"][number], string>();

/**
 * What a linked reader's salt hashes for `declaration` before compilation: a module scope's
 * source, or a component's content id, which `linkSourcesOfV1` replaces with the hash of the
 * component's compiled code. Undefined for a declaration nothing links against.
 */
export function linkSourceOfDeclaration(
  declaration: EmitRevisionInput["declarations"][number],
): string | undefined {
  return isModuleScopeSlot(declaration.def)
    ? declaration.source
    : COMPONENT_LINK_ID.get(declaration);
}

export function moduleScopeEmissionForDeclaration(
  declaration: EmitRevisionInput["declarations"][number],
): ModuleScopeEmission | undefined {
  return MODULE_SCOPE_EMISSION.get(declaration);
}

type ModuleScopeDisposition =
  | "entry"
  | "import"
  | "scope"
  | "server"
  /** Module-owned catalog metadata: nothing is emitted for it. */
  | "metadata"
  | "unhandled"
  | "not-a-module-child";

/**
 * Closed over NF's kind vocabulary. A kind added to `KINDS` and not here is a
 * compile error (TS2741). `unhandled` / `not-a-module-child` fail closed at
 * runtime rather than being skipped.
 *
 * Placement model: the wrap (`export default (client) => {…}`) is not module
 * scope. A declaration that does not need `client` (`VarDecl`, `FuncDecl`,
 * statements) stays at module scope — if the name is rewritten, the original
 * spelling is a drop. A declaration that needs `client` (`ComponentDecl`) moves
 * into the wrap and is tagged there (the wrap is one scope after merge);
 * the original spelling is a drop at module scope. There is no third
 * state: a moved name is either emitted where module-scope code can reach it,
 * or it is recorded as a drop so a leftover reference is KST_CLIENT_COMPILE_FAILED, not a
 * `ReferenceError` at evaluation. An imported name is not exempt: if the
 * target lives wrap-only, the import local is a drop at module scope and
 * its wrap tag is written only into `wrapRemaps`. Untagged wrap-resident
 * names last-win.
 *
 * A component's function is bound only in the component's own chunk. Every
 * read of the component as a value (`{ icon: Dot }`, `props.as === Dot`), at
 * module scope, in another component or in the component itself, reads its
 * slot handle through `_$ref` (`componentRefs`): one object per slot, which
 * renders the current body. A direct call from another chunk (`Dot(props)`)
 * runs the slot's current definition through `_$ref(slot, "call")`, and the
 * caller is linked to the callee (`ModuleScopeEmission.calls`). Neither form
 * leaves the wrap name behind, so neither is a drop; `new Dot()` and a
 * template tag still are.
 */
export const MODULE_SCOPE_DISPOSITION: Record<NormKind, ModuleScopeDisposition> = {
  Module: "not-a-module-child",
  Block: "scope",
  Missing: "not-a-module-child",
  Instance: "not-a-module-child",
  InstanceMember: "not-a-module-child",
  Assembly: "metadata",
  // Named consts and FuncDecl stay at module scope (and are file-disambiguated).
  // ComponentDecl moves into the wrap and is tagged there (same scheme).
  // Collection declarations are already projected out by authenticated NF;
  // native primitives are ordinary imported calls.
  VarDecl: "scope",
  ExprStmt: "scope",
  Return: "unhandled",
  If: "scope",
  While: "scope",
  ForOf: "scope",
  For: "scope",
  VarDeclList: "not-a-module-child",
  SwitchStmt: "scope",
  Case: "not-a-module-child",
  Default: "not-a-module-child",
  Break: "unhandled",
  Continue: "unhandled",
  FuncDecl: "scope",
  InlineServerCallableDecl: "server",
  // An expression: its projection replaces it inside the enclosing declaration.
  InlineServerFunction: "not-a-module-child",
  CoreActionDecl: "scope",
  RouterClientActionDecl: "scope",
  RouterServerActionDecl: "scope",
  RouterClientQueryDecl: "scope",
  RouterServerQueryDecl: "scope",
  TypeAliasDecl: "scope",
  InterfaceDecl: "scope",
  InterfaceHeritageList: "not-a-module-child",
  InterfaceMembers: "not-a-module-child",
  ImportDecl: "import",
  NamespaceImportDecl: "import",
  SideEffectImport: "import",
  ComponentDecl: "entry",
  ComponentParams: "not-a-module-child",
  ComponentPropsParam: "not-a-module-child",
  Ident: "not-a-module-child",
  This: "not-a-module-child",
  ImportMetaEnv: "not-a-module-child",
  NumLit: "not-a-module-child",
  StrLit: "not-a-module-child",
  BoolLit: "not-a-module-child",
  NullLit: "not-a-module-child",
  TemplateLit: "not-a-module-child",
  TaggedTemplate: "not-a-module-child",
  Unary: "not-a-module-child",
  Await: "not-a-module-child",
  Yield: "not-a-module-child",
  Binary: "not-a-module-child",
  Logical: "not-a-module-child",
  Cond: "not-a-module-child",
  Assign: "not-a-module-child",
  Update: "not-a-module-child",
  Call: "not-a-module-child",
  // A collection declaration is a top-level initializer or expression statement, never a statement itself.
  CollectionDecl: "not-a-module-child",
  DynamicImport: "not-a-module-child",
  Member: "not-a-module-child",
  Index: "not-a-module-child",
  Arrow: "not-a-module-child",
  FunctionExpr: "not-a-module-child",
  OptionalChain: "not-a-module-child",
  ChainMember: "not-a-module-child",
  ChainIndex: "not-a-module-child",
  ChainCall: "not-a-module-child",
  ParamList: "not-a-module-child",
  Param: "not-a-module-child",
  PatternParam: "not-a-module-child",
  ObjectLit: "not-a-module-child",
  Prop: "not-a-module-child",
  MethodProp: "not-a-module-child",
  ComputedProp: "not-a-module-child",
  ComputedMethodProp: "not-a-module-child",
  ArrayLit: "not-a-module-child",
  TypeAnn: "not-a-module-child",
  ComputedPatternProp: "not-a-module-child",
  TypeRef: "not-a-module-child",
  TypeKeyword: "not-a-module-child",
  LiteralType: "not-a-module-child",
  TemplateType: "not-a-module-child",
  UnionType: "not-a-module-child",
  IntersectionType: "not-a-module-child",
  ArrayType: "not-a-module-child",
  TupleType: "not-a-module-child",
  OptionalType: "not-a-module-child",
  RestType: "not-a-module-child",
  NamedTupleMember: "not-a-module-child",
  FunctionType: "not-a-module-child",
  ConstructorType: "not-a-module-child",
  ObjectType: "not-a-module-child",
  PropertySig: "not-a-module-child",
  MethodSig: "not-a-module-child",
  GetterSig: "not-a-module-child",
  SetterSig: "not-a-module-child",
  CallSig: "not-a-module-child",
  ConstructSig: "not-a-module-child",
  IndexSig: "not-a-module-child",
  ComputedPropertySig: "not-a-module-child",
  ComputedMethodSig: "not-a-module-child",
  ComputedGetterSig: "not-a-module-child",
  ComputedSetterSig: "not-a-module-child",
  ComputedName: "not-a-module-child",
  TypeOperator: "not-a-module-child",
  IndexedAccessType: "not-a-module-child",
  ConditionalType: "not-a-module-child",
  InferType: "not-a-module-child",
  MappedType: "not-a-module-child",
  TypeQuery: "not-a-module-child",
  ImportType: "not-a-module-child",
  ImportAttrs: "not-a-module-child",
  ThisType: "not-a-module-child",
  TypePredicate: "not-a-module-child",
  TypeArgs: "not-a-module-child",
  TypeParams: "not-a-module-child",
  TypeParam: "not-a-module-child",
  AsExpr: "not-a-module-child",
  NonNull: "not-a-module-child",
  Element: "not-a-module-child",
  AttrList: "not-a-module-child",
  Fragment: "not-a-module-child",
  Attr: "not-a-module-child",
  SpreadAttr: "not-a-module-child",
  JsxText: "not-a-module-child",
  RefWire: "not-a-module-child",
  PropRead: "not-a-module-child",
  New: "not-a-module-child",
  Throw: "scope",
  Try: "scope",
  Spread: "not-a-module-child",
  ArrayPattern: "not-a-module-child",
  ObjectPattern: "not-a-module-child",
  PatternProp: "not-a-module-child",
  PatternDefault: "not-a-module-child",
  RestElement: "not-a-module-child",
  // A class stays at module scope, as a FuncDecl.
  ClassDecl: "scope",
  ClassField: "not-a-module-child",
  ClassMethod: "not-a-module-child",
  ClassConstructor: "not-a-module-child",
  Super: "not-a-module-child",
  RegexLit: "not-a-module-child",
  AssignArrayPattern: "not-a-module-child",
  AssignObjectPattern: "not-a-module-child",
  AssignPatternProp: "not-a-module-child",
  AssignDefault: "not-a-module-child",
  AssignRest: "not-a-module-child",
  // An enum stays at module scope, as a class.
  EnumDecl: "scope",
  EnumMember: "not-a-module-child",
  // `declare global` is erased, as a type alias.
  GlobalAugmentation: "scope",
  AmbientVar: "not-a-module-child",
  PrivateMember: "not-a-module-child",
  ClassComputedField: "not-a-module-child",
  ClassComputedMethod: "not-a-module-child",
  ClassMethodOverload: "not-a-module-child",
  // A function overload signature is erased, as a type alias.
  FuncOverload: "scope",
};

/** Runtime values supplied only to the server projection; the browser entry is intentionally empty. */
function isServerOnlyClientImport(specifier: string): boolean {
  return isReservedCapabilitySpecifier(specifier) || specifier === "karst/db/schema";
}

/**
 * Import target spelling for a declaration's text: an `import("…")` type spells its target from
 * the file without the project path set (a twin extension may drop). The compile erases types.
 */
function typeOnlySpecifiers(file: NormFile): PrintImportSpecifiersV1 {
  return { modulePath: file.path, knownPaths: NO_PATHS };
}

const NO_PATHS: ReadonlySet<string> = new Set();

function printImportBlock(file: NormFile, projectedReferences: ReadonlySet<string>): string {
  const omittedServerOnly = new Set(
    file.imports.flatMap((binding) =>
      isServerOnlyClientImport(binding.specifier) &&
      !file.imports.some(
        (candidate) =>
          candidate.specifier === binding.specifier && projectedReferences.has(candidate.local),
      )
        ? [binding.specifier]
        : [],
    ),
  );
  // The routed manifest names every value binding a declaration's input needs; type-only
  // bindings are erased by the compile, so import nodes print nothing here. No module named
  // `virtual:file-routes` is loaded: the file-pages Router inlines the manifest it reads, and
  // KST_ROUTER_ROOT_CONFLICT refuses every other use, so the router module's other declarations read none.
  const manifest = file.imports.filter(
    (binding) =>
      !omittedServerOnly.has(binding.specifier) && binding.specifier !== "virtual:file-routes",
  );
  const groups = new Map<string, ImportBinding[]>();
  for (const binding of manifest) {
    const bucket = groups.get(binding.specifier);
    if (bucket) bucket.push(binding);
    else groups.set(binding.specifier, [binding]);
  }
  const lines: string[] = [];
  for (const specifier of [...groups.keys()].sort()) {
    const seen = new Set<string>();
    const bindings = groups
      .get(specifier)!
      .filter((binding) => {
        const key = `${binding.imported}\0${binding.local}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.imported.localeCompare(b.imported) || a.local.localeCompare(b.local));
    for (const binding of bindings.filter((candidate) => candidate.imported === "*")) {
      lines.push(`import * as ${binding.local} from ${JSON.stringify(specifier)};`);
    }
    const named = bindings
      .filter((candidate) => candidate.imported !== "*")
      .map(formatNamedImport)
      .join(", ");
    if (named.length > 0) lines.push(`import { ${named} } from ${JSON.stringify(specifier)};`);
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

function dispositionOf(kind: NormKind): ModuleScopeDisposition {
  if (Object.prototype.hasOwnProperty.call(MODULE_SCOPE_DISPOSITION, kind)) {
    return MODULE_SCOPE_DISPOSITION[kind];
  }
  return "unhandled";
}

function containsDynamicImport(node: NormNode): boolean {
  return dynamicImportFactsV1(node).contains;
}

/**
 * A client function holding an `import()`: a slot body in its file's wrap, read elsewhere through
 * `_$ref(slot, "call")`. A server function becomes an admitted stub instead.
 */
function isFunctionSlotBody(node: NormNode): boolean {
  return (
    dispositionOf(node.kind) === "scope" &&
    declaredFunction(node) !== undefined &&
    containsDynamicImport(node) &&
    !(node.kind === "FuncDecl" && isServerTierFunction(node)) &&
    !isServerModuleExport(node)
  );
}

/** Whether `node` holds an inline `"use server"` function: a source-only body carrier projection must replace. */
// Runtime-analysis walker: a source-only body carrier is a runtime fact.
function containsInlineSourceServerFunction(node: NormNode): boolean {
  return (
    InlineServerFunction.is(node) || someRuntimeChild(node, containsInlineSourceServerFunction)
  );
}

function nativeServerDeclarations(
  project: NormProject,
  kind: "RouterServerActionDecl" | "RouterServerQueryDecl",
): readonly { readonly path: string; readonly node: NormNode }[] {
  const rows: Array<{ readonly path: string; readonly node: NormNode }> = [];
  for (const file of project.files) {
    for (const at of routerServerDeclarationPathsV1(file.nf)[kind]) {
      rows.push(Object.freeze({ path: file.path, node: nodeAtPath(file.nf, at)! }));
    }
  }
  return Object.freeze(rows);
}

function boundNames(node: NormNode): readonly string[] {
  return declarationLocalNames(node);
}

function bindingName(node: NormNode): string | undefined {
  const names = boundNames(node);
  if (names.length >= 1) return names[0];
  return declarationLocalName(node);
}

/** Printer records moved down by `lineShift` lines, as a new frozen table. */
function shiftedNfIdTable(
  records: readonly NfIdRecord[],
  lineShift: number,
): readonly NfIdRecord[] {
  return Object.freeze(
    records.map((rec) => Object.freeze({ ...rec, startLine: rec.startLine + lineShift })),
  );
}

/** A declaration without printer records: every lookup misses. */
const NO_NF_IDS = nfIdLookupOfTable(Object.freeze([]));

// A projection carries its explicit unchanged-path rule and removed subtrees.
// Replacing a server callable with a generated Ident never transfers its origin.
const SOURCE_PROJECTION_GAPS = new WeakMap<NormNode, readonly (readonly number[])[]>();
const GENERATED_CLIENT_DECLARATIONS = new WeakSet<EmitRevisionInput["declarations"][number]>();
const CLIENT_SOURCE_ORIGINS = new WeakMap<
  EmitRevisionInput["declarations"][number],
  ClientSourceOriginsV1
>();
const SOURCE_ORIGIN_FILES = new WeakMap<
  NormFile,
  Readonly<{
    source: ClientSourceOriginsV1["source"];
    byTopLevel: ReadonlyMap<
      number,
      ReadonlyMap<
        string,
        NonNullable<ReturnType<typeof authenticatedSourceMapOccurrencesOf>>[number]
      >
    >;
  }>
>();
const sourceOccurrencePath = (path: readonly number[]): string =>
  `root${path.map((part) => `.${part}`).join("")}`;

function declarationSourceOrigins(
  file: NormFile,
  node: NormNode,
  topLevelIndex: number,
  printed: Pick<ReturnType<typeof printTopLevelDeclWithSites>, "text" | "occurrenceSpans">,
  prefix: string,
): ClientSourceOriginsV1 | undefined {
  let retained = SOURCE_ORIGIN_FILES.get(file);
  if (retained === undefined) {
    const text = authenticatedAuthoredSourceTextOf(file);
    const rows = authenticatedSourceMapOccurrencesOf(file);
    const comments = authenticatedSourceCommentsOf(file);
    if (text === null || rows === null || comments === null) return undefined;
    const byTopLevel = new Map<number, Map<string, (typeof rows)[number]>>();
    for (const row of rows) {
      const index = row.occurrencePath[0];
      if (index === undefined) continue;
      const occurrences = byTopLevel.get(index) ?? new Map();
      occurrences.set(sourceOccurrencePath(row.occurrencePath.slice(1)), row);
      byTopLevel.set(index, occurrences);
    }
    retained = Object.freeze({
      source: Object.freeze({ path: file.path, text, fingerprint: comments.sourceFingerprint }),
      byTopLevel,
    });
    SOURCE_ORIGIN_FILES.set(file, retained);
  }
  const occurrences = retained.byTopLevel.get(topLevelIndex);
  const gaps = SOURCE_PROJECTION_GAPS.get(node) ?? [];
  const generatedRanges: Array<{ start: number; end: number }> =
    prefix.length === 0 ? [] : [{ start: 0, end: prefix.length }];
  const spans: ClientSourceOriginsV1["spans"][number][] = [];
  for (const printedSpan of printed.occurrenceSpans) {
    const path = printedSpan.occurrencePath;
    const generatedStart = prefix.length + printedSpan.startOffset;
    const generatedEnd = prefix.length + printedSpan.endOffset;
    if (generatedEnd <= generatedStart) continue;
    const gap = gaps.find((candidate) => {
      const gapPath = sourceOccurrencePath(candidate);
      return path === gapPath || path.startsWith(`${gapPath}.`);
    });
    if (gap !== undefined) {
      generatedRanges.push(Object.freeze({ start: generatedStart, end: generatedEnd }));
      continue;
    }
    const original = occurrences?.get(path);
    if (original === undefined) continue;
    spans.push(
      Object.freeze({
        generatedStart,
        generatedEnd,
        authoredStart: original.start,
        authoredEnd: original.end,
        occurrencePath: sourceOccurrencePath(original.occurrencePath),
      }),
    );
  }
  return Object.freeze({
    canonicalSource: `${prefix}${printed.text}`,
    source: retained.source,
    spans: Object.freeze(spans),
    generatedRanges: Object.freeze(generatedRanges.map((range) => Object.freeze(range))),
  });
}

/** A bare string statement (`"use client"`). */
function isDirectiveStatement(node: NormNode): boolean {
  return ExprStmt.is(node) && StrLit.is(ExprStmt.expression(node));
}

/**
 * A declaration's print, free references and runtime references are functions of its content,
 * and its print also of its file path, which spells its `import("…")` type targets
 * (`typeOnlySpecifiers`). Normalization issues new nodes on every derivation, and an edit to one
 * declaration rebuilds the client input of its whole module, in the revision lane and again in
 * the claim partition. These stores keep each fact by the declaration's content key, so each
 * declaration is printed and walked once until its content changes. Everything else
 * `sourceForDecl` reads (the file's import block, its source text and offsets for origins) is
 * read again on every call. Least recently used first out.
 */
const DECLARATION_FACT_LIMIT = 4096;

interface DeclarationPrintV1 {
  readonly text: string;
  readonly occurrenceSpans: ReturnType<typeof printTopLevelDeclWithSites>["occurrenceSpans"];
  readonly nfIdRecords: readonly NfIdRecord[];
  /** The record lookup by the line count of the import block printed above the declaration. */
  readonly lookups: Map<number, NfIdLookup>;
}

interface DeclarationReferencesV1 {
  readonly free: readonly string[];
  runtime?: readonly string[];
}

const DECLARATION_PRINTS = new Map<string, DeclarationPrintV1>();
const DECLARATION_REFERENCES = new Map<string, DeclarationReferencesV1>();
const PROJECTED_USE_RECORDS = new Map<
  string,
  ReturnType<typeof printTopLevelDeclWithSites>["authoredUseRecords"]
>();

function rememberDeclarationFact<V>(
  store: Map<string, V>,
  key: string,
  value: V,
  limit = DECLARATION_FACT_LIMIT,
): V {
  store.set(key, value);
  if (store.size > limit) store.delete(store.keys().next().value!);
  return value;
}

function recalledDeclarationFact<V>(store: Map<string, V>, key: string): V | undefined {
  const value = store.get(key);
  if (value !== undefined) {
    store.delete(key);
    store.set(key, value);
  }
  return value;
}

/**
 * The content key of a projected declaration (`replaceServerSources`): the key of the node it
 * was projected from, and the replaced paths with their emitted names, which determine it.
 */
const PROJECTED_CONTENT_KEYS = new WeakMap<NormNode, string>();

/**
 * A key that determines `node`'s whole content: the content id of an issued node (its tree is
 * immutable and its id hashes every field below it), or a projection's key. Undefined for any
 * other node, whose facts are computed on every call.
 */
function declarationContentKeyV1(node: NormNode): string | undefined {
  return isIssuedContentAddressedNode(node) ? node.id : PROJECTED_CONTENT_KEYS.get(node);
}

function printedDeclarationV1(file: NormFile, node: NormNode): DeclarationPrintV1 {
  const content = declarationContentKeyV1(node);
  const key = content === undefined ? undefined : `${file.path}\0${content}`;
  const recalled = key === undefined ? undefined : recalledDeclarationFact(DECLARATION_PRINTS, key);
  if (recalled !== undefined) return recalled;
  const printed = printTopLevelDeclWithSites(node, undefined, typeOnlySpecifiers(file));
  const fact: DeclarationPrintV1 = Object.freeze({
    text: printed.text,
    occurrenceSpans: printed.occurrenceSpans,
    nfIdRecords: printed.nfIdRecords,
    lookups: new Map(),
  });
  return key === undefined ? fact : rememberDeclarationFact(DECLARATION_PRINTS, key, fact);
}

function declarationNfIdLookupV1(printed: DeclarationPrintV1, lineOffset: number): NfIdLookup {
  let lookup = printed.lookups.get(lineOffset);
  if (lookup === undefined) {
    lookup = nfIdLookupOfTable(
      lineOffset === 0 ? printed.nfIdRecords : shiftedNfIdTable(printed.nfIdRecords, lineOffset),
    );
    printed.lookups.set(lineOffset, lookup);
  }
  return lookup;
}

function declarationReferencesV1(node: NormNode): DeclarationReferencesV1 {
  const key = declarationContentKeyV1(node);
  const recalled =
    key === undefined ? undefined : recalledDeclarationFact(DECLARATION_REFERENCES, key);
  if (recalled !== undefined) return recalled;
  const fact: DeclarationReferencesV1 = { free: Object.freeze(collectDeclFreeReferences(node)) };
  return key === undefined ? fact : rememberDeclarationFact(DECLARATION_REFERENCES, key, fact);
}

/** The free identifier references of a top-level declaration (`collectDeclFreeReferences`). */
function declarationFreeReferencesV1(node: NormNode): readonly string[] {
  return declarationReferencesV1(node).free;
}

/** Its free references and the root names of its element tags: what it reads when it runs. */
function declarationRuntimeReferencesV1(node: NormNode): readonly string[] {
  const fact = declarationReferencesV1(node);
  if (fact.runtime === undefined) {
    const references = new Set(fact.free);
    // Runtime-analysis walker: element tags are runtime references.
    const visit = (part: NormNode): void => {
      if (Element.is(part)) references.add(Element.tag(part).split(".")[0]!);
      forEachRuntimeChild(part, visit);
    };
    visit(node);
    fact.runtime = Object.freeze([...references]);
  }
  return fact.runtime;
}

/**
 * Walks of a whole module or statement that every client-input call repeated for every file it
 * compiles or verifies, on every edit. Each fact here is a function of the walked node's content
 * (its content key, `declarationContentKeyV1`) and, for a file fact (`moduleFactOfFileV1`), of the
 * file's import locals, and of nothing else, so these stores keep each by exactly that key: an
 * unchanged module or statement is walked once until its content or its file's import locals
 * change. Least recently used first out, past 1,024 modules or `DECLARATION_FACT_LIMIT` nodes.
 * Everything that reads project-wide tables (admitted references, the roster, the Router census,
 * the other modules' names) stays per call.
 */
const MODULE_FACT_LIMIT = 1024;

interface DynamicImportFactsV1 {
  /** Every `import()` specifier the node fixes by itself (`staticStringValue`), sorted. */
  readonly specifiers: readonly string[];
  /** Every identifier an `import()` takes, for its module to resolve (`dynamicImportSpecifiersV1`). */
  readonly names: readonly string[];
  /** Whether any `import()` occurs, whatever its specifier. */
  readonly contains: boolean;
}

const MODULE_BINDERS = new Map<string, ReadonlySet<string>>();
const MODULE_ROOT_REFERENCES = new Map<string, readonly (readonly string[])[]>();
const NODE_DYNAMIC_IMPORTS = new Map<string, DynamicImportFactsV1>();
const NODE_DUPLICATE_BINDINGS = new Map<string, string | null>();
const NODE_CALLEE_NAMES = new Map<string, readonly string[]>();

function factCountersV1(name: string): readonly [reused: string, derived: string] {
  return [
    `client-executor.client-input.${name}.reused`,
    `client-executor.client-input.${name}.derived`,
  ];
}
const FACT_COUNTERS = {
  binders: factCountersV1("module-binders"),
  rootReferences: factCountersV1("module-root-references"),
  dynamicImports: factCountersV1("dynamic-imports"),
  duplicateBindings: factCountersV1("duplicate-bindings"),
  calleeNames: factCountersV1("callee-names"),
} as const;

function contentFactV1<V>(
  store: Map<string, V>,
  counters: readonly [string, string],
  key: string | undefined,
  derive: () => V,
  limit = DECLARATION_FACT_LIMIT,
): V {
  if (key !== undefined) {
    const recalled = recalledDeclarationFact(store, key);
    if (recalled !== undefined) {
      workCount(counters[0]);
      return recalled;
    }
  }
  workCount(counters[1]);
  const value = derive();
  return key === undefined ? value : rememberDeclarationFact(store, key, value, limit);
}

/** A file fact's key: its module's content id and its import locals, in manifest order. */
function moduleFactOfFileV1<V>(
  store: Map<string, V>,
  counters: readonly [string, string],
  file: NormFile,
  derive: () => V,
): V {
  const content = declarationContentKeyV1(file.nf);
  return contentFactV1(
    store,
    counters,
    content === undefined
      ? undefined
      : `${content}\0${file.imports.map((binding) => binding.local).join("\0")}`,
    derive,
    MODULE_FACT_LIMIT,
  );
}

const NO_LAZY_ROUTE_CALLS: ReadonlySet<NormNode> = new Set();
const NO_IMPORT_NAMES: readonly string[] = Object.freeze([]);
const LAZY_ROUTE_CALLS = new WeakMap<NormNode, ReadonlySet<NormNode>>();

/**
 * The `lazy(...)` calls of `file`'s read lazy rows (`lazyRouteRowsOfModuleV1`). The emitter swaps
 * each for its page's slot component, so none is an `import()` the compiled client runs.
 */
function lazyRouteCallsOfFileV1(file: NormFile): ReadonlySet<NormNode> {
  let calls = LAZY_ROUTE_CALLS.get(file.nf);
  if (calls === undefined) {
    const rows = lazyRouteRowsOfModuleV1(file.nf as DeclNode, () => file.imports);
    calls =
      rows.length === 0
        ? NO_LAZY_ROUTE_CALLS
        : new Set<NormNode>(rows.map((row) => row.call as NormNode));
    LAZY_ROUTE_CALLS.set(file.nf, calls);
  }
  return calls;
}

/**
 * What a computed `import()` in `file` may load beyond its literal specifiers: the target of each of
 * its non-exported import statements, whatever their bindings' modes (`import type` included), by
 * its exact specifier (`exactImportSpecifier`). Empty for a file that holds no `import()` outside its
 * lazy-route rows. A project target's namespace carries every export, as a literal `import()` of it
 * does. A project target is left out, so a computed `import()` of it takes the broker's coded
 * refusal, where project namespaces are not served (`projectNamespaces` false: a server-rendered
 * island) and where it re-exports a value (`moduleAt`), since its namespace would omit that name.
 */
export function computedImportStatementSpecifiersV1(
  file: NormFile,
  moduleAt: (path: string) => NormNode | undefined,
  projectNamespaces: boolean,
): ReadonlySet<string> {
  const specifiers = new Set<string>();
  if (!dynamicImportFactsV1(file.nf, lazyRouteCallsOfFileV1(file)).contains) return specifiers;
  for (const statement of moduleStatements(file.nf)) {
    if (!ImportDecl.is(statement) && !NamespaceImportDecl.is(statement)) continue;
    if (statement.exported === true) continue;
    const target = importTargetOf(statement)!;
    if (
      target.kind === "project" &&
      (!projectNamespaces || reExportsValueV1(moduleAt(target.target)))
    )
      continue;
    specifiers.add(exactImportSpecifier(target, file.path));
  }
  return specifiers;
}

/** Whether `module` re-exports a value: an `export { x } from` binding outside `export type`. */
function reExportsValueV1(module: NormNode | undefined): boolean {
  return (
    module !== undefined &&
    moduleStatements(module).some(
      (node) =>
        ImportDecl.is(node) &&
        node.exported === true &&
        !ImportDecl.typeOnly(node) &&
        Array.from({ length: ImportDecl.bindingCount(node) }, (_, at) =>
          ImportDecl.bindingMode(node, at),
        ).includes("value"),
    )
  );
}

/** The `import()` facts of `node`, outside its module's lazy-row calls (`lazyRouteCallsOfFileV1`). */
function dynamicImportFactsV1(
  node: NormNode,
  lazyCalls: ReadonlySet<NormNode> = NO_LAZY_ROUTE_CALLS,
): DynamicImportFactsV1 {
  return contentFactV1(
    NODE_DYNAMIC_IMPORTS,
    FACT_COUNTERS.dynamicImports,
    lazyCalls.size === 0 ? declarationContentKeyV1(node) : undefined,
    () => {
      const out = new Set<string>();
      const names = new Set<string>();
      let contains = false;
      // Runtime-analysis walker: dynamic imports are runtime facts.
      const walk = (part: NormNode): void => {
        if (lazyCalls.has(part)) return;
        if (DynamicImport.is(part)) {
          contains = true;
          // As `constantImportSpecifierV1`: a literal costs only its read.
          const specifier = DynamicImport.specifier(part);
          if (StrLit.is(specifier)) out.add(StrLit.value(specifier));
          else if (Ident.is(specifier)) names.add(Ident.name(specifier));
          else {
            const text = staticStringValue(specifier);
            if (text !== undefined) out.add(text);
          }
        }
        forEachRuntimeChild(part, walk);
      };
      walk(node);
      return Object.freeze({
        specifiers: Object.freeze([...out].sort()),
        names: names.size === 0 ? NO_IMPORT_NAMES : Object.freeze([...names].sort()),
        contains,
      });
    },
  );
}

/**
 * The constant specifier of each `import()` below `node`, a part of `module`, sorted: what
 * `constantImportSpecifierV1` reads, so the import table holds what the gate checked. An
 * identifier resolves against the module outside the content-keyed fact, which reads `node` only.
 */
function dynamicImportSpecifiersV1(
  node: NormNode,
  module: NormNode,
  lazyCalls: ReadonlySet<NormNode> = NO_LAZY_ROUTE_CALLS,
): readonly string[] {
  const { specifiers, names } = dynamicImportFactsV1(node, lazyCalls);
  if (names.length === 0) return specifiers;
  const resolved = names.flatMap((name) => moduleStringConstantV1(module, name) ?? []);
  return resolved.length === 0 ? specifiers : [...new Set([...specifiers, ...resolved])].sort();
}

/**
 * For each module statement, in order, the names its runtime identifiers read from the module
 * root scope (module bindings and import locals) and from no nested scope, each once in first
 * occurrence order: what `operationCallableKeysByDeclaration` resolves against the operation roots.
 */
function moduleRootReferencesV1(file: NormFile): readonly (readonly string[])[] {
  return moduleFactOfFileV1(MODULE_ROOT_REFERENCES, FACT_COUNTERS.rootReferences, file, () => {
    const uses = moduleStatements(file.nf).map(() => new Set<string>());
    const importLocals = new Set(file.imports.map((binding) => binding.local));
    let topLevelIndex = -1;
    walkLexicalScopes(
      file.nf,
      (node, bound, _topLevelChild, ancestors, boundBelowRoot) => {
        if (ancestors.length === 1) topLevelIndex += 1;
        if (!Ident.is(node)) return;
        const name = Ident.name(node);
        if (!bound(name) || boundBelowRoot(name)) return;
        uses[topLevelIndex]!.add(name);
      },
      { importLocals },
    );
    return Object.freeze(uses.map((names) => Object.freeze([...names])));
  });
}

function firstDuplicateBindingOfStatementV1(node: NormNode): string | undefined {
  return (
    contentFactV1(
      NODE_DUPLICATE_BINDINGS,
      FACT_COUNTERS.duplicateBindings,
      declarationContentKeyV1(node),
      () => firstDuplicateBinding(node) ?? null,
    ) ?? undefined
  );
}

/** The callee names of every runtime `Name(…)` call in `node`, each once in first occurrence order. */
function calleeNamesV1(node: NormNode): readonly string[] {
  return contentFactV1(
    NODE_CALLEE_NAMES,
    FACT_COUNTERS.calleeNames,
    declarationContentKeyV1(node),
    () => {
      const names = new Set<string>();
      // Runtime-analysis walker: calls are runtime facts.
      const visit = (part: NormNode): void => {
        if (Call.is(part)) {
          const callee = Call.callee(part);
          if (Ident.is(callee)) names.add(Ident.name(callee));
        }
        forEachRuntimeChild(part, visit);
      };
      visit(node);
      return Object.freeze([...names]);
    },
  );
}

function sourceForDecl(
  file: NormFile,
  node: NormNode,
  topLevelIndex?: number,
  authoredSourceMaps = false,
): {
  readonly source: string;
  readonly nfIdOf: NfIdLookup;
  readonly lineOffset: number;
  readonly origins?: ClientSourceOriginsV1;
} {
  const printed = printedDeclarationV1(file, node);
  const directive = isDirectiveStatement(node);
  const importBlock =
    isImportStatement(node) || directive
      ? ""
      : printImportBlock(file, new Set(declarationFreeReferencesV1(node)));
  const prefix = importBlock === "" ? "" : `${importBlock}\n`;
  const lineOffset = prefix === "" ? 0 : prefix.split("\n").length - 1;
  const origins =
    !authoredSourceMaps || topLevelIndex === undefined
      ? undefined
      : declarationSourceOrigins(file, node, topLevelIndex, printed, prefix);
  return {
    source: `${prefix}${printed.text}`,
    nfIdOf: declarationNfIdLookupV1(printed, lineOffset),
    lineOffset,
    ...(origins === undefined ? {} : { origins }),
  };
}

/** The path, from a managed Router declaration, of the source argument its generated stub replaces. */
function managedSourceArgumentPath(
  node: NormNode | undefined,
  kind: "RouterServerActionDecl" | "RouterServerQueryDecl",
): readonly number[] | undefined {
  if (node?.kind !== kind || !RouterDeclaration.is(node)) return undefined;
  const call = RouterDeclaration.call(node);
  return Call.is(call) && Call.argCount(call) > 0
    ? Object.freeze([RouterDeclaration.slots.call, Call.argSlot(call, 0)])
    : undefined;
}

/**
 * `node` with the server source at each path replaced by its generated stub's name. Only those
 * nodes change: every node on a path keeps its identity and every other child.
 */
function replaceServerSources(
  slot: SlotId,
  node: NormNode,
  sources: readonly Readonly<{ path: readonly number[]; emittedName: string }>[],
): NormNode {
  if (sources.length === 0) return node;
  const visit = (part: NormNode, depth: number, rows: typeof sources): NormNode => {
    if (rows.length === 1 && rows[0]!.path.length === depth) {
      return Object.freeze({
        id: part.id,
        kind: "Ident",
        atoms: Object.freeze([rows[0]!.emittedName]),
        children: Object.freeze([]),
      });
    }
    let replaced = 0;
    const children = mapChildren(part, (child, index) => {
      const below = rows.filter((row) => row.path[depth] === index);
      replaced += below.length;
      return below.length === 0 ? child : visit(child, depth + 1, below);
    });
    // Every path names its own node: none ends inside another or leaves the declaration.
    if (replaced !== rows.length) {
      throw new ClientCompileError(
        slot,
        "transform",
        "server source paths do not name distinct nodes of the declaration",
      );
    }
    return Object.freeze({ ...part, children: Object.freeze(children) });
  };
  const projected = visit(node, 0, sources);
  SOURCE_PROJECTION_GAPS.set(
    projected,
    Object.freeze(sources.map((row) => Object.freeze([...row.path]))),
  );
  const content = declarationContentKeyV1(node);
  if (content !== undefined) {
    PROJECTED_CONTENT_KEYS.set(
      projected,
      `${content}\0${JSON.stringify(sources.map((row) => [row.path, row.emittedName]))}`,
    );
  }
  return projected;
}

/** `plan` printed against its owner's source-replaced declaration. */
function projectedManagedQueryRead(
  plan: ManagedQueryReadPlan,
  projected: NormNode,
  specifiers: PrintImportSpecifiersV1,
): ManagedQueryReadPlan {
  const indices = /^root(?:\.(?:0|[1-9]\d*))+$/u.test(plan.sourceUse.occurrencePath)
    ? plan.sourceUse.occurrencePath.split(".").slice(2).map(Number)
    : undefined;
  const content = declarationContentKeyV1(projected);
  // The print reads the projection, the marker and the target spelling, which the key names.
  const key =
    indices === undefined || content === undefined || specifiers.knownPaths !== NO_PATHS
      ? undefined
      : `${specifiers.modulePath}\0${content}\0${JSON.stringify([plan.queryUseSiteId, plan.sourceUse.role, indices])}`;
  const recalled =
    key === undefined ? undefined : recalledDeclarationFact(PROJECTED_USE_RECORDS, key);
  const records =
    indices === undefined
      ? []
      : (recalled ??
        printTopLevelDeclWithSites(
          projected,
          [
            authoredUseMarkerForProjectedOccurrence(
              plan.queryUseSiteId,
              plan.sourceUse.role,
              indices,
              projected,
            ),
          ],
          specifiers,
        ).authoredUseRecords);
  if (key !== undefined && recalled === undefined)
    rememberDeclarationFact(PROJECTED_USE_RECORDS, key, records);
  if (records.length !== 1 || records[0]!.useSiteId !== plan.queryUseSiteId) {
    throw new ClientCompileError(
      plan.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has no exact projected marker`,
    );
  }
  return Object.freeze({ ...plan, printed: records[0]! });
}

function managedQueryClientDeclaration(
  file: NormFile,
  node: NormNode,
  admittedName: string,
): NormNode {
  const path = managedSourceArgumentPath(node, "RouterServerQueryDecl");
  if (path === undefined) {
    throw new ClientCompileError(
      `${file.path}#${bindingName(node) ?? node.id}` as SlotId,
      "transform",
      "managed Router query lost its exact declaration vehicle",
    );
  }
  return replaceServerSources(`${file.path}#${bindingName(node) ?? node.id}` as SlotId, node, [
    { path, emittedName: admittedName },
  ]);
}

function nativeRouteExpression(expression: t.Expression): t.Expression {
  return t.isTSAsExpression(expression) ||
    t.isTSSatisfiesExpression(expression) ||
    t.isTSNonNullExpression(expression) ||
    t.isTypeCastExpression(expression)
    ? nativeRouteExpression(expression.expression)
    : t.isParenthesizedExpression(expression)
      ? nativeRouteExpression(expression.expression)
      : expression;
}

/** The file's local names of `@solidjs/router`'s `defineRoute` and `defineRoutes`. */
function nativeRouteFactoryLocals(file: NormFile | undefined): ReadonlySet<string> {
  return new Set(
    (file?.imports ?? [])
      .filter(
        (binding) =>
          binding.specifier === "@solidjs/router" &&
          (binding.imported === "defineRoute" || binding.imported === "defineRoutes"),
      )
      .map((binding) => binding.local),
  );
}

/** `expression` through wrappers and `defineRoute(...)` / `defineRoutes(...)` calls, which return their argument. */
function nativeRouteValue(expression: t.Expression, factories: ReadonlySet<string>): t.Expression {
  const current = nativeRouteExpression(expression);
  const argument = t.isCallExpression(current) ? current.arguments[0] : undefined;
  return t.isCallExpression(current) &&
    t.isIdentifier(current.callee) &&
    factories.has(current.callee.name) &&
    current.arguments.length === 1 &&
    t.isExpression(argument)
    ? nativeRouteValue(argument, factories)
    : current;
}

interface NativeRouteShape {
  readonly pathContract: string;
  readonly sourceSlot: SlotId | null;
  readonly occurrencePath: readonly number[];
  readonly preloadOwnerSlot: SlotId | null;
  readonly children: readonly NativeRouteShape[];
}

interface NativeRouteInitializer {
  readonly path: string;
  readonly expression: t.Expression;
}

interface NativeRouteInitializerIndex {
  /**
   * The initializer of the variable `slot` declares, parsed from its printed declaration on first
   * request: a route table names few declarations, and most modules' declarations are never asked.
   */
  initializerAt(slot: string): NativeRouteInitializer | undefined;
  readonly defaultSlotByPath: ReadonlyMap<string, string>;
  readonly declarationSlots: ReadonlySet<string>;
  readonly componentSlots: ReadonlySet<string>;
  readonly filesByPath: ReadonlyMap<string, NormFile>;
  readonly knownPaths: ReadonlySet<string>;
  readonly lazyRouteSlot: NativeLazyRouteSlotOf;
}

/**
 * Route correspondence parses the Router owner's printed declaration and each declaration its
 * route table names, on every check, and only reads the trees. A tree is a function of the text
 * and the file name, so it is kept by both. Least recently used first out.
 */
const PARSED_ROUTE_DECLARATIONS = new Map<string, ReturnType<typeof parseSync>>();
const PARSED_ROUTE_DECLARATION_LIMIT = 64;
const ROUTE_DECLARATION_PARSE_COUNTERS = factCountersV1("route-declaration-parse");

function parsedRouteDeclarationV1(source: string, filename: string): ReturnType<typeof parseSync> {
  const key = `${filename}\0${source}`;
  if (PARSED_ROUTE_DECLARATIONS.has(key)) {
    workCount(ROUTE_DECLARATION_PARSE_COUNTERS[0]);
    return recalledDeclarationFact(PARSED_ROUTE_DECLARATIONS, key)!;
  }
  workCount(ROUTE_DECLARATION_PARSE_COUNTERS[1]);
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename,
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  });
  return rememberDeclarationFact(
    PARSED_ROUTE_DECLARATIONS,
    key,
    ast,
    PARSED_ROUTE_DECLARATION_LIMIT,
  );
}

function topLevelVariableDeclarators(program: t.Program): readonly t.VariableDeclarator[] {
  const rows: t.VariableDeclarator[] = [];
  for (const statement of program.body) {
    const declaration = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (t.isVariableDeclaration(declaration)) rows.push(...declaration.declarations);
  }
  return rows;
}

function nativeRouteInitializerIndex(project: NormProject): NativeRouteInitializerIndex {
  const declarationsBySlot = new Map<
    string,
    { readonly file: NormFile; readonly node: NormNode }[]
  >();
  const initializers = new Map<string, NativeRouteInitializer | undefined>();
  const defaultSlotByPath = new Map<string, string>();
  const declarationSlots = new Set<string>();
  const componentSlots = new Set<string>();
  for (const file of project.files) {
    // The module's assembly record declares nothing and prints as no declaration.
    for (const node of moduleCodeStatementsV1(file.nf)) {
      const names = declarationLocalNames(node);
      for (const name of names) declarationSlots.add(`${file.path}#${name}`);
      // A route component may be a function declared either way.
      if (node.kind === "ComponentDecl" || declaredFunction(node) !== undefined) {
        for (const name of names) componentSlots.add(`${file.path}#${name}`);
      }
      if (node.defaultExport === true && names.length === 1) {
        defaultSlotByPath.set(file.path, `${file.path}#${names[0]!}`);
      }
      // An import statement declares no initializer.
      if (isImportStatement(node)) continue;
      for (const name of names) {
        const slot = `${file.path}#${name}`;
        const declarations = declarationsBySlot.get(slot);
        if (declarations === undefined) declarationsBySlot.set(slot, [{ file, node }]);
        else declarations.push({ file, node });
      }
    }
  }
  const initializerAt = (slot: string): NativeRouteInitializer | undefined => {
    if (initializers.has(slot)) return initializers.get(slot);
    const name = slot.slice(slot.lastIndexOf("#") + 1);
    let found: NativeRouteInitializer | undefined;
    for (const { file, node } of declarationsBySlot.get(slot) ?? []) {
      const ast = parsedRouteDeclarationV1(
        printModuleDeclaration(file.nf, node, typeOnlySpecifiers(file)),
        file.path,
      );
      if (ast === null) continue;
      for (const declarator of topLevelVariableDeclarators(ast.program)) {
        if (
          !t.isIdentifier(declarator.id) ||
          declarator.id.name !== name ||
          declarator.init === null ||
          !t.isExpression(declarator.init)
        )
          continue;
        if (found !== undefined) {
          throw new ClientCompileError(
            slot as SlotId,
            "transform",
            "native Router route correspondence found a duplicate normalized declaration",
          );
        }
        found = { path: file.path, expression: declarator.init };
      }
    }
    initializers.set(slot, found);
    return found;
  };
  return {
    initializerAt,
    defaultSlotByPath,
    declarationSlots,
    componentSlots,
    filesByPath: new Map(project.files.map((file) => [file.path, file] as const)),
    knownPaths: new Set(project.files.map((file) => file.path)),
    lazyRouteSlot: nativeLazyRouteSlotOf(project),
  };
}

function importedNativeRouteSlot(
  index: NativeRouteInitializerIndex,
  path: string,
  local: string,
  member?: string,
): string | undefined {
  const file = index.filesByPath.get(path);
  if (file === undefined) return undefined;
  const binding = file.imports.find((candidate) => candidate.local === local);
  if (binding === undefined) return undefined;
  const targetPath = resolveSpecifier(path, binding.specifier, index.knownPaths);
  if (targetPath === null) return undefined;
  if (member !== undefined) {
    if (binding.imported !== "*") return undefined;
    return `${targetPath}#${member}`;
  }
  if (binding.imported === "*") return undefined;
  return binding.imported === "default"
    ? index.defaultSlotByPath.get(targetPath)
    : `${targetPath}#${binding.imported}`;
}

function resolveNativeRouteInitializer(
  index: NativeRouteInitializerIndex,
  path: string,
  expression: t.Expression,
  sourceSlot: SlotId,
  visitedSlots: ReadonlySet<string>,
): NativeRouteInitializer & {
  readonly sourceSlot: SlotId;
  readonly visitedSlots: ReadonlySet<string>;
} {
  const current = nativeRouteValue(
    expression,
    nativeRouteFactoryLocals(index.filesByPath.get(path)),
  );
  if (t.isArrayExpression(current) || t.isObjectExpression(current)) {
    return { path, expression: current, sourceSlot, visitedSlots };
  }
  let slot: string | undefined;
  if (t.isIdentifier(current)) {
    slot =
      index.initializerAt(`${path}#${current.name}`) !== undefined
        ? `${path}#${current.name}`
        : importedNativeRouteSlot(index, path, current.name);
  } else if (
    t.isMemberExpression(current) &&
    !current.computed &&
    t.isIdentifier(current.object) &&
    t.isIdentifier(current.property)
  ) {
    slot = importedNativeRouteSlot(index, path, current.object.name, current.property.name);
  }
  if (slot === undefined || visitedSlots.has(slot)) {
    throw new Error("native Router route expression is dynamic or cyclic after normalization");
  }
  const target = index.initializerAt(slot);
  if (target === undefined) {
    throw new Error("native Router route expression has no normalized declaration target");
  }
  return resolveNativeRouteInitializer(
    index,
    target.path,
    target.expression,
    slot as SlotId,
    new Set([...visitedSlots, slot]),
  );
}

function nativeStringLiteral(expression: t.Expression): string | undefined {
  const current = nativeRouteExpression(expression);
  if (t.isStringLiteral(current)) return current.value;
  if (t.isTemplateLiteral(current) && current.expressions.length === 0) {
    return current.quasis[0]?.value.cooked ?? current.quasis[0]?.value.raw;
  }
  return undefined;
}

interface ActualNativeRouteComponent {
  readonly localName: string | null;
  readonly containerSlot: SlotId;
  /** Null for a lazy row whose target this compile does not resolve (`NativeLazyRouteSlotOf`). */
  readonly slot: SlotId | null;
}

function nativeReferencedSlot(
  index: NativeRouteInitializerIndex,
  path: string,
  expression: t.Expression,
  allowed: ReadonlySet<string>,
): SlotId | undefined {
  const current = nativeRouteExpression(expression);
  let slot: string | undefined;
  if (t.isIdentifier(current)) {
    const local = `${path}#${current.name}`;
    slot = index.declarationSlots.has(local)
      ? local
      : importedNativeRouteSlot(index, path, current.name);
  } else if (
    t.isMemberExpression(current) &&
    !current.computed &&
    t.isIdentifier(current.object) &&
    t.isIdentifier(current.property)
  ) {
    slot = importedNativeRouteSlot(index, path, current.object.name, current.property.name);
  }
  return slot !== undefined && allowed.has(slot) ? (slot as SlotId) : undefined;
}

/**
 * What an inline lazy row's component loads, recognized in authored syntax as nf-core's
 * `lazyRouteComponentV1` reads it: `lazy(() => import("./page"))`, with no options or `{}`, names
 * the module's default export and `lazy(() => import("./page"), { export: "Page" })` the named one,
 * where `lazy` is `solid-js`'s. The target is resolved over the NF (`NativeLazyRouteSlotOf`).
 */
function nativeLazyRouteLoad(
  file: NormFile | undefined,
  expression: t.Expression,
): Readonly<{ specifier: string; exportName: string }> | undefined {
  const current = nativeRouteExpression(expression);
  if (!t.isCallExpression(current) || !t.isIdentifier(current.callee)) return undefined;
  const local = current.callee.name;
  const bindings = (file?.imports ?? []).filter((binding) => binding.local === local);
  if (
    bindings.length !== 1 ||
    bindings[0]!.specifier !== "solid-js" ||
    bindings[0]!.imported !== "lazy"
  )
    return undefined;
  const [loader, options, ...rest] = current.arguments;
  const loaded =
    rest.length === 0 &&
    t.isArrowFunctionExpression(loader) &&
    !loader.async &&
    loader.params.length === 0 &&
    t.isExpression(loader.body)
      ? nativeRouteExpression(loader.body)
      : undefined;
  const specifier =
    t.isCallExpression(loaded) && t.isImport(loaded.callee) && loaded.arguments.length === 1
      ? loaded.arguments[0]
      : undefined;
  if (!t.isStringLiteral(specifier) || !isProjectSpecifier(specifier.value)) return undefined;
  if (options === undefined) return { specifier: specifier.value, exportName: "default" };
  const object = t.isExpression(options) ? nativeRouteExpression(options) : undefined;
  if (!t.isObjectExpression(object) || object.properties.length > 1) return undefined;
  const property = object.properties[0];
  if (property === undefined) return { specifier: specifier.value, exportName: "default" };
  const value =
    t.isObjectProperty(property) &&
    !property.computed &&
    (t.isIdentifier(property.key, { name: "export" }) ||
      t.isStringLiteral(property.key, { value: "export" })) &&
    t.isExpression(property.value)
      ? nativeRouteExpression(property.value)
      : undefined;
  return t.isStringLiteral(value)
    ? { specifier: specifier.value, exportName: value.value }
    : undefined;
}

/**
 * The page slot an inline lazy row of module `path` loads: undefined for a value that is no
 * recognized `lazy(...)` call, null for one whose target this compile's project does not resolve
 * (a warm compile holds only the modules it emits), so the caller takes the slot from the admitted
 * roster row, which the gate resolved over the whole project.
 */
type NativeLazyRouteSlotOf = (path: string, expression: t.Expression) => SlotId | null | undefined;

/**
 * `NativeLazyRouteSlotOf` over `project`: the authored syntax is only recognized
 * (`nativeLazyRouteLoad`); the target resolves through the NF by `lazyRouteTargetSlotV1`, as the
 * route facts and the Router tree resolve it, wherever `project` holds the modules it reads.
 */
function nativeLazyRouteSlotOf(project: NormProject): NativeLazyRouteSlotOf {
  const files = new Map(project.files.map((file) => [file.path, file] as const));
  const resolution = { moduleAt: (path: string) => files.get(path)?.nf as DeclNode | undefined };
  const cache = resolutionCacheV1();
  return (path, expression) => {
    const load = nativeLazyRouteLoad(files.get(path), expression);
    if (load === undefined) return undefined;
    return (lazyRouteTargetSlotV1(resolution, path, load, cache) as SlotId | undefined) ?? null;
  };
}

/**
 * The page slot a lazy row's component loads, inline or through a `const` of the row's module
 * (`NativeLazyRouteSlotOf`: null when this compile does not resolve its target).
 */
function nativeLazyRouteSlot(
  index: NativeRouteInitializerIndex,
  path: string,
  expression: t.Expression,
): SlotId | null | undefined {
  const current = nativeRouteExpression(expression);
  if (!t.isIdentifier(current)) return index.lazyRouteSlot(path, current);
  const declared = index.initializerAt(`${path}#${current.name}`);
  return declared?.path === path ? index.lazyRouteSlot(path, declared.expression) : undefined;
}

function nativeRouteShapes(
  index: NativeRouteInitializerIndex,
  path: string,
  expression: t.Expression,
  sourceSlot: SlotId,
  parentOccurrencePath: readonly number[],
  components: ActualNativeRouteComponent[],
  seenComponentRoutes: Set<string>,
  visitedSlots: ReadonlySet<string> = new Set(),
): readonly NativeRouteShape[] {
  const resolved = resolveNativeRouteInitializer(index, path, expression, sourceSlot, visitedSlots);
  const current = resolved.expression;
  if (t.isArrayExpression(current)) {
    return current.elements.flatMap((element, indexInParent) => {
      if (element === null || !t.isExpression(element)) {
        throw new Error("native Router route array contains a non-static element");
      }
      return nativeRouteObjectShape(
        index,
        resolved.path,
        element,
        resolved.sourceSlot,
        [...parentOccurrencePath, indexInParent],
        components,
        seenComponentRoutes,
        resolved.visitedSlots,
      );
    });
  }
  return nativeRouteObjectShape(
    index,
    resolved.path,
    current,
    resolved.sourceSlot,
    [...parentOccurrencePath, 0],
    components,
    seenComponentRoutes,
    resolved.visitedSlots,
  );
}

function nativeRouteObjectShape(
  index: NativeRouteInitializerIndex,
  path: string,
  expression: t.Expression,
  sourceSlot: SlotId,
  occurrencePath: readonly number[],
  components: ActualNativeRouteComponent[],
  seenComponentRoutes: Set<string>,
  visitedSlots: ReadonlySet<string>,
): readonly NativeRouteShape[] {
  const resolved = resolveNativeRouteInitializer(index, path, expression, sourceSlot, visitedSlots);
  const current = resolved.expression;
  if (!t.isObjectExpression(current)) {
    throw new Error("native Router route expression is not an object");
  }
  let pathContract: string | undefined;
  let children: t.Expression | undefined;
  let preloadOwnerSlot: SlotId | null = null;
  let component: t.Expression | undefined;
  let componentLocalName: string | null = null;
  // Router's pathless route: no `path` among properties that are all read (service source facts).
  let pathless = true;
  for (const property of current.properties) {
    const key =
      t.isSpreadElement(property) || property.computed
        ? undefined
        : t.isIdentifier(property.key)
          ? property.key.name
          : t.isStringLiteral(property.key)
            ? property.key.value
            : undefined;
    if (key === undefined || key === "path") pathless = false;
    if (!t.isObjectProperty(property) || property.computed) continue;
    const name = t.isIdentifier(property.key)
      ? property.key.name
      : t.isStringLiteral(property.key)
        ? property.key.value
        : undefined;
    if (name === undefined || !t.isExpression(property.value)) continue;
    if (name === "path") pathContract = nativeStringLiteral(property.value);
    if (name === "children") children = property.value;
    if (name === "preload") {
      preloadOwnerSlot =
        nativeReferencedSlot(index, resolved.path, property.value, index.declarationSlots) ??
        (t.isArrowFunctionExpression(nativeRouteExpression(property.value)) ||
        t.isFunctionExpression(nativeRouteExpression(property.value))
          ? resolved.sourceSlot
          : (() => {
              throw new Error("native Router preload has no exact normalized owner");
            })());
    }
    if (name === "component") {
      component = property.value;
      componentLocalName = t.isIdentifier(property.value)
        ? property.value.name
        : t.isMemberExpression(property.value) && t.isIdentifier(property.value.property)
          ? property.value.property.name
          : null;
    }
  }
  if (pathless) pathContract = "";
  if (pathContract === undefined) {
    throw new Error("native Router route path is not one static string");
  }
  const componentRouteKey = `${resolved.sourceSlot}\0${current.start ?? -1}\0${current.end ?? -1}`;
  const inlineComponent = component === undefined ? undefined : nativeRouteExpression(component);
  if (
    component !== undefined &&
    !t.isArrowFunctionExpression(inlineComponent) &&
    !t.isFunctionExpression(inlineComponent) &&
    !seenComponentRoutes.has(componentRouteKey)
  ) {
    const componentSlot: SlotId | null | undefined =
      nativeReferencedSlot(index, resolved.path, component, index.componentSlots) ??
      nativeLazyRouteSlot(index, resolved.path, component);
    if (componentSlot === undefined) {
      throw new Error("native Router component has no exact normalized component slot");
    }
    seenComponentRoutes.add(componentRouteKey);
    components.push({
      localName: componentLocalName,
      containerSlot: resolved.sourceSlot,
      slot: componentSlot,
    });
  }
  return [
    {
      pathContract,
      sourceSlot: resolved.sourceSlot,
      occurrencePath: Object.freeze([...occurrencePath]),
      preloadOwnerSlot,
      children:
        children === undefined
          ? Object.freeze([])
          : Object.freeze(
              nativeRouteShapes(
                index,
                resolved.path,
                children,
                resolved.sourceSlot,
                occurrencePath,
                components,
                seenComponentRoutes,
                resolved.visitedSlots,
              ),
            ),
    },
  ];
}

interface DecodedNativeRouteIdentity {
  readonly parentRouteId: string | undefined;
  readonly pathContract: string;
  readonly sourceSlot: SlotId | null;
  readonly occurrencePath: readonly number[];
  readonly preloadOwnerSlot: SlotId | null;
}

function decodedNativeRouteIdentity(routeId: string): DecodedNativeRouteIdentity | undefined {
  if (!routeId.startsWith("route:")) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(routeId.slice("route:".length))) as unknown;
    if (!Array.isArray(value) || value.length !== 6) return undefined;
    const [version, parent, path, sourceSlot, occurrencePath, preloadOwnerSlot] = value;
    if (
      version !== "v2" ||
      (parent !== null && typeof parent !== "string") ||
      typeof path !== "string" ||
      (sourceSlot !== null && typeof sourceSlot !== "string") ||
      !Array.isArray(occurrencePath) ||
      occurrencePath.some((index) => !Number.isSafeInteger(index) || index < 0) ||
      (preloadOwnerSlot !== null && typeof preloadOwnerSlot !== "string")
    )
      return undefined;
    return {
      parentRouteId: parent ?? undefined,
      pathContract: path,
      sourceSlot: sourceSlot as SlotId | null,
      occurrencePath: Object.freeze([...occurrencePath] as number[]),
      preloadOwnerSlot: preloadOwnerSlot as SlotId | null,
    };
  } catch {
    return undefined;
  }
}

function projectedNativeRouteShape(projection: NativeRouterTreeProjectionInput): NativeRouteShape {
  const byParent = new Map<
    string | undefined,
    NativeRouterTreeProjectionInput["routes"][number][]
  >();
  const decoded = new Map<string, DecodedNativeRouteIdentity>();
  for (const route of projection.routes) {
    const identity = decodedNativeRouteIdentity(route.routeId);
    if (
      identity === undefined ||
      identity.parentRouteId !== route.parentRouteId ||
      identity.pathContract !== route.pathContract ||
      (identity.preloadOwnerSlot === null) !== (route.preloadSiteId === undefined)
    ) {
      throw new Error("native Router route identity disagrees with its sidecar row");
    }
    if (identity.preloadOwnerSlot !== null) {
      const expectedPreload = `preload:${encodeURIComponent(
        JSON.stringify([route.routeId, identity.preloadOwnerSlot]),
      )}`;
      if (route.preloadSiteId !== expectedPreload) {
        throw new Error("native Router preload identity disagrees with its route source");
      }
    }
    decoded.set(route.routeId, identity);
    const rows = byParent.get(route.parentRouteId) ?? [];
    rows.push(route);
    byParent.set(route.parentRouteId, rows);
  }
  const roots = byParent.get(undefined) ?? [];
  if (roots.length !== 1) throw new Error("native Router sidecar has no single route root");
  const build = (route: NativeRouterTreeProjectionInput["routes"][number]): NativeRouteShape => {
    const identity = decoded.get(route.routeId)!;
    const children = [...(byParent.get(route.routeId) ?? [])].sort((left, right) => {
      const a = decoded.get(left.routeId)!.occurrencePath;
      const b = decoded.get(right.routeId)!.occurrencePath;
      return (a.at(-1) ?? -1) - (b.at(-1) ?? -1);
    });
    for (const [index, child] of children.entries()) {
      const childPath = decoded.get(child.routeId)!.occurrencePath;
      if (
        childPath.length !== identity.occurrencePath.length + 1 ||
        identity.occurrencePath.some((value, position) => childPath[position] !== value) ||
        childPath.at(-1) !== index
      )
        throw new Error("native Router occurrence identity disagrees with its parent");
    }
    return {
      pathContract: route.pathContract,
      sourceSlot: identity.sourceSlot,
      occurrencePath: identity.occurrencePath,
      preloadOwnerSlot: identity.preloadOwnerSlot,
      children: Object.freeze(children.map(build)),
    };
  };
  return build(roots[0]!);
}

function canonicalNativeRouteShape(shape: NativeRouteShape): string {
  return JSON.stringify([
    shape.pathContract,
    shape.sourceSlot,
    shape.occurrencePath,
    shape.preloadOwnerSlot,
    shape.children.map(canonicalNativeRouteShape),
  ]);
}

/**
 * Whether the authored component roster is the projected one, as multisets. A lazy row whose
 * target this compile does not resolve (`slot: null`) matches a projected lazy row (no
 * `localName`) of its container; every other row matches exactly.
 */
function sameNativeRouteComponents(
  actual: readonly ActualNativeRouteComponent[],
  projected: readonly NativeRouterComponentEmissionInput[],
): boolean {
  if (actual.length !== projected.length) return false;
  const remaining = new Map<string, number>();
  for (const row of canonicalNativeRouteComponents(projected))
    remaining.set(row, (remaining.get(row) ?? 0) + 1);
  const take = (row: string): boolean => {
    const count = remaining.get(row) ?? 0;
    if (count === 0) return false;
    remaining.set(row, count - 1);
    return true;
  };
  const unresolved = actual.filter((row) => row.slot === null);
  if (!canonicalNativeRouteComponents(actual.filter((row) => row.slot !== null)).every(take))
    return false;
  // What the resolved rows left: exactly one projected lazy row per unresolved one, by container.
  const lazy = new Map<string, number>();
  for (const [row, count] of remaining) {
    if (count === 0) continue;
    const [containerSlot, localName] = JSON.parse(row) as [string, string | null, string];
    if (localName !== null) return false;
    lazy.set(containerSlot, (lazy.get(containerSlot) ?? 0) + count);
  }
  for (const row of unresolved) {
    const count = lazy.get(row.containerSlot) ?? 0;
    if (count === 0) return false;
    lazy.set(row.containerSlot, count - 1);
  }
  return true;
}

function canonicalNativeRouteComponents(
  components: readonly ActualNativeRouteComponent[] | readonly NativeRouterComponentEmissionInput[],
): readonly string[] {
  return components
    .map((component) =>
      JSON.stringify([component.containerSlot, component.localName, component.slot]),
    )
    .sort();
}

function authoredNativeRouteSourceSlots(
  shape: NativeRouteShape,
  routeOwnerSlot?: SlotId,
): ReadonlySet<SlotId> {
  const slots = new Set<SlotId>();
  if (routeOwnerSlot !== undefined) slots.add(routeOwnerSlot);
  const visit = (route: NativeRouteShape): void => {
    if (route.sourceSlot !== null) slots.add(route.sourceSlot);
    for (const child of route.children) visit(child);
  };
  visit(shape);
  return slots;
}

/**
 * File pages: the structure's ids and roles are those the inventory rules
 * give each present page module, every present module with a page role is one of its pages, each
 * page names its default export and `route` declaration, and the Router owner is the module's one
 * `createRouter({ routes: fileRoutes(pageRoutes) })` declaration. A per-owner compile checks the
 * modules it carries; the complete compile carries them all.
 */
function verifyFileRouteCorrespondence(
  project: NormProject,
  projection: NativeRouterTreeProjectionInput,
): void {
  const owner = projection.emission.owner;
  const filePages = projection.emission.filePages;
  if (owner.kind !== "file-routes" || filePages === undefined)
    throw new Error("file pages without a file-routes owner");
  const { structure } = filePages;
  const routing: RoutingConfigurationV1 = Object.freeze({
    directory: structure.directory,
    pages: "files" as const,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.nf] as const));
  const resolution = { moduleAt: (path: string) => modules.get(path) };
  const routerPath = owner.routerSlot.slice(0, owner.routerSlot.lastIndexOf("#"));
  const routerModule = modules.get(routerPath);
  if (routerModule !== undefined) {
    const roots = fileRouteRootDeclarationsV1(resolution, routerPath, routerModule);
    if (
      roots.length !== 1 ||
      `${routerPath}#${roots[0]!.name}` !== owner.routerSlot ||
      owner.anchor.path !== routerPath ||
      JSON.stringify(roots[0]!.anchor) !== JSON.stringify(owner.anchor.occurrence)
    ) {
      throw new Error(
        "file-routes Router is not its module's one createRouter({ routes: fileRoutes(pageRoutes) }) declaration",
      );
    }
  }
  const outlet = structure.routes[0]!;
  if (outlet.routeId !== nativeFileRouteOutletIdV1(null, structure.rootId, ""))
    throw new Error("file-routes root outlet identity disagrees");
  const parents = new Set(
    structure.routes.flatMap((row) => (row.parentId === null ? [] : [row.parentId])),
  );
  const pageFiles = new Set<string>();
  for (const [index, row] of structure.routes.slice(1).entries()) {
    pageFiles.add(row.file);
    const page = filePages.pages[index]!;
    const role = parents.has(row.routeId) ? "layout" : "page";
    if (
      row.role !== role ||
      !row.file.startsWith(`${structure.directory}/`) ||
      row.routeId !==
        nativeFileRouteIdV1(
          structure.rootId,
          row.file.slice(structure.directory.length + 1),
          role,
        ) ||
      page.component.slice(0, page.component.lastIndexOf("#")) !== row.file ||
      page.config !== (row.config ? `${row.file}#route` : null)
    ) {
      throw new Error(`file page ${row.file} disagrees with its structure row`);
    }
    const module = modules.get(row.file);
    if (module === undefined) continue;
    const name = page.component.slice(page.component.lastIndexOf("#") + 1);
    const facts = fileRouteModuleFactsV1(resolution, routing, row.file, module);
    if (
      facts?.roles?.page !== true ||
      facts.roles.config !== row.config ||
      !moduleStatements(module).some(
        (node) => node.defaultExport === true && declarationLocalNames(node).includes(name),
      )
    ) {
      throw new Error(`file page ${row.file} does not default-export its component`);
    }
  }
  for (const [path, module] of modules) {
    if (!isFileRouteModulePathV1(routing, path) || pageFiles.has(path)) continue;
    if (fileRouteModuleFactsV1(resolution, routing, path, module)?.roles?.page === true) {
      throw new Error(`page module ${path} is absent from the file-page structure`);
    }
  }
}

/**
 * The route correspondence check, skipped while a restore guard is supplied. Its inputs are the
 * accepted normalized project (the accepted record's normalized project revision, read from
 * history by content id) and the Router tree the same attempt derives from it, so they equal the
 * inputs the accepted preparation checked; the guard's artifact comparison rejects an attempt
 * whose restored values changed what it built.
 */
function verifyNativeRouterRouteCorrespondenceUnlessGuardedV1(
  project: NormProject,
  projection: NativeRouterTreeProjectionInput,
  guard: ClientRestoreGuardV1 | undefined,
): void {
  if (guard !== undefined) {
    guard.use();
    workCount("client-executor.router-correspondence.skipped");
    return;
  }
  workCount("client-executor.router-correspondence.checked");
  verifyNativeRouterRouteCorrespondence(project, projection);
}

function verifyNativeRouterRouteCorrespondence(
  project: NormProject,
  projection: NativeRouterTreeProjectionInput,
): void {
  try {
    if (projection.emission.owner.kind === "file-routes") {
      verifyFileRouteCorrespondence(project, projection);
      return;
    }
    const projected = projectedNativeRouteShape(projection);
    const routeOwnerSlot = nativeRouteDeclarationSlotV1(projection.emission.owner);
    if (routeOwnerSlot === undefined) {
      if (
        canonicalNativeRouteShape(projected) !==
        canonicalNativeRouteShape({
          pathContract: NATIVE_GENERATED_ROOT_PATH_V1,
          sourceSlot: null,
          occurrencePath: Object.freeze([]),
          preloadOwnerSlot: null,
          children: Object.freeze([]),
        })
      )
        throw new Error("generated native Router root disagrees with its sidecar");
      if (projection.emission.components.length !== 0) {
        throw new Error("generated native Router root carries authored component rows");
      }
      if (projection.emission.authoredRouteSourceSlots.length !== 0) {
        throw new Error("generated native Router root carries authored route source slots");
      }
      return;
    }
    const separator = routeOwnerSlot.lastIndexOf("#");
    const ownerPath = routeOwnerSlot.slice(0, separator);
    const ownerName = routeOwnerSlot.slice(separator + 1);
    const file = project.files.find((candidate) => candidate.path === ownerPath);
    const owners = (file === undefined ? [] : moduleStatements(file.nf)).filter((node) =>
      declarationLocalNames(node).includes(ownerName),
    );
    if (file === undefined || owners.length !== 1) {
      throw new Error("native Router owner has no exact normalized declaration");
    }
    // A `createRouter` table's routes are its options' `routes` value.
    const ownerCallLocals = new Set(
      file.imports
        .filter(
          (binding) =>
            binding.specifier === "@solidjs/router" && binding.imported === "createRouter",
        )
        .map((binding) => binding.local),
    );
    const ast = parsedRouteDeclarationV1(sourceForDecl(file, owners[0]!).source, ownerPath);
    const declarator =
      ast === null
        ? undefined
        : topLevelVariableDeclarators(ast.program).find(
            (candidate) => t.isIdentifier(candidate.id) && candidate.id.name === ownerName,
          );
    const initializer =
      declarator?.init === null ||
      declarator?.init === undefined ||
      !t.isExpression(declarator.init)
        ? undefined
        : nativeRouteExpression(declarator.init);
    if (
      initializer === undefined ||
      !t.isCallExpression(initializer) ||
      !t.isIdentifier(initializer.callee) ||
      !ownerCallLocals.has(initializer.callee.name) ||
      initializer.arguments.length !== 1 ||
      !t.isExpression(initializer.arguments[0])
    )
      throw new Error("native Router owner is not one exact normalized route call");
    const options = nativeRouteExpression(initializer.arguments[0]);
    const routesProperty = t.isObjectExpression(options)
      ? options.properties.find(
          (property): property is t.ObjectProperty =>
            t.isObjectProperty(property) &&
            !property.computed &&
            (t.isIdentifier(property.key, { name: "routes" }) ||
              t.isStringLiteral(property.key, { value: "routes" })),
        )
      : undefined;
    if (routesProperty === undefined || !t.isExpression(routesProperty.value))
      throw new Error("native Router table has no routes value");
    const actualComponents: ActualNativeRouteComponent[] = [];
    const authored = nativeRouteShapes(
      nativeRouteInitializerIndex(project),
      ownerPath,
      routesProperty.value,
      routeOwnerSlot,
      Object.freeze([]),
      actualComponents,
      new Set(),
    );
    const actual: NativeRouteShape = projection.emission.syntheticRoot
      ? {
          pathContract: "/",
          sourceSlot: null,
          occurrencePath: Object.freeze([]),
          preloadOwnerSlot: null,
          children: Object.freeze([...authored]),
        }
      : authored.length === 1
        ? authored[0]!
        : (() => {
            throw new Error("authored native Router tree has no single root");
          })();
    if (canonicalNativeRouteShape(actual) !== canonicalNativeRouteShape(projected)) {
      throw new Error(
        "native Router sidecar paths or parents disagree with the emitted route tree",
      );
    }
    const actualRouteSourceSlots = authoredNativeRouteSourceSlots(actual, routeOwnerSlot);
    if (
      projection.emission.authoredRouteSourceSlots.length !== actualRouteSourceSlots.size ||
      projection.emission.authoredRouteSourceSlots.some((slot) => !actualRouteSourceSlots.has(slot))
    ) {
      throw new Error("native Router route source roster disagrees with normalized route bindings");
    }
    if (!sameNativeRouteComponents(actualComponents, projection.emission.components)) {
      throw new Error(
        "native Router component roster disagrees with normalized component bindings",
      );
    }
  } catch (error) {
    throw new ClientCompileError(
      nativeRouteAuthoredRouterSlotV1(projection.emission.owner) ?? ("<project>" as SlotId),
      "transform",
      `native Router route correspondence refused: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

/**
 * A route component read through the Router's component table: a function that renders the
 * table's current component for `slot`, carrying `_$nativeRouteRef` for the route mount.
 */
function nativeRouteSlotComponent(componentTableName: string, slot: SlotId): t.Expression {
  const argsName = "_$nativeRouteArgs";
  const reference = t.memberExpression(
    t.identifier(componentTableName),
    t.stringLiteral(slot),
    true,
  );
  return t.callExpression(t.memberExpression(t.identifier("Object"), t.identifier("assign")), [
    t.functionExpression(
      null,
      [t.restElement(t.identifier(argsName))],
      t.blockStatement([
        t.returnStatement(
          t.callExpression(t.memberExpression(reference, t.identifier("apply")), [
            t.thisExpression(),
            t.identifier(argsName),
          ]),
        ),
      ]),
    ),
    t.objectExpression([
      t.objectProperty(
        t.identifier("_$nativeRouteRef"),
        t.arrowFunctionExpression([], t.cloneNode(reference)),
      ),
    ]),
  ]);
}

/**
 * A lazy row's `const Page = lazy(() => import("./page"))` (`lazyRouteRowsOfModuleV1`) printed
 * with the page's slot component (`nativeRouteSlotComponent`) as its initializer, so it aliases the
 * page component, as the row the emitter swaps does, and the module keeps no `import()`.
 */
function nativeLazyRouteConstSource(
  file: NormFile,
  node: NormNode,
  slot: SlotId,
  componentTableName: string,
  topLevelIndex: number,
  authoredSourceMaps: boolean,
): ReturnType<typeof sourceForDecl> {
  const printed = printedDeclarationV1(file, node);
  const name = bindingName(node);
  const fail = (detail: string, cause?: unknown): never => {
    throw new ClientCompileError(
      `${file.path}#${name ?? node.id}` as SlotId,
      "transform",
      detail,
      cause,
    );
  };
  let program: t.Program | undefined;
  try {
    program = parseSync(printed.text, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    })?.program;
  } catch (error) {
    fail("lazy route const does not parse", error);
  }
  const init = topLevelVariableDeclarators(program ?? t.program([])).find((declarator) =>
    t.isIdentifier(declarator.id, { name }),
  )?.init;
  if (name === undefined || init == null || init.start == null || init.end == null)
    return fail("lazy route const has no initializer");
  const text = transformFromAstSync(
    t.file(t.program([t.expressionStatement(nativeRouteSlotComponent(componentTableName, slot))])),
    undefined,
    { babelrc: false, configFile: false, code: true, compact: true, comments: false },
  )?.code?.replace(/;$/u, "");
  if (text == null || text.includes("\n"))
    return fail("lazy route const swap has no one-line source");
  return splicedDeclarationSource(file, node, topLevelIndex, authoredSourceMaps, printed, [
    { start: init.start, end: init.end, text },
  ]);
}

function replaceNativeRouteComponents(
  expression: t.Expression,
  components: readonly NativeRouterComponentEmissionInput[],
  componentTableName: string,
  factories: ReadonlySet<string>,
  /** The page slot an inline lazy row's value loads (`NativeLazyRouteSlotOf` of the module). */
  lazyRouteSlot: (expression: t.Expression) => SlotId | null | undefined,
  /** Called with each replaced component value before its replacement is assigned. */
  replaced?: (original: t.Expression, replacement: t.Expression) => void,
): Error | undefined {
  let componentIndex = 0;
  let failure: Error | undefined;
  const keyOf = (property: t.ObjectProperty): string | undefined =>
    property.computed
      ? undefined
      : t.isIdentifier(property.key)
        ? property.key.name
        : t.isStringLiteral(property.key)
          ? property.key.value
          : undefined;
  // The roster lists a route's component before its children's (the route facts' pre-order), so
  // each object pairs its own `component` first, whatever its property order.
  const visit = (candidate: t.Expression): void => {
    const current = nativeRouteValue(candidate, factories);
    if (t.isArrayExpression(current)) {
      for (const element of current.elements) {
        if (element !== null && t.isExpression(element)) visit(element);
      }
      return;
    }
    if (!t.isObjectExpression(current)) return;
    const properties = current.properties.filter((property): property is t.ObjectProperty =>
      t.isObjectProperty(property),
    );
    for (const property of properties) {
      if (keyOf(property) !== "component") continue;
      if (!t.isExpression(property.value)) {
        failure = new Error("route component is not an expression");
        continue;
      }
      const inline = nativeRouteExpression(property.value);
      if (t.isArrowFunctionExpression(inline) || t.isFunctionExpression(inline)) continue;
      const component = components[componentIndex++];
      if (component === undefined) {
        failure = new Error(
          "route component roster has fewer rows than emitted component properties",
        );
        continue;
      }
      const valueName = t.isIdentifier(property.value)
        ? property.value.name
        : t.isMemberExpression(property.value) && t.isIdentifier(property.value.property)
          ? property.value.property.name
          : null;
      // Every pairing is checked: an inline lazy row by the slot it loads (its roster row's, the
      // gate's, when this compile does not resolve the target), any other value by the local
      // name it spells.
      const lazySlot = lazyRouteSlot(property.value);
      if (
        lazySlot !== undefined
          ? component.localName !== null || (lazySlot !== null && lazySlot !== component.slot)
          : component.localName === null || valueName !== component.localName
      ) {
        failure = new Error(
          "route component roster disagrees with the normalized component expression",
        );
        continue;
      }
      const replacement = nativeRouteSlotComponent(componentTableName, component.slot);
      replaced?.(property.value, replacement);
      property.value = replacement;
    }
    for (const property of properties) {
      if (keyOf(property) === "children" && t.isExpression(property.value)) visit(property.value);
    }
  };
  visit(expression);
  if (failure !== undefined) return failure;
  return componentIndex === components.length
    ? undefined
    : new Error("route component roster has rows absent from the emitted owner");
}

function compareNativeRouteOccurrence(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const order = left[index]! - right[index]!;
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

interface NativeRouteOccurrenceDescriptor {
  readonly routeId: string;
  readonly children: readonly NativeRouteOccurrenceDescriptor[];
}

function nativeRouteOccurrenceDescriptors(
  projection: ClaimPartitionNativeTreeV1,
): readonly NativeRouteOccurrenceDescriptor[] {
  const byParent = new Map<
    string | undefined,
    NativeRouterTreeProjectionInput["routes"][number][]
  >();
  const decoded = new Map<string, DecodedNativeRouteIdentity>();
  for (const route of projection.routes) {
    const identity = decodedNativeRouteIdentity(route.routeId);
    if (identity === undefined) {
      throw new Error("native Router occurrence descriptor has an invalid route identity");
    }
    decoded.set(route.routeId, identity);
    const rows = byParent.get(route.parentRouteId) ?? [];
    rows.push(route);
    byParent.set(route.parentRouteId, rows);
  }
  const build = (
    route: NativeRouterTreeProjectionInput["routes"][number],
  ): NativeRouteOccurrenceDescriptor => {
    const children = [...(byParent.get(route.routeId) ?? [])].sort((left, right) =>
      compareNativeRouteOccurrence(
        decoded.get(left.routeId)!.occurrencePath,
        decoded.get(right.routeId)!.occurrencePath,
      ),
    );
    return Object.freeze({
      routeId: route.routeId,
      children: Object.freeze(children.map(build)),
    });
  };
  return Object.freeze((byParent.get(undefined) ?? []).map(build));
}

/**
 * The generated materializer's copy of `routeLevelParamNamesV1` (atlas): the param names of a
 * level's own match. `native-router-retention.test.tsx` runs both over one table.
 */
export const NATIVE_ROUTE_LEVEL_PARAMS_SOURCE = String.raw`(inherited, path, children) => {
    const paths = path === undefined ? [] : Array.isArray(path) ? path : [path];
    if (inherited === undefined || paths.some((row) => typeof row !== "string")) return undefined;
    const leaf = !children || (Array.isArray(children) && children.length === 0);
    const names = new Set(inherited);
    for (const row of paths)
      for (const segment of row.split("/")) {
        if (segment.startsWith(":")) names.add(segment.slice(1).replace(/\?$/u, ""));
        else if (segment.startsWith("*")) {
          if (!leaf) break;
          if (segment.length > 1) names.add(segment.slice(1));
        }
      }
    return [...names].sort();
  }`;

/**
 * Clone the admitted tree once per occurrence before handing it to Router.
 * Property descriptors conserve arbitrary route metadata. Children, private info identity
 * and recognized component ref forwarders are compiler-owned replacements.
 */
function nativeRouteMaterializerDeclaration(localName: string): t.Statement {
  const parsed = parseSync(
    `
const ${localName} = (routes, descriptors, mountRoute, memo) => {
  const levelParams = ${NATIVE_ROUTE_LEVEL_PARAMS_SOURCE};
  const materialize = (route, descriptor, inherited) => {
    if (route === null || typeof route !== "object") throw new Error("generated native Router route is not an object");
    const levelNames = levelParams(inherited, Reflect.get(route, "path"), Reflect.get(route, "children"));
    const clone = Object.defineProperties({}, Object.getOwnPropertyDescriptors(route));
    const authoredInfo = Reflect.get(route, "info");
    const info = authoredInfo !== null && typeof authoredInfo === "object"
      ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(authoredInfo))
      : {};
    Object.defineProperty(info, ${JSON.stringify(NATIVE_ROUTE_ID_INFO_KEY)}, {
      value: descriptor.routeId,
      enumerable: true,
      configurable: true,
      writable: false,
    });
    Object.defineProperty(clone, "info", {
      value: info,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const component = Reflect.get(route, "component");
    // Only compiler-generated ref forwarders participate. Inline route functions keep
    // Router's exact arguments and lifetime; their identity is not a declaration slot.
    if (typeof mountRoute === "function" && typeof component?._$nativeRouteRef === "function") {
      Object.defineProperty(clone, "component", {
        value: function (...args) {
          // Route-level bookkeeping runs on both renderers and must consume no hydration child id.
          // The level's own match: Router's params also hold its children's.
          const key = memo(() => {
            const params = {};
            for (const name of levelNames ?? Object.keys(args[0].params).sort()) {
              const value = args[0].params[name];
              if (typeof value === "string") Object.defineProperty(params, name, { value, enumerable: true });
            }
            return JSON.stringify([descriptor.routeId, params]);
          }, { transparent: true });
          return memo(() => mountRoute(component._$nativeRouteRef(), key(),
            () => component.apply(this, args)), { transparent: true });
        },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    const children = Reflect.get(route, "children");
    if (
      descriptor.children.length === 0
        ? children !== undefined && (!Array.isArray(children) || children.length !== 0)
        : !Array.isArray(children) || children.length !== descriptor.children.length
    ) {
      throw new Error("generated native Router child roster changed after admission");
    }
    if (descriptor.children.length !== 0) {
      Object.defineProperty(clone, "children", {
        value: children.map((child, index) => materialize(child, descriptor.children[index], levelNames)),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return clone;
  };
  if (!Array.isArray(routes) || routes.length !== descriptors.length) {
    throw new Error("generated native Router root roster changed after admission");
  }
  return routes.map((route, index) => materialize(route, descriptors[index], []));
};
`,
    {
      babelrc: false,
      configFile: false,
      sourceType: "module",
    },
  );
  const statement = parsed?.program.body[0];
  if (statement === undefined || !t.isStatement(statement)) {
    throw new Error("native Router occurrence materializer did not parse");
  }
  return statement;
}

/**
 * The generated native Router creation. On a hydrated document whose bootstrap is not yet accepted
 * the browser shell publishes a leave hook (`NATIVE_ROUTER_LEAVE_HOOK_KEY`); the config then
 * passes through it with the Router's own `browserHistory` and `createBeforeLeave`, so the shell
 * can turn a navigation into a document navigation before the Router renders its target. Anywhere
 * else (the server render, a CSR document) the config is `{ routes, preloadLinks, links }`, `links`
 * being the navigation listener (`nativeRouterNavigateEventSource`).
 * For an authored route table `preloadLinks: intentPreload()` keeps preload on hover, focus and
 * touch (Router next.38 made preloading opt-in). Server renders ignore it.
 *
 * The generated root (`intentPreload` absent) is `{ routes, explicitLinks: true, links }`: an app
 * without a router does not hand its plain `<a>` clicks to a Router, so a click is a document
 * navigation as in stock Solid, and a link to a `public/` file reaches the server. Only an `<a link>`
 * and Helm's navigate event move it in place. It preloads nothing: its one route is the already
 * loaded entry.
 */
function nativeRouterCreationSource(
  locals: Readonly<{
    router: string;
    createRouter: string;
    browserHistory: string;
    createBeforeLeave: string;
    intentPreload: string | undefined;
    onCleanup: string;
  }>,
  notFound: NativeRouterNotFoundLocals,
  routes: string,
): string {
  const links =
    locals.intentPreload === undefined
      ? "explicitLinks: true"
      : `preloadLinks: ${locals.intentPreload}()`;
  return `const ${locals.router} = ${nativeRouterNotFoundCallSource(
    `${locals.createRouter}(((config, hook) => typeof hook === "function"
  ? hook(config, ${locals.browserHistory}, ${locals.createBeforeLeave})
  : config)(${nativeRouterNavigateEventSource(locals.onCleanup)}({ routes: ${routes}, ${links} }), globalThis[Symbol.for(${JSON.stringify(NATIVE_ROUTER_LEAVE_HOOK_KEY)})]))`,
    notFound,
  )};`;
}

/** The execution context's not-found wrapper, destructured beside `_$define`. */
const NATIVE_ROUTER_NOT_FOUND = "_$notFound";

/** The application's own imports the not-found wrapper reads (`NativeRouterNotFoundDepsV1`). */
interface NativeRouterNotFoundLocals {
  /** `@solidjs/router`'s `useRouteMatches`. */
  readonly useRouteMatches: string;
  /** `@solidjs/router`'s `useLocation`. */
  readonly useLocation: string;
  /** `solid-js`'s `createMemo`. */
  readonly createMemo: string;
}

/**
 * `router` (a Router expression) with the default "page not found" (`nativeRouterNotFoundV1`), which
 * the execution context supplies on both hosts. Its Router and Solid primitives are the
 * application's own imports, so the root reads this Router's context.
 */
function nativeRouterNotFoundCallSource(
  router: string,
  locals: NativeRouterNotFoundLocals,
): string {
  return `${NATIVE_ROUTER_NOT_FOUND}(${router}, { useRouteMatches: ${locals.useRouteMatches}, useLocation: ${locals.useLocation}, createMemo: ${locals.createMemo} })`;
}

/**
 * A function from a Router config to the same config listening for `APPLICATION_NAVIGATE_EVENT`.
 * Helm is outside the Router's context, so the generated Router
 * takes the request: its `links` plugin, which the Router calls once on the client under its own
 * owner with its context, listens on `document` until the Router unmounts. A route path (starting
 * with `/`, same-origin) navigates through `navigatorFactory(base)`, resolved, so an authored
 * `base` prefixes it and the shell's leave hook runs as for a link click; the event is cancelled
 * to say a Router took it. An event already cancelled, or any other path, is ignored, so a second
 * listener never navigates again. An authored `links` plugin still supplies the claims. Without
 * one, the Router now has a plugin, so it manages `data-pending` on the links it claims: it removes
 * an authored `data-pending` there (the plugin never reports pending). For the same lifetime it
 * adds the Router's navigation probe (`ROUTER_NAVIGATION_PROBES_KEY`, as `addRouterNavigationProbeV1`
 * does), so the page port sees a navigation the Router holds. Globals are read through
 * `globalThis` because the authored module's imports stay in scope.
 */
function nativeRouterNavigateEventSource(onCleanup: string): string {
  const event = JSON.stringify(APPLICATION_NAVIGATE_EVENT);
  const probes = `globalThis[Symbol.for(${JSON.stringify(ROUTER_NAVIGATION_PROBES_KEY)})]`;
  return `((config) => ({ ...config, links: (router, base) => {
  const probes = (${probes} ??= new Set());
  const probe = () => typeof router.intent === "function" && router.intent() !== undefined;
  probes.add(probe);
  ${onCleanup}(() => probes.delete(probe));
  const navigate = router.navigatorFactory(router.base);
  const listener = (event) => {
    if (event.defaultPrevented) return;
    const path = event.detail !== null && typeof event.detail === "object" ? event.detail.path : undefined;
    if (typeof path !== "string" || !path.startsWith("/")) return;
    const url = new globalThis.URL(path, globalThis.location.href);
    if (url.origin !== globalThis.location.origin) return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  };
  globalThis.document.addEventListener(${event}, listener);
  ${onCleanup}(() => globalThis.document.removeEventListener(${event}, listener));
  return typeof config.links === "function" ? config.links(router, base) : { track: () => undefined, pending: () => false };
} }))`;
}

/** Give generated nodes and comments their own source so Babel cannot borrow authored locations. */
function markGeneratedOrigins(node: t.Node | t.Comment, force = false): void {
  if (force || node.loc == null) {
    node.loc = {
      start: { line: 1, column: 0, index: 0 },
      end: { line: 1, column: 0, index: 0 },
      filename: "host-generated",
      identifierName: undefined,
    };
  }
  if (node.type === "CommentBlock" || node.type === "CommentLine") return;
  // Attached comments carry source-map locations but are absent from Babel's visitor keys.
  for (const key of t.COMMENT_KEYS) {
    for (const comment of node[key] ?? []) markGeneratedOrigins(comment, force);
  }
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const value = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      for (const child of value)
        if (child !== null && typeof child === "object" && "type" in child) {
          markGeneratedOrigins(child as t.Node, force);
        }
    } else if (value !== null && typeof value === "object" && "type" in value) {
      markGeneratedOrigins(value as t.Node, force);
    }
  }
}

/** The occurrence descriptors of a file-routes tree: the root outlet over the pages in manifest order. */
function nativeFileRouteOccurrenceDescriptors(
  filePages: NonNullable<NativeRouterTreeProjectionInput["emission"]["filePages"]>,
): readonly NativeRouteOccurrenceDescriptor[] {
  const children = new Map<string, string[]>();
  for (const row of filePages.structure.routes.slice(1)) {
    (children.get(row.parentId!) ?? children.set(row.parentId!, []).get(row.parentId!)!).push(
      row.routeId,
    );
  }
  const build = (routeId: string): NativeRouteOccurrenceDescriptor =>
    Object.freeze({
      routeId,
      children: Object.freeze((children.get(routeId) ?? []).map(build)),
    });
  return Object.freeze([build(filePages.structure.routes[0]!.routeId)]);
}

/**
 * The generated `virtual:file-routes` manifest, inline: the nested
 * `pageRoutes` entries `fileRoutes` consumes, eager. Each page's component is the forwarder to
 * its slot in the component table; its `route` configuration is `configOf(page)`, the value of the
 * page module's own `route` binding. Bytes depend only on the page rows and the names given.
 */
function nativeFileRouteManifestSource(
  filePages: NonNullable<NativeRouterTreeProjectionInput["emission"]["filePages"]>,
  componentTableName: string,
  configOf: (
    page: NonNullable<NativeRouterTreeProjectionInput["emission"]["filePages"]>["pages"][number],
  ) => string,
): string {
  const rows = filePages.structure.routes;
  const pages = new Map(filePages.pages.map((page) => [page.routeId, page] as const));
  const children = new Map<string, (typeof rows)[number][]>();
  for (const row of rows.slice(1))
    (children.get(row.parentId!) ?? children.set(row.parentId!, []).get(row.parentId!)!).push(row);
  const entry = (row: (typeof rows)[number]): string => {
    const page = pages.get(row.routeId)!;
    const reference = `${componentTableName}[${JSON.stringify(page.component)}]`;
    const component =
      `Object.assign(function (..._$nativeRouteArgs) { return ${reference}.apply(this, _$nativeRouteArgs); }, ` +
      `{ _$nativeRouteRef: () => ${reference} })`;
    const nested = children.get(row.routeId) ?? [];
    return (
      `{ path: ${JSON.stringify(row.path)}, $component: { require: () => ({ default: ${component} }) }` +
      (page.config === null ? "" : `, $$route: { require: () => ({ route: ${configOf(page)} }) }`) +
      (nested.length === 0 ? "" : `, children: [${nested.map(entry).join(", ")}]`) +
      " }"
    );
  };
  return `[${(children.get(rows[0]!.routeId) ?? []).map(entry).join(", ")}]`;
}

/**
 * The Babel transform of a file-pages Router declaration is a function of the text it splices
 * together: the printed declaration, its file and slot, the import locals it checks, the generated
 * locals and the inline manifest, occurrence descriptors and component slots. Every candidate of a
 * call that adds a page compiles the owner with the same text, so it is kept by exactly that text
 * and transformed once. A route table's transform also reads the projection's components and lazy
 * slots through callbacks, so it is not kept. Least recently used first out.
 */
const FILE_ROUTES_ROUTER_TRANSFORMS = new Map<string, Readonly<{ code: string; map: unknown }>>();
const FILE_ROUTES_ROUTER_TRANSFORM_LIMIT = 4;
const FILE_ROUTES_ROUTER_TRANSFORM_COUNTERS = factCountersV1("file-routes-router-transform");

/**
 * The authored Router declaration, `const Router = createRouter({ routes, ...options })`, compiled
 * in place: a file-pages root's `fileRoutes(pageRoutes)` reads the inline manifest and is
 * materialized under the root outlet; a route table's `routes` value has its components replaced
 * by their slots and is materialized as the projection's tree (under the generated `/` root when
 * it has several roots). The authored options pass through the document-navigation leave hook and
 * otherwise stay. `configOf` names each page configuration's value: a module-scope read in the
 * client, an import in the server matcher.
 */
function nativeAuthoredRouterInitializerSource(
  file: NormFile,
  node: NormNode,
  projection: ClaimPartitionNativeTreeV1,
  componentTableName: string,
  topLevelIndex: number,
  authoredSourceMaps: boolean,
  configOf: (
    page: NonNullable<NativeRouterTreeProjectionInput["emission"]["filePages"]>["pages"][number],
  ) => string,
  lazyRouteSlot: NativeLazyRouteSlotOf,
  binders?: ReadonlySet<string>,
): ReturnType<typeof sourceForDecl> {
  const owner = projection.emission.owner;
  const filePages = projection.emission.filePages;
  const authoredRouterSlot = nativeRouteAuthoredRouterSlotV1(owner);
  const fail = (detail: string, cause?: unknown): never => {
    throw new ClientCompileError(
      (authoredRouterSlot ?? `${file.path}#${node.id}`) as SlotId,
      "transform",
      detail,
      cause,
    );
  };
  if (authoredRouterSlot === undefined || (owner.kind === "file-routes" && filePages === undefined))
    return fail("authored Router initializer has no authored Router owner");
  const routerSlot = authoredRouterSlot;
  const ownerName = routerSlot.slice(routerSlot.lastIndexOf("#") + 1);
  const localsOf = (specifier: string, imported: string) =>
    new Set(
      file.imports
        .filter((binding) => binding.specifier === specifier && binding.imported === imported)
        .map((binding) => binding.local),
    );
  const createRouterLocals = localsOf("@solidjs/router", "createRouter");
  const fileRoutesLocals = localsOf("@solidjs/router/fs", "fileRoutes");
  const pageRoutesLocals = localsOf("virtual:file-routes", "pageRoutes");
  const printed = sourceForDecl(file, node, topLevelIndex, authoredSourceMaps);
  const occupied = new Set(binders ?? bindersInFile(file));
  const pick = (name: string) => {
    const local = pickOccupiedLocal(occupied, name);
    occupied.add(local);
    return local;
  };
  const materializeRoutesLocal = pick("_$materializeNativeRoutes");
  const browserHistoryLocal = pick("_$nativeBrowserHistory");
  const createBeforeLeaveLocal = pick("_$nativeCreateBeforeLeave");
  const createMemoLocal = pick("_$nativeRouteMemo");
  const onCleanupLocal = pick("_$nativeOnCleanup");
  const notFound: NativeRouterNotFoundLocals = {
    useRouteMatches: pick("_$nativeUseRouteMatches"),
    useLocation: pick("_$nativeUseLocation"),
    createMemo: createMemoLocal,
  };
  const factories = nativeRouteFactoryLocals(file);
  const manifest =
    filePages === undefined
      ? undefined
      : nativeFileRouteManifestSource(filePages, componentTableName, configOf);
  const descriptors =
    filePages === undefined
      ? nativeRouteOccurrenceDescriptors(projection)
      : nativeFileRouteOccurrenceDescriptors(filePages);
  const ownerComponents = projection.emission.components.filter(
    (component) => component.containerSlot === routerSlot,
  );
  const componentSlots =
    filePages === undefined
      ? projection.emission.components.map((component) => component.slot)
      : filePages.pages.map((page) => page.component);
  const transform = (): Readonly<{ code: string; map: unknown }> => {
    let found = 0;
    let failure: Error | undefined;
    const transformed = transformSync(printed.source, {
      babelrc: false,
      configFile: false,
      ast: false,
      code: true,
      sourceMaps: true,
      sourceFileName: file.path,
      filename: `${routerSlot.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`,
      parserOpts: {
        sourceType: "module",
        sourceFilename: file.path,
        plugins: ["jsx", "typescript"],
      },
      plugins: [
        () => ({
          visitor: {
            Program(path: { node: t.Program }) {
              const imports: t.ImportDeclaration[] = [];
              const body: t.Statement[] = [];
              for (const statement of path.node.body) {
                if (t.isImportDeclaration(statement)) {
                  imports.push(statement);
                  continue;
                }
                const declaration = t.isExportNamedDeclaration(statement)
                  ? statement.declaration
                  : statement;
                if (!t.isVariableDeclaration(declaration)) continue;
                for (const declarator of declaration.declarations) {
                  if (!t.isIdentifier(declarator.id) || declarator.id.name !== ownerName) continue;
                  found += 1;
                  const init = declarator.init;
                  const options =
                    t.isCallExpression(init) &&
                    t.isIdentifier(init.callee) &&
                    createRouterLocals.has(init.callee.name) &&
                    init.arguments.length === 1
                      ? init.arguments[0]
                      : undefined;
                  const routes = t.isObjectExpression(options)
                    ? options.properties.filter(
                        (property): property is t.ObjectProperty =>
                          t.isObjectProperty(property) &&
                          !property.computed &&
                          (t.isIdentifier(property.key, { name: "routes" }) ||
                            t.isStringLiteral(property.key, { value: "routes" })),
                      )
                    : [];
                  if (options === undefined || routes.length !== 1) {
                    failure = new Error(
                      "authored Router is not one createRouter({ routes }) declaration",
                    );
                    continue;
                  }
                  const property = routes[0]!;
                  const value = property.value;
                  const underRoot = (children: t.Expression): t.Expression =>
                    t.arrayExpression([
                      t.objectExpression([
                        t.objectProperty(t.identifier("path"), t.stringLiteral("/")),
                        t.objectProperty(t.identifier("children"), children),
                      ]),
                    ]);
                  let materialized: t.Expression;
                  if (manifest === undefined) {
                    if (!t.isExpression(value)) {
                      failure = new Error("authored Router table is not an expression");
                      continue;
                    }
                    failure = replaceNativeRouteComponents(
                      value,
                      ownerComponents,
                      componentTableName,
                      factories,
                      (expression) => lazyRouteSlot(file.path, expression),
                    );
                    if (failure !== undefined) continue;
                    materialized = projection.emission.syntheticRoot ? underRoot(value) : value;
                  } else {
                    if (
                      !t.isCallExpression(value) ||
                      !t.isIdentifier(value.callee) ||
                      !fileRoutesLocals.has(value.callee.name) ||
                      value.arguments.length !== 1 ||
                      !t.isIdentifier(value.arguments[0]) ||
                      !pageRoutesLocals.has(value.arguments[0].name)
                    ) {
                      failure = new Error(
                        "file-routes Router is not the authored createRouter({ routes: fileRoutes(pageRoutes) }) declaration",
                      );
                      continue;
                    }
                    const parsedManifest = parseSync(`(${manifest});`, {
                      babelrc: false,
                      configFile: false,
                      sourceType: "module",
                    })?.program.body[0];
                    if (!t.isExpressionStatement(parsedManifest)) {
                      failure = new Error("generated file-routes manifest did not parse");
                      continue;
                    }
                    value.arguments[0] = parsedManifest.expression;
                    materialized = underRoot(value);
                  }
                  property.shorthand = false;
                  property.value = t.callExpression(t.identifier(materializeRoutesLocal), [
                    materialized,
                    t.valueToNode(descriptors) as t.Expression,
                    t.identifier("_$route"),
                    t.identifier(createMemoLocal),
                  ]);
                  const hook = parseSync(
                    `((config, hook) => typeof hook === "function"
  ? hook(config, ${browserHistoryLocal}, ${createBeforeLeaveLocal})
  : config)(${nativeRouterNavigateEventSource(onCleanupLocal)}(undefined), globalThis[Symbol.for(${JSON.stringify(NATIVE_ROUTER_LEAVE_HOOK_KEY)})]);`,
                    { babelrc: false, configFile: false, sourceType: "module" },
                  )?.program.body[0];
                  const navigable =
                    t.isExpressionStatement(hook) && t.isCallExpression(hook.expression)
                      ? hook.expression.arguments[0]
                      : undefined;
                  if (
                    !t.isExpressionStatement(hook) ||
                    !t.isCallExpression(hook.expression) ||
                    !t.isCallExpression(navigable)
                  ) {
                    failure = new Error("native Router leave hook did not parse");
                    continue;
                  }
                  markGeneratedOrigins(hook, true);
                  navigable.arguments[0] = options as t.ObjectExpression;
                  (init as t.CallExpression).arguments[0] = hook.expression;
                  const wrapped = parseSync(
                    `(${nativeRouterNotFoundCallSource("_$router", notFound)});`,
                    { babelrc: false, configFile: false, sourceType: "module" },
                  )?.program.body[0];
                  if (
                    !t.isExpressionStatement(wrapped) ||
                    !t.isCallExpression(wrapped.expression)
                  ) {
                    failure = new Error("native Router not-found wrapper did not parse");
                    continue;
                  }
                  markGeneratedOrigins(wrapped, true);
                  wrapped.expression.arguments[0] = init as t.CallExpression;
                  declarator.init = wrapped.expression;
                  body.push(t.variableDeclaration(declaration.kind, [declarator]));
                }
              }
              imports.push(
                t.importDeclaration(
                  [
                    t.importSpecifier(
                      t.identifier(browserHistoryLocal),
                      t.identifier("browserHistory"),
                    ),
                    t.importSpecifier(
                      t.identifier(createBeforeLeaveLocal),
                      t.identifier("createBeforeLeave"),
                    ),
                    t.importSpecifier(
                      t.identifier(notFound.useRouteMatches),
                      t.identifier("useRouteMatches"),
                    ),
                    t.importSpecifier(
                      t.identifier(notFound.useLocation),
                      t.identifier("useLocation"),
                    ),
                  ],
                  t.stringLiteral("@solidjs/router"),
                ),
              );
              imports.push(
                t.importDeclaration(
                  [
                    t.importSpecifier(t.identifier(createMemoLocal), t.identifier("createMemo")),
                    t.importSpecifier(t.identifier(onCleanupLocal), t.identifier("onCleanup")),
                  ],
                  t.stringLiteral("solid-js"),
                ),
              );
              const materializer = nativeRouteMaterializerDeclaration(materializeRoutesLocal);
              markGeneratedOrigins(materializer, true);
              body.unshift(materializer);
              for (const slot of [...new Set(componentSlots)]) {
                body.push(
                  t.expressionStatement(
                    t.assignmentExpression(
                      "=",
                      t.memberExpression(
                        t.identifier(componentTableName),
                        t.stringLiteral(slot),
                        true,
                      ),
                      t.callExpression(t.identifier("_$ref"), [t.stringLiteral(slot)]),
                    ),
                  ),
                );
              }
              body.push(
                t.expressionStatement(
                  t.callExpression(t.identifier("_$define"), [
                    t.stringLiteral(routerSlot),
                    t.identifier(ownerName),
                  ]),
                ),
              );
              path.node.body = [
                ...imports,
                t.variableDeclaration("var", [
                  t.variableDeclarator(
                    t.identifier(componentTableName),
                    t.callExpression(
                      t.memberExpression(t.identifier("Object"), t.identifier("create")),
                      [t.nullLiteral()],
                    ),
                  ),
                ]),
                t.exportDefaultDeclaration(
                  t.arrowFunctionExpression(
                    [t.identifier("client")],
                    t.blockStatement([
                      t.variableDeclaration("const", [
                        t.variableDeclarator(
                          t.objectPattern(
                            ["_$define", "_$ref", "_$route", NATIVE_ROUTER_NOT_FOUND].map((name) =>
                              t.objectProperty(t.identifier(name), t.identifier(name), false, true),
                            ),
                          ),
                          t.identifier("client"),
                        ),
                      ]),
                      ...body,
                    ]),
                  ),
                ),
              ];
              markGeneratedOrigins(path.node);
            },
          },
        }),
      ],
    });
    if (transformed?.code == null || failure !== undefined || found !== 1) {
      return fail(
        failure?.message ?? "authored Router initializer did not find its one declaration",
        failure,
      );
    }
    return Object.freeze({ code: transformed.code, map: transformed.map });
  };
  const key =
    manifest === undefined
      ? undefined
      : [
          file.path,
          routerSlot,
          printed.source,
          [...createRouterLocals].sort().join(","),
          [...fileRoutesLocals].sort().join(","),
          [...pageRoutesLocals].sort().join(","),
          materializeRoutesLocal,
          browserHistoryLocal,
          createBeforeLeaveLocal,
          createMemoLocal,
          onCleanupLocal,
          notFound.useRouteMatches,
          notFound.useLocation,
          componentTableName,
          manifest,
          JSON.stringify(descriptors),
          JSON.stringify([...new Set(componentSlots)]),
        ].join("\0");
  let transformed =
    key === undefined ? undefined : recalledDeclarationFact(FILE_ROUTES_ROUTER_TRANSFORMS, key);
  if (transformed === undefined) {
    workCount(FILE_ROUTES_ROUTER_TRANSFORM_COUNTERS[1]);
    transformed = transform();
    if (key !== undefined)
      rememberDeclarationFact(
        FILE_ROUTES_ROUTER_TRANSFORMS,
        key,
        transformed,
        FILE_ROUTES_ROUTER_TRANSFORM_LIMIT,
      );
  } else {
    workCount(FILE_ROUTES_ROUTER_TRANSFORM_COUNTERS[0]);
    workAudit("client-input.file-routes-router-transform", transformed, transform);
  }
  return {
    source: transformed.code,
    ...(printed.origins === undefined
      ? {}
      : { origins: projectSourceOrigins(printed.origins, transformed.map, transformed.code) }),
    nfIdOf: NO_NF_IDS,
    lineOffset: 0,
  };
}

function nativeRouterConfigSource(
  file: NormFile,
  node: NormNode,
  components: readonly NativeRouterComponentEmissionInput[],
  routeIds: readonly string[],
  componentTableName: string | undefined,
  topLevelIndex: number,
  authoredSourceMaps: boolean,
  lazyRouteSlot: NativeLazyRouteSlotOf,
): ReturnType<typeof sourceForDecl> {
  // This row is later placed inside the file's grouped module scope, which owns the import block.
  // Each component swap is spliced into the printed declaration as one line, so every other
  // position, and the printer record of a JSX site or statement at it, moves only along its line.
  const printed = printedDeclarationV1(file, node);
  const containerSlot =
    components[0]?.containerSlot ??
    decodedNativeRouteIdentity(routeIds[0] ?? "")?.sourceSlot ??
    undefined;
  const containerName = containerSlot?.slice(containerSlot.lastIndexOf("#") + 1);
  const fail = (detail: string, cause?: unknown): never => {
    throw new ClientCompileError(
      `${file.path}#${bindingName(node) ?? node.id}` as SlotId,
      "transform",
      detail,
      cause,
    );
  };
  let program: t.Program | undefined;
  try {
    program = parseSync(printed.text, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    })?.program;
  } catch (error) {
    fail("native Router route declaration does not parse", error);
  }
  const init = topLevelVariableDeclarators(program ?? t.program([])).find((declarator) =>
    t.isIdentifier(declarator.id, { name: containerName }),
  )?.init;
  if (containerName === undefined || init == null || !t.isExpression(init))
    return fail("native Router route declaration did not conserve its roster");
  const splices: { start: number; end: number; text: string }[] = [];
  if (components.length > 0) {
    if (componentTableName === undefined) return fail("native Router component table is absent");
    const failure = replaceNativeRouteComponents(
      init,
      components,
      componentTableName,
      nativeRouteFactoryLocals(file),
      (expression) => lazyRouteSlot(file.path, expression),
      (original, replacement) => {
        const text = transformFromAstSync(
          t.file(t.program([t.expressionStatement(replacement)])),
          undefined,
          { babelrc: false, configFile: false, code: true, compact: true, comments: false },
        )?.code?.replace(/;$/u, "");
        if (original.start == null || original.end == null || text == null || text.includes("\n"))
          return fail("native Router component swap has no one-line source");
        splices.push({ start: original.start, end: original.end, text });
      },
    );
    if (failure !== undefined) return fail(failure.message, failure);
  }
  return splicedDeclarationSource(file, node, topLevelIndex, authoredSourceMaps, printed, splices);
}

/**
 * `printed` with each splice's one-line text in place of its range: nfId records and source
 * origins move along their lines.
 */
function splicedDeclarationSource(
  file: NormFile,
  node: NormNode,
  topLevelIndex: number,
  authoredSourceMaps: boolean,
  printed: DeclarationPrintV1,
  splices: { start: number; end: number; text: string }[],
): ReturnType<typeof sourceForDecl> {
  if (splices.length === 0) {
    const origins = authoredSourceMaps
      ? declarationSourceOrigins(file, node, topLevelIndex, printed, "")
      : undefined;
    return {
      source: printed.text,
      ...(origins === undefined ? {} : { origins }),
      nfIdOf: declarationNfIdLookupV1(printed, 0),
      lineOffset: 0,
    };
  }
  splices.sort((left, right) => left.start - right.start);
  let source = "";
  let cursor = 0;
  for (const splice of splices) {
    source += printed.text.slice(cursor, splice.start) + splice.text;
    cursor = splice.end;
  }
  source += printed.text.slice(cursor);
  /** A printed offset's offset in `source`: moved by every swap that ends at or before it. */
  const moved = (offset: number): number =>
    splices.reduce(
      (at, splice) =>
        splice.end <= offset ? at + splice.text.length - (splice.end - splice.start) : at,
      offset,
    );
  const lineStarts = (text: string): number[] => {
    const starts = [0];
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1))
      starts.push(index + 1);
    return starts;
  };
  const printedLines = lineStarts(printed.text);
  const sourceLines = lineStarts(source);
  // Records are 1-based lines and columns; a swap is one line, so a record keeps its line.
  const records = printed.nfIdRecords.map((record) =>
    Object.freeze({
      ...record,
      startColumn:
        moved(printedLines[record.startLine - 1]! + record.startColumn - 1) -
        sourceLines[record.startLine - 1]! +
        1,
    }),
  );
  const origins = authoredSourceMaps
    ? declarationSourceOrigins(
        file,
        node,
        topLevelIndex,
        {
          text: source,
          occurrenceSpans: printed.occurrenceSpans.map((span) => ({
            ...span,
            startOffset: moved(span.startOffset),
            endOffset: moved(span.endOffset),
          })),
        },
        "",
      )
    : undefined;
  return {
    source,
    ...(origins === undefined ? {} : { origins }),
    nfIdOf: nfIdLookupOfTable(records),
    lineOffset: 0,
  };
}

function generatedSourceDeclaration(
  declaration: EmitRevisionInput["declarations"][number],
): EmitRevisionInput["declarations"][number] {
  GENERATED_CLIENT_DECLARATIONS.add(declaration);
  return declaration;
}

function generatedRootInitializer(
  entry: SlotId,
  generated: SlotId,
  routeId: string,
): EmitRevisionInput["declarations"][number] {
  const source = [
    'import { browserHistory as _$nativeBrowserHistory, createBeforeLeave as _$nativeCreateBeforeLeave, createRouter as _$createNativeRouter, defineRoutes as _$defineNativeRoutes, useLocation as _$nativeUseLocation, useRouteMatches as _$nativeUseRouteMatches } from "@solidjs/router";',
    'import { createMemo as _$nativeCreateMemo, onCleanup as _$nativeOnCleanup } from "solid-js";',
    "export default (client) => {",
    `  const { _$define, _$ref, ${NATIVE_ROUTER_NOT_FOUND} } = client;`,
    `  const _$nativeRoutes = _$defineNativeRoutes([{ path: ${JSON.stringify(NATIVE_GENERATED_ROOT_PATH_V1)}, component: _$ref(${JSON.stringify(entry)}), info: { ${JSON.stringify(NATIVE_ROUTE_ID_INFO_KEY)}: ${JSON.stringify(routeId)} } }]);`,
    nativeRouterCreationSource(
      {
        router: "_$nativeRouter",
        createRouter: "_$createNativeRouter",
        browserHistory: "_$nativeBrowserHistory",
        createBeforeLeave: "_$nativeCreateBeforeLeave",
        intentPreload: undefined,
        onCleanup: "_$nativeOnCleanup",
      },
      {
        useRouteMatches: "_$nativeUseRouteMatches",
        useLocation: "_$nativeUseLocation",
        createMemo: "_$nativeCreateMemo",
      },
      "_$nativeRoutes",
    ),
    `  _$define(${JSON.stringify(generated)}, _$nativeRouter);`,
    "};",
  ].join("\n");
  return generatedSourceDeclaration(
    Object.freeze({
      def: generated,
      source,
      nfIdOf: NO_NF_IDS,
      authoredSites: Object.freeze([]),
      placement: "initializer" as const,
    }),
  );
}

/** The installed `karst` subpath the generated Helm root imports; never author-importable. */
export const HELM_ROOT_SPECIFIER = "karst/helm";
const HELM_ROOT_NAME = HELM_ROOT_SLOT_NAME;

/**
 * The outermost generated root: `createHelmRoot` wraps the routed
 * entry — the generated Router root, or the authored entry (which renders an authored Router).
 */
function helmRootInitializer(
  inner: SlotId,
  generated: SlotId,
): EmitRevisionInput["declarations"][number] {
  const source = [
    `import { createHelmRoot as _$createHelmRoot } from ${JSON.stringify(HELM_ROOT_SPECIFIER)};`,
    "export default (client) => {",
    "  const { _$define, _$ref } = client;",
    // The runtime's fault port and the library's client-only primitive are register parameters
    // of the merged module (emit-revision-core).
    `  _$define(${JSON.stringify(generated)}, _$createHelmRoot(_$ref(${JSON.stringify(inner)}), ${GENERATED_ROOT_FAULT_PORT}, ${GENERATED_ROOT_CLIENT_ONLY}));`,
    "};",
  ].join("\n");
  return generatedSourceDeclaration(
    Object.freeze({
      def: generated,
      source,
      nfIdOf: NO_NF_IDS,
      authoredSites: Object.freeze([]),
      placement: "initializer" as const,
    }),
  );
}

/**
 * Admit the generated roots in their only order: `HelmRoot(RouterRoot(App))` with a
 * generated Router root, `HelmRoot(App)` otherwise. Helm root must wrap exactly the
 * routed entry, follow a generated Router root it wraps, and occupy no authored or generated slot.
 */
function admitGeneratedRootOrder(
  input: Readonly<{
    declarations: EmitRevisionInput["declarations"];
    routerRootSlot: SlotId;
    helmRootSlot: SlotId;
    routedEntry: SlotId;
    entryCarrier: SlotId;
  }>,
): EmitRevisionInput["declarations"] {
  const refuse = (detail: string): never => {
    throw new ClientCompileError(
      input.helmRootSlot,
      "transform",
      `generated Helm root refused: ${detail}`,
    );
  };
  const helm = input.declarations.findIndex((row) => row.def === input.helmRootSlot);
  if (
    helm !== input.declarations.length - 1 ||
    input.declarations.filter((row) => row.def === input.helmRootSlot).length !== 1
  ) {
    refuse("Helm root is not the single outermost declaration");
  }
  const router = input.declarations.findIndex((row) => row.def === input.routerRootSlot);
  if (input.routedEntry === input.routerRootSlot) {
    if (router < 0 || router > helm)
      refuse("the generated Router root does not precede its wrapper");
  } else if (router >= 0) {
    refuse("a generated Router root exists but is not the wrapped entry");
  }
  if (input.routedEntry === input.helmRootSlot || input.entryCarrier === input.helmRootSlot) {
    refuse("Helm root wraps itself");
  }
  return input.declarations;
}

function paramListNames(paramList: NormNode | undefined): readonly string[] {
  if (paramList?.kind !== "ParamList") return [];
  const names: string[] = [];
  for (const param of ParamList.params(paramList)) {
    if (Param.is(param)) names.push(Param.name(param));
    else if (PatternParam.is(param)) names.push(...bindingNames(PatternParam.pattern(param)));
  }
  return names;
}

function duplicateParamBodyName(fn: NormNode): string | undefined {
  if (!FuncDecl.is(fn) && !Arrow.is(fn)) return undefined;
  const params = new Set(paramListNames(FunctionLike.params(fn)));
  const body = FunctionLike.body(fn);
  if (body?.kind !== "Block") return undefined;
  for (const stmt of Block.statements(body)) {
    for (const name of declarationLocalNames(stmt)) {
      if (params.has(name)) return name;
    }
  }
  return undefined;
}

function firstDuplicateHoistedName(statements: readonly NormNode[]): string | undefined {
  const seen = new Set<string>();
  for (const stmt of statements) {
    if (Object.prototype.hasOwnProperty.call(HOIST_EXCLUSIONS, stmt.kind)) continue;
    for (const name of declarationLocalNames(stmt)) {
      if (seen.has(name)) return name;
      seen.add(name);
    }
  }
  return undefined;
}

// Runtime-analysis walker: duplicate runtime bindings.
function firstDuplicateBinding(node: NormNode): string | undefined {
  if (InlineServerFunction.is(node)) return undefined;
  const here = duplicateParamBodyName(node);
  if (here !== undefined) return here;
  if (Block.is(node) || Module.is(node)) {
    const dup = firstDuplicateHoistedName(
      Block.is(node) ? Block.statements(node) : Module.statements(node),
    );
    if (dup !== undefined) return dup;
  }
  if (ComponentDecl.is(node)) {
    const dup = firstDuplicateHoistedName(Block.statements(ComponentDecl.body(node)));
    if (dup !== undefined) return dup;
  }
  if (Try.is(node)) {
    const catchBinder = Try.catchBinding(node);
    const catchBlock = Try.catchBlock(node);
    if (catchBinder !== undefined && catchBlock !== undefined) {
      const binderNames = new Set(bindingNames(catchBinder));
      for (const stmt of Block.statements(catchBlock)) {
        for (const name of declarationLocalNames(stmt)) {
          if (binderNames.has(name)) return name;
        }
      }
    }
  }
  let found: string | undefined;
  someRuntimeChild(node, (child) => (found = firstDuplicateBinding(child)) !== undefined);
  return found;
}

/** Module-scope reads a file-routes Router initializer adds: each page's `route` configuration. */
const FILE_ROUTE_CONFIG_READS = new WeakMap<
  EmitRevisionInput["declarations"][number],
  readonly ModuleScopeRead[]
>();

/** One declaration `clientModulePlanV1` plans, before its stubs are attached to its row. */
interface PlannedDecl {
  readonly node: NormNode;
  readonly topLevelIndex: number;
  readonly disposition: "entry" | "scope" | "initializer";
  readonly name: string | undefined;
  readonly names: readonly string[];
  /** A generated operation or action stub; uses bind it by its callable key. */
  readonly admittedStub?: AdmittedServerOperationStub;
  /** Stable empty carrier for a server declaration; consumers own executable stub use. */
  readonly serverStubDeclaration?: true;
  /** Directive functions of this statement that bind their plain operation stub, by path from it. */
  readonly inlineServerSources?: readonly Readonly<{
    path: readonly number[];
    stub: AdmittedServerOperationStub;
  }>[];
  /**
   * The managed Router actions this statement declares, each with its own stub. `at` is the
   * declaration's path from the statement (empty when the statement is the action) and `source`
   * its source argument's.
   */
  readonly managedActionSources?: readonly Readonly<{
    at: readonly number[];
    source: readonly number[];
    stub: AdmittedServerOperationStub;
  }>[];
  readonly nativeQueryStub?: NativeRouterQueryStub;
  /** The managed query this statement declares at module level: its stub replaces its source. */
  readonly managedQueryStub?: NativeRouterQueryStub;
  /** The component-scoped queries this statement declares: each source's path from it and its stub. */
  readonly nestedQuerySources?: readonly Readonly<{
    source: readonly number[];
    stub: NativeRouterQueryStub;
  }>[];
}

const CLIENT_PROJECTED_DECLARATION = new WeakMap<
  EmitRevisionInput["declarations"][number],
  NormNode
>();
/** The import-target spelling each projected declaration printed with. */
const CLIENT_PROJECTED_SPECIFIERS = new WeakMap<
  EmitRevisionInput["declarations"][number],
  PrintImportSpecifiersV1
>();
/** The module NF of each projected declaration: attachment binding facts resolve imports there. */
const CLIENT_DECLARATION_MODULE = new WeakMap<
  EmitRevisionInput["declarations"][number],
  NormNode
>();

/**
 * The attachment hosts of one ESM declaration with the bindings at the top of each host body
 * (`attachmentDeclarationFactsV1` over the node the declaration prints), or undefined for a
 * generated declaration, which prints no authored NF.
 */
export function clientAttachmentHostBindingsV1(
  declaration: EmitRevisionInput["declarations"][number],
): readonly AttachmentHostBindingsV1[] | undefined {
  const node = CLIENT_PROJECTED_DECLARATION.get(declaration);
  const module = CLIENT_DECLARATION_MODULE.get(declaration);
  if (node === undefined || module === undefined) return undefined;
  return attachmentDeclarationFactsV1(node, module, {
    statements: declaration.authoredStatements ?? [],
    elements: declaration.authoredSites ?? [],
  }).hosts();
}

const CLIENT_PROJECTED_SCOPE_DECLARATIONS = new WeakMap<
  EmitRevisionInput["declarations"][number],
  readonly NormNode[]
>();

const preferredScopeName = moduleScopeBindingName;

/**
 * Every binder the file already owns (module, wrap, ForOf / Try / Block /
 * params). Allocation must treat these as taken so a successor cannot land
 * on a nested binder the remapper will not rewrite.
 */
// Runtime-analysis walker (the visitor below): binders are runtime facts.
function bindersInFile(file: NormFile): ReadonlySet<string> {
  return moduleFactOfFileV1(MODULE_BINDERS, FACT_COUNTERS.binders, file, () => {
    const names = new Set<string>();
    if (file.nf.kind === "Module") collectBindersV1(file.nf, names);
    for (const binding of file.imports) names.add(binding.local);
    return names;
  });
}

function collectBindersV1(node: NormNode, names: Set<string>): void {
  if (node.kind === "Module" || node.kind === "Try" || opensScope(node)) {
    for (const name of collectScopeBindings(node)) names.add(name);
  }
  forEachRuntimeChild(node, (child) => collectBindersV1(child, names));
}

/**
 * Admit each module-scope / wrap-moved name of one module. Each takes its deterministic spelling
 * (`preferredScopeName`), which names its file and itself.
 *
 * `collectDeclarations` emits one chunk per NF child, so a `const foo` and
 * the component that reads it are separate programs. A later per-chunk
 * rename (merge `applyRenames`) rewrites only the declaring chunk and
 * leaves the component reading the old spelling — which is now a different
 * file's constant. Remaps (`fileRemaps` / `wrapRemaps`) are applied to
 * every identifier in every chunk of the file, and to importers. Choosing
 * the unique spelling here, before the split, means every reference that
 * those maps will rewrite already carries the allocated name. That scope
 * cannot be smaller than the reference set: there is no use of the binding
 * outside those maps.
 *
 * A spelling the file already binds is refused (KST_RESERVED_BINDING_NAME): the remap would rebind it silently.
 * Two names never share a spelling: the name is its prefix and the tag after it has a fixed
 * length. Two files' spellings name their files, so no check spans modules.
 */
function allocateEmittedScopeNames(file: NormFile, planned: readonly PlannedDecl[]): void {
  const bounds = new Set<string>();
  for (const item of planned) {
    if (item.disposition !== "scope" && item.disposition !== "entry") continue;
    for (const bound of item.names) bounds.add(bound);
  }
  const fileBinders = bindersInFile(file);
  for (const bound of [...bounds].sort()) {
    const chosen = preferredScopeName(file.path, bound);
    if (fileBinders.has(chosen))
      throw new ClientReservedBindingError(`${file.path}#${bound}` as SlotId, chosen);
  }
}

function isOperationReference(reference: AdmittedServerReferenceRecord): boolean {
  return reference.transport === "operation";
}

declare const verifiedServerReferencesBrand: unique symbol;
type VerifiedServerReferences = AdmittedServerReferences & {
  readonly [verifiedServerReferencesBrand]: true;
};

function ownClosedRecordValues(
  value: unknown,
  expected: readonly string[],
): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || isProxy(value)) return null;
  let prototype: object | null;
  let ownKeys: readonly PropertyKey[];
  try {
    if (Array.isArray(value)) return null;
    prototype = Object.getPrototypeOf(value);
    ownKeys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (ownKeys.length !== expected.length || ownKeys.some((key) => typeof key !== "string")) {
    return null;
  }
  const wanted = new Set(expected);
  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys as string[]) {
    if (!wanted.has(key)) return null;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function ownArrayValues(value: unknown): readonly unknown[] | null {
  if (value === null || typeof value !== "object" || isProxy(value)) return null;
  const descriptors = new Map<PropertyKey, PropertyDescriptor>();
  let ownKeys: readonly PropertyKey[];
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
    ownKeys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  for (const key of ownKeys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined) return null;
    descriptors.set(key, descriptor);
  }
  const length = descriptors.get("length");
  if (
    length === undefined ||
    length.enumerable ||
    !("value" in length) ||
    !Number.isSafeInteger(length.value) ||
    length.value < 0
  )
    return null;
  const out: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const descriptor = descriptors.get(String(index));
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    out.push(descriptor.value);
  }
  const allowed = new Set(["length", ...out.map((_, index) => String(index))]);
  if ([...descriptors.keys()].some((key) => typeof key !== "string" || !allowed.has(key))) {
    return null;
  }
  return out;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function projectionRefusal(projectId: string, detail: string): never {
  throw new ClientCompileError(
    `${projectId}#native-server-references` as SlotId,
    "transform",
    `admitted native server-reference projection refused: ${detail}`,
  );
}

function canonicalServerCallableIdentity(
  modulePath: string,
  declaration: NormNode,
): string | undefined {
  const names = declarationLocalNames(declaration);
  if (names.length !== 1) return undefined;
  // `path#name` for every declaration, exported or private.
  return `${modulePath}#${names[0]!}`;
}

function exportNamesDeclaration(declaration: NormNode, exportName: string): boolean {
  // An admitted server reference always carries the defining module's local binding, including for a
  // private function reached from an inline use: the name is one this exact
  // declaration binds, or its `default` export.
  return (
    declarationLocalNames(declaration).includes(exportName) ||
    (declaration.defaultExport === true && exportName === "default")
  );
}

/** The sole service-to-client admission boundary for server-reference authority. */
function admitServerReferences(
  project: NormProject,
  projectId: string,
  value: AdmittedServerReferences,
  managedActions?: AdmittedNativeRouterActionProjection,
): VerifiedServerReferences {
  const projection = ownClosedRecordValues(value, [
    "pins",
    "references",
    "bindings",
    "occurrences",
  ]);
  if (projection === null) {
    return projectionRefusal(projectId, "projection shape is not closed");
  }
  const pins = ownClosedRecordValues(projection["pins"], ["programId", "activationId"]);
  const rawReferences = ownArrayValues(projection["references"]);
  const rawBindings = ownArrayValues(projection["bindings"]);
  if (
    pins === null ||
    !nonEmpty(pins["programId"]) ||
    !nonEmpty(pins["activationId"]) ||
    rawReferences === null ||
    rawBindings === null
  ) {
    return projectionRefusal(projectId, "projection pins or collections are malformed");
  }
  const files = new Map(project.files.map((file) => [file.path, file] as const));
  const inlineActionByReference = new Map(
    (managedActions?.roots ?? [])
      .filter((root) => root.sourceKind === "inline")
      .map((root) => [root.serverReferenceId, root] as const),
  );
  const references: AdmittedServerReferenceRecord[] = [];
  const byId = new Map<string, AdmittedServerReferenceRecord>();
  const inlineSiteByReferenceId = new Map<
    string,
    ReturnType<typeof inlineServerFunctionSitesOf>[number]
  >();
  const callableIds = new Set<string>();
  const declarations = new Set<string>();
  for (const value of rawReferences) {
    const raw = ownClosedRecordValues(value, [
      "serverReferenceId",
      "transport",
      "callableId",
      "declarationId",
      "callableVersion",
      "modulePath",
      "exportName",
    ]);
    if (raw === null) return projectionRefusal(projectId, "reference row shape is not closed");
    if (
      (raw.transport !== "operation" && raw.transport !== "query") ||
      !nonEmpty(raw.serverReferenceId) ||
      !nonEmpty(raw.callableId) ||
      !nonEmpty(raw.declarationId) ||
      !nonEmpty(raw.callableVersion) ||
      !nonEmpty(raw.modulePath) ||
      !nonEmpty(raw.exportName)
    )
      return projectionRefusal(
        projectId,
        "reference row is malformed or has an unsupported transport",
      );
    const expectedId = nativeServerReferenceIdOf({
      callableId: raw.callableId,
      callableVersion: raw.callableVersion,
      transport: raw.transport,
      activationId: pins["activationId"],
    });
    if (raw.serverReferenceId !== expectedId) {
      return projectionRefusal(
        projectId,
        "reference identity disagrees with its callable and pins",
      );
    }
    const file = files.get(raw.modulePath);
    const inlineAction = inlineActionByReference.get(raw.serverReferenceId as string);
    const directiveSite =
      file === undefined
        ? undefined
        : inlineServerFunctionSitesOf(file.nf, file.path).find(
            (site) =>
              site.declarationId === raw.declarationId &&
              nativeDirectiveFunctionId(site.subject) === raw.callableId &&
              raw.exportName === nativeDirectiveBindingName(raw.callableId as string),
          );
    const declaration =
      (file === undefined ? [] : moduleStatements(file.nf)).find(
        (node) =>
          node.id === raw.declarationId &&
          // InlineServerFunction cannot reach here (module statements are declarations).
          (node.kind === "InlineServerCallableDecl" ||
            isServerTierFunction(node) ||
            isServerModuleExport(node)) &&
          (retainedServerCallableParts(node) !== null ||
            compiledServerCallableParts(node) !== null),
      ) ??
      (inlineAction === undefined && directiveSite === undefined
        ? undefined
        : directiveSite === undefined
          ? inlineServerFunctionSitesOf(file!.nf, file!.path)
              .filter(
                (site) =>
                  site.subject.slot === INLINE_SERVER_FUNCTION_SLOT &&
                  site.subject.ownerName === inlineAction!.exportName &&
                  site.declarationId === inlineAction!.sourceDeclarationId,
              )
              .map((site) => nodeAtPath(file!.nf, site.nodePath))[0]
          : nodeAtPath(file!.nf, directiveSite.nodePath));
    if (declaration === undefined) {
      return projectionRefusal(projectId, "reference declaration has no exact NF correspondence");
    }
    const canonicalCallableId =
      inlineAction === undefined && directiveSite === undefined
        ? canonicalServerCallableIdentity(raw.modulePath as string, declaration)
        : raw.callableId;
    if (canonicalCallableId === undefined || raw.callableId !== canonicalCallableId) {
      return projectionRefusal(
        projectId,
        "reference callable identity disagrees with its declaration",
      );
    }
    if (
      inlineAction === undefined && directiveSite === undefined
        ? !exportNamesDeclaration(declaration, raw.exportName as string)
        : directiveSite !== undefined
          ? raw.modulePath !== directiveSite.subject.modulePath ||
            raw.exportName !== nativeDirectiveBindingName(raw.callableId as string) ||
            raw.declarationId !== directiveSite.declarationId
          : raw.modulePath !== inlineAction!.modulePath ||
            raw.exportName !== inlineAction!.inlineReferenceExportName ||
            raw.declarationId !== inlineAction!.sourceDeclarationId
    ) {
      return projectionRefusal(projectId, "reference export name is not owned by its declaration");
    }
    const declarationKey =
      directiveSite === undefined
        ? `${raw.modulePath}\0${raw.declarationId}`
        : `${raw.modulePath}\0${raw.declarationId}\0${raw.callableId}`;
    if (
      byId.has(raw.serverReferenceId) ||
      callableIds.has(raw.callableId) ||
      declarations.has(declarationKey)
    )
      return projectionRefusal(projectId, "reference identity is duplicated");
    const owned = Object.freeze({
      serverReferenceId: raw.serverReferenceId,
      transport: raw.transport,
      callableId: raw.callableId,
      declarationId: raw.declarationId,
      callableVersion: raw.callableVersion,
      modulePath: raw.modulePath,
      exportName: raw.exportName,
    });
    byId.set(owned.serverReferenceId, owned);
    if (directiveSite !== undefined)
      inlineSiteByReferenceId.set(owned.serverReferenceId, directiveSite);
    callableIds.add(owned.callableId);
    declarations.add(declarationKey);
    references.push(owned);
  }
  const bindings: AdmittedServerReferences["bindings"][number][] = [];
  const bindingKeys = new Set<string>();
  const boundIds = new Set<string>();
  for (const value of rawBindings) {
    const raw = ownClosedRecordValues(value, ["modulePath", "exportName", "serverReferenceId"]);
    if (raw === null) {
      return projectionRefusal(projectId, "binding row shape is not closed");
    }
    if (
      !nonEmpty(raw.modulePath) ||
      !nonEmpty(raw.exportName) ||
      !nonEmpty(raw.serverReferenceId)
    ) {
      return projectionRefusal(projectId, "binding row is malformed");
    }
    const file = files.get(raw.modulePath);
    const reference = byId.get(raw.serverReferenceId);
    if (file === undefined || reference === undefined) {
      return projectionRefusal(
        projectId,
        "binding does not correspond to this project/reference roster",
      );
    }
    const exportName = raw.exportName as string;
    const inlineAction = inlineActionByReference.get(raw.serverReferenceId as string);
    const directiveSite = inlineSiteByReferenceId.get(raw.serverReferenceId as string);
    const namedDeclaration = moduleStatements(file.nf).find(
      (node) =>
        declarationLocalNames(node).includes(exportName) ||
        (exportName === "default" && node.defaultExport === true),
    );
    if (namedDeclaration !== undefined) {
      if (
        raw.modulePath !== reference.modulePath ||
        namedDeclaration.id !== reference.declarationId
      ) {
        return projectionRefusal(projectId, "binding resolves to a different project declaration");
      }
    } else if (inlineAction !== undefined) {
      if (
        raw.modulePath !== reference.modulePath ||
        exportName !== inlineAction.inlineReferenceExportName
      )
        return projectionRefusal(
          projectId,
          "inline binding disagrees with its generated emission plan",
        );
    } else if (directiveSite !== undefined) {
      if (
        raw.modulePath !== directiveSite.subject.modulePath ||
        exportName !== reference.exportName
      )
        return projectionRefusal(projectId, "directive binding disagrees with its authored site");
    } else {
      const referenceFile = files.get(reference.modulePath);
      const referenceDeclaration = (
        referenceFile === undefined ? [] : moduleStatements(referenceFile.nf)
      ).find((node) => node.id === reference.declarationId);
      if (
        raw.modulePath !== reference.modulePath ||
        referenceFile === undefined ||
        referenceDeclaration === undefined ||
        !exportNamesDeclaration(referenceDeclaration, exportName)
      ) {
        return projectionRefusal(projectId, "binding has no exact project export authority");
      }
    }
    const key = `${raw.modulePath}\0${exportName}`;
    if (bindingKeys.has(key)) return projectionRefusal(projectId, "binding key is duplicated");
    bindingKeys.add(key);
    boundIds.add(raw.serverReferenceId);
    bindings.push(
      Object.freeze({
        modulePath: raw.modulePath,
        exportName,
        serverReferenceId: raw.serverReferenceId,
      }),
    );
  }
  const rawOccurrences = ownArrayValues(projection["occurrences"]);
  if (rawOccurrences === null) {
    return projectionRefusal(projectId, "occurrence roster is not an ordinary closed array");
  }
  if (rawOccurrences.length !== references.length) {
    return projectionRefusal(projectId, "occurrence roster is incomplete or has extras");
  }
  const occurrences: AdmittedServerReferenceOccurrence[] = [];
  const occurrencesById = new Map<string, AdmittedServerReferenceOccurrence>();
  for (const value of rawOccurrences) {
    const raw = ownClosedRecordValues(value, [
      "declarationId",
      "ownerId",
      "occurrence",
      "callableId",
      "operationVersion",
    ]);
    if (raw === null) return projectionRefusal(projectId, "occurrence row shape is not closed");
    if (!nonEmpty(raw.ownerId) || occurrencesById.has(raw.ownerId)) {
      return projectionRefusal(projectId, "occurrence owner is empty or duplicated");
    }
    const owned = Object.freeze({
      declarationId: raw.declarationId as string,
      ownerId: raw.ownerId as string,
      occurrence: raw.occurrence as string,
      callableId: raw.callableId as string,
      operationVersion: raw.operationVersion as string,
    });
    occurrencesById.set(owned.ownerId, owned);
    occurrences.push(owned);
  }
  for (const reference of references) {
    if (
      !boundIds.has(reference.serverReferenceId) ||
      !bindingKeys.has(`${reference.modulePath}\0${reference.exportName}`)
    ) {
      return projectionRefusal(projectId, "reference has no exact canonical source binding");
    }
    const raw = occurrencesById.get(reference.serverReferenceId);
    if (raw === undefined) return projectionRefusal(projectId, "reference has no occurrence");
    if (
      raw.declarationId !== reference.declarationId ||
      raw.ownerId !== reference.serverReferenceId ||
      raw.occurrence !== reference.declarationId ||
      raw.callableId !== reference.callableId ||
      raw.operationVersion !== reference.callableVersion
    )
      return projectionRefusal(
        projectId,
        "occurrence does not exactly correspond to its reference",
      );
  }
  references.sort((left, right) =>
    left.callableId < right.callableId ? -1 : left.callableId > right.callableId ? 1 : 0,
  );
  bindings.sort((left, right) => {
    const a = `${left.modulePath}\0${left.exportName}`;
    const b = `${right.modulePath}\0${right.exportName}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  occurrences.sort((left, right) =>
    left.ownerId < right.ownerId ? -1 : left.ownerId > right.ownerId ? 1 : 0,
  );
  return Object.freeze({
    pins: Object.freeze({ programId: pins.programId, activationId: pins.activationId }),
    references: Object.freeze(references),
    bindings: Object.freeze(bindings),
    occurrences: Object.freeze(occurrences),
  }) as VerifiedServerReferences;
}

function freezeAdmittedStub(
  callableKey: string,
  emittedName: string,
  managedActionBinding?: Readonly<{ actionProjectionId: string; declarationSiteId: string }>,
): AdmittedServerOperationStub {
  return Object.freeze({
    callableKey,
    emittedName,
    binding: Object.freeze(
      managedActionBinding === undefined
        ? { callableKey }
        : { ...managedActionBinding, callableKey },
    ),
  });
}

/**
 * Operation stubs in source-key order: callable key, then action projection id (a plain stub
 * first). The order never depends on a per-release value.
 */
export function compareAdmittedServerOperationStubs(
  left: AdmittedServerOperationStub,
  right: AdmittedServerOperationStub,
): number {
  const actionOf = (stub: AdmittedServerOperationStub): string =>
    "actionProjectionId" in stub.binding ? stub.binding.actionProjectionId : "";
  return (
    canonicalBytewiseCompare(left.callableKey, right.callableKey) ||
    canonicalBytewiseCompare(actionOf(left), actionOf(right))
  );
}

/**
 * Resolve operation uses against the complete, authored module before any
 * emitted-name allocation. A matching identifier selects authority only when
 * its lexical binder is the module-root operation declaration/import. Nested
 * parameters and declarations with the same spelling are different bindings.
 */
function operationCallableKeysByDeclaration(
  file: NormFile,
  operationRoots: ReadonlyMap<string, string>,
): readonly ReadonlySet<string>[] {
  if (file.nf.kind !== "Module") return [];
  if (operationRoots.size === 0) return moduleStatements(file.nf).map(() => new Set<string>());
  return moduleRootReferencesV1(file).map((names) => {
    const uses = new Set<string>();
    for (const name of names) {
      const callableKey = operationRoots.get(name);
      if (callableKey !== undefined) uses.add(callableKey);
    }
    return uses;
  });
}

type AuthoredSitesByDeclaration = ReadonlyMap<
  SlotId,
  NonNullable<EmitRevisionInput["declarations"][number]["authoredSites"]>
>;
type AuthoredStatementsByDeclaration = ReadonlyMap<
  SlotId,
  NonNullable<EmitRevisionInput["declarations"][number]["authoredStatements"]>
>;
/** Projections of canonical roster rows: deeply frozen, and shared by every validated copy. */
const SITES_BY_DECLARATION = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  AuthoredSitesByDeclaration
>();
const STATEMENTS_BY_DECLARATION = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  AuthoredStatementsByDeclaration
>();

function byCanonicalRows<T>(
  table: WeakMap<readonly AuthoredSiteRosterRow[], T>,
  roster: AuthoredSiteRoster,
  derive: (roster: AuthoredSiteRoster) => T,
): T {
  if (!isCanonicalAuthoredSiteRosterV1(roster)) return derive(roster);
  let value = table.get(roster.rows);
  if (value === undefined) table.set(roster.rows, (value = derive(roster)));
  return value;
}

/** Element sites each declaration slot owns. Callers share the result and must not change it. */
export function clientAuthoredSitesByDeclarationV1(
  roster: AuthoredSiteRoster | undefined,
): AuthoredSitesByDeclaration {
  if (roster === undefined) return new Map();
  return byCanonicalRows(SITES_BY_DECLARATION, roster, authoredSitesByDeclaration);
}

function authoredSitesByDeclaration(roster: AuthoredSiteRoster): AuthoredSitesByDeclaration {
  const rowByRef = authoredSiteRosterRowsByRefV1(roster);
  const slotOf = (declaration: AuthoredDeclarationRef): SlotId =>
    `${declaration.modulePath}#${
      declaration.scope === "module" ? declaration.localName : declaration.componentName
    }` as SlotId;
  const result = new Map<
    SlotId,
    Array<NonNullable<EmitRevisionInput["declarations"][number]["authoredSites"]>[number]>
  >();

  for (const row of roster.rows) {
    if (row.kind !== "element") continue;
    let ownerSlots: readonly SlotId[] =
      row.ref.container.kind === "declaration" ? [slotOf(row.ref.container.declaration)] : [];
    let parent = row.sourceParent;
    let outermost: AuthoredSiteRosterRow | undefined;
    const visited = new Set<string>();
    while (ownerSlots.length === 0 && parent !== null) {
      const key = authoredSiteRefKey(parent);
      if (visited.has(key)) break;
      visited.add(key);
      const parentRow = rowByRef.get(key);
      if (parentRow === undefined) break;
      if (parentRow.kind === "declaration") {
        // `const [a, b] = …` is the declaration named by its first binding; the row does not
        // keep source order, so every binding's slot lists the sites.
        const slots = [...new Set(parentRow.declarations.map(slotOf))];
        if (slots.length > 0) ownerSlots = slots;
      }
      outermost = parentRow;
      parent = parentRow.sourceParent;
    }
    // A module statement that binds no name (`register(() => <X />)`) is the declaration
    // `path#Kind:id` (`collectDeclarations`).
    if (
      ownerSlots.length === 0 &&
      row.ref.container.kind === "module" &&
      outermost !== undefined &&
      outermost.sourceParent === null &&
      (outermost.kind === "declaration" || outermost.kind === "statement")
    ) {
      ownerSlots = [
        `${row.ref.container.modulePath}#${outermost.nfKind}:${outermost.contentId}` as SlotId,
      ];
    }
    for (const slot of ownerSlots) {
      const sites = result.get(slot) ?? [];
      sites.push(
        Object.freeze({
          ref: row.ref,
          contentId: row.contentId,
          head: row.head,
        }),
      );
      result.set(slot, sites);
    }
  }
  return new Map([...result].map(([slot, sites]) => [slot, Object.freeze(sites)]));
}

/**
 * Statement-level rows (`declaration` and `statement`) each declaration slot
 * owns, in the verified roster's own order. This is the element roster's
 * sibling: the transform resolves a `createSignal` call to the nearest of
 * these rows, so a signal origin reports a canonical ref instead of a
 * binder name or a creation ordinal.
 */
export function clientAuthoredStatementsByDeclarationV1(
  roster: AuthoredSiteRoster | undefined,
): AuthoredStatementsByDeclaration {
  if (roster === undefined) return new Map();
  return byCanonicalRows(STATEMENTS_BY_DECLARATION, roster, authoredStatementsByDeclaration);
}

function authoredStatementsByDeclaration(
  roster: AuthoredSiteRoster,
): AuthoredStatementsByDeclaration {
  const slotOf = (declaration: AuthoredDeclarationRef): SlotId =>
    `${declaration.modulePath}#${
      declaration.scope === "module" ? declaration.localName : declaration.componentName
    }` as SlotId;
  const result = new Map<
    SlotId,
    Array<NonNullable<EmitRevisionInput["declarations"][number]["authoredStatements"]>[number]>
  >();
  const add = (
    slot: SlotId,
    row: Extract<AuthoredSiteRosterRow, { readonly kind: "declaration" | "statement" }>,
  ): void => {
    const rows = result.get(slot) ?? [];
    rows.push(
      Object.freeze({
        ref: row.ref,
        contentId: row.contentId,
        kind: row.kind,
      }),
    );
    result.set(slot, rows);
  };

  for (const row of roster.rows) {
    if (row.kind !== "declaration" && row.kind !== "statement") continue;
    const owners = new Set<SlotId>();
    if (row.ref.container.kind === "declaration") {
      owners.add(slotOf(row.ref.container.declaration));
    }
    // A declaration's own row lives in its parent container. It is the last
    // enclosing statement-level row a call inside that declaration can reach.
    if (row.kind === "declaration") {
      for (const declaration of row.declarations) owners.add(slotOf(declaration));
    }
    for (const slot of owners) add(slot, row);
  }
  return new Map([...result].map(([slot, rows]) => [slot, Object.freeze(rows)]));
}

/**
 * The top-level names a mixed route file's browser module omits: its HTTP
 * method exports and what only they reach. Undefined for every other module.
 */
function mixedRouteClientOmissionsV1(
  file: NormFile,
  fileRouteModule: boolean,
): ReadonlySet<string> | undefined {
  if (!fileRouteModule) return undefined;
  return fileRouteMixedClientProjectionV1(file.nf)?.omittedDeclarations;
}

/**
 * Every fact `clientModulePlanV1` reads for one module, and nothing else: a module's plan is a
 * function of this record alone. The module enters by its NF and import manifest, every other
 * field by content, and each field is as narrow as the plan reads it: server rows name their
 * callables by callable key, never by a per-release reference id or version, so an edit of a
 * server function's body leaves its callers' records equal. The compiled lane and the interpreted
 * transport build one per module from the complete revision (`clientModulePlanInputsV1`).
 */
export interface ClientModulePlanInputV1 {
  /**
   * The module as the client compiles it, after the file-route projection (the compiled lane also
   * applies the barrel projection, which rewrites only installed imports). Only these three fields:
   * a retained contribution is keyed by them (`contributionKeyOf`).
   */
  readonly file: Pick<NormFile, "path" | "nf" | "imports">;
  /** A file-routes route module: a mixed route file's handlers, and what only they reach, leave the browser module. */
  readonly fileRouteModule: boolean;
  /** The resolution of each project specifier the module imports statically, with the rows of the names it imports. */
  readonly resolvedImports: readonly ClientModuleResolvedImportV1[];
  /**
   * The import target slots whose module moves them into its wrap although their resolved
   * placement is `scope`: a native route component written as a plain function.
   */
  readonly wrapOnlyTargets: readonly SlotId[];
  /**
   * The admitted server callable bound at each export the plan looks up: the module's own and
   * those its static imports name, in export order.
   */
  readonly serverExports: readonly ClientModuleServerExportV1[];
  /** The module's own directive functions' admitted references (`"use server"` in a function body), in callable id order. */
  readonly directiveReferences: readonly ClientModuleDirectiveReferenceV1[];
  /** The module's managed Router action roots. */
  readonly managedActionRoots: readonly ClientModuleActionRootV1[];
  /** The module's native query rows: the Router tree's, or a route-less owner's. */
  readonly queryReferences: readonly ClientModuleQueryReferenceV1[];
  /** The module's module-level census queries: each declaration compiles only as its query stub. */
  readonly censusQueryNames: readonly string[];
  /** The module's census query sources: their declarations never enter the client. */
  readonly censusSourceNames: readonly string[];
  /** The module's native route component slots. */
  readonly routeComponentSlots: readonly SlotId[];
  /** The Router initializer's slot, when the module declares it: the generated initializer replaces it. */
  readonly routerInitializerSlot: SlotId | undefined;
  /** The module's entity statements the admitted server artifact names: they leave the client. */
  readonly entityNames: readonly string[];
}

/** One static project import's resolution: the target module and the imported names' rows. */
export interface ClientModuleResolvedImportV1 {
  readonly routedSpecifier: string;
  readonly targetPath: string;
  readonly exports: readonly ClientResolvedProjectSpecifierV1["exports"][number][];
}

/** The admitted server callable bound at one export. */
export interface ClientModuleServerExportV1 {
  readonly modulePath: string;
  readonly exportName: string;
  readonly callableKey: string;
}

/** One of the module's directive functions: its site's identity and its callable key. */
export interface ClientModuleDirectiveReferenceV1 {
  readonly callableId: string;
  readonly declarationId: string;
  readonly callableKey: string;
}

/** One managed Router action root of the module, joined to its source's callable key. */
export interface ClientModuleActionRootV1 {
  readonly declarationOccurrencePath: string;
  readonly exportName: string;
  readonly sourceKind: "named" | "inline";
  readonly actionProjectionId: string;
  readonly declarationId: string;
  /** Absent when no admitted reference has the root's reference id: the plan refuses. */
  readonly callableKey?: string;
}

/** One native query row of the module, joined to its source's callable key. */
export interface ClientModuleQueryReferenceV1 {
  readonly querySiteId: string;
  readonly queryId: string;
  readonly exportName: string;
  /** A declaration inside a component: its NF path in the module. */
  readonly declarationOccurrencePath?: string;
  readonly routerKey: string;
  readonly contract: NativeRouterQueryReferenceEmissionInput["contract"];
  /** Absent when no query reference has the row's source reference id: the plan refuses. */
  readonly sourceCallableKey?: string;
}

/** One planned declaration of a module: its slot, placement and transport stubs. */
export interface ClientModulePlannedDeclarationV1 {
  readonly def: SlotId;
  readonly ownerAuthoredSlot: SlotId;
  readonly placement: "entry" | "scope" | "initializer";
  readonly admittedServerStub?: AdmittedServerOperationStub;
  /** A server declaration's empty carrier. */
  readonly admittedServerDeclarationCarrier?: true;
  readonly admittedServerUses?: readonly AdmittedServerOperationStub[];
  readonly nativeRouterQueryStub?: NativeRouterQueryStub;
  readonly nativeRouterQueryUses?: readonly NativeRouterQueryStub[];
  /** The statement the declaration projects, or the directive function a plain stub replaces. */
  readonly node: NormNode;
  readonly topLevelIndex: number;
  /** A module-level managed query's own stub: its client projection names it in place of its source. */
  readonly managedQueryStub?: NativeRouterQueryStub;
  /** Each server source the client projection replaces with its stub's name, by path from `node`. */
  readonly serverSources: readonly Readonly<{ path: readonly number[]; emittedName: string }>[];
}

/** A module-scope record name: an authored binding, its emitted spelling, and whether it is live. */
export interface ClientModuleRecordNameV1 {
  readonly authored: string;
  readonly emitted: string;
  /** Bound by a module `let` or `var`: read through the record's accessors. */
  readonly live: boolean;
}

/** One module's client plan (`clientModulePlanV1`). */
export interface ClientModulePlanV1 {
  readonly modulePath: string;
  /** In plan order, before the scope declarations are grouped into the module-scope unit. */
  readonly declarations: readonly ClientModulePlannedDeclarationV1[];
  readonly droppedNames: readonly DroppedName[];
  /** The module's entry of `fileRemaps`: module-scope bindings and project imports. */
  readonly fileRemap: ReadonlyMap<string, string>;
  readonly wrapRemap: ReadonlyMap<string, string>;
  readonly componentRefs: ReadonlyMap<string, SlotId>;
  readonly functionRefs: ReadonlyMap<string, SlotId>;
  /** The module scope's own bindings, in record order. */
  readonly scopeBindings: readonly ClientModuleRecordNameV1[];
  /** The module-scope unit's record names: its bindings, then the server exports it retains. */
  readonly recordNames: readonly ClientModuleRecordNameV1[];
  /** The module-scope unit's operation stubs: its declarations' uses, then its server exports'. */
  readonly scopeServerUses: readonly AdmittedServerOperationStub[];
  /** The module-scope unit's query stubs. */
  readonly scopeQueryUses: readonly NativeRouterQueryStub[];
}

const NO_MODULE_REMAP: ReadonlyMap<string, never> = new Map<string, never>();

/**
 * Plan one module's client declarations from its input record alone: each declaration's slot,
 * placement and admitted operation and query stubs, the module's remaps and its module-scope
 * record names. Prints nothing. The compiled lane plans every module through it.
 */
export function clientModulePlanV1(input: ClientModulePlanInputV1): ClientModulePlanV1 {
  const { file } = input;
  const path = file.path;
  if (file.nf.kind !== "Module") {
    return Object.freeze({
      modulePath: path,
      declarations: Object.freeze([]),
      droppedNames: Object.freeze([]),
      fileRemap: NO_MODULE_REMAP,
      wrapRemap: NO_MODULE_REMAP,
      componentRefs: NO_MODULE_REMAP,
      functionRefs: NO_MODULE_REMAP,
      scopeBindings: Object.freeze([]),
      recordNames: Object.freeze([]),
      scopeServerUses: Object.freeze([]),
      scopeQueryUses: Object.freeze([]),
    });
  }
  const statements = moduleStatements(file.nf);
  const planned: PlannedDecl[] = [];
  const dropped: DroppedName[] = [];
  // The callable key bound at each export the plan looks up.
  const admittedByExport = new Map(
    input.serverExports.map(
      (row) => [`${row.modulePath}#${row.exportName}`, row.callableKey] as const,
    ),
  );
  const directiveSitesByTopLevel = new Map<
    number,
    Array<{
      readonly site: ReturnType<typeof inlineServerFunctionSitesOf>[number];
      readonly reference: ClientModuleDirectiveReferenceV1;
      readonly node: NormNode;
    }>
  >();
  for (const reference of input.directiveReferences) {
    const site = inlineServerFunctionSitesOf(file.nf, path).find(
      (candidate) =>
        candidate.declarationId === reference.declarationId &&
        nativeDirectiveFunctionId(candidate.subject) === reference.callableId,
    );
    if (site === undefined || site.nodePath[0] === undefined) continue;
    const node = nodeAtPath(file.nf, site.nodePath);
    if (node === undefined) continue;
    const rows = directiveSitesByTopLevel.get(site.nodePath[0]) ?? [];
    rows.push({ site, reference, node });
    directiveSitesByTopLevel.set(site.nodePath[0], rows);
  }
  // One stub per action projection, planned at the module statement that holds the declaration.
  // A module statement and components of one module may hold the same action declaration, and
  // several actions may name one source, so a declaration finds its stub by its occurrence: never
  // by its name, its content id or its source's reference.
  const managedActionsByStatement = new Map<
    number,
    Array<
      Readonly<{
        root: ClientModuleActionRootV1;
        /** The declaration's path from its module statement; empty when it is that statement. */
        at: readonly number[];
        /** Its source argument's path from that statement. */
        source: readonly number[];
        stubName: string;
      }>
    >
  >();
  for (const root of input.managedActionRoots) {
    const occurrence = root.declarationOccurrencePath.split(".").slice(1).map(Number);
    const [topLevelIndex, ...at] = occurrence;
    const statement = topLevelIndex === undefined ? undefined : statements[topLevelIndex];
    const argument = managedSourceArgumentPath(
      nodeAtPath(file.nf, occurrence),
      "RouterServerActionDecl",
    );
    if (topLevelIndex === undefined || statement === undefined || argument === undefined) {
      throw new ClientCompileError(
        `${path}#${root.exportName}` as SlotId,
        "transform",
        `managed Router action ${JSON.stringify(root.actionProjectionId)} lost its exact declaration vehicle`,
      );
    }
    const rows = managedActionsByStatement.get(topLevelIndex) ?? [];
    rows.push(
      Object.freeze({
        root,
        at,
        source: [...at, ...argument],
        // A module binds a top-level name once; a nested declaration adds its statement and place.
        stubName:
          at.length === 0
            ? `_$action_${root.exportName}`
            : `_$action_${root.exportName}$${bindingName(statement) ?? topLevelIndex}$${at.join("_")}`,
      }),
    );
    managedActionsByStatement.set(topLevelIndex, rows);
  }
  // A component-scoped query is a local of its component: its name is not remapped.
  const queryStubOf = (
    row: ClientModuleQueryReferenceV1,
    stubName: string,
    componentSlot?: SlotId,
  ): NativeRouterQueryStub => {
    const sourceCallableKey = row.sourceCallableKey;
    if (sourceCallableKey === undefined) {
      throw new ClientCompileError(
        `${path}#${row.exportName}` as SlotId,
        "transform",
        `native Router query ${JSON.stringify(row.queryId)} has no admitted source reference`,
      );
    }
    return Object.freeze({
      ownerSlot: componentSlot ?? moduleScopeSlot(path),
      emittedName: preferredScopeName(path, stubName),
      publicQueryEmittedName:
        componentSlot !== undefined ? row.exportName : preferredScopeName(path, row.exportName),
      querySiteId: row.querySiteId,
      queryId: row.queryId,
      sourceCallableKey,
      routerKey: row.routerKey,
      contract: Object.freeze({ ...row.contract }),
    });
  };
  const nativeQueryBySlot = new Map<string, ClientModuleQueryReferenceV1>(
    input.queryReferences
      .filter((row) => row.declarationOccurrencePath === undefined)
      .map((row) => [`${path}#${row.exportName}`, row] as const),
  );
  // A query declared in a component body is found by its occurrence, as a nested action is: its
  // stub is planned at the module statement that holds it and replaces its source there.
  const nestedQueriesByStatement = new Map<
    number,
    Array<
      Readonly<{
        row: ClientModuleQueryReferenceV1;
        source: readonly number[];
        stubName: string;
        component: string;
      }>
    >
  >();
  for (const row of input.queryReferences) {
    if (row.declarationOccurrencePath === undefined) continue;
    const [topLevelIndex, ...at] = row.declarationOccurrencePath.split(".").slice(1).map(Number);
    const statement = topLevelIndex === undefined ? undefined : statements[topLevelIndex];
    const argument = managedSourceArgumentPath(
      nodeAtPath(file.nf, [topLevelIndex!, ...at]),
      "RouterServerQueryDecl",
    );
    const component = statement === undefined ? undefined : bindingName(statement);
    if (
      topLevelIndex === undefined ||
      statement === undefined ||
      argument === undefined ||
      component === undefined
    ) {
      throw new ClientCompileError(
        `${path}#${row.exportName}` as SlotId,
        "transform",
        `component-scoped native Router query ${JSON.stringify(row.queryId)} lost its exact declaration vehicle`,
      );
    }
    const rows = nestedQueriesByStatement.get(topLevelIndex) ?? [];
    rows.push(
      Object.freeze({
        row,
        source: Object.freeze([...at, ...argument]),
        stubName: `_$query_${row.exportName}$${component}$${at.join("_")}`,
        component,
      }),
    );
    nestedQueriesByStatement.set(topLevelIndex, rows);
  }
  const routeComponentSlots = new Set<string>(input.routeComponentSlots);
  const censusQueryNames = new Set(input.censusQueryNames);
  const entityNames = new Set(input.entityNames);
  // The plain operation stub of each callable planned here, by callable key.
  const plainStubs = new Map<string, AdmittedServerOperationStub>();
  const planAdmittedStub = (
    node: NormNode,
    topLevelIndex: number,
    skipped: string,
    callableKey: string | undefined,
  ): PlannedDecl => {
    const base = {
      node,
      topLevelIndex,
      disposition: "scope" as const,
      name: skipped,
      names: [skipped],
      serverStubDeclaration: true as const,
    };
    if (callableKey === undefined || plainStubs.has(callableKey)) return base;
    const stub = freezeAdmittedStub(callableKey, preferredScopeName(path, skipped));
    plainStubs.set(callableKey, stub);
    return { ...base, admittedStub: stub };
  };
  // A mixed route file's handlers, and what only they reach, never enter the browser module.
  const omitted = mixedRouteClientOmissionsV1(file, input.fileRouteModule);
  const isOmitted = (node: NormNode): boolean =>
    omitted !== undefined &&
    !isImportStatement(node) &&
    declarationLocalNames(node).length > 0 &&
    declarationLocalNames(node).every((name) => omitted.has(name));
  for (const [topLevelIndex, node] of statements.entries()) {
    if (isOmitted(node)) continue;
    if (!containsInlineSourceServerFunction(node)) continue;
    const name = bindingName(node);
    if (name !== undefined && censusQueryNames.has(name)) continue;
    const action = managedActionsByStatement
      .get(topLevelIndex)
      ?.find((row) => row.at.length === 0)?.root;
    if (action?.sourceKind === "inline" && action.exportName === name) continue;
    const sites = inlineServerFunctionSitesOf(file.nf, path).filter(
      (site) => site.nodePath[0] === topLevelIndex,
    );
    const admittedSites = directiveSitesByTopLevel.get(topLevelIndex) ?? [];
    // A component-scoped query's inline source is replaced by its query stub below.
    const nestedSources = nestedQueriesByStatement.get(topLevelIndex) ?? [];
    const samePath = (left: readonly number[], right: readonly number[]): boolean =>
      left.length === right.length && left.every((part, index) => part === right[index]);
    if (
      sites.length > 0 &&
      sites.every(
        (site) =>
          nestedSources.some((row) => samePath(row.source, site.nodePath.slice(1))) ||
          admittedSites.some(
            (row) =>
              row.reference.callableId === nativeDirectiveFunctionId(site.subject) &&
              samePath(row.site.nodePath, site.nodePath),
          ),
      )
    ) {
      continue;
    }
    throw new ClientCompileError(
      `${path}#${bindingName(node) ?? node.kind}`,
      "transform",
      "unprojected inline-source server function cannot enter client compilation",
    );
  }
  for (const binding of file.imports) {
    if (isProjectSpecifier(binding.specifier)) dropped.push({ name: binding.local, from: path });
  }
  for (const [topLevelIndex, node] of statements.entries()) {
    if (isOmitted(node)) {
      // A drop: no emitted code may still name it.
      for (const name of declarationLocalNames(node)) dropped.push({ name, from: path });
      continue;
    }
    const entity = entityStatementFromNorm(node);
    if (entity !== null && entityNames.has(entity.name)) {
      const sourceName = bindingName(node);
      if (sourceName !== undefined) dropped.push({ name: sourceName, from: path });
      continue;
    }
    const duplicate = firstDuplicateBindingOfStatementV1(node);
    if (duplicate !== undefined) {
      throw new ClientDuplicateBindingError(path, duplicate);
    }
    const baseDisposition = dispositionOf(node.kind);
    const statementActions = managedActionsByStatement.get(topLevelIndex) ?? [];
    const statementQueries = nestedQueriesByStatement.get(topLevelIndex) ?? [];
    const nodeName = bindingName(node);
    const nodeSlot = nodeName === undefined ? undefined : (`${path}#${nodeName}` as SlotId);
    // Only a function can be a slot body. Any other declaration holding a dynamic import
    // (`const Heavy = lazy(() => import("./heavy"))`) stays in the module scope, whose unit
    // is evaluated inside the wrap and reaches the import port there.
    const disposition =
      isFunctionSlotBody(node) || isRouteComponentFunctionV1(node, nodeSlot, routeComponentSlots)
        ? "entry"
        : baseDisposition;
    const managedQuery = nodeSlot === undefined ? undefined : nativeQueryBySlot.get(nodeSlot);
    const inlineServerSources: Array<
      Readonly<{ path: readonly number[]; stub: AdmittedServerOperationStub }>
    > = [];
    for (const directive of directiveSitesByTopLevel.get(topLevelIndex) ?? []) {
      const { callableKey } = directive.reference;
      const sourcePath = directive.site.nodePath.slice(1);
      // An action's literal source (`action(async () => { "use server" }, key)`) has no binding
      // of its own: the action's stub replaces it. A component-scoped query's literal source is
      // replaced by that query's stub. Each must name the reference at that occurrence: NF is
      // hash-consed, so two equal literal sources in one module share a declaration id, and a join
      // by it could not tell their references apart.
      const replacedBy = (row: Readonly<{ source: readonly number[] }>): boolean =>
        row.source.length === sourcePath.length &&
        row.source.every((step, index) => step === sourcePath[index]);
      const literalOf = statementActions.find(replacedBy);
      if (literalOf !== undefined) {
        if (literalOf.root.callableKey !== callableKey) {
          throw new ClientCompileError(
            `${path}#${literalOf.root.exportName}` as SlotId,
            "transform",
            `managed Router action ${JSON.stringify(literalOf.root.actionProjectionId)} does not name its literal source's reference`,
          );
        }
        continue;
      }
      const queryOf = statementQueries.find(replacedBy);
      if (queryOf !== undefined) {
        if (queryOf.row.sourceCallableKey !== callableKey) {
          throw new ClientCompileError(
            `${path}#${queryOf.row.exportName}` as SlotId,
            "transform",
            `component-scoped native Router query ${JSON.stringify(queryOf.row.queryId)} does not name its literal source's reference`,
          );
        }
        continue;
      }
      // A directive bound by its own declaration (`const save = async () => { "use server" }`)
      // binds that name to the plain operation stub, as a named server function does. A stub
      // already planned for the callable in this module serves it.
      let stub = plainStubs.get(callableKey);
      if (stub === undefined) {
        const stubName = nativeDirectiveBindingName(directive.reference.callableId);
        stub = freezeAdmittedStub(callableKey, preferredScopeName(path, stubName));
        plainStubs.set(callableKey, stub);
        planned.push({
          node: directive.node,
          topLevelIndex,
          disposition: "scope",
          name: stubName,
          names: [stubName],
          serverStubDeclaration: true,
          admittedStub: stub,
        });
      }
      inlineServerSources.push(Object.freeze({ path: sourcePath, stub }));
    }
    const actionStubs = statementActions.map(({ root, stubName }) => {
      if (root.callableKey === undefined) {
        throw new ClientCompileError(
          `${path}#${root.exportName}` as SlotId,
          "transform",
          `managed Router action ${JSON.stringify(root.actionProjectionId)} has no admitted operation reference`,
        );
      }
      return freezeAdmittedStub(root.callableKey, preferredScopeName(path, stubName), {
        actionProjectionId: root.actionProjectionId,
        declarationSiteId: root.declarationId,
      });
    });
    const queryStubs = statementQueries.map((query) =>
      queryStubOf(query.row, query.stubName, `${path}#${query.component}` as SlotId),
    );
    const managedQueryStub =
      managedQuery === undefined
        ? undefined
        : queryStubOf(managedQuery, `_$query_${managedQuery.exportName}`);
    // Every planned form of this statement carries its actions: a literal source is listed
    // nowhere else, so dropping them would leave its body in the client module.
    const managedActionSources =
      statementActions.length === 0
        ? {}
        : {
            managedActionSources: statementActions.map((row, index) =>
              Object.freeze({ at: row.at, source: row.source, stub: actionStubs[index]! }),
            ),
          };
    const nestedQuerySources =
      statementQueries.length === 0
        ? {}
        : {
            nestedQuerySources: statementQueries.map((query, index) =>
              Object.freeze({ source: query.source, stub: queryStubs[index]! }),
            ),
          };
    for (const [index, query] of statementQueries.entries()) {
      planned.push({
        node,
        topLevelIndex,
        disposition: "scope",
        name: query.stubName,
        names: [query.stubName],
        nativeQueryStub: queryStubs[index]!,
      });
    }
    if (managedQuery !== undefined) {
      const syntheticName = `_$query_${managedQuery.exportName}`;
      planned.push({
        node,
        topLevelIndex,
        disposition: "scope",
        name: syntheticName,
        names: [syntheticName],
        nativeQueryStub: managedQueryStub!,
      });
    }
    for (const [index, { stubName }] of statementActions.entries()) {
      planned.push({
        node,
        topLevelIndex,
        disposition: "scope",
        name: stubName,
        names: [stubName],
        admittedStub: actionStubs[index]!,
      });
    }
    if (disposition === "server") {
      const skipped = bindingName(node);
      if (skipped !== undefined) {
        dropped.push({ name: skipped, from: path });
        const callableKey =
          admittedByExport.get(`${path}#${skipped}`) ??
          (node.defaultExport === true ? admittedByExport.get(`${path}#default`) : undefined);
        planned.push(planAdmittedStub(node, topLevelIndex, skipped, callableKey));
      }
      continue;
    }
    if (disposition === "import" || disposition === "metadata") continue;
    if (disposition === "unhandled" || disposition === "not-a-module-child") {
      throw new ClientCompileError(
        `${path}#${bindingName(node) ?? node.kind}`,
        "transform",
        `unhandled module-scope kind ${node.kind}`,
      );
    }
    if ((node.kind === "FuncDecl" && isServerTierFunction(node)) || isServerModuleExport(node)) {
      const skipped = bindingName(node);
      if (skipped !== undefined) {
        dropped.push({ name: skipped, from: path });
        planned.push(
          planAdmittedStub(
            node,
            topLevelIndex,
            skipped,
            admittedByExport.get(`${path}#${skipped}`),
          ),
        );
      }
      continue;
    }
    const names = boundNames(node);
    const name = bindingName(node);
    // The Router tree the server attempt admitted names the initializer: one standalone declaration.
    if (input.routerInitializerSlot === `${path}#${name}`) {
      planned.push({
        node,
        topLevelIndex,
        disposition: "initializer",
        name,
        names,
        ...(inlineServerSources.length === 0 ? {} : { inlineServerSources }),
        ...managedActionSources,
      });
      continue;
    }
    if (disposition === "entry" && name === undefined) {
      throw new ClientCompileError(
        `${path}#${node.kind}`,
        "transform",
        `module-scope ${node.kind} binds no single name`,
      );
    }
    // A name that stays at module scope is rewritten (tagged) and the
    // original spelling is a drop. A name that moves into the wrap is
    // not emitted at module scope — that is also a drop — and is tagged
    // inside the wrap so two files cannot share one wrap binding.
    if (disposition === "scope") {
      for (const bound of names) dropped.push({ name: bound, from: path });
    } else if (name !== undefined) {
      dropped.push({ name, from: path });
    }
    planned.push({
      node,
      topLevelIndex,
      disposition,
      name,
      names,
      ...(inlineServerSources.length === 0 ? {} : { inlineServerSources }),
      ...managedActionSources,
      ...nestedQuerySources,
      ...(managedQueryStub === undefined ? {} : { managedQueryStub }),
    });
  }

  const resolutions = new Map(input.resolvedImports.map((row) => [row.routedSpecifier, row]));
  // Every static project import has a resolution: a missing row is a broken join, not a binding
  // to skip (a skipped binding would compile unbound).
  const resolutionOf = (specifier: string): ClientModuleResolvedImportV1 => {
    const resolution = resolutions.get(specifier);
    if (resolution === undefined) {
      throw new ClientCompileError(
        path as SlotId,
        "imports",
        `current project import ${JSON.stringify(specifier)} has no resolution`,
      );
    }
    return resolution;
  };
  // Each local bound to an admitted server callable, by its callable key.
  const roots = new Map<string, string>();
  for (const item of planned) {
    if (item.admittedStub === undefined) continue;
    for (const local of item.names) roots.set(local, item.admittedStub.callableKey);
  }
  for (const binding of file.imports) {
    if (!isProjectSpecifier(binding.specifier)) continue;
    const { targetPath } = resolutionOf(binding.specifier);
    const callableKey = admittedByExport.get(`${targetPath}#${binding.imported}`);
    if (callableKey !== undefined) roots.set(binding.local, callableKey);
  }
  const callableKeysByStatement = operationCallableKeysByDeclaration(file, roots);
  allocateEmittedScopeNames(file, planned);
  const wrapOnly = new Set<string>(input.wrapOnlyTargets);
  for (const item of planned) {
    if (item.disposition !== "entry") continue;
    for (const bound of item.names) wrapOnly.add(`${path}#${bound}`);
  }

  const remap = new Map<string, string>();
  const wrap = new Map<string, string>();
  const components = new Map<string, SlotId>();
  const functions = new Map<string, SlotId>();
  for (const item of planned) {
    if (item.disposition === "scope") {
      for (const bound of item.names) remap.set(bound, preferredScopeName(path, bound));
    } else if (item.disposition === "entry") {
      for (const bound of item.names) wrap.set(bound, preferredScopeName(path, bound));
      // Only a `ComponentDecl` is a component by construction; another wrap-moved declaration
      // (a function holding a dynamic import) is not called with props.
      if (item.name !== undefined && dispositionOf(item.node.kind) === "entry") {
        components.set(item.name, `${path}#${item.name}` as SlotId);
      } else if (item.name !== undefined) {
        functions.set(item.name, `${path}#${item.name}` as SlotId);
      }
    } else if (item.disposition === "initializer" && item.name !== undefined) {
      // The authored Router: its module's other code reads it as importers do, through its slot
      // handle (`export const { paths } = Router`); the initializer's own chunk binds it.
      components.set(item.name, `${path}#${item.name}` as SlotId);
    }
  }
  const targetScopeName = (targetSlot: SlotId): string => {
    const separator = targetSlot.lastIndexOf("#");
    return preferredScopeName(targetSlot.slice(0, separator), targetSlot.slice(separator + 1));
  };
  for (const binding of file.imports) {
    if (!isProjectSpecifier(binding.specifier)) continue;
    const resolution = resolutionOf(binding.specifier);
    const targetPath = resolution.targetPath;
    const resolvedExport = resolution.exports.find((row) => row.authored === binding.imported);
    const targetKey = resolvedExport?.targetSlot ?? `${targetPath}#${binding.imported}`;
    // The name the target module plans for the export.
    const targetEmitted =
      resolvedExport === undefined ? undefined : targetScopeName(resolvedExport.targetSlot);
    const admittedTarget = admittedByExport.get(`${targetPath}#${binding.imported}`);
    if (admittedTarget !== undefined) {
      // The target's plain stub: planned here for this module's own callable, otherwise named
      // by the target's export slot, as its declaring module names it.
      const emittedName = plainStubs.get(admittedTarget)?.emittedName ?? targetEmitted;
      if (emittedName !== undefined) {
        remap.set(binding.local, emittedName);
        continue;
      }
    }
    if (targetEmitted !== undefined) {
      if (
        resolvedExport?.targetPlacement === "entry" ||
        resolvedExport?.targetPlacement === "call" ||
        wrapOnly.has(targetKey)
      ) {
        wrap.set(binding.local, targetEmitted);
        if (resolvedExport?.targetPlacement === "entry") {
          components.set(binding.local, resolvedExport.targetSlot);
        } else if (resolvedExport !== undefined) {
          // A function slot body, or another wrap-moved function (a native route component
          // written as a plain function).
          functions.set(binding.local, resolvedExport.targetSlot);
        }
      } else remap.set(binding.local, targetEmitted);
    }
  }

  // Each callable's plain stub: planned here, or named by an import target's export slot.
  const stubsByCallableKey = new Map(plainStubs);
  for (const resolution of input.resolvedImports) {
    for (const target of resolution.exports) {
      const callableKey = admittedByExport.get(`${resolution.targetPath}#${target.authored}`);
      if (callableKey === undefined || stubsByCallableKey.has(callableKey)) continue;
      stubsByCallableKey.set(
        callableKey,
        Object.freeze({
          callableKey,
          emittedName: targetScopeName(target.targetSlot),
          binding: Object.freeze({ callableKey }),
        }),
      );
    }
  }
  const censusSourceNames = new Set(input.censusSourceNames);
  const queryStubNames = new Set(nativeQueryBySlot.keys());
  const declarations: ClientModulePlannedDeclarationV1[] = [];
  for (const item of planned) {
    const def = (
      item.name !== undefined ? `${path}#${item.name}` : `${path}#${item.node.kind}:${item.node.id}`
    ) as SlotId;
    // A census source never enters the client; a census query only as its query stub.
    if (
      (item.name !== undefined && censusSourceNames.has(item.name)) ||
      (!queryStubNames.has(def) && item.name !== undefined && censusQueryNames.has(item.name))
    )
      continue;
    const managedActionStubs = (item.managedActionSources ?? []).map((row) => ({
      path: row.source,
      stub: row.stub,
    }));
    const nestedQueryStubs = (item.nestedQuerySources ?? []).map((row) => ({
      path: row.source,
      stub: row.stub,
    }));
    // Each action's source becomes that action's stub, every other directive function its plain stub.
    const allServerSources = [
      ...managedActionStubs,
      ...nestedQueryStubs,
      ...(item.inlineServerSources ?? []),
    ].map(({ path: at, stub }) => Object.freeze({ path: at, emittedName: stub.emittedName }));
    // A directive function inside another server source leaves the client with its container.
    const serverSources = allServerSources.filter(
      (row) =>
        !allServerSources.some(
          (outer) =>
            outer.path.length < row.path.length &&
            outer.path.every((step, index) => step === row.path[index]),
        ),
    );
    // A statement that is a managed action names its source only through the action's stub.
    const callableKeys = new Set([
      ...(item.managedActionSources?.some((row) => row.at.length === 0) === true
        ? []
        : (callableKeysByStatement[item.topLevelIndex] ?? [])),
      ...(item.inlineServerSources ?? []).map((row) => row.stub.callableKey),
    ]);
    const admittedServerUses =
      item.admittedStub === undefined
        ? [...callableKeys]
            .flatMap((callableKey) => {
              const stub = stubsByCallableKey.get(callableKey);
              return stub === undefined ? [] : [stub];
            })
            .concat(managedActionStubs.map((row) => row.stub))
            .sort(compareAdmittedServerOperationStubs)
        : [];
    const queryUses = [
      ...(item.managedQueryStub === undefined ? [] : [item.managedQueryStub]),
      ...nestedQueryStubs.map((row) => row.stub),
    ];
    const owner = bindingName(item.node);
    declarations.push(
      Object.freeze({
        def,
        ownerAuthoredSlot: (owner === undefined
          ? `${path}#${item.node.kind}:${item.node.id}`
          : `${path}#${owner}`) as SlotId,
        placement: item.disposition,
        ...(item.admittedStub === undefined ? {} : { admittedServerStub: item.admittedStub }),
        ...(item.serverStubDeclaration === true
          ? { admittedServerDeclarationCarrier: true as const }
          : {}),
        ...(admittedServerUses.length === 0
          ? {}
          : { admittedServerUses: Object.freeze(admittedServerUses) }),
        ...(item.nativeQueryStub === undefined
          ? {}
          : { nativeRouterQueryStub: item.nativeQueryStub }),
        ...(queryUses.length === 0 ? {} : { nativeRouterQueryUses: Object.freeze(queryUses) }),
        node: item.node,
        topLevelIndex: item.topLevelIndex,
        ...(item.managedQueryStub === undefined ? {} : { managedQueryStub: item.managedQueryStub }),
        serverSources: Object.freeze(serverSources),
      }),
    );
  }

  // The module-scope unit: the scope declarations that print their statement, and the server
  // exports whose admitted stub its record retains.
  const scopeRows = declarations.filter(
    (row) =>
      row.placement === "scope" &&
      row.admittedServerStub === undefined &&
      row.nativeRouterQueryStub === undefined &&
      row.admittedServerDeclarationCarrier !== true,
  );
  const ownNames = new Map<string, string>();
  const live = new Set<string>();
  for (const row of scopeRows) {
    // A directive statement prints nothing of its own.
    if (isDirectiveStatement(row.node)) continue;
    // A module `let` or `var` can be reassigned after the scope record is built, so its readers
    // and writers reach it through the record's accessors.
    const liveBinding = VarDecl.is(row.node) && VarDecl.declKind(row.node) !== "const";
    for (const name of declarationLocalNames(row.node)) {
      const emitted = remap.get(name);
      if (emitted === undefined) continue;
      ownNames.set(name, emitted);
      if (liveBinding) live.add(emitted);
    }
  }
  // Already admitted transport functions, not client evaluations of server bodies: the scope
  // retains their genuine source record even when no application client imports them, since
  // program application imports read this same installed scope record.
  const serverExports = declarations.flatMap((row) => {
    const stub = row.admittedServerStub;
    if (
      row.admittedServerDeclarationCarrier !== true ||
      stub === undefined ||
      "actionProjectionId" in stub.binding
    )
      return [];
    const declaration = statements.find((node) =>
      declarationLocalNames(node).some((name) => row.def === `${path}#${name}`),
    );
    if (declaration === undefined) return [];
    return declarationLocalNames(declaration).flatMap((authored) =>
      remap.get(authored) === stub.emittedName ? [{ authored, stub }] : [],
    );
  });
  const scopeBindings = [...ownNames].map(([authored, emitted]) =>
    Object.freeze({ authored, emitted, live: live.has(emitted) }),
  );
  const seenDrop = new Set<string>();
  const droppedNames: DroppedName[] = [];
  for (const row of dropped) {
    if (seenDrop.has(row.name)) continue;
    seenDrop.add(row.name);
    droppedNames.push(row);
  }
  return Object.freeze({
    modulePath: path,
    declarations: Object.freeze(declarations),
    droppedNames: Object.freeze(droppedNames),
    fileRemap: remap,
    wrapRemap: wrap,
    componentRefs: components,
    functionRefs: functions,
    scopeBindings: Object.freeze(scopeBindings),
    recordNames: Object.freeze([
      ...scopeBindings,
      ...serverExports.map(({ authored, stub }) =>
        Object.freeze({ authored, emitted: stub.emittedName, live: false }),
      ),
    ]),
    scopeServerUses: Object.freeze([
      ...scopeRows.flatMap((row) => row.admittedServerUses ?? []),
      ...serverExports.map((row) => row.stub),
    ]),
    scopeQueryUses: Object.freeze(scopeRows.flatMap((row) => row.nativeRouterQueryUses ?? [])),
  });
}

/** A native route component written as a plain function: its module moves it into the wrap. */
function isRouteComponentFunctionV1(
  node: NormNode,
  slot: string | undefined,
  routeComponentSlots: ReadonlySet<string>,
): boolean {
  return (
    dispositionOf(node.kind) === "scope" &&
    declaredFunction(node) !== undefined &&
    slot !== undefined &&
    routeComponentSlots.has(slot)
  );
}

/**
 * Each module's plan input record, from the complete revision's admitted rows. Reads its rows as
 * given: the caller passes server references the server attempt or `admitServerReferences`
 * verified, in any order.
 */
export function clientModulePlanInputsV1(input: {
  readonly project: NormProject;
  readonly resolvedProjectSpecifiers: readonly ClientResolvedProjectSpecifierV1[];
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly admitted: Pick<AdmittedServerReferences, "references" | "bindings"> | undefined;
  readonly census: NativeRouterQueryCensusInput | undefined;
  readonly managedActions: AdmittedNativeRouterActionProjection | undefined;
  readonly nativeRouterTree: ClaimPartitionNativeTreeV1 | undefined;
  readonly queryReferences: readonly NativeRouterQueryReferenceEmissionInput[];
  readonly admittedEntityNames: readonly string[];
  /** Each query reference's callable key, by its reference id (`querySourceKeysV1`). */
  readonly querySourceKeys: ReadonlyMap<string, string>;
}): ReadonlyMap<string, ClientModulePlanInputV1> {
  const pathOfSlot = (slot: string): string => slot.slice(0, slot.lastIndexOf("#"));
  const resolutionsByImporter = rowsByPathV1(
    input.resolvedProjectSpecifiers,
    (row) => row.importerPath,
  );
  const rootsByPath = rowsByPathV1(input.managedActions?.roots ?? [], (row) => row.modulePath);
  const queriesByPath = rowsByPathV1(input.queryReferences, (row) => row.modulePath);
  const censusQueriesByPath = rowsByPathV1(
    (input.census?.queries ?? []).filter((query) => query.declarationOccurrencePath === undefined),
    (query) => query.modulePath,
  );
  const censusSourcesByPath = rowsByPathV1(input.census?.sources ?? [], (row) => row.modulePath);
  const components = input.nativeRouterTree?.emission.components ?? [];
  const componentsByPath = rowsByPathV1(components, (row) => pathOfSlot(row.slot));
  const initializerSlot = nativeRouteAuthoredRouterSlotV1(input.nativeRouterTree?.emission.owner);
  const filesByPath = new Map(input.project.files.map((file) => [file.path, file] as const));
  // Route components written as plain functions: their modules move them into the wrap, though an
  // importer's resolved placement is `scope`. A server function is a stub instead.
  const routeComponentSlots = new Set<string>(components.map((row) => row.slot));
  const wrapMovedRouteComponents = new Set<string>();
  for (const component of components) {
    const path = pathOfSlot(component.slot);
    const file = filesByPath.get(path);
    if (file?.nf.kind !== "Module") continue;
    const node = moduleStatements(file.nf).find(
      (candidate) => `${path}#${bindingName(candidate)}` === component.slot,
    );
    if (
      node === undefined ||
      !isRouteComponentFunctionV1(node, component.slot, routeComponentSlots) ||
      (node.kind === "FuncDecl" && isServerTierFunction(node)) ||
      isServerModuleExport(node)
    )
      continue;
    for (const bound of boundNames(node)) wrapMovedRouteComponents.add(`${path}#${bound}`);
  }
  const references = input.admitted?.references ?? [];
  const referencesById = new Map(references.map((row) => [row.serverReferenceId, row] as const));
  const callableKeyById = new Map(
    references.map((row) => [row.serverReferenceId, nativeCallableKeyOf(row)] as const),
  );
  // The callable bound at each export: an operation binding's, and a reference's at its own export.
  const callableAtExport = new Map<string, ClientModuleServerExportV1>();
  for (const binding of input.admitted?.bindings ?? []) {
    const reference = referencesById.get(binding.serverReferenceId);
    if (reference === undefined || !isOperationReference(reference)) continue;
    callableAtExport.set(
      `${binding.modulePath}#${binding.exportName}`,
      Object.freeze({
        modulePath: binding.modulePath,
        exportName: binding.exportName,
        callableKey: callableKeyById.get(reference.serverReferenceId)!,
      }),
    );
  }
  for (const reference of references) {
    callableAtExport.set(
      `${reference.modulePath}#${reference.exportName}`,
      Object.freeze({
        modulePath: reference.modulePath,
        exportName: reference.exportName,
        callableKey: callableKeyById.get(reference.serverReferenceId)!,
      }),
    );
  }
  const exportsByPath = rowsByPathV1([...callableAtExport.values()], (row) => row.modulePath);
  const directivesByPath = rowsByPathV1(
    references
      .filter((row) => row.exportName === nativeDirectiveBindingName(row.callableId))
      .sort((left, right) => canonicalBytewiseCompare(left.callableId, right.callableId)),
    (row) => row.modulePath,
  );
  const admittedEntityNames = new Set(input.admittedEntityNames);
  const routing = input.routing;
  const inputs = new Map<string, ClientModulePlanInputV1>();
  for (const file of input.project.files) {
    if (file.nf.kind !== "Module") continue;
    const path = file.path;
    // Each static project import's names, by routed specifier: the plan reads no other rows.
    const staticNames = new Map<string, Set<string>>();
    for (const binding of file.imports) {
      if (!isProjectSpecifier(binding.specifier)) continue;
      const names = staticNames.get(binding.specifier) ?? new Set<string>();
      names.add(binding.imported);
      staticNames.set(binding.specifier, names);
    }
    const resolvedImports: ClientModuleResolvedImportV1[] = [];
    const exportKeys = new Set<string>();
    const wrapOnlyTargets = new Set<SlotId>();
    for (const resolution of resolutionsByImporter.get(path) ?? []) {
      const names = staticNames.get(resolution.routedSpecifier);
      if (names === undefined) continue;
      resolvedImports.push(
        Object.freeze({
          routedSpecifier: resolution.routedSpecifier,
          targetPath: resolution.targetPath,
          exports: Object.freeze(resolution.exports.filter((row) => names.has(row.authored))),
        }),
      );
      for (const name of names) {
        exportKeys.add(`${resolution.targetPath}#${name}`);
        const targetKey =
          resolution.exports.find((row) => row.authored === name)?.targetSlot ??
          `${resolution.targetPath}#${name}`;
        if (wrapMovedRouteComponents.has(targetKey)) wrapOnlyTargets.add(targetKey as SlotId);
      }
    }
    const serverExports = new Map<string, ClientModuleServerExportV1>(
      (exportsByPath.get(path) ?? []).map((row) => [`${row.modulePath}#${row.exportName}`, row]),
    );
    for (const key of exportKeys) {
      const row = callableAtExport.get(key);
      if (row !== undefined) serverExports.set(key, row);
    }
    const entityNames = moduleStatements(file.nf).flatMap((node) => {
      const entity = entityStatementFromNorm(node);
      return entity !== null && admittedEntityNames.has(entity.name) ? [entity.name] : [];
    });
    inputs.set(
      path,
      Object.freeze({
        file,
        fileRouteModule: routing?.pages === "files" && isFileRouteModulePathV1(routing, path),
        resolvedImports: Object.freeze(resolvedImports),
        wrapOnlyTargets: Object.freeze([...wrapOnlyTargets]),
        serverExports: Object.freeze(
          [...serverExports]
            .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
            .map(([, row]) => row),
        ),
        directiveReferences: Object.freeze(
          (directivesByPath.get(path) ?? []).map((row) =>
            Object.freeze({
              callableId: row.callableId,
              declarationId: row.declarationId,
              callableKey: callableKeyById.get(row.serverReferenceId)!,
            }),
          ),
        ),
        managedActionRoots: Object.freeze(
          (rootsByPath.get(path) ?? []).map((root) => {
            const callableKey = callableKeyById.get(root.serverReferenceId);
            return Object.freeze({
              declarationOccurrencePath: root.declarationOccurrencePath,
              exportName: root.exportName,
              sourceKind: root.sourceKind,
              actionProjectionId: root.actionProjectionId,
              declarationId: root.declarationId,
              ...(callableKey === undefined ? {} : { callableKey }),
            });
          }),
        ),
        queryReferences: Object.freeze(
          (queriesByPath.get(path) ?? []).map((row) => {
            const sourceCallableKey = input.querySourceKeys.get(row.sourceServerReferenceId);
            return Object.freeze({
              querySiteId: row.querySiteId,
              queryId: row.queryId,
              exportName: row.exportName,
              ...(row.declarationOccurrencePath === undefined
                ? {}
                : { declarationOccurrencePath: row.declarationOccurrencePath }),
              routerKey: row.routerKey,
              contract: row.contract,
              ...(sourceCallableKey === undefined ? {} : { sourceCallableKey }),
            });
          }),
        ),
        censusQueryNames: Object.freeze(
          (censusQueriesByPath.get(path) ?? []).map((query) => query.exportName),
        ),
        censusSourceNames: Object.freeze(
          (censusSourcesByPath.get(path) ?? []).map((row) => row.exportName),
        ),
        routeComponentSlots: Object.freeze([
          ...new Set((componentsByPath.get(path) ?? []).map((row) => row.slot)),
        ]),
        routerInitializerSlot:
          initializerSlot !== undefined && pathOfSlot(initializerSlot) === path
            ? initializerSlot
            : undefined,
        entityNames: Object.freeze(entityNames),
      }),
    );
  }
  return inputs;
}

function collectDeclarations(
  project: NormProject,
  authoredSiteRoster: AuthoredSiteRoster | undefined,
  /** Each compiled module's plan input (`claimPartitionNativeInputsV1`). */
  planInputs: ReadonlyMap<string, ClientModulePlanInputV1>,
  nativeRouterTree: ClaimPartitionNativeTreeV1 | undefined,
  authoredSourceMaps: boolean,
): {
  readonly declarations: EmitRevisionInput["declarations"];
  readonly droppedNames: readonly DroppedName[];
  readonly fileRemaps: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly wrapRemaps: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly componentRefs: ReadonlyMap<string, ReadonlyMap<string, SlotId>>;
  readonly functionRefs: ReadonlyMap<string, ReadonlyMap<string, SlotId>>;
  readonly lineOffsetBySlot: ReadonlyMap<SlotId, number>;
  readonly plans: ReadonlyMap<string, ClientModulePlanV1>;
} {
  const plans = new Map<string, ClientModulePlanV1>();
  const fileRemaps = new Map<string, ReadonlyMap<string, string>>();
  const wrapRemaps = new Map<string, ReadonlyMap<string, string>>();
  const componentRefs = new Map<string, ReadonlyMap<string, SlotId>>();
  const functionRefs = new Map<string, ReadonlyMap<string, SlotId>>();
  for (const [path, planInput] of planInputs) {
    const plan = clientModulePlanV1(planInput);
    plans.set(path, plan);
    if (plan.fileRemap.size > 0) fileRemaps.set(path, plan.fileRemap);
    if (plan.wrapRemap.size > 0) wrapRemaps.set(path, plan.wrapRemap);
    if (plan.componentRefs.size > 0) componentRefs.set(path, plan.componentRefs);
    if (plan.functionRefs.size > 0) functionRefs.set(path, plan.functionRefs);
  }

  const compiledFilePaths = new Set(project.files.map((file) => file.path));
  // Built on first use: only a module holding route component rows resolves lazy rows.
  let lazyRouteSlotOf: NativeLazyRouteSlotOf | undefined;
  const lazyRouteSlot = (): NativeLazyRouteSlotOf =>
    (lazyRouteSlotOf ??= nativeLazyRouteSlotOf(project));
  const authoredSites = clientAuthoredSitesByDeclarationV1(authoredSiteRoster);
  const authoredStatements = clientAuthoredStatementsByDeclarationV1(authoredSiteRoster);
  /**
   * The page slot of a lazy row's `const Page = lazy(...)` (`lazyRouteCallsOfFileV1`), from the
   * admitted roster row that names it; undefined for any other declaration.
   */
  const lazyRouteConstSlot = (file: NormFile, node: NormNode): SlotId | undefined => {
    const lazyCalls = lazyRouteCallsOfFileV1(file);
    if (lazyCalls.size === 0 || !VarDecl.is(node)) return undefined;
    const init = VarDecl.init(node);
    if (init === undefined || !lazyCalls.has(unwrapAsExpr(init as DeclNode) as NormNode))
      return undefined;
    const name = bindingName(node);
    const slots = new Set(
      (nativeRouterTree?.emission.components ?? []).flatMap((component) =>
        component.localName === name && component.containerSlot.startsWith(`${file.path}#`)
          ? [component.slot]
          : [],
      ),
    );
    if (slots.size !== 1 || nativeRouterComponentTableName === undefined)
      throw new ClientCompileError(
        `${file.path}#${name ?? node.id}` as SlotId,
        "transform",
        "lazy route const has no single admitted route component slot",
      );
    return [...slots][0]!;
  };
  const nativeComponentsByContainer = new Map<string, NativeRouterComponentEmissionInput[]>();
  for (const component of nativeRouterTree?.emission.components ?? []) {
    const rows = nativeComponentsByContainer.get(component.containerSlot) ?? [];
    rows.push(component);
    nativeComponentsByContainer.set(component.containerSlot, rows);
  }
  const nativeRouteIdsByContainer = new Map<
    string,
    Array<{
      readonly routeId: string;
      readonly occurrencePath: readonly number[];
    }>
  >();
  for (const route of nativeRouterTree?.routes ?? []) {
    const identity = decodedNativeRouteIdentity(route.routeId);
    if (identity?.sourceSlot === null || identity?.sourceSlot === undefined) continue;
    const rows = nativeRouteIdsByContainer.get(identity.sourceSlot) ?? [];
    rows.push({ routeId: route.routeId, occurrencePath: identity.occurrencePath });
    nativeRouteIdsByContainer.set(identity.sourceSlot, rows);
  }
  for (const rows of nativeRouteIdsByContainer.values()) {
    rows.sort((left, right) =>
      compareNativeRouteOccurrence(left.occurrencePath, right.occurrencePath),
    );
  }
  const nativeRouterComponentTableName =
    nativeRouteAuthoredRouterSlotV1(nativeRouterTree?.emission.owner) === undefined
      ? undefined
      : (() => {
          const occupied = new Set<string>();
          for (const file of project.files) {
            for (const name of bindersInFile(file)) occupied.add(name);
          }
          return pickOccupiedLocal(occupied, "_$nativeRouterComponents");
        })();

  const declarations: EmitRevisionInput["declarations"][number][] = [];
  const lineOffsetBySlot = new Map<SlotId, number>();
  for (const plan of plans.values()) {
    const file = plan.declarations.length === 0 ? undefined : planInputs.get(plan.modulePath)!.file;
    for (const row of plan.declarations) {
      const def = row.def;
      const generated =
        row.admittedServerDeclarationCarrier === true ||
        row.admittedServerStub !== undefined ||
        row.nativeRouterQueryStub !== undefined;
      const projectedDeclaration =
        generated || isDirectiveStatement(row.node)
          ? undefined
          : row.managedQueryStub !== undefined
            ? managedQueryClientDeclaration(file!, row.node, row.managedQueryStub.emittedName)
            : replaceServerSources(def, row.node, row.serverSources);
      // Only the authored declaration the Router initializer replaces, or one that holds route
      // components or route ids, prints its Router rows.
      const nativeRouterInitializer =
        row.placement === "initializer" ? nativeRouterTree : undefined;
      const nativeRouterComponents = generated
        ? undefined
        : nativeComponentsByContainer.get(row.def);
      const nativeRouterRouteIds = generated
        ? undefined
        : nativeRouteIdsByContainer.get(row.def)?.map((route) => route.routeId);
      const tableName =
        nativeRouterComponents === undefined ? undefined : nativeRouterComponentTableName;
      const lazyConstSlot =
        generated || file === undefined ? undefined : lazyRouteConstSlot(file, row.node);
      // A query stub's binding is declared by the query scope preamble; its own chunk prints nothing.
      const printed =
        row.admittedServerDeclarationCarrier === true || row.nativeRouterQueryStub !== undefined
          ? {
              source: "",
              nfIdOf: NO_NF_IDS,
              lineOffset: 0,
            }
          : row.admittedServerStub === undefined
            ? nativeRouterInitializer !== undefined &&
              nativeRouteAuthoredRouterSlotV1(nativeRouterInitializer.emission.owner) !== undefined
              ? nativeAuthoredRouterInitializerSource(
                  file!,
                  projectedDeclaration ?? row.node,
                  nativeRouterInitializer,
                  tableName ?? nativeRouterComponentTableName!,
                  row.topLevelIndex,
                  authoredSourceMaps,
                  (page) => fileRouteConfigEmittedName(page.config!, fileRemaps, compiledFilePaths),
                  lazyRouteSlot(),
                )
              : nativeRouterComponents === undefined &&
                  nativeRouterRouteIds === undefined &&
                  lazyConstSlot !== undefined
                ? nativeLazyRouteConstSource(
                    file!,
                    projectedDeclaration ?? row.node,
                    lazyConstSlot,
                    nativeRouterComponentTableName!,
                    row.topLevelIndex,
                    authoredSourceMaps,
                  )
                : nativeRouterComponents !== undefined || nativeRouterRouteIds !== undefined
                  ? nativeRouterConfigSource(
                      file!,
                      projectedDeclaration ?? row.node,
                      nativeRouterComponents ?? Object.freeze([]),
                      nativeRouterRouteIds ?? Object.freeze([]),
                      tableName,
                      row.topLevelIndex,
                      authoredSourceMaps,
                      lazyRouteSlot(),
                    )
                  : sourceForDecl(
                      file!,
                      projectedDeclaration ?? row.node,
                      row.topLevelIndex,
                      authoredSourceMaps,
                    )
            : {
                source: `var ${row.admittedServerStub.emittedName};\n`,
                nfIdOf: NO_NF_IDS,
                lineOffset: 0,
              };
      lineOffsetBySlot.set(def, printed.lineOffset);
      const declaration: EmitRevisionInput["declarations"][number] = {
        def,
        ownerAuthoredSlot: row.ownerAuthoredSlot,
        source: printed.source,
        nfIdOf: printed.nfIdOf,
        ...(authoredSiteRoster === undefined
          ? {}
          : {
              authoredSites: authoredSites.get(def) ?? Object.freeze([]),
              authoredStatements: authoredStatements.get(def) ?? Object.freeze([]),
            }),
        placement: row.placement,
        ...(row.admittedServerStub === undefined
          ? {}
          : { admittedServerStub: row.admittedServerStub }),
        ...(row.admittedServerDeclarationCarrier === true
          ? { admittedServerDeclarationCarrier: true as const }
          : {}),
        ...(row.admittedServerUses === undefined
          ? {}
          : { admittedServerUses: row.admittedServerUses }),
        ...(row.nativeRouterQueryStub === undefined
          ? {}
          : { nativeRouterQueryStub: row.nativeRouterQueryStub }),
        ...(row.nativeRouterQueryUses === undefined
          ? {}
          : { nativeRouterQueryUses: row.nativeRouterQueryUses }),
      };
      if (generated) GENERATED_CLIENT_DECLARATIONS.add(declaration);
      if ("origins" in printed && printed.origins !== undefined)
        CLIENT_SOURCE_ORIGINS.set(declaration, printed.origins);
      const filePages = nativeRouterInitializer?.emission.filePages;
      if (filePages !== undefined) {
        const bySlot = new Map<SlotId, Set<string>>();
        for (const page of filePages.pages) {
          if (page.config === null) continue;
          const path = page.config.slice(0, page.config.lastIndexOf("#"));
          const names = bySlot.get(moduleScopeSlot(path)) ?? new Set<string>();
          names.add(fileRouteConfigEmittedName(page.config, fileRemaps, compiledFilePaths));
          bySlot.set(moduleScopeSlot(path), names);
        }
        FILE_ROUTE_CONFIG_READS.set(
          declaration,
          Object.freeze(
            [...bySlot]
              .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
              .map(([slot, names]) =>
                Object.freeze({
                  slot,
                  names: Object.freeze([...names].sort()),
                  live: Object.freeze([]),
                }),
              ),
          ),
        );
      }
      if (projectedDeclaration !== undefined) {
        CLIENT_PROJECTED_DECLARATION.set(declaration, projectedDeclaration);
        CLIENT_PROJECTED_SPECIFIERS.set(declaration, typeOnlySpecifiers(file!));
        CLIENT_DECLARATION_MODULE.set(declaration, file!.nf);
      }
      declarations.push(declaration);
    }
  }
  return {
    declarations,
    droppedNames: [...plans.values()].flatMap((plan) => plan.droppedNames),
    fileRemaps,
    wrapRemaps,
    componentRefs,
    functionRefs,
    lineOffsetBySlot,
    plans,
  };
}

/**
 * The emitted module-scope name of a page's `route` configuration declaration. A page outside
 * this compile (a partition of the Router module) keeps its retained scope, whose binding name is
 * the deterministic name of that slot.
 */
function fileRouteConfigEmittedName(
  config: SlotId,
  fileRemaps: ReadonlyMap<string, ReadonlyMap<string, string>>,
  compiledPaths: ReadonlySet<string>,
): string {
  const separator = config.lastIndexOf("#");
  const path = config.slice(0, separator);
  if (!compiledPaths.has(path)) return preferredScopeName(path, config.slice(separator + 1));
  const emitted = fileRemaps.get(path)?.get(config.slice(separator + 1));
  if (emitted === undefined) {
    throw new ClientCompileError(
      config,
      "transform",
      "file page configuration has no module-scope binding",
    );
  }
  return emitted;
}

function collectForeignSpecifiers(
  project: NormProject,
  declarations: readonly EmitRevisionInput["declarations"][number][],
  /** The barrel table `barrelClientProjectV1` mapped the value bindings through. */
  barrels: EmitRevisionInput["barrels"],
): string[] {
  const seen = new Set<string>();
  const projectedByPath = new Map<string, NormNode[]>();
  for (const declaration of declarations) {
    const slot = declaration.ownerAuthoredSlot;
    const hash = slot?.lastIndexOf("#") ?? -1;
    const projected = [
      ...(CLIENT_PROJECTED_SCOPE_DECLARATIONS.get(declaration) ?? []),
      ...(CLIENT_PROJECTED_DECLARATION.get(declaration) === undefined
        ? []
        : [CLIENT_PROJECTED_DECLARATION.get(declaration)!]),
    ];
    if (slot === undefined || hash < 0 || projected.length === 0) continue;
    const path = slot.slice(0, hash);
    const rows = projectedByPath.get(path) ?? [];
    rows.push(...projected);
    projectedByPath.set(path, rows);
  }
  for (const file of project.files) {
    const projected = projectedByPath.get(file.path) ?? [];
    if (projected.length === 0) continue;
    const projectedReferences = new Set(
      projected.flatMap((node) => declarationFreeReferencesV1(node)),
    );
    addStatementForeignSpecifiersV1(
      file,
      barrels,
      (binding) => projectedReferences.has(binding.local),
      seen,
    );
    for (const declaration of projected) {
      for (const specifier of dynamicImportSpecifiersV1(declaration, file.nf)) {
        if (!isProjectSpecifier(specifier)) seen.add(specifier);
      }
    }
  }
  return [...seen].sort();
}

/**
 * The installed specifiers the import statements of one client-projected compiled file (barrel
 * names rewritten, `barrelClientProjectV1`) put in the roster, into `seen`. A server-only binding
 * counts only when `readsServerOnly` holds for it.
 */
function addStatementForeignSpecifiersV1(
  file: NormFile,
  barrels: EmitRevisionInput["barrels"],
  readsServerOnly: (binding: ImportBinding) => boolean,
  seen: Set<string>,
): void {
  for (const binding of file.imports) {
    if (isProjectSpecifier(binding.specifier)) continue;
    // Generated inline by the file-routes Router initializer.
    if (isFileRouteGeneratedModuleSpecifierV1(binding.specifier)) continue;
    if (isServerOnlyClientImport(binding.specifier) && !readsServerOnly(binding)) continue;
    seen.add(binding.specifier);
  }
  // The roster follows the statement's form: a type binding of an import statement that is no
  // `import type` counts as the value binding it would be, so an edit that starts or stops
  // reading a binding keeps the roster. Value bindings are the manifest rows above; a
  // server-only package enters only through a read value binding.
  for (const statement of moduleStatements(file.nf)) {
    if (!ImportDecl.is(statement) || statement.exported === true) continue;
    if (ImportDecl.typeOnly(statement)) continue;
    const target = importTargetOf(statement);
    if (target?.kind !== "package") continue;
    if (isFileRouteGeneratedModuleSpecifierV1(target.target)) continue;
    if (isServerOnlyClientImport(target.target)) continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      if (ImportDecl.bindingMode(statement, at) !== "type") continue;
      const imported = ImportDecl.bindingImported(statement, at);
      seen.add(barrels?.get(target.target)?.get(imported)?.[0] ?? target.target);
    }
  }
}

/**
 * The installed specifiers one client-projected module puts in the client library roster, as the
 * cold roster (`collectForeignSpecifiers`) counts them, from the module as authored: `statements`
 * from its import statements over its client projection (`fileRouteClientFileV1`, then the barrel
 * rewrite); `dynamic` from every literal `import()` in the module, of which cold counts only those
 * in client-projected declarations. Solid core specifiers are included. A server-only specifier
 * (`karst/db`, a capability) counts only when a projected statement reads its binding: in
 * `statements` when the statement holds no server function, whose source cold replaces by a stub
 * (`replaceServerSources`), so its reads outside the source are its projection's; in `uncertain`
 * when a statement that holds one reads it outside the source (a query or action declaration
 * projects as its stub).
 *
 * Cold counts a module only when one of its statements has a client projection. `projection`
 * says from the module's own statements whether it has one (`clientModuleProjectionV1`).
 */
export function clientModuleRosterSpecifiersV1(
  file: NormFile,
  routing: RoutingConfigurationV1 | undefined,
  barrels: EmitRevisionInput["barrels"],
): Readonly<{
  statements: ReadonlySet<string>;
  dynamic: ReadonlySet<string>;
  uncertain: ReadonlySet<string>;
  projection: ClientModuleProjectionV1;
}> {
  const client = barrelClientFileV1(fileRouteClientFileV1(file, routing), barrels);
  const projection = clientModuleProjectionV1(file);
  const statements = new Set<string>();
  const uncertain = new Set<string>();
  const serverOnly = new Map<string, string>();
  for (const binding of client.imports)
    if (isServerOnlyClientImport(binding.specifier))
      serverOnly.set(binding.local, binding.specifier);
  if (serverOnly.size > 0 && projection === "projected") {
    for (const statement of moduleCodeStatementsV1(client.nf)) {
      if (!projectedStatementV1(statement)) continue;
      let holdsServerSource = false;
      const outsideSources = (part: NormNode): NormNode => {
        if (!InlineServerFunction.is(part)) {
          const children = mapChildren(part, outsideSources);
          return children.every((child, at) => child === childAt(part, at))
            ? part
            : Object.freeze({ ...part, children: Object.freeze(children) });
        }
        holdsServerSource = true;
        return Object.freeze({
          id: part.id,
          kind: "Ident",
          atoms: Object.freeze(["_$karstServerSource"]),
          children: Object.freeze([]),
        });
      };
      const projected = outsideSources(statement);
      for (const local of declarationFreeReferencesV1(projected)) {
        const specifier = serverOnly.get(local);
        if (specifier !== undefined) (holdsServerSource ? uncertain : statements).add(specifier);
      }
    }
  }
  addStatementForeignSpecifiersV1(client, barrels, () => false, statements);
  return Object.freeze({
    statements,
    dynamic: new Set(
      dynamicImportSpecifiersV1(file.nf, file.nf).filter(
        (specifier) => !isProjectSpecifier(specifier),
      ),
    ),
    uncertain,
    projection,
  });
}

/**
 * Whether a client module's statements give it a client projection, decided from its own
 * statements alone. Nothing projects from a `"use server"` module. Elsewhere an import, a
 * directive, a server function declaration (`"use server"` or a `GET` export), a collection
 * declaration (every one is admitted, and an admitted one leaves the client module) and an
 * overload signature (its implementation decides; a server function's overloads are refused)
 * project nothing; every other statement projects: a type, interface or `declare global` as a
 * scope statement, a `const` holding an inline server function with its source replaced by the
 * stub, a query or action declaration as its stub. No other module's edit changes the answer.
 */
export type ClientModuleProjectionV1 = "projected" | "none";

function clientModuleProjectionV1(file: NormFile): ClientModuleProjectionV1 {
  if (Module.is(file.nf) && Module.serverDirective(file.nf)) return "none";
  return moduleCodeStatementsV1(file.nf).some(projectedStatementV1) ? "projected" : "none";
}

/** Whether one statement of a module without `"use server"` has a client projection. */
function projectedStatementV1(statement: NormNode): boolean {
  return !(
    isImportStatement(statement) ||
    isDirectiveStatement(statement) ||
    InlineServerFunction.is(statement) ||
    (FuncDecl.is(statement) && FuncDecl.serverTier(statement)) ||
    statement.kind === "FuncOverload" ||
    entityStatementFromNorm(statement) !== null
  );
}

/** Keep an authored file's ordered module statements behind one ordinary slot. */
/** `rows` by the module path each names, each path's rows in their order in `rows`. */
function rowsByPathV1<T>(rows: readonly T[], pathOf: (row: T) => string): ReadonlyMap<string, T[]> {
  const byPath = new Map<string, T[]>();
  for (const row of rows) {
    const path = pathOf(row);
    const list = byPath.get(path);
    if (list === undefined) byPath.set(path, [row]);
    else list.push(row);
  }
  return byPath;
}

function groupModuleScopeDeclarations(
  project: NormProject,
  ownerFacts: ClientOwnerCompilationFactsV1,
  declarations: EmitRevisionInput["declarations"],
  lineOffsetBySlot: ReadonlyMap<SlotId, number>,
  plans: ReadonlyMap<string, ClientModulePlanV1>,
  authoredSourceMaps = false,
): Readonly<{
  declarations: EmitRevisionInput["declarations"];
  actionOwnerPositions: ReadonlyMap<SlotId, Readonly<{ ownerSlot: SlotId; lineShift: number }>>;
}> {
  const currentResolutions = resolvedProjectSpecifierMap(ownerFacts.resolvedProjectSpecifiers);
  const standaloneGeneratedNames = new Set(
    declarations.flatMap((row) => [
      ...(row.admittedServerStub === undefined ? [] : [row.admittedServerStub.emittedName]),
      ...(row.admittedServerUses ?? []).map((stub) => stub.emittedName),
      ...(row.nativeRouterQueryStub === undefined ? [] : [row.nativeRouterQueryStub.emittedName]),
      ...(row.nativeRouterQueryUses ?? []).map((stub) => stub.emittedName),
    ]),
  );
  const runtimeReferences = declarationRuntimeReferencesV1;
  // A module `let` or `var` can be reassigned after the scope record is built, so its readers and
  // writers reach it through the record's accessors; a copied value would go stale or be `const`.
  const liveEmitted = new Set<string>();
  for (const plan of plans.values()) {
    for (const binding of plan.scopeBindings) if (binding.live) liveEmitted.add(binding.emitted);
  }
  const grouped = new Map<string, EmitRevisionInput["declarations"][number]>();
  const actionOwnerPositions = new Map<
    SlotId,
    Readonly<{ ownerSlot: SlotId; lineShift: number }>
  >();
  const sourceRows = new Map<string, EmitRevisionInput["declarations"][number][]>();
  const sourceSet = new Set<EmitRevisionInput["declarations"][number]>();
  for (const row of declarations) {
    if (
      row.placement !== "scope" ||
      row.admittedServerStub !== undefined ||
      row.nativeRouterQueryStub !== undefined ||
      row.admittedServerDeclarationCarrier === true
    )
      continue;
    const path = row.def.slice(0, row.def.lastIndexOf("#"));
    const rows = sourceRows.get(path) ?? [];
    rows.push(row);
    sourceRows.set(path, rows);
    sourceSet.add(row);
  }
  // A module statement that binds no name and names a component or function slot body
  // (`Tabs.List = TabsList`, `box.prototype.get = …`) changes what that slot's handle carries. A
  // module scope runs on its first read, so every other chunk that names the slot reads that
  // scope first. Slot to those scopes.
  const extendingScopes = new Map<SlotId, Set<SlotId>>();
  for (const [path, rows] of sourceRows) {
    const plan = plans.get(path);
    if (plan === undefined || (plan.componentRefs.size === 0 && plan.functionRefs.size === 0))
      continue;
    for (const row of rows) {
      const node = CLIENT_PROJECTED_DECLARATION.get(row);
      if (node === undefined || declarationLocalNames(node).length > 0) continue;
      for (const name of runtimeReferences(node)) {
        const component = plan.componentRefs.get(name) ?? plan.functionRefs.get(name);
        if (component === undefined) continue;
        const scopes = extendingScopes.get(component) ?? new Set<SlotId>();
        scopes.add(moduleScopeSlot(path));
        extendingScopes.set(component, scopes);
      }
    }
  }
  // The rows linked on their own (not grouped into a module scope unit), by owning module.
  const ownedRowsByPath = rowsByPathV1(
    declarations.filter((row) => !sourceSet.has(row) && row.placement !== "scope"),
    (row) => {
      const owner = row.ownerAuthoredSlot ?? row.def;
      return owner.slice(0, owner.lastIndexOf("#"));
    },
  );
  for (const file of project.files) {
    const rows = sourceRows.get(file.path) ?? [];
    const plan = plans.get(file.path);
    const remap = plan?.fileRemap ?? NO_MODULE_REMAP;
    const components = plan?.componentRefs ?? NO_MODULE_REMAP;
    const functions = plan?.functionRefs ?? NO_MODULE_REMAP;
    const ownNames = new Map(
      (plan?.scopeBindings ?? []).map((binding) => [binding.authored, binding.emitted] as const),
    );
    const projected = rows.flatMap((row) => {
      const node = CLIENT_PROJECTED_DECLARATION.get(row);
      return node === undefined ? [] : [node];
    });
    const importedScope = new Map<string, { slot: SlotId; emitted: string }>();
    for (const binding of file.imports) {
      if (!isProjectSpecifier(binding.specifier)) continue;
      const resolution = currentProjectResolution(currentResolutions, file.path, binding.specifier);
      const target = resolution.exports.find(
        (candidate) => candidate.authored === binding.imported,
      );
      const emitted = remap.get(binding.local);
      if (
        target?.targetPlacement !== "scope" ||
        emitted === undefined ||
        standaloneGeneratedNames.has(emitted)
      )
        continue;
      importedScope.set(binding.local, {
        slot: moduleScopeSlot(resolution.targetPath),
        emitted,
      });
    }
    // Runtime-analysis walker: `Name(…)` where `Name` is one of this file's component names, and
    // any read of a function slot body name: a value read may be called during this run too.
    const callsOf = (node: NormNode, self: SlotId | undefined): readonly SlotId[] => {
      if (components.size === 0 && functions.size === 0) return [];
      const called = new Set<SlotId>();
      for (const name of components.size === 0 ? [] : calleeNamesV1(node)) {
        const slot = components.get(name);
        if (slot !== undefined && slot !== self) called.add(slot);
      }
      for (const name of functions.size === 0 ? [] : runtimeReferences(node)) {
        const slot = functions.get(name);
        if (slot !== undefined && slot !== self) called.add(slot);
      }
      return [...called].sort(canonicalBytewiseCompare);
    };
    // A module scope runs on its first read, and nothing reads a statement or an effect import for
    // a value. Without these reads such code would run after an edit and not on a fresh load.
    const effectImports = moduleStatements(file.nf).flatMap((node) =>
      SideEffectImport.is(node) &&
      SideEffectImport.targetKind(node) === "project" &&
      !SideEffectImport.target(node).endsWith(".css")
        ? [moduleScopeSlot(SideEffectImport.target(node))]
        : [],
    );
    const scopeHasStatements =
      effectImports.length > 0 ||
      rows.some((row) => {
        const node = CLIENT_PROJECTED_DECLARATION.get(row);
        return (
          node !== undefined &&
          declarationLocalNames(node).length === 0 &&
          !TypeAliasDecl.is(node) &&
          !InterfaceDecl.is(node)
        );
      });
    const readsFor = (
      refs: ReadonlySet<string>,
      includeOwn: boolean,
    ): readonly ModuleScopeRead[] => {
      const bySlot = new Map<SlotId, Set<string>>();
      if (includeOwn) {
        for (const [authored, emitted] of ownNames) {
          if (!refs.has(authored)) continue;
          const slot = moduleScopeSlot(file.path);
          const names = bySlot.get(slot) ?? new Set<string>();
          names.add(emitted);
          bySlot.set(slot, names);
        }
      }
      for (const [authored, target] of importedScope) {
        if (!refs.has(authored)) continue;
        const names = bySlot.get(target.slot) ?? new Set<string>();
        names.add(target.emitted);
        bySlot.set(target.slot, names);
      }
      if (extendingScopes.size > 0) {
        for (const name of refs) {
          const component = components.get(name) ?? functions.get(name);
          for (const scope of component === undefined
            ? []
            : (extendingScopes.get(component) ?? [])) {
            // The scope unit does not read itself.
            if (!includeOwn && scope === moduleScopeSlot(file.path)) continue;
            if (!bySlot.has(scope)) bySlot.set(scope, new Set());
          }
        }
      }
      // The scope unit runs what it imports for effect, first and in import order. Every other
      // declaration of a file with statements runs that file's scope first. A named read of the
      // slot already runs it.
      const loads = includeOwn
        ? scopeHasStatements
          ? [moduleScopeSlot(file.path)]
          : []
        : effectImports;
      return Object.freeze([
        ...loads
          .filter((slot) => !bySlot.has(slot))
          .map((slot) =>
            Object.freeze({
              slot,
              names: Object.freeze([]),
              live: Object.freeze([]),
              load: true as const,
            }),
          ),
        ...[...bySlot]
          .sort(([a], [b]) => canonicalBytewiseCompare(a, b))
          .map(([slot, names]) =>
            Object.freeze({
              slot,
              names: Object.freeze([...names].sort()),
              live: Object.freeze([...names].filter((name) => liveEmitted.has(name)).sort()),
            }),
          ),
      ]);
    };
    // A scope with no rows of its own still retains its server exports' stubs.
    if (rows.length > 0 || (plan?.scopeServerUses.length ?? 0) > 0 || effectImports.length > 0) {
      const references = new Set(projected.flatMap(runtimeReferences));
      const importBlock = projected.length === 0 ? "" : printImportBlock(file, references);
      let source = importBlock === "" ? "" : `${importBlock}\n`;
      const originSpans: ClientSourceOriginsV1["spans"][number][] = [];
      const originGaps: ClientSourceOriginsV1["generatedRanges"][number][] =
        !authoredSourceMaps || source.length === 0 ? [] : [{ start: 0, end: source.length }];
      let originSource: ClientSourceOriginsV1["source"] | undefined;
      const originWarnings: NonNullable<ClientSourceOriginsV1["warnings"]>[number][] = [];
      const positions: Array<{
        start: number;
        end: number;
        offset: number;
        row: EmitRevisionInput["declarations"][number];
      }> = [];
      for (const row of rows) {
        const offset = lineOffsetBySlot.get(row.def) ?? 0;
        const rowLines = row.source.split("\n");
        const ownSource = rowLines
          .slice(offset)
          .join("\n")
          .replace(/^export(?: default)? /gmu, (prefix) => " ".repeat(prefix.length));
        const start = source.split("\n").length;
        if (authoredSourceMaps) {
          const ownOffset = rowLines
            .slice(0, offset)
            .reduce((total, line) => total + line.length + 1, 0);
          const origin = CLIENT_SOURCE_ORIGINS.get(row);
          const shift = source.length - ownOffset;
          if (origin !== undefined) {
            originSource = origin.source;
            originWarnings.push(...(origin.warnings ?? []));
            originSpans.push(
              ...origin.spans
                .filter((span) => span.generatedStart >= ownOffset)
                .map((span) =>
                  Object.freeze({
                    ...span,
                    generatedStart: span.generatedStart + shift,
                    generatedEnd: span.generatedEnd + shift,
                  }),
                ),
            );
            originGaps.push(
              ...origin.generatedRanges
                .filter((range) => range.end > ownOffset)
                .map((range) =>
                  Object.freeze({
                    start: Math.max(range.start, ownOffset) + shift,
                    end: range.end + shift,
                  }),
                ),
            );
          } else if (ownSource.length > 0) {
            originWarnings.push(
              sourceMapWarningV1({ stage: "origins", path: file.path, reason: "missing-origin" }),
            );
            originGaps.push(
              Object.freeze({ start: source.length, end: source.length + ownSource.length }),
            );
          }
          originGaps.push(
            Object.freeze({
              start: source.length + ownSource.length,
              end: source.length + ownSource.length + 1,
            }),
          );
        }
        source += `${ownSource}\n`;
        positions.push({ start, end: start + ownSource.split("\n").length - 1, offset, row });
        actionOwnerPositions.set(
          row.def,
          Object.freeze({
            ownerSlot: moduleScopeSlot(file.path),
            lineShift: start - 1 - offset,
          }),
        );
      }
      const unit: EmitRevisionInput["declarations"][number] = Object.freeze({
        def: moduleScopeSlot(file.path),
        ownerAuthoredSlot: moduleScopeSlot(file.path),
        source,
        // Each row's records, moved to the lines its body occupies in the unit.
        nfIdOf: nfIdLookupOfTable(
          Object.freeze(
            positions.flatMap((position) => {
              const table = nfIdTableOf(position.row.nfIdOf);
              if (table === undefined) {
                throw new ClientCompileError(
                  position.row.def,
                  "transform",
                  "module-scope row has no nfId table",
                );
              }
              const lineShift = position.start - 1 - position.offset;
              return shiftedNfIdTable(
                table.filter(
                  (record) =>
                    record.startLine + lineShift >= position.start &&
                    record.startLine + lineShift <= position.end,
                ),
                lineShift,
              );
            }),
          ),
        ),
        // The unit emits these rows' JSX in this order, so it consumes their element rows in it.
        // Two statements with one content id share one declaration name, hence the map.
        ...(rows.some((row) => row.authoredSites !== undefined)
          ? {
              authoredSites: Object.freeze([
                ...new Map(
                  rows
                    .flatMap((row) => row.authoredSites ?? [])
                    .map((site) => [authoredSiteRefKey(site.ref), site] as const),
                ).values(),
              ]),
            }
          : {}),
        authoredStatements: Object.freeze(rows.flatMap((row) => row.authoredStatements ?? [])),
        placement: "scope",
        admittedServerUses: plan?.scopeServerUses ?? Object.freeze([]),
        nativeRouterQueryUses: plan?.scopeQueryUses ?? Object.freeze([]),
      });
      if (originSource !== undefined)
        CLIENT_SOURCE_ORIGINS.set(
          unit,
          Object.freeze({
            canonicalSource: source,
            source: originSource,
            spans: Object.freeze(originSpans),
            generatedRanges: Object.freeze(originGaps),
            ...(originWarnings.length === 0 ? {} : { warnings: Object.freeze(originWarnings) }),
          }),
        );
      if (rows.length === 0) GENERATED_CLIENT_DECLARATIONS.add(unit);
      const unitCalls = [...new Set(projected.flatMap((node) => callsOf(node, undefined)))].sort(
        canonicalBytewiseCompare,
      );
      MODULE_SCOPE_EMISSION.set(
        unit,
        Object.freeze({
          ...(unitCalls.length === 0 ? {} : { calls: Object.freeze(unitCalls) }),
          ...(projected.some(
            (node) => dynamicImportFactsV1(node, lazyRouteCallsOfFileV1(file)).contains,
          )
            ? { namesImportTable: true as const }
            : {}),
          ...(projected.some((node) => ClassDecl.is(node)) ? { declaresClass: true as const } : {}),
          reads: readsFor(references, false),
          recordNames: plan?.recordNames ?? Object.freeze([]),
        }),
      );
      CLIENT_PROJECTED_SCOPE_DECLARATIONS.set(unit, Object.freeze(projected));
      grouped.set(file.path, unit);
    }
    for (const row of ownedRowsByPath.get(file.path) ?? []) {
      const node = CLIENT_PROJECTED_DECLARATION.get(row);
      if (node === undefined) continue;
      // A function slot body is called like a component: its direct callers link against it.
      if (dispositionOf(node.kind) === "entry" || row.placement === "entry")
        COMPONENT_LINK_ID.set(row, node.id);
      const fileRouterReads = FILE_ROUTE_CONFIG_READS.get(row);
      const reads = mergedModuleScopeReads(
        readsFor(new Set(runtimeReferences(node)), true),
        fileRouterReads ?? [],
      );
      const calls = callsOf(node, row.def);
      if (reads.length > 0 || calls.length > 0)
        MODULE_SCOPE_EMISSION.set(
          row,
          Object.freeze({
            ...(calls.length === 0 ? {} : { calls: Object.freeze(calls) }),
            ...(fileRouterReads === undefined ? {} : { fileRouter: true as const }),
            reads,
            recordNames: Object.freeze([]),
          }),
        );
    }
  }
  const output: EmitRevisionInput["declarations"][number][] = [];
  const emitted = new Set<string>();
  for (const row of declarations) {
    const path = (row.ownerAuthoredSlot ?? row.def).slice(
      0,
      (row.ownerAuthoredSlot ?? row.def).lastIndexOf("#"),
    );
    if (!emitted.has(path) && grouped.has(path) && !sourceRows.has(path)) {
      output.push(grouped.get(path)!);
      emitted.add(path);
    }
    if (sourceSet.has(row)) {
      if (!emitted.has(path)) output.push(grouped.get(path)!);
      emitted.add(path);
    } else output.push(row);
  }
  // A file of effect imports alone has no row to place its scope beside.
  for (const [path, unit] of grouped)
    if (!emitted.has(path) && MODULE_SCOPE_EMISSION.get(unit)?.reads.some((read) => read.load))
      output.push(unit);
  return Object.freeze({
    declarations: Object.freeze(output),
    actionOwnerPositions,
  });
}

/** `reads` with `extra` merged in, by slot, in slot order. */
function mergedModuleScopeReads(
  reads: readonly ModuleScopeRead[],
  extra: readonly ModuleScopeRead[],
): readonly ModuleScopeRead[] {
  if (extra.length === 0) return reads;
  const bySlot = new Map<SlotId, { names: Set<string>; live: Set<string> }>();
  for (const read of [...reads, ...extra]) {
    const row = bySlot.get(read.slot) ?? { names: new Set<string>(), live: new Set<string>() };
    for (const name of read.names) row.names.add(name);
    for (const name of read.live) row.live.add(name);
    bySlot.set(read.slot, row);
  }
  return Object.freeze(
    [...bySlot]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([slot, row]) =>
        Object.freeze({
          slot,
          names: Object.freeze([...row.names].sort()),
          live: Object.freeze([...row.live].sort()),
        }),
      ),
  );
}

export function clientResolvedProjectExportV1(input: {
  readonly targetPath: string;
  readonly authored: string;
  readonly declaration: NormNode;
  /**
   * The authored Router declaration (file pages or a `createRouter` table): its compiled
   * initializer defines the Router instance, a component, at its slot, so an importer renders the
   * slot's handle (`<Router />`).
   */
  readonly authoredRouterSlot?: SlotId;
}): ClientResolvedProjectSpecifierV1["exports"][number] {
  const typeAliasName = TypeAliasDecl.is(input.declaration)
    ? TypeAliasDecl.name(input.declaration)
    : InterfaceDecl.is(input.declaration)
      ? InterfaceDecl.name(input.declaration)
      : undefined;
  const matches =
    input.authored === "default"
      ? input.declaration.defaultExport === true
      : input.declaration.exported === true &&
        (typeAliasName === input.authored ||
          declarationLocalNames(input.declaration).includes(input.authored));
  if (!matches) {
    throw new ClientCompileError(
      `${input.targetPath}#${input.authored}` as SlotId,
      "imports",
      `current project import target ${JSON.stringify(input.authored)} does not match its indexed declaration`,
    );
  }
  const name =
    typeAliasName ??
    (input.authored !== "default" &&
    declarationLocalNames(input.declaration).includes(input.authored)
      ? input.authored
      : bindingName(input.declaration));
  if (name === undefined) {
    throw new ClientCompileError(
      `${input.targetPath}#${input.authored}` as SlotId,
      "imports",
      `current project import target ${JSON.stringify(input.authored)} has no emitted binding`,
    );
  }
  return Object.freeze({
    authored: input.authored,
    targetSlot: `${input.targetPath}#${name}` as SlotId,
    // A function holding an `import()` is a slot body (`collectDeclarations`), not a scope binding.
    targetPlacement:
      dispositionOf(input.declaration.kind) === "entry" ||
      `${input.targetPath}#${name}` === input.authoredRouterSlot
        ? "entry"
        : isFunctionSlotBody(input.declaration)
          ? "call"
          : "scope",
  });
}

/** Build exact current import targets without compiling or enumerating target declarations. */
export function clientOwnerCompilationFactsV1(input: {
  readonly entry: SlotId;
  readonly owner: NormFile;
  readonly resolvedTargets: readonly ClientOwnerResolvedTargetInputV1[];
  /** The authored `createRouter` declaration (file pages or a table): a component its importers render. */
  readonly authoredRouterSlot?: SlotId;
}): ClientOwnerCompilationFactsV1 {
  return Object.freeze({
    revision: 1,
    entry: input.entry,
    resolvedProjectSpecifiers: clientOwnerResolvedProjectSpecifiersV1(input),
  });
}

/** One owner's resolved project import rows, in routed-specifier order. */
function clientOwnerResolvedProjectSpecifiersV1(input: {
  readonly owner: NormFile;
  readonly resolvedTargets: readonly ClientOwnerResolvedTargetInputV1[];
  readonly authoredRouterSlot?: SlotId;
}): readonly ClientResolvedProjectSpecifierV1[] {
  const rows = input.resolvedTargets
    .map((resolution) => {
      const exports = resolution.exports
        .map((row) =>
          clientResolvedProjectExportV1({
            targetPath: resolution.targetPath,
            authored: row.authored,
            declaration: row.declaration,
            ...(input.authoredRouterSlot === undefined
              ? {}
              : { authoredRouterSlot: input.authoredRouterSlot }),
          }),
        )
        .sort((left, right) => canonicalBytewiseCompare(left.authored, right.authored));
      for (let index = 1; index < exports.length; index += 1) {
        if (exports[index - 1]!.authored === exports[index]!.authored) {
          throw new ClientCompileError(
            `${resolution.targetPath}#${exports[index]!.authored}` as SlotId,
            "imports",
            "duplicate current project target export",
          );
        }
      }
      return Object.freeze({
        importerPath: input.owner.path,
        routedSpecifier: resolution.routedSpecifier,
        targetPath: resolution.targetPath,
        targetModuleId: resolution.targetModuleId,
        exports: Object.freeze(exports),
        ...(resolution.computedImportTarget === true
          ? { computedImportTarget: true as const }
          : {}),
      });
    })
    .sort((left, right) => canonicalBytewiseCompare(left.routedSpecifier, right.routedSpecifier));
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index - 1]!.routedSpecifier === rows[index]!.routedSpecifier) {
      throw new ClientCompileError(
        input.owner.path as SlotId,
        "imports",
        `duplicate current project import resolution ${JSON.stringify(rows[index]!.routedSpecifier)}`,
      );
    }
  }
  return Object.freeze(rows);
}

function resolvedProjectSpecifierMap(
  rows: readonly ClientResolvedProjectSpecifierV1[],
): ReadonlyMap<string, ClientResolvedProjectSpecifierV1> {
  return new Map(rows.map((row) => [`${row.importerPath}\0${row.routedSpecifier}`, row]));
}

/**
 * The resolution of a manifest binding's routed project specifier. Every one has a row, so a
 * missing row is a broken join, not a binding to skip (a skipped binding would compile unbound).
 */
function currentProjectResolution(
  resolutions: ReadonlyMap<string, ClientResolvedProjectSpecifierV1>,
  importerPath: string,
  routedSpecifier: string,
): ClientResolvedProjectSpecifierV1 {
  const resolution = resolutions.get(`${importerPath}\0${routedSpecifier}`);
  if (resolution === undefined) {
    throw new ClientCompileError(
      importerPath as SlotId,
      "imports",
      `current project import ${JSON.stringify(routedSpecifier)} has no resolution`,
    );
  }
  return resolution;
}

function coldClientCompilationFactsV1(
  project: NormProject,
  entry: SlotId,
  authoredRouterSlot: SlotId | undefined,
  serverRenderedIslands: boolean,
): ClientOwnerCompilationFactsV1 {
  return Object.freeze({
    revision: 1,
    entry,
    resolvedProjectSpecifiers: coldResolvedProjectSpecifiersV1(
      project,
      authoredRouterSlot,
      serverRenderedIslands,
    ),
  });
}

/**
 * Every module's resolved project import rows, against the modules of `project`. With
 * `serverRenderedIslands`, no import statement's project target is a computed `import()` target.
 */
export function coldResolvedProjectSpecifiersV1(
  project: NormProject,
  authoredRouterSlot?: SlotId,
  serverRenderedIslands = false,
): readonly ClientResolvedProjectSpecifierV1[] {
  const files = new Map(project.files.map((file) => [file.path, file]));
  const knownPaths = new Set(files.keys());
  const resolvedProjectSpecifiers = project.files.flatMap((owner) => {
    // A literal `import()` and a computed one's import-statement targets load a whole namespace.
    const computed = computedImportStatementSpecifiersV1(
      owner,
      (path) => files.get(path)?.nf,
      !serverRenderedIslands,
    );
    const dynamic = new Set([
      ...dynamicImportSpecifiersV1(owner.nf, owner.nf, lazyRouteCallsOfFileV1(owner)),
      ...computed,
    ]);
    const requested = new Map<string, Set<string>>();
    for (const binding of owner.imports) {
      if (!isProjectSpecifier(binding.specifier)) continue;
      const names = requested.get(binding.specifier) ?? new Set<string>();
      names.add(binding.imported);
      requested.set(binding.specifier, names);
    }
    for (const specifier of dynamic) {
      if (isProjectSpecifier(specifier)) requested.set(specifier, new Set());
    }
    return clientOwnerResolvedProjectSpecifiersV1({
      owner,
      ...(authoredRouterSlot === undefined ? {} : { authoredRouterSlot }),
      resolvedTargets: [...requested].map(([routedSpecifier, names]) => {
        const targetPath = resolveSpecifier(owner.path, routedSpecifier, knownPaths);
        const target = targetPath === null ? undefined : files.get(targetPath);
        if (target === undefined) {
          throw new ClientCompileError(
            owner.path as SlotId,
            "imports",
            `current project import ${JSON.stringify(routedSpecifier)} has no normalized target`,
          );
        }
        const authoredNames = dynamic.has(routedSpecifier)
          ? [
              ...new Set(
                moduleStatements(target.nf).flatMap((node) => [
                  ...(node.defaultExport === true ? ["default"] : []),
                  ...(node.exported === true ? declarationLocalNames(node) : []),
                ]),
              ),
            ].sort(canonicalBytewiseCompare)
          : [...names];
        return {
          routedSpecifier,
          targetPath: target.path,
          targetModuleId: target.nf.id,
          ...(computed.has(routedSpecifier) ? { computedImportTarget: true as const } : {}),
          exports: authoredNames.map((authored) => {
            const declaration = moduleStatements(target.nf).find((node) =>
              authored === "default"
                ? node.defaultExport === true
                : node.exported === true && declarationLocalNames(node).includes(authored),
            );
            if (declaration === undefined) {
              throw new ClientCompileError(
                `${target.path}#${authored}` as SlotId,
                "imports",
                `project import target ${JSON.stringify(authored)} has no normalized declaration`,
              );
            }
            return { authored, declaration };
          }),
        };
      }),
    });
  });
  return Object.freeze(resolvedProjectSpecifiers);
}

/** A namespace row's `emitted` for a function slot body: its slot read as a call handle. */
function slotCallExportV1(slot: SlotId): string {
  return `${slot}()`;
}

/** The slot of a {@link slotCallExportV1} row, or undefined for another export form. */
export function slotOfCallExportV1(emitted: string): SlotId | undefined {
  return emitted.includes("#") && emitted.endsWith("()")
    ? (emitted.slice(0, -2) as SlotId)
    : undefined;
}

/**
 * The identity of a project module's namespace: the module's path, never its content. The
 * installed namespace thunk reads its exports through their slots when an `import()` resolves, so
 * one thunk serves every revision of the module. An importer's table, and so the bytes of the
 * declaration that holds the `import()`, then stay the same when only the target is edited: the
 * edit neither re-runs the importer nor leaves it naming a namespace no revision installed.
 */
function projectNamespaceId(projectId: string, targetPath: string): string {
  return `${projectId}:${targetPath}`;
}

function importPlans(
  project: NormProject,
  projectId: string,
  emittedOf: ReadonlyMap<string, string>,
  authenticatedModules: EmitRevisionInput["authenticatedModules"],
  ownerFacts: ClientOwnerCompilationFactsV1,
): {
  readonly authoredImportTables: NonNullable<EmitRevisionInput["authoredImportTables"]>;
  readonly projectNamespaces: NonNullable<EmitRevisionInput["projectNamespaces"]>;
} {
  const currentResolutions = resolvedProjectSpecifierMap(ownerFacts.resolvedProjectSpecifiers);
  const tables: NonNullable<EmitRevisionInput["authoredImportTables"]>[number][] = [];
  for (const file of project.files) {
    const lazyCalls = lazyRouteCallsOfFileV1(file);
    if (!dynamicImportFactsV1(file.nf, lazyCalls).contains) continue;
    const dynamicSpecifiers = dynamicImportSpecifiersV1(file.nf, file.nf, lazyCalls);
    // A computed `import()` may load a value binding's routed specifier, a package an import
    // statement names, and a project target the owner facts mark (`computedImportTarget`).
    const specifiers = new Set([
      ...file.imports.map((binding) => binding.specifier),
      ...computedImportStatementSpecifiersV1(file, () => undefined, false),
      ...ownerFacts.resolvedProjectSpecifiers.flatMap((row) =>
        row.importerPath === file.path && row.computedImportTarget === true
          ? [row.routedSpecifier]
          : [],
      ),
      ...dynamicSpecifiers,
    ]);
    const entries: Array<{
      readonly authoredSpecifier: string;
      readonly target:
        | { readonly kind: "project-namespace"; readonly namespaceId: string }
        | { readonly kind: "module"; readonly specifier: string };
    }> = [];
    for (const authoredSpecifier of [...specifiers].sort()) {
      // Every resolved project specifier has a row; one that names no module gets no entry.
      const currentResolution = currentResolutions.get(`${file.path}\0${authoredSpecifier}`);
      if (currentResolution !== undefined) {
        entries.push({
          authoredSpecifier,
          target: {
            kind: "project-namespace",
            namespaceId: projectNamespaceId(projectId, currentResolution.targetPath),
          },
        });
      } else if (!isProjectSpecifier(authoredSpecifier)) {
        entries.push({
          authoredSpecifier,
          target: { kind: "module", specifier: authoredSpecifier },
        });
      }
    }
    const frozenEntries = Object.freeze(
      entries.map((entry) =>
        Object.freeze({
          ...entry,
          target: Object.freeze({ ...entry.target }),
        }),
      ),
    );
    tables.push(
      Object.freeze({
        importerIdentity: file.nf.id,
        importer: file.path,
        entries: frozenEntries,
      }),
    );
  }
  const requiredNamespaces = new Set(
    tables.flatMap((table) =>
      table.entries.flatMap((entry) =>
        entry.target.kind === "project-namespace" ? [entry.target.namespaceId] : [],
      ),
    ),
  );
  // One target can have two rows (a literal import() spelled `./api.ts`, a static import routed
  // to `./api`); its namespace carries every export either row resolved.
  const namespaceRows = new Map<
    string,
    { readonly path: string; readonly exports: Map<string, string> }
  >();
  for (const resolution of ownerFacts.resolvedProjectSpecifiers) {
    const namespaceId = projectNamespaceId(projectId, resolution.targetPath);
    if (!requiredNamespaces.has(namespaceId)) continue;
    const row = namespaceRows.get(namespaceId) ?? {
      path: resolution.targetPath,
      exports: new Map<string, string>(),
    };
    namespaceRows.set(namespaceId, row);
    for (const target of resolution.exports) {
      const separator = target.targetSlot.lastIndexOf("#");
      // A component export is read through its slot, a function slot body through its call
      // handle, another export by its emitted scope name (`ProjectNamespacePlan`).
      row.exports.set(
        target.authored,
        target.targetPlacement === "entry"
          ? target.targetSlot
          : target.targetPlacement === "call"
            ? slotCallExportV1(target.targetSlot)
            : preferredScopeName(
                target.targetSlot.slice(0, separator),
                target.targetSlot.slice(separator + 1),
              ),
      );
    }
  }
  const namespaces = [...namespaceRows]
    .map(([namespaceId, row]) =>
      Object.freeze({
        namespaceId,
        path: row.path,
        exports: Object.freeze(
          [...row.exports]
            .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
            .map(([authored, emitted]) => Object.freeze({ authored, emitted })),
        ),
      }),
    )
    .sort((left, right) => canonicalBytewiseCompare(left.namespaceId, right.namespaceId));
  return {
    authoredImportTables: Object.freeze(tables),
    projectNamespaces: Object.freeze(namespaces),
  };
}

/**
 * There is one client backend, so every admitted project compiles. The
 * earlier signature took an `ExecutorPartition` and returned `undefined` for a
 * project the partition did not list — that was the "undefined because
 * interpreter" success path, and it no longer exists.
 */
const CLIENT_CLAIM_PARTITION_INPUTS_V1 = new WeakMap<
  EmitRevisionInput,
  ReadonlyMap<string, EmitRevisionInput>
>();

interface ClientClaimPartitionMetadataV1 {
  readonly admittedServerRoots: ReadonlyMap<string, AdmittedServerOperationStub>;
  readonly fixedAdmittedServerUses: ReadonlyMap<SlotId, readonly AdmittedServerOperationStub[]>;
  readonly managedActionUses: ReadonlyMap<SlotId, AdmittedServerOperationStub>;
  readonly projectImportTargets: ReadonlyMap<
    string,
    Readonly<{
      modulePath: string;
      exportName: string;
    }>
  >;
}

const CLIENT_CLAIM_PARTITION_METADATA_V1 = new WeakMap<
  EmitRevisionInput,
  ClientClaimPartitionMetadataV1
>();

function retainClientClaimPartitionInputsV1(
  input: EmitRevisionInput,
  project?: NormProject,
): EmitRevisionInput {
  const pathOf = (slot: SlotId): string => {
    const hash = slot.lastIndexOf("#");
    return hash < 0 ? slot : slot.slice(0, hash);
  };
  const declarations = new Map<string, EmitRevisionInput["declarations"][number][]>();
  for (const row of input.declarations) {
    const path = pathOf(row.ownerAuthoredSlot ?? row.def);
    const rows = declarations.get(path) ?? [];
    rows.push(row);
    declarations.set(path, rows);
  }
  const drops = new Map<string, NonNullable<EmitRevisionInput["droppedNames"]>[number][]>();
  for (const row of input.droppedNames ?? []) {
    const rows = drops.get(row.from) ?? [];
    rows.push(row);
    drops.set(row.from, rows);
  }
  const reads = new Map<string, NonNullable<EmitRevisionInput["managedQueryReads"]>[number][]>();
  for (const row of input.managedQueryReads ?? []) {
    const path = pathOf(row.ownerSlot);
    const rows = reads.get(path) ?? [];
    rows.push(row);
    reads.set(path, rows);
  }
  const actionUses = new Map<
    string,
    NonNullable<EmitRevisionInput["nativeRouterActionEmission"]>["uses"][number][]
  >();
  for (const row of input.nativeRouterActionEmission?.uses ?? []) {
    const path = pathOf(row.ownerSlot);
    const rows = actionUses.get(path) ?? [];
    rows.push(row);
    actionUses.set(path, rows);
  }
  const imports = new Map<
    string,
    NonNullable<EmitRevisionInput["authoredImportTables"]>[number][]
  >();
  for (const row of input.authoredImportTables ?? []) {
    const rows = imports.get(row.importer) ?? [];
    rows.push(row);
    imports.set(row.importer, rows);
  }
  const namespaceById = new Map(
    (input.projectNamespaces ?? []).map((row) => [row.namespaceId, row]),
  );
  const admittedStubByEmittedName = new Map(
    input.declarations.flatMap((row) =>
      row.admittedServerStub === undefined
        ? []
        : [[row.admittedServerStub.emittedName, row.admittedServerStub] as const],
    ),
  );
  const projectFileByPath = new Map(project?.files.map((file) => [file.path, file]));
  const knownPaths = new Set(projectFileByPath.keys());
  const retained = new Map<string, EmitRevisionInput>();
  for (const [path, rows] of declarations) {
    const pathImports = Object.freeze(imports.get(path) ?? []);
    const namespaceIds = new Set(
      pathImports.flatMap((table) =>
        table.entries.flatMap((entry) =>
          entry.target.kind === "project-namespace" ? [entry.target.namespaceId] : [],
        ),
      ),
    );
    const admittedServerRoots = new Map<string, AdmittedServerOperationStub>();
    const projectImportTargets = new Map<
      string,
      Readonly<{
        modulePath: string;
        exportName: string;
      }>
    >();
    const source = projectFileByPath.get(path);
    const sourceActionUses = Object.freeze(actionUses.get(path) ?? []);
    for (const binding of source?.imports ?? []) {
      if (!isProjectSpecifier(binding.specifier)) continue;
      const modulePath = resolveSpecifier(path, binding.specifier, knownPaths);
      if (modulePath !== null)
        projectImportTargets.set(
          binding.local,
          Object.freeze({
            modulePath,
            exportName: binding.imported,
          }),
        );
    }
    for (const [local, emittedName] of [
      ...(input.fileRemaps?.get(path) ?? []),
      ...(input.wrapRemaps?.get(path) ?? []),
    ]) {
      const stub = admittedStubByEmittedName.get(emittedName);
      if (stub !== undefined) admittedServerRoots.set(local, stub);
    }
    const rootedCallableKeys = new Set(
      [...admittedServerRoots.values()].map((stub) => stub.callableKey),
    );
    const fixedAdmittedServerUses = new Map<SlotId, readonly AdmittedServerOperationStub[]>();
    const managedActionUses = new Map<SlotId, AdmittedServerOperationStub>();
    for (const row of rows) {
      const authoredSlot = row.ownerAuthoredSlot ?? row.def;
      const authoredNode = (source === undefined ? [] : moduleStatements(source.nf)).find(
        (node) => authoredSlot === `${path}#${bindingName(node) ?? `${node.kind}:${node.id}`}`,
      );
      const managedActionUse =
        authoredNode !== undefined && isActionDecl(authoredNode)
          ? row.admittedServerUses?.[0]
          : undefined;
      if (managedActionUse !== undefined) managedActionUses.set(authoredSlot, managedActionUse);
      const fixed = Object.freeze(
        (row.admittedServerUses ?? []).filter(
          (stub) =>
            !rootedCallableKeys.has(stub.callableKey) &&
            stub.callableKey !== managedActionUse?.callableKey,
        ),
      );
      if (fixed.length > 0) fixedAdmittedServerUses.set(authoredSlot, fixed);
    }
    const partition = Object.freeze({
      ...input,
      declarations: Object.freeze(rows),
      generatedSourceSlots:
        input.authoredSourceMaps !== true
          ? undefined
          : new Set(
              rows.filter((row) => input.generatedSourceSlots?.has(row.def)).map((row) => row.def),
            ),
      sourceOrigins:
        input.authoredSourceMaps !== true
          ? undefined
          : new Map(
              rows.flatMap((row) => {
                const origins = input.sourceOrigins?.get(row.def);
                return origins === undefined ? [] : [[row.def, origins] as const];
              }),
            ),
      entry: rows[0]!.def,
      foreignSpecifiers:
        source === undefined
          ? input.foreignSpecifiers
          : Object.freeze(
              collectForeignSpecifiers(
                Object.freeze({
                  ...project!,
                  files: Object.freeze([source]),
                }),
                rows,
                input.barrels,
              ),
            ),
      droppedNames: Object.freeze(drops.get(path) ?? []),
      fileRemaps: new Map(input.fileRemaps?.has(path) ? [[path, input.fileRemaps.get(path)!]] : []),
      wrapRemaps: new Map(input.wrapRemaps?.has(path) ? [[path, input.wrapRemaps.get(path)!]] : []),
      componentRefs: new Map(
        input.componentRefs?.has(path) ? [[path, input.componentRefs.get(path)!]] : [],
      ),
      functionRefs: new Map(
        input.functionRefs?.has(path) ? [[path, input.functionRefs.get(path)!]] : [],
      ),
      managedQueryReads: Object.freeze(reads.get(path) ?? []),
      nativeRouterActionEmission:
        input.nativeRouterActionEmission === undefined
          ? undefined
          : Object.freeze({
              occurrenceIds: Object.freeze(sourceActionUses.map((row) => row.emissionOccurrenceId)),
              uses: sourceActionUses,
            }),
      authoredImportTables: pathImports,
      projectNamespaces: Object.freeze(
        [...namespaceIds].sort().flatMap((namespaceId) => {
          const row = namespaceById.get(namespaceId);
          return row === undefined ? [] : [row];
        }),
      ),
      nativeSingleFlightPublication:
        input.nativeSingleFlightPublication?.routerSlot !== undefined &&
        pathOf(input.nativeSingleFlightPublication.routerSlot) === path
          ? input.nativeSingleFlightPublication
          : undefined,
    });
    CLIENT_CLAIM_PARTITION_METADATA_V1.set(
      partition,
      Object.freeze({
        admittedServerRoots,
        fixedAdmittedServerUses,
        managedActionUses,
        projectImportTargets,
      }),
    );
    retained.set(path, partition);
  }
  CLIENT_CLAIM_PARTITION_INPUTS_V1.set(input, retained);
  return input;
}

/** Authenticated owner-addressed compiler metadata created with the complete cold input. */
export function clientClaimPartitionInputAtPathV1(
  input: EmitRevisionInput,
  path: string,
): EmitRevisionInput | undefined {
  const retained =
    CLIENT_CLAIM_PARTITION_INPUTS_V1.get(input) ??
    CLIENT_CLAIM_PARTITION_INPUTS_V1.get(retainClientClaimPartitionInputsV1(input));
  return retained?.get(path);
}

/**
 * Each installed named import the partition's barrel table maps, rebound to the root that defines
 * it (`import { Bell } from "@lucide/solid"` to `default` of `@lucide/solid/icons/bell`), so the
 * client's roster, printed imports and compile jobs name that root, and the SSR compile of this
 * project imports the same root from the server loader. Server code and interpreted units keep the
 * authored import.
 */
function barrelClientProjectV1(
  project: NormProject,
  barrels: EmitRevisionInput["barrels"],
): NormProject {
  if (barrels === undefined || barrels.size === 0) return project;
  let changed = false;
  const files = project.files.map((file) => {
    const rewritten = barrelClientFileV1(file, barrels);
    if (rewritten !== file) changed = true;
    return rewritten;
  });
  return changed ? Object.freeze({ ...project, files: Object.freeze(files) }) : project;
}

/** One file of `barrelClientProjectV1`: `file` itself when no binding names a barrel row. */
function barrelClientFileV1(file: NormFile, barrels: EmitRevisionInput["barrels"]): NormFile {
  if (
    barrels === undefined ||
    !file.imports.some((binding) => barrels.get(binding.specifier)?.has(binding.imported))
  )
    return file;
  return Object.freeze({
    ...file,
    imports: Object.freeze(
      file.imports.map((binding) => {
        const target = barrels.get(binding.specifier)?.get(binding.imported);
        return target === undefined
          ? binding
          : Object.freeze({ ...binding, specifier: target[0], imported: target[1] });
      }),
    ),
  });
}

/** Authored imports only: `barrelClientProjectV1` legitimately maps barrel names to these roots. */
function refuseInternalPartitionImportsV1(project: NormProject): void {
  for (const file of project.files) refuseInternalPartitionImportsOfFileV1(file);
}

/** One module's static and dynamic imports of an internal partition specifier (KST_UNLOADABLE_IMPORT_SPECIFIER). */
export function refuseInternalPartitionImportsOfFileV1(file: NormFile): void {
  const specifier = [
    ...file.imports.map((binding) => binding.specifier),
    ...dynamicImportSpecifiersV1(file.nf, file.nf),
  ].find(isInternalPartitionSpecifier);
  if (specifier !== undefined) {
    throw new ClientUnloadableSpecifierError(file.path as SlotId, specifier);
  }
}

/**
 * The server references a revision's client plans read: `supplied`, the admitted references, with
 * each inline query source the data artifact mints in its own module (one of `modulePaths`).
 * `supplied` is read only when the artifact has such a source.
 */
export function clientServerReferencesV1(input: {
  readonly supplied: AdmittedServerReferences | undefined;
  readonly artifactReferences: readonly AdmittedServerReferenceRecord[];
  readonly modulePaths: ReadonlySet<string>;
}): AdmittedServerReferences | undefined {
  const supplied = input.supplied;
  const candidates = input.artifactReferences.filter(
    (reference) =>
      reference.transport === "query" &&
      input.modulePaths.has(reference.modulePath) &&
      reference.exportName === nativeDirectiveBindingName(reference.callableId),
  );
  if (supplied === undefined || candidates.length === 0) return supplied;
  // A source that is also an operation already has its site's reference: the operation's.
  const suppliedCallables = new Set(supplied.references.map((row) => row.callableId));
  const inlineQueries = candidates.filter(
    (reference) => !suppliedCallables.has(reference.callableId),
  );
  return inlineQueries.length === 0
    ? supplied
    : Object.freeze({
        pins: supplied.pins,
        references: Object.freeze([...supplied.references, ...inlineQueries]),
        bindings: Object.freeze([
          ...supplied.bindings,
          ...inlineQueries.map((reference) =>
            Object.freeze({
              modulePath: reference.modulePath,
              exportName: reference.exportName,
              serverReferenceId: reference.serverReferenceId,
            }),
          ),
        ]),
        occurrences: Object.freeze([
          ...supplied.occurrences,
          ...inlineQueries.map((reference) =>
            Object.freeze({
              declarationId: reference.declarationId,
              ownerId: reference.serverReferenceId,
              occurrence: reference.declarationId,
              callableId: reference.callableId,
              operationVersion: reference.callableVersion,
            }),
          ),
        ]),
      });
}

/** Each query reference's callable key, by its reference id: a query stub names its source by it. */
export function querySourceKeysV1(
  references: readonly AdmittedServerReferenceRecord[],
): ReadonlyMap<string, string> {
  return new Map(
    references
      .filter((reference) => reference.transport === "query")
      .map((reference) => [reference.serverReferenceId, nativeCallableKeyOf(reference)] as const),
  );
}

/**
 * A Router preload owner in a planned module is one of that module's planned declarations: an
 * interpreted module's preload owner is planned nowhere else. `plannedSlotsOf` gives a planned
 * module's slots, and undefined for a module the caller does not plan.
 */
export function refuseUnplannedPreloadOwnersV1(
  preloadCalls: NativeRouterTreeProjectionInput["emission"]["preloadCalls"],
  plannedSlotsOf: (path: string) => ReadonlySet<string> | undefined,
): void {
  for (const preload of preloadCalls) {
    const slots = plannedSlotsOf(preload.ownerSlot.slice(0, preload.ownerSlot.lastIndexOf("#")));
    if (slots !== undefined && !slots.has(preload.ownerSlot)) {
      throw new ClientCompileError(
        preload.ownerSlot,
        "transform",
        `native Router preload ${JSON.stringify(preload.queryUseSiteId)} has no emitted declaration`,
      );
    }
  }
}

/**
 * The project a client compile compiles: the file-route client projection, then the barrel
 * projection. A function of the source, `routing` and the library's barrel table.
 */
export function clientCompiledProjectV1(
  project: NormProject,
  routing: RoutingConfigurationV1 | undefined,
  barrels: EmitRevisionInput["barrels"],
): NormProject {
  return barrelClientProjectV1(fileRouteClientProjectV1(project, routing), barrels);
}

/**
 * The Router tree rows a claim partition's declarations print: the emission's owner, synthetic
 * root, component column and file pages, and the route roster. The emission's query references
 * enter only through the owner's module plan inputs; its preload calls and authored route and
 * preload slots, and the tree's reads, active view and rosters, are only checked.
 */
export type ClaimPartitionNativeTreeV1 = Readonly<{
  emission: Pick<
    NativeRouterTreeProjectionInput["emission"],
    "owner" | "syntheticRoot" | "components" | "filePages"
  >;
  routes: NativeRouterTreeProjectionInput["routes"];
}>;

/** What `claimPartitionNativeInputsV1` reads: the native fields of `clientInputForRevision`'s input. */
export interface ClaimPartitionNativeCurrentV1 {
  /** The compiled project (`clientCompiledProjectV1`): the owner's one file for an addressed compile. */
  readonly project: NormProject;
  /** Read for its paths only: an inline query source minted in one of them joins the references. */
  readonly verificationProject: NormProject;
  /** Resolved project imports and the entry; a generated Router entry replaces `entry`. */
  readonly compilationFacts: ClientOwnerCompilationFactsV1;
  readonly projectId: string;
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly nativeRouterQueries?: NativeRouterQueryCensusInput;
  readonly nativeRouterTree?: NativeRouterTreeProjectionInput;
  readonly nativeQueryReferences?: readonly NativeRouterQueryReferenceEmissionInput[];
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  readonly nativeRouterActionEmission?: NativeRouterActionEmissionProjectionInput;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  readonly admittedEntityNames?: readonly string[];
}

/**
 * The native values a claim partition's lane input reads (`claimPartitionNativeInputsV1`).
 * `clientInputForRevision` reads the Router tree, the data delivery rows and every owner-scoped
 * native row through this value; its other native reads only check.
 */
export interface ClaimPartitionNativeInputsV1 {
  readonly tree: ClaimPartitionNativeTreeV1 | undefined;
  /** The generated Router entry, else `compilationFacts.entry`. */
  readonly entryCarrier: SlotId;
  /**
   * Each compiled module's plan input: the reference, directive, action-root, query, census,
   * route-component and entity rows its declarations bind (`clientModulePlanInputsV1`).
   */
  readonly planInputs: ReadonlyMap<string, ClientModulePlanInputV1>;
  /** The owner's census read plans, before their printed line offsets; undefined without a census. */
  readonly queryReadPlans: readonly ManagedQueryReadPlan[] | undefined;
  /** The delivery rows of the owner's reads (`queryReadPlans`). */
  readonly activeKeyDelivery: NativeActiveKeyDeliveryInput | undefined;
  readonly singleFlightPublication: NativeSingleFlightPublicationPlan | undefined;
  /** The owner's Router action uses and their occurrence ids. */
  readonly actionEmission: NativeRouterActionEmissionProjectionInput | undefined;
}

/**
 * The native values the lane input of `ownerPath`'s claim partition reads: the Router tree's
 * emission and routes; the active-key delivery and single-flight publication, derived from the
 * data operations artifact and the census; and the rows scoped to `ownerPath` (its module plan
 * inputs, census read plans and Router action uses). `ownerPath` undefined: every module of
 * `current.project` (a complete compile).
 *
 * It reads row contents only and admits nothing: the lane admits the same rows before it reads
 * this value, so a caller may key a partition on it (`claimPartitionNativeInputsTextV1`) without
 * running the lane. Deriving the delivery and the publication refuses a disagreement, as the lane
 * does.
 *
 * `keepDataRows`: the caller vouches that `current.nativeRouterQueries` is deeply frozen. The read
 * plans, delivery and publication are then taken from the last such call when its census and data
 * operations artifact are the same objects and its other inputs equal (one entry; the artifact is
 * a detached frozen copy by admission).
 */
export function claimPartitionNativeInputsV1(
  current: ClaimPartitionNativeCurrentV1,
  ownerPath: string | undefined,
  keepDataRows = false,
): ClaimPartitionNativeInputsV1 {
  const inOwner = (slot: string): boolean =>
    ownerPath === undefined || slot.slice(0, slot.lastIndexOf("#")) === ownerPath;
  const sourceTree = current.nativeRouterTree;
  const tree: ClaimPartitionNativeTreeV1 | undefined =
    sourceTree === undefined
      ? undefined
      : Object.freeze({
          emission: Object.freeze({
            owner: sourceTree.emission.owner,
            syntheticRoot: sourceTree.emission.syntheticRoot,
            components: sourceTree.emission.components,
            ...(sourceTree.emission.filePages === undefined
              ? {}
              : { filePages: sourceTree.emission.filePages }),
          }),
          routes: sourceTree.routes,
        });
  const entryCarrier = (nativeRouteGeneratedEntrySlotV1(tree?.emission.owner) ??
    current.compilationFacts.entry) as SlotId;
  const operations =
    current.nativeSolidDataOperations === undefined
      ? undefined
      : nativeSolidDataOperationsOf(current.nativeSolidDataOperations);
  const census = current.nativeRouterQueries;
  const references = clientServerReferencesV1({
    supplied: current.admittedServerReferences,
    artifactReferences: operations?.serverReferences ?? [],
    modulePaths: new Set(current.verificationProject.files.map((file) => file.path)),
  });
  const planInputs = clientModulePlanInputsV1({
    project: current.project,
    resolvedProjectSpecifiers: current.compilationFacts.resolvedProjectSpecifiers,
    routing: current.routing,
    admitted: references,
    census,
    managedActions: current.nativeRouterActions,
    nativeRouterTree: tree,
    queryReferences: sourceTree?.emission.queryReferences ?? current.nativeQueryReferences ?? [],
    admittedEntityNames: current.admittedEntityNames ?? [],
    querySourceKeys: querySourceKeysV1([
      ...(operations?.serverReferences ?? []),
      ...(references?.references ?? []),
    ]),
  });
  const artifact = current.nativeSolidDataOperations;
  const authoredRouterSlot = nativeRouteAuthoredRouterSlotV1(tree?.emission.owner);
  const deriveDataRows = (): ClaimPartitionDataRowsV1 => {
    const plans = census === undefined ? undefined : planManagedQueryReads(census).plans;
    const queryReadPlans =
      plans === undefined
        ? undefined
        : ownerPath === undefined
          ? plans
          : Object.freeze(plans.filter((plan) => inOwner(plan.ownerSlot)));
    // A partition that carries the Router tree derives the delivery of every read of the project
    // (the single-flight publication checks it whole); another, of its own reads. The partition's
    // printed reads carry only its own reads' rows: another module's read ids name positions in
    // that module.
    const projectDelivery =
      artifact === undefined
        ? undefined
        : deriveNativeActiveKeyDelivery({
            artifact,
            managedQueryReads:
              tree !== undefined && plans !== undefined
                ? plans
                : (queryReadPlans ?? Object.freeze([])),
            censusQueries: census?.queries ?? Object.freeze([]),
            ...(ownerPath === undefined || tree !== undefined ? {} : { ownerPath }),
          });
    const ownerSites =
      ownerPath === undefined
        ? undefined
        : new Set(queryReadPlans?.map((plan) => plan.queryUseSiteId));
    const activeKeyDelivery =
      projectDelivery === undefined || ownerSites === undefined
        ? projectDelivery
        : Object.freeze({
            ...projectDelivery,
            reads: Object.freeze(
              projectDelivery.reads.filter((read) => ownerSites.has(read.queryUseSiteId)),
            ),
          });
    const singleFlightPublication =
      artifact === undefined || projectDelivery === undefined || tree === undefined
        ? undefined
        : deriveNativeSingleFlightPublication({
            artifact,
            activeKeyDelivery: projectDelivery,
            routerSlot: authoredRouterSlot ?? `${current.projectId}#native-router-root`,
            ...(authoredRouterSlot === undefined ? {} : { renderedBy: entryCarrier }),
          });
    return { queryReadPlans, activeKeyDelivery, singleFlightPublication };
  };
  // Every other input the rows read: the owner, the tree's presence and owner, the project id and
  // the entry carrier.
  const keptTail = JSON.stringify([
    ownerPath ?? null,
    tree !== undefined,
    authoredRouterSlot ?? null,
    current.projectId,
    entryCarrier,
  ]);
  const kept = LAST_CLAIM_PARTITION_DATA_ROWS;
  let dataRows: ClaimPartitionDataRowsV1;
  if (
    keepDataRows &&
    kept !== undefined &&
    kept.census === census &&
    kept.artifact === artifact &&
    kept.tail === keptTail
  ) {
    dataRows = kept.rows;
    if (reuseAssertEnabled() && JSON.stringify(deriveDataRows()) !== JSON.stringify(dataRows)) {
      throw new Error(
        "kept claim partition data rows differ from a cold derivation (KARST_REUSE_ASSERT)",
      );
    }
  } else {
    dataRows = deriveDataRows();
    if (keepDataRows && census !== undefined && artifact !== undefined) {
      LAST_CLAIM_PARTITION_DATA_ROWS = { census, artifact, tail: keptTail, rows: dataRows };
    }
  }
  const { queryReadPlans, activeKeyDelivery, singleFlightPublication } = dataRows;
  const emission = current.nativeRouterActionEmission;
  const ownerUses = emission?.uses.filter((row) => inOwner(row.ownerSlot));
  const ownerOccurrences = new Set(ownerUses?.map((row) => row.emissionOccurrenceId));
  const actionEmission =
    emission === undefined
      ? undefined
      : Object.freeze({
          occurrenceIds:
            ownerPath === undefined
              ? emission.occurrenceIds
              : Object.freeze(emission.occurrenceIds.filter((id) => ownerOccurrences.has(id))),
          uses: Object.freeze(ownerUses!),
        });
  return Object.freeze({
    tree,
    entryCarrier,
    planInputs,
    queryReadPlans,
    activeKeyDelivery,
    singleFlightPublication,
    actionEmission,
  });
}

type ClaimPartitionDataRowsV1 = Pick<
  ClaimPartitionNativeInputsV1,
  "queryReadPlans" | "activeKeyDelivery" | "singleFlightPublication"
>;

/** The last kept call's data rows (`claimPartitionNativeInputsV1`'s `keepDataRows`). */
let LAST_CLAIM_PARTITION_DATA_ROWS:
  | Readonly<{
      census: NativeRouterQueryCensusInput;
      artifact: AdmittedNativeSolidDataOperationsArtifact;
      tail: string;
      rows: ClaimPartitionDataRowsV1;
    }>
  | undefined;

/**
 * Canonical text of a claim partition's native inputs, for a reuse key. A plan input's module is
 * its path, NF id and imports, as an interpreted transport contribution is keyed
 * (`contributionKeyOf`).
 */
export function claimPartitionNativeInputsTextV1(native: ClaimPartitionNativeInputsV1): string {
  return JSON.stringify([
    native.tree ?? null,
    native.entryCarrier,
    [...native.planInputs].map(([path, input]) => [
      path,
      {
        ...input,
        file: [input.file.path, input.file.nf.id, input.file.imports],
      },
    ]),
    native.queryReadPlans ?? null,
    native.activeKeyDelivery ?? null,
    native.singleFlightPublication ?? null,
    native.actionEmission ?? null,
  ]);
}

export function clientInputForRevision(authored: {
  readonly authoredSourceMaps?: boolean;
  /**
   * SSR with the ESM client: islands are server-rendered and serve no project namespace, so no
   * import statement's project target joins a computed-import table (cold facts only).
   */
  readonly serverRenderedIslands?: boolean;
  /** The library partition's barrel table (`barrelClientProjectV1`). */
  readonly barrels?: EmitRevisionInput["barrels"];
  /** `execution.attachmentHooks`. */
  readonly attachmentHooks?: boolean;
  /** `execution.runtimeTracking`; absent means on. */
  readonly runtimeTracking?: boolean;
  readonly project: NormProject;
  /** Complete verified successor roster from the sole service canonical-roster producer. */
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  /** Current normalized native/reference closure; its declarations are verified but not compiled. */
  readonly verificationProject?: NormProject;
  /** When present, compile only `project`'s exact current owner using these addressed targets. */
  readonly ownerCompilationFacts?: ClientOwnerCompilationFactsV1;
  readonly projectId: string;
  readonly preferredModule?: string;
  /** The admission configuration's `routing`: file pages are never the client entry. */
  readonly routing: RoutingConfigurationV1 | undefined;
  readonly authenticatedModules?: EmitRevisionInput["authenticatedModules"];
  readonly admittedServerReferences?: AdmittedServerReferences;
  readonly nativeRouterQueries?: EmitRevisionInput["nativeRouterQueries"];
  readonly nativeRouterTree?: NativeRouterTreeProjectionInput;
  /**
   * A route-less current owner's query-reference rows for its own query
   * declarations, in place of the Router tree it cannot admit.
   */
  readonly nativeQueryReferences?: readonly NativeRouterQueryReferenceEmissionInput[];
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  readonly nativeRouterActionEmission?: NativeRouterActionEmissionProjectionInput;
  readonly nativeRouterActions?: NativeRouterActionProjectionInput;
  /** Exact entity names carried by the already-admitted complete server artifact. */
  readonly admittedEntityNames?: readonly string[];
  /**
   * Wrap the executable entry in the generated `karst/helm` root.
   * Off unless the project service's production composition selects it.
   */
  readonly helmRoot?: boolean;
  /** A restart restore attempt's guard: the Router route correspondence check is skipped. */
  readonly restoreGuard?: ClientRestoreGuardV1;
  /** Given a complete compile's module plan inputs and plans (`InterpretedClientContributionsV1`). */
  readonly modulePlans?: (plans: ClientModulePlansV1) => void;
  /**
   * An addressed carrier's `claimPartitionNativeInputsV1` over these same inputs, which its key
   * derived; the lane reads it instead of deriving it again.
   */
  readonly claimPartitionNative?: ClaimPartitionNativeInputsV1;
}): EmitRevisionInput {
  workCount("client-input.revision");
  const project = clientCompiledProjectV1(authored.project, authored.routing, authored.barrels);
  const input = project === authored.project ? authored : Object.freeze({ ...authored, project });
  const authoredSiteRoster =
    input.authoredSiteRoster === undefined
      ? undefined
      : validateAuthoredSiteRoster(input.authoredSiteRoster);
  const verificationProject = input.verificationProject ?? authored.project;
  if (input.ownerCompilationFacts !== undefined && input.project.files.length !== 1) {
    throw new ClientCompileError(
      "<project>" as SlotId,
      "transform",
      "current owner compilation requires exactly one normalized owner file",
    );
  }
  const nativeSolidDataOperations =
    input.nativeSolidDataOperations === undefined
      ? undefined
      : nativeSolidDataOperationsOf(input.nativeSolidDataOperations);
  if (nativeSolidDataOperations !== undefined) {
    // Nominal check happens before any partial compiler lane is consulted.
    void nativeSolidDataOperations;
  }
  const managed =
    input.nativeRouterQueries === undefined
      ? undefined
      : planManagedQueryReads(input.nativeRouterQueries);
  // After the census check: a hostile census is refused before any read of the project.
  refuseInternalPartitionImportsV1(authored.project);
  const nativeRouterTree =
    input.nativeRouterTree === undefined
      ? undefined
      : managed === undefined
        ? (() => {
            throw new ClientCompileError(
              "<project>" as SlotId,
              "transform",
              "native Router tree requires the admitted native query census",
            );
          })()
        : (() => {
            verifyNativeRouterRouteCorrespondenceUnlessGuardedV1(
              verificationProject,
              input.nativeRouterTree!,
              input.restoreGuard,
            );
            return admitNativeRouterTreeProjection(
              verificationProject,
              managed.census,
              input.nativeRouterTree!,
              input.preferredModule,
              input.routing,
            );
          })();
  if (
    input.nativeQueryReferences !== undefined &&
    (managed === undefined || nativeRouterTree !== undefined)
  ) {
    throw new ClientCompileError(
      "<project>" as SlotId,
      "transform",
      "native query references require the query census and replace the Router tree",
    );
  }
  // A route-less owner's query rows are checked here; the projection below reads them.
  if (nativeRouterTree === undefined && input.nativeQueryReferences !== undefined)
    admitNativeQueryReferences(
      managed!.census,
      input.nativeQueryReferences,
      new Set(input.project.files.map((file) => file.path)),
    );
  const entryCarrier =
    nativeRouteGeneratedEntrySlotV1(nativeRouterTree?.emission.owner) ??
    input.ownerCompilationFacts?.entry ??
    // The complete project's ladder: a compiled subset (server-only modules omitted) selects the
    // entry every other consumer of the revision selects.
    resolveClientEntry(verificationProject, input.preferredModule, input.routing).slot;
  const suppliedCompilationFacts =
    input.ownerCompilationFacts ??
    coldClientCompilationFactsV1(
      input.project,
      entryCarrier,
      nativeRouteAuthoredRouterSlotV1(nativeRouterTree?.emission.owner),
      input.serverRenderedIslands === true,
    );
  const compilationFacts =
    suppliedCompilationFacts.entry === entryCarrier
      ? suppliedCompilationFacts
      : Object.freeze({ ...suppliedCompilationFacts, entry: entryCarrier });
  // Checked here; the projection below selects the owner's uses. Admission also records each
  // use's occurrence path in its declaration (read by the reprint below), a function of the row and
  // its owner's NF.
  const admittedActionUses = new Map(
    (input.nativeRouterActionEmission === undefined
      ? []
      : admitNativeRouterActionEmission(verificationProject, input.nativeRouterActionEmission).uses
    ).map((row) => [row.emissionOccurrenceId, row] as const),
  );
  const managedActions =
    input.nativeRouterActions === undefined
      ? undefined
      : admitNativeRouterActionProjection(verificationProject, input.nativeRouterActions);
  // An addressed owner verifies only the modules of its closure.
  const completeReferences = clientServerReferencesV1({
    supplied: input.admittedServerReferences,
    artifactReferences: nativeSolidDataOperations?.serverReferences ?? [],
    modulePaths: new Set(verificationProject.files.map((file) => file.path)),
  });
  const deferredAction =
    managedActions === undefined
      ? nativeServerDeclarations(input.project, "RouterServerActionDecl")[0]
      : undefined;
  if (deferredAction !== undefined) {
    throw new ClientCompileError(
      `${deferredAction.path}#${bindingName(deferredAction.node) ?? deferredAction.node.id}` as SlotId,
      "transform",
      "native Router server action requires the authenticated T4B action projection",
    );
  }
  const admitted =
    completeReferences === undefined
      ? undefined
      : admitServerReferences(
          verificationProject,
          input.projectId,
          completeReferences,
          managedActions,
        );
  const projectedQuerySlots = new Set(
    (managed?.census.queries ?? [])
      .filter((query) => query.declarationOccurrencePath === undefined)
      .map((query) => `${query.modulePath}#${query.exportName}`),
  );
  // A component-scoped declaration has no module slot; the census places it by occurrence.
  const nestedQueryDeclarations = new Set(
    (managed?.census.queries ?? []).flatMap((query) => {
      if (query.declarationOccurrencePath === undefined) return [];
      const file = input.project.files.find((candidate) => candidate.path === query.modulePath);
      const node =
        file === undefined
          ? undefined
          : nodeAtPath(file.nf, query.declarationOccurrencePath.split(".").slice(1).map(Number));
      return node === undefined ? [] : [node];
    }),
  );
  for (const query of nativeServerDeclarations(input.project, "RouterServerQueryDecl")) {
    const name = bindingName(query.node);
    const queryCall = RouterServerQueryDecl.is(query.node)
      ? RouterServerQueryDecl.call(query.node)
      : undefined;
    const querySource =
      queryCall !== undefined && Call.is(queryCall) && Call.argCount(queryCall) > 0
        ? Call.arg(queryCall, 0)
        : undefined;
    const privateDirective = inlineServerFunctionSitesOf(
      input.project.files.find((file) => file.path === query.path)!.nf,
      query.path,
    ).some(
      (site) =>
        site.declarationId === querySource?.id &&
        admitted?.references.some(
          (reference) =>
            reference.transport === "query" &&
            reference.declarationId === site.declarationId &&
            reference.callableId === nativeDirectiveFunctionId(site.subject),
        ) === true,
    );
    if (
      (name === undefined || !projectedQuerySlots.has(`${query.path}#${name}`)) &&
      !nestedQueryDeclarations.has(query.node) &&
      !privateDirective
    ) {
      throw new ClientCompileError(
        `${query.path}#${name ?? query.node.id}` as SlotId,
        "transform",
        "native Router server query requires the authenticated T3B query census",
      );
    }
  }
  for (const root of managedActions?.roots ?? []) {
    const reference = admitted?.references.filter(
      (row) => row.serverReferenceId === root.serverReferenceId,
    );
    if (reference?.length !== 1 || reference[0]!.declarationId !== root.sourceDeclarationId) {
      throw new ClientCompileError(
        `${root.modulePath}#${root.exportName}` as SlotId,
        "transform",
        `managed Router action ${JSON.stringify(root.actionProjectionId)} does not join its admitted source reference`,
      );
    }
  }
  // An addressed owner compile emits only the reads its own file carries. A generated Router
  // owner still checks and publishes the complete single-flight roster from the complete census;
  // delivery rows carry query identities, not printed coordinates, so other owners' plans need no
  // offset.
  const ownerPath =
    input.ownerCompilationFacts === undefined ? undefined : input.project.files[0]!.path;
  // Every native row the lane input below is printed or planned from, it reads through this
  // projection, so a key over the projection covers them (carrier partition reuse,
  // `clientClaimPartitionCarrierKeyV1` in `@karst/authoring`). The other native reads only check:
  // - the census admission (`planManagedQueryReads`), the tree's route correspondence against
  //   `verificationProject` and its admission, the route-less query rows' admission;
  // - the action emission admission (it also records each use's occurrence path in its
  //   declaration, which the reprint below reads: a function of the row and its owner's NF) and
  //   the action projection admission;
  // - the reference admission (`admitServerReferences`: identities against `pins.activationId`,
  //   declarations and bindings against `verificationProject`; `pins.programId` is only checked);
  // - the query declaration check against the census and the action root join;
  // - the entry ladder over `verificationProject` (a complete compile only: an addressed owner
  //   takes `ownerCompilationFacts.entry`);
  // - below, the preload owner check over the tree's preload calls.
  // The admitted tree, census, action projection and the artifact's server identities also fill
  // `nativeRouterTree`, `nativeRouterQueries`, `managedRouterActions` and
  // `nativeServerIdentities` below. A claim partition's emission reads none of them
  // (`emitClaimPartition`, `compiledClientOwnerV1`); the complete compile, the SSR compile and the
  // interpreted transport check do.
  const native =
    input.claimPartitionNative ??
    claimPartitionNativeInputsV1(
      {
        project: input.project,
        verificationProject,
        compilationFacts,
        projectId: input.projectId,
        routing: input.routing,
        ...(input.admittedServerReferences === undefined
          ? {}
          : { admittedServerReferences: input.admittedServerReferences }),
        ...(input.nativeRouterQueries === undefined
          ? {}
          : { nativeRouterQueries: input.nativeRouterQueries }),
        ...(input.nativeRouterTree === undefined
          ? {}
          : { nativeRouterTree: input.nativeRouterTree }),
        ...(input.nativeQueryReferences === undefined
          ? {}
          : { nativeQueryReferences: input.nativeQueryReferences }),
        ...(input.nativeSolidDataOperations === undefined
          ? {}
          : { nativeSolidDataOperations: input.nativeSolidDataOperations }),
        ...(input.nativeRouterActionEmission === undefined
          ? {}
          : { nativeRouterActionEmission: input.nativeRouterActionEmission }),
        ...(input.nativeRouterActions === undefined
          ? {}
          : { nativeRouterActions: input.nativeRouterActions }),
        ...(input.admittedEntityNames === undefined
          ? {}
          : { admittedEntityNames: input.admittedEntityNames }),
      },
      ownerPath,
    );
  const collected = collectDeclarations(
    input.project,
    authoredSiteRoster,
    native.planInputs,
    native.tree,
    input.authoredSourceMaps === true,
  );
  const emittedDeclarationSlots = new Set(
    collected.declarations.map((declaration) => declaration.def),
  );
  // A partition compiles some modules: each preload owner it compiles emits its declaration.
  const compiledPaths = new Set(input.project.files.map((file) => file.path));
  refuseUnplannedPreloadOwnersV1(nativeRouterTree?.emission.preloadCalls ?? [], (path) =>
    compiledPaths.has(path) ? emittedDeclarationSlots : undefined,
  );
  const emittedOf = new Map<string, string>();
  for (const [path, remaps] of collected.fileRemaps) {
    for (const [authored, emitted] of remaps) emittedOf.set(`${path}#${authored}`, emitted);
  }
  for (const [path, remaps] of collected.wrapRemaps) {
    for (const [authored, emitted] of remaps) emittedOf.set(`${path}#${authored}`, emitted);
  }
  const imports = importPlans(
    input.project,
    input.projectId,
    emittedOf,
    input.authenticatedModules,
    compilationFacts,
  );
  const declarationBySlot = new Map(
    collected.declarations.map((declaration) => [declaration.def, declaration]),
  );
  const rawManagedQueryReads =
    native.queryReadPlans === undefined
      ? undefined
      : Object.freeze(
          native.queryReadPlans.map((plan) => {
            const lineOffset = collected.lineOffsetBySlot.get(plan.ownerSlot);
            if (lineOffset === undefined) {
              throw new ClientCompileError(
                plan.ownerSlot,
                "transform",
                `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has no client declaration`,
              );
            }
            // A server source replaced by its stub moves the reads after it: print them again.
            const owner = declarationBySlot.get(plan.ownerSlot);
            const projected =
              owner === undefined ? undefined : CLIENT_PROJECTED_DECLARATION.get(owner);
            return offsetManagedQueryReadPlan(
              projected === undefined || !SOURCE_PROJECTION_GAPS.has(projected)
                ? plan
                : projectedManagedQueryRead(
                    plan,
                    projected,
                    CLIENT_PROJECTED_SPECIFIERS.get(owner!)!,
                  ),
              lineOffset,
            );
          }),
        );
  const nativeActiveKeyDelivery = native.activeKeyDelivery;
  const generatedRootSlot = `${input.projectId}#native-router-root` as SlotId;
  const managedQueryReads =
    rawManagedQueryReads === undefined
      ? undefined
      : nativeActiveKeyDelivery === undefined
        ? rawManagedQueryReads
        : attachNativeActiveKeyDelivery(rawManagedQueryReads, nativeActiveKeyDelivery);
  const nativeSingleFlightPublication = native.singleFlightPublication;
  if (managedQueryReads !== undefined) {
    const entrySlots = new Set(
      collected.declarations
        .filter((decl) => decl.placement !== "scope" && decl.placement !== "initializer")
        .map((decl) => decl.def),
    );
    for (const plan of managedQueryReads) {
      if (!entrySlots.has(plan.ownerSlot)) {
        throw new ClientCompileError(
          plan.ownerSlot,
          "transform",
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has no client declaration`,
        );
      }
    }
  }
  const nativeRouterActionEmission =
    native.actionEmission === undefined
      ? undefined
      : Object.freeze({
          occurrenceIds: native.actionEmission.occurrenceIds,
          uses: Object.freeze(
            native.actionEmission.uses.map((use) => {
              const row = admittedActionUses.get(use.emissionOccurrenceId)!;
              const lineOffset = collected.lineOffsetBySlot.get(row.ownerSlot);
              const declaration = collected.declarations.find(
                (candidate) => candidate.def === row.ownerSlot,
              );
              if (lineOffset === undefined) {
                throw new ClientCompileError(
                  row.ownerSlot,
                  "transform",
                  `injected native Router action occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no client declaration`,
                );
              }
              if (declaration === undefined) {
                throw new ClientCompileError(
                  row.ownerSlot,
                  "transform",
                  `injected native Router action occurrence ${JSON.stringify(row.emissionOccurrenceId)} has no emitted owner`,
                );
              }
              const projected = CLIENT_PROJECTED_DECLARATION.get(declaration);
              if (projected !== undefined) {
                const record = projectedNativeRouterActionUseRecord(
                  row,
                  projected,
                  CLIENT_PROJECTED_SPECIFIERS.get(declaration)!,
                );
                return Object.freeze({
                  ...row,
                  printed: Object.freeze({
                    ...record,
                    startLine: record.startLine + lineOffset,
                    endLine: record.endLine + lineOffset,
                  }),
                });
              }
              return rebaseNativeRouterActionUse(row, lineOffset, declaration.source);
            }),
          ),
        });
  // An authored Router is rendered by the authored entry; only a generated root is generated.
  const tree = native.tree;
  const generatedRoot =
    tree !== undefined && nativeRouteAuthoredRouterSlotV1(tree.emission.owner) === undefined;
  const routedDeclarations = !generatedRoot
    ? collected.declarations
    : Object.freeze([
        ...collected.declarations,
        generatedRootInitializer(
          native.entryCarrier,
          generatedRootSlot,
          tree.routes.find((route) => route.parentRouteId === undefined)!.routeId,
        ),
      ]);
  const routedEntry = generatedRoot ? generatedRootSlot : native.entryCarrier;
  const helmRootSlot = `${input.projectId}#${HELM_ROOT_NAME}` as SlotId;
  const rawDeclarations =
    input.helmRoot !== true
      ? routedDeclarations
      : admitGeneratedRootOrder({
          declarations: Object.freeze([
            ...routedDeclarations,
            helmRootInitializer(routedEntry, helmRootSlot),
          ]),
          routerRootSlot: generatedRootSlot,
          helmRootSlot,
          routedEntry,
          entryCarrier: native.entryCarrier,
        });
  const entry = input.helmRoot === true ? helmRootSlot : routedEntry;
  const foreignSpecifiers = new Set(
    collectForeignSpecifiers(input.project, rawDeclarations, input.barrels),
  );
  const grouped = groupModuleScopeDeclarations(
    input.project,
    compilationFacts,
    rawDeclarations,
    collected.lineOffsetBySlot,
    collected.plans,
    input.authoredSourceMaps === true,
  );
  const declarations = grouped.declarations;
  const groupedActionEmission =
    nativeRouterActionEmission === undefined
      ? undefined
      : Object.freeze({
          ...nativeRouterActionEmission,
          uses: Object.freeze(
            nativeRouterActionEmission.uses.map((row) => {
              const position = grouped.actionOwnerPositions.get(row.ownerSlot);
              if (position === undefined) return row;
              return Object.freeze({
                ...row,
                ownerSlot: position.ownerSlot,
                printed: Object.freeze({
                  ...row.printed,
                  startLine: row.printed.startLine + position.lineShift,
                  endLine: row.printed.endLine + position.lineShift,
                }),
              });
            }),
          ),
        });
  // An authored Router is a component: its module's own tags read its slot, as importers do.
  const authoredRouterSlot = nativeRouteAuthoredRouterSlotV1(tree?.emission.owner);
  const resolvedProjectEntrySlots = Object.freeze(
    [
      ...new Set([
        ...compilationFacts.resolvedProjectSpecifiers.flatMap((resolution) =>
          resolution.exports.flatMap((target) =>
            target.targetPlacement === "entry" ? [target.targetSlot] : [],
          ),
        ),
        ...(authoredRouterSlot === undefined ? [] : [authoredRouterSlot]),
      ]),
    ].sort(canonicalBytewiseCompare),
  );
  if (tree !== undefined) foreignSpecifiers.add("@solidjs/router");
  if (input.helmRoot === true) foreignSpecifiers.add(HELM_ROOT_SPECIFIER);
  if (ownerPath === undefined)
    input.modulePlans?.(Object.freeze({ inputs: native.planInputs, plans: collected.plans }));
  return retainClientClaimPartitionInputsV1(
    {
      authoredSourceMaps: input.authoredSourceMaps === true,
      ...(input.barrels === undefined ? {} : { barrels: input.barrels }),
      ...(input.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
      ...(input.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
      projectId: input.projectId,
      ...(authoredSiteRoster === undefined ? {} : { authoredSiteRoster }),
      ...(resolvedProjectEntrySlots.length === 0 ? {} : { resolvedProjectEntrySlots }),
      declarations,
      generatedSourceSlots:
        input.authoredSourceMaps !== true
          ? undefined
          : new Set(
              declarations
                .filter((row) => GENERATED_CLIENT_DECLARATIONS.has(row))
                .map((row) => row.def),
            ),
      sourceOrigins:
        input.authoredSourceMaps !== true
          ? undefined
          : new Map(
              declarations.flatMap((row) => {
                const origins = CLIENT_SOURCE_ORIGINS.get(row);
                return origins === undefined ? [] : [[row.def, origins] as const];
              }),
            ),
      entry,
      entryCarrier: native.entryCarrier,
      foreignSpecifiers: [...foreignSpecifiers].sort(),
      droppedNames: collected.droppedNames,
      fileRemaps: collected.fileRemaps,
      wrapRemaps: collected.wrapRemaps,
      componentRefs: collected.componentRefs,
      functionRefs: collected.functionRefs,
      authoredImportTables: imports.authoredImportTables,
      projectNamespaces: imports.projectNamespaces,
      authenticatedModules: input.authenticatedModules,
      ...(nativeSolidDataOperations === undefined
        ? {}
        : { nativeServerIdentities: nativeServerIdentitiesV1(nativeSolidDataOperations) }),
      ...(groupedActionEmission === undefined
        ? {}
        : { nativeRouterActionEmission: groupedActionEmission }),
      ...(nativeRouterTree === undefined ? {} : { nativeRouterTree }),
      ...(nativeActiveKeyDelivery === undefined ? {} : { nativeActiveKeyDelivery }),
      ...(nativeSingleFlightPublication === undefined ? {} : { nativeSingleFlightPublication }),
      ...(managedActions === undefined ? {} : { managedRouterActions: managedActions }),
      ...(managed === undefined
        ? {}
        : {
            nativeRouterQueries: managed.census,
            managedQueryReads,
          }),
    },
    input.project,
  );
}

/** A complete compile's module plan inputs and the plans derived from them, by module path. */
export type ClientModulePlansV1 = Readonly<{
  inputs: ReadonlyMap<string, ClientModulePlanInputV1>;
  plans: ReadonlyMap<string, ClientModulePlanV1>;
}>;

/**
 * Build the current source owner and any generated linker owners derived from
 * its exact current native projections. A server/entity-only module has no
 * client partition and returns undefined.
 */
export function clientClaimPartitionInputForCurrentFileV1(
  before: Pick<
    EmitRevisionInput,
    | "projectId"
    | "authenticatedModules"
    | "authoredSourceMaps"
    | "attachmentHooks"
    | "runtimeTracking"
    | "barrels"
  >,
  file: NormFile,
  current: Readonly<{
    project: NormProject;
    preferredModule?: string;
    /** The admission configuration's `routing`. */
    routing: RoutingConfigurationV1 | undefined;
    verificationProject?: NormProject;
    ownerCompilationFacts: ClientOwnerCompilationFactsV1;
    admittedServerReferences?: AdmittedServerReferences;
    nativeRouterQueries?: EmitRevisionInput["nativeRouterQueries"];
    nativeRouterTree?: NativeRouterTreeProjectionInput;
    nativeQueryReferences?: readonly NativeRouterQueryReferenceEmissionInput[];
    nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
    nativeRouterActionEmission?: NativeRouterActionEmissionProjectionInput;
    nativeRouterActions?: NativeRouterActionProjectionInput;
    admittedEntityNames: readonly string[];
    authoredSiteRoster?: AuthoredSiteRoster;
    /** Emit the generated Helm root; set only when this compile replaces generated owners. */
    helmRoot?: boolean;
    /** The carrier key's projection over these inputs (`clientInputForRevision`). */
    claimPartitionNative?: ClaimPartitionNativeInputsV1;
  }>,
): EmitRevisionInput | undefined {
  const currentFile = current.project.files[0];
  if (
    current.project.files.length !== 1 ||
    currentFile === undefined ||
    currentFile !== file ||
    currentFile.path !== file.path
  ) {
    throw new ClientCompileError(
      file.path as SlotId,
      "transform",
      "current owner compiler facts do not name the exact normalized owner file",
    );
  }
  const complete = clientInputForRevision({
    routing: current.routing,
    project: current.project,
    ...(current.preferredModule === undefined ? {} : { preferredModule: current.preferredModule }),
    authoredSiteRoster: current.authoredSiteRoster,
    ...(current.verificationProject === undefined
      ? {}
      : { verificationProject: current.verificationProject }),
    ownerCompilationFacts: current.ownerCompilationFacts,
    projectId: before.projectId,
    authoredSourceMaps: before.authoredSourceMaps,
    ...(before.barrels === undefined ? {} : { barrels: before.barrels }),
    ...(before.attachmentHooks === true ? { attachmentHooks: true } : {}),
    ...(before.runtimeTracking === false ? { runtimeTracking: false } : {}),
    authenticatedModules: before.authenticatedModules,
    ...(current.admittedServerReferences === undefined
      ? {}
      : { admittedServerReferences: current.admittedServerReferences }),
    ...(current.nativeRouterQueries === undefined
      ? {}
      : { nativeRouterQueries: current.nativeRouterQueries }),
    ...(current.nativeRouterTree === undefined
      ? {}
      : { nativeRouterTree: current.nativeRouterTree }),
    ...(current.nativeQueryReferences === undefined
      ? {}
      : { nativeQueryReferences: current.nativeQueryReferences }),
    ...(current.nativeSolidDataOperations === undefined
      ? {}
      : { nativeSolidDataOperations: current.nativeSolidDataOperations }),
    ...(current.nativeRouterActionEmission === undefined
      ? {}
      : { nativeRouterActionEmission: current.nativeRouterActionEmission }),
    ...(current.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: current.nativeRouterActions }),
    admittedEntityNames: current.admittedEntityNames,
    ...(current.helmRoot === true ? { helmRoot: true } : {}),
    ...(current.claimPartitionNative === undefined
      ? {}
      : { claimPartitionNative: current.claimPartitionNative }),
  });
  return clientClaimPartitionInputAtPathV1(complete, file.path) === undefined
    ? undefined
    : complete;
}

export function clientClaimPartitionInputForFileV1(
  before: Pick<
    EmitRevisionInput,
    | "projectId"
    | "authenticatedModules"
    | "authoredSourceMaps"
    | "attachmentHooks"
    | "runtimeTracking"
    | "barrels"
  >,
  file: NormFile,
  current: Readonly<{
    project: NormProject;
    preferredModule?: string;
    /** The admission configuration's `routing`. */
    routing: RoutingConfigurationV1 | undefined;
    verificationProject?: NormProject;
    ownerCompilationFacts: ClientOwnerCompilationFactsV1;
    admittedServerReferences?: AdmittedServerReferences;
    nativeRouterQueries?: EmitRevisionInput["nativeRouterQueries"];
    nativeRouterTree?: NativeRouterTreeProjectionInput;
    nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
    nativeRouterActionEmission?: NativeRouterActionEmissionProjectionInput;
    nativeRouterActions?: NativeRouterActionProjectionInput;
    admittedEntityNames: readonly string[];
    authoredSiteRoster?: AuthoredSiteRoster;
    helmRoot?: boolean;
  }>,
): EmitRevisionInput {
  const partition = clientClaimPartitionInputForCurrentFileV1(before, file, current);
  if (partition === undefined) {
    throw new ClientCompileError(
      file.path as SlotId,
      "transform",
      "current owner compiler construction omitted its exact partition",
    );
  }
  return partition;
}
