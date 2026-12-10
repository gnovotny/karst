/**
 * Multi-file project source model, envelope, normalize, identity.
 * Paths: `/^[A-Za-z0-9][A-Za-z0-9\-_/]*(\.[A-Za-z0-9][A-Za-z0-9\-_]*)*\.(ts|tsx)$/`,
 * no `..`, no dups — KST_MODULE_PATH_INVALID. Envelope: column-0 `// file: <path>`; text before
 * first marker is `app/main.tsx`.
 *
 * `normalizeProjectModules` owns import validation (KST_UNRESOLVED_IMPORT/KST_GENERATED_NAME_COLLISION); a declaration is identified by
 * its file and name, and two files may export one name. `projectIdOf`
 * is BLAKE3 over ordered `(path, nf.id)` (`prj_`; ImportDecl bindings are in NF).
 */
import {
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1,
  asModuleProjectId,
  type ModuleProjectId,
} from "@karst/atlas";
import type {
  CatalogRecordResolverV1,
  NodeLike,
  NormNode,
  RoutingConfigurationV1,
} from "@karst/nf-core";
import { constantImportSpecifierV1 } from "@karst/nf-core";
import {
  Arrow,
  Call,
  ChainCall,
  CollectionDecl,
  DynamicImport,
  Element,
  ForOf,
  FunctionExpr,
  FuncDecl,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  InterfaceDecl,
  NamespaceImportDecl,
  SideEffectImport,
  New,
  ObjectLit,
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  RestElement,
  StrLit,
  Try,
  TypeAliasDecl,
  VarDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  buildDeclIndex,
  childAt,
  declImportResolves,
  childCount,
  declarationLocalNames,
  forEachChild,
  forEachRuntimeChild,
  collectScopeBindings,
  moduleBindingsV1,
  opensScope,
  isPinnedOpenClientAmbientName,
  isProjectSpecifier,
  HTTP_METHOD_EXPORT_NAMES,
  relaxedAmbientNames,
  NODE_ESM_INTRINSICS,
  isServerTierFunction,
  resolvedImportLocalPredicate,
  solidPrimitiveImportFacts,
  someRuntimeChild,
  validateNode,
  withStableScopeNodes,
  EXPR_KINDS,
  STMT_KINDS,
  TYPE_KINDS,
} from "@karst/nf-core";
import {
  SNAPSHOT_TAG_SHADOW_ATOM0_DECL_KINDS,
  collectionDeclarationCall,
  declName,
  isEntityDecl,
  isModuleDirectiveNode,
} from "./decl-shape";
import { collectClassDegrades, type ClassDegrade } from "./class-degrade";
import {
  collectFreeReferenceSites,
  moduleStatements,
  nodeAtPath,
  type FreeReferenceSite,
  type FreeRefNode,
} from "@karst/nf-core";
import { assignIdsSync, hashProjectId } from "./hash";
import {
  bindingNameErrorV1,
  bindingNameRefusalV1,
  platformControlImportRefusedV1,
} from "./binding-name";
import {
  assertUniqueModuleValueDeclarations,
  enforceCapturePlanAdmission,
  inlineServerFunctionSourceRecordsOf,
  locateModuleSiteRefusal,
  type CandidateModuleSite,
  collectProtoSpans,
  moduleImportTargetResolver,
  type ImportTargetResolver,
  parseModuleToProtoForProjectFromSourceFile,
  exportsUseServerFunctionV1,
  transferModuleSourceSidecars,
  refuseUnresolvedElementAttrRef,
  enforceElementIdsAndReferences,
  type ImportBinding,
  type UnresolvedElementIdentRef,
} from "./normalize";
import { LANGUAGE_VALUE_IDENTS } from "./language-value-idents";
import { bindInlineServerFunctionSites } from "./normalize-source";
import type { ProtoNode, Repair } from "./proto";
import { NormalizeError, proto } from "./proto";
import { handlerServerFunctionTextV1, isFileRouteModulePathV1 } from "./native-facts-file-routes";
import {
  enforceServerOperationAdmission,
  type ServerOperationPlacementProjectV1,
} from "./server-operation-admission";
import {
  AS_SYSTEM_CAPABILITY_PATH,
  AUTHOR_IMPORTABLE_NAMED_EXPORTS,
  AUTHOR_IMPORTABLE_TYPE_EXPORTS,
  AUTHOR_IMPORTABLE_SPECIFIERS,
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER,
  RESERVED_CAPABILITY_NAMESPACE_NAMES,
  RESERVED_MODULE_NAMED_EXPORTS,
  RESERVED_CAPABILITY_PATH_BY_SPECIFIER,
  RESERVED_CAPABILITY_SPECIFIERS,
  isAuthorImportableSpecifier,
  isReservedCapabilityBinding,
  isReservedCapabilityNamespaceName,
  isReservedCapabilitySpecifier,
} from "./reserved-capabilities";
import {
  deriveImportManifestV1,
  isImportStatement,
  type ProjectPathLookup,
  importTargetAtoms,
  importTargetOf,
  importTargetSpecifier,
  isImportTargetRefusal,
  type ImportTargetV1,
  isCanonicalProjectModulePath,
  projectPathSet,
  relativeSpecifier,
  resolveSpecifier,
  routeImportBindingV1,
  plainRelativeSpecifier,
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  isImmutableNfNode,
} from "@karst/nf-core";
import {
  enforceSourceAstDepthFromMeasuredBytes,
  failResource,
  MAX_PROJECT_SOURCE_AST_NODES,
  MAX_PROJECT_SOURCE_UTF8_BYTES,
  utf8ByteLength,
} from "./source-ast-depth";
import {
  checkModuleDataClassificationV1,
  classifyProjectDataDeclarationsV1,
} from "./native-data-classification";
import { occurrenceIndices } from "./source-use-occurrence";
import { observeSourceParsing } from "./source-parse-observer";
import { isKnownGlobal } from "./nf-operations/scope";
import {
  extractSourceCommentsV1,
  OBJECT_MEMBER_KINDS,
  type SourceCommentTableV1,
} from "./source-comments";
import {
  canonicalRewriteOrder,
  collectUnboundComponentTags,
  createSourceBindingIndex,
  decideKnownImportRewrites,
  importRewrite,
  planPreparseRewrites,
  type ProjectRewrite,
} from "./project-rewrites";
import {
  type IssuedScope,
  issuedScopeOf,
  issueScope,
  issueSidecars,
  normalizedFileOwnsDeclarationV1,
  spanTableOfRows,
} from "./issued-file-state";
import {
  authenticatedAuthoredSourceTextOf,
  compareNameRowsV1,
  type NameRowV1,
  type NormFile,
  type NormProject,
  type SpanTableV1,
} from "./nf-model";
import {
  exportedValueNamesV1,
  namedDeclarationName,
  topLevelDecls,
} from "./top-level-declarations";

export {
  authenticatedInlineServerFunctionSitesOf,
  authenticatedNameRowsOf,
  authenticatedSourceCommentsOf,
  normalizedFileOwnsDeclarationV1,
} from "./issued-file-state";
export {
  authenticatedAuthoredSourceTextOf,
  compareNameRowsV1,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  normalizationSidecarOfV1,
  restoreNormalizedFileV1,
  restoreNormalizedProjectFilesV1,
  sourceCommentFingerprintV1,
  type IssuedNormalizationV1,
  type NameRowV1,
  type NormalizationSidecarV1,
  type NormFile,
  type NormProject,
  type RestoredModuleV1,
  type SpanRowV1,
  type SpanTableV1,
  type SpanV1,
} from "./nf-model";
export { exportedValueNamesV1 } from "./top-level-declarations";

export {
  declarationOccurrencesV1,
  initializerCalleeOccurrenceV1,
  initializerPackageCalleeV1,
  packageCalleeAtV1,
  packageCalleeOfV1,
  type PackageCalleeV1,
} from "./package-callee";

export {
  enforceSourceAstDepth,
  MAX_PROJECT_SOURCE_AST_NODES,
  MAX_PROJECT_SOURCE_UTF8_BYTES,
} from "./source-ast-depth";

export type { ProjectImportRewriteSource, ProjectRewrite } from "./project-rewrites";

export interface ProjectSourceFile {
  readonly path: string;
  readonly source: string;
}

export type ProjectSource = ReadonlyArray<ProjectSourceFile>;

/**
 * Maximum file count in one project envelope (FM-1 aggregate). Above the
 * largest committed multi-file fixture sweep (~137); bounds split-before-check
 * allocation pressure without constraining real modules.
 */
export { ACCEPTED_PROJECT_SOURCE_LIMITS_V1 };
export const MAX_PROJECT_SOURCE_FILES = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles;

const IMPORT_REPAIR_CANDIDATE_LIMIT = 40;

/**
 * The KST_UNRESOLVED_IMPORT `fix-import` repair: the first 40 of `candidates`, which the caller has ordered, and
 * the count of the rest as `omittedCandidates`.
 */
function fixImportRepair(name: string, candidates: readonly string[]): Repair {
  const retained = candidates.slice(0, IMPORT_REPAIR_CANDIDATE_LIMIT);
  return {
    id: "fix-import",
    params: {
      name,
      candidates: retained,
      ...(retained.length === candidates.length
        ? {}
        : { omittedCandidates: candidates.length - retained.length }),
    },
  };
}
export { fixImportRepair as fixImportRepairV1 };

/**
 * A project import's `fix-import` repair names the import as the value-binding refusal does: its
 * specifier, why it failed (`missing-module` when the target is no project module, else
 * `missing-export`) and the module it resolved to.
 */
function projectFixImportRepair(repair: Repair, specifier: string, target: ImportTargetV1): Repair {
  return {
    ...repair,
    params: {
      ...repair.params,
      specifier,
      reason: target.kind === "project" ? "missing-export" : "missing-module",
      ...(target.kind === "project" ? { targetFile: target.target } : {}),
    },
  };
}

export type { SourceCommentRowV1, SourceCommentTableV1 } from "./source-comments";

/** Whether a source-use row is a call (`Call`, `ChainCall`, `CollectionDecl`) or a value read. */
export type SourceUseRole = "call" | "value";

/** One authored Call or expression-position Ident occurrence in admitted NF (`sourceUseRowsV1`). */
export interface SourceUseProvenanceRow {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly role: SourceUseRole;
  readonly occurrencePath: string;
}

/** One exact source-backed authored occurrence in the admitted canonical NF. */
export interface AuthenticatedAuthoredSourceOccurrence {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly kind: NormNode["kind"];
  readonly occurrencePath: readonly number[];
  readonly contentId: string;
}

/** Column-0 emission marker: `// file: <path>` (path capture is free-form; validate separately). */
const FILE_MARKER_RE = /^\/\/ file: (.+)$/;

function pathError(path: string, detail: string): NormalizeError {
  return new NormalizeError("KST_MODULE_PATH_INVALID", detail, {
    id: "fix-path",
    params: { path },
  });
}

/**
 * Reject illegal project paths. Throws KST_MODULE_PATH_INVALID (fault `user`, repair `fix-path`)
 * on grammar miss, traversal residue, duplicate path, or a `.ts` / `.tsx` twin
 * ({@link refuseModuleTwins}).
 */
export function validateProjectPaths(files: ProjectSource, otherPaths?: ProjectPathLookup): void {
  const seen = new Set<string>();
  for (const file of files) {
    const { path } = file;
    if (!isCanonicalProjectModulePath(path)) {
      throw pathError(path, `invalid project path: ${JSON.stringify(path)}`);
    }
    if (seen.has(path)) {
      throw pathError(path, `duplicate project path: ${JSON.stringify(path)}`);
    }
    seen.add(path);
  }
  refuseModuleTwins(seen, otherPaths);
}

/**
 * Refuse KST_MODULE_PATH_INVALID `module-twin` when `x.ts` and `x.tsx` are both project modules. A twin pair
 * makes every extensionless import of `x` ambiguous and gives both one module stem (application
 * projection ids), so a project holds at most one of them; resolvers rely
 * on that. `otherPaths` is a bounded derivation's complete path set; a twin there refuses as one
 * in `paths` does.
 */
function refuseModuleTwins(paths: ReadonlySet<string>, otherPaths?: ProjectPathLookup): void {
  for (const path of paths) {
    const twin = path.endsWith(".tsx") ? path.slice(0, -1) : `${path}x`;
    // Both in `paths`: name the pair once, from the `.tsx`.
    if (paths.has(twin) ? path.endsWith(".ts") : otherPaths?.has(twin) !== true) continue;
    throw new NormalizeError(
      "KST_MODULE_PATH_INVALID",
      `${path} and ${twin} are both project modules; an import of ${path.replace(/\.tsx?$/u, "")} without an extension cannot name one. Rename or remove one of them`,
      { id: "fix-path", params: { path, reason: "module-twin", otherPath: twin } },
    );
  }
}

const SOURCE_USE_ROW_SCOPES = new WeakMap<object, IssuedScope>();
const SPAN_ROLES = new WeakMap<object, SpanRolesV1>();

/**
 * The AST node count of an issued file's own source text (its scope's `source`), as
 * `enforceSourceAstDepthFromMeasuredBytes` counts it: recorded by normalization when it issues the
 * file, or by `checkKeptProjectNfV1` when it counts the text of a file issued without a parse.
 */
const SOURCE_AST_NODE_COUNTS = new WeakMap<object, number>();

function refuseSourceUseProvenance(
  detail: string,
  params: Readonly<Record<string, string | number>>,
): never {
  throw new NormalizeError(
    "KST_INTERNAL_FAULT",
    detail,
    { id: "report-system-fault", params: { ...params, reason: String(params.reason) } },
    { fault: "system" },
  );
}

/** Authored statement-level occurrence kinds: the authored-site roster's. */
const AUTHORED_KINDS: ReadonlySet<string> = new Set([
  "Block",
  "Element",
  "Fragment",
  "VarDecl",
  "FuncDecl",
  "InlineServerCallableDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "InterfaceMembers",
  "ImportDecl",
  "NamespaceImportDecl",
  "SideEffectImport",
  "ComponentDecl",
  "ClassDecl",
  "EnumDecl",
  "ExprStmt",
  "Return",
  "If",
  "While",
  "ForOf",
  "For",
  "SwitchStmt",
  "Break",
  "Continue",
  "Throw",
  "Try",
  "GlobalAugmentation",
]);
/** Source-map kinds besides statements and expressions: chain segments, class and object members. */
const SOURCE_MAP_KINDS: ReadonlySet<string> = new Set([
  "Element",
  "Fragment",
  "PropRead",
  "InterfaceMembers",
  "ChainMember",
  "ChainIndex",
  "ChainCall",
  "ClassField",
  "ClassMethod",
  "ClassComputedField",
  "ClassComputedMethod",
  "ClassMethodOverload",
  "ClassConstructor",
  "EnumMember",
  ...OBJECT_MEMBER_KINDS,
]);

/** Whether the child at `index` of `parent` binds a name (a binder `Ident` or pattern). */
function isBinderOccurrence(parent: NormNode, index: number): boolean {
  return (
    ((VarDecl.is(parent) || ForOf.is(parent)) && index === 0) ||
    (Try.is(parent) && index === Try.slots.catchBinding) ||
    (PatternParam.is(parent) && index === PatternParam.slots.pattern) ||
    (PatternProp.is(parent) && index === PatternProp.slots.target) ||
    (PatternDefault.is(parent) && index === PatternDefault.slots.target) ||
    (RestElement.is(parent) && index === RestElement.slots.target) ||
    parent.kind === "ArrayPattern"
  );
}

/** The role-selected rows of a span table (`spanRolesV1`). */
export interface SpanRolesV1 {
  /** Statements, blocks, elements, imports: the authored-site roster's occurrences. */
  readonly authored: readonly AuthenticatedAuthoredSourceOccurrence[];
  /** Executable origins of debug source maps; comment print anchors. */
  readonly sourceMap: readonly AuthenticatedAuthoredSourceOccurrence[];
  /** Calls and value reads, in source order (`compareSourceUseRowsV1`). */
  readonly sourceUse: readonly SourceUseProvenanceRow[];
  /** Type-domain nodes: comment owners and anchors. */
  readonly types: readonly AuthenticatedAuthoredSourceOccurrence[];
}

/** The order of a file's source-use rows. */
function compareSourceUseRowsV1(
  left: SourceUseProvenanceRow,
  right: SourceUseProvenanceRow,
): number {
  return (
    left.start - right.start ||
    left.end - right.end ||
    (left.role < right.role ? -1 : left.role > right.role ? 1 : 0) ||
    (left.occurrencePath < right.occurrencePath
      ? -1
      : left.occurrencePath > right.occurrencePath
        ? 1
        : 0)
  );
}

/**
 * The roles of the non-empty spans of `spans` over `nf`, in tree order. Roles depend on the parent
 * and child index, not on the kind alone: a binder is never a source-use or source-map occurrence,
 * a `For` header declaration (`VarDecl` under `VarDeclList`) has no role, and a string literal
 * attribute value (`StrLit` under `Attr`) is not a source-map occurrence.
 */
export function spanRolesV1(path: string, nf: NormNode, spans: SpanTableV1): SpanRolesV1 {
  const authored: AuthenticatedAuthoredSourceOccurrence[] = [];
  const sourceMap: AuthenticatedAuthoredSourceOccurrence[] = [];
  const sourceUse: SourceUseProvenanceRow[] = [];
  const types: AuthenticatedAuthoredSourceOccurrence[] = [];
  const at: number[] = [];
  const walk = (node: NormNode, parent: NormNode, index: number, key: string): void => {
    const span = spans.get(key);
    if (
      span !== undefined &&
      span.start < span.end &&
      !(VarDecl.is(node) && parent.kind === "VarDeclList")
    ) {
      let row: AuthenticatedAuthoredSourceOccurrence | undefined;
      const occurrence = () =>
        (row ??= Object.freeze({
          path,
          start: span.start,
          end: span.end,
          kind: node.kind,
          occurrencePath: Object.freeze([...at]),
          contentId: node.id,
        }));
      const kind = node.kind;
      const binder = isBinderOccurrence(parent, index);
      if (AUTHORED_KINDS.has(kind)) authored.push(occurrence());
      if (
        (STMT_KINDS.has(kind) || EXPR_KINDS.has(kind) || SOURCE_MAP_KINDS.has(kind)) &&
        !binder &&
        !(kind === "TemplateLit" && parent.kind === "TaggedTemplate") &&
        !(kind === "StrLit" && parent.kind === "Attr")
      )
        sourceMap.push(occurrence());
      if (TYPE_KINDS.has(kind)) types.push(occurrence());
      const role =
        Call.is(node) || CollectionDecl.is(node) || ChainCall.is(node)
          ? ("call" as const)
          : kind === "Ident" && !binder
            ? ("value" as const)
            : undefined;
      if (role !== undefined)
        sourceUse.push({
          path,
          start: span.start,
          end: span.end,
          role,
          occurrencePath: `root.${key}`,
        });
    }
    visit(node, key);
  };
  const visit = (node: NormNode, key: string): void => {
    for (let child = 0; child < childCount(node); child += 1) {
      at.push(child);
      walk(childAt(node, child), node, child, key === "" ? `${child}` : `${key}.${child}`);
      at.pop();
    }
  };
  visit(nf, "");
  sourceUse.sort(compareSourceUseRowsV1);
  return { authored, sourceMap, sourceUse, types };
}

/** The roles of an issued file's spans; its source-use rows are issued for `validatedSourceUseProjection`. */
function rolesOf(file: NormFile): SpanRolesV1 | undefined {
  const scope = issuedScopeOf(file);
  if (scope === undefined) return undefined;
  let roles = SPAN_ROLES.get(file);
  if (roles === undefined) {
    const derived = spanRolesV1(scope.path, scope.nf, scope.spans);
    roles = Object.freeze({
      authored: Object.freeze(derived.authored),
      sourceMap: Object.freeze(derived.sourceMap),
      types: Object.freeze(derived.types),
      sourceUse: Object.freeze(
        derived.sourceUse.map((row) => {
          const issued = Object.freeze(row);
          SOURCE_USE_ROW_SCOPES.set(issued, scope);
          return issued;
        }),
      ),
    });
    SPAN_ROLES.set(file, roles);
  }
  return roles;
}

/** The source-use rows of an issued file: its spanned calls and value reads, in source order. */
export function sourceUseRowsV1(file: NormFile): readonly SourceUseProvenanceRow[] | null {
  return rolesOf(file)?.sourceUse ?? null;
}

