/**
 * The application projection as `application_read` serves it: the overview fitted to the result bound, node detail with its edges, JSX
 * elements and values paged as one list, kind pages, cursors bound to the
 * basis, and one derivation per target and basis. Areas: the overview's area diagnostics, area and unassigned pages with their crossing
 * edges' external ends, and area detail.
 *
 * The cache is keyed by target and basis, not by conversation: the accepted projection is the same
 * for every reader. The coordinator asks it once the basis is observed and before facts or
 * NF are built, so a hit costs one observation.
 */
import { canonicalJsonText } from "@karst/crypto";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  AuthoringResultBoundError,
  compareUtf8,
  jsonDomainMcpResultV1,
} from "@karst/authoring-surface/authoring-results-v2";
import {
  APPLICATION_NODE_KINDS_V1,
  APPLICATION_REFERENCE_LINE_CAPS_V1,
  applicationCursorBasisIdV1,
  encodeApplicationCursorV1,
  parseApplicationNodeIdV1,
  type ApplicationAreaDiagnosticV1,
  type ApplicationAreaPageV1,
  type ApplicationAreaScopeV1,
  type ApplicationEdgeV1,
  type ApplicationEndpointStubV1,
  type ApplicationGraphV1,
  type ApplicationNodeDetailV1,
  type ApplicationNodeScopeV1,
  type ApplicationNodeIdV1,
  type ApplicationNodeKindV1,
  type ApplicationNodePageV1,
  type ApplicationOverviewV1,
  type ApplicationReadRequestV1,
  type ApplicationReadResultV1,
  type ApplicationReferenceListV1,
  type ApplicationReferencesV1,
  type ApplicationRowV1,
  type ApplicationAttachmentFactsV1,
  type ApplicationAttachmentsV1,
  type ApplicationElementSiteV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetBasisV1,
  SourceTargetDraftV1,
  SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import { applicationReadToolResultV1 } from "@karst/authoring-surface/source-target-tools";
import type { NormProject } from "@karst/nf-transform";
import { sourceRowOccurrenceV1 } from "@karst/authoring-surface/source-facts";
import { nfReferenceReadV1, nfSiteLinesV1 } from "@karst/nf-transform/nf-operations";
import {
  deriveApplicationProjectionV1,
  type ApplicationElementMaterialV1,
  type ApplicationProjectionDerivationInputV1,
  type ApplicationProjectionV1,
} from "./application-projection.js";
import {
  snapshotRoutingV1,
  type ApplicationProjectionCollectionV1,
  type ApplicationProjectionReaderV1,
} from "./application-projection-inputs.js";
import type { SourceTargetAuthoringCoordinatorV1 } from "./source-target-authoring.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";

/** A peek has no conversation draft; its result is measured as a clean first draft's. */
const CLEAN_DRAFT: SourceTargetDraftV1 = Object.freeze({
  generation: 0,
  dirty: false,
  invalidated: false,
});

/** One basis's projection, indexed for serving. */
interface Prepared {
  readonly basisId: `b3:${string}`;
  readonly projection: ApplicationProjectionV1;
  /** The whole graph as `graph` serves it. */
  readonly graph: ApplicationGraphV1;
  /**
   * Each kind's nodes as `{kind}` pages them: type aliases and interfaces after the others,
   * each group in id order, so an overview continuation starts exactly where the overview stopped.
   */
  readonly byKind: ReadonlyMap<ApplicationNodeKindV1, readonly ApplicationRowV1[]>;
  /** Each kind's overview nodes: the leading rows of `byKind` that are not type declarations. */
  readonly overview: ReadonlyMap<ApplicationNodeKindV1, readonly ApplicationRowV1[]>;
  /** The edges whose two ends are overview nodes, in projection edge order: those an overview may show. */
  readonly overviewEdges: readonly ApplicationEdgeV1[];
  /** Each node's edges in both directions, in projection edge order. */
  readonly edges: ReadonlyMap<ApplicationNodeIdV1, readonly ApplicationEdgeV1[]>;
  /**
   * Each area's members, its descendant areas' included, as `{area}` pages them: id order,
   * type declarations last. Area nodes are no area's members.
   */
  readonly areaMembers: ReadonlyMap<string, readonly ApplicationRowV1[]>;
  /** The nodes of no area, area nodes left out, ordered as `areaMembers`. */
  readonly unassigned: readonly ApplicationRowV1[];
  /** The basis's accepted NF and where each collection is declared, which a references read analyses. */
  readonly source: {
    readonly norm: NormProject;
    readonly collections: ReadonlyMap<string, ApplicationProjectionCollectionV1["declaration"]>;
  };
  /** Each module's element lines (`nfSiteLinesV1`), found when a read first serves one of its elements. */
  readonly lines: Map<string, (occurrence: readonly number[]) => number>;
  /** Each element served so far, so a page fitted again (`largestFitting`) finds no line twice. */
  readonly served: WeakMap<ApplicationElementMaterialV1, ApplicationElementSiteV1>;
}

/** An element as a read serves it: the material's site with its 1-based start line. */
function servedElement(
  prepared: Prepared,
  element: ApplicationElementMaterialV1,
): ApplicationElementSiteV1 {
  const known = prepared.served.get(element);
  if (known !== undefined) return known;
  const { occurrencePath, ...site } = element;
  const container = site.address.ref.container;
  const path =
    container.kind === "module" ? container.modulePath : container.declaration.modulePath;
  let lines = prepared.lines.get(path);
  if (lines === undefined) {
    lines = nfSiteLinesV1(prepared.source.norm.files.find((file) => file.path === path));
    prepared.lines.set(path, lines);
  }
  const served = { ...site, line: lines(sourceRowOccurrenceV1({ occurrencePath })) };
  prepared.served.set(element, served);
  return served;
}

/** The graph, with every area diagnostic of its basis; `draft` is the conversation's, absent for the accepted head. */
type ApplicationGraphReadResultV1 =
  | {
      readonly kind: "read";
      readonly basis: SourceTargetBasisV1;
      readonly draft?: SourceTargetDraftV1;
      readonly graph: ApplicationGraphV1;
      readonly areaDiagnostics: readonly ApplicationAreaDiagnosticV1[];
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] };

