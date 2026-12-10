import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import {
  buildDeclIndex,
  declarationLocalNames,
  isServerModule,
  isServerModuleExport,
  isServerTierFunction,
  serverModuleExportCallable,
  inertRouteDeclarations,
  type CrossHostLinkRequirement,
  type DeclIndex,
  type DeclKey,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type NfQualificationReason,
  type NormNode,
  moduleStatements,
} from "@karst/nf-core";
import { CollectionDecl, ImportDecl, NamespaceImportDecl, VarDecl } from "@karst/nf-core/nodes";

import {
  freeModuleReferences,
  hasLoadTimeInitializer,
  isServerModuleLoadStatement,
} from "./link-support";

/**
 * Declaration-grain host ownership for either source owner:
 * each reached host scope owns one declaration instance and state cell.
 *
 * - Server roots: `FuncDecl[server]` and server-export `VarDecl`. In a
 *   linked view (`programInlineServerView`) each inline
 *   `"use server"` site is a reference to an appended `FuncDecl[server]` root.
 * - Server-owned: server roots plus every declaration reachable from them
 *   through free references, component tags included. A top-level statement
 *   that declares nothing, or a variable whose initializer runs code at load (not an inert
 *   route declaration, which only names its components), is server-owned too when what it
 *   reaches, not through a `FuncDecl[server]`, holds a
 *   server-owned declaration or a binding the ESM image runs (`m.set(...)` on a map a
 *   server function reads, `bump()` where `bump` writes one, `setSv(5)` into a
 *   `"use esm"` module), and a statement that declares nothing is when its module's
 *   declarations are all server-owned; so is what it reaches, to a fixed point
 *   (`serverStatementJoins`).
 * - Client-owned: every other executable statement; canonical schema metadata is inert.
 *   A statement that declares nothing, or a joined variable, runs on the client too,
 *   unless its module is a `"use server"` module (where it is a server root).
 *
 * A client reference to a `FuncDecl[server]` root is a cross-host link and makes
 * the root a server entry. Ordinary helpers reached by both hosts have separate
 * client/server ownership rows and state cells. Explicit server roots remain server-only.
 * An async server root returns a native Promise to every caller, server-owned
 * code included. Server-owned code cannot reference client-owned
 * code: anything it references is reachable, hence server-owned.
 *
 * Ownership is computed in two steps: a statement-grain
 * declaration reference graph ({@link NfDeclarationGraph}), then a walk
 * over it ({@link deriveNfProjections}). The cold graph builder reads
 * `freeModuleReferences`; a warm caller builds the same rows from its own facts
 * and the cold builder is its oracle.
 */
export interface NfProjectionInput {
  readonly project: NfProjectEnvelope;
  /** The program's own modules; every other module is an application module. */
  readonly interpretedModulePaths: readonly string[];
  /** Partition id the server projection is linked under; cross-host rows name it. */
  readonly serverPartitionId: string;
  /**
   * Server-only modules: the route files the server NF record
   * serves HTTP entries from and the modules only HTTP handlers reach. Every statement is a server
   * root that is not a callable transport root, so the server runs the whole module and the
   * client owns none of it, as for a compiled server-only module. Application projects only.
   */
  readonly serverOnlyModules?: ReadonlySet<string>;
  /**
   * Application projects: mark references to callable server roots
   * ({@link NfDeclarationReferenceV1.callableServerTarget}), so a client reference to one
   * outside `interpretedModulePaths` (a compiled module) is a cross-host link.
   */
  readonly compiledServerLinks?: boolean;
  /**
   * Application projects: interpreted modules whose server executor is ESM
   * ({@link NfModuleGraphRowsV1.compiledServer}).
   */
  readonly compiledServerModules?: ReadonlySet<string>;
}

export interface NfDeclarationOwner {
  readonly modulePath: string;
  readonly localName: string;
  readonly nodeId: string;
  readonly cellKind: "definition" | "state";
  readonly projection: "client" | "server";
}

export interface NfServerEntry {
  /**
   * `server:<modulePath>#<localName>@b3:<digest>`. The digest covers the
   * normalized content id of the root and of every server-owned declaration
   * it transitively reaches, so changing any code the entry can run makes a
   * new entry, and a client holding an older revision's id never reaches a
   * newer body (server instance). Unchanged reachable code
   * keeps the id.
   */
  readonly entryId: string;
  readonly modulePath: string;
  readonly localName: string;
}

export interface NfProjections {
  /** One row per declared name, sorted by module path then name. */
  readonly owners: readonly NfDeclarationOwner[];
  /** Exported or cross-host-referenced `FuncDecl[server]` roots. */
  readonly serverEntries: readonly NfServerEntry[];
  /** Rows for the client partition's `crossHostLinks`. */
  readonly crossHostLinks: readonly CrossHostLinkRequirement[];
}

export type NfProjectionColdResult =
  | { readonly ok: true; readonly projections: NfProjections }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

// ---------------------------------------------------------------------------------------------
// Declaration reference graph

/** A module-scope name a statement reads and the declaration it binds to. */
export interface NfDeclarationReferenceV1 {
  readonly name: string;
  /** Resolved by binding identity (local declaration, else carried import row); may lie outside the graph. */
  readonly target: DeclKey;
  /**
   * Application projects: the target is a callable server root of the ESM server image
   * ({@link isCompiledCallableServerRoot}). When its module
   * is outside the graph (compiled on both hosts), a client-owned reference to it is a cross-host
   * link, which the ESM server image serves; inside the graph its node decides.
   */
  readonly callableServerTarget?: true;
}