/**
 * The authored occurrences of an issued file: statements, blocks, elements and imports. Null for a
 * reconstructed or copied lookalike.
 */
export function authenticatedAuthoredSourceOccurrencesOf(
  file: NormFile,
): readonly AuthenticatedAuthoredSourceOccurrence[] | null {
  return rolesOf(file)?.authored ?? null;
}

/** Debug-only executable anchors, separate from the authored-site roster. */
export function authenticatedSourceMapOccurrencesOf(
  file: NormFile,
): readonly AuthenticatedAuthoredSourceOccurrence[] | null {
  return rolesOf(file)?.sourceMap ?? null;
}

/** Comment owners (authored, source-use and type occurrences) and anchors (source-map and type). */
export function commentOccurrencesV1(
  nf: NormNode,
  roles: SpanRolesV1,
): {
  readonly owners: readonly AuthenticatedAuthoredSourceOccurrence[];
  readonly anchors: readonly AuthenticatedAuthoredSourceOccurrence[];
} {
  const uses = roles.sourceUse.map((row) => {
    const occurrencePath = occurrenceIndices(row.occurrencePath)!;
    const node = nodeAtPath(nf, occurrencePath)!;
    return Object.freeze({
      path: row.path,
      start: row.start,
      end: row.end,
      kind: node.kind,
      occurrencePath,
      contentId: node.id,
    });
  });
  return {
    owners: [...roles.authored, ...uses, ...roles.types],
    anchors: [...roles.sourceMap, ...roles.types],
  };
}

/** Package-internal exact-scope check. The predicate exposes no issuance capability. */
export function validatedSourceUseProjection(
  value: unknown,
  file: NormFile,
): Pick<SourceUseProvenanceRow, "role" | "occurrencePath"> | null {
  if (value === null || typeof value !== "object") return null;
  const scope = issuedScopeOf(file);
  if (scope === undefined || SOURCE_USE_ROW_SCOPES.get(value) !== scope) return null;
  const row = value as SourceUseProvenanceRow;
  return { role: row.role, occurrencePath: row.occurrencePath };
}

/** Lexicographic order by path; stable for equal keys; does not mutate input. */
export function canonicalFileOrder(files: ProjectSource): ProjectSource {
  return files
    .map((file, index) => ({ file, index }))
    .sort((a, b) => {
      if (a.file.path < b.file.path) return -1;
      if (a.file.path > b.file.path) return 1;
      return a.index - b.index;
    })
    .map(({ file }) => file);
}

const FILE_MARKER_PREFIX = "// file: ";

/**
 * Split a multi-file emission envelope into `{path, source}` files. Raw bytes
 * (including marker/path text) and marker-derived file count are checked by
 * allocation-free scans before `split` creates line and segment arrays.
 */
export function splitFileEnvelope(text: string): ProjectSource {
  const envelopeBytes = utf8ByteLength(text);
  if (envelopeBytes > MAX_PROJECT_SOURCE_UTF8_BYTES) {
    failResource("utf8-bytes", MAX_PROJECT_SOURCE_UTF8_BYTES, envelopeBytes);
  }

  let markers = 0;
  let firstLineIsMarker = false;
  for (let start = 0; start <= text.length;) {
    const newline = text.indexOf("\n", start);
    const lineEnd = newline === -1 ? text.length : newline;
    const bareEnd = lineEnd > start && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    const marker =
      text.startsWith(FILE_MARKER_PREFIX, start) && bareEnd > start + FILE_MARKER_PREFIX.length;
    if (marker) {
      markers += 1;
      if (start === 0) firstLineIsMarker = true;
      const actual = markers + (firstLineIsMarker ? 0 : 1);
      if (actual > MAX_PROJECT_SOURCE_FILES) {
        failResource("files", MAX_PROJECT_SOURCE_FILES, actual);
      }
    }
    if (newline === -1) break;
    start = newline + 1;
  }

  const lines = text.split("\n");
  type Seg = { path: string; lines: string[] };
  const segs: Seg[] = [{ path: "app/main.tsx", lines: [] }];

  for (const line of lines) {
    // Marker match ignores a trailing CR so CRLF envelopes still split correctly.
    const bare = line.endsWith("\r") ? line.slice(0, -1) : line;
    const m = FILE_MARKER_RE.exec(bare);
    if (m) {
      segs.push({ path: m[1]!, lines: [] });
      continue;
    }
    segs[segs.length - 1]!.lines.push(line);
  }

  // Drop the implicit main segment when the stream opens with a marker (empty preamble).
  let out = segs;
  if (out.length > 1 && out[0]!.path === "app/main.tsx" && out[0]!.lines.length === 0) {
    out = out.slice(1);
  }

  return out.map((seg) => ({
    path: seg.path,
    source: seg.lines.join("\n"),
  }));
}

// ─── project normalize + project resolution ───────────────────────────

export interface NormalizeProjectOptions {
  /**
   * The source owner's record store: the record each root and assembly marker names by digest.
   * A caller prefetches the digests its texts name (`catalogRecordDigestsInTextV1`).
   */
  readonly catalogRecords: CatalogRecordResolverV1;
  /**
   * A bounded derivation's answer for the project imports of `path` whose targets it does not
   * normalize, asked once per module after lowering: a row per import of a declaration (routed to
   * the declaring module) or of a whole module, and the accepted modules those imports read through
   * (re-exporting modules on a route, the targets and their own dependencies). Support modules are
   * read, never rewritten.
   */
  readonly resolveOutsideImports?: (
    path: string,
    imports: readonly OutsideImportV1[],
  ) => OutsideImportResolutionV1;
  /**
   * A bounded derivation's answer for a name that no import or declaration of a normalized module
   * binds: the modules outside the normalized set that export it as a value. Full normalization
   * reads every module's exports itself. Without the answer a bounded derivation would let a known
   * package supply a name that a project module exports, and would not name the project provider
   * of an unimported read.
   */
  readonly outsideExportOwners?: (name: string) => readonly string[];
  /**
   * A bounded derivation's current modules outside the normalized set, every one (required with
   * `resolveOutsideImports`). KST_SERVER_FUNCTION_INVALID placement is judged over them and the normalized modules
   * together: whether a helper is server-owned depends on every module that reaches it (#1195).
   * Paths the derivation normalizes are ignored.
   */
  readonly outsideModules?: () => Iterable<NormFile>;
  /**
   * Injected service-only admission seam for deferred free names inside JSX
   * handler values. This proves only that the name may survive normalization;
   * it grants no capture or method authority. The project service's exact direct-use
   * walk remains authoritative and defaults stay strict KST_UNRESOLVED_IDENTIFIER.
   */
  readonly isDeferredCapabilityNamespace?: (name: string) => boolean;
  /**
   * Injected admission for a NON-project specifier in a **server-tier file**
   * : admission is
   * conditioned on the FILE's executor, never on a project-wide flag — a file
   * whose executor cannot load a module must not admit one. Absent is today's
   * behaviour: every non-project specifier that is not a reserved capability
   * refuses KST_UNRESOLVED_IMPORT.
   *
   * The reserved scope does not consult this at all. A capability-roster hit
   * (`RESERVED_CAPABILITY_SPECIFIERS`) resolves to a publisher-minted capability
   * module on every executor, and a `@karst/`-prefixed miss in a
   * server-tier file refuses KST_UNRESOLVED_IMPORT with the roster rather than falling through
   * here — see the reserved-scope arm in rule 3 for why that asymmetry is
   * deliberate.
   */
  readonly admitsServerTierSpecifier?: (specifier: string) => boolean;
  /**
   * Injected admission for a NON-project specifier on the **client vehicle**.
   * Peer of {@link admitsServerTierSpecifier}:
   * that one governs the server tier; this one governs the
   * Solid vehicle under the window rule. Absent is today's behaviour: a
   * client-tier file still refuses every non-project, non-reserved specifier
   * with KST_UNRESOLVED_IMPORT.
   *
   * Does not replace rule 3's existence half. A relative specifier
   * (`./missing`, `../../outside`) is a project import whatever it resolves
   * to, and never consults this.
   *
   * Nor does it open the reserved scope. Under `karst/` this
   * seam is a NECESSARY condition, never a sufficient one: the specifier must
   * also be on `AUTHOR_IMPORTABLE_SPECIFIERS`. A caller that returns `true` for
   * everything — which every in-repo caller does — therefore cannot
   * widen the scope.
   */
  readonly admitsVehicleSpecifier?: (specifier: string) => boolean;
  /**
   * Classified named-export membership for {@link AUTHOR_IMPORTABLE_SPECIFIERS}.
   * A specifier on that roster is not enough: each named import must appear in
   * the injected set, or in the closed static roster for specifiers that do not
   * use injected classification. Absence of both is fail-closed. Namespace and
   * default imports still refuse before this map is consulted.
   */
  readonly authorImportableMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Effective auto-repair. When true, the import roster
   * supplies each unbound name that has exactly one provider; a free read of a
   * global has none. Absent or false:
   * the same provider decision runs, and the first name it would supply
   * refuses KST_UNRESOLVED_IMPORT with `fix-import` naming that exact provider.
   */
  readonly autoRepair?: boolean;
  /**
   * Program modules. In these files an
   * unshadowed JSX-expression identifier that no import binds is admitted when
   * `names` holds it (the program profile's ambient table rows), instead of
   * the pinned open-client ambient set. Program qualification then checks it
   * against the projection's exact table. Absent: every file uses the pinned
   * set, as ordinary normalization always has.
   */
  readonly programAmbient?: {
    readonly modulePaths: ReadonlySet<string>;
    readonly names: ReadonlySet<string>;
  };
  /**
   * Policy for authored Node builtin imports. Unless it is
   * `"admitted"`, every static import binding and literal dynamic import of a
   * `node:` specifier refuses with KST_NODE_BUILTIN_IMPORT, and so does a bare builtin name
   * (`fs`, `path`) in a server-tier file, before any executor-specific admission.
   * Absent refuses. The project gate supplies the policy from its admission
   * configuration; paths that re-read already admitted source pass `"admitted"`.
   */
  readonly nodeBuiltinImports?: "admitted" | "refused";
  /**
   * `"sqlite"`: the project gate is admitting source for a SQLite project, so SQL written against
   * the Postgres schema refuses KST_SQL_ON_SQLITE_PROJECT and a collection named with a reserved prefix KST_COLLECTION_NAME_RESERVED.
   * Absent checks neither, as on Postgres and on paths that re-read admitted source.
   */
  readonly databaseEngine?: "sqlite";
  /**
   * The rule for an authored `http:`/`https:` import (a static import binding or a
   * literal dynamic `import()`): its refusal (a known npm CDN, a URL the project has not vendored,
   * a URL where none is vendored), or undefined to admit it. `changeUrls` holds every URL the
   * project's modules import, sorted, so one refusal can name all the URLs to vendor. Absent: URL
   * imports are not checked, as on paths that re-read admitted source.
   */
  readonly urlImports?: (
    specifier: string,
    changeUrls: readonly string[],
  ) => NormalizeError | undefined;
  /**
   * The project's file-route configuration. The HTTP handlers of modules
   * under its directory are server entry roots for server-only import placement. Absent means no
   * module is a route file.
   */
  readonly routing?: RoutingConfigurationV1;
  /**
   * The source is already admitted and is re-read only to compare against (an upgrade's accepted
   * head under the new context): server-only import placement (KST_SERVER_FUNCTION_INVALID) is not
   * judged, so a `routing` change that moves a handler out of the route directory does not refuse
   * it. Routing still shapes the route inventory. Callers pass it with the other re-read policy
   * values (`nodeBuiltinImports: "admitted"`, no `databaseEngine`, no `urlImports`).
   */
  readonly rereadAdmitted?: true;
}

/** The options that judge already lowered modules; records enter only at lowering. */
export type LoweredProjectOptionsV1 = Omit<NormalizeProjectOptions, "catalogRecords">;

/** Specifier prefix of a Node builtin module. */
export const NODE_BUILTIN_SPECIFIER_PREFIX = "node:";

/**
 * Node's bare builtin module names (`node:module` `builtinModules`, Node 26.8),
 * embedded because NF also runs where `node:module` is unavailable. Only a
 * server-tier file resolves these to builtins; client bundling treats an
 * installed package of the same name (`buffer`, `events`) as an ordinary package.
 */
export const NODE_BUILTIN_MODULE_NAMES: ReadonlySet<string> = new Set([
  "_http_agent",
  "_http_client",
  "_http_common",
  "_http_incoming",
  "_http_outgoing",
  "_http_server",
  "_tls_common",
  "_tls_wrap",
  "assert",
  "assert/strict",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "dns/promises",
  "domain",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "inspector/promises",
  "module",
  "net",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "readline/promises",
  "repl",
  "stream",
  "stream/consumers",
  "stream/promises",
  "stream/web",
  "string_decoder",
  "sys",
  "timers",
  "timers/promises",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "util/types",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

/** Whether `specifier` names a Node builtin in a file whose tier is `serverTier`. */
function isNodeBuiltinImport(specifier: string, serverTier: boolean): boolean {
  return (
    specifier.startsWith(NODE_BUILTIN_SPECIFIER_PREFIX) ||
    (serverTier && NODE_BUILTIN_MODULE_NAMES.has(specifier))
  );
}

/** The KST_NODE_BUILTIN_IMPORT setting that admits authored `node:` imports on a native project. */
export const NODE_BUILTIN_IMPORTS_SETTING = "execution.nodeBuiltinImports";

/** The KST_SQL_ON_SQLITE_PROJECT setting that selects a project's database. */
const DATABASE_KIND_SETTING = "data.database.kind";

/** A specifier whose whole surface is SQL written against the Postgres schema. */
function isPostgresSqlSpecifier(specifier: string): boolean {
  return (
    specifier === "karst/db/schema" ||
    specifier === "drizzle-orm" ||
    specifier.startsWith("drizzle-orm/")
  );
}

function databaseEngineImportRefusal(specifier: string, imported?: string): NormalizeError {
  const named = imported === undefined ? "" : `${JSON.stringify(imported)} from `;
  return new NormalizeError(
    "KST_SQL_ON_SQLITE_PROJECT",
    `import ${named}${JSON.stringify(specifier)} is not admitted: a SQLite project reaches its data through collection operations from "karst/db", ` +
      `and SQL is a Postgres feature. Rewrite it to collection operations, or ask the user to set ${DATABASE_KIND_SETTING} to "pglite" in karst.config.json and restart Karst, which opens that kind's own database and copies no data. ` +
      `A project switched to SQLite with this source holds its start until the source is rewritten (a folder project by a save, a history-sourced one by the agent's draft edit), which then serves without a restart`,
    {
      id: "rewrite-sql-to-collections",
      params: { specifier, setting: DATABASE_KIND_SETTING },
    },
  );
}

/**
 * SQLite reserves `sqlite_` and the host's tables and indexes take `karst_`. A collection's table
 * name is its name in lower case, so the check is on that.
 */
const RESERVED_SQLITE_TABLE_PREFIXES = ["karst_", "sqlite_"] as const;

/** Every collection declared by `module`, refused when its table would take a reserved name. */
function assertSqliteCollectionNames(
  path: string,
  module: ProtoNode | NormNode,
  refuseAtSite: ProjectImportRefusal,
): void {
  for (const statement of moduleStatements(module) as readonly (ProtoNode | NormNode)[]) {
    const call = collectionDeclarationCall(statement);
    if (call === undefined) continue;
    const name = CollectionDecl.name(call);
    if (!StrLit.is(name)) continue;
    const collection = StrLit.value(name);
    const table = collection.toLowerCase();
    const prefix = RESERVED_SQLITE_TABLE_PREFIXES.find((row) => table.startsWith(row));
    if (prefix === undefined) continue;
    refuseAtSite(
      path,
      VarDecl.is(statement)
        ? { kind: "declaration", name: declName(statement) }
        : { kind: "reference", name: "collection" },
      new NormalizeError(
        "KST_COLLECTION_NAME_RESERVED",
        `collection ${JSON.stringify(collection)} takes the prefix ${JSON.stringify(prefix)}, which is reserved on a SQLite project: Karst's own tables and indexes share the file with the project's`,
        { id: "rename-reserved-collection", params: { collection, prefix } },
      ),
    );
  }
}

function nodeBuiltinImportRefusal(specifier: string): NormalizeError {
  return new NormalizeError(
    "KST_NODE_BUILTIN_IMPORT",
    `import from ${JSON.stringify(specifier)} is not admitted: authored Node builtin imports are denied ` +
      `unless a native project enables ${NODE_BUILTIN_IMPORTS_SETTING}, and the browser runtime always denies them`,
    {
      id: "replace-node-builtin-import",
      params: { specifier, setting: NODE_BUILTIN_IMPORTS_SETTING },
    },
  );
}

/**
 * One project import of a normalized module whose target is outside the normalized set: the target
 * module the import node names and the export it imports, or null for the whole module (an import
 * statement, `import()` or `import("…")` type).
 */
export interface OutsideImportV1 {
  readonly target: string;
  readonly imported: string | null;
}

/** @internal The rows and support modules answering one module's {@link OutsideImportV1}s. */
export interface OutsideImportResolutionV1 {
  readonly rows: readonly DeferredProjectImportResolutionV1[];
  readonly support: readonly NormFile[];
}

/**
 * @internal An outside import of `path` resolved to accepted NF: `imported` from `target`, the
 * declaring module (null `imported`: the whole module).
 */
export interface DeferredProjectImportResolutionV1 {
  readonly path: string;
  readonly imported: string | null;
  readonly target: NormFile;
  readonly targetLocalName: string | null;
  readonly declaration: NormNode | null;
}

/**
 * Prefix of the RESERVED SCOPE. Every specifier under it is refused unless it is
 * on one of the scope's two closed rosters: the capability roster
 * (`RESERVED_CAPABILITY_SPECIFIERS`, every tier) or the author-importable roster
 * (`AUTHOR_IMPORTABLE_SPECIFIERS`, client vehicle only).
 *
 * The name is historical: before 2026-08-19 the prefix reserved
 * capability NAMES and left the rest of the scope open, so an authored client
 * file could import any workspace package sharing it. It now reserves the scope.
 */
export const RESERVED_CAPABILITY_PREFIX = "karst/";

/** Private workspace decomposition is never an authored project interface. */
export const PRIVATE_WORKSPACE_PACKAGE_PREFIX = "@karst/";

/**
 * The closed reserved-capability roster. A `karst/<name>` specifier resolves
 * to a module the publisher mints per version carrying only the declared
 * envelope — the specifier is a NAME and resolution is the injection, which is
 * why an import of one is not the capability discovery the product invariants forbid.
 *
 * Closed, and small on purpose: these are the authority-bearing members of the
 * `ctx` surface the import spelling replaces (`Ctx.db`, `Ctx.storage`, and the
 * request-scoped identity accessor, see `dts.ts`). Identity is exposed only as
 * the zero-argument `currentUser()` function, never as an ambient value.
 *
 * Re-exported alongside it, and NOT the same thing: `AUTHOR_IMPORTABLE_SPECIFIERS`
 * is the scope's second roster — ordinary workspace packages a
 * client-vehicle file may import, carrying no authority and no canonical export.
 */
export {
  AS_SYSTEM_CAPABILITY_PATH,
  AUTHOR_IMPORTABLE_NAMED_EXPORTS,
  AUTHOR_IMPORTABLE_SPECIFIERS,
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER,
  RESERVED_CAPABILITY_NAMESPACE_NAMES,
  RESERVED_CAPABILITY_PATH_BY_SPECIFIER,
  RESERVED_CAPABILITY_SPECIFIERS,
  RESERVED_MODULE_NAMED_EXPORTS,
  isAuthorImportableSpecifier,
  isReservedCapabilityBinding,
  isReservedCapabilityNamespaceName,
  isReservedCapabilitySpecifier,
};

/**
 * Capability-roster membership, sorted, for the `fix-import` candidate list.
 * This is the whole of what a file may import from the scope when it is not a
 * client-vehicle file — the interpreted tier and the server tier both.
 */
const RESERVED_CAPABILITY_CANDIDATES: readonly string[] = [
  ...RESERVED_CAPABILITY_SPECIFIERS,
].sort();

/**
 * Both rosters, sorted, for the `fix-import` candidate list on a client-vehicle
 * file — the only tier where an author-importable package is admitted, so the
 * only tier where offering one is a repair rather than a wrong steer.
 */
const RESERVED_SCOPE_CANDIDATES: readonly string[] = [
  ...RESERVED_CAPABILITY_SPECIFIERS,
  ...AUTHOR_IMPORTABLE_SPECIFIERS,
].sort();

/** The names a value import can bind at `module`'s own declarations: its named exports and `default`. */
function boundExportNames(module: ProtoNode | NormNode): readonly string[] {
  const named = exportedValueNamesV1(module as ProtoNode);
  return defaultExportLocalNameV1(module) === undefined ? named : [...named, DEFAULT_EXPORT_NAME];
}

/**
 * One row per exported value of each module, `default` included, ordered by name then
 * module path. Two modules may export one name, so a row is identified by both fields.
 */
export function projectExportRowsV1(
  files: readonly { readonly path: string; readonly nf: ProtoNode }[],
): readonly { readonly name: string; readonly modulePath: string }[] {
  return files
    .flatMap((file) =>
      [...new Set(boundExportNames(file.nf))].map((name) => ({ name, modulePath: file.path })),
    )
    .sort(
      (left, right) =>
        canonicalBytewiseCompare(left.name, right.name) ||
        canonicalBytewiseCompare(left.modulePath, right.modulePath),
    );
}

/**
 * Non-ASCII-lowercase Element tags used by generated-surface collision checks.
 * Runtime-analysis walker: JSX never occurs inside a type.
 */
function collectComponentTags(module: ProtoNode): string[] {
  const tags = new Set<string>();
  const walk = (node: ProtoNode): void => {
    if (Element.is(node)) {
      const tag = Element.tag(node);
      if (tag && !/^[a-z]/.test(tag)) tags.add(tag);
    }
    forEachRuntimeChild(node, walk);
  };
  walk(module);
  return [...tags];
}

/**
 * @internal The project module imports of `path` whose targets are outside the normalized set
 * `normalized`, unique in first-seen order: each import statement's whole module and its bindings,
 * each `import("…")` type, and each constant `import()` (`constantImportSpecifierV1`) resolved
 * against `targets`.
 */
export function outsideImportsOfV1(
  path: string,
  module: ProtoNode | NormNode,
  normalized: ProjectPathLookup,
  targets: ProjectPathLookup,
): readonly OutsideImportV1[] {
  const rows = new Map<string, OutsideImportV1>();
  const add = (target: string, imported: string | null): void => {
    // A stylesheet has no NF; its imports are checked on their own (`assertProjectCssImports`).
    if (normalized.has(target) || target.endsWith(".css")) return;
    const key = `${target}\0${imported ?? ""}`;
    if (!rows.has(key)) rows.set(key, Object.freeze({ target, imported }));
  };
  const walk = (node: ProtoNode | NormNode): void => {
    const target = importTargetOf(node);
    if (target?.kind === "project") {
      if (ImportDecl.is(node)) {
        for (let at = 0; at < ImportDecl.bindingCount(node); at += 1)
          add(target.target, ImportDecl.bindingImported(node, at));
      }
      add(target.target, null);
    } else if (DynamicImport.is(node)) {
      const specifier = constantImportSpecifierV1(module, node);
      const resolved = specifier === undefined ? null : resolveSpecifier(path, specifier, targets);
      if (resolved !== null) add(resolved, null);
    }
    // Structural walk: an `import("…")` type sits below a type edge.
    forEachChild(node, walk);
  };
  walk(module);
  return Object.freeze([...rows.values()]);
}

/** {@link collectDynamicImportSpecifiers} per immutable module ({@link isImmutableNfNode}). */
const DYNAMIC_IMPORT_SPECIFIERS = new WeakMap<ProtoNode, readonly string[]>();

/** The dynamic import specifiers of `module`, walked once per immutable module. */
function moduleDynamicImportSpecifiersV1(module: ProtoNode): readonly string[] {
  const held = DYNAMIC_IMPORT_SPECIFIERS.get(module);
  if (held !== undefined) return held;
  const specifiers = collectDynamicImportSpecifiers(module);
  if (isImmutableNfNode(module)) DYNAMIC_IMPORT_SPECIFIERS.set(module, specifiers);
  return specifiers;
}

/**
 * The constant specifier of each `import()` (`constantImportSpecifierV1`): a computed one the
 * module fixes is checked as its literal would be. Runtime-analysis walker: a dynamic import is
 * executed code, never inside a type.
 */
function collectDynamicImportSpecifiers(module: ProtoNode): readonly string[] {
  const specifiers = new Set<string>();
  const walk = (node: ProtoNode): void => {
    const specifier = constantImportSpecifierV1(module, node);
    if (specifier !== undefined) specifiers.add(specifier);
    forEachRuntimeChild(node, walk);
  };
  walk(module);
  return [...specifiers].sort();
}

/**
 * Top-level names whose printed value binding can shadow ambient snapshot
 * component tags (KST_GENERATED_NAME_COLLISION). Distinct from `topLevelDecls` / export-map
 * membership: `ComponentDecl` joins the export map but is the file-scope
 * definition for its tag, not a shadow. Neither is a `const`
 * initialized by a Solid call that returns a component: `createContext` (the
 * context is its own provider, so `<ThemeContext value>` resolves to that
 * declaration), `lazy`, and `dynamic` from `@solidjs/web`.
 */
function snapshotTagShadowNames(module: ProtoNode, imports: readonly ImportBinding[]): string[] {
  const contextCreators = new Set(
    imports
      .filter(
        (binding) => COMPONENT_FACTORIES.get(binding.specifier)?.has(binding.imported) === true,
      )
      .map((binding) => binding.local),
  );
  const localsOf = (specifier: string, imported: string) =>
    new Set(
      imports
        .filter((binding) => binding.specifier === specifier && binding.imported === imported)
        .map((binding) => binding.local),
    );
  const createRouter = localsOf("@solidjs/router", "createRouter");
  const out: string[] = [];
  for (const stmt of moduleStatements(module)) {
    if (InlineServerFunction.is(stmt)) continue;
    if (SNAPSHOT_TAG_SHADOW_ATOM0_DECL_KINDS.has(stmt.kind)) {
      const name = namedDeclarationName(stmt);
      if (name === undefined) continue;
      out.push(name);
    } else if (stmt.kind === "VarDecl") {
      if (isContextDeclaration(stmt, contextCreators) || isRouterDeclaration(stmt, createRouter))
        continue;
      out.push(...declarationLocalNames(stmt));
    }
  }
  return out;
}

/** Solid calls whose result is a component, by the package that exports them. */
export const COMPONENT_FACTORIES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["solid-js", new Set(["createContext", "lazy"])],
  ["@solidjs/web", new Set(["dynamic"])],
]);