export type ApplicationProjectionReadResultV1 =
  | {
      readonly kind: "read";
      readonly basis: SourceTargetBasisV1;
      readonly draft?: SourceTargetDraftV1;
      readonly result: ApplicationReadResultV1;
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] };

export interface ApplicationProjectionReadV1 {
  /**
   * Serve `request` for `from` (a conversation, or the accepted head with no attachment) at the
   * basis the coordinator observes. Results fit the `application_read` result bound as the tool
   * frames them.
   */
  read(input: {
    readonly target: SourceTargetV1;
    readonly coordinator: Pick<SourceTargetAuthoringCoordinatorV1, "applicationProjectionInputs">;
    readonly from: ApplicationProjectionReaderV1;
    readonly request: ApplicationReadRequestV1;
    /**
     * The attachment anchors of elements, for an `attachments` request; it throws the coded refusal when it has none to
     * give. KST_ATTACHMENT_HOOKS_OFF (hooks off) is served as a diagnostic on the node's detail; any other refusal refuses the read.
     */
    readonly attachmentAnchors?: (
      elements: readonly Pick<ApplicationElementSiteV1, "address">[],
    ) => Promise<ApplicationAttachmentFactsV1>;
  }): Promise<ApplicationProjectionReadResultV1>;
  /**
   * The whole graph for `from` at the basis the coordinator observes, from the same entry and with
   * the same refusals as `read`, and every area
   * diagnostic, uncut.
   */
  graph(input: {
    readonly target: SourceTargetV1;
    readonly coordinator: Pick<SourceTargetAuthoringCoordinatorV1, "applicationProjectionInputs">;
    readonly from: ApplicationProjectionReaderV1;
  }): Promise<ApplicationGraphReadResultV1>;
}

type Refused = Extract<ApplicationProjectionReadResultV1, { kind: "refused" }>;
const refusal = (
  code: string,
  message: string,
  repair: string,
  params: Record<string, unknown>,
): Refused =>
  Object.freeze({
    kind: "refused",
    diagnostics: Object.freeze([
      Object.freeze({
        code,
        fault: "user" as const,
        message,
        repair: Object.freeze({ id: repair, params: Object.freeze(params) }),
      }),
    ]),
  });

