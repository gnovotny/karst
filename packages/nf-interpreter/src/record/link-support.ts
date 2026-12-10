/**
 * Pieces shared by the linker phases (unit preparation, NF record, cold preparation, view)
 * and by qualification: canonical order, diagnostics and the statement and reference walks.
 * Package-internal.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { isJsxComponentTag } from "../evaluator/interp";
import {
  collectDeclFreeReferences,
  declarationLocalNames,
  isImmutableNfNode,
  isImportStatement,
  isServerModule,
  moduleStatements,
  nativeDataDeclarationParts,
  walkLexicalScopes,
  type BindingRef,
  type LinkedBinding,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type NfQualificationReason,
  type NormNode,
  type PartitionManifest,
} from "@karst/nf-core";
import {
  Arrow,
  Assembly,
  Block,
  Element,
  ExprStmt,
  FunctionExpr,
  Ident,
  InlineServerFunction,
  RouterClientActionDecl,
  RouterClientQueryDecl,
  RouterServerActionDecl,
  RouterServerQueryDecl,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

/**
 * Link options. Omitted options link exactly as before: application linked NF
 * treats component tags as inert descriptor names, and neither NF free
 * references nor the gate treat them as references.
 */
export interface LinkNfOptions {
  /**
   * Bind component JSX tags (`<Row/>`, `<Ctx.Provider>`) by their root name as
   * lexical references, like identifiers. Declaration-grain linking sets this so the link
   * roster covers every tag the relaxed evaluator resolves.
   */
  readonly jsxTagReferences?: boolean;
  /**
   * Program declaration-grain ownership (physical files do not become partitions).
   * A partition may own a subset of a module's
   * declarations; each linked module body keeps only the partition's own
   * statements; a reference to a declaration the partition does not own must
   * be a declared `crossHostLinks` row; entries need not be exported. The
   * record carries the declaration-grain linking ABI.
   */
  readonly declarationOwnership?: boolean;
}

export const APPLICATION_ABI = "nf-application/2" as const;
export const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2" as const;
export const LINKER_ABI = "nf-linker/2" as const;

export const compareText = (left: string, right: string): number =>
  canonicalBytewiseCompare(left, right);

export function compareFields(...fields: readonly (readonly [string, string])[]): number {
  for (const [left, right] of fields) {
    const order = compareText(left, right);
    if (order !== 0) return order;
  }
  return 0;
}

export function qualificationDiagnostic(
  reason: NfQualificationReason,
  modulePath?: string,
  localName?: string,
  detail: Readonly<Record<string, unknown>> = {},
): NfDiagnostic {
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: Object.freeze({
      id: "choose-supported-execution-profile",
      params: Object.freeze({ reason, ...detail }),
    }),
  });
}

/**
 * The execution profile a record carries disagrees with the host's (interpreter, call or linking ABI,
 * resource posture, module profile). Karst mints the descriptor, so the fault is Karst's.
 */
export function profileDescriptorDiagnostic(
  modulePath?: string,
  localName?: string,
  detail: Readonly<Record<string, unknown>> = {},
): NfDiagnostic {
  const reason = "profile-descriptor-mismatch" as const;
  return Object.freeze({
    code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
    fault: "system" as const,
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason, ...detail }),
    }),
  });
}

export function projectInvariantDiagnostic(modulePath?: string, localName?: string): NfDiagnostic {
  const reason = "project-envelope-mismatch" as const;
  return Object.freeze({
    code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
    fault: "system" as const,
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    }),
  });
}

function diagnosticKey(diagnostic: NfDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.modulePath ?? "",
    diagnostic.localName ?? "",
    diagnostic.reason,
    diagnostic.repair.params,
  ]);
}

export function canonicalDiagnostics(
  diagnostics: readonly NfDiagnostic[],
): readonly NfDiagnostic[] {
  const unique = new Map<string, NfDiagnostic>();
  for (const diagnostic of diagnostics) unique.set(diagnosticKey(diagnostic), diagnostic);
  return Object.freeze(
    [...unique.values()].sort((left, right) =>
      compareFields(
        [left.modulePath ?? "", right.modulePath ?? ""],
        [left.localName ?? "", right.localName ?? ""],
        [left.reason, right.reason],
        [left.code, right.code],
      ),
    ),
  );
}

const textEncoder = new TextEncoder();

export function bindingKey(binding: Pick<BindingRef, "modulePath" | "localName">): string {
  return `${textEncoder.encode(binding.modulePath).length}:${binding.modulePath}${
    textEncoder.encode(binding.localName).length
  }:${binding.localName}`;
}

function compareBindingRefs(left: BindingRef, right: BindingRef): number {
  return compareFields([left.modulePath, right.modulePath], [left.localName, right.localName]);
}