/** `const Name = createContext(…)`, or another {@link COMPONENT_FACTORIES} call imported as such. */
function isContextDeclaration(stmt: ProtoNode, contextCreators: ReadonlySet<string>): boolean {
  if (!VarDecl.is(stmt) || VarDecl.declKind(stmt) !== "const" || !Ident.is(VarDecl.target(stmt)))
    return false;
  const init = VarDecl.init(stmt);
  if (init === undefined) return false;
  // Split kind: CollectionDecl fails `Call.is` (it has no callee, so it is never a createContext local).
  const callee = Call.is(init) ? Call.callee(init) : New.is(init) ? New.callee(init) : undefined;
  return callee !== undefined && Ident.is(callee) && contextCreators.has(Ident.name(callee));
}

/**
 * `const Router = createRouter({ routes })`, a file-pages router root (`routes: fileRoutes(…)`)
 * or a route table: it is a component its file may render. Any other `createRouter` const is an
 * ordinary value.
 */
function isRouterDeclaration(stmt: ProtoNode, createRouter: ReadonlySet<string>): boolean {
  if (!VarDecl.is(stmt) || VarDecl.declKind(stmt) !== "const" || !Ident.is(VarDecl.target(stmt)))
    return false;
  const init = VarDecl.init(stmt);
  if (init === undefined || !Call.is(init) || Call.argCount(init) !== 1) return false;
  const callee = Call.callee(init);
  const options = Call.arg(init, 0);
  if (!Ident.is(callee) || !createRouter.has(Ident.name(callee)) || !ObjectLit.is(options))
    return false;
  return ObjectLit.properties(options).some(
    (property) => Prop.is(property) && Prop.key(property) === "routes",
  );
}

/**
 * KST_HTTP_METHOD_NAME_RESERVED: a top-level declaration named after an HTTP method is a route handler, never a
 * component, so a JSX tag cannot name it.
 */
export function httpMethodNameReservedError(name: string): NormalizeError {
  return new NormalizeError(
    "KST_HTTP_METHOD_NAME_RESERVED",
    `${name} is an HTTP method name, which is reserved for route handlers; a top-level declaration named ${name} is not a component, so rename the component`,
    { id: "rename-declaration", params: { name } },
  );
}

/** Refuse file-scoped values that shadow generated snapshot component tags. */
function refuseSnapshotTagShadows(
  files: ReadonlyArray<{
    readonly path: string;
    readonly proto: ProtoNode;
    readonly imports: readonly ImportBinding[];
  }>,
  refuseAtSite: (path: string, site: CandidateModuleSite, error: NormalizeError) => never,
): void {
  // File-scoped component tag shadows — ordinary value decls only
  // (not ComponentDecl; see snapshotTagShadowNames).
  for (const file of files) {
    const localNames = new Set(
      snapshotTagShadowNames(file.proto, file.imports).filter((name) => !/^[a-z]/.test(name)),
    );
    if (localNames.size === 0) continue;
    const tagsInFile = new Set(collectComponentTags(file.proto));
    if (tagsInFile.size === 0) continue;
    const sortedLocals = [...localNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of sortedLocals) {
      if (tagsInFile.has(name) && (HTTP_METHOD_EXPORT_NAMES as readonly string[]).includes(name)) {
        refuseAtSite(file.path, { kind: "declaration", name }, httpMethodNameReservedError(name));
      }
      if (tagsInFile.has(name)) {
        refuseAtSite(
          file.path,
          { kind: "declaration", name },
          new NormalizeError(
            "KST_GENERATED_NAME_COLLISION",
            `declaration name ${JSON.stringify(name)} shadows a snapshot component value required for TypeScript emission`,
            { id: "rename-declaration", params: { name } },
          ),
        );
      }
    }
  }
}

/**
 * Is every declaration in this file executed by the server module lane?
 *
 * An import binding is MODULE scope: admitting a package in a file that also
 * holds a client declaration would hand the package to the client executor,
 * which cannot load it. So the question is about the whole file, not about the
 * function that happens to use the binding, and the answer is conservative —
 * anything this rule cannot place refuses, and refusing is KST_UNRESOLVED_IMPORT with its
 * existing repair, not a new code.
 *
 * Qualifies: a `"use server"` `FuncDecl` or a retained named
 * `InlineServerCallableDecl`. Both are server callable representations with the
 * same selected executor policy. An unmarked plain function does not qualify.
 *
 * An earlier draft tolerated a NON-exported plain function beside the marked
 * ones, on the theory that it is a private helper of those bodies. That is not
 * what the rest of the system thinks it is: derive plans captures for an
 * unmarked `FuncDecl` as CLIENT, so a helper reading the admitted binding
 * refuses KST_INLINE_HANDLER_INVALID `unresolved-ref` at derive after this rule admitted it at
 * normalize — two authorities disagreeing about one file. The "tier-neutral
 * helper" (a module `"use server"` directive marks EXPORTED functions only) is a
 * real authoring shape, but until it has a tier the project service agrees with, the
 * honest answer here is to refuse. Repair: mark the helper too, or inline it.
 */
function isServerTierFile(module: ProtoNode): boolean {
  let hasServerFunction = false;
  for (const stmt of moduleStatements(module)) {
    // An import statement binds names for the functions; it is not a client-tier statement.
    if (isImportStatement(stmt) && stmt.exported !== true) continue;
    // Nor is the module's assembly record, which is metadata of either tier.
    if (stmt.kind === "Assembly") continue;
    if (InlineServerFunction.is(stmt)) return false;
    if (FuncDecl.is(stmt) && FuncDecl.serverTier(stmt)) {
      hasServerFunction = true;
      continue;
    }
    if (InlineServerCallableDecl.is(stmt)) {
      hasServerFunction = true;
      continue;
    }
    return false;
  }
  return hasServerFunction;
}

type ProjectImportRefusal = (
  path: string,
  site: CandidateModuleSite,
  error: NormalizeError,
) => never;

/** The name a `type` alias or `interface` declares, or undefined for any other node. */
function typeDeclarationName(node: NodeLike): string | undefined {
  if (TypeAliasDecl.is(node)) return TypeAliasDecl.name(node);
  if (InterfaceDecl.is(node)) return InterfaceDecl.name(node);
  return undefined;
}

/** Index of the re-exported binding `name` of an exported named import, or -1. */
function reExportBindingIndex(
  node: SplitNodeOf<"ImportDecl", ProtoNode | NormNode>,
  name: string,
): number {
  for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
    if (ImportDecl.bindingImported(node, index) === name) return index;
  }
  return -1;
}

/**
 * Each exported name with the modules that export it, in path order. Two modules may export one
 * name, so this answers "who could provide `name`", never "which declaration is `name`".
 */
export function exportOwnersV1(
  buckets: ReadonlyMap<string, readonly string[]>,
): Map<string, readonly string[]> {
  const owners = new Map<string, readonly string[]>();
  for (const name of [...buckets.keys()].sort()) {
    owners.set(name, Object.freeze([...new Set(buckets.get(name)!)].sort()));
  }
  return owners;
}

/** The exported type names of `module`: its type aliases, interfaces and entities. */
function exportedTypeNamesOf(module: ProtoNode | NormNode): string[] {
  const names: string[] = [];
  for (const statement of moduleStatements(module)) {
    if (statement.exported !== true) continue;
    const name =
      typeDeclarationName(statement) ?? (isEntityDecl(statement) ? declName(statement) : undefined);
    if (name !== undefined) names.push(name);
  }
  return names;
}

function assertDynamicImportTargets(
  path: string,
  specifiers: readonly string[],
  reExports: (specifier: string) => boolean,
  refuseAtSite: ProjectImportRefusal,
): void {
  for (const specifier of specifiers) {
    if (isProjectSpecifier(specifier) && reExports(specifier))
      refuseAtSite(
        path,
        { kind: "dynamic-import", specifier },
        new NormalizeError(
          "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
          `import(${JSON.stringify(specifier)}) names a module with re-exports; import the declaring module`,
          { id: "use-named" },
        ),
      );
  }
}

/** Type namespace and installed membership rules shared by source and retained NF admission. */
function assertProjectTypeImports(
  path: string,
  module: ProtoNode,
  options: LoweredProjectOptionsV1,
  /** The exported type names the module at `path` declares. */
  typeExports: (path: string) => readonly string[],
  resolveTypeImport: (target: ImportTargetV1, imported: string) => string | null,
  /** The exported value names the module at `path` declares. */
  valueExports: (path: string) => readonly string[],
  spell: (target: ImportTargetV1) => string,
  refuseAtSite: ProjectImportRefusal,
): void {
  const seenTypeLocals = new Set<string>();
  const seenImportLocals = new Set<string>();
  // Interfaces of one name merge, as in TypeScript; a type alias shares its name with nothing.
  const interfaceLocals = new Set<string>();
  for (const statement of moduleStatements(module)) {
    const name = typeDeclarationName(statement);
    if (name !== undefined) {
      const merges = InterfaceDecl.is(statement) && interfaceLocals.has(name);
      if (InterfaceDecl.is(statement)) interfaceLocals.add(name);
      if (seenTypeLocals.has(name) && !merges) {
        refuseAtSite(
          path,
          { kind: "type-alias", name },
          new NormalizeError(
            "KST_DUPLICATE_TYPE_NAME",
            `type local ${JSON.stringify(name)} is bound more than once in ${path}`,
            { id: "rename-declaration", params: { name } },
          ),
        );
      }
      seenTypeLocals.add(name);
    }
  }
  for (const statement of moduleStatements(module)) {
    // A re-export binds no local; its names are validated where re-exports resolve.
    if (statement.exported === true) continue;
    if (NamespaceImportDecl.is(statement)) {
      const target = importTargetOf(statement)!;
      const specifier = spell(target);
      const local = NamespaceImportDecl.local(statement);
      if (
        NamespaceImportDecl.mode(statement) === "type"
          ? seenTypeLocals.has(local)
          : seenImportLocals.has(local)
      ) {
        if (seenImportLocals.has(local))
          refuseAtSite(path, { kind: "import-local", local }, duplicateImportRefusal(path, local));
        refuseAtSite(
          path,
          { kind: "import-local", local },
          new NormalizeError(
            "KST_DUPLICATE_TYPE_NAME",
            `type local ${JSON.stringify(local)} is bound more than once in ${path}`,
            { id: "rename-declaration", params: { name: local } },
          ),
        );
      }
      seenTypeLocals.add(local);
      seenImportLocals.add(local);
      // The injected membership and the type roster are both consulted; neither shadows the other.
      const injected = options.authorImportableMembership?.get(specifier);
      const types = AUTHOR_IMPORTABLE_TYPE_EXPORTS.get(specifier);
      const admits = (member: string) =>
        injected?.has(member) === true || types?.has(member) === true;
      const members = NamespaceImportDecl.members(statement);
      // A value namespace without type or JSX members is admitted as its `*` value binding.
      if (NamespaceImportDecl.mode(statement) === "value" && members.length === 0) continue;
      if (
        target.kind !== "package" ||
        options.admitsVehicleSpecifier?.(specifier) !== true ||
        (injected === undefined && types === undefined
          ? specifier.startsWith(RESERVED_CAPABILITY_PREFIX) ||
            specifier.startsWith(PRIVATE_WORKSPACE_PACKAGE_PREFIX)
          : members.some((member) => !admits(member)))
      ) {
        const missing = members.find((member) => !admits(member)) ?? "*";
        refuseAtSite(
          path,
          { kind: "import-local", local },
          new NormalizeError(
            "KST_UNRESOLVED_IMPORT",
            `namespace type member ${JSON.stringify(missing)} from ${JSON.stringify(specifier)} is not an admitted installed export`,
            fixImportRepair(missing, typeBindingCandidates(injected, types)),
          ),
        );
      }
      continue;
    }
    if (!ImportDecl.is(statement)) continue;
    const importTarget = importTargetOf(statement)!;
    const specifier = spell(importTarget);
    for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
      const mode = ImportDecl.bindingMode(statement, index);
      const imported = ImportDecl.bindingImported(statement, index);
      const local = ImportDecl.bindingLocal(statement, index);
      // A value binding has a type meaning only when its export has one, which a module's own
      // type declaration may share (TypeScript merges them); it still conflicts with an import.
      if (mode === "type" ? seenTypeLocals.has(local) : seenImportLocals.has(local)) {
        if (seenImportLocals.has(local))
          refuseAtSite(path, { kind: "import-local", local }, duplicateImportRefusal(path, local));
        refuseAtSite(
          path,
          { kind: "import-local", local },
          new NormalizeError(
            "KST_DUPLICATE_TYPE_NAME",
            mode === "type"
              ? `type local ${JSON.stringify(local)} is bound more than once in ${path}`
              : `import local ${JSON.stringify(local)} is bound by more than one import in ${path}`,
            { id: "rename-declaration", params: { name: local } },
          ),
        );
      }
      seenTypeLocals.add(local);
      seenImportLocals.add(local);
      if (mode !== "type") continue;
      if (importTarget.kind !== "package") {
        const target = resolveTypeImport(importTarget, imported);
        // A type-only import may name a value: it binds the value for type positions only
        // (`typeof mails`), and the installed type checker refuses any use of it as a value.
        const values = target === null ? [] : valueExports(target);
        const types = target === null ? [] : typeExports(target);
        if (target === null || (!types.includes(imported) && !values.includes(imported))) {
          refuseAtSite(
            path,
            { kind: "import-local", local },
            new NormalizeError(
              "KST_UNRESOLVED_IMPORT",
              `type import ${JSON.stringify(imported)} from ${JSON.stringify(specifier)} does not resolve to an exported declaration`,
              projectFixImportRepair(
                fixImportRepair(imported, [...new Set([...types, ...values])].sort()),
                specifier,
                importTarget,
              ),
            ),
          );
        }
      } else {
        const admitted = options.admitsVehicleSpecifier?.(specifier) === true;
        const injected = options.authorImportableMembership?.get(specifier);
        const types = AUTHOR_IMPORTABLE_TYPE_EXPORTS.get(specifier);
        // Ordinary installed package declarations are checked by the same installed
        // TypeScript authority as value imports. First-party rosters remain closed: a type
        // binding names a type export or a value export (an unread value import is one).
        if (
          !reservedValueExportAdmitted(specifier, imported, options) &&
          (!admitted ||
            specifier.startsWith(PRIVATE_WORKSPACE_PACKAGE_PREFIX) ||
            (specifier.startsWith(RESERVED_CAPABILITY_PREFIX) &&
              injected?.has(imported) !== true &&
              types?.has(imported) !== true))
        ) {
          refuseAtSite(
            path,
            { kind: "import-local", local },
            new NormalizeError(
              "KST_UNRESOLVED_IMPORT",
              `type import ${JSON.stringify(imported)} from ${JSON.stringify(specifier)} is not an admitted installed export`,
              fixImportRepair(imported, typeBindingCandidates(injected, types)),
            ),
          );
        }
      }
    }
  }
}