/**
 * One top-level executable statement of an interpreted module: the unit of ownership. Imports
 * and the provenance-lowered collection declaration are not nodes.
 */
export interface NfDeclarationNodeV1 {
  /** `path#<first declared name>`, or `path#statement:<index>` for a statement that declares nothing. */
  readonly label: string;
  readonly modulePath: string;
  readonly names: readonly string[];
  readonly nodeId: string;
  readonly cellKind: "definition" | "state";
  /**
   * `FuncDecl[server]`, a server-module export, any statement of a server-only module, or a
   * load-time statement of a `"use server"` module (`isServerModuleLoadStatement`).
   */
  readonly serverRoot: boolean;
  /** `FuncDecl[server]`. */
  readonly callableServerRoot: boolean;
  readonly exported: boolean;
  /** A `ComponentDecl`: always a client seed unless server-owned (a client entry candidate). */
  readonly component?: true;
  /**
   * A variable whose initializer is not a function (`hasLoadTimeInitializer`): it runs code at
   * load. A route declaration that runs no project code at load, only Router code
   * (`inertRouteDeclarations`: `createRouter({ routes: [{ component: Page }] })`,
   * `defineRoutes([{ component: Page }])`), is not: it only names its components.
   */
  readonly loadTime?: true;
  /** Sorted by name; the statement's own names are not references (as `freeModuleReferences`). */
  readonly references: readonly NfDeclarationReferenceV1[];
}

/** The graph rows of one module, in statement order. */
export interface NfModuleGraphRowsV1 {
  readonly modulePath: string;
  readonly nodes: readonly NfDeclarationNodeV1[];
  /**
   * Application projects: the client interprets the module and the server runs it compiled
   * (`{ client: "interpreter", server: "esm" }`). Its code runs in the ESM server image: the
   * server NF record owns none of it and binds what it calls externally. Its server
   * roots, the code of it that interpreted server code calls, and whatever those reach are no
   * client seeds; the client owns them only where client code reaches them. A client reference to
   * one of its callable roots is a cross-host link to the ESM image (entry id `esm:<path>#<name>`).
   */
  readonly compiledServer?: true;
}

/**
 * The statement-grain reference graph over the interpreted modules. A reference whose target is
 * not a node of a module in `modules` is no edge. Rows of an unchanged module may be the same
 * object across revisions; {@link deriveNfProjections} uses that as its change test.
 */
export interface NfDeclarationGraph {
  readonly modules: ReadonlyMap<string, NfModuleGraphRowsV1>;
}

function isServerRoot(node: NormNode): boolean {
  return (node.kind === "FuncDecl" && isServerTierFunction(node)) || isServerModuleExport(node);
}

function isCallableServerRoot(node: NormNode): boolean {
  return node.kind === "FuncDecl" && isServerTierFunction(node);
}

/**
 * A server root the ESM server image serves as a server reference: a `FuncDecl[server]`, or a
 * `"use server"` module's exported `const` arrow or function expression. The interpreted server
 * program's callable roots are `FuncDecl[server]` only.
 */
export function isCompiledCallableServerRoot(
  node: Parameters<typeof serverModuleExportCallable>[0],
): boolean {
  return (
    (node.kind === "FuncDecl" && isServerTierFunction(node)) ||
    serverModuleExportCallable(node) !== undefined
  );
}

/** Whether `node` is a top-level statement the graph has a node for. */
export function isNfDeclarationStatement(node: NormNode): boolean {
  // Import declarations bind link rows; they own no state and use nothing.
  if (ImportDecl.is(node) || NamespaceImportDecl.is(node)) return false;
  // The module's assembly record is metadata: it declares and evaluates nothing.
  if (node.kind === "Assembly") return false;
  // The provenance-lowered collection declaration is schema metadata. Its
  // gate-derived database authority is supplied by the server host; it is
  // never a browser initializer or a second interpreted schema owner.
  const initializer = VarDecl.is(node) ? VarDecl.init(node) : undefined;
  return !(initializer !== undefined && CollectionDecl.is(initializer));
}

/**
 * The graph rows of one module. `referencesOf` returns the module-scope names one statement
 * reads, resolved; both graph builders share this node rule. Self-references are dropped and
 * duplicate names collapse to their first resolution. Every statement of a server-only module
 * (`serverOnlyModule`) is a server root that is not callable: it runs only on the server and is
 * no transport entry. So is a load-time statement of a `"use server"` module
 * (`isServerModuleLoadStatement`), which the client never runs. `imports` are the module's import
 * rows; they identify its inert route declarations (`loadTime`).
 */
