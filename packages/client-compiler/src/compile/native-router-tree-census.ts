import { isProxy } from "node:util/types";
import { type NormProject } from "@karst/nf-transform";
import { resolveSpecifier, moduleStatements, nodeAtPath } from "@karst/nf-core";
import { declarationLocalNames } from "@karst/nf-core";
import { Call, Ident } from "@karst/nf-core/nodes";
import { canonicalBytewiseCompare } from "@karst/crypto";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import type { SlotId } from "@karst/atlas";

import {
  ClientCompileError,
  type AdmittedNativeRouterTreeProjection,
  type NativeQueryRosterEntryInput,
  type NativeRouterPreloadCallEmissionInput,
  type NativeRouterQueryCensusInput,
  type NativeRouterQueryReferenceEmissionInput,
  type NativeRouterTreeProjectionInput,
} from "./contracts";
import { resolveClientEntry } from "./client-entry";

function refuse(detail: string, slot: SlotId = "<project>" as SlotId): never {
  throw new ClientCompileError(
    slot,
    "transform",
    `native Router tree projection refused: ${detail}`,
  );
}

function plain(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || isProxy(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function closed(value: unknown, keys: readonly string[]): boolean {
  return (
    plain(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function dense(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    !isProxy(value) &&
    value.every((_row, index) => Object.hasOwn(value, index))
  );
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/u.test(value);
}

function rosterKey(row: NativeQueryRosterEntryInput): string {
  return JSON.stringify([
    row.queryUseSiteId,
    row.queryId,
    row.queryVersion,
    row.ownerRouteIds,
    row.arguments,
    row.settlement,
  ]);
}

function equalRoster(
  left: readonly NativeQueryRosterEntryInput[],
  right: readonly NativeQueryRosterEntryInput[],
): boolean {
  const a = left.map(rosterKey).sort();
  const b = right.map(rosterKey).sort();
  return a.length === b.length && a.every((row, index) => row === b[index]);
}

function projectSlots(project: NormProject): ReadonlySet<SlotId> {
  const slots = new Set<SlotId>();
  for (const file of project.files) {
    if (file.nf.kind !== "Module") continue;
    for (const declaration of moduleStatements(file.nf)) {
      for (const name of declarationLocalNames(declaration)) {
        slots.add(`${file.path}#${name}` as SlotId);
      }
    }
  }
  return slots;
}

function occurrenceIndices(value: string): readonly number[] | null {
  if (!/^root(?:\.(?:0|[1-9]\d*))*$/u.test(value)) return null;
  return value === "root" ? [] : value.slice("root.".length).split(".").map(Number);
}

function exactPreloadCall(
  project: NormProject,
  row: NativeRouterPreloadCallEmissionInput,
): boolean {
  const owners = project.files.flatMap((file) =>
    moduleStatements(file.nf).flatMap((declaration, index) =>
      declarationLocalNames(declaration).some((name) => `${file.path}#${name}` === row.ownerSlot)
        ? [{ file, declaration, index }]
        : [],
    ),
  );
  if (owners.length !== 1) return false;
  const owner = owners[0]!;
  const indices = occurrenceIndices(row.sourceUse.occurrencePath);
  if (
    row.sourceUse.role !== "call" ||
    row.sourceUse.path !== owner.file.path ||
    indices === null ||
    indices[0] !== owner.index
  )
    return false;
  const call = nodeAtPath(owner.file.nf, indices);
  const callee = call !== undefined && Call.is(call) ? Call.callee(call) : undefined;
  if (callee === undefined || !Ident.is(callee)) return false;
  const local = Ident.name(callee);
  if (owner.file.path === row.queryModulePath && local === row.queryExportName) return true;
  const knownPaths = new Set(project.files.map((file) => file.path));
  return owner.file.imports.some(
    (binding) =>
      binding.local === local &&
      binding.imported === row.queryExportName &&
      resolveSpecifier(owner.file.path, binding.specifier, knownPaths) === row.queryModulePath,
  );
}

function admitQueryReferenceRows(
  census: NativeRouterQueryCensusInput,
  rows: readonly NativeRouterQueryReferenceEmissionInput[],
  required: NativeRouterQueryCensusInput["queries"],
): readonly NativeRouterQueryReferenceEmissionInput[] {
  if (!dense(rows)) refuse("query-reference emission roster is malformed or duplicated");
  const queryRows = new Map(census.queries.map((query) => [query.queryId, query] as const));
  const referenceRows = new Set<string>();
  for (const reference of rows) {
    if (
      !closed(reference, [
        "querySiteId",
        "queryId",
        "queryVersion",
        "sourceServerReferenceId",
        "modulePath",
        "exportName",
        ...(Object.hasOwn(reference, "declarationOccurrencePath")
          ? ["declarationOccurrencePath"]
          : []),
        "routerKey",
        "contract",
      ]) ||
      !text(reference.querySiteId) ||
      !text(reference.queryId) ||
      !text(reference.queryVersion) ||
      !text(reference.sourceServerReferenceId) ||
      !text(reference.modulePath) ||
      !text(reference.exportName) ||
      typeof reference.routerKey !== "string" ||
      reference.routerKey.length === 0 ||
      referenceRows.has(reference.queryId)
    )
      refuse("query-reference emission roster is malformed or duplicated");
    const query = queryRows.get(reference.queryId);
    if (
      query === undefined ||
      query.declarationId !== reference.querySiteId ||
      query.queryVersion !== reference.queryVersion ||
      query.sourceServerReferenceId !== reference.sourceServerReferenceId ||
      query.modulePath !== reference.modulePath ||
      query.exportName !== reference.exportName ||
      query.declarationOccurrencePath !== reference.declarationOccurrencePath ||
      query.routerKey !== reference.routerKey
    )
      refuse("query-reference emission disagrees with the admitted query census");
    referenceRows.add(reference.queryId);
  }
  if (required.some((query) => !referenceRows.has(query.queryId))) {
    refuse("query-reference emission roster is incomplete");
  }
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        querySiteId: row.querySiteId,
        queryId: row.queryId,
        queryVersion: row.queryVersion,
        sourceServerReferenceId: row.sourceServerReferenceId,
        modulePath: row.modulePath,
        exportName: row.exportName,
        ...(row.declarationOccurrencePath === undefined
          ? {}
          : { declarationOccurrencePath: row.declarationOccurrencePath }),
        routerKey: row.routerKey,
        contract: Object.freeze({ ...row.contract }),
      }),
    ),
  );
}