/**
 * A type binding's repair candidates: its specifier's injected membership (for `karst/catalog`,
 * the runtime components and utilities) and type roster together. A value binding never reads the
 * type roster (`reservedValueExportAdmitted`, the value import admission).
 */
function typeBindingCandidates(
  injected: ReadonlySet<string> | undefined,
  types: ReadonlySet<string> | undefined,
): string[] {
  return [...new Set([...(injected ?? []), ...(types ?? [])])].sort();
}

/**
 * Whether the value roster of a `karst/` module admits `imported`: a capability module's named
 * exports (its canonical one), an author-importable package's classified exports, or any named
 * table of `karst/db/schema`. Mirrors the value import admission.
 */
function reservedValueExportAdmitted(
  specifier: string,
  imported: string,
  options: LoweredProjectOptionsV1,
): boolean {
  if (specifier === "karst/db/schema") return imported !== "default";
  if (isReservedCapabilitySpecifier(specifier)) {
    const canonical = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(specifier)!;
    return (RESERVED_MODULE_NAMED_EXPORTS.get(specifier) ?? new Set([canonical])).has(imported);
  }
  if (!isAuthorImportableSpecifier(specifier)) return false;
  if (options.admitsVehicleSpecifier?.(specifier) !== true) return false;
  const membership =
    AUTHOR_IMPORTABLE_NAMED_EXPORTS.get(specifier) ??
    options.authorImportableMembership?.get(specifier);
  return membership?.has(imported) === true;
}

/** Import aliases are module bindings, independently of their package or project resolution. */
function duplicateImportRefusal(path: string, name: string): NormalizeError {
  return new NormalizeError(
    "KST_DUPLICATE_IMPORT_LOCAL",
    `import local ${JSON.stringify(name)} is bound by more than one import in ${path}; ` +
      "remove or replace the conflicting import binding, or alias one binding if both are needed",
    { id: "resolve-import-collision", params: { name } },
  );
}

/** A value import local is bound by no other import and no module value declaration. */
function assertUniqueImportLocals(
  path: string,
  module: ProtoNode,
  imports: readonly ImportBinding[],
  refuseAtSite: ProjectImportRefusal,
): void {
  const owners = new Set<string>();
  const declared = assertUniqueModuleValueDeclarations(module);
  for (const binding of imports) {
    if (owners.has(binding.local))
      refuseAtSite(
        path,
        { kind: "import-local", local: binding.local },
        duplicateImportRefusal(path, binding.local),
      );
    if (declared.has(binding.local))
      refuseAtSite(
        path,
        { kind: "import-local", local: binding.local },
        new NormalizeError(
          "KST_DUPLICATE_DECLARATION",
          `import local ${JSON.stringify(binding.local)} is also declared in ${path}; rename the declaration or alias the import`,
          { id: "rename-declaration", params: { name: binding.local } },
        ),
      );
    owners.add(binding.local);
  }
}

/** CSS is browser-only: a server-tier file selects no CSS. */
function assertProjectCssImports(
  path: string,
  module: ProtoNode | NormNode,
  refuseAtSite: ProjectImportRefusal,
): void {
  if (!isServerTierFile(module as ProtoNode)) return;
  const css = moduleStatements(module).find(
    (statement) =>
      SideEffectImport.is(statement) &&
      SideEffectImport.targetKind(statement) === "project" &&
      SideEffectImport.target(statement).endsWith(".css"),
  );
  if (css === undefined) return;
  const specifier = importTargetSpecifier(importTargetOf(css)!, path, new Set());
  refuseAtSite(
    path,
    { kind: "import", specifier, imported: null },
    new NormalizeError(
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      `server module cannot select browser CSS ${JSON.stringify(specifier)}`,
      { id: "remove-import", params: { specifier } },
    ),
  );
}

/** Static Node policy precedes executor-specific package admission in both paths. */
function assertStaticNodeBuiltinImport(
  path: string,
  serverTier: boolean,
  binding: ImportBinding,
  options: LoweredProjectOptionsV1,
  changeUrls: readonly string[],
  refuseAtSite: ProjectImportRefusal,
): void {
  if (
    options.nodeBuiltinImports !== "admitted" &&
    isNodeBuiltinImport(binding.specifier, serverTier)
  ) {
    refuseAtSite(
      path,
      { kind: "import-local", local: binding.local },
      nodeBuiltinImportRefusal(binding.specifier),
    );
  }
  if (
    options.databaseEngine === "sqlite" &&
    (isPostgresSqlSpecifier(binding.specifier) ||
      (binding.specifier === "karst/db" && binding.imported === "drizzle"))
  ) {
    refuseAtSite(
      path,
      { kind: "import-local", local: binding.local },
      databaseEngineImportRefusal(
        binding.specifier,
        binding.imported === "*" ? undefined : binding.imported,
      ),
    );
  }
  const url = urlImportRefusal(binding.specifier, options, changeUrls);
  if (url !== undefined) refuseAtSite(path, { kind: "import-local", local: binding.local }, url);
}

const isUrlSpecifier = (specifier: string) => /^https?:\/\//u.test(specifier);

/** Every URL the modules import statically or by constant `import()`, sorted and distinct. */
function changeUrlsOf(
  files: readonly {
    readonly imports: readonly ImportBinding[];
    readonly dynamic: readonly string[];
  }[],
): readonly string[] {
  return [
    ...new Set(
      files.flatMap((file) =>
        [...file.imports.map((binding) => binding.specifier), ...file.dynamic].filter(
          isUrlSpecifier,
        ),
      ),
    ),
  ].sort();
}

/** The caller's refusal of a URL import, or undefined. */
function urlImportRefusal(
  specifier: string,
  options: LoweredProjectOptionsV1,
  changeUrls: readonly string[],
): NormalizeError | undefined {
  if (options.urlImports === undefined || !isUrlSpecifier(specifier)) return undefined;
  return options.urlImports(specifier, changeUrls);
}

/**
 * Route owners provide resolution; the export-ownership check and refusal are shared. `targetExports`
 * holds the names a value import can name at the module the specifier resolves to
 * (`importableValueNames`), and is empty when it names no module.
 */
/**
 * KST_UNRESOLVED_IMPORT detail for a project import its target does not export: a default import of a
 * module without a default, and a named import of a default-only declaration, say which form the
 * module does export. Otherwise undefined, and the caller states its own unresolved detail.
 */
export function defaultImportMismatchDetailV1(
  binding: Pick<ImportBinding, "local" | "imported" | "specifier">,
  targetModule: ProtoNode | NormNode | undefined,
): string | undefined {
  if (binding.imported === DEFAULT_EXPORT_NAME) {
    return `default import ${JSON.stringify(binding.local)} from ${JSON.stringify(binding.specifier)} does not resolve: the module has no default export; import one of its named exports`;
  }
  return targetModule !== undefined && defaultExportLocalNameV1(targetModule) === binding.imported
    ? `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(binding.specifier)} names the module's default export, which has no named export; use a default import: \`import ${binding.local} from\` the same module`
    : undefined;
}

function assertProjectValueImport(
  path: string,
  binding: ImportBinding,
  resolved: boolean,
  targetExports: readonly string[],
  retainUnresolved: boolean,
  refuseAtSite: ProjectImportRefusal,
  targetModule?: ProtoNode | NormNode,
): boolean {
  if (resolved) return true;
  const detail =
    defaultImportMismatchDetailV1(binding, targetModule) ??
    `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(binding.specifier)} does not resolve to an exported declaration`;
  if (!retainUnresolved)
    refuseAtSite(
      path,
      { kind: "import-local", local: binding.local },
      new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        detail,
        fixImportRepair(binding.imported, targetExports),
      ),
    );
  return false;
}

/** The executor's foreign import policy, applied identically to cold and covered projects. */
function assertForeignValueImport(
  path: string,
  module: ProtoNode,
  serverTier: boolean,
  binding: ImportBinding,
  options: LoweredProjectOptionsV1,
  refuseAtSite: ProjectImportRefusal,
  /** Before classification: defers a drizzle query operator refusal until server query kinds are known. */
  deferDrizzleOperator?: (refuse: () => never) => void,
): void {
  const refuseImport = (
    binding: ImportBinding,
    detail: string,
    candidates: readonly string[],
  ): never =>
    refuseAtSite(
      path,
      { kind: "import-local", local: binding.local },
      new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(binding.specifier)} ${detail}`,
        fixImportRepair(binding.imported, candidates),
      ),
    );
  if (binding.specifier.startsWith(PRIVATE_WORKSPACE_PACKAGE_PREFIX)) {
    refuseImport(
      binding,
      "names a private Karst workspace package, not an authored project interface",
      RESERVED_CAPABILITY_CANDIDATES,
    );
  }
  // Generated physical schema is a machine-owned module. The project service
  // resolves its exact table exports from the complete collection roster;
  // this syntactic pass cannot infer that roster from an import spelling.
  if (binding.specifier === "karst/db/schema" && binding.imported !== "default") {
    return;
  }
  if (binding.specifier.startsWith(RESERVED_CAPABILITY_PREFIX)) {
    if (isReservedCapabilitySpecifier(binding.specifier)) {
      const canonicalExport = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(binding.specifier)!;
      const namedExports =
        RESERVED_MODULE_NAMED_EXPORTS.get(binding.specifier) ?? new Set([canonicalExport]);
      if (binding.imported !== "*" && !namedExports.has(binding.imported)) {
        refuseImport(
          binding,
          "does not name the capability module's canonical export",
          [...namedExports].sort(),
        );
      }
      return;
    }
    // A capability-roster miss is refused before either generic package
    // predicate can widen the reserved first-party scope. Stage 4c selects
    // `karst/catalog` only with its classified production membership.
    //
    // Still deliberately the vehicle arm only, NOT the server one. The server
    // tier already admits any specifier, so opening the reserved-scope arm
    // there too would mean a server author who typos `karst/db` as
    // `karst/dbb` silently gets a foreign module instead of the roster in
    // `candidates` — and the server tier is where capability imports actually
    // live, so that is the worst place to spend that diagnostic. Nothing
    // needs it: no server-tier `@karst/` import exists outside the roster.
    // When one does, admitting it is a roster entry plus a `serverTier` arm
    // here with a test beside it, same as the vehicle's.
    //
    // `!serverTier` is load-bearing and was missing on the first pass. The
    // vehicle predicate is injected for the whole PROJECT, not per file, so
    // on a vehicle project a `"use server"` file reached the fallthrough
    // anyway and lost the roster hint that the paragraph above exists to
    // keep — and a vehicle fixture with a server file is exactly that
    // set. The no-allow-list rule is about what the CLIENT tier
    // may import from OUTSIDE this scope; inside it, the reserved-scope roster rules.
    //
    // `candidates` follows the same tier split, because a candidate list is a
    // repair the author can take: on a vehicle file both rosters are things
    // this file may import, everywhere else only the capabilities are.
    const onVehicle = !serverTier && options.admitsVehicleSpecifier?.(binding.specifier) === true;
    if (onVehicle && isAuthorImportableSpecifier(binding.specifier)) {
      // Named-only on this roster. Capability modules keep their canonical
      // star exception; author-importable packages have no canonical export,
      // so `*` and default fail KST_IMPORT_EXPORT_FORM_UNSUPPORTED here. Continuing on specifier
      // membership alone would admit an unused namespace import because
      // print drops unused imports after this seam.
      if (binding.imported === "*" || binding.imported === "default") {
        refuseAtSite(
          path,
          { kind: "import-local", local: binding.local },
          new NormalizeError(
            "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
            binding.imported === "*"
              ? "namespace imports are not admitted for author-importable packages; use named imports"
              : "author-importable packages have no default export; use named imports",
            { id: "use-named" },
          ),
        );
      }
      const membership =
        AUTHOR_IMPORTABLE_NAMED_EXPORTS.get(binding.specifier) ??
        options.authorImportableMembership?.get(binding.specifier);
      if (membership === undefined || !membership.has(binding.imported)) {
        refuseImport(
          binding,
          "does not name a classified export of this package",
          membership === undefined ? [] : [...membership].sort(),
        );
      }
      return;
    }
    refuseImport(
      binding,
      onVehicle
        ? "is not an admitted karst/ module — the scope is reserved"
        : "does not name a reserved capability module",
      onVehicle ? RESERVED_SCOPE_CANDIDATES : RESERVED_CAPABILITY_CANDIDATES,
    );
  }
  if (serverTier && options.admitsServerTierSpecifier?.(binding.specifier) === true) return;
  if (
    binding.specifier === "drizzle-orm" &&
    DRIZZLE_QUERY_OPERATORS.has(binding.imported) &&
    fileAdmitsDrizzleQueryOperators(module)
  ) {
    return;
  }
  if (options.admitsVehicleSpecifier?.(binding.specifier) === true) return;
  const refuseHere = (): never =>
    refuseImport(binding, "is not admitted here — this file's executor cannot load a module", []);
  if (
    deferDrizzleOperator !== undefined &&
    binding.specifier === "drizzle-orm" &&
    DRIZZLE_QUERY_OPERATORS.has(binding.imported)
  ) {
    deferDrizzleOperator(refuseHere);
    return;
  }
  // Not "does not resolve to an exported declaration" — the specifier names
  // a module, and no export in this project is the thing it failed to find.
  // What is wrong is WHERE it sits, so no name of that module is a candidate.
  refuseHere();
}

function assertProjectDynamicImports(
  path: string,
  serverTier: boolean,
  specifiers: readonly string[],
  options: LoweredProjectOptionsV1,
  changeUrls: readonly string[],
  projectModuleExists: (specifier: string) => boolean,
  refuseAtSite: ProjectImportRefusal,
): void {
  const refuseImport = (
    binding: ImportBinding,
    detail: string,
    candidates: readonly string[],
    site: CandidateModuleSite,
  ): never =>
    refuseAtSite(
      path,
      site,
      new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(binding.specifier)} ${detail}`,
        fixImportRepair(binding.imported, candidates),
      ),
    );
  for (const specifier of specifiers) {
    const binding: ImportBinding = { local: "*", imported: "*", specifier };
    const dynamicSite = { kind: "dynamic-import", specifier } as const;
    if (options.nodeBuiltinImports !== "admitted" && isNodeBuiltinImport(specifier, serverTier)) {
      refuseAtSite(path, dynamicSite, nodeBuiltinImportRefusal(specifier));
    }
    // A dynamic `karst/db` reaches `drizzle` only by reading the namespace, which refuses at run
    // time (KST_DRIZZLE_ON_SQLITE_AT_RUNTIME).
    if (options.databaseEngine === "sqlite" && isPostgresSqlSpecifier(specifier)) {
      refuseAtSite(path, dynamicSite, databaseEngineImportRefusal(specifier));
    }
    const url = urlImportRefusal(specifier, options, changeUrls);
    if (url !== undefined) refuseAtSite(path, dynamicSite, url);
    if (isProjectSpecifier(specifier)) {
      if (!projectModuleExists(specifier)) {
        refuseAtSite(
          path,
          dynamicSite,
          new NormalizeError(
            "KST_UNRESOLVED_IMPORT",
            `import(${JSON.stringify(specifier)}) does not resolve to a project module`,
            {
              id: "fix-import",
              params: { name: "*", candidates: [], specifier, reason: "missing-module" },
            },
          ),
        );
      }
      continue;
    }
    if (specifier.startsWith(PRIVATE_WORKSPACE_PACKAGE_PREFIX)) {
      refuseImport(
        binding,
        "names a private Karst workspace package, not an authored project interface",
        RESERVED_CAPABILITY_CANDIDATES,
        dynamicSite,
      );
    }
    if (specifier.startsWith(RESERVED_CAPABILITY_PREFIX)) {
      if (specifier === "karst/db/schema") continue;
      const onVehicle = !serverTier && options.admitsVehicleSpecifier?.(specifier) === true;
      if (
        isReservedCapabilitySpecifier(specifier) ||
        (onVehicle && isAuthorImportableSpecifier(specifier))
      ) {
        continue;
      }
      refuseImport(
        binding,
        onVehicle
          ? "is not an admitted karst/ module — the scope is reserved"
          : "does not name a reserved capability module",
        onVehicle ? RESERVED_SCOPE_CANDIDATES : RESERVED_CAPABILITY_CANDIDATES,
        dynamicSite,
      );
    }
    if (serverTier && options.admitsServerTierSpecifier?.(specifier) === true) continue;
    if (options.admitsVehicleSpecifier?.(specifier) === true) continue;
    refuseImport(
      binding,
      "is not admitted here — this file's executor cannot load a module",
      [],
      dynamicSite,
    );
  }
}

function exportedDeclarationNames(module: ProtoNode | NormNode | undefined): string[] {
  // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
  return [
    ...new Set(
      (module === undefined ? [] : moduleStatements(module)).flatMap((child) =>
        child.exported !== true
          ? []
          : ImportDecl.is(child)
            ? Array.from({ length: ImportDecl.bindingCount(child) }, (_, at) =>
                ImportDecl.bindingImported(child, at),
              )
            : typeDeclarationName(child) !== undefined
              ? [typeDeclarationName(child)!]
              : declarationLocalNames(child),
      ),
    ),
  ].sort();
}

/** The names a value import can name at `module`: its exported values and its value re-exports, sorted. */
function importableValueNames(module: ProtoNode | NormNode | undefined): string[] {
  if (module === undefined) return [];
  // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
  const reExported = moduleStatements(module).flatMap((child) =>
    !ImportDecl.is(child) || child.exported !== true
      ? []
      : Array.from({ length: ImportDecl.bindingCount(child) }, (_, at) => at)
          .filter((at) => ImportDecl.bindingMode(child, at) === "value")
          .map((at) => ImportDecl.bindingImported(child, at)),
  );
  return [...new Set([...boundExportNames(module), ...reExported])].sort();
}

/** Export mode and resolution rules are independent of the source or retained-tree route owner. */
function assertProjectReExport(
  path: string,
  node: ProtoNode,
  declaringPath: (target: ImportTargetV1, name: string) => string | null,
  typeOnly: (path: string, name: string) => boolean,
  candidates: (target: ImportTargetV1, name: string) => readonly string[],
  resolve: ImportTargetResolver,
  spell: (target: ImportTargetV1) => string,
  retainUnresolved: boolean,
  refuseAtSite: ProjectImportRefusal,
): void {
  // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
  if (!ImportDecl.is(node) || node.exported !== true) return;
  const target = importTargetOf(node)!;
  const specifier = spell(target);
  for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
    const name = ImportDecl.bindingImported(node, index);
    const declaring = declaringPath(target, name);
    const site = { kind: "import-target", target, resolve, imported: name } as const;
    if (
      declaring !== null &&
      ImportDecl.bindingMode(node, index) === "value" &&
      typeOnly(declaring, name)
    ) {
      refuseAtSite(
        path,
        site,
        new NormalizeError(
          "KST_UNRESOLVED_IMPORT",
          `re-export ${JSON.stringify(name)} from ${JSON.stringify(specifier)} in ${path} names a type; write \`export { type ${name} } from\``,
          fixImportRepair(name, []),
        ),
      );
    }
    if (declaring === null && !retainUnresolved)
      refuseAtSite(
        path,
        site,
        new NormalizeError(
          "KST_UNRESOLVED_IMPORT",
          `re-export ${JSON.stringify(name)} from ${JSON.stringify(specifier)} in ${path} does not resolve to an exported declaration`,
          fixImportRepair(name, candidates(target, name)),
        ),
      );
  }
}

/**
 * The module declaring the export `name` of the module at `path`, following its re-exports through
 * `moduleAt`: null when the chain ends at a module that does not declare it, a missing module or a
 * cycle.
 */