export function nfModuleGraphRows(
  modulePath: string,
  module: NormNode,
  referencesOf: (statement: NormNode, position: number) => Iterable<NfDeclarationReferenceV1>,
  imports: NfProjectEnvelope["files"][number]["imports"],
  serverOnlyModule = false,
  compiledServer = false,
): NfModuleGraphRowsV1 {
  const nodes: NfDeclarationNodeV1[] = [];
  const serverModule = isServerModule(module);
  const clientRoutes = inertRouteDeclarations(module, imports);
  moduleStatements(module).forEach((node, position) => {
    if (!isNfDeclarationStatement(node)) return;
    const names = declarationLocalNames(node);
    const own = new Set(names);
    const references = new Map<string, NfDeclarationReferenceV1>();
    for (const reference of referencesOf(node, position)) {
      if (references.has(reference.name)) continue;
      if (reference.target.modulePath === modulePath && own.has(reference.target.localName))
        continue;
      references.set(
        reference.name,
        Object.freeze({
          name: reference.name,
          target: Object.freeze({
            modulePath: reference.target.modulePath,
            localName: reference.target.localName,
          }),
          ...(reference.callableServerTarget === true
            ? { callableServerTarget: true as const }
            : {}),
        }),
      );
    }
    nodes.push(
      Object.freeze({
        label: `${modulePath}#${names.length > 0 ? names[0]! : `statement:${position}`}`,
        modulePath,
        names: Object.freeze([...names]),
        nodeId: node.id,
        cellKind: node.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
        serverRoot:
          serverOnlyModule ||
          isServerRoot(node) ||
          (serverModule && isServerModuleLoadStatement(node)),
        callableServerRoot: compiledServer
          ? isCompiledCallableServerRoot(node)
          : isCallableServerRoot(node),
        exported: node.exported === true,
        ...(node.kind === "ComponentDecl" ? { component: true as const } : {}),
        ...(hasLoadTimeInitializer(node) && !clientRoutes.has(node)
          ? { loadTime: true as const }
          : {}),
        references: Object.freeze(
          [...references.values()].sort((left, right) => compareText(left.name, right.name)),
        ),
      }),
    );
  });
  return Object.freeze({
    modulePath,
    nodes: Object.freeze(nodes),
    ...(compiledServer ? { compiledServer: true as const } : {}),
  });
}

export type NfDeclarationGraphResult =
  | { readonly ok: true; readonly graph: NfDeclarationGraph }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * The cold graph: one project-wide `DeclIndex` and `freeModuleReferences` per statement (component
 * tags included; an inline site naming a reserved root of its module is a reference to it).
 */
export function nfDeclarationGraphCold(input: NfProjectionInput): NfDeclarationGraphResult {
  const program = new Set(input.interpretedModulePaths);
  let index: DeclIndex;
  try {
    index = buildDeclIndex(
      input.project.files.map((file) => ({
        path: file.path,
        module: file.module,
        imports: file.imports,
      })),
    );
  } catch {
    return { ok: false, diagnostics: Object.freeze([envelopeDiagnostic()]) };
  }
  const files = input.project.files
    .filter((file) => program.has(file.path))
    .sort((left, right) => compareText(left.path, right.path));
  if (files.length !== program.size) {
    return { ok: false, diagnostics: Object.freeze([envelopeDiagnostic()]) };
  }
  const modules = new Map<string, NfModuleGraphRowsV1>();
  for (const file of files) {
    modules.set(
      file.path,
      nfModuleGraphRows(
        file.path,
        file.module,
        (statement) =>
          freeModuleReferences(statement, true).flatMap((name) => {
            const target =
              index.locals.get(file.path)?.get(name) ?? index.imports.get(file.path)?.get(name);
            if (target === undefined) return [];
            const declaration =
              input.compiledServerLinks === true ? index.decls.get(target)?.declaration : undefined;
            return [
              {
                name,
                target,
                ...(declaration !== undefined && isCompiledCallableServerRoot(declaration)
                  ? { callableServerTarget: true as const }
                  : {}),
              },
            ];
          }),
        file.imports,
        input.serverOnlyModules?.has(file.path) === true,
        input.compiledServerModules?.has(file.path) === true,
      ),
    );
  }
  return { ok: true, graph: Object.freeze({ modules }) };
}

/** `[from label, name, to label]` for every edge of `graph`, sorted (graph oracles and tests). */
export function nfDeclarationEdges(
  graph: NfDeclarationGraph,
): readonly (readonly [string, string, string])[] {
  const rows: (readonly [string, string, string])[] = [];
  for (const module of graph.modules.values()) {
    for (const node of module.nodes) {
      for (const edge of resolvedEdges(graph, node)) rows.push([node.label, edge.name, edge.label]);
    }
  }
  return rows.sort(
    (left, right) =>
      compareText(left[0], right[0]) ||
      compareText(left[1], right[1]) ||
      compareText(left[2], right[2]),
  );
}

// ---------------------------------------------------------------------------------------------
// Ownership walk

/** A resolved edge: the referencing name and the target node. */
export interface NfDeclarationEdgeV1 {
  readonly name: string;
  readonly modulePath: string;
  readonly label: string;
}

export interface NfModuleProjectionV1 {
  /** Owner rows of the module, sorted by local name (client before server on a tie). */
  readonly owners: readonly NfDeclarationOwner[];
  /**
   * The server runs a statement of the module that declares nothing, so the module has a server
   * unit even when it owns no declaration there (a module imported for its load-time effect).
   */
  readonly serverStatements: boolean;
  readonly crossHostLinks: readonly CrossHostLinkRequirement[];
  readonly diagnostics: readonly NfDiagnostic[];
}

/**
 * Retained derivation of one graph. A successor passes it back as `previous`; nothing in it is
 * mutated afterwards, so several successors may derive from one state.
 */
