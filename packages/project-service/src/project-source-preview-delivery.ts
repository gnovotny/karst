/**
 * Client preview from the actual standard authoring preparation.
 *
 * The successor form prepares nothing: the saved and candidate NF records are the
 * ones their own preparations retained on their client owners (`applicationClientOfFactsV1`),
 * each prepared once, cold, with its compiler-issued transport, so their unit and record ids are
 * the ones a release publishes and an unchanged module keeps its unit. A candidate's client
 * publishes only while the host runs its own server: the saved one, when the candidate leaves the
 * server record, the collection generation (or, with no record, every server module), the identity
 * table and every statement no unit owns as saved, else its own server, applied provisionally first
 * (`project-source-preview-server.ts`).
 */
import {
  clientEntryCarrierOfFactsV1,
  filePageInventoryOfFactsV1,
  installedLibraryIdOfFactsV1,
  libraryLinkOfFactsV1,
  nativeRouterTableOfFactsV1,
  normalizedSourceFileForDerivedV1,
  applicationClientOfFactsV1,
  type PreparedRevisionHandoffV1,
} from "@karst/authoring/project-session";
import { installedLibraryOf } from "@karst/client-compiler/session-compile";
import {
  authenticatedAuthoredSourceTextOf,
  peelOccurrenceV1,
  type NormProject,
} from "@karst/nf-transform";
import { isNfDeclarationStatement, type PreparedNfRecord } from "@karst/nf-interpreter";
import { serverModuleOutputPathOf } from "@karst/app-host/publication";
import { NO_PREVIEW_SHAPE } from "@karst/app-host/project-service-child-channels";
import { moduleStatements, nodeAtPath, resolveSpecifier, type NormNode } from "@karst/nf-core";
import {
  Call,
  ComponentDecl,
  ExprStmt,
  ImportDecl,
  MethodProp,
  NamespaceImportDecl,
  ObjectLit,
  Prop,
  StrLit,
} from "@karst/nf-core/nodes";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  issuedRecordOfPreparedV1,
  issuedRosterOfV1,
  type InterpretedTransitionV1,
} from "./interpreted-successor-issuer.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import {
  createProjectSourcePreviewServerSessionsV1,
  provisionalServerMaterialOfV1,
  type PreviewServerHeldReasonV1,
  type ProjectSourcePreviewOutcomeV1,
  type ProjectSourcePreviewServerPortV1,
} from "./project-source-preview-server.js";
import {
  decodeUiArtifactV1,
  ecosystemLibraryIdsFromBytes,
  libraryBindingFromBytes,
  nativeStaticLeafRoutesV1,
  type AuthoredSiteRosterRow,
  type NativeServerIdentitiesV1,
} from "@karst/atlas";
import { clientLibrariesOfLinkV1 } from "./program-client-library-material.js";
import { type PreviewCarriedV1 } from "@karst/browser-shell/preview-protocol";
import {
  PREVIEW_FOCUS_COMPONENT_MAX,
  PREVIEW_FOCUS_PROPS_MAX_BYTES,
  PREVIEW_FOCUS_ROUTES_MAX,
  PREVIEW_FOCUS_SITES_MAX,
  PREVIEW_PROPS_FUNCTION_V1,
  previewFocusAddressV1,
  type PreviewFocusV1,
  type PreviewPropsV1,
} from "@karst/browser-shell/preview-focus";
import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";
import { SourceTypeProjectV1 } from "@karst/authoring/source-type-lookup";
import {
  clientRootNativeRowsV1,
  unselectedFinalStyleArtifactV1,
  type BoundProjectPublication,
} from "./publication-store.js";
import type { ProjectSourceTargetAdapterV1 } from "./project-source-target.js";
import type {
  ApplicationPreviewLibrariesV1,
  ApplicationPreviewStyleV1,
  ServedReleaseV1,
} from "./served-release.js";
import type {
  SourceTargetPreviewDeliveryV1,
  SourceTargetPreviewUnshapedV1,
} from "./source-target-previews.js";
import {
  partialComponentRevealV1,
  partialComponentSiteV1,
  partialComponentDestinationPathV1,
  verifyPartialComponentManifestV1,
  type PartialComponentManifestV1,
} from "./partial-component-projector.js";

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A candidate this delivery does not preview stays on the saved page; harnesses count why. */
const held = (
  reason:
    | "configuration"
    | "assets"
    | "entry-carrier"
    | "client-record"
    | "library-link"
    | "projection-unit"
    | "profile"
    | "native-statements"
    | "record-routes"
    | "identity-table"
    | "server-identities"
    | "server-pending"
    | "style-assets"
    | PreviewServerHeldReasonV1,
): "held" => {
  workCount(`project-service.preview.held.${reason}`);
  return "held";
};

type ServerArtifact = PreparedRevisionHandoffV1["facts"]["ownerOutputs"]["server"]["artifact"];

/** The page routes and server identity table a client-owned root's release carries (`publication-store`). */
function nativeCarriedOf(server: ServerArtifact) {
  const rows = clientRootNativeRowsV1(server);
  if (rows === undefined) return undefined;
  return {
    recordRoutes: rows.recordRoutes ?? [],
    listRoutes: rows.listRoutes ?? [],
    identities: rows.serverIdentities,
  };
}

/**
 * Whether the candidate's server is not the saved one: its record (interpreted code, HTTP entries,
 * package imports) or collection generation (the schema module) moved. A generation move alone is
 * none when neither side runs authored server code (`codeFreeServerOf`) and both run the same
 * emitter and packages: nothing on the server reads a collection, so its renames and row rules have
 * no reader, and a page calling anything new holds `server-identities`.
 */