export function declaringExportPathV1(
  path: string,
  name: string,
  moduleAt: (path: string) => NormNode | undefined,
  seen: Set<string> = new Set(),
): string | null {
  if (seen.has(path)) return null;
  seen.add(path);
  const module = moduleAt(path);
  if (module === undefined) return null;
  if (name === DEFAULT_EXPORT_NAME)
    return defaultExportLocalNameV1(module) === undefined ? null : path;
  // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
  if (
    moduleStatements(module).some(
      (node) =>
        !ImportDecl.is(node) &&
        node.exported === true &&
        (typeDeclarationName(node) !== undefined
          ? typeDeclarationName(node) === name
          : declarationLocalNames(node).includes(name)),
    )
  )
    return path;
  for (const node of moduleStatements(module)) {
    if (!ImportDecl.is(node) || node.exported !== true || reExportBindingIndex(node, name) < 0)
      continue;
    if (ImportDecl.targetKind(node) === "project")
      return declaringExportPathV1(ImportDecl.target(node), name, moduleAt, seen);
  }
  return null;
}

function projectReExportedAsType(
  path: string,
  name: string,
  moduleAt: (path: string) => ProtoNode | NormNode | undefined,
  targetOf: (target: ImportTargetV1) => string | null,
): boolean {
  const seen = new Set<string>();
  for (let current: string | null = path; current !== null && !seen.has(current);) {
    seen.add(current);
    // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
    const module = moduleAt(current);
    const row =
      module === undefined
        ? undefined
        : moduleStatements(module).find(
            (node) =>
              ImportDecl.is(node) &&
              node.exported === true &&
              reExportBindingIndex(node, name) >= 0,
          );
    if (row === undefined || !ImportDecl.is(row)) return false;
    if (ImportDecl.bindingMode(row, reExportBindingIndex(row, name)) === "type") return true;
    current = targetOf(importTargetOf(row)!);
  }
  return false;
}

function assertValueImportReExportMode(
  path: string,
  binding: ImportBinding,
  exportedAsType: boolean,
  refuseAtSite: ProjectImportRefusal,
): void {
  if (exportedAsType)
    refuseAtSite(
      path,
      { kind: "import-local", local: binding.local },
      new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `import ${JSON.stringify(binding.imported)} from ${JSON.stringify(binding.specifier)} names a type-only re-export; write \`import { type ${binding.imported} }\``,
        fixImportRepair(binding.imported, []),
      ),
    );
}

/**
 * Query/action sources live in mixed files that are not server-tier.
 * Runtime-analysis walker: server functions never occur inside a type.
 */
function fileAdmitsDrizzleQueryOperators(module: ProtoNode): boolean {
  const visit = (node: ProtoNode): boolean =>
    InlineServerCallableDecl.is(node) ||
    InlineServerFunction.is(node) ||
    node.kind === "RouterServerQueryDecl" ||
    isServerTierFunction(node) ||
    someRuntimeChild(node, visit);
  return visit(module);
}

/** Drizzle helpers admitted in a native server query source module. */
const DRIZZLE_QUERY_OPERATORS: ReadonlySet<string> = new Set(["eq", "asc", "desc"]);

function compareBindings(a: ImportBinding, b: ImportBinding): number {
  if (a.specifier < b.specifier) return -1;
  if (a.specifier > b.specifier) return 1;
  if (a.imported < b.imported) return -1;
  if (a.imported > b.imported) return 1;
  if (a.local < b.local) return -1;
  if (a.local > b.local) return 1;
  return 0;
}

/**
 * The first JSX element reference of `path` that no lane binds (E): normalization defers each
 * element-position identifier its module does not declare (`enforceElementIdsAndReferences`), and
 * one that no import, deferred capability namespace, `undefined` or ambient of its tier binds
 * refuses KST_UNRESOLVED_IDENTIFIER (`refuseUnresolvedElementAttrRef`). Cold normalization and the kept-NF gate
 * (`checkKeptProjectNfV1`) both ask this.
 */
function unboundElementReferenceV1(
  path: string,
  references: ReadonlyArray<UnresolvedElementIdentRef>,
  resolvedLocals: ReadonlySet<string>,
  options: LoweredProjectOptionsV1,
): UnresolvedElementIdentRef | undefined {
  const programAmbient =
    options.programAmbient?.modulePaths.has(path) === true
      ? options.programAmbient.names
      : undefined;
  // Lexical/import bindings already had their chance. An unshadowed pinned open-client ambient is
  // an ordinary JavaScript reference, not an unresolved authored capture.
  return references.find(
    (reference) =>
      !resolvedLocals.has(reference.name) &&
      options.isDeferredCapabilityNamespace?.(reference.name) !== true &&
      reference.name !== "undefined" &&
      !(programAmbient === undefined
        ? isPinnedOpenClientAmbientName(reference.name)
        : programAmbient.has(reference.name)),
  );
}

/** With auto-repair off, a name the roster would supply refuses instead. */
function unrepairedImportError(binding: ImportBinding): NormalizeError {
  return new NormalizeError(
    "KST_UNRESOLVED_IMPORT",
    `unbound name ${JSON.stringify(binding.local)} needs an explicit import from ${JSON.stringify(binding.specifier)} (auto-repair is off)`,
    fixImportRepair(binding.local, [`${binding.specifier}#${binding.imported}`]),
  );
}

/**
 * The KST_UNRESOLVED_IMPORT refusal of a file's free reads: a name with more than one admitted provider, or,
 * with auto-repair off, the first name a provider would supply. `name` locates the read.
 */
function postLoweringImportRefusal(
  plan: PostLoweringImportPlan,
  autoRepair: boolean,
): Readonly<{ name: string; error: NormalizeError }> | undefined {
  const ambiguity = plan.ambiguities[0];
  if (ambiguity !== undefined) {
    return {
      name: ambiguity.name,
      error: new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `unbound name ${JSON.stringify(ambiguity.name)} has multiple admitted import providers: ${ambiguity.providers.map((provider) => JSON.stringify(provider)).join(", ")}`,
        fixImportRepair(
          ambiguity.name,
          ambiguity.providers.map((provider) => `${provider}#${ambiguity.name}`),
        ),
      ),
    };
  }
  const unrepaired = plan.synthesized[0];
  return autoRepair || unrepaired === undefined
    ? undefined
    : { name: unrepaired.local, error: unrepairedImportError(unrepaired) };
}

/** Project normalization options the NF operation executor assumes: Solid on the client vehicle. */
const NF_EDIT_IMPORT_OPTIONS: LoweredProjectOptionsV1 = {
  admitsVehicleSpecifier: (specifier) => specifier === "solid-js" || specifier === "karst/catalog",
};

/**
 * The KST_UNRESOLVED_IMPORT refusal that project normalization, with auto-repair off, raises for the free reads
 * of `module`: a read of a value that another project module exports, or of a known
 * Solid or injected catalog export outside a server-tier file, that no import binds and that is
 * not a global (`isAdmittedGlobalRead`). A value that
 * more than one other module exports is ambiguous and refuses whatever the auto-repair setting.
 * `owners` maps each exported value name of the project (`exportedValueNamesV1`) to the
 * modules that export it (`exportOwnersV1`). The NF operation executor checks edited modules with
 * it, so an edit never applies a read that cold normalization of its print refuses. The refusal
 * names one of the module's free reads or unbound component tags. The host supplies the same
 * catalog membership it supplies to normalization.
 */
export function unimportedReadRefusalV1(
  module: Readonly<{
    path: string;
    nf: ProtoNode;
    imports: readonly ImportBinding[];
    unboundComponentTags: readonly string[];
  }>,
  owners: ReadonlyMap<string, readonly string[]>,
  knownPaths: ProjectPathLookup,
  catalogMembership?: ReadonlySet<string>,
): Readonly<{ name: string; error: NormalizeError }> | undefined {
  const plan = planPostLoweringImports(
    { ...module, proto: module.nf },
    {
      exportOwners: (name) => owners.get(name) ?? [],
      knownPaths,
      options:
        catalogMembership === undefined
          ? NF_EDIT_IMPORT_OPTIONS
          : {
              ...NF_EDIT_IMPORT_OPTIONS,
              authorImportableMembership: new Map([["karst/catalog", catalogMembership]]),
            },
    },
  );
  return postLoweringImportRefusal(plan, false) ?? unboundFreeReadOf(plan);
}

type PostLoweringImportPlan = Readonly<{
  synthesized: readonly ImportBinding[];
  rewrites: readonly ProjectRewrite[];
  ambiguities: ReturnType<typeof decideKnownImportRewrites>["ambiguities"];
  /** Every free read no authored import binds, in walk order, labelled by its server body. */
  freeReads: readonly FreeReferenceSite[];
}>;

/**
 * Whether some executor admits a free read of `name` as a global, so an accepted module may read
 * it without an import: the union of every table that admits a free read. `isKnownGlobal` holds
 * the compiled open-client ambients (the gate's ES2022 + DOM value globals, without deprecated
 * names and `on*` handler properties), the stdlib roster and the language values;
 * `NODE_ESM_INTRINSICS` the permissive server-module tier's Node worker globals (`process`,
 * `Function`, `escape`, ...); `relaxedAmbientNames` the relaxed interpreter's ambient table, which
 * interpreted application and program modules share. The union is the same for every module, so the
 * filter does not depend on the module's executor or on how the caller reached the planner.
 */
function isAdmittedGlobalRead(name: string): boolean {
  return isKnownGlobal(name) || NODE_ESM_INTRINSICS.has(name) || relaxedAmbientNames().has(name);
}

const HTTP_METHOD_NAMES: ReadonlySet<string> = new Set(HTTP_METHOD_EXPORT_NAMES);

/**
 * A KST_SERVER_FUNCTION_INVALID refusal of `path`'s exported top-level function named after an HTTP
 * method, under the routing directory, whose body opens with `"use server"`, raised as
 * KST_ROUTE_EXPORTS_INVALID `handler-server-function` instead: that function is a route handler,
 * the route refusal's fix removes the directive, and the server-function form then no longer
 * applies. The route inventory reports the same refusal only after normalization, so the
 * server-function refusal came first and its fix was moot (default.editorial.1, run
 * 20261128T131436991Z-3d32ef, frames 4038 and 4170). Read only on that refusal.
 */
function handlerDirectiveRefusal(
  error: unknown,
  path: string,
  sf: GuardedProjectSource["sf"],
  routing: RoutingConfigurationV1 | undefined,
): unknown {
  if (
    !(error instanceof NormalizeError) ||
    error.code !== "KST_SERVER_FUNCTION_INVALID" ||
    routing === undefined ||
    !isFileRouteModulePathV1(routing, path)
  )
    return error;
  const name = error.repair.params?.declaration;
  if (
    typeof name !== "string" ||
    !HTTP_METHOD_NAMES.has(name) ||
    !exportsUseServerFunctionV1(sf, name)
  )
    return error;
  return new NormalizeError(
    "KST_ROUTE_EXPORTS_INVALID",
    handlerServerFunctionTextV1(path, [name]),
    {
      id: "route-export-invalid",
      params: { file: path, reason: "handler-server-function", exports: [name] },
    },
  );
}

/**
 * Labels the server bodies of `file` for {@link collectFreeReferenceSites}: a `"use server"`
 * function or callable, an inline `"use server"` function, and, in a module under the routing
 * directory, a top-level function it exports under an HTTP method name (a route handler declared
 * there). The label names the function.
 */
function serverBodyOwnerOf(
  file: Readonly<{ path: string; proto: ProtoNode }>,
  routing: RoutingConfigurationV1 | undefined,
): (node: FreeRefNode) => string | undefined {
  const routeFile = routing !== undefined && file.path.startsWith(`${routing.directory}/`);
  const routeHandlers = new Set<FreeRefNode>();
  // A function value an evaluated server-module export or an exported route handler binds:
  // `export const load = async () => …` in a "use server" module, `export const GET = …`.
  const serverValues = new Map<FreeRefNode, string>();
  for (const statement of moduleStatements(file.proto)) {
    if (FuncDecl.is(statement)) {
      if (
        routeFile &&
        statement.exported === true &&
        HTTP_METHOD_NAMES.has(FuncDecl.name(statement))
      )
        routeHandlers.add(statement);
      continue;
    }
    if (!VarDecl.is(statement)) continue;
    const target = VarDecl.target(statement);
    const init = VarDecl.init(statement);
    if (target === undefined || !Ident.is(target) || init === undefined) continue;
    if (!Arrow.is(init) && !FunctionExpr.is(init)) continue;
    const name = Ident.name(target);
    if (
      VarDecl.serverExport(statement) ||
      (routeFile && statement.exported === true && HTTP_METHOD_NAMES.has(name))
    )
      serverValues.set(init, name);
  }
  return (node) => {
    const proto = node as ProtoNode;
    const value = serverValues.get(proto);
    if (value !== undefined) return value;
    if (FuncDecl.is(proto)) {
      return FuncDecl.serverTier(proto) || routeHandlers.has(proto)
        ? FuncDecl.name(proto)
        : undefined;
    }
    if (InlineServerCallableDecl.is(proto)) return InlineServerCallableDecl.name(proto);
    if (InlineServerFunction.is(proto)) return "(inline)";
    return undefined;
  };
}

/**
 * The first free read of a module that nothing binds: no import (authored or synthesized), no
 * module or lexical declaration, and no global the read's tier admits. A server body (owner set)
 * reads the server table (`NODE_ESM_INTRINSICS`, which holds the relaxed server table too) and the
 * language values, so a browser global such as `confirm` refuses there; any other read reads any
 * admitted global (`isAdmittedGlobalRead`). `arguments` and a free reserved capability name
 * (`drizzle`) are left to their own refusals, which always refuse them (KST_SERVER_FUNCTION_INVALID for a capability,
 * with the import that binds it). A read outside every table, such as `status`, refuses here, so
 * no accepted module reads a name that a later project export could bind, and warm preparation
 * agrees with cold derivation (#1243). Cold normalization and NF edits (`unimportedReadRefusalV1`)
 * share it, so an edit's refusal names the operation that inserted the read.
 */
function unboundFreeReadOf(
  plan: PostLoweringImportPlan,
): Readonly<{ name: string; error: NormalizeError }> | undefined {
  const synthesized = new Set(plan.synthesized.map((binding) => binding.local));
  const read = plan.freeReads.find(
    ({ name, owner }) =>
      name !== "arguments" &&
      !isReservedCapabilityNamespaceName(name) &&
      !synthesized.has(name) &&
      !(owner === undefined
        ? isAdmittedGlobalRead(name)
        : NODE_ESM_INTRINSICS.has(name) || LANGUAGE_VALUE_IDENTS.has(name)),
  );
  if (read === undefined) return undefined;
  const { name, owner } = read;
  const error = new NormalizeError(
    "KST_UNRESOLVED_IDENTIFIER",
    owner === undefined
      ? `unresolved identifier ${name}: no import, declaration or admitted global binds it`
      : `unresolved identifier ${name} in server function ${owner}`,
    { id: "declare-element-reference", params: { name } },
  );
  return { name, error };
}

/**
 * Resolve deterministic imports from one ordinary lowered module. Admission
 * and Tier-1 analysis both use this plan before import-sensitive validation.
 * A free read of a global (`isAdmittedGlobalRead`) is offered to no provider: it keeps
 * reading the global, or refuses where its module's executor does not admit it.
 */
function planPostLoweringImports(
  file: Readonly<{
    path: string;
    proto: ProtoNode;
    imports: readonly ImportBinding[];
    unboundComponentTags: readonly string[];
  }>,
  context: Readonly<{
    /** The project modules that export the value `name`, in path order. */
    exportOwners: (name: string) => readonly string[];
    knownPaths: ProjectPathLookup;
    options: LoweredProjectOptionsV1;
  }>,
): PostLoweringImportPlan {
  const importLocals = new Set(file.imports.map((binding) => binding.local));
  const freeReads = collectFreeReferenceSites(file.proto, {
    importLocals,
    ownerOf: serverBodyOwnerOf(file, context.options.routing),
  });
  // Globals never rebind: a free read of a global stays the global, so no provider is offered for
  // it. Otherwise a new export of that name would silently change this file's meaning, and warm
  // preparation, which does not revisit files that read it freely, would diverge from cold.
  const free = freeReads.map((site) => site.name).filter((name) => !isAdmittedGlobalRead(name));
  const synthesized: ImportBinding[] = [];
  const rewrites: ProjectRewrite[] = [];
  const seenSynth = new Set<string>();
  const projectAmbiguities: PostLoweringImportPlan["ambiguities"][number][] = [];

  for (const name of free) {
    const providers = context.exportOwners(name).filter((path) => path !== file.path);
    if (providers.length === 0) continue;
    if (importLocals.has(name) || seenSynth.has(name)) continue;
    seenSynth.add(name);
    const specifiers = providers.map((path) =>
      relativeSpecifier(file.path, path, context.knownPaths),
    );
    // Two modules could provide the name: the author chooses, never the repair.
    if (specifiers.length > 1) {
      projectAmbiguities.push(
        Object.freeze({ name, providers: Object.freeze([...specifiers].sort()) }),
      );
      continue;
    }
    const binding = {
      local: name,
      imported: name,
      specifier: specifiers[0]!,
    };
    synthesized.push(binding);
    rewrites.push(importRewrite(file.path, "project-export", binding));
  }

  const boundNames = new Set<string>([
    ...file.imports.map((binding) => binding.local),
    ...synthesized.map((binding) => binding.local),
    ...topLevelDecls(file.proto).map((declaration) => declaration.name),
  ]);
  const serverTier = isServerTierFile(file.proto);
  const catalogMembership =
    !serverTier && context.options.admitsVehicleSpecifier?.("karst/catalog") === true
      ? context.options.authorImportableMembership?.get("karst/catalog")
      : undefined;
  const knownImportDecision = decideKnownImportRewrites({
    freeReferences: free,
    componentTags: file.unboundComponentTags,
    boundNames,
    projectExportNames: new Set(
      [...free, ...file.unboundComponentTags].filter(
        (name) => context.exportOwners(name).length > 0,
      ),
    ),
    allowSolidImports: !serverTier && context.options.admitsVehicleSpecifier?.("solid-js") === true,
    ...(catalogMembership === undefined ? {} : { catalogMembership }),
  });
  for (const plan of knownImportDecision.plans) {
    synthesized.push(plan.binding);
    rewrites.push(importRewrite(file.path, plan.source, plan.binding));
  }
  synthesized.sort(compareBindings);
  return Object.freeze({
    synthesized: Object.freeze(synthesized),
    rewrites: Object.freeze(rewrites),
    ambiguities: Object.freeze(
      [...projectAmbiguities, ...knownImportDecision.ambiguities].sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      ),
    ),
    freeReads: Object.freeze(freeReads),
  });
}

/**
 * `module` with its synthesized import bindings as nodes: one value `ImportDecl` per
 * target, ordered by target kind then specifier, in one block right after the last top-level import
 * statement, else after the directive prologue, else first. `projectRewriteSourceEdits` writes the
 * repair's text at the same place in the same order. A synthesized local an import node already
 * binds (an `import type` of a value read) refuses KST_UNRESOLVED_IMPORT: the repair would bind it twice.
 */