export interface NfProjectionState {
  readonly graph: NfDeclarationGraph;
  readonly serverPartitionId: string;
  /** Out-edges into graph nodes, by node label. */
  readonly edges: ReadonlyMap<string, readonly NfDeclarationEdgeV1[]>;
  /** Server-owned nodes referencing each server-owned node (reverse reachability). */
  readonly serverParents: ReadonlyMap<string, readonly string[]>;
  readonly server: ReadonlySet<string>;
  readonly client: ReadonlySet<string>;
  /** Entry roots (exported or cross-host-referenced callable server roots) by label. */
  readonly entries: ReadonlyMap<string, NfServerEntry>;
  /** Importing module paths of client-owned references to each entry root. */
  readonly crossHostCallers: ReadonlyMap<string, ReadonlySet<string>>;
  readonly modules: ReadonlyMap<string, NfModuleProjectionV1>;
}

/** What changed against `previous` (everything, when there is none). */
export interface NfProjectionChanges {
  /** The reachability walk ran: no previous state, or nodes, root flags or edges changed. */
  readonly walked: boolean;
  /** Entry roots whose closure digest was computed, sorted by label. */
  readonly digested: readonly string[];
  /** Entry roots whose entry id differs, sorted by label; `before`/`after` absent when not an entry. */
  readonly entries: readonly {
    readonly label: string;
    readonly before?: string;
    readonly after?: string;
  }[];
  /** Module paths whose owner rows (local name, cell kind) differ per projection, sorted. */
  readonly ownership: { readonly client: readonly string[]; readonly server: readonly string[] };
  /** Importing module paths whose cross-host rows differ (entry ids included), sorted. */
  readonly crossHost: readonly string[];
}