const serverMovedOf = (saved: ServerArtifact, next: ServerArtifact): boolean => {
  if (saved.serverRecordId !== next.serverRecordId) return true;
  if (saved.serverCollectionFacts?.generation === next.serverCollectionFacts?.generation)
    return false;
  const before = codeFreeServerOf(saved);
  return before === undefined || !equal(before, codeFreeServerOf(next));
};

/**
 * The emitter and packages of a server running no authored code (no interpreted record, authored
 * ES module, HTTP entry or module route; only generated `__karst/` modules), else undefined.
 */
const codeFreeServerOf = (server: ServerArtifact) =>
  server.serverRecordId !== undefined ||
  Object.keys(server.serverModules ?? {}).some((path) => !path.startsWith("__karst/")) ||
  (server.httpEntries?.entries.length ?? 0) > 0 ||
  server.routes.some((route) => route.handler.kind === "module")
    ? undefined
    : [server.emitterAbi, server.serverPackages ?? [], server.serverPackageIdentity ?? null];

/**
 * What a table asks of the server, and its route rows when `routes`. Route rows are read only when
 * an action is accepted (single-flight's active view).
 */
const callsOf = (table: NativeServerIdentitiesV1 | undefined, routes: boolean): string =>
  table === undefined
    ? NO_CALLS
    : JSON.stringify([
        table.callables,
        table.actions,
        table.queries,
        table.optimisticMappings,
        routes ? table.routes : [],
      ]);
const NO_CALLS = JSON.stringify([[], [], [], [], []]);

/**
 * What the candidate's native data changes on the page, carried beside its successor: its record
 * and list routes (both, possibly empty) when either differs from the saved release's, and its
 * server identity table (the table its release would carry) when it differs from the saved one
 * in what it asks of the server (`callsOf`), so the page sends the candidate's reference ids.
 * A table differing only in route rows (an added page, a second read) stays saved: without an
 * action nothing reads them, and under the saved server an action from a route the saved table
 * lacks goes as a direct call (no flight data; Router reads again). Beside an action and the candidate's own server, the
 * rows count, so the page's routes match the server's. A table adding the project's first action or
 * optimistic mapping is carried too: the page answers those actions directly, without the
 * single-flight setup the saved page did not install (`installGeneratedSingleFlight`). A hold
 * reason when the page could not run the candidate that way: the saved root is a UI projection,
 * whose page installs no table (`identity-table`) and publishes its routes from its own documents
 * (`record-routes`).
 */
export function previewCarriedOf(
  saved: ServerArtifact,
  next: ServerArtifact,
): PreviewCarriedV1 | "record-routes" | "identity-table" {
  const savedBytes = saved.nativeSolidDataOperations;
  const nextBytes = next.nativeSolidDataOperations;
  if (
    savedBytes === nextBytes ||
    (savedBytes !== undefined &&
      nextBytes !== undefined &&
      Buffer.from(savedBytes.buffer, savedBytes.byteOffset, savedBytes.byteLength).equals(
        nextBytes,
      ))
  )
    return {};
  const before = nativeCarriedOf(saved);
  const after = nativeCarriedOf(next);
  const routesMoved = !equal(
    [before?.recordRoutes ?? [], before?.listRoutes ?? []],
    [after?.recordRoutes ?? [], after?.listRoutes ?? []],
  );
  // A candidate without native data calls nothing the saved table lacks. Under the saved server
  // (an equal record, or no server code on either side) route rows are not compared.
  const routeRows = (after?.identities.actions.length ?? 0) > 0 && serverMovedOf(saved, next);
  const tableMoved =
    after !== undefined &&
    callsOf(before?.identities, routeRows) !== callsOf(after.identities, routeRows);
  if (!routesMoved && !tableMoved) return {};
  if (
    saved.uiArtifact !== undefined &&
    decodeUiArtifactV1(saved.uiArtifact).plan.entry.client === null
  )
    return tableMoved ? "identity-table" : "record-routes";
  const routes = routesMoved
    ? { recordRoutes: after?.recordRoutes ?? [], listRoutes: after?.listRoutes ?? [] }
    : {};
  if (!tableMoved) return routes;
  return { ...routes, serverIdentities: after.identities };
}

/**
 * The candidate's stylesheet when its final style artifact differs from the one `served` (the saved
 * release pages run) publishes: its CSS, carried beside the successor; a candidate that selects no
 * CSS compares the empty artifact its release would carry. `style-assets` when that CSS names an
 * emitted asset: its `url()`s name routes keyed by the candidate's own compile input
 * (`/__karst/style/<compile input>/...`), which no served release answers. Undefined, carrying
 * nothing, when no release serves the basis: the publish refuses then.
 */
export function previewStyleOf(
  style: PreparedRevisionHandoffV1["style"],
  served: BoundProjectPublication | undefined,
): ApplicationPreviewStyleV1 | "style-assets" | undefined {
  if (served === undefined) return undefined;
  const artifact = style?.material.artifact ?? unselectedFinalStyleArtifactV1();
  if (artifact.artifactId === served.receipt.stylesheetGraph.artifactId) return undefined;
  if (artifact.emittedAssets.assets.length > 0) return "style-assets";
  return Object.freeze({ cssContentId: artifact.cssContentId, bytes: artifact.css.bytes });
}

/**
 * Whether a preview may carry the candidate's library link `next` to a page that runs the saved
 * link `saved` (none: the page links no library): the page loads it in place beside the saved one
 * only when it names the saved link's partition and serves every saved specifier under the same
 * id, so the saved bindings keep their module instances. Either link may name no extension (a link
 * importing no added package names none): the extension's modules import the partition's by their
 * URLs, so the page's tracker (`libraryReloadRequired`) loads the first in place, as it would the
 * save's. Two different extensions need a reload. A link without its closure cannot be served.
 */