function withSynthesizedImports(
  path: string,
  module: ProtoNode,
  bindings: readonly ImportBinding[],
  resolve: ImportTargetResolver,
  refuseAtSite: ProjectImportRefusal,
): { readonly module: ProtoNode; readonly block: readonly ProtoNode[] } {
  const statements = moduleStatements(module);
  const importLocals = new Set<string>();
  for (const statement of statements) {
    if (NamespaceImportDecl.is(statement)) importLocals.add(NamespaceImportDecl.local(statement));
    else if (ImportDecl.is(statement) && statement.exported !== true) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        importLocals.add(ImportDecl.bindingLocal(statement, index));
      }
    }
  }
  const groups = new Map<
    string,
    { readonly target: ImportTargetV1; readonly bindings: ImportBinding[] }
  >();
  for (const binding of bindings) {
    if (importLocals.has(binding.local)) {
      refuseAtSite(
        path,
        { kind: "import-local", local: binding.local },
        new NormalizeError(
          "KST_UNRESOLVED_IMPORT",
          `value repair for ${JSON.stringify(binding.local)} conflicts with its type import; import it as a value`,
          fixImportRepair(binding.local, [`${binding.specifier}#${binding.imported}`]),
        ),
      );
    }
    const target = resolve(binding.specifier);
    if (isImportTargetRefusal(target)) {
      throw new NormalizeError(
        "KST_NORMALIZATION_INVARIANT_BROKEN",
        `synthesized import ${JSON.stringify(binding.specifier)} in ${path} has no target`,
        { id: "report-system-fault", params: { path, specifier: binding.specifier } },
        { fault: "system" },
      );
    }
    // Ordered as `projectRewriteSourceEdits` orders the repair's statements: target kind, then specifier.
    const key = `${target.kind}\0${binding.specifier}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { target, bindings: [binding] });
    else group.bindings.push(binding);
  }
  const compare = (left: string, right: string): number =>
    left < right ? -1 : left > right ? 1 : 0;
  const block = [...groups.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([, { target, bindings: group }]) =>
      proto("ImportDecl", [
        ...importTargetAtoms(target),
        ...[...group]
          .sort(
            (left, right) =>
              compare(left.imported, right.imported) || compare(left.local, right.local),
          )
          .flatMap(({ imported, local }) => ["value", imported, local]),
      ]),
    );
  let at = -1;
  statements.forEach((statement, index) => {
    if (isImportStatement(statement) && statement.exported !== true) at = index;
  });
  if (at < 0) {
    while (at + 1 < statements.length && isModuleDirectiveNode(statements[at + 1]!)) at += 1;
  }
  // The source sidecars move with their statements: a record below a later statement shifts by the block.
  return {
    block,
    module: transferModuleSourceSidecars(
      module,
      {
        ...module,
        children: [...statements.slice(0, at + 1), ...block, ...statements.slice(at + 1)],
      },
      { at: at + 1, count: block.length },
    ),
  };
}

/**
 * A side-effect import whose target names no module refuses KST_UNRESOLVED_IMPORT. Named imports refuse through
 * the binding checks (outside cold derivation, which retains them).
 */
function assertImportTargetsResolve(
  path: string,
  module: ProtoNode,
  refuseAtSite: ProjectImportRefusal,
): void {
  for (const statement of moduleStatements(module)) {
    if (!SideEffectImport.is(statement)) continue;
    const target = importTargetOf(statement)!;
    if (target.kind !== "unresolved") continue;
    const specifier = plainRelativeSpecifier(path, target.target);
    refuseAtSite(
      path,
      { kind: "import", specifier, imported: null },
      new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `static import ${JSON.stringify(specifier)} does not resolve to a project module`,
        fixImportRepair(specifier, []),
      ),
    );
  }
}

/**
 * Whole-project MODULE normalize: cheap file/byte caps → path validate →
 * canonical order → AST-depth guard (F-1) → fixed preparse rewrite rules →
 * per-file lowering (JSX attr unresolved refs deferred; with the import-sensitive checks, or
 * without them where they refuse) → generated-surface name collisions (KST_GENERATED_NAME_COLLISION) → import
 * validation against the module each import names (KST_UNRESOLVED_IMPORT) → project and known-package
 * import repair → import-sensitive validation against the completed manifest, for each file
 * the first lowering did not already validate against it → deferred attr refs rechecked
 * under own-decl → every other free read a global of its tier or unbound (#1243) → content ids.
 *
 * This is a LAYER under `normalizeProject`, not a second project contract: it
 * normalizes modules and stops, so it can neither accept a stylesheet nor mint a
 * `projectId`. `normalizeProject` (styled-project.ts) is the only entry that
 * turns modules plus a stylesheet into an identified project. The project service's
 * identity/reconciliation lane consumes this layer directly because module
 * identity does not depend on CSS.
 *
 * Authored class values are preserved verbatim. The React-shaped `className`
 * input alias has already canonicalized to Solid's `class` attribute during
 * parsing, before identity is assigned.
 *
 * Only the explicit parser/depth guard attributes KST_SOURCE_NESTING_DEPTH_EXCEEDED. Unexpected host
 * throws escape for the admission host to classify as a system fault.
 */
export async function normalizeProjectModules(
  files: ProjectSource,
  options: NormalizeProjectOptions,
): Promise<NormProject> {
  workCount("nf.normalize-project.modules", files.length);
  return workTimed("nf.normalize-project", () => normalizeProjectImpl(files, options, true));
}

/** @internal Package-private work observation for the cold derivation oracle. */
export async function normalizeProjectModulesForColdDerivation(
  files: ProjectSource,
  options: NormalizeProjectOptions,
  observeSourceUnitParse: (path: string) => void,
  observeAdditionalSourceParse: (path: string) => void = observeSourceUnitParse,
  /**
   * The complete project path set of a bounded derivation. Import targets resolve and spell
   * against it, so bounded and full derivation issue the same NF and manifest; an import of a
   * module outside `files` is answered by `options.resolveOutsideImports`.
   */
  fullProjectPaths?: ProjectPathLookup,
): Promise<NormProject> {
  workCount("nf.normalize-project.modules", files.length);
  return workTimed("nf.normalize-project", () =>
    normalizeProjectImpl(
      files,
      options,
      true,
      observeSourceUnitParse,
      observeAdditionalSourceParse,
      true,
      fullProjectPaths,
    ),
  );
}

/** Canonical module admission for synchronous durable-checkpoint ingress. */
export function normalizeProjectModulesSync(
  files: ProjectSource,
  options: NormalizeProjectOptions,
): NormProject {
  workCount("nf.normalize-project.modules", files.length);
  return workTimed("nf.normalize-project", () => normalizeProjectImpl(files, options, true));
}

type CapturedFile = ProjectSourceFile & { readonly sourceBytes: number };

function withCandidateFile<T>(path: string, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof NormalizeError && error.fault === "user") {
      // Candidate coordinates must not be interpreted as accepted-source context.
      const { candidateLine: line, candidateColumn: column } = error.repair.params ?? {};
      const position =
        typeof line === "number" && typeof column === "number" ? `:${line}:${column}` : "";
      Object.assign(error, {
        message: `${error.message} (candidate ${path}${position})`,
        repair: { ...error.repair, params: { ...error.repair.params, candidateFile: path } },
      });
    }
    throw error;
  }
}

type GuardedProjectSource = Readonly<{
  file: CapturedFile;
  sf: ReturnType<typeof enforceSourceAstDepthFromMeasuredBytes>["sf"];
}>;

function sourceRepairContext(guarded: readonly GuardedProjectSource[]): Readonly<{
  bindings: ReturnType<typeof createSourceBindingIndex>;
}> {
  return Object.freeze({
    bindings: createSourceBindingIndex(guarded.map(({ sf }) => sf)),
  });
}

/**
 * Aggregate caps → path validation → canonical order.
 */
function captureOrderedFiles(files: ProjectSource, otherPaths?: ProjectPathLookup): CapturedFile[] {
  // Cheap aggregate caps precede path validation, sorting, and AST allocation.
  const fileCount = files.length;
  if (fileCount > MAX_PROJECT_SOURCE_FILES) {
    failResource("files", MAX_PROJECT_SOURCE_FILES, fileCount);
  }
  let totalBytes = 0;
  const capturedFiles: CapturedFile[] = [];
  for (let index = 0; index < fileCount; index++) {
    const file = files[index]!;
    const path = file.path;
    const source = file.source;
    const sourceBytes = utf8ByteLength(source);
    totalBytes += utf8ByteLength(path) + sourceBytes;
    if (totalBytes > MAX_PROJECT_SOURCE_UTF8_BYTES) {
      failResource("utf8-bytes", MAX_PROJECT_SOURCE_UTF8_BYTES, totalBytes);
    }
    capturedFiles.push({ path, source, sourceBytes });
  }

  validateProjectPaths(capturedFiles, otherPaths);
  // canonicalFileOrder preserves each input object; its public return type
  // intentionally exposes only ProjectSourceFile fields.
  return canonicalFileOrder(capturedFiles) as CapturedFile[];
}

/**
 * The complete project of a bounded derivation for KST_SERVER_FUNCTION_INVALID placement: the modules it normalizes
 * and every current module outside them. A bounded derivation of a warm edit holds only the changed
 * modules, and placement judged over them alone refuses a helper whose server importer is unchanged
 * and admits one an unchanged client module reaches (#1195).
 */
function boundedPlacementProjectV1(
  normalized: readonly {
    readonly path: string;
    readonly proto: ProtoNode;
    readonly imports: ReadonlyArray<ImportBinding>;
    readonly unresolvedProjectImportLocals: ReadonlySet<string>;
  }[],
  outsideModules: () => Iterable<NormFile>,
): ServerOperationPlacementProjectV1 {
  const paths = new Set(normalized.map((file) => file.path));
  const outside = new Map<string, NormFile>();
  for (const file of outsideModules()) if (!paths.has(file.path)) outside.set(file.path, file);
  const files = [
    ...normalized.map((file) => ({ path: file.path, module: file.proto, imports: file.imports })),
    ...[...outside.values()].map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
  ];
  return {
    files,
    index: () => {
      // The change being normalized may have removed what an outside module imports. As in a full
      // normalization, such an import is skipped here and reported by resolution (KST_UNRESOLVED_IMPORT).
      const moduleAt = new Map(files.map((file) => [file.path, file.module]));
      return buildDeclIndex([
        ...normalized.map((file) => ({
          path: file.path,
          module: file.proto,
          imports: file.imports.map((binding) => ({
            local: binding.local,
            imported: binding.imported,
            specifier: binding.specifier,
            resolved: !file.unresolvedProjectImportLocals.has(binding.local),
          })),
        })),
        ...[...outside.values()].map((file) => ({
          path: file.path,
          module: file.nf,
          imports: file.imports.map((binding) => ({
            local: binding.local,
            imported: binding.imported,
            specifier: binding.specifier,
            resolved: declImportResolves(file.path, binding, moduleAt),
          })),
        })),
      ]);
    },
  };
}

/**
 * KST_SERVER_FUNCTION_INVALID placement over `files`, a complete project of normalized modules, as a bounded
 * normalization judges it. For a caller whose project changed only in modules it does not
 * normalize: a program selector move that changes application modules and no program module (#1195).
 * Throws the normalization refusal.
 */
export function enforceServerOperationPlacementV1(
  files: Iterable<NormFile>,
  routing?: RoutingConfigurationV1,
): void {
  enforceServerOperationAdmission(
    [],
    buildDeclIndex([]),
    undefined,
    routing,
    boundedPlacementProjectV1([], () => files),
  );
}

/** Project lowering builds every proto immutably, so its scope queries may cache by node identity. */
function normalizeProjectImpl(...args: Parameters<typeof normalizeProjectUnscoped>): NormProject {
  return withStableScopeNodes(() => normalizeProjectUnscoped(...args));
}

function normalizeProjectUnscoped(
  files: ProjectSource,
  options: NormalizeProjectOptions,
  collectLegacyClassDegrades: boolean,
  observeSourceUnitParse?: (path: string) => void,
  observeAdditionalSourceParse?: (path: string) => void,
  retainUnresolvedProjectImports = false,
  fullProjectPaths?: ProjectPathLookup,
): NormProject {
  const ordered = captureOrderedFiles(files, fullProjectPaths);
  const projectPaths = new Set(ordered.map((file) => file.path));
  // Import targets resolve against a bounded derivation's full path set, so a twin
  // outside the bound spells as it does in full derivation.
  const importTargetPaths: ProjectPathLookup =
    fullProjectPaths === undefined
      ? projectPaths
      : { has: (path) => projectPaths.has(path) || fullProjectPaths.has(path) };
  const importTargetsFor = (path: string): ImportTargetResolver =>
    moduleImportTargetResolver(path, importTargetPaths);
  // Running node totals prevent a many-small-files bypass. Byte totals already
  // include both authored paths and source above.
  let totalNodes = 0;
  const sourceAstNodes = new Map<string, number>();
  const guardedSources = ordered.map((file) => {
    const { sf, nodeCount } = observeSourceParsing(
      observeSourceUnitParse === undefined ? undefined : () => observeSourceUnitParse(file.path),
      () => enforceSourceAstDepthFromMeasuredBytes(file.source, file.sourceBytes, file.path, true),
    );
    sourceAstNodes.set(file.path, nodeCount);
    totalNodes += nodeCount;
    if (totalNodes > MAX_PROJECT_SOURCE_AST_NODES) {
      failResource("ast-nodes", MAX_PROJECT_SOURCE_AST_NODES, totalNodes);
    }
    return { file, sf };
  });
  const repairContext = sourceRepairContext(guardedSources);
  const guarded = guardedSources.map(({ file, sf }) => {
    const preparseRewrites = planPreparseRewrites(file.path, sf, {
      allowSolidImports: options.admitsVehicleSpecifier?.("solid-js") === true,
      bindings: repairContext.bindings,
    });
    return {
      file,
      sf,
      preparseRewrites,
      unboundComponentTags: collectUnboundComponentTags(sf, repairContext.bindings),
    };
  });

  const appliedRewrites: ProjectRewrite[] = guarded.flatMap(
    ({ preparseRewrites }) => preparseRewrites.rewrites,
  );

  const lower = (
    file: CapturedFile,
    sf: GuardedProjectSource["sf"],
    synthesized: readonly ImportBinding[] | undefined,
    phase: "validate" | "lower-only",
  ) => {
    workCount("nf.normalize-project.lowerings");
    return parseModuleToProtoForProjectFromSourceFile(
      file.source,
      sf,
      importTargetsFor(file.path),
      options.catalogRecords,
      synthesized,
      phase,
      repairContext.bindings,
    );
  };
  // Defer only unresolved element-attr Idents via internal project parser seam
  // (not a public NormalizeSourceOptions flag — public APIs stay strict KST_UNRESOLVED_IDENTIFIER).
  const parsed = guarded.map(({ file, sf, unboundComponentTags }) => {
    const {
      validated,
      module: { proto, imports, unresolvedElementAttrRefs, unresolvedImportTypes },
    } = withCandidateFile(file.path, () =>
      observeSourceParsing(
        observeAdditionalSourceParse === undefined
          ? undefined
          : () => observeAdditionalSourceParse(file.path),
        () => {
          // Lower with the import-sensitive checks first. Each answer they give that differs from
          // the lower-only stubs refuses, so a lowering that returns is the lower-only result, and
          // it is the final module unless import repair adds a binding below. A throw is not
          // raised here: the module lowers without the checks, as a repair may yet satisfy them,
          // and the validating lowering below raises what remains. A source with parse
          // diagnostics refuses in both phases.
          if (
            ((sf as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics ?? []).length === 0
          ) {
            try {
              return { validated: true, module: lower(file, sf, undefined, "validate") };
            } catch {
              /* decided by the lower-only lowering and the validating one that follows */
            }
          }
          try {
            return { validated: false, module: lower(file, sf, undefined, "lower-only") };
          } catch (error) {
            throw handlerDirectiveRefusal(error, file.path, sf, options.routing);
          }
        },
      ),
    );
    return {
      path: file.path,
      validated,
      proto,
      // The lowering-local value imports (authored spelling) until the routed manifest is derived.
      imports: [...imports] as ImportBinding[],
      unresolvedElementAttrRefs,
      unresolvedImportTypes,
      dynamicImportSpecifiers: collectDynamicImportSpecifiers(proto),
      unboundComponentTags,
    };
  });
  const sourceFileByPath = new Map(guarded.map(({ file, sf }) => [file.path, sf]));
  const sourceByPath = new Map(ordered.map((file) => [file.path, file.source]));
  const fileByPath = new Map(ordered.map((file) => [file.path, file]));
  /** Raises `error` as a refusal of candidate `path`, located at `site` (BUG-005). */
  const refuseAtSite = (
    path: string,
    site: CandidateModuleSite | undefined,
    error: NormalizeError,
  ): never =>
    withCandidateFile(path, () => {
      const sf = sourceFileByPath.get(path);
      if (sf !== undefined && site !== undefined) locateModuleSiteRefusal(error, sf, site);
      throw error;
    });
  /**
   * Runs a project-wide admission pass. A user refusal names its file by
   * `modulePath`, else `path`, and is located at the top-level declaration it
   * names, or at the first reference to the name a KST_UNRESOLVED_IDENTIFIER or KST_DUPLICATE_DECLARATION refusal carries.
   */
  const locatedAdmission = (path: string | undefined, operation: () => void): void => {
    try {
      operation();
    } catch (error) {
      if (!(error instanceof NormalizeError) || error.fault !== "user") throw error;
      const params = error.repair.params ?? {};
      const owner = typeof params.modulePath === "string" ? params.modulePath : path;
      if (owner === undefined || !sourceFileByPath.has(owner) || params.candidateFile !== undefined)
        throw error;
      // A placement refusal of one use carries its source offset (`dbPlacementRefusal`).
      const useStart = (error as { readonly useStart?: unknown }).useStart;
      refuseAtSite(
        owner,
        typeof params.declaration === "string"
          ? { kind: "declaration", name: params.declaration }
          : typeof useStart === "number"
            ? { kind: "offset", start: useStart }
            : (error.code === "KST_UNRESOLVED_IDENTIFIER" ||
                  error.code === "KST_DUPLICATE_DECLARATION") &&
                typeof params.name === "string"
              ? { kind: "reference", name: params.name }
              : undefined,
        error,
      );
    }
  };
  const knownPaths = projectPathSet(parsed);
  const deferredFault = (message: string, reason: string): NormalizeError =>
    new NormalizeError(
      "KST_INTERNAL_FAULT",
      message,
      { id: "report-system-fault", params: { reason } },
      { fault: "system" },
    );
  // A bounded derivation asks once per module for its imports of modules it does not normalize:
  // rows for their declarations and the accepted modules they read through (support).
  const outsideImports = new Map<string, readonly OutsideImportV1[]>();
  const outsideModules = new Map<string, NormFile>();
  const deferredProjectImports: DeferredProjectImportResolutionV1[] = [];
  const addOutsideModule = (file: NormFile): void => {
    const prior = outsideModules.get(file.path);
    if (knownPaths.has(file.path) || (prior !== undefined && prior.nf.id !== file.nf.id)) {
      throw deferredFault(
        `invalid deferred support module ${file.path}`,
        "invalid-deferred-support-module",
      );
    }
    outsideModules.set(file.path, file);
  };
  if (options.resolveOutsideImports !== undefined) {
    for (const file of parsed) {
      const imports = outsideImportsOfV1(file.path, file.proto, knownPaths, importTargetPaths);
      if (imports.length === 0) continue;
      outsideImports.set(file.path, imports);
      const answer = options.resolveOutsideImports(file.path, imports);
      for (const support of answer.support) addOutsideModule(support);
      for (const row of answer.rows) {
        addOutsideModule(row.target);
        deferredProjectImports.push(row);
      }
    }
  }
  const outsideModuleAt = (path: string): NormNode | undefined => outsideModules.get(path)?.nf;
  /** Whether `row` answers an import its module asked about: the whole target, or a declaration routed from it. */
  const answersOutsideImport = (row: DeferredProjectImportResolutionV1): boolean =>
    outsideImports
      .get(row.path)
      ?.some(
        (asked) =>
          asked.imported === row.imported &&
          (row.imported === null
            ? asked.target === row.target.path
            : routeImportBindingV1(asked.target, row.imported, outsideModuleAt) ===
              row.target.path),
      ) === true;
  const deferredKeys = new Set<string>();
  const deferredValueExports = new Map<string, DeferredProjectImportResolutionV1>();
  const deferredTypeExports = new Map<string, DeferredProjectImportResolutionV1>();
  for (const row of deferredProjectImports) {
    const key = `${row.path}\0${row.target.path}\0${row.imported ?? "*"}`;
    if (
      deferredKeys.has(key) ||
      !answersOutsideImport(row) ||
      issuedScopeOf(row.target) === undefined ||
      (row.imported === null) !== (row.declaration === null) ||
      (row.imported === null) !== (row.targetLocalName === null) ||
      (row.declaration !== null &&
        (!normalizedFileOwnsDeclarationV1(row.target, row.declaration) ||
          (row.imported === "default"
            ? row.declaration.defaultExport !== true
            : row.declaration.exported !== true) ||
          row.targetLocalName === null ||
          !(typeDeclarationName(row.declaration) !== undefined
            ? typeDeclarationName(row.declaration) === row.targetLocalName
            : declarationLocalNames(row.declaration).includes(row.targetLocalName))))
    ) {
      throw deferredFault(
        `invalid deferred project import resolution for ${row.path} ${row.target.path}`,
        "invalid-deferred-project-import-resolution",
      );
    }
    deferredKeys.add(key);
    if (row.imported !== null && row.declaration !== null) {
      const exportKey = `${row.target.path}\0${row.imported}`;
      const namespaces =
        typeDeclarationName(row.declaration) !== undefined
          ? [deferredTypeExports]
          : isEntityDecl(row.declaration)
            ? [deferredValueExports, deferredTypeExports]
            : [deferredValueExports];
      for (const exports of namespaces) {
        const existing = exports.get(exportKey);
        if (
          existing !== undefined &&
          (existing.target !== row.target || existing.declaration !== row.declaration)
        ) {
          throw deferredFault(
            `conflicting deferred project export ${row.target.path}#${row.imported}`,
            "conflicting-deferred-project-export",
          );
        }
        exports.set(exportKey, row);
      }
    }
  }

  /**
   * The deferred row authenticating `imported` from `targetPath` in `path`. An import routed through
   * a re-exporting module names the declaring module, which another module's row may authenticate.
   */
  const deferredImportAt = (
    path: string,
    targetPath: string,
    imported: string | null,
  ): DeferredProjectImportResolutionV1 | undefined =>
    deferredProjectImports.find(
      (row) => row.path === path && row.imported === imported && row.target.path === targetPath,
    ) ??
    deferredProjectImports.find(
      (row) =>
        row.imported === imported && row.declaration !== null && row.target.path === targetPath,
    );
  const deferredImport = (
    path: string,
    specifier: string,
    imported: string | null,
  ): DeferredProjectImportResolutionV1 | undefined => {
    const target = resolveSpecifier(path, specifier, importTargetPaths);
    return target === null ? undefined : deferredImportAt(path, target, imported);
  };
  // A named re-export `export { x } from "./m"` is an ImportDecl flagged
  // exported; it binds no local and declares nothing. An import node keeps the
  // module it names; the derived manifest routes each value binding through the
  // re-export chain to the declaring module.
  const parsedByPath = new Map(parsed.map((file) => [file.path, file]));
  /** A normalized module's lowered tree, or an outside module's accepted NF. */
  const importModuleAt = (path: string): ProtoNode | NormNode | undefined =>
    parsedByPath.get(path)?.proto ?? outsideModuleAt(path);
  const statementsAt = (path: string): readonly (ProtoNode | NormNode)[] | undefined => {
    const module = importModuleAt(path);
    return module === undefined ? undefined : moduleStatements(module);
  };
  /** The project module a re-export of `name` in `path` names, or undefined without one. */
  const reExportTarget = (path: string, name: string): ImportTargetV1 | undefined => {
    for (const node of statementsAt(path) ?? []) {
      // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
      if (!ImportDecl.is(node) || node.exported !== true) continue;
      if (reExportBindingIndex(node, name) >= 0) return importTargetOf(node)!;
    }
    return undefined;
  };
  const projectTargetPath = (target: ImportTargetV1): string | null =>
    target.kind === "project" ? target.target : null;
  const reExportedAsType = (path: string, name: string): boolean =>
    projectReExportedAsType(path, name, importModuleAt, projectTargetPath);
  const declaresExport = (path: string, name: string): boolean =>
    name === DEFAULT_EXPORT_NAME
      ? (() => {
          const module = importModuleAt(path);
          return module !== undefined && defaultExportLocalNameV1(module) !== undefined;
        })()
      : statementsAt(path)?.some(
          (node) =>
            // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
            !ImportDecl.is(node) &&
            node.exported === true &&
            (typeDeclarationName(node) !== undefined
              ? typeDeclarationName(node) === name
              : declarationLocalNames(node).includes(name)),
        ) === true;
  /** The module declaring `name`, reached from re-exporting `path`, or null. */
  const reExportedDeclaringPath = (path: string, name: string): string | null => {
    const seen = new Set<string>();
    for (let current = path; !seen.has(current);) {
      seen.add(current);
      const reExported = reExportTarget(current, name);
      if (reExported === undefined) return null;
      const target = projectTargetPath(reExported);
      if (target === null) return null;
      if (declaresExport(target, name)) return target;
      if (statementsAt(target) === undefined) {
        return deferredImportAt(current, target, name)?.declaration != null ? target : null;
      }
      current = target;
    }
    return null;
  };
  const declaresTypeOnly = (path: string, name: string): boolean => {
    const children = statementsAt(path);
    return (
      children !== undefined &&
      children.some((node) => node.exported === true && typeDeclarationName(node) === name) &&
      !children.some(
        (node) =>
          // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
          !ImportDecl.is(node) &&
          typeDeclarationName(node) === undefined &&
          node.exported === true &&
          declarationLocalNames(node).includes(name),
      )
    );
  };
  // An import statement naming no module refuses first, in every mode: cold derivation retains
  // unresolved bindings, never an ambiguous or unresolvable statement target.
  for (const file of parsed) assertImportTargetsResolve(file.path, file.proto, refuseAtSite);
  for (const file of parsed)
    for (const node of moduleStatements(file.proto)) {
      assertProjectReExport(
        file.path,
        node,
        (_target, name) => reExportedDeclaringPath(file.path, name),
        declaresTypeOnly,
        (target) => {
          const path = projectTargetPath(target);
          return path === null ? [] : exportedDeclarationNames(importModuleAt(path));
        },
        importTargetsFor(file.path),
        (target) => importTargetSpecifier(target, file.path, importTargetPaths),
        retainUnresolvedProjectImports,
        refuseAtSite,
      );
    }
  // A dynamic import yields the whole module namespace, which routing cannot split.
  for (const file of parsed)
    assertDynamicImportTargets(
      file.path,
      file.dynamicImportSpecifiers,
      (specifier) => {
        const target = resolveSpecifier(file.path, specifier, importTargetPaths);
        // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
        return (
          target !== null &&
          statementsAt(target)?.some((node) => ImportDecl.is(node) && node.exported === true) ===
            true
        );
      },
      refuseAtSite,
    );
  // Each file's admission manifest is derived from its import nodes, routed through re-exports
  // across the parsed and outside modules; a value import of a type-only re-export refuses.
  for (const file of parsed) {
    file.imports = [...deriveImportManifestV1(file.path, file.proto, importModuleAt)];
    for (const node of moduleStatements(file.proto)) {
      if (
        !ImportDecl.is(node) ||
        node.exported === true ||
        ImportDecl.targetKind(node) !== "project"
      )
        continue;
      const target = ImportDecl.target(node);
      if (statementsAt(target) === undefined) continue;
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        const imported = ImportDecl.bindingImported(node, index);
        if (
          ImportDecl.bindingMode(node, index) !== "value" ||
          declaresExport(target, imported) ||
          reExportedDeclaringPath(target, imported) === null
        )
          continue;
        assertValueImportReExportMode(
          file.path,
          {
            local: ImportDecl.bindingLocal(node, index),
            imported,
            specifier: importTargetSpecifier(importTargetOf(node)!, file.path, importTargetPaths),
          },
          reExportedAsType(target, imported),
          refuseAtSite,
        );
      }
    }
  }

  const deferredDeclExports = [...deferredValueExports.values()].flatMap((row) => {
    if (
      row.imported === null ||
      row.declaration === null ||
      typeDeclarationName(row.declaration) !== undefined
    )
      return [];
    if (row.targetLocalName === null) {
      throw new NormalizeError(
        "KST_INTERNAL_FAULT",
        `invalid deferred project export ${row.target.path}#${row.imported}`,
        {
          id: "report-system-fault",
          params: { reason: "invalid-deferred-project-export" },
        },
        { fault: "system" },
      );
    }
    return [
      Object.freeze({
        modulePath: row.target.path,
        exportedName: row.imported,
        localName: row.targetLocalName,
        declaration: row.declaration,
      }),
    ];
  });

  // Type aliases occupy TypeScript's type namespace, distinct from the value exports. A type-only
  // import names an exported type (or value) of the module it targets; relative spelling is
  // canonicalized into the NF so equal targets have equal identity.
  const deferredTypeNames = new Map<string, string[]>();
  for (const row of deferredTypeExports.values()) {
    if (
      row.imported === null ||
      row.declaration === null ||
      (typeDeclarationName(row.declaration) === undefined && !isEntityDecl(row.declaration))
    )
      continue;
    const names = deferredTypeNames.get(row.target.path);
    if (names === undefined) deferredTypeNames.set(row.target.path, [row.imported]);
    else names.push(row.imported);
  }
  const typeExports = (path: string): readonly string[] => {
    const module = parsedByPath.get(path)?.proto;
    return module !== undefined ? exportedTypeNamesOf(module) : (deferredTypeNames.get(path) ?? []);
  };
  const valueExports = (path: string): readonly string[] => {
    const module = importModuleAt(path);
    return module === undefined ? [] : boundExportNames(module);
  };
  for (const file of parsed) {
    assertProjectTypeImports(
      file.path,
      file.proto,
      options,
      typeExports,
      (target, imported) =>
        target.kind !== "project"
          ? null
          : (routeImportBindingV1(target.target, imported, importModuleAt) ?? target.target),
      valueExports,
      (target) => importTargetSpecifier(target, file.path, importTargetPaths),
      refuseAtSite,
    );
  }

  // Collection bindings do not generate named row types. Only snapshot tags can collide.
  refuseSnapshotTagShadows(parsed, refuseAtSite);

  // Each module's exported value names, and each name's exporting modules. Two modules may export
  // one name: an import is checked against the module it names.
  const exportedValuesAt = new Map<string, ReadonlySet<string>>();
  const exportBuckets = new Map<string, string[]>();
  for (const file of parsed) {
    const names = exportedValueNamesV1(file.proto);
    exportedValuesAt.set(file.path, new Set(boundExportNames(file.proto)));
    for (const name of names) {
      const bucket = exportBuckets.get(name);
      if (bucket) bucket.push(file.path);
      else exportBuckets.set(name, [file.path]);
    }
  }
  const projectExportOwners = exportOwnersV1(exportBuckets);
  // A bounded derivation adds the exporters among the modules it does not normalize.
  const exportOwners = (name: string): readonly string[] => {
    const inside = projectExportOwners.get(name) ?? [];
    const outside = options.outsideExportOwners?.(name) ?? [];
    return outside.length === 0 ? inside : [...inside, ...outside].sort();
  };

  let autofixCount = 0;
  const classDegrades: ClassDegrade[] = [];
  const preparedFiles: Array<{
    readonly path: string;
    readonly proto: ProtoNode;
    readonly imports: ReadonlyArray<ImportBinding>;
    readonly unresolvedProjectImportLocals: ReadonlySet<string>;
    readonly inlineServerFunctionSourceRecords: ReturnType<
      typeof inlineServerFunctionSourceRecordsOf
    >;
  }> = [];

  // A drizzle-orm query operator in a module whose only server reach is a named-server query: the
  // module is admitted once the classification pass proves it holds a `RouterServerQueryDecl`.
  const deferredDrizzleOperatorRefusals: { readonly path: string; readonly refuse: () => never }[] =
    [];
  const changeUrls = changeUrlsOf(
    parsed.map((file) => ({ imports: file.imports, dynamic: file.dynamicImportSpecifiers })),
  );
  for (const file of parsed) {
    // Rule 3: an authored import either names an export at the resolved PROJECT
    // path, or falls in one of the admitted non-project classes — a reserved
    // capability module (any executor), any specifier in a server-tier file
    // whose executor the caller says can load one, or any specifier the caller
    // admits for the client vehicle. Everything else is
    // KST_UNRESOLVED_IMPORT, and a local two imports both claim is KST_DUPLICATE_IMPORT_LOCAL before any of that.
    const serverTier = isServerTierFile(file.proto);
    assertProjectCssImports(file.path, file.proto, refuseAtSite);
    if (options.databaseEngine === "sqlite") {
      assertSqliteCollectionNames(file.path, file.proto, refuseAtSite);
    }
    if (!retainUnresolvedProjectImports) {
      // An `import("…")` type names a project module as a type-only import does.
      const unresolvedType = file.unresolvedImportTypes[0];
      if (unresolvedType !== undefined) {
        withCandidateFile(file.path, () => {
          throw new NormalizeError(
            "KST_UNRESOLVED_IMPORT",
            `import(${JSON.stringify(unresolvedType.specifier)}) in ${file.path} does not resolve to a project module`,
            {
              id: "fix-import",
              params: { name: unresolvedType.specifier, candidates: [], ...unresolvedType.params },
            },
          );
        });
      }
    }
    assertUniqueImportLocals(file.path, file.proto, file.imports, refuseAtSite);
    const unresolvedProjectImportLocals = new Set<string>();
    for (const binding of file.imports) {
      assertStaticNodeBuiltinImport(
        file.path,
        serverTier,
        binding,
        options,
        changeUrls,
        refuseAtSite,
      );

      // Rule 3's existence half, unchanged in meaning: a RELATIVE specifier is a
      // project import whatever it resolves to, and must name an export at the
      // resolved path. The predicate is the specifier, not the resolution —
      // `../../outside` escapes the project root and resolves to null, and
      // falling through to the admission arms below would admit it as foreign.
      // No other module's export of the same name can stand in for it.
      if (isProjectSpecifier(binding.specifier)) {
        const target = resolveSpecifier(file.path, binding.specifier, knownPaths);
        const deferred = deferredImport(file.path, binding.specifier, binding.imported);
        const resolved =
          (target !== null && exportedValuesAt.get(target)?.has(binding.imported) === true) ||
          (deferred !== undefined && deferred.declaration !== null);
        if (
          !assertProjectValueImport(
            file.path,
            binding,
            resolved,
            target === null ? [] : importableValueNames(importModuleAt(target)),
            retainUnresolvedProjectImports,
            refuseAtSite,
            target === null ? undefined : importModuleAt(target),
          )
        ) {
          unresolvedProjectImportLocals.add(binding.local);
        }
        continue;
      }
      assertForeignValueImport(
        file.path,
        file.proto,
        serverTier,
        binding,
        options,
        refuseAtSite,
        (refuse) => deferredDrizzleOperatorRefusals.push({ path: file.path, refuse }),
      );
    }

    assertProjectDynamicImports(
      file.path,
      serverTier,
      file.dynamicImportSpecifiers,
      options,
      changeUrls,
      (specifier) => {
        const target = resolveSpecifier(file.path, specifier, knownPaths);
        return (
          (target !== null && parsed.some((candidate) => candidate.path === target)) ||
          deferredImport(file.path, specifier, null)?.target !== undefined
        );
      },
      refuseAtSite,
    );

    // Free-ref / project resolve. Refused declarations are lift-non-capturable
    // (driver #6): deferred element-attr free Idents (lift/handler free-refs)
    // must not resolve through transition import locals or transition import
    // synthesis. Top-level free refs still synthesize transition imports
    // (holder = gate) — that is ordinary project resolve, not lift capture.
    const postLoweringImports = planPostLoweringImports(file, {
      exportOwners,
      knownPaths: importTargetPaths,
      options,
    });
    const refusal = postLoweringImportRefusal(postLoweringImports, options.autoRepair === true);
    if (refusal !== undefined) {
      // withCandidateFile: this refusal is raised while normalizing `file`, not
      // from inside a call it already wraps, so it needs its own candidateFile.
      refuseAtSite(file.path, { kind: "reference", name: refusal.name }, refusal.error);
    }
    const synthesized = [...postLoweringImports.synthesized];
    appliedRewrites.push(...postLoweringImports.rewrites);
    autofixCount += synthesized.length;

    // Deferred JSX attr refs resolve through imports here. Capture admissibility
    // is evaluated from the canonical plan after the whole index is built.
    // Own-declaration hits were already filtered at parse time.
    const resolvedLocals = new Set<string>([
      ...file.imports.map((b) => b.local),
      ...synthesized.map((b) => b.local),
    ]);
    const reference = unboundElementReferenceV1(
      file.path,
      file.unresolvedElementAttrRefs,
      resolvedLocals,
      options,
    );
    if (reference !== undefined) {
      withCandidateFile(file.path, () => {
        try {
          refuseUnresolvedElementAttrRef(reference.name, {
            elementPosition: reference.elementPosition,
          });
        } catch (error) {
          const sf = sourceFileByPath.get(file.path);
          if (sf !== undefined)
            locateModuleSiteRefusal(error, sf, { kind: "reference", name: reference.name });
          throw error;
        }
      });
    }
    // Every other free read is a global of its tier or unbound (#1243). The JSX references above
    // keep their own refusal text.
    const unboundRead = unboundFreeReadOf(postLoweringImports);
    if (unboundRead !== undefined)
      refuseAtSite(file.path, { kind: "reference", name: unboundRead.name }, unboundRead.error);

    // The first lowering already validated against these imports when the repair adds none.
    const validatedProto =
      file.validated && synthesized.length === 0
        ? file.proto
        : withCandidateFile(file.path, () =>
            observeSourceParsing(
              observeAdditionalSourceParse === undefined
                ? undefined
                : () => observeAdditionalSourceParse(file.path),
              () =>
                lower(
                  fileByPath.get(file.path)!,
                  sourceFileByPath.get(file.path)!,
                  synthesized,
                  "validate",
                ),
            ),
          ).proto;
    // Synthesized imports are ordinary import nodes in one block where the repair writes their
    // text (`projectRewriteSourceEdits`), so the repaired bytes normalize to the same NF.
    const repaired =
      synthesized.length === 0
        ? undefined
        : withSynthesizedImports(
            file.path,
            validatedProto,
            synthesized,
            importTargetsFor(file.path),
            refuseAtSite,
          );
    const canonicalProto = repaired?.module ?? validatedProto;
    preparedFiles.push({
      path: file.path,
      proto: canonicalProto,
      // The block follows every authored non-exported import statement, so its rows follow the
      // authored manifest: only the block is derived again.
      imports:
        repaired === undefined
          ? file.imports
          : [
              ...file.imports,
              ...deriveImportManifestV1(
                file.path,
                { kind: "Module", atoms: [], children: repaired.block },
                importModuleAt,
              ),
            ],
      inlineServerFunctionSourceRecords: inlineServerFunctionSourceRecordsOf(canonicalProto),
      unresolvedProjectImportLocals,
    });
  }

  // The classification pass decides every data declaration kind on the final protos (after
  // the validate lowering and the synthesized imports a server argument may resolve through).
  // Modules outside the normalized set (deferred targets and their support closure) are read
  // lazily, never rewritten.
  let classification: ReturnType<typeof classifyProjectDataDeclarationsV1> | undefined;
  locatedAdmission(undefined, () => {
    classification = classifyProjectDataDeclarationsV1(
      preparedFiles.map((file) => ({ path: file.path, module: file.proto })),
      outsideModuleAt,
    );
  });
  const {
    modules: classifiedModules,
    roots: serverOperationQueryRoots,
    serverQueryModules,
  } = classification!;
  preparedFiles.forEach((file, index) => {
    const proto = classifiedModules.get(file.path)!;
    if (proto === file.proto) return;
    preparedFiles[index] = {
      ...file,
      proto,
      inlineServerFunctionSourceRecords: inlineServerFunctionSourceRecordsOf(proto),
    };
  });
  for (const { path, refuse } of deferredDrizzleOperatorRefusals) {
    if (!serverQueryModules.has(path)) refuse();
  }

  // Build once, after path/export/import validation and autofix have produced
  // the exact admitted project file set. Every capture decision below consumes
  // this index; no lane-private export-kind table exists. A module outside a bounded derivation
  // contributes only the exports its imports name: capture admission stops at the module
  // boundary (`enforceCapturePlanAdmission`), so it reads nothing else of one.
  const declIndex = buildDeclIndex(
    preparedFiles.map((file) => ({
      path: file.path,
      module: file.proto,
      // The specifier travels so the index can SKIP a non-project binding
      // (a capability module, a package) instead of failing to resolve it.
      imports: file.imports.map((binding) => ({
        local: binding.local,
        imported: binding.imported,
        specifier: binding.specifier,
        resolved: !file.unresolvedProjectImportLocals.has(binding.local),
      })),
    })),
    deferredDeclExports,
  );
  const admissionFiles = preparedFiles.map((file) => ({
    path: file.path,
    module: file.proto,
    imports: file.imports,
  }));
  locatedAdmission(undefined, () =>
    enforceServerOperationAdmission(
      admissionFiles,
      declIndex,
      serverOperationQueryRoots,
      options.routing,
      options.rereadAdmitted === true
        ? null
        : options.resolveOutsideImports === undefined
          ? undefined
          : boundedPlacementProjectV1(
              preparedFiles,
              options.outsideModules ??
                (() => {
                  throw deferredFault(
                    "a bounded derivation supplies no outside modules",
                    "missing-outside-modules",
                  );
                }),
            ),
    ),
  );
  const captureFiles = preparedFiles.map((file) => ({ path: file.path, imports: file.imports }));

  const normFiles: NormFile[] = [];
  for (const file of preparedFiles) {
    const admittedProto = file.proto;
    const nameOccurrences: NameRowV1[] = [];
    const fileSource = sourceByPath.get(file.path)!;
    const protoSpans = collectProtoSpans(
      admittedProto,
      // A canonicalized atom (`className` as `class`) is not spelled by its token and has no row.
      ({ nodePath, spelling, start, end, atom, role }) => {
        if (fileSource.slice(start, end) !== spelling) return;
        nameOccurrences.push(
          Object.freeze(
            role === undefined
              ? { start, end, occurrencePath: nodePath, atom }
              : { start, end, occurrencePath: nodePath, atom, role },
          ),
        );
      },
    );
    locatedAdmission(file.path, () =>
      enforceCapturePlanAdmission(
        admittedProto,
        file.path,
        declIndex,
        options.isDeferredCapabilityNamespace,
        resolvedImportLocalPredicate(
          file.imports.map((binding) => ({
            ...binding,
            resolved: !file.unresolvedProjectImportLocals.has(binding.local),
          })),
        ),
        solidPrimitiveImportFacts(file.imports),
        captureFiles,
      ),
    );
    const source = fileSource;
    const nf = assignIdsSync(admittedProto);
    validateNode(nf);
    const inlineSites = bindInlineServerFunctionSites(
      nf,
      admittedProto,
      file.path,
      file.inlineServerFunctionSourceRecords,
    );
    const normFileDraft: {
      readonly path: string;
      readonly nf: NormNode;
      readonly imports: ReadonlyArray<ImportBinding>;
      readonly unresolvedProjectImports?: ReadonlyArray<ImportBinding>;
      sourceComments?: SourceCommentTableV1;
    } = {
      path: file.path,
      nf,
      imports: file.imports,
      ...(file.unresolvedProjectImportLocals.size === 0
        ? {}
        : {
            unresolvedProjectImports: Object.freeze(
              file.imports.filter((binding) =>
                file.unresolvedProjectImportLocals.has(binding.local),
              ),
            ),
          }),
    };
    issueScope(
      normFileDraft as NormFile,
      source,
      spanTableOfRows(
        nf,
        source,
        protoSpans.map((row) => ({ start: row.start, end: row.end, occurrencePath: row.nodePath })),
        (detail) =>
          refuseSourceUseProvenance(`normalization issued a malformed span: ${detail}`, {
            reason: "malformed-span",
            path: file.path,
          }),
        true,
      ),
    );
    // Type-domain nodes own the comments beside them and anchor inline ones.
    const { owners, anchors } = commentOccurrencesV1(nf, rolesOf(normFileDraft as NormFile)!);
    const sourceComments = extractSourceCommentsV1(
      file.path,
      source,
      sourceFileByPath.get(file.path)!,
      nf,
      issuedScopeOf(normFileDraft as NormFile)!.sourceFingerprint,
      owners,
      anchors,
    );
    normFileDraft.sourceComments = sourceComments;
    const normFile = Object.freeze(normFileDraft) as NormFile;
    issueSidecars(
      normFile,
      sourceComments,
      Object.freeze(nameOccurrences.sort(compareNameRowsV1)),
      inlineSites,
    );
    SOURCE_AST_NODE_COUNTS.set(normFile, sourceAstNodes.get(file.path)!);
    normFiles.push(normFile);
    if (collectLegacyClassDegrades) {
      classDegrades.push(...collectClassDegrades(file.path, nf));
    }
  }

  return {
    files: Object.freeze(normFiles),
    autofixCount,
    rewrites: canonicalRewriteOrder(appliedRewrites),
    classDegrades: Object.freeze(classDegrades),
  };
}