/** Canonical binding order: by `from`, so a record's bindings are its units' bindings in path order. */
export function compareBindings(left: LinkedBinding, right: LinkedBinding): number {
  const from = compareBindingRefs(left.from, right.from);
  if (from !== 0) return from;
  const kind = compareText(left.kind, right.kind);
  if (kind !== 0) return kind;
  if (left.kind === "internal-cell" && right.kind === "internal-cell") {
    return compareBindingRefs(left.to, right.to);
  }
  if (left.kind === "external-export" && right.kind === "external-export") {
    return compareText(left.exportName, right.exportName);
  }
  if (left.kind === "environment" && right.kind === "environment") {
    return compareText(left.slot, right.slot);
  }
  return 0;
}

export function canonicalProject(project: NfProjectEnvelope): NfProjectEnvelope {
  const files = [...project.files]
    .map((file) =>
      Object.freeze({
        path: file.path,
        module: file.module,
        imports: Object.freeze(
          [...file.imports]
            .map((binding) => Object.freeze({ ...binding }))
            .sort((left, right) =>
              compareFields(
                [left.local, right.local],
                [left.imported, right.imported],
                [left.specifier, right.specifier],
              ),
            ),
        ),
      }),
    )
    .sort((left, right) => compareText(left.path, right.path));
  const exports = [...project.exports]
    .map((row) => Object.freeze({ ...row }))
    .sort((left, right) =>
      compareFields([left.name, right.name], [left.modulePath, right.modulePath]),
    );
  return Object.freeze({ files: Object.freeze(files), exports: Object.freeze(exports) });
}

type Owned = PartitionManifest["owned"][number];
type External = PartitionManifest["externalPartitions"][number];
type Environment = PartitionManifest["environment"][number];
type CrossHost = NonNullable<PartitionManifest["crossHostLinks"]>[number];

/**
 * Canonical manifest row orders. Every row list is ordered by its module path first, so the
 * record's lists are its units' lists concatenated in bytewise path order.
 */
export const compareOwned = (left: Owned, right: Owned): number =>
  compareFields(
    [left.modulePath, right.modulePath],
    [left.localName, right.localName],
    [left.nodeId, right.nodeId],
    [left.cellKind, right.cellKind],
  );

export const compareExternal = (left: External, right: External): number =>
  compareFields(
    [left.importingModulePath, right.importingModulePath],
    [left.localName, right.localName],
    [left.localSlot, right.localSlot],
    [left.target.kind, right.target.kind],
    [left.target.partitionId, right.target.partitionId],
    [
      left.target.kind === "external-image" ? left.target.releaseImageId : "",
      right.target.kind === "external-image" ? right.target.releaseImageId : "",
    ],
    [left.exportName, right.exportName],
    [left.callAbi, right.callAbi],
  );

export const compareEnvironment = (left: Environment, right: Environment): number =>
  compareFields(
    [left.importingModulePath, right.importingModulePath],
    [left.localName, right.localName],
    [left.localSlot, right.localSlot],
    [left.specifier, right.specifier],
    [left.importedName, right.importedName],
    [left.bindingClass, right.bindingClass],
  );

export const compareCrossHost = (left: CrossHost, right: CrossHost): number =>
  compareFields(
    [left.importingModulePath, right.importingModulePath],
    [left.localName, right.localName],
    [left.localSlot, right.localSlot],
  );

export function canonicalManifest(manifest: PartitionManifest): PartitionManifest {
  return Object.freeze({
    partitionId: manifest.partitionId,
    projection: manifest.projection,
    ownedModules: Object.freeze(
      [...manifest.ownedModules]
        .map((row) => Object.freeze({ ...row }))
        .sort((left, right) =>
          compareFields([left.modulePath, right.modulePath], [left.moduleId, right.moduleId]),
        ),
    ),
    owned: Object.freeze(
      [...manifest.owned].map((row) => Object.freeze({ ...row })).sort(compareOwned),
    ),
    entries: Object.freeze(
      [...manifest.entries]
        .map((row) => Object.freeze({ ...row }))
        .sort((left, right) =>
          compareFields(
            [left.entryId, right.entryId],
            [left.modulePath, right.modulePath],
            [left.exportName, right.exportName],
            [left.callAbi, right.callAbi],
          ),
        ),
    ),
    externalPartitions: Object.freeze(
      [...manifest.externalPartitions]
        .map((row) => Object.freeze({ ...row, target: Object.freeze({ ...row.target }) }))
        .sort(compareExternal),
    ),
    partitionDependencyEdges: Object.freeze(
      [...manifest.partitionDependencyEdges]
        .map((row) => Object.freeze({ ...row }))
        .sort((left, right) =>
          compareFields(
            [left.fromPartitionId, right.fromPartitionId],
            [left.toPartitionId, right.toPartitionId],
          ),
        ),
    ),
    environment: Object.freeze(
      [...manifest.environment].map((row) => Object.freeze({ ...row })).sort(compareEnvironment),
    ),
    // Present only on program manifests, so application manifests keep their shape.
    ...(manifest.crossHostLinks === undefined
      ? {}
      : {
          crossHostLinks: Object.freeze(
            [...manifest.crossHostLinks]
              .map((row) => Object.freeze({ ...row }))
              .sort(compareCrossHost),
          ),
        }),
  });
}