export function previewLinkCarriedV1(
  saved: { readonly bytes: Uint8Array } | undefined,
  next: { readonly module: { readonly bytes: Uint8Array }; readonly closure?: unknown } | undefined,
): boolean {
  if (next?.closure === undefined) return false;
  const binding = libraryBindingFromBytes(next.module.bytes);
  if (binding === undefined) return false;
  if (saved === undefined) return true;
  const bound = libraryBindingFromBytes(saved.bytes);
  if (bound?.partition !== binding.partition) return false;
  if (
    bound.extension !== undefined &&
    binding.extension !== undefined &&
    bound.extension !== binding.extension
  )
    return false;
  const ids = ecosystemLibraryIdsFromBytes(next.module.bytes);
  return Object.entries(ecosystemLibraryIdsFromBytes(saved.bytes)).every(
    ([specifier, id]) => ids[specifier] === id,
  );
}

/** The refs and bytes a page loads a library link by, from the link and its closure. */
function previewLibrariesOf<M extends { url: string; hash: string; bytes: Uint8Array }>(
  link: M,
  closure: readonly M[],
): ApplicationPreviewLibrariesV1 {
  const { refs, modules } = clientLibrariesOfLinkV1(link, closure);
  return Object.freeze({
    refs,
    modules: new Map(modules.map((module) => [module.url, module.bytes] as const)),
  });
}

/** The client record's own execution authority: its profile, external targets and partition edges. */
const clientRecordOf = ({ record }: PreparedNfRecord) => ({
  profile: record.profile,
  externalTargets: record.externalTargets,
  partitionDependencyEdges: record.partitionDependencyEdges,
});

/**
 * The server record the candidate's own preparation retained beside `facts`' server artifact
 * (`ownerOutputs.nf.prepared`, alive as long as the handoff): null for a server with no
 * interpreted record, undefined when the facts do not carry the record their artifact names.
 */
function serverRecordOf(
  facts: PreparedRevisionHandoffV1["facts"],
): PreparedNfRecord | null | undefined {
  const id = facts.ownerOutputs.server.artifact.serverRecordId;
  if (id === undefined) return null;
  const prepared = facts.ownerOutputs.nf?.prepared;
  return prepared?.id === id ? prepared : undefined;
}

const DIRECTIVES = new Set([
  "use interpreter",
  "use esm",
  "use strict",
  "use strict-profile",
  "use relaxed",
  "use client",
  "use server",
]);

/**
 * The statements of `project` no unit of its side owns, by file: the server code the host runs
 * outside the server record (ESM modules, untracked top-level code). A module the server runs as
 * ESM (`serverModules`) runs every statement there, a client unit's included. Non-exported
 * imports, directive prologues, collection declarations and assembly records are left out: the
 * units' import rows, an ESM module's `imports` and the collection generation cover them, and the
 * rest evaluates nothing. A file with none emits no row.
 */
function pinnedStatementsOf(
  project: NormProject,
  client: PreparedNfRecord,
  server: PreparedNfRecord | null,
  serverModules: ServerArtifact["serverModules"],
) {
  return project.files.flatMap((file) => {
    const serverBody = server?.units.get(file.path)?.unit.body;
    const clientBody = client.units.get(file.path)?.unit.body;
    const esm =
      serverBody === undefined &&
      (clientBody === undefined ||
        serverModules?.[serverModuleOutputPathOf(file.path)] !== undefined);
    const owned = new Set(esm ? [] : [...(clientBody ?? []), ...(serverBody ?? [])]);
    const children = moduleStatements(file.nf).flatMap((node, index) => {
      if (owned.has(index)) return [];
      if (ImportDecl.is(node) || NamespaceImportDecl.is(node)) {
        // A re-export binds the module's exports.
        if (node.exported !== true) return [];
      } else if (!isNfDeclarationStatement(node)) return [];
      if (ExprStmt.is(node)) {
        const value = ExprStmt.expression(node);
        if (StrLit.is(value) && DIRECTIVES.has(StrLit.value(value))) return [];
      }
      return [{ id: node.id }];
    });
    if (children.length === 0) return [];
    return esm
      ? [{ path: file.path, imports: file.imports, children }]
      : [{ path: file.path, children }];
  });
}

/** A file route's manifest path as the address it serves, groups removed; undefined with a parameter. */
function staticAddressOf(routePath: string): string | undefined {
  const segments = routePath
    .split("/")
    .filter((segment) => segment !== "" && !/^\(.*\)$/u.test(segment));
  if (segments.some((segment) => segment.startsWith(":") || segment.startsWith("*")))
    return undefined;
  return `/${segments.join("/")}`;
}

type CompleteFacts = PreparedRevisionHandoffV1["facts"];

/**
 * The candidate's static pages: `pages`, a module that is one page, by its one address; `routes`, a
 * module whose table rows have several addresses, by those addresses in table order; `silent`,
 * modules that get no focus. Every address passes `previewFocusAddressV1`.
 */
interface StaticPagesV1 {
  readonly pages: ReadonlyMap<string, string>;
  readonly routes: ReadonlyMap<string, readonly string[]>;
  readonly silent: ReadonlySet<string>;
  /**
   * Every module a route renders: each page and layout file, or each module declaring a table
   * row's component, those with no static address included.
   */
  readonly routeFiles: ReadonlySet<string>;
}

/** The option keys by which a Router serves its rows at other addresses than their paths. */
const ADDRESS_OPTIONS: ReadonlySet<string> = new Set(["base", "transformUrl", "history"]);

/**
 * Whether the `createRouter` call at `call` of `module` serves its rows at their own paths: its
 * options are an object literal with no `base`, `transformUrl` or `history` key, no spread and no
 * computed key.
 */