/**
 * The modules `validateNormalizedProjectV1` checks for a kept batch: the changed modules and,
 * through any chain, each module with an import (a static, re-export or side-effect import
 * statement, a value binding's specifier or a dynamic import) that names one of them or names no
 * module of `files`. Every module another module's checks read is one it imports.
 */
function keptCheckedPathsV1(
  files: readonly NormFile[],
  changedPaths: ReadonlySet<string>,
  knownPaths: ReadonlySet<string>,
  dynamicAt: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const checked = new Set<string>();
  const importers = new Map<string, string[]>();
  for (const file of files) {
    const targets = new Set<string>();
    let unresolved = changedPaths.has(file.path);
    const named = (target: string | null) => {
      if (target === null || !knownPaths.has(target)) unresolved = true;
      else targets.add(target);
    };
    for (const node of moduleStatements(file.nf)) {
      const target = isImportStatement(node) ? importTargetOf(node)! : undefined;
      if (target === undefined || target.kind === "package") continue;
      if (target.kind === "project" && target.target.endsWith(".css")) continue;
      named(target.kind === "project" ? target.target : null);
    }
    for (const binding of file.imports)
      if (isProjectSpecifier(binding.specifier))
        named(resolveSpecifier(file.path, binding.specifier, knownPaths));
    for (const specifier of dynamicAt.get(file.path)!)
      if (isProjectSpecifier(specifier)) named(resolveSpecifier(file.path, specifier, knownPaths));
    if (unresolved) checked.add(file.path);
    for (const target of targets) {
      const rows = importers.get(target);
      if (rows === undefined) importers.set(target, [file.path]);
      else rows.push(file.path);
    }
  }
  const queue = [...checked];
  for (let cursor = 0; cursor < queue.length; cursor += 1)
    for (const importer of importers.get(queue[cursor]!) ?? [])
      if (!checked.has(importer)) {
        checked.add(importer);
        queue.push(importer);
      }
  workCount("nf.kept-check.validated-modules", checked.size);
  return checked;
}