/**
 * Admit the query-reference rows of a route-less owner's own query
 * declarations (`required`). They are the owner's rows of the Router tree's
 * query-reference emission, so they join the owner census exactly as the
 * tree's rows do; the owner needs no other part of the tree.
 */
export function admitNativeQueryReferences(
  census: NativeRouterQueryCensusInput,
  rows: readonly NativeRouterQueryReferenceEmissionInput[],
  ownerPaths: ReadonlySet<string>,
): readonly NativeRouterQueryReferenceEmissionInput[] {
  try {
    if (rows.some((row) => !plain(row) || !ownerPaths.has(row.modulePath))) {
      refuse("query-reference row does not name the compiled owner");
    }
    return admitQueryReferenceRows(
      census,
      rows,
      census.queries.filter((query) => ownerPaths.has(query.modulePath)),
    );
  } catch (cause) {
    if (cause instanceof ClientCompileError) throw cause;
    return refuse("query-reference rows could not be snapshotted");
  }
}

/**
 * A file-routes owner's generated manifest rows: the bound structure names exactly the route
 * roster (ids, parents, paths), its root is the synthetic outlet, and each page names a component
 * slot, held by the Router declaration, and its configuration's declaration slot.
 */
function admitFilePages(
  owner: Extract<
    NativeRouterTreeProjectionInput["emission"]["owner"],
    { readonly kind: "file-routes" }
  >,
  input: NativeRouterTreeProjectionInput,
  routes: ReadonlyMap<string, NativeRouterTreeProjectionInput["routes"][number]>,
  slots: ReadonlySet<SlotId>,
): void {
  const filePages = input.emission.filePages;
  if (!closed(filePages, ["structure", "pages"]) || !dense(filePages!.pages))
    refuse("file pages emission is malformed");
  const { structure, pages } = filePages!;
  if (
    !closed(structure, [
      "revision",
      "rootId",
      "directory",
      "pages",
      "structureVersion",
      "routes",
    ]) ||
    !dense(structure.routes) ||
    structure.revision !== 1 ||
    structure.pages !== "files" ||
    structure.rootId !== owner.rootId ||
    structure.directory !== owner.directory ||
    structure.structureVersion !== owner.structureVersion ||
    structure.routes.length !== routes.size ||
    structure.routes.length !== pages.length + 1 ||
    input.emission.components.length !== pages.length
  ) {
    refuse("file pages structure does not name the route roster");
  }
  for (const [index, row] of structure.routes.entries()) {
    const route = routes.get(row.routeId);
    if (
      !closed(row, ["routeId", "parentId", "role", "file", "path", "fullPath", "config"]) ||
      route === undefined ||
      route.pathContract !== row.path ||
      (route.parentRouteId ?? null) !== row.parentId ||
      (index === 0) !== (row.role === "outlet")
    ) {
      refuse("file pages structure disagrees with the route roster", row.routeId);
    }
    if (index === 0) continue;
    const page = pages[index - 1]!;
    const component = input.emission.components[index - 1]!;
    if (
      !closed(page, ["routeId", "component", "config"]) ||
      page.routeId !== row.routeId ||
      !slots.has(page.component) ||
      (page.config !== null && (!row.config || !slots.has(page.config))) ||
      component.slot !== page.component ||
      component.containerSlot !== owner.routerSlot ||
      component.localName !== null
    ) {
      refuse("file page has no exact component or configuration slot", row.file);
    }
  }
}