function rowsAtTheirPathsV1(module: NormNode | undefined, call: readonly number[]): boolean {
  const node = module === undefined ? undefined : nodeAtPath(module, call);
  if (module === undefined || node === undefined || !Call.is(node) || Call.argCount(node) === 0)
    return false;
  const options = nodeAtPath(module, peelOccurrenceV1(module, [...call, Call.argSlot(node, 0)]));
  return (
    options !== undefined &&
    ObjectLit.is(options) &&
    ObjectLit.properties(options).every((property: NormNode) =>
      Prop.is(property)
        ? !ADDRESS_OPTIONS.has(Prop.key(property))
        : MethodProp.is(property) && !ADDRESS_OPTIONS.has(MethodProp.key(property)),
    )
  );
}

/**
 * A Router table's pages by the module declaring each row's component: of its leaf rows with a
 * static full path (`nativeStaticLeafRoutesV1`: parents' paths joined, an index child and a
 * pathless leaf at their parent's, a layout at none) that render a project declaration and that
 * the browser keeps as written, those whose component is declared outside the module holding the
 * row. A module with one address is a page; one with several gives them as its `routes`. A module
 * holding a row that declares a row's component (a page or layout in the table's own module) is
 * silent: its components are not the table's pages, and the table module renders on every page.
 * None when the Router serves its rows elsewhere (`rowsAtTheirPathsV1`).
 */
export function routeTablePagesV1(
  table: NonNullable<ReturnType<typeof nativeRouterTableOfFactsV1>>,
  moduleAt: (path: string) => NormNode | undefined,
): StaticPagesV1 | undefined {
  if (!rowsAtTheirPathsV1(moduleAt(table.call.path), table.call.occurrence)) return undefined;
  const moduleOf = (slot: string) => slot.slice(0, slot.lastIndexOf("#"));
  const silent = new Set<string>();
  const routeFiles = new Set<string>();
  for (const level of table.levels.values()) {
    if (level.component.kind !== "declaration") continue;
    routeFiles.add(moduleOf(level.component.slot));
    if (level.source !== undefined && moduleOf(level.component.slot) === level.source)
      silent.add(level.source);
  }
  const addresses = new Map<string, string[]>();
  for (const { routeId, fullPath } of nativeStaticLeafRoutesV1(table.router)) {
    const level = table.levels.get(routeId);
    if (level?.component.kind !== "declaration" || !previewFocusAddressV1(fullPath)) continue;
    const module = moduleOf(level.component.slot);
    if (module === level.source || silent.has(module)) continue;
    const rows = addresses.get(module) ?? [];
    if (!rows.includes(fullPath)) rows.push(fullPath);
    addresses.set(module, rows);
  }
  const pages = new Map<string, string>();
  const routes = new Map<string, readonly string[]>();
  for (const [module, rows] of addresses)
    if (rows.length === 1) pages.set(module, rows[0]!);
    else routes.set(module, Object.freeze(rows.slice(0, PREVIEW_FOCUS_ROUTES_MAX)));
  return { pages, routes, silent, routeFiles };
}

/**
 * The candidate's static pages: its file pages' (a page file's static address, groups dropped),
 * else its Router table's (`routeTablePagesV1`); undefined for neither, or a table with no page
 * (a project without a Router renders its entry under a generated root `/*`).
 */
function staticPagesOf(
  facts: CompleteFacts,
  files: NormProject["files"],
): StaticPagesV1 | undefined {
  const inventory = filePageInventoryOfFactsV1(facts);
  if (inventory === undefined) {
    const table = nativeRouterTableOfFactsV1(facts);
    const pages =
      table === undefined
        ? undefined
        : routeTablePagesV1(table, (path) => files.find((file) => file.path === path)?.nf);
    return pages === undefined || (pages.pages.size === 0 && pages.routes.size === 0)
      ? undefined
      : pages;
  }
  const pages = new Map<string, string>();
  const routePaths = new Map(inventory.entries.map((entry) => [entry.file, entry.routePath]));
  for (const page of inventory.pages) {
    const routePath = routePaths.get(page.file);
    const address = page.layout || routePath === undefined ? undefined : staticAddressOf(routePath);
    if (address !== undefined && previewFocusAddressV1(address)) pages.set(page.file, address);
  }
  return {
    pages,
    routes: new Map(),
    silent: new Set(),
    routeFiles: new Set(inventory.pages.map((page) => page.file)),
  };
}

interface FocusGraph extends StaticPagesV1 {
  /** The importers of each module, built on the first component focus that walks them. */
  importers(): ReadonlyMap<string, readonly string[]>;
  readonly focus: Map<string, PreviewFocusV1 | null>;
}
/**
 * A candidate's static page addresses by file (`staticPagesOf`) and its project import graph
 * reversed (importers by imported module), derived once per candidate and only on the preview
 * and save focus paths, the import graph only for a component focus; null without static pages,
 * which leave no address to follow.
 */
const FOCUS_GRAPHS = new WeakMap<CompleteFacts, FocusGraph | null>();

function focusGraphOf(facts: CompleteFacts, files: NormProject["files"]): FocusGraph | null {
  let graph = FOCUS_GRAPHS.get(facts);
  if (graph !== undefined) return graph;
  const pages = staticPagesOf(facts, files);
  if (pages === undefined) {
    FOCUS_GRAPHS.set(facts, null);
    return null;
  }
  let importers: Map<string, string[]> | undefined;
  graph = {
    ...pages,
    importers: () => {
      if (importers !== undefined) return importers;
      importers = new Map();
      const known = new Set(files.map((file) => file.path));
      for (const file of files)
        for (const row of file.imports) {
          if (!row.specifier.startsWith(".")) continue;
          const target = resolveSpecifier(file.path, row.specifier, known);
          if (target === null) continue;
          const from = importers.get(target) ?? [];
          if (!from.includes(file.path)) from.push(file.path);
          importers.set(target, from);
        }
      return importers;
    },
    focus: new Map(),
  };
  FOCUS_GRAPHS.set(facts, graph);
  return graph;
}