/**
 * Project-wide name/import obligations for gate-owned NF, without normalizing source again.
 * `changed` names the modules a kept batch changed, on a basis that passed these checks under the
 * same options (absent: every module counts as changed). The checks run on the changed modules and
 * on every module whose imports reach one (`keptCheckedPathsV1`); any other module reads only
 * modules it read in the basis, unchanged, so its outcome is the basis's.
 */
export function validateNormalizedProjectV1(
  files: readonly NormFile[],
  options: LoweredProjectOptionsV1,
  /**
   * The changed modules. Their data declaration kinds and enclosing client captures are checked:
   * a kind the classification pass would not write refuses KST_UNSUPPORTED_SOURCE_FORM.
   */
  changed?: { readonly changedPaths: ReadonlySet<string> },
): void {
  const refuseAtSite: ProjectImportRefusal = (path, _site, error) =>
    withCandidateFile(path, () => {
      throw error;
    });
  const knownPaths = new Set(files.map((file) => file.path));
  // Gate-owned NF (a covered fill) skips path validation in normalization; the twin rule holds here too.
  refuseModuleTwins(knownPaths);
  const dynamicAt = new Map(
    files.map((file) => [file.path, moduleDynamicImportSpecifiersV1(file.nf)] as const),
  );
  const checkedPaths =
    changed === undefined
      ? knownPaths
      : keptCheckedPathsV1(files, changed.changedPaths, knownPaths, dynamicAt);
  const checked = files.filter((file) => checkedPaths.has(file.path));
  for (const file of checked)
    withCandidateFile(file.path, () => assertUniqueModuleValueDeclarations(file.nf));
  refuseSnapshotTagShadows(
    checked.map((file) => ({ path: file.path, proto: file.nf, imports: file.imports })),
    refuseAtSite,
  );
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  // Each module's own exports, read when a checked import names it.
  const exportedValues = new Map<string, ReadonlySet<string>>();
  const exportedValuesAt = (path: string): ReadonlySet<string> | undefined => {
    const file = filesByPath.get(path);
    if (file === undefined) return undefined;
    let names = exportedValues.get(path);
    if (names === undefined) exportedValues.set(path, (names = new Set(boundExportNames(file.nf))));
    return names;
  };
  const exportedTypes = new Map<string, string[]>();
  const exportedTypesAt = (path: string): string[] | undefined => {
    const file = filesByPath.get(path);
    if (file === undefined) return undefined;
    let names = exportedTypes.get(path);
    if (names === undefined) exportedTypes.set(path, (names = exportedTypeNamesOf(file.nf)));
    return names;
  };
  const moduleAt = (path: string): NormNode | undefined => filesByPath.get(path)?.nf;
  // An unchecked module's URL imports were vendored in the basis, so no repair lists them.
  const changeUrls = changeUrlsOf(
    checked.map((file) => ({ imports: file.imports, dynamic: dynamicAt.get(file.path)! })),
  );
  for (const file of checked) {
    const serverTier = isServerTierFile(file.nf);
    const spell = (target: ImportTargetV1): string =>
      importTargetSpecifier(target, file.path, knownPaths);
    for (const node of moduleStatements(file.nf))
      assertProjectReExport(
        file.path,
        node,
        (target, name) =>
          target.kind === "project" ? declaringExportPathV1(target.target, name, moduleAt) : null,
        (path, name) =>
          exportedTypesAt(path)?.includes(name) === true &&
          exportedValuesAt(path)?.has(name) !== true,
        (target) =>
          target.kind === "project"
            ? exportedDeclarationNames(filesByPath.get(target.target)?.nf)
            : [],
        moduleImportTargetResolver(file.path, knownPaths),
        spell,
        false,
        refuseAtSite,
      );
    assertProjectTypeImports(
      file.path,
      file.nf,
      options,
      (path) => exportedTypesAt(path) ?? [],
      (target, imported) =>
        target.kind === "project" ? declaringExportPathV1(target.target, imported, moduleAt) : null,
      (path) => [...(exportedValuesAt(path) ?? [])],
      spell,
      refuseAtSite,
    );
    assertUniqueImportLocals(file.path, file.nf, file.imports, refuseAtSite);
    assertProjectCssImports(file.path, file.nf, refuseAtSite);
    if (options.databaseEngine === "sqlite") {
      assertSqliteCollectionNames(file.path, file.nf, refuseAtSite);
    }
    for (const binding of file.imports) {
      assertStaticNodeBuiltinImport(
        file.path,
        serverTier,
        binding,
        options,
        changeUrls,
        refuseAtSite,
      );
      if (isProjectSpecifier(binding.specifier)) {
        const target = resolveSpecifier(file.path, binding.specifier, knownPaths);
        const declaring =
          target === null ? null : declaringExportPathV1(target, binding.imported, moduleAt);
        // Source admission routes bindings through re-exports before issuing NF.
        // Covered fills only insert declarations/JSX/routes and cannot change an existing
        // barrel's export mode. Arbitrary re-export edits remain on the ordinary source gate.
        assertProjectValueImport(
          file.path,
          binding,
          declaring !== null && exportedValuesAt(declaring)?.has(binding.imported) === true,
          target === null ? [] : importableValueNames(filesByPath.get(target)?.nf),
          false,
          refuseAtSite,
          target === null ? undefined : filesByPath.get(target)?.nf,
        );
      } else
        assertForeignValueImport(file.path, file.nf, serverTier, binding, options, refuseAtSite);
    }
    // T: a value import of a name its target only re-exports refuses where the chain re-exports
    // it as a type, as normalization's import manifest pass refuses it.
    for (const node of moduleStatements(file.nf)) {
      if (
        !ImportDecl.is(node) ||
        node.exported === true ||
        ImportDecl.targetKind(node) !== "project"
      )
        continue;
      const target = ImportDecl.target(node);
      for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
        const imported = ImportDecl.bindingImported(node, index);
        if (ImportDecl.bindingMode(node, index) !== "value") continue;
        const declaring = declaringExportPathV1(target, imported, moduleAt);
        if (declaring === null || declaring === target) continue;
        assertValueImportReExportMode(
          file.path,
          {
            local: ImportDecl.bindingLocal(node, index),
            imported,
            specifier: spell(importTargetOf(node)!),
          },
          projectReExportedAsType(target, imported, moduleAt, (to) =>
            to.kind === "project" ? to.target : null,
          ),
          refuseAtSite,
        );
      }
    }
    const dynamicImportSpecifiers = dynamicAt.get(file.path)!;
    assertDynamicImportTargets(
      file.path,
      dynamicImportSpecifiers,
      (specifier) => {
        const target = resolveSpecifier(file.path, specifier, knownPaths);
        // Split kind: NamespaceImportDecl cannot reach here (a namespace import is never exported).
        const targetModule = target === null ? undefined : filesByPath.get(target)?.nf;
        return (
          targetModule !== undefined &&
          moduleStatements(targetModule).some(
            (node) => ImportDecl.is(node) && node.exported === true,
          )
        );
      },
      refuseAtSite,
    );
    assertProjectDynamicImports(
      file.path,
      serverTier,
      dynamicImportSpecifiers,
      options,
      changeUrls,
      (specifier) => resolveSpecifier(file.path, specifier, knownPaths) !== null,
      refuseAtSite,
    );
    // Gate-owned NF names only project modules of this project.
    for (const node of moduleStatements(file.nf)) {
      const target = isImportStatement(node) ? importTargetOf(node)! : undefined;
      if (
        target === undefined ||
        target.kind === "package" ||
        (target.kind === "project" &&
          (knownPaths.has(target.target) || target.target.endsWith(".css")))
      )
        continue;
      const specifier = spell(target);
      refuseAtSite(
        file.path,
        { kind: "import", specifier, imported: null },
        new NormalizeError(
          "KST_UNRESOLVED_IMPORT",
          `static import ${JSON.stringify(specifier)} does not resolve to a project module`,
          fixImportRepair(specifier, []),
        ),
      );
    }
  }
  for (const path of changed?.changedPaths ?? []) {
    const file = filesByPath.get(path);
    if (file === undefined) continue;
    withCandidateFile(path, () =>
      checkModuleDataClassificationV1(path, file.nf, (at) => filesByPath.get(at)?.nf),
    );
  }
}

/**
 * Every name `module` binds passes normalization's binder rule (`bindingNameRefusalV1`, KST_RESERVED_BINDING_NAME),
 * as it does when normalization lowers the module's text: each import and re-export local, and
 * each value binder of every runtime scope (declarations, parameters, patterns, loop and catch
 * binders). A type alias or interface binds no value, so it may take a control name.
 */
function refuseInvalidBinderNamesV1(module: NormNode): void {
  const check = (name: string, kind: "value" | "import-alias"): void => {
    const refusal = bindingNameRefusalV1(name, kind);
    if (refusal !== undefined) throw bindingNameErrorV1(name, refusal);
  };
  const imported = (local: string, specifier: string, name: string | undefined): void => {
    if (platformControlImportRefusedV1(local, specifier, name))
      throw bindingNameErrorV1(local, "platform-control");
    check(local, "import-alias");
  };
  for (const statement of moduleStatements(module)) {
    if (ImportDecl.is(statement)) {
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        const local = ImportDecl.bindingLocal(statement, index);
        // A re-export binds no local; its name is checked as an alias only.
        if (statement.exported === true) check(local, "import-alias");
        else
          imported(
            local,
            ImportDecl.target(statement),
            ImportDecl.bindingImported(statement, index),
          );
      }
    } else if (NamespaceImportDecl.is(statement)) {
      imported(
        NamespaceImportDecl.local(statement),
        NamespaceImportDecl.target(statement),
        undefined,
      );
    }
  }
  for (const binding of moduleBindingsV1(module).values())
    if (binding.kind !== "import") check(binding.name, "value");
  const visit = (node: NormNode): void => {
    if (opensScope(node) || Try.is(node))
      for (const name of collectScopeBindings(node)) check(name, "value");
    forEachRuntimeChild(node, visit);
  };
  forEachRuntimeChild(module, visit);
}

/** The AST node count recorded on `file` for `source`, when its authenticated source is exactly `source`. */
function rememberedAstNodeCountV1(
  file: NormFile | undefined,
  source: CapturedFile,
): number | undefined {
  return file !== undefined && authenticatedAuthoredSourceTextOf(file) === source.source
    ? SOURCE_AST_NODE_COUNTS.get(file)
    : undefined;
}

/**
 * The AST node count of `source`, a candidate module text. The candidate's file at its path holds
 * the count normalization recorded for its text, or that an earlier check recorded; it is used only
 * when that file's authenticated source is exactly `source`. Any other text is parsed and counted,
 * which also refuses a module past the depth or node bound as normalization would, and the count
 * is recorded on a file whose authenticated source it is.
 */
function sourceAstNodeCountV1(file: NormFile | undefined, source: CapturedFile): number {
  const remembered = rememberedAstNodeCountV1(file, source);
  if (remembered !== undefined) return remembered;
  const own = file !== undefined && authenticatedAuthoredSourceTextOf(file) === source.source;
  workCount("nf.kept-check.ast-count.parses");
  const { nodeCount } = enforceSourceAstDepthFromMeasuredBytes(
    source.source,
    source.sourceBytes,
    source.path,
  );
  if (own) SOURCE_AST_NODE_COUNTS.set(file, nodeCount);
  return nodeCount;
}

/**
 * The gate's checks of an NF operation batch whose NF it keeps (`isKeptNfOutcomeV1`: `trusted` or
 * `checked`) instead of normalizing the written texts again. `files` is the complete candidate
 * project; `sources` are its module texts. In order: the envelope normalization checks before
 * parsing (file count and UTF-8 bytes, KST_PROJECT_TOO_LARGE, and path validation) and its AST node bound
 * (KST_PROJECT_TOO_LARGE), the changed modules' binder names (KST_RESERVED_BINDING_NAME), V (`validateNormalizedProjectV1` over
 * the changed modules and their importers, with the changed modules' data classification), E
 * (KST_UNRESOLVED_IDENTIFIER) and P (KST_SERVER_FUNCTION_INVALID placement over the whole project,
 * `enforceServerOperationPlacementV1`), unless `placementJudged`: a bounded normalization of some
 * of `files` judged it over this same complete project. Throws the refusal normalization would
 * raise. The executor's own finish checks ran on the batch already.
 */
export function checkKeptProjectNfV1(
  files: readonly NormFile[],
  options: LoweredProjectOptionsV1,
  candidate: {
    readonly changedPaths: ReadonlySet<string>;
    readonly sources: ProjectSource;
    readonly placementJudged?: boolean;
  },
): void {
  const ordered = captureOrderedFiles(candidate.sources);
  // KST_PROJECT_TOO_LARGE `ast-nodes`: the NF does not count the source's AST nodes. Source holds at most about
  // 1.5 nodes per character, so a text of n characters holds fewer than 2n. A project whose
  // recorded counts plus 2n for each text without one stay within the bound is within it; past
  // that, the sources are counted as normalization counts them, in its order.
  const fileAt = new Map(files.map((file) => [file.path, file]));
  let bound = 0;
  for (const source of ordered)
    bound += rememberedAstNodeCountV1(fileAt.get(source.path), source) ?? source.source.length * 2;
  if (bound > MAX_PROJECT_SOURCE_AST_NODES) {
    let totalNodes = 0;
    for (const source of ordered) {
      totalNodes += sourceAstNodeCountV1(fileAt.get(source.path), source);
      if (totalNodes > MAX_PROJECT_SOURCE_AST_NODES)
        failResource("ast-nodes", MAX_PROJECT_SOURCE_AST_NODES, totalNodes);
    }
  }
  for (const file of files)
    if (candidate.changedPaths.has(file.path))
      withCandidateFile(file.path, () => refuseInvalidBinderNamesV1(file.nf));
  validateNormalizedProjectV1(files, options, { changedPaths: candidate.changedPaths });
  // E: each changed module's JSX references resolve as normalization's project lane resolves them.
  for (const file of files) {
    if (!candidate.changedPaths.has(file.path)) continue;
    const locals = new Set(file.imports.map((binding) => binding.local));
    const reference = unboundElementReferenceV1(
      file.path,
      withCandidateFile(file.path, () =>
        enforceElementIdsAndReferences(file.nf, { deferUnresolved: true, importLocals: locals }),
      ),
      locals,
      options,
    );
    if (reference !== undefined)
      withCandidateFile(file.path, () =>
        refuseUnresolvedElementAttrRef(reference.name, {
          elementPosition: reference.elementPosition,
        }),
      );
  }
  if (candidate.placementJudged === true) workCount("nf.kept-check.placement-skipped");
  else if (options.rereadAdmitted !== true)
    enforceServerOperationPlacementV1(files, options.routing);
}

/**
 * Project identity root: `prj_` + blake3 over the
 * ordered `(path, nf.id)` pairs of `project.files` (already canonical path order).
 * Imports, export map, autofix telemetry, and source-use provenance are
 * derived and do not enter the hash.
 */
export async function projectIdOf(project: NormProject): Promise<ModuleProjectId> {
  return asModuleProjectId(
    await hashProjectId(project.files.map((f) => [f.path, f.nf.id] as const)),
  );
}