export type NfProjectionResult =
  | {
      readonly ok: true;
      readonly projections: NfProjections;
      readonly state: NfProjectionState;
      readonly changes: NfProjectionChanges;
    }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function diagnostic(
  reason: NfQualificationReason,
  modulePath: string | undefined,
  localName: string | undefined,
  detail: Readonly<Record<string, unknown>>,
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

function envelopeDiagnostic(): NfDiagnostic {
  const reason = "project-envelope-mismatch" as const;
  return Object.freeze({
    code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}

const NODES_BY_NAME = new WeakMap<NfModuleGraphRowsV1, ReadonlyMap<string, NfDeclarationNodeV1>>();
const NODES_BY_LABEL = new WeakMap<NfModuleGraphRowsV1, ReadonlyMap<string, NfDeclarationNodeV1>>();

function nodesByName(rows: NfModuleGraphRowsV1): ReadonlyMap<string, NfDeclarationNodeV1> {
  let known = NODES_BY_NAME.get(rows);
  if (known === undefined) {
    const map = new Map<string, NfDeclarationNodeV1>();
    for (const node of rows.nodes) for (const name of node.names) map.set(name, node);
    NODES_BY_NAME.set(rows, (known = map));
  }
  return known;
}

function nodesByLabel(rows: NfModuleGraphRowsV1): ReadonlyMap<string, NfDeclarationNodeV1> {
  let known = NODES_BY_LABEL.get(rows);
  if (known === undefined)
    NODES_BY_LABEL.set(rows, (known = new Map(rows.nodes.map((node) => [node.label, node]))));
  return known;
}

function nodeAt(graph: NfDeclarationGraph, modulePath: string, label: string): NfDeclarationNodeV1 {
  const rows = graph.modules.get(modulePath);
  const node = rows === undefined ? undefined : nodesByLabel(rows).get(label);
  if (node === undefined) throw new Error(`declaration graph has no node ${label}`);
  return node;
}

function resolvedEdges(
  graph: NfDeclarationGraph,
  node: NfDeclarationNodeV1,
): readonly NfDeclarationEdgeV1[] {
  const edges: NfDeclarationEdgeV1[] = [];
  for (const { name, target } of node.references) {
    const rows = graph.modules.get(target.modulePath);
    const to = rows === undefined ? undefined : nodesByName(rows).get(target.localName);
    if (to !== undefined)
      edges.push(Object.freeze({ name, modulePath: to.modulePath, label: to.label }));
  }
  return Object.freeze(edges);
}

/** Module paths in canonical order. */
function sortedPaths(graph: NfDeclarationGraph): readonly string[] {
  return [...graph.modules.keys()].sort(compareText);
}

/** Whether `next` has the same nodes, root flags, names, cell kinds and references as `previous`. */
function sameStructure(previous: NfModuleGraphRowsV1, next: NfModuleGraphRowsV1): boolean {
  if (
    previous.nodes.length !== next.nodes.length ||
    previous.compiledServer !== next.compiledServer
  )
    return false;
  return previous.nodes.every((before, index) => {
    const after = next.nodes[index]!;
    return (
      before.label === after.label &&
      before.cellKind === after.cellKind &&
      before.serverRoot === after.serverRoot &&
      before.callableServerRoot === after.callableServerRoot &&
      before.exported === after.exported &&
      before.component === after.component &&
      before.loadTime === after.loadTime &&
      before.names.length === after.names.length &&
      before.names.every((name, at) => after.names[at] === name) &&
      before.references.length === after.references.length &&
      before.references.every((reference, at) => {
        const other = after.references[at]!;
        return (
          reference.name === other.name &&
          reference.target.modulePath === other.target.modulePath &&
          reference.target.localName === other.target.localName &&
          reference.callableServerTarget === other.callableServerTarget
        );
      })
    );
  });
}

/** Closure digest of entry root `label` over server-owned edges. */
function entryOf(
  graph: NfDeclarationGraph,
  edges: ReadonlyMap<string, readonly NfDeclarationEdgeV1[]>,
  server: ReadonlySet<string>,
  root: NfDeclarationNodeV1,
): NfServerEntry {
  const reached = new Map<string, NfDeclarationNodeV1>([[root.label, root]]);
  const pending = [root];
  while (pending.length > 0) {
    for (const edge of edges.get(pending.pop()!.label) ?? []) {
      // Compiled-server code is the ESM image's, not part of the entry.
      if (!reached.has(edge.label) && server.has(edge.label)) {
        const target = nodeAt(graph, edge.modulePath, edge.label);
        reached.set(edge.label, target);
        pending.push(target);
      }
    }
  }
  const closure = [...reached.values()]
    .map((member) => [member.label, member.nodeId] as const)
    .sort((left, right) => compareText(left[0], right[0]) || compareText(left[1], right[1]));
  const digest = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(JSON.stringify([root.label, closure])),
  );
  return Object.freeze({
    entryId: `server:${root.label}@${digest}`,
    modulePath: root.modulePath,
    localName: root.names[0]!,
  });
}

/** Owner rows, cross-host rows and refusals of one module. */
function moduleProjection(
  graph: NfDeclarationGraph,
  rows: NfModuleGraphRowsV1,
  state: Pick<NfProjectionState, "edges" | "server" | "client" | "entries" | "serverPartitionId">,
): NfModuleProjectionV1 {
  const owners: NfDeclarationOwner[] = [];
  const links = new Map<string, CrossHostLinkRequirement>();
  const diagnostics: NfDiagnostic[] = [];
  for (const node of rows.nodes) {
    for (const projection of ["client", "server"] as const) {
      if (!(projection === "client" ? state.client : state.server).has(node.label)) continue;
      for (const localName of node.names) {
        owners.push(
          Object.freeze({
            modulePath: node.modulePath,
            localName,
            nodeId: node.nodeId,
            cellKind: node.cellKind,
            projection,
          }),
        );
      }
    }
    if (!state.client.has(node.label)) continue;
    // A compiled callable server root is served by the ESM server image: still a transport link.
    for (const reference of node.references) {
      if (reference.callableServerTarget !== true || graph.modules.has(reference.target.modulePath))
        continue;
      const key = `${node.modulePath}#${reference.name}`;
      links.set(
        key,
        Object.freeze({
          localSlot: `cross-host:${key}`,
          importingModulePath: node.modulePath,
          localName: reference.name,
          serverPartitionId: state.serverPartitionId,
          serverModulePath: reference.target.modulePath,
          serverLocalName: reference.target.localName,
          entryId: `esm:${reference.target.modulePath}#${reference.target.localName}`,
        }),
      );
    }
    for (const edge of state.edges.get(node.label) ?? []) {
      const compiledRoot =
        graph.modules.get(edge.modulePath)!.compiledServer === true &&
        nodeAt(graph, edge.modulePath, edge.label).serverRoot;
      if (!state.server.has(edge.label) && !compiledRoot) continue;
      const target = nodeAt(graph, edge.modulePath, edge.label);
      if (target.callableServerRoot) {
        const key = `${node.modulePath}#${edge.name}`;
        links.set(
          key,
          Object.freeze({
            localSlot: `cross-host:${key}`,
            importingModulePath: node.modulePath,
            localName: edge.name,
            serverPartitionId: state.serverPartitionId,
            serverModulePath: target.modulePath,
            serverLocalName: target.names[0]!,
            entryId: compiledRoot
              ? `esm:${target.modulePath}#${target.names[0]!}`
              : state.entries.get(target.label)!.entryId,
          }),
        );
        continue;
      }
      if (target.serverRoot) {
        diagnostics.push(
          diagnostic("unsupported-projection", target.modulePath, edge.name, {
            projection: "client",
            tier: "server",
            binding: edge.name,
          }),
        );
      }
    }
  }
  owners.sort((left, right) => compareText(left.localName, right.localName));
  return Object.freeze({
    owners: Object.freeze(owners),
    serverStatements: rows.nodes.some(
      (node) => node.names.length === 0 && state.server.has(node.label),
    ),
    crossHostLinks: Object.freeze([...links.values()]),
    diagnostics: Object.freeze(diagnostics),
  });
}

/**
 * Labels of the statements outside the server set and compiled modules that the server must run:
 * statements that declare nothing whose reach holds a server-owned node or a binding the ESM image
 * runs (a node of a compiled module, or a declaration outside the graph), variables whose
 * initializer runs code at load (`loadTime`) whose reach holds a server-owned node, and every
 * statement that declares nothing of a module whose declarations are all server-owned, which no
 * client unit would run. A variable reading an ESM binding (`const n = esmHelper()`) stays
 * client-owned: the image may never load that binding's module. The reach
 * follows edges but never enters a callable server root: from client code that is a transport
 * call, which shares no state. A binding the ESM image runs counts whatever it reaches, as the
 * server unit's direct test (`nfServerRunsStatement`) counts any external binding.
 */
function serverStatementJoins(
  graph: NfDeclarationGraph,
  edges: ReadonlyMap<string, readonly NfDeclarationEdgeV1[]>,
  nodes: readonly NfDeclarationNodeV1[],
  server: ReadonlySet<string>,
  compiledModule: (modulePath: string) => boolean,
): readonly string[] {
  const joined: string[] = [];
  // A reference to a declaration the ESM image runs: outside the graph, or in a compiled module.
  const reachesImage = (node: NfDeclarationNodeV1): boolean =>
    node.references.some((reference) => {
      if (reference.callableServerTarget === true) return false;
      const rows = graph.modules.get(reference.target.modulePath);
      if (rows === undefined) return true;
      if (rows.compiledServer !== true) return false;
      const target = nodesByName(rows).get(reference.target.localName);
      return target !== undefined && !target.callableServerRoot;
    });
  for (const statement of nodes) {
    if (
      (statement.names.length > 0 && statement.loadTime !== true) ||
      server.has(statement.label) ||
      compiledModule(statement.modulePath)
    )
      continue;
    if (statement.names.length === 0) {
      const declarations = graph.modules
        .get(statement.modulePath)!
        .nodes.filter((node) => node.names.length > 0);
      if (declarations.length > 0 && declarations.every((node) => server.has(node.label))) {
        joined.push(statement.label);
        continue;
      }
    }
    const seen = new Set<string>([statement.label]);
    const pending = [statement];
    let reaches = false;
    while (pending.length > 0 && !reaches) {
      const node = pending.pop()!;
      if (statement.names.length === 0 && reachesImage(node)) {
        reaches = true;
        break;
      }
      for (const edge of edges.get(node.label) ?? []) {
        if (seen.has(edge.label) || compiledModule(edge.modulePath)) continue;
        seen.add(edge.label);
        const target = nodeAt(graph, edge.modulePath, edge.label);
        if (target.callableServerRoot) continue;
        if (server.has(edge.label)) {
          reaches = true;
          break;
        }
        pending.push(target);
      }
    }
    if (reaches) joined.push(statement.label);
  }
  return joined;
}

/** The full reachability walk and every entry digest. */
function walk(
  graph: NfDeclarationGraph,
  serverPartitionId: string,
): Omit<NfProjectionState, "modules"> & {
  readonly modules: Map<string, NfModuleProjectionV1>;
} {
  const paths = sortedPaths(graph);
  const nodes: NfDeclarationNodeV1[] = [];
  for (const path of paths) nodes.push(...graph.modules.get(path)!.nodes);
  const edges = new Map<string, readonly NfDeclarationEdgeV1[]>();
  for (const node of nodes) edges.set(node.label, resolvedEdges(graph, node));

  // Interpreted server ownership: reachable from the interpreted server roots, never entering a
  // compiled-server module (the ESM image runs that code; the server program binds it externally).
  const compiledModule = (modulePath: string) =>
    graph.modules.get(modulePath)!.compiledServer === true;
  const server = new Set<string>(
    nodes
      .filter((node) => node.serverRoot && !compiledModule(node.modulePath))
      .map((node) => node.label),
  );
  const pending = [...server];
  const reachServer = () => {
    while (pending.length > 0) {
      for (const { label, modulePath } of edges.get(pending.pop()!) ?? []) {
        if (!server.has(label) && !compiledModule(modulePath)) {
          server.add(label);
          pending.push(label);
        }
      }
    }
  };
  reachServer();
  // Each join can make another statement's reach server-owned; the set only grows. A joined
  // statement runs on both hosts: it stays a client seed.
  const joinedStatements = new Set<string>();
  for (;;) {
    const joined = serverStatementJoins(graph, edges, nodes, server, compiledModule);
    if (joined.length === 0) break;
    for (const label of joined) {
      joinedStatements.add(label);
      server.add(label);
      pending.push(label);
    }
    reachServer();
  }
  // Code the ESM server image runs: the compiled modules' server roots, the compiled-module code
  // interpreted server code calls (an external binding into the image), and everything those
  // reach. None of it is a client seed, so server-only code never ships to the browser; client
  // code that reaches a node of it still owns a client cell. A node the interpreted program also
  // owns stays server-owned (publication refuses an ESM import of its module, `ownership-overlap`).
  const compiled = new Set<string>(
    nodes
      .filter((node) => node.serverRoot && compiledModule(node.modulePath))
      .map((node) => node.label),
  );
  for (const label of server) {
    for (const edge of edges.get(label) ?? [])
      if (compiledModule(edge.modulePath)) compiled.add(edge.label);
  }
  const compiledPending = [...compiled];
  while (compiledPending.length > 0) {
    for (const { label } of edges.get(compiledPending.pop()!) ?? []) {
      if (!compiled.has(label)) {
        compiled.add(label);
        compiledPending.push(label);
      }
    }
  }
  const serverParents = new Map<string, string[]>();
  for (const label of server) {
    for (const edge of edges.get(label) ?? []) {
      if (compiledModule(edge.modulePath)) continue;
      // By construction: whatever server-owned code references is reachable.
      if (!server.has(edge.label))
        throw new Error("server-owned declaration references client-owned code");
      const parents = serverParents.get(edge.label);
      if (parents === undefined) serverParents.set(edge.label, [label]);
      else parents.push(label);
    }
  }

  // A helper reached on both hosts has one canonical body and two host cells.
  // Callable server roots remain transport entries, never browser bodies.
  const byLabel = new Map(nodes.map((node) => [node.label, node]));
  // Compiled code reaching a component (`typeof App`) leaves it a client seed: the component is the
  // browser's code, and the ESM image compiles its own copy. A statement that declares nothing
  // runs on the client too, unless it is a server root, and so does a joined declaration.
  const client = new Set(
    nodes
      .filter((node) =>
        node.names.length === 0
          ? !node.serverRoot
          : (!server.has(node.label) || joinedStatements.has(node.label)) &&
            (node.component === true || !compiled.has(node.label)),
      )
      .map((node) => node.label),
  );
  const clientPending = [...client];
  while (clientPending.length > 0) {
    for (const { label } of edges.get(clientPending.pop()!) ?? []) {
      if (byLabel.get(label)!.serverRoot || client.has(label)) continue;
      client.add(label);
      clientPending.push(label);
    }
  }

  const entries = new Set(
    nodes
      .filter((node) => node.callableServerRoot && node.exported && server.has(node.label))
      .map((node) => node.label),
  );
  const crossHostCallers = new Map<string, Set<string>>();
  for (const label of client) {
    for (const edge of edges.get(label) ?? []) {
      if (!server.has(edge.label) || !byLabel.get(edge.label)!.callableServerRoot) continue;
      entries.add(edge.label);
      const callers = crossHostCallers.get(edge.label);
      const importing = byLabel.get(label)!.modulePath;
      if (callers === undefined) crossHostCallers.set(edge.label, new Set([importing]));
      else callers.add(importing);
    }
  }
  const entryRows = new Map<string, NfServerEntry>();
  for (const label of [...entries].sort(compareText))
    entryRows.set(label, entryOf(graph, edges, server, byLabel.get(label)!));
  const derived = {
    graph,
    serverPartitionId,
    edges,
    serverParents,
    server,
    client,
    entries: entryRows,
    crossHostCallers,
  };
  const modules = new Map<string, NfModuleProjectionV1>();
  for (const path of paths)
    modules.set(path, moduleProjection(graph, graph.modules.get(path)!, derived));
  return { ...derived, modules };
}

/**
 * Successor derivation when every changed module keeps its nodes, root flags and references:
 * ownership is unchanged and only entry roots that reach a node whose content id changed are
 * digested again (reverse reachability over server-owned edges).
 */
function successor(
  graph: NfDeclarationGraph,
  previous: NfProjectionState,
  changed: readonly string[],
): { readonly state: NfProjectionState; readonly digested: readonly string[] } {
  const roots = new Set<string>();
  const seen = new Set<string>();
  for (const path of changed) {
    const before = nodesByLabel(previous.graph.modules.get(path)!);
    for (const node of graph.modules.get(path)!.nodes) {
      if (
        before.get(node.label)!.nodeId === node.nodeId ||
        !previous.server.has(node.label) ||
        seen.has(node.label)
      )
        continue;
      const pending = [node.label];
      seen.add(node.label);
      while (pending.length > 0) {
        const label = pending.pop()!;
        if (previous.entries.has(label)) roots.add(label);
        for (const parent of previous.serverParents.get(label) ?? []) {
          if (!seen.has(parent)) {
            seen.add(parent);
            pending.push(parent);
          }
        }
      }
    }
  }
  const digested = [...roots].sort(compareText);
  const entries = new Map(previous.entries);
  const refreshed = new Set(changed);
  for (const label of digested) {
    const entry = entryOf(
      graph,
      previous.edges,
      previous.server,
      nodeAt(graph, previous.entries.get(label)!.modulePath, label),
    );
    if (entry.entryId === entries.get(label)!.entryId) continue;
    entries.set(label, entry);
    for (const path of previous.crossHostCallers.get(label) ?? []) refreshed.add(path);
  }
  const modules = new Map(previous.modules);
  const state: NfProjectionState = { ...previous, graph, entries, modules };
  for (const path of refreshed)
    modules.set(path, moduleProjection(graph, graph.modules.get(path)!, state));
  return { state, digested };
}

function changesOf(
  previous: NfProjectionState | undefined,
  state: NfProjectionState,
  walked: boolean,
  digested: readonly string[],
): NfProjectionChanges {
  const entries: { label: string; before?: string; after?: string }[] = [];
  for (const label of new Set([...(previous?.entries.keys() ?? []), ...state.entries.keys()])) {
    const before = previous?.entries.get(label)?.entryId;
    const after = state.entries.get(label)?.entryId;
    if (before !== after) {
      entries.push({
        label,
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
      });
    }
  }
  const membership = (
    module: NfModuleProjectionV1 | undefined,
    projection: "client" | "server",
  ): string =>
    JSON.stringify([
      projection === "server" && module?.serverStatements === true,
      (module?.owners ?? [])
        .filter((row) => row.projection === projection)
        .map((row) => [row.localName, row.cellKind]),
    ]);
  const ownership = { client: [] as string[], server: [] as string[] };
  const crossHost: string[] = [];
  for (const path of new Set([...(previous?.modules.keys() ?? []), ...state.modules.keys()])) {
    const before = previous?.modules.get(path);
    const after = state.modules.get(path);
    if (before === after) continue;
    for (const projection of ["client", "server"] as const) {
      if (membership(before, projection) !== membership(after, projection))
        ownership[projection].push(path);
    }
    if (
      JSON.stringify(before?.crossHostLinks ?? []) !== JSON.stringify(after?.crossHostLinks ?? [])
    )
      crossHost.push(path);
  }
  return Object.freeze({
    walked,
    digested: Object.freeze([...digested]),
    entries: Object.freeze(entries.sort((left, right) => compareText(left.label, right.label))),
    ownership: Object.freeze({
      client: Object.freeze(ownership.client.sort(compareText)),
      server: Object.freeze(ownership.server.sort(compareText)),
    }),
    crossHost: Object.freeze(crossHost.sort(compareText)),
  });
}

/**
 * Ownership, server entries and cross-host rows over `graph`. With `previous` (the state of a
 * predecessor graph under the same partition id), modules whose rows object is unchanged are not
 * compared. When every changed module keeps its nodes, root flags and references, no walk runs
 * and only entry roots reaching a node whose content id changed are digested again; otherwise the
 * whole walk runs over the in-memory graph. Either way the result equals the cold derivation of
 * `graph`.
 */
export function deriveNfProjections(
  graph: NfDeclarationGraph,
  input: { readonly serverPartitionId: string; readonly previous?: NfProjectionState },
): NfProjectionResult {
  const previous =
    input.previous?.serverPartitionId === input.serverPartitionId ? input.previous : undefined;
  let state: NfProjectionState;
  let walked = true;
  let digested: readonly string[];
  const changed = previous === undefined ? undefined : changedModules(previous.graph, graph);
  if (previous !== undefined && changed !== undefined) {
    ({ state, digested } = successor(graph, previous, changed));
    walked = false;
  } else {
    state = walk(graph, input.serverPartitionId);
    digested = [...state.entries.keys()];
  }

  const diagnostics: NfDiagnostic[] = [];
  for (const module of state.modules.values()) diagnostics.push(...module.diagnostics);
  if (diagnostics.length > 0) {
    return {
      ok: false,
      diagnostics: Object.freeze(
        diagnostics.sort(
          (left, right) =>
            compareText(left.modulePath ?? "", right.modulePath ?? "") ||
            compareText(left.localName ?? "", right.localName ?? "") ||
            compareText(left.reason, right.reason) ||
            compareText(JSON.stringify(left.repair.params), JSON.stringify(right.repair.params)),
        ),
      ),
    };
  }

  return {
    ok: true,
    projections: nfProjectionsOf(state),
    state,
    changes: changesOf(previous, state, walked, [...digested].sort(compareText)),
  };
}

const projectionsByState = new WeakMap<NfProjectionState, NfProjections>();

/** One module's owner rows, as issuer qualification checks the module's ownership against them. */
export type NfModuleProjectionRows = Pick<NfModuleProjectionV1, "owners">;

/** Each derived projections' per-module rows: its state's, unchanged modules' kept by reference. */
const modulesByProjections = new WeakMap<
  NfProjections,
  ReadonlyMap<string, NfModuleProjectionRows>
>();

/**
 * `projections`' owner rows by module path: a derivation's state's module rows, or for projections
 * not derived here their owners grouped by module.
 */
export function nfProjectionModules(
  projections: NfProjections,
): ReadonlyMap<string, NfModuleProjectionRows> {
  const known = modulesByProjections.get(projections);
  if (known !== undefined) return known;
  const grouped = new Map<string, NfDeclarationOwner[]>();
  for (const owner of projections.owners) {
    const rows = grouped.get(owner.modulePath);
    if (rows === undefined) grouped.set(owner.modulePath, [owner]);
    else rows.push(owner);
  }
  return new Map([...grouped].map(([path, owners]) => [path, { owners }]));
}

/**
 * The projections of a successful derivation's state (`deriveNfProjections(...).state`), as
 * issuer qualification checks ownership against them. Computed once per state.
 */
export function nfProjectionsOf(state: NfProjectionState): NfProjections {
  const known = projectionsByState.get(state);
  if (known !== undefined) return known;
  const owners: NfDeclarationOwner[] = [];
  const crossHostLinks: CrossHostLinkRequirement[] = [];
  for (const path of sortedPaths(state.graph)) {
    const module = state.modules.get(path)!;
    owners.push(...module.owners);
    crossHostLinks.push(...module.crossHostLinks);
  }
  const serverEntries = [...state.entries.values()].sort((left, right) =>
    compareText(left.entryId, right.entryId),
  );
  const projections: NfProjections = Object.freeze({
    owners: Object.freeze(owners),
    serverEntries: Object.freeze(serverEntries),
    crossHostLinks: Object.freeze(
      crossHostLinks.sort((left, right) => compareText(left.localSlot, right.localSlot)),
    ),
  });
  projectionsByState.set(state, projections);
  modulesByProjections.set(projections, state.modules);
  return projections;
}

/**
 * Modules whose rows object differs from `previous`, when each keeps its structure; undefined
 * when membership or any changed module's nodes, root flags or references changed (walk).
 */
function changedModules(
  previous: NfDeclarationGraph,
  next: NfDeclarationGraph,
): readonly string[] | undefined {
  if (previous.modules.size !== next.modules.size) return undefined;
  const changed: string[] = [];
  for (const [path, rows] of next.modules) {
    const before = previous.modules.get(path);
    if (before === undefined) return undefined;
    if (before === rows) continue;
    if (!sameStructure(before, rows)) return undefined;
    changed.push(path);
  }
  return changed;
}

export function deriveNfProjectionsCold(input: NfProjectionInput): NfProjectionColdResult {
  const graph = nfDeclarationGraphCold(input);
  if (!graph.ok) return graph;
  const derived = deriveNfProjections(graph.graph, {
    serverPartitionId: input.serverPartitionId,
  });
  return derived.ok ? { ok: true, projections: derived.projections } : derived;
}