/**
 * The candidate's focus for `path` (`PreviewFocusV1`): its static page, else, for a module
 * declaring a top-level component, its own table rows' addresses, then the static pages importing
 * it transitively, nearest first. Undefined for a file with no component, a silent module and in a
 * project without static pages (`staticPagesOf`).
 */
export function previewFocusOfV1(
  facts: CompleteFacts,
  files: NormProject["files"],
  path: string,
): PreviewFocusV1 | undefined {
  const graph = focusGraphOf(facts, files);
  if (graph === null) return undefined;
  const held = graph.focus.get(path);
  if (held !== undefined) return held ?? undefined;
  let focus: PreviewFocusV1 | null = null;
  const file = facts.derived.files.find((row) => row.path === path);
  if (file !== undefined && file.module.componentNodes.size > 0 && !graph.silent.has(path)) {
    const address = graph.pages.get(path);
    if (address !== undefined) focus = Object.freeze({ kind: "route", address, path });
    else {
      // A module on table rows of several addresses: those first.
      const routes: string[] = [...(graph.routes.get(path) ?? [])];
      const seen = new Set([path]);
      // Breadth first, so pages importing the module directly come before farther ones.
      for (const queue = [path]; queue.length > 0 && routes.length < PREVIEW_FOCUS_ROUTES_MAX;)
        for (const importer of graph.importers().get(queue.shift()!) ?? []) {
          if (seen.has(importer)) continue;
          seen.add(importer);
          queue.push(importer);
          const page = graph.pages.get(importer);
          for (const route of page === undefined ? (graph.routes.get(importer) ?? []) : [page])
            if (!routes.includes(route) && routes.length < PREVIEW_FOCUS_ROUTES_MAX)
              routes.push(route);
        }
      // A file a route renders (a page with a parameter, a layout) renders under its own route:
      // it names no export to show elsewhere.
      const name = graph.routeFiles.has(path)
        ? undefined
        : previewComponentOfV1(file.module.componentNodes);
      focus = Object.freeze({
        kind: "component",
        path,
        routes: Object.freeze(routes),
        ...(name === undefined ? {} : { slot: `${path}#${name}`, name }),
      });
    }
  }
  graph.focus.set(path, focus);
  return focus ?? undefined;
}

/**
 * The component a module is shown by: its default export, else its first exported top-level
 * component, in source order; undefined when it exports none.
 */
export function previewComponentOfV1(
  components: ReadonlyMap<
    string,
    { readonly nf: { readonly defaultExport?: boolean }; readonly exported: boolean }
  >,
): string | undefined {
  let first: string | undefined;
  for (const [name, row] of components) {
    if (row.nf.defaultExport === true) return name;
    if (row.exported) first ??= name;
  }
  return first;
}

/**
 * The empty props of component `name` of module `path` among `files`, typed by the source type
 * lookup over every module's text, a project type's sample const standing in for its empty value; null when a required prop has no empty value or the props
 * exceed `PREVIEW_FOCUS_PROPS_MAX_BYTES` as JSON. Throws when the lookup cannot read the module.
 */
export function previewEmptyPropsV1(
  files: NormProject["files"],
  packageTypes: InstalledPackageTypesV1 | undefined,
  path: string,
  name: string,
): PreviewPropsV1 | null {
  const modules = files.flatMap((file) => {
    if (!/\.tsx?$/u.test(file.path) || file.path.endsWith(".d.ts")) return [];
    const text = authenticatedAuthoredSourceTextOf(file);
    return text === null ? [] : [[file.path, text] as const];
  });
  const props = new SourceTypeProjectV1(modules, packageTypes).emptyPropsOf(
    path,
    name,
    PREVIEW_PROPS_FUNCTION_V1,
    PREVIEW_FOCUS_PROPS_MAX_BYTES,
  );
  return props === null || Buffer.byteLength(JSON.stringify(props)) > PREVIEW_FOCUS_PROPS_MAX_BYTES
    ? null
    : props;
}

/**
 * How long after the paint that asked a props lookup starts. The lookup holds the thread, so it
 * starts after the page had time to fetch that paint, not in the next turn of the loop.
 */
const PREVIEW_FOCUS_PROPS_DELAY_MS = 50;

/**
 * One call's component props, by slot. A slot's props are looked up once per `key` (its
 * component's parameter, by content): `read` answers what a finished lookup found, and `after`,
 * called once a preview painted, runs `lookup` on a timer unless one ran or is waiting for that
 * key. The next paint carries its answer. A lookup whose call ended, or whose slot's parameter
 * changed, before the timer fired does not run. Another call's epoch starts over. Each lookup is
 * counted by outcome (`project-service.preview.focus-props.<typed|none|failed>`) and timed
 * (`project-service.preview.focus-props.lookup`).
 */