/**
 * A client unit's module holds an empty `Block` in place of each top-level statement the client
 * does not run, so server code never reaches the browser while statement positions (body indices,
 * site occurrence paths) stay those of the authored module. An empty top-level block evaluates
 * nothing, so treating every one as withheld changes no behavior.
 */
export function isWithheldStatement(statement: NormNode): boolean {
  return Block.is(statement) && Block.statementCount(statement) === 0;
}

/**
 * A string-literal statement, such as a directive (`"use strict-profile"`): it evaluates nothing,
 * and qualification reads a unit's directives from its statements, so every unit keeps it.
 */
function isDirectiveStatement(statement: NormNode): boolean {
  return ExprStmt.is(statement) && StrLit.is(ExprStmt.expression(statement));
}

/**
 * A statement of a `"use server"` module that runs code at load, and so is a server root: one
 * that declares nothing other than a directive, or an unexported variable whose initializer is not
 * a function. The client never runs it.
 */
export function isServerModuleLoadStatement(statement: NormNode): boolean {
  if (isDirectiveStatement(statement)) return false;
  if (declarationLocalNames(statement).length === 0) return true;
  return statement.exported !== true && hasLoadTimeInitializer(statement);
}

/** A variable declaration whose initializer is not a function: evaluating it runs code at load. */
export function hasLoadTimeInitializer(statement: NormNode): boolean {
  if (!VarDecl.is(statement)) return false;
  const init = VarDecl.init(statement);
  return init !== undefined && !Arrow.is(init) && !FunctionExpr.is(init);
}

/**
 * Indices into `moduleStatements(module)` of the statements a partition
 * evaluates in one module. No partition keeps an import statement: its
 * bindings are link rows and its evaluation edge is the initialization order.
 * Nor does any keep the module's assembly record, which is metadata
 * and evaluates nothing. Whole-module ownership keeps every other statement.
 * Declaration-grain ownership keeps declarations whose names it owns and, in
 * source order, the statements that declare nothing it runs: on the server those
 * `serverRuns` selects (`nfServerRunsStatement`), on the client every one except
 * in a `"use server"` module, whose load-time statements only the server runs
 * (`isServerModuleLoadStatement`). Both keep every directive (`isDirectiveStatement`). No
 * partition keeps a withheld statement (`isWithheldStatement`).
 */
export function partitionStatementIndices(
  file: Pick<NfProjectEnvelope["files"][number], "path" | "module">,
  projection: PartitionManifest["projection"],
  owns: (modulePath: string, localName: string) => boolean,
  declarationOwnership: boolean,
  serverRuns: (statement: NormNode) => boolean = () => false,
): readonly number[] {
  const indices: number[] = [];
  const serverModule = isServerModule(file.module);
  moduleStatements(file.module).forEach((statement, index) => {
    if (isImportStatement(statement) || Assembly.is(statement) || isWithheldStatement(statement))
      return;
    if (declarationOwnership) {
      const names = declarationLocalNames(statement);
      if (
        names.length === 0
          ? isDirectiveStatement(statement)
            ? false
            : projection === "client"
              ? serverModule && isServerModuleLoadStatement(statement)
              : !serverRuns(statement)
          : !names.some((localName) => owns(file.path, localName))
      )
        return;
    }
    indices.push(index);
  });
  return indices;
}

/** The statements `partitionStatementIndices` selects, in source order. */
export function partitionStatements(
  file: NfProjectEnvelope["files"][number],
  projection: PartitionManifest["projection"],
  owns: (modulePath: string, localName: string) => boolean,
  declarationOwnership: boolean,
  serverRuns?: (statement: NormNode) => boolean,
): readonly NormNode[] {
  const statements = moduleStatements(file.module);
  return partitionStatementIndices(file, projection, owns, declarationOwnership, serverRuns).map(
    (index) => statements[index]!,
  );
}