/**
 * Admit the service-owned route/read roster projection at the client boundary. This gate
 * checks the closed tree/read/roster sets and their exact query-census join;
 * normalized route/component correspondence is checked immediately before
 * this admission in `client-input.ts`.
 */
export function admitNativeRouterTreeProjection(
  project: NormProject,
  census: NativeRouterQueryCensusInput,
  input: NativeRouterTreeProjectionInput,
  preferredModule: string | undefined,
  /** The admission configuration's `routing`: file pages are never the client entry. */
  routing: RoutingConfigurationV1 | undefined,
): AdmittedNativeRouterTreeProjection {
  try {
    const emissionKeys = [
      "syntheticRoot",
      "owner",
      "queryReferences",
      "authoredRouteSourceSlots",
      "authoredPreloadOwnerSlots",
      "preloadCalls",
      "components",
      ...(plain(input.emission) && Object.hasOwn(input.emission, "filePages") ? ["filePages"] : []),
    ];
    if (
      !plain(input) ||
      !closed(input.emission, emissionKeys) ||
      typeof input.emission.syntheticRoot !== "boolean"
    ) {
      refuse("projection shape is not closed");
    }
    if (
      !dense(input.routes) ||
      !dense(input.reads) ||
      !dense(input.activeView) ||
      !dense(input.serverPreloadRoster) ||
      !dense(input.clientQueryRoster) ||
      !dense(input.emission.queryReferences) ||
      !dense(input.emission.authoredRouteSourceSlots) ||
      !dense(input.emission.authoredPreloadOwnerSlots) ||
      !dense(input.emission.preloadCalls) ||
      !dense(input.emission.components)
    )
      refuse("projection collections are not dense");
    if (!equalRoster(input.serverPreloadRoster, input.clientQueryRoster)) {
      refuse("server/client query rosters disagree");
    }

    const routes = new Map<string, NativeRouterTreeProjectionInput["routes"][number]>();
    for (const route of input.routes) {
      if (
        !plain(route) ||
        !text(route.routeId) ||
        !(route.pathContract === "" || text(route.pathContract)) ||
        routes.has(route.routeId)
      ) {
        refuse("route roster is malformed or duplicated");
      }
      routes.set(route.routeId, route);
    }
    const roots = input.routes.filter((route) => route.parentRouteId === undefined);
    if (roots.length !== 1) refuse("route roster has no single root");
    for (const route of input.routes) {
      const seen = new Set<string>();
      let cursor: typeof route | undefined = route;
      while (cursor !== undefined) {
        if (seen.has(cursor.routeId)) refuse("route roster contains a cycle");
        seen.add(cursor.routeId);
        cursor = cursor.parentRouteId === undefined ? undefined : routes.get(cursor.parentRouteId);
        if (
          cursor === undefined &&
          route.parentRouteId !== undefined &&
          !seen.has(roots[0]!.routeId)
        ) {
          refuse("route roster names a missing parent");
        }
      }
    }

    const queryReferences = admitQueryReferenceRows(
      census,
      input.emission.queryReferences,
      census.queries,
    );
    const queryRows = new Map(census.queries.map((query) => [query.queryId, query] as const));

    const readIds = new Set<string>();
    const readPositions = new Set<string>();
    for (const read of input.reads) {
      if (!plain(read)) refuse("query-read roster is malformed or duplicated");
      const ownerRouteIds = Array.isArray(read.ownerRouteIds) ? read.ownerRouteIds : [];
      if (
        !text(read.queryUseSiteId) ||
        readIds.has(read.queryUseSiteId) ||
        // Only an ordinary-revalidation read has no owner route.
        (ownerRouteIds.length === 0) !== (read.settlement === "ordinary-revalidation") ||
        ownerRouteIds.some(
          (routeId, index) =>
            !text(routeId) ||
            !routes.has(routeId) ||
            (index > 0 && canonicalBytewiseCompare(ownerRouteIds[index - 1]!, routeId) >= 0),
        ) ||
        (read.settlement === "route-preload" && ownerRouteIds.length !== 1) ||
        !queryRows.has(read.queryId)
      )
        refuse("query-read roster is malformed or duplicated");
      const position = `${read.ownerId}\0${read.occurrence}`;
      if (readPositions.has(position)) refuse("query-read occurrence is duplicated");
      const query = queryRows.get(read.queryId)!;
      if (query.queryVersion !== read.queryVersion) refuse("query-read version disagrees");
      if (read.settlement !== "route-preload" && read.arguments.length !== 0) {
        refuse("non-preload read carries preload arguments");
      }
      readIds.add(read.queryUseSiteId);
      readPositions.add(position);
    }
    const expectedRoster = input.reads.map((read): NativeQueryRosterEntryInput => ({
      queryUseSiteId: read.queryUseSiteId,
      queryId: read.queryId,
      queryVersion: read.queryVersion,
      ownerRouteIds: read.ownerRouteIds,
      arguments: read.arguments,
      settlement: read.settlement,
    }));
    if (!equalRoster(expectedRoster, input.serverPreloadRoster)) {
      refuse("emitted roster is not the complete read roster");
    }
    const routePreloadReads = new Map(
      input.reads
        .filter((read) => read.settlement === "route-preload")
        .map((read) => [read.queryUseSiteId, read] as const),
    );
    const preloadCalls = new Set<string>();
    for (const call of input.emission.preloadCalls) {
      const read = routePreloadReads.get(call.queryUseSiteId);
      const query = queryRows.get(call.queryId);
      if (
        !closed(call, [
          "queryUseSiteId",
          "queryId",
          "queryVersion",
          "queryModulePath",
          "queryExportName",
          "ownerSlot",
          "sourceUse",
          "arguments",
        ]) ||
        !closed(call.sourceUse, ["path", "start", "end", "role", "occurrencePath"]) ||
        preloadCalls.has(call.queryUseSiteId) ||
        read === undefined ||
        query === undefined ||
        call.queryVersion !== read.queryVersion ||
        call.queryId !== read.queryId ||
        call.queryModulePath !== query.modulePath ||
        call.queryExportName !== query.exportName ||
        JSON.stringify(call.arguments) !== JSON.stringify(read.arguments) ||
        !exactPreloadCall(project, call)
      )
        refuse("route-preload emission has no exact canonical call", call.ownerSlot);
      preloadCalls.add(call.queryUseSiteId);
    }
    if (preloadCalls.size !== routePreloadReads.size) {
      refuse("route-preload emission roster is incomplete");
    }

    const parents = new Set(
      input.routes.flatMap((route) =>
        route.parentRouteId === undefined ? [] : [route.parentRouteId],
      ),
    );
    const leaves = new Set(
      input.routes.filter((route) => !parents.has(route.routeId)).map((route) => route.routeId),
    );
    for (const read of input.reads) {
      const occupiedLeaves = new Set<string>();
      for (const ownerRouteId of read.ownerRouteIds) {
        for (const leaf of leaves) {
          const chain = new Set<string>();
          let cursor: string | undefined = leaf;
          while (cursor !== undefined) {
            chain.add(cursor);
            cursor = routes.get(cursor)?.parentRouteId;
          }
          if (!chain.has(ownerRouteId)) continue;
          if (occupiedLeaves.has(leaf)) refuse("query read has multiple active owners");
          occupiedLeaves.add(leaf);
        }
      }
    }
    const expectedActive = new Set<string>();
    for (const leaf of leaves) {
      const chain = new Set<string>();
      let cursor: string | undefined = leaf;
      while (cursor !== undefined) {
        chain.add(cursor);
        cursor = routes.get(cursor)?.parentRouteId;
      }
      for (const read of input.reads) {
        if (
          read.settlement !== "ordinary-revalidation" &&
          read.ownerRouteIds.some((routeId) => chain.has(routeId))
        ) {
          expectedActive.add(`${leaf}\0${read.queryUseSiteId}`);
        }
      }
    }
    const active = new Set(
      input.activeView.map((row) => `${row.leafRouteId}\0${row.queryUseSiteId}`),
    );
    if (
      active.size !== input.activeView.length ||
      active.size !== expectedActive.size ||
      [...expectedActive].some((row) => !active.has(row))
    )
      refuse("active-view roster is incomplete or has extras");

    const slots = projectSlots(project);
    const authoredRouteSources = new Set<SlotId>();
    for (const sourceSlot of input.emission.authoredRouteSourceSlots) {
      if (!text(sourceSlot) || !slots.has(sourceSlot) || authoredRouteSources.has(sourceSlot)) {
        refuse("authored route source roster is malformed", sourceSlot);
      }
      authoredRouteSources.add(sourceSlot);
    }
    const authoredPreloadOwners = new Set<SlotId>();
    for (const ownerSlot of input.emission.authoredPreloadOwnerSlots) {
      if (!text(ownerSlot) || !slots.has(ownerSlot) || authoredPreloadOwners.has(ownerSlot)) {
        refuse("authored preload owner roster is malformed", ownerSlot);
      }
      authoredPreloadOwners.add(ownerSlot);
    }
    // The page-tree owner union: a generated root over the client entry, the authored
    // `createRouter` table, or the authored file-routes Router.
    const owner = input.emission.owner;
    if (!plain(owner) || !text(owner.rootId)) refuse("route emission has no owner");
    if (owner.kind === "generated-root") {
      if (
        !closed(owner, ["kind", "rootId", "entrySlot"]) ||
        !input.emission.syntheticRoot ||
        !text(owner.entrySlot) ||
        owner.entrySlot !== resolveClientEntry(project, preferredModule, routing).slot
      ) {
        refuse("generated route emission has no exact root contract");
      }
    } else if (owner.kind === "declaration") {
      if (
        !closed(owner, ["kind", "rootId", "call", "slot", "anchor"]) ||
        !plain(owner.call) ||
        !text(owner.call.path) ||
        !dense(owner.call.occurrence) ||
        !plain(owner.anchor) ||
        owner.anchor.path !== owner.call.path ||
        !dense(owner.anchor.occurrence)
      ) {
        refuse("authored route emission owner is malformed");
      }
      if (!slots.has(owner.slot)) {
        refuse("route emission owner has no exact project slot", owner.slot);
      }
    } else if (owner.kind === "file-routes") {
      if (
        !closed(owner, [
          "kind",
          "rootId",
          "directory",
          "anchor",
          "routerSlot",
          "structureVersion",
        ]) ||
        !plain(owner.anchor) ||
        !text(owner.anchor.path) ||
        !dense(owner.anchor.occurrence) ||
        !text(owner.structureVersion) ||
        !input.emission.syntheticRoot
      ) {
        refuse("file-routes emission owner is malformed");
      }
      if (!slots.has(owner.routerSlot))
        refuse("file-routes Router has no exact project slot", owner.routerSlot);
      admitFilePages(owner, input, routes, slots);
    } else {
      refuse(
        "route emission owner kind is not served",
        (owner as { readonly kind?: unknown }).kind as string,
      );
    }
    if (owner.kind !== "file-routes" && input.emission.filePages !== undefined)
      refuse("file pages without a file-routes owner");
    for (const component of input.emission.components) {
      if (
        !closed(component, ["localName", "containerSlot", "slot"]) ||
        (component.localName !== null && !text(component.localName)) ||
        !slots.has(component.containerSlot) ||
        !slots.has(component.slot)
      ) {
        refuse("route component emission has no exact project slot");
      }
    }

    return Object.freeze({
      emission: Object.freeze({
        syntheticRoot: input.emission.syntheticRoot,
        owner:
          owner.kind === "declaration"
            ? Object.freeze({
                kind: owner.kind,
                rootId: owner.rootId,
                call: Object.freeze({
                  path: owner.call.path,
                  occurrence: Object.freeze([...owner.call.occurrence]),
                }),
                slot: owner.slot,
                anchor: Object.freeze({
                  path: owner.anchor.path,
                  occurrence: Object.freeze([...owner.anchor.occurrence]),
                }),
              })
            : owner.kind === "file-routes"
              ? Object.freeze({
                  ...owner,
                  anchor: Object.freeze({
                    path: owner.anchor.path,
                    occurrence: Object.freeze([...owner.anchor.occurrence]),
                  }),
                })
              : Object.freeze({ ...owner }),
        ...(input.emission.filePages === undefined
          ? {}
          : {
              filePages: Object.freeze({
                structure: Object.freeze({
                  ...input.emission.filePages.structure,
                  routes: Object.freeze(
                    input.emission.filePages.structure.routes.map((row) =>
                      Object.freeze({ ...row }),
                    ),
                  ),
                }),
                pages: Object.freeze(
                  input.emission.filePages.pages.map((row) => Object.freeze({ ...row })),
                ),
              }),
            }),
        queryReferences,
        authoredRouteSourceSlots: Object.freeze([...input.emission.authoredRouteSourceSlots]),
        authoredPreloadOwnerSlots: Object.freeze([...input.emission.authoredPreloadOwnerSlots]),
        preloadCalls: Object.freeze(
          input.emission.preloadCalls.map((row) =>
            Object.freeze({
              queryUseSiteId: row.queryUseSiteId,
              queryId: row.queryId,
              queryVersion: row.queryVersion,
              queryModulePath: row.queryModulePath,
              queryExportName: row.queryExportName,
              ownerSlot: row.ownerSlot,
              sourceUse: Object.freeze({ ...row.sourceUse }),
              arguments: Object.freeze(
                row.arguments.map((argument) => Object.freeze({ ...argument })),
              ),
            }),
          ),
        ),
        components: Object.freeze(
          input.emission.components.map((row) =>
            Object.freeze({
              localName: row.localName,
              containerSlot: row.containerSlot,
              slot: row.slot,
            }),
          ),
        ),
      }),
      routes: Object.freeze(input.routes.map((row) => Object.freeze({ ...row }))),
      reads: Object.freeze(
        input.reads.map((row) =>
          Object.freeze({
            ...row,
            ownerRouteIds: Object.freeze([...row.ownerRouteIds]),
            arguments: Object.freeze(
              row.arguments.map((argument) => Object.freeze({ ...argument })),
            ),
          }),
        ),
      ),
      activeView: Object.freeze(input.activeView.map((row) => Object.freeze({ ...row }))),
      serverPreloadRoster: Object.freeze(
        input.serverPreloadRoster.map((row) =>
          Object.freeze({
            ...row,
            ownerRouteIds: Object.freeze([...row.ownerRouteIds]),
            arguments: Object.freeze(
              row.arguments.map((argument) => Object.freeze({ ...argument })),
            ),
          }),
        ),
      ),
      clientQueryRoster: Object.freeze(
        input.clientQueryRoster.map((row) =>
          Object.freeze({
            ...row,
            ownerRouteIds: Object.freeze([...row.ownerRouteIds]),
            arguments: Object.freeze(
              row.arguments.map((argument) => Object.freeze({ ...argument })),
            ),
          }),
        ),
      ),
    });
  } catch (cause) {
    if (cause instanceof ClientCompileError) throw cause;
    return refuse("projection could not be snapshotted");
  }
}