export function createPreviewFocusPropsV1(
  schedule: (run: () => void) => void = (run) =>
    void setTimeout(run, PREVIEW_FOCUS_PROPS_DELAY_MS).unref(),
) {
  let call:
    | {
        readonly epoch: string;
        readonly slots: Map<string, { key: string; props: PreviewPropsV1 | null | undefined }>;
      }
    | undefined;
  return {
    /** The slot's props under `key`: null when it has none, undefined while not looked up. */
    read(epoch: string, slot: string, key: string): PreviewPropsV1 | null | undefined {
      const held = call?.epoch === epoch ? call.slots.get(slot) : undefined;
      return held?.key === key ? held.props : undefined;
    },
    after(epoch: string, slot: string, key: string, lookup: () => PreviewPropsV1 | null): void {
      if (call?.epoch !== epoch) call = { epoch, slots: new Map() };
      if (call.slots.get(slot)?.key === key) return;
      const entry: { key: string; props: PreviewPropsV1 | null | undefined } = {
        key,
        props: undefined,
      };
      call.slots.set(slot, entry);
      schedule(() => {
        if (call?.slots.get(slot) !== entry) return;
        try {
          entry.props = workTimed("project-service.preview.focus-props.lookup", lookup);
          workCount(
            `project-service.preview.focus-props.${entry.props === null ? "none" : "typed"}`,
          );
        } catch {
          // A failed lookup shows no overlay; the preview itself is unaffected.
          entry.props = null;
          workCount("project-service.preview.focus-props.failed");
        }
      });
    },
    end(epoch: string): void {
      if (call?.epoch === epoch) call = undefined;
    },
  };
}

/**
 * The focus of the last of `paths`, the files a step wrote in the order its preparation reports
 * them (existing modules, then created ones), that is a static page (a `route` focus, which the
 * page can open), else of the first with any focus (`previewFocusOfV1`). The importer walk of a
 * component focus runs only when no path is a page.
 */
export function previewFocusOfPathsV1(
  facts: CompleteFacts,
  files: NormProject["files"],
  paths: readonly string[],
): PreviewFocusV1 | undefined {
  const graph = focusGraphOf(facts, files);
  if (graph === null) return undefined;
  for (let index = paths.length - 1; index >= 0; index -= 1) {
    if (!graph.pages.has(paths[index]!)) continue;
    const focus = previewFocusOfV1(facts, files, paths[index]!);
    if (focus?.kind === "route") return focus;
  }
  for (const path of paths) {
    const focus = previewFocusOfV1(facts, files, path);
    if (focus !== undefined) return focus;
  }
  return undefined;
}

/**
 * A project source save's focus, the one a paint of its whole change would carry
 * (`previewFocusOfPathsV1`): over the files its change replaces, then those it creates, in the
 * change's order. Undefined without the candidate's retained preparation or a focus.
 */
export function saveFocusOfV1(
  host: Pick<ProjectAuthoringHostV2, "preparedPreviewMaterial">,
  candidate: Parameters<NonNullable<ProjectAuthoringHostV2["preparedPreviewMaterial"]>>[0],
): PreviewFocusV1 | undefined {
  const change = candidate.request.kind === "project-source" ? candidate.request.change : undefined;
  if (change?.kind !== "source-change") return undefined;
  const handoff = host.preparedPreviewMaterial?.(candidate);
  if (handoff === undefined) return undefined;
  const { changes } = change;
  const paths = [
    ...changes.filter((row) => row.operation === "replace-source-unit"),
    ...changes.filter((row) => row.operation === "create-source-unit"),
  ].map((row) => row.path);
  if (paths.length === 0) return undefined;
  return previewFocusOfPathsV1(
    handoff.facts,
    handoff.facts.derived.files.map(normalizedSourceFileForDerivedV1),
    paths,
  );
}

/** A partial step's projected file: its path, projected source and manifest. */
export interface PreviewProjectedFileV1 {
  readonly path: string;
  readonly source: string;
  readonly manifest: Pick<PartialComponentManifestV1, "received">;
}

/**
 * A step's focus: its file's (`previewFocusOfV1`, held per path) and, when the step projects that
 * file, the site its newest bytes render in (`partialComponentSiteV1` over `sitesOf(path)`, the
 * candidate's roster rows of the file), which changes with every prefix. A site the page would
 * not admit (a component name over `PREVIEW_FOCUS_COMPONENT_MAX`) is left out, never sent. With
 * `importsOf(path)` (the file's import rows), the site names as `reveal` its enclosing catalog
 * disclosure elements (`partialComponentRevealV1`), which a following page holds open.
 */
export function previewStepFocusV1(
  fileFocus: PreviewFocusV1 | undefined,
  projected: PreviewProjectedFileV1 | undefined,
  sitesOf: (path: string) => readonly AuthoredSiteRosterRow[],
  importsOf?: (path: string) => Parameters<typeof partialComponentRevealV1>[2],
): PreviewFocusV1 | undefined {
  if (fileFocus === undefined || projected?.path !== fileFocus.path) return fileFocus;
  const rows = sitesOf(projected.path);
  const site = partialComponentSiteV1(
    projected.manifest,
    rows,
    PREVIEW_FOCUS_SITES_MAX,
    projected.source,
  );
  if (site === undefined || site.component.length > PREVIEW_FOCUS_COMPONENT_MAX) return fileFocus;
  const reveal =
    importsOf === undefined ? [] : partialComponentRevealV1(site, rows, importsOf(projected.path));
  return Object.freeze({
    ...fileFocus,
    site: reveal.length === 0 ? site : Object.freeze({ ...site, reveal }),
  });
}