/**
 * Free references of one top-level statement, sorted. Package-internal.
 *
 * `omitInlineServerBodies` (client units): no inline site's body is walked. A
 * linked view replaces each site with a reference, so a site that
 * remains is refused by qualification (`unsupported-server-form`); its references
 * are server code. For example a screen whose only `currentUser` read is inside
 * such a `"use server"` loader binds no client `karst/auth` slot, which no
 * client library installs.
 *
 * One walk serves every flag combination ({@link statementReferenceSites}); an immutable statement
 * (`isImmutableNfNode`) is walked once and each combination answered once.
 */
export function freeModuleReferences(
  topLevelChild: NormNode,
  jsxTagReferences: boolean,
  omitInlineServerBodies = false,
): readonly string[] {
  if (!isImmutableNfNode(topLevelChild))
    return referencesOf(
      statementReferenceSites(topLevelChild),
      jsxTagReferences,
      omitInlineServerBodies,
    );
  let analysis = STATEMENT_REFERENCES.get(topLevelChild);
  if (analysis === undefined) {
    analysis = { sites: statementReferenceSites(topLevelChild), answers: [] };
    STATEMENT_REFERENCES.set(topLevelChild, analysis);
  }
  const variant = (jsxTagReferences ? 1 : 0) + (omitInlineServerBodies ? 2 : 0);
  return (analysis.answers[variant] ??= Object.freeze(
    referencesOf(analysis.sites, jsxTagReferences, omitInlineServerBodies),
  ));
}

/**
 * One name a statement may reference: a free identifier read, a component tag's root
 * (`tag`, counted only with `jsxTagReferences`), or a native data wrapper binding; `inServerBody`
 * when it sits in an inline `"use server"` function, which `omitInlineServerBodies` leaves out.
 */
interface StatementReferenceSite {
  readonly name: string;
  readonly tag: boolean;
  readonly inServerBody: boolean;
}

/** Each immutable statement's sites and its answer per flag combination. */
const STATEMENT_REFERENCES = new WeakMap<
  NormNode,
  {
    readonly sites: readonly StatementReferenceSite[];
    readonly answers: (readonly string[] | undefined)[];
  }
>();

function referencesOf(
  sites: readonly StatementReferenceSite[],
  jsxTagReferences: boolean,
  omitInlineServerBodies: boolean,
): string[] {
  const references = new Set<string>();
  for (const site of sites) {
    if (site.tag && !jsxTagReferences) continue;
    if (site.inServerBody && omitInlineServerBodies) continue;
    references.add(site.name);
  }
  return [...references].sort(compareText);
}

/** The sites {@link freeModuleReferences} chooses from, in one lexical walk of `topLevelChild`. */
function statementReferenceSites(topLevelChild: NormNode): readonly StatementReferenceSite[] {
  const candidates = new Set(collectDeclFreeReferences(topLevelChild));
  const sites: StatementReferenceSite[] = [];
  const syntheticModule: NormNode = {
    kind: "Module",
    atoms: [],
    children: [topLevelChild],
    id: topLevelChild.id,
  };
  // The inline sites met so far: a node in one, or below one, is server code.
  const serverSites = new Set<NormNode>();
  walkLexicalScopes(syntheticModule, (node, _bound, _top, ancestors, boundBelowRoot) => {
    if (InlineServerFunction.is(node)) {
      serverSites.add(node);
      return;
    }
    const inServerBody =
      serverSites.size > 0 && ancestors.some((ancestor) => serverSites.has(ancestor));
    if (Element.is(node)) {
      // Component tags (`Show`, `Ctx.Provider`) name their root binding; an
      // intrinsic tag names nothing. Same predicate the relaxed evaluator uses.
      const tag = Element.tag(node);
      const root = tag.split(".")[0]!;
      if (isJsxComponentTag(tag) && !boundBelowRoot(root))
        sites.push({ name: root, tag: true, inServerBody });
      return;
    }
    if (
      RouterClientQueryDecl.is(node) ||
      RouterServerQueryDecl.is(node) ||
      RouterClientActionDecl.is(node) ||
      RouterServerActionDecl.is(node)
    ) {
      // A `withLiveRefresh` (query) or `withOptimism` (action) wrapper lowers into its
      // declaration's handle atom; the relaxed evaluator calls that binding (`relaxed-live/v1`).
      const parts = nativeDataDeclarationParts(node);
      const wrapper = parts?.liveRefreshLocal ?? parts?.optimismLocal;
      if (wrapper !== undefined && !boundBelowRoot(wrapper))
        sites.push({ name: wrapper, tag: false, inServerBody });
      return;
    }
    if (!Ident.is(node)) return;
    const name = Ident.name(node);
    if (candidates.has(name) && !boundBelowRoot(name))
      sites.push({ name, tag: false, inServerBody });
  });
  return sites;
}