function prepare(
  basis: SourceTargetBasisV1,
  projection: ApplicationProjectionV1,
  source: Prepared["source"],
): Prepared {
  const basisId = applicationCursorBasisIdV1(basis);
  const graph: ApplicationGraphV1 = Object.freeze({
    basis,
    ...(projection.incomplete === undefined ? {} : { incomplete: projection.incomplete }),
    rows: projection.rows,
    edges: projection.edges,
    modules: Object.freeze(Object.fromEntries(projection.modules)),
  });
  const overview = new Map<ApplicationNodeKindV1, ApplicationRowV1[]>(
    APPLICATION_NODE_KINDS_V1.map((kind) => [kind, []]),
  );
  const types = new Map<ApplicationNodeKindV1, ApplicationRowV1[]>(
    APPLICATION_NODE_KINDS_V1.map((kind) => [kind, []]),
  );
  // Projection rows are in id order within a kind; each group keeps it.
  for (const row of projection.rows)
    (row.kind === "code" && row.declaration === "type" ? types : overview).get(row.kind)!.push(row);
  const byKind = new Map(
    APPLICATION_NODE_KINDS_V1.map(
      (kind) => [kind, [...overview.get(kind)!, ...types.get(kind)!]] as const,
    ),
  );
  const edges = new Map<ApplicationNodeIdV1, ApplicationEdgeV1[]>();
  const add = (id: ApplicationNodeIdV1, edge: ApplicationEdgeV1) => {
    const list = edges.get(id);
    if (list === undefined) edges.set(id, [edge]);
    else if (list.at(-1) !== edge) list.push(edge);
  };
  for (const edge of projection.edges) {
    add(edge.from, edge);
    add(edge.to, edge);
  }
  const overviewIds = new Set([...overview.values()].flatMap((rows) => rows.map((row) => row.id)));
  const overviewEdges = projection.edges.filter(
    (edge) => overviewIds.has(edge.from) && overviewIds.has(edge.to),
  );
  const { areas, membership } = projection.areas;
  const areaMembers = new Map<string, ApplicationRowV1[]>(
    Object.keys(areas).map((slug) => [slug, []]),
  );
  const unassigned: ApplicationRowV1[] = [];
  const nodes = projection.rows
    .filter((row) => row.kind !== "area")
    .sort((left, right) => compareUtf8(left.id, right.id));
  const isType = (row: ApplicationRowV1) => row.kind === "code" && row.declaration === "type";
  for (const row of [...nodes.filter((row) => !isType(row)), ...nodes.filter(isType)]) {
    const member = membership[row.id];
    if (member === undefined) {
      unassigned.push(row);
      continue;
    }
    // A member counts under its area and every ancestor; the derivation leaves no parent cycle.
    for (let slug: string | undefined = member.area; slug !== undefined; slug = areas[slug]!.parent)
      areaMembers.get(slug)!.push(row);
  }
  return {
    basisId,
    projection,
    graph,
    byKind,
    overview,
    overviewEdges,
    edges,
    areaMembers,
    unassigned,
    source,
    lines: new Map(),
    served: new WeakMap(),
  };
}