export function createProjectSourcePreviewDeliveryV1(input: {
  readonly adapter: ProjectSourceTargetAdapterV1;
  readonly host: ProjectAuthoringHostV2;
  readonly served: Pick<
    ServedReleaseV1,
    "publishApplicationPreview" | "revertApplicationPreview" | "previewServable"
  >;
  /**
   * The live host's provisional update, the coordinator's end of a call's preview and its
   * diagnostic port; the runtime composes them for every lifecycle. Without them a candidate whose
   * server is not the saved one holds `server-pending`.
   */
  readonly server?: {
    readonly port: ProjectSourcePreviewServerPortV1;
    readonly endPreview: (epoch: string) => Promise<void>;
    readonly diagnostic: (error: unknown) => void;
  };
}) {
  const sessions =
    input.server === undefined
      ? undefined
      : createProjectSourcePreviewServerSessionsV1({
          server: input.server.port,
          revertClient: (epoch, untilRelease) =>
            input.served.revertApplicationPreview(epoch, { untilRelease }),
          endPreview: input.server.endPreview,
          diagnostic: input.server.diagnostic,
        });
  const focusProps = createPreviewFocusPropsV1();
  /**
   * Every check that holds a candidate whatever its data shape, in order (a hold is counted), or
   * what its delivery publishes: synchronous, and changing nothing.
   */
  function qualify(preview: SourceTargetPreviewUnshapedV1) {
    if (preview.target.kind !== "project" || preview.basis.kind !== "project")
      throw new TypeError("preview belongs to another source owner");
    const candidate = input.adapter.preparedCandidate(preview.preparedPlan);
    if (candidate === undefined)
      throw new TypeError("preview has no retained authoring preparation");
    const handoff = input.host.preparedPreviewMaterial?.(candidate);
    if (
      handoff?.acceptedFacts === undefined ||
      candidate.request.kind !== "project-source" ||
      !equal(candidate.request.change.basis, preview.basis.snapshot)
    )
      throw new TypeError("preview has no exact saved preparation basis");
    const norm = (facts: typeof handoff.facts): NormProject => ({
      files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
      rewrites: facts.derived.rewrites,
      autofixCount: 0,
      classDegrades: [],
    });
    const before = norm(handoff.acceptedFacts);
    const after = norm(handoff.facts);
    const defaults = handoff.acceptedFacts.admissionConfiguration;
    // Only compatible interpreted client changes preview.
    // Other complete candidates still receive normal final mutation admission.
    if (
      !equal(defaults, handoff.facts.admissionConfiguration) ||
      !equal(handoff.acceptedFacts.assets.manifest, handoff.facts.assets.manifest)
    )
      return held(
        equal(defaults, handoff.facts.admissionConfiguration) ? "assets" : "configuration",
      );
    // Each compile's own entry: a routed project has a route owner and no default export.
    if (
      clientEntryCarrierOfFactsV1(handoff.acceptedFacts) !==
      clientEntryCarrierOfFactsV1(handoff.facts)
    )
      return held("entry-carrier");
    const carried = previewCarriedOf(
      handoff.acceptedFacts.ownerOutputs.server.artifact,
      handoff.facts.ownerOutputs.server.artifact,
    );
    if (typeof carried === "string") return held(carried);
    // Each side's one cold preparation, retained by the compile that prepared it.
    const saved = applicationClientOfFactsV1(handoff.acceptedFacts);
    const next = applicationClientOfFactsV1(handoff.facts);
    if (
      saved === undefined ||
      next === undefined ||
      !equal(clientRecordOf(saved), clientRecordOf(next))
    )
      return held("client-record");
    // A preview runs under the saved page's installed bindings. A candidate binding a
    // library the saved release's link does not serve (a first `karst/catalog` import) has
    // no namespace on that page: the preview carries the candidate's link when the page can
    // load it in place (`previewLinkCarriedV1`). A barrel name binds its defining root.
    const linked = installedLibraryIdOfFactsV1(handoff.acceptedFacts);
    let link: ReturnType<typeof libraryLinkOfFactsV1>;
    if (
      next.record.hostBindings.some(
        (binding) =>
          installedLibraryOf(linked, binding.specifier, binding.exportName).installedLibraryId !==
          binding.installedLibraryId,
      )
    ) {
      link = libraryLinkOfFactsV1(handoff.facts);
      if (!previewLinkCarriedV1(libraryLinkOfFactsV1(handoff.acceptedFacts)?.module, link))
        return held("library-link");
    }
    // A module is interpreted only when its ordinary qualified preparation issued its unit.
    // Raw source directives never establish preview executor authority. Only a source call's
    // candidate carries a projection; an `application_write` prefix carries neither.
    let projected: PreviewProjectedFileV1 | undefined;
    if (preview.projection !== undefined) {
      const path = partialComponentDestinationPathV1(preview.projection.destination);
      const source = preview.candidate.files.find((file) => file.path === path)?.source;
      if (
        source === undefined ||
        !verifyPartialComponentManifestV1(preview.projection, {
          ...preview.projection,
          target: preview.target,
          basis: preview.basis,
          callId: preview.callId,
          source,
        })
      )
        throw new TypeError("Preview projection has no exact candidate provenance");
      if (!next.units.has(path)) return held("projection-unit");
      projected = { path, source, manifest: preview.projection };
    }
    for (const [path, previous] of saved.units) {
      const current = next.units.get(path);
      if (current !== undefined && current.unit.profile !== previous.unit.profile)
        return held("profile");
    }
    const savedServer = handoff.acceptedFacts.ownerOutputs.server.artifact;
    const nextServer = handoff.facts.ownerOutputs.server.artifact;
    const savedRecord = serverRecordOf(handoff.acceptedFacts);
    const nextRecord = serverRecordOf(handoff.facts);
    if (savedRecord === undefined || nextRecord === undefined) return held("material-missing");
    if (
      !equal(
        pinnedStatementsOf(before, saved, savedRecord, savedServer.serverModules),
        pinnedStatementsOf(after, next, nextRecord, nextServer.serverModules),
      )
    )
      return held("native-statements");
    // The server is the saved one only when everything the host runs from it is: the record, the
    // collection generation (`serverMovedOf`) and, above, every statement no unit owns. Any
    // other candidate's own server is applied first. A guard: no known candidate moves the
    // calls of its table under an equal record (a new query or action wrapper adds a callable),
    // and the host would apply nothing; a table differing only in route rows is not carried
    // there (`previewCarriedOf`).
    const serverChanged = serverMovedOf(savedServer, nextServer);
    if (!serverChanged && carried.serverIdentities !== undefined) return held("server-identities");
    if (serverChanged && sessions === undefined) return held("server-pending");
    const basis = preview.basis.snapshot;
    const style = previewStyleOf(handoff.style, input.served.previewServable(basis));
    if (style === "style-assets") return held("style-assets");
    return {
      handoff,
      carried,
      saved,
      next,
      savedServer,
      nextServer,
      serverChanged,
      basis,
      style,
      link,
      files: after.files,
      projected,
    };
  }
  return Object.freeze({
    /** Whether {@link deliver} would hold `preview` whatever its data shape (the hold counted). */
    holds(preview: SourceTargetPreviewUnshapedV1): boolean {
      return qualify(preview) === "held";
    },
    async deliver(preview: SourceTargetPreviewDeliveryV1): Promise<ProjectSourcePreviewOutcomeV1> {
      const qualified = qualify(preview);
      if (qualified === "held") return "held";
      const {
        handoff,
        carried,
        saved,
        next,
        savedServer,
        nextServer,
        serverChanged,
        basis,
        style,
        link,
        files,
        projected,
      } = qualified;
      const libraries =
        link === undefined ? undefined : previewLibrariesOf(link.module, await link.closure!());
      // The renames and row rules the save would apply reach the host's views with the server.
      const shape =
        preview.shape.kind === "previewable"
          ? Object.freeze({ renames: preview.shape.renames, rowRules: preview.shape.rowRules })
          : NO_PREVIEW_SHAPE;
      // A guard: a shape change moves the collection generation, whose server is applied unless no
      // server code reads it (`serverMovedOf`).
      if (
        !serverChanged &&
        savedServer.serverCollectionFacts?.generation ===
          nextServer.serverCollectionFacts?.generation &&
        (shape.renames.length > 0 || shape.rowRules.length > 0)
      )
        throw new TypeError("a preview's shape transition inputs have no server to apply");
      const interpreted = {
        saved: Object.freeze({
          id: saved.id,
          roster: issuedRosterOfV1(saved.record),
          recordParts: saved.recordParts,
        }),
        next: issuedRecordOfPreparedV1(next, saved),
        transition: Object.freeze({
          predecessor: saved.id,
          step: "candidate",
          breaks: [],
        }) satisfies InterpretedTransitionV1,
      };
      // The candidate's own server answers the preview: a server-side value no release has, so
      // the page reads its queries with no live binding after the apply and after the end.
      const fileFocus =
        preview.focusPaths === undefined
          ? undefined
          : previewFocusOfPathsV1(handoff.facts, files, preview.focusPaths);
      let focus = previewStepFocusV1(
        fileFocus,
        projected,
        (path) => next.units.get(path)?.unit.sites ?? [],
        (path) => next.units.get(path)?.unit.imports ?? [],
      );
      // A component the page has nowhere to follow to is shown with empty props (the page's
      // overlay). One without a parameter needs none; any other is typed once per parameter per
      // call, after a paint.
      let typed: (() => void) | undefined;
      if (focus?.kind === "component" && focus.slot !== undefined && focus.routes.length === 0) {
        const { path, slot, name } = focus;
        const component = handoff.facts.derived.files
          .find((row) => row.path === path)!
          .module.componentNodes.get(name!)!.nf;
        const parameter = ComponentDecl.is(component) ? ComponentDecl.params(component) : undefined;
        const props =
          parameter === undefined ? {} : focusProps.read(preview.epoch, slot, parameter.id);
        if (props != null) focus = Object.freeze({ ...focus, props });
        else if (props === undefined)
          typed = () =>
            focusProps.after(preview.epoch, slot, parameter!.id, () =>
              previewEmptyPropsV1(files, input.host.installedPackageTypes, path, name!),
            );
      }
      const pageCarried: PreviewCarriedV1 = serverChanged
        ? { ...carried, serverSide: `preview:${globalThis.crypto.randomUUID()}` }
        : carried;
      const publish = () =>
        input.served.publishApplicationPreview(
          basis,
          {
            revision: 1,
            kind: "preview",
            epoch: preview.epoch,
            callId: preview.callId,
            ...(preview.projection === undefined
              ? {}
              : { partialProjectionId: preview.projection.id }),
          },
          interpreted,
          pageCarried,
          style,
          libraries,
          focus,
        );
      const outcome =
        sessions === undefined
          ? publish()
            ? "delivered"
            : "held"
          : await sessions.deliver({
              epoch: preview.epoch,
              callId: preview.callId,
              publish,
              ...(serverChanged
                ? {
                    server: {
                      savedRecordId: savedServer.serverRecordId,
                      recordId: nextServer.serverRecordId,
                      shape,
                      saved: () => input.served.previewServable(basis),
                      material: (release) => provisionalServerMaterialOfV1(handoff, release),
                    },
                  }
                : {}),
            });
      if (outcome === "delivered") typed?.();
      return outcome;
    },
    /**
     * `untilRelease`: the preview's save landed; the release that follows replaces it on the page.
     * Reverts the page first, then aborts an applied server without awaiting it.
     */
    async revert(epoch: string, untilRelease = false): Promise<void> {
      focusProps.end(epoch);
      if (sessions === undefined) input.served.revertApplicationPreview(epoch, { untilRelease });
      else sessions.revert(epoch, untilRelease);
    },
    /** The served release reverted `epoch`'s saved preview instead of a release replacing it. */
    awaitingReverted(epoch: string): void {
      sessions?.awaitingReverted(epoch);
    },
  });
}