/** The largest count in `[low, high]` that `fitsAt` accepts, given that `low` fits: fewer nodes never take more bytes. */
function largestFitting(low: number, high: number, fitsAt: (count: number) => boolean): number {
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fitsAt(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * A page of `total - offset` items, fitted: all of them when they fit, else the longest prefix of
 * at least one that does. When even one does not fit, the whole page is returned and the tool's
 * result bound refuses it.
 */
function fittedPage<T>(
  remaining: number,
  page: (count: number) => T,
  fits: (result: T) => boolean,
): T {
  const whole = page(remaining);
  if (remaining <= 1 || fits(whole)) return whole;
  if (!fits(page(1))) return whole;
  return page(largestFitting(1, remaining - 1, (count) => fits(page(count))));
}

/**
 * The overview: kinds fill in contract order, each with the longest prefix of
 * its nodes that still fits together with every edge among the nodes shown so far. Fewer nodes
 * never take more bytes, so each kind's count is found by halving. Area diagnostics fill after the
 * area nodes and before the other kinds, cut the same way.
 */
function overviewOf(
  prepared: Prepared,
  basis: SourceTargetBasisV1,
  fits: (result: ApplicationOverviewV1) => boolean,
): ApplicationOverviewV1 {
  const shown = new Map<ApplicationNodeKindV1, number>(
    APPLICATION_NODE_KINDS_V1.map((kind) => [kind, 0]),
  );
  const diagnostics = prepared.projection.areas.diagnostics;
  let shownDiagnostics = 0;
  const build = (): ApplicationOverviewV1 => {
    const nodes = APPLICATION_NODE_KINDS_V1.flatMap((kind) =>
      prepared.overview.get(kind)!.slice(0, shown.get(kind)),
    );
    const ids = new Set(nodes.map((row) => row.id));
    const edges = prepared.overviewEdges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
    return {
      outcome: "overview",
      ...(prepared.projection.incomplete === undefined
        ? {}
        : { incomplete: prepared.projection.incomplete }),
      nodes,
      edges,
      truncated: APPLICATION_NODE_KINDS_V1.flatMap((kind) => {
        const count = shown.get(kind)!;
        const omitted = prepared.overview.get(kind)!.length - count;
        if (omitted === 0) return [];
        return [
          {
            kind,
            omitted,
            continuation: { kind, cursor: encodeApplicationCursorV1(basis, { kind }, count) },
          },
        ];
      }),
      omittedEdges: prepared.overviewEdges.length - edges.length,
      areaDiagnostics: diagnostics.slice(0, shownDiagnostics),
      omittedAreaDiagnostics: diagnostics.length - shownDiagnostics,
    };
  };
  for (const kind of APPLICATION_NODE_KINDS_V1) {
    const total = prepared.overview.get(kind)!.length;
    if (total > 0) {
      shown.set(kind, total);
      if (!fits(build()))
        shown.set(
          kind,
          largestFitting(0, total - 1, (count) => {
            shown.set(kind, count);
            return fits(build());
          }),
        );
    }
    if (kind !== "area" || diagnostics.length === 0) continue;
    shownDiagnostics = diagnostics.length;
    if (!fits(build()))
      shownDiagnostics = largestFitting(0, diagnostics.length - 1, (count) => {
        shownDiagnostics = count;
        return fits(build());
      });
  }
  return build();
}

/** The refusal for a node id that names no node of this basis. */
function missingNode(prepared: Prepared, node: ApplicationNodeIdV1): Refused {
  // A declaration id names its module by stem; the projection's module set maps it back to a path.
  const parts = parseApplicationNodeIdV1(node);
  const module = parts?.form === "decl" ? prepared.projection.modules.get(parts.stem) : undefined;
  const why =
    parts?.form !== "decl"
      ? ""
      : module === undefined
        ? `: no module has the stem ${parts.stem} (a stem is the module path without its extension and leading src/, or /<path> outside src/)`
        : `: ${module} declares no node ${parts.name}`;
  return refusal(
    "KST_SOURCE_TARGET_NOT_FOUND",
    `${node} is not a node of this application${why}; application_read with no arguments or with kind lists them`,
    "reread-source-basis",
    { component: "application_read", reason: "missing-target", target: node },
  );
}

/**
 * A node's detail: its row, edges, signature, doc, fields, sites and area record, a declaration's
 * `counts`, and the lists and `generatedBy` the scope requests.
 */
function detailOf(
  prepared: Prepared,
  basis: SourceTargetBasisV1,
  scope: ApplicationNodeScopeV1,
  offset: number,
  fits: (result: ApplicationNodeDetailV1) => boolean,
  diagnostics?: readonly GateDiagnostic[],
): ApplicationProjectionReadResultV1 | ApplicationNodeDetailV1 {
  const { node } = scope;
  const member = prepared.projection.members[node];
  const id = member?.root ?? node;
  const material = prepared.projection.details[id];
  if (material === undefined) return missingNode(prepared, node);
  const edges = prepared.edges.get(id) ?? [];
  const { row, sites, signature, doc, fields } = material;
  const elements = scope.elements === true ? material.elements : undefined;
  const values = scope.values === true ? material.values : undefined;
  const locals = scope.locals === true ? material.locals : undefined;
  const generatedBy = scope.fills === true ? material.generatedBy : undefined;
  // Edges, then the requested elements, values and locals page as one list.
  const elementsAt = edges.length;
  const valuesAt = elementsAt + (elements?.length ?? 0);
  const localsAt = valuesAt + (values?.length ?? 0);
  const total = localsAt + (locals?.length ?? 0);
  if (offset > total) return cursorOutOfRange();
  const part = <T>(list: readonly T[], at: number, count: number) =>
    list.slice(Math.max(0, offset - at), Math.max(0, offset + count - at));
  // An area's record path. Its problems are those naming the node, and the problems of the
  // records naming its slug, matched by reason and path (record problems name no node).
  const area =
    row.kind === "area" ? prepared.projection.areas.areas[row.id.slice("area:".length)] : undefined;
  const ownRecord = (diagnostic: ApplicationAreaDiagnosticV1) =>
    diagnostic.repair.id === "edit-area-record-by-hand" &&
    (area?.records ?? []).some(
      (record) =>
        record.problem === diagnostic.reason && diagnostic.paths?.includes(record.path) === true,
    );
  const areaDiagnostics = prepared.projection.areas.diagnostics.filter(
    (diagnostic) => diagnostic.nodes.includes(id) || ownRecord(diagnostic),
  );
  const page = (count: number): ApplicationNodeDetailV1 => ({
    outcome: "read",
    node: row,
    ...(member === undefined ? {} : { member: member.member }),
    edges: part(edges, 0, count),
    ...(material.elements === undefined
      ? {}
      : {
          counts: {
            elements: material.elements.length,
            values: material.values?.length ?? 0,
            locals: material.locals?.length ?? 0,
          },
        }),
    ...(elements === undefined
      ? {}
      : {
          elements: part(elements, elementsAt, count).map((element) =>
            servedElement(prepared, element),
          ),
        }),
    ...(values === undefined ? {} : { values: part(values, valuesAt, count) }),
    ...(locals === undefined ? {} : { locals: part(locals, localsAt, count) }),
    ...(offset + count < total
      ? {
          continuation: {
            ...scope,
            cursor: encodeApplicationCursorV1(basis, scope, offset + count),
          },
        }
      : {}),
    ...(signature === undefined ? {} : { signature }),
    ...(doc === undefined ? {} : { doc }),
    ...(fields === undefined ? {} : { fields }),
    ...(generatedBy === undefined ? {} : { generatedBy }),
    sites,
    ...(area?.record === undefined ? {} : { record: area.record.path }),
    ...(areaDiagnostics.length === 0 ? {} : { areaDiagnostics }),
    ...(diagnostics === undefined ? {} : { diagnostics }),
  });
  return fittedPage(total - offset, page, fits);
}

function listOf(
  prepared: Prepared,
  basis: SourceTargetBasisV1,
  kind: ApplicationNodeKindV1,
  offset: number,
  fits: (result: ApplicationNodePageV1) => boolean,
): ApplicationProjectionReadResultV1 | ApplicationNodePageV1 {
  const rows = prepared.byKind.get(kind)!;
  if (offset > rows.length) return cursorOutOfRange();
  const page = (count: number): ApplicationNodePageV1 => ({
    outcome: "listed",
    kind,
    rows: rows.slice(offset, offset + count),
    ...(offset + count < rows.length
      ? {
          continuation: {
            kind,
            cursor: encodeApplicationCursorV1(basis, { kind }, offset + count),
          },
        }
      : {}),
  });
  return fittedPage(rows.length - offset, page, fits);
}

/**
 * A page of an area's members or of the unassigned nodes. Each node brings the edges it
 * holds: every edge it is the source of, and every edge into it from outside the scope. An edge
 * between two members is so listed once, on its source's page. The far ends outside the scope are
 * listed as stubs. A page ends before the first node whose edges do not fit; a first node that
 * does not fit alone keeps the longest prefix of its edges that does, `omittedEdges` counting the
 * rest, which its detail pages.
 */
function areaPageOf(
  prepared: Prepared,
  basis: SourceTargetBasisV1,
  scope: ApplicationAreaScopeV1,
  offset: number,
  fits: (result: ApplicationAreaPageV1) => boolean,
): ApplicationProjectionReadResultV1 | ApplicationAreaPageV1 {
  if ("area" in scope && !prepared.areaMembers.has(scope.area)) {
    const target = `area:${scope.area}`;
    return refusal(
      "KST_SOURCE_TARGET_NOT_FOUND",
      `${target} is not an area of this application; application_read with no arguments or with kind area lists them`,
      "reread-source-basis",
      { component: "application_read", reason: "missing-target", target },
    );
  }
  const rows = "area" in scope ? prepared.areaMembers.get(scope.area)! : prepared.unassigned;
  if (offset > rows.length) return cursorOutOfRange();
  const inScope = new Set(rows.map((row) => row.id));
  const held: (readonly ApplicationEdgeV1[])[] = [];
  const edgesOf = (index: number) =>
    (held[index] ??= (prepared.edges.get(rows[offset + index]!.id) ?? []).filter(
      (edge) => edge.from === rows[offset + index]!.id || !inScope.has(edge.from),
    ));
  const build = (
    count: number,
    edges: readonly ApplicationEdgeV1[],
    omittedEdges: number,
  ): ApplicationAreaPageV1 => {
    const outside = [
      ...new Set(edges.flatMap((edge) => [edge.from, edge.to]).filter((id) => !inScope.has(id))),
    ].sort(compareUtf8);
    const external = outside.map((id): ApplicationEndpointStubV1 => {
      const row = prepared.projection.details[id]!.row;
      return { id, kind: row.kind, ...(row.area === undefined ? {} : { area: row.area }) };
    });
    return {
      ...scope,
      outcome: "listed",
      rows: rows.slice(offset, offset + count),
      edges,
      external,
      omittedEdges,
      ...(offset + count < rows.length
        ? {
            continuation: {
              ...scope,
              cursor: encodeApplicationCursorV1(basis, scope, offset + count),
            },
          }
        : {}),
    };
  };
  const page = (count: number) =>
    build(count, Array.from({ length: count }, (_, index) => edgesOf(index)).flat(), 0);
  const remaining = rows.length - offset;
  const whole = page(remaining);
  if (remaining === 0 || fits(whole)) return whole;
  if (fits(page(1))) return page(largestFitting(1, remaining - 1, (count) => fits(page(count))));
  // When even no edge fits, the page is returned and the tool's result bound refuses it.
  const edges = edgesOf(0);
  const kept = largestFitting(0, edges.length - 1, (count) =>
    fits(build(1, edges.slice(0, count), edges.length - count)),
  );
  return build(1, edges.slice(0, kept), edges.length - kept);
}

/**
 * The references of a declaration's binding or of one of its parameters,
 * from the project reference analysis the operations use. Counts
 * are complete; each list's site lines stop at their cap, or earlier when the result bound is
 * reached, grouped by module.
 */
function referencesOf(
  prepared: Prepared,
  request: Extract<ApplicationReadRequestV1, { view: "references" }>,
  fits: (result: ApplicationReferencesV1) => boolean,
): ApplicationProjectionReadResultV1 | ApplicationReferencesV1 {
  const { node, parameter } = request;
  if (
    prepared.projection.details[node] === undefined &&
    prepared.projection.members[node] === undefined
  )
    return missingNode(prepared, node);
  const parts = parseApplicationNodeIdV1(node);
  let target: { readonly module: string; readonly name: string; readonly statement?: number };
  if (parts?.form === "collection") {
    const declaration = prepared.source.collections.get(parts.name);
    if (declaration?.name === undefined) {
      return refusal(
        "KST_SOURCE_REQUEST_INVALID",
        `${node} is declared without a binding, so it has no references to read; bind it with a const`,
        "fix-source-request",
        {
          component: "application_read",
          reason: "request-shape",
          field: "node",
          expected: "a node declared with a name",
        },
      );
    }
    target = { module: declaration.path, name: declaration.name, statement: declaration.index };
  } else if (parts?.form === "decl") {
    const module = prepared.projection.modules.get(parts.stem);
    if (module === undefined) return missingNode(prepared, node);
    target = { module, name: parts.name };
  } else {
    return missingNode(prepared, node);
  }
  const read = nfReferenceReadV1({
    files: prepared.source.norm.files,
    ...target,
    ...(parameter === undefined ? {} : { parameter }),
  });
  if (read.kind === "refused") {
    return read.reason === "missing"
      ? missingNode(prepared, node)
      : refusal("KST_SOURCE_REQUEST_INVALID", `${node}: ${read.message}`, "fix-source-request", {
          component: "application_read",
          reason: "request-shape",
          field: read.field,
          expected:
            read.field === "parameter"
              ? "a parameter of the declared function or component"
              : "a node that declares a binding",
        });
  }
  const list = <S extends { readonly path: string }>(
    sites: readonly S[],
    shown: number,
  ): ApplicationReferenceListV1<Omit<S, "path">> => {
    const modules: { path: string; sites: Omit<S, "path">[] }[] = [];
    for (const { path, ...site } of sites.slice(0, shown)) {
      if (modules.at(-1)?.path === path) modules.at(-1)!.sites.push(site);
      else modules.push({ path, sites: [site] });
    }
    return { count: sites.length, omitted: sites.length - Math.min(shown, sites.length), modules };
  };
  const caps = APPLICATION_REFERENCE_LINE_CAPS_V1;
  const build = (lines: number): ApplicationReferencesV1 => ({
    outcome: "references",
    node,
    name: read.name,
    ...(read.parameter === undefined ? {} : { parameter: read.parameter }),
    proven: list(read.sites, Math.min(lines, caps.proven)),
    unproven: list(read.unproven, Math.min(lines, caps.unproven)),
  });
  const whole = build(caps.proven);
  return fits(whole)
    ? whole
    : build(largestFitting(0, caps.proven - 1, (lines) => fits(build(lines))));
}

/**
 * The attachment anchors of a declaration node's elements:
 * every element the node holds, its instance members' included, asked of the host's support tables.
 * With attachment hooks off the port throws KST_ATTACHMENT_HOOKS_OFF, and the read answers the node's first
 * `{node}` page with that diagnostic; any other throw refuses the read.
 */
async function attachmentsOf(
  prepared: Prepared,
  basis: SourceTargetBasisV1,
  request: Extract<ApplicationReadRequestV1, { view: "attachments" }>,
  anchors:
    | ((
        elements: readonly Pick<ApplicationElementSiteV1, "address">[],
      ) => Promise<ApplicationAttachmentFactsV1>)
    | undefined,
  fits: (result: ApplicationNodeDetailV1) => boolean,
): Promise<ApplicationProjectionReadResultV1 | ApplicationAttachmentsV1 | ApplicationNodeDetailV1> {
  const { node } = request;
  const material = prepared.projection.details[prepared.projection.members[node]?.root ?? node];
  if (material === undefined) return missingNode(prepared, node);
  if (anchors === undefined) throw new Error("The application read has no attachment facts port");
  let facts: ApplicationAttachmentFactsV1;
  try {
    facts = await anchors(material.elements ?? []);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "KST_ATTACHMENT_HOOKS_OFF") throw error;
    const { code, fault, message, repair } = error as Error & GateDiagnostic;
    return detailOf(prepared, basis, { node }, 0, fits, [{ code, fault, message, repair }]);
  }
  return { outcome: "attachments", node, ...facts };
}

/** A detail request's scope: its node and the lists it requests. */
const detailScope = ({
  view: _view,
  cursor: _cursor,
  ...scope
}: Extract<ApplicationReadRequestV1, { view: "detail" }>): ApplicationNodeScopeV1 => scope;

/** A cursor of this basis past its list's end: no result gave it. */
const cursorOutOfRange = () =>
  refusal(
    "KST_SOURCE_REQUEST_INVALID",
    "cursor must be copied whole from the continuation of an application_read result",
    "fix-source-request",
    {
      component: "application_read",
      reason: "request-shape",
      field: "cursor",
      expected: "a continuation's cursor",
    },
  );

export function createApplicationProjectionReadV1(
  options: {
    /** The derivation; tests count its calls. */
    readonly derive?: (input: ApplicationProjectionDerivationInputV1) => ApplicationProjectionV1;
  } = {},
): ApplicationProjectionReadV1 {
  const derive = options.derive ?? deriveApplicationProjectionV1;
  /** The latest basis's projection per target. */
  const cache = new Map<string, Prepared>();
  /**
   * The prepared projection at the basis the coordinator observes for `from`: the cached entry
   * when the basis is unchanged, else one derivation. `stale` refuses a cursor of another basis
   * once the basis is observed, before anything is built.
   */
  const preparedAt = async (
    target: SourceTargetV1,
    coordinator: Pick<SourceTargetAuthoringCoordinatorV1, "applicationProjectionInputs">,
    from: ApplicationProjectionReaderV1,
    stale?: (basisId: `b3:${string}`) => boolean,
  ): Promise<
    | {
        readonly kind: "prepared";
        readonly prepared: Prepared;
        readonly basis: SourceTargetBasisV1;
        readonly draft: SourceTargetDraftV1 | undefined;
      }
    | Refused
  > => {
    const key = canonicalJsonText(target);
    // The entry the coordinator's check accepted, taken then, so a later read of another basis cannot replace it.
    let hit: Prepared | undefined;
    let staleCursor = false;
    const inputs = await coordinator.applicationProjectionInputs(from, (basis) => {
      const basisId = applicationCursorBasisIdV1(basis);
      if (stale?.(basisId) === true) return (staleCursor = true);
      const entry = cache.get(key);
      if (entry?.basisId !== basisId) return false;
      hit = entry;
      return true;
    });
    if (inputs.kind === "refused") return inputs;
    if (staleCursor) {
      return refusal(
        "KST_SOURCE_TARGET_STALE",
        "This cursor was returned at another basis; read the application again for a current one",
        "reread-source-basis",
        { reason: "projection-cursor-stale" },
      );
    }
    if (inputs.kind === "reused") {
      if (hit === undefined)
        throw new Error("application projection reuse returned no cached projection");
      return { kind: "prepared", prepared: hit, basis: inputs.basis, draft: inputs.draft };
    }
    const { snapshot, collections, catalog } = inputs.inputs;
    const { norm } = snapshot;
    const facts = targetSourceFactsV1(snapshot);
    if (facts === undefined)
      throw new Error("An accepted application snapshot has no source facts");
    const routing = snapshotRoutingV1(snapshot);
    const prepared = prepare(
      snapshot.basis,
      derive({
        facts,
        norm,
        collections,
        ...(catalog === undefined ? {} : { catalog }),
        ...(routing === undefined ? {} : { routing }),
      }),
      {
        norm,
        collections: new Map(
          collections.map((collection) => [collection.name, collection.declaration]),
        ),
      },
    );
    cache.set(key, prepared);
    return { kind: "prepared", prepared, basis: snapshot.basis, draft: inputs.inputs.draft };
  };
  const reader: ApplicationProjectionReadV1 = {
    async graph({ target, coordinator, from }) {
      const at = await preparedAt(target, coordinator, from);
      if (at.kind === "refused") return at;
      return Object.freeze({
        kind: "read",
        basis: at.basis,
        ...(at.draft === undefined ? {} : { draft: at.draft }),
        graph: at.prepared.graph,
        areaDiagnostics: at.prepared.projection.areas.diagnostics,
      });
    },
    async read({ target, coordinator, from, request, attachmentAnchors }) {
      const at = await preparedAt(
        target,
        coordinator,
        from,
        (basisId) =>
          "cursor" in request && request.cursor !== undefined && request.cursor.basis !== basisId,
      );
      if (at.kind === "refused") return at;
      const { prepared, basis, draft } = at;
      const envelope = { target, basis, draftBasis: basis, draft: draft ?? CLEAN_DRAFT };
      const fits = (result: ApplicationReadResultV1) => {
        try {
          jsonDomainMcpResultV1(applicationReadToolResultV1(envelope, result));
          return true;
        } catch (error) {
          if (error instanceof AuthoringResultBoundError) return false;
          throw error;
        }
      };
      const offset = "cursor" in request ? (request.cursor?.offset ?? 0) : 0;
      const served =
        request.view === "overview"
          ? overviewOf(prepared, basis, fits)
          : request.view === "references"
            ? referencesOf(prepared, request, fits)
            : request.view === "attachments"
              ? await attachmentsOf(prepared, basis, request, attachmentAnchors, fits)
              : request.view === "detail"
                ? detailOf(prepared, basis, detailScope(request), offset, fits)
                : request.view === "list"
                  ? listOf(prepared, basis, request.kind, offset, fits)
                  : areaPageOf(
                      prepared,
                      basis,
                      request.view === "area" ? { area: request.area } : { unassigned: true },
                      offset,
                      fits,
                    );
      if (!("outcome" in served)) return served;
      return Object.freeze({
        kind: "read",
        basis,
        ...(draft === undefined ? {} : { draft }),
        result: served,
      });
    },
  };
  return Object.freeze(reader);
}
