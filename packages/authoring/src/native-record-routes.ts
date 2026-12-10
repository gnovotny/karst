/**
 * Record routes: a route object may declare the collection whose records it shows,
 * `{ path: "/people/:id", component: PeoplePage, info: { record: "people" } }`.
 *
 * This module is the one reader of `info.record`. `nativeRouteRecordV1` reads one route object;
 * `nativeRecordRouteRowsV1` lists every route row that declares one with its full paths and
 * component; `nativeRecordRouteDiagnosticsV1` is the admission check over a whole revision,
 * hand-written routes included (blueprint links plan B2):
 *
 * - KST_ROUTE_RECORD_NOT_STATIC: `info` or `info.record` is not a literal the gate can read;
 * - KST_ROUTE_RECORD_PATH_INVALID: a full path without exactly one required parameter, or whose
 *   parameter is neither `:id` nor a unique text field of the collection (`/recipes/:slug`);
 * - KST_ROUTE_RECORD_UNKNOWN_COLLECTION: no collection of the revision has that name (also after the collection is removed);
 * - KST_ROUTE_RECORD_MISMATCH: the route's component is a RecordPage catalog instance whose `collection` fill differs.
 *
 * A route without `info.record` is not checked: it stays unlinked.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  entityStatementFromNorm,
  nativeFactsViewV1,
  type NativeDeclaredRouteRowV1,
  type NativeFactsProjectV1,
  type NativeResolvedRouteV1,
  type NativeRouteAnchorV1,
  type NativeRouteProjectionV1,
  type NativeTargetV1,
} from "@karst/nf-transform";
import { routeFullPathV1, routeRecordParamV1 } from "@karst/nf-transform/nf-operations";
import {
  declarationLocalNames,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  nodeAtPath,
  type DeclNode,
  type NormNode,
} from "@karst/nf-core";
import { Instance, MethodProp, ObjectLit, Prop, StrLit } from "@karst/nf-core/nodes";

/** What a route object's `info.record` holds. `non-literal`: something the gate cannot read statically. */
export type NativeRouteRecordV1 =
  | { readonly kind: "none" }
  | { readonly kind: "literal"; readonly record: string }
  | { readonly kind: "non-literal" };

const NONE: NativeRouteRecordV1 = Object.freeze({ kind: "none" });
const NON_LITERAL: NativeRouteRecordV1 = Object.freeze({ kind: "non-literal" });

/** A keyed member's key; undefined for a spread or a computed key. */
function memberKey(member: NormNode): string | undefined {
  return Prop.is(member)
    ? Prop.key(member)
    : MethodProp.is(member)
      ? MethodProp.key(member)
      : undefined;
}

/**
 * The `info.record` of the route object literal at `occurrence` of `module`. A route object
 * without an `info` key has none. `info` must be an object literal whose members are all keyed (a
 * spread could carry `record`); its last `record` must be a string literal.
 */
export function nativeRouteRecordV1(
  module: NormNode,
  occurrence: readonly number[],
): NativeRouteRecordV1 {
  const object = nodeAtPath(module, occurrence);
  if (object === undefined || !ObjectLit.is(object)) return NONE;
  const info = ObjectLit.properties(object)
    .filter((member) => memberKey(member) === "info")
    .at(-1);
  if (info === undefined) return NONE;
  if (!Prop.is(info)) return NON_LITERAL;
  const value = Prop.value(info);
  if (!ObjectLit.is(value)) return NON_LITERAL;
  const members = ObjectLit.properties(value);
  if (members.some((member) => memberKey(member) === undefined)) return NON_LITERAL;
  const record = members.filter((member) => memberKey(member) === "record").at(-1);
  if (record === undefined) return NONE;
  if (!Prop.is(record)) return NON_LITERAL;
  const literal = Prop.value(record);
  return StrLit.is(literal)
    ? Object.freeze({ kind: "literal", record: StrLit.value(literal) })
    : NON_LITERAL;
}

/**
 * The `info.record` of a file route's configuration: `nativeRouteRecordV1`
 * over its object literal. A configuration that is not one object literal (an unread
 * `defineFileRoute` argument) could carry `info.record`, so it reads as non-literal.
 */
export function nativeFileRouteRecordV1(
  module: NormNode,
  occurrence: readonly number[],
): NativeRouteRecordV1 {
  const object = nodeAtPath(module, occurrence);
  return object !== undefined && ObjectLit.is(object)
    ? nativeRouteRecordV1(module, occurrence)
    : NON_LITERAL;
}

/**
 * The collection a route object declares itself the list page of: the last `info.list` member of
 * its last `info`, when both are plain and the value is a string literal. Anything else declares
 * none, and the route is no list page for `listHref`; nothing refuses it.
 */
export function nativeRouteListV1(
  module: NormNode,
  occurrence: readonly number[],
): string | undefined {
  const object = nodeAtPath(module, occurrence);
  if (object === undefined || !ObjectLit.is(object)) return undefined;
  const info = ObjectLit.properties(object)
    .filter((member) => memberKey(member) === "info")
    .at(-1);
  const value = info !== undefined && Prop.is(info) ? Prop.value(info) : undefined;
  if (value === undefined || !ObjectLit.is(value)) return undefined;
  const list = ObjectLit.properties(value)
    .filter((member) => memberKey(member) === "list")
    .at(-1);
  const literal = list !== undefined && Prop.is(list) ? Prop.value(list) : undefined;
  return literal !== undefined && StrLit.is(literal) && StrLit.value(literal) !== ""
    ? StrLit.value(literal)
    : undefined;
}

/** A route row that declares `info.record`. */
export interface NativeRecordRouteRowV1 {
  /** The route object literal. */
  readonly at: NativeRouteAnchorV1;
  /** Its full paths; a route object shared by several parents has one per parent. */
  readonly fullPaths: readonly string[];
  readonly record: Exclude<NativeRouteRecordV1, { readonly kind: "none" }>;
  readonly component: NativeTargetV1 | null;
}

interface Row {
  readonly modulePath: string;
  readonly row: NativeResolvedRouteV1;
}

const anchorKey = (at: NativeRouteAnchorV1): string => `${at.path}\0${at.occurrence.join(".")}`;

/**
 * Every resolved route row of `project` that declares `info.record`, in module and route order.
 * Rows whose path is not one static string have no full path here; Router admission refuses them.
 */
export function nativeRecordRouteRowsV1(
  project: NativeFactsProjectV1,
  /** The shared route projection of `project` (`nativeRouteProjectionV1`). */
  projection: NativeRouteProjectionV1,
): readonly NativeRecordRouteRowV1[] {
  const view = nativeFactsViewV1(project);
  if (projection.owner?.kind === "file-routes") {
    // A file route has one full path and names its configuration object, if it declares one.
    const records: NativeRecordRouteRowV1[] = [];
    for (const { source, row } of projection.rows) {
      if (source.kind !== "file" || row.kind !== "file-route" || source.config === null) continue;
      const module = view.moduleAt(source.config.path);
      const record =
        module === undefined
          ? NON_LITERAL
          : nativeFileRouteRecordV1(module, source.config.occurrence);
      if (record.kind === "none") continue;
      records.push(
        Object.freeze({
          at: source.config,
          record,
          component: row.component,
          fullPaths: Object.freeze([row.fullPath]),
        }),
      );
    }
    return Object.freeze(records);
  }
  const rows: Row[] = (projection.rows as readonly NativeDeclaredRouteRowV1[]).flatMap((route) =>
    route.row.kind === "route"
      ? [{ modulePath: route.modulePath, row: route.row as NativeResolvedRouteV1 }]
      : [],
  );
  const byAnchor = new Map<string, Row[]>();
  for (const route of rows)
    byAnchor.set(anchorKey(route.row.at), [
      ...(byAnchor.get(anchorKey(route.row.at)) ?? []),
      route,
    ]);
  const paths = new Map<Row, readonly string[]>();
  const visiting = new Set<Row>();
  const fullPaths = (route: Row): readonly string[] => {
    const known = paths.get(route);
    if (known !== undefined) return known;
    // Router admission owns unresolved paths, absent parents and cycles.
    if (route.row.routePath === null || visiting.has(route)) return [];
    visiting.add(route);
    const parent = route.row.parent;
    const parents =
      parent === null
        ? undefined
        : (byAnchor.get(anchorKey(parent)) ?? []).filter(
            (candidate) =>
              candidate.modulePath === route.modulePath &&
              candidate.row.call.join(".") === route.row.call.join("."),
          );
    const bases = parents === undefined ? [""] : parents.flatMap(fullPaths);
    const result = [...new Set(bases.map((base) => routeFullPathV1(base, route.row.routePath!)))];
    visiting.delete(route);
    paths.set(route, result);
    return result;
  };
  const records: NativeRecordRouteRowV1[] = [];
  const seen = new Set<string>();
  for (const route of rows) {
    const key = anchorKey(route.row.at);
    const module = view.moduleAt(route.row.at.path);
    const record =
      module === undefined ? NONE : nativeRouteRecordV1(module, route.row.at.occurrence);
    if (record.kind === "none") continue;
    const routes = byAnchor.get(key)!;
    // One route object is one row here, whatever number of parents reach it.
    if (seen.has(key)) continue;
    seen.add(key);
    records.push(
      Object.freeze({
        at: route.row.at,
        record,
        component: route.row.component,
        fullPaths: Object.freeze([...new Set(routes.flatMap(fullPaths))]),
      }),
    );
  }
  return Object.freeze(records);
}

/** The `collection` fill of the RecordPage catalog instance a component target names, if it names one. */
function recordPageCollection(
  project: NativeFactsProjectV1,
  target: NativeTargetV1 | null,
): string | null | undefined {
  if (target?.kind !== "decl" || target.within.length !== 0) return undefined;
  const module = project.files.find((file) => file.path === target.key.modulePath)?.module.nf;
  const declaration =
    module === undefined
      ? undefined
      : moduleStatements(module).find((statement) =>
          declarationLocalNames(statement as DeclNode).includes(target.key.localName),
        );
  const marker = declaration === undefined ? undefined : instanceMetadataV1(declaration);
  if (marker === undefined || !Instance.is(marker)) return undefined;
  const record = instanceRecordFromNodeV1(marker);
  if (record.item !== "library:RecordPage") return undefined;
  const fill = record.fills.collection as
    | { readonly kind?: unknown; readonly value?: unknown }
    | null
    | undefined;
  return typeof fill === "object" &&
    fill !== null &&
    fill.kind === "literal" &&
    typeof fill.value === "string"
    ? fill.value
    : null;
}

export interface NativeRecordRouteDiagnosticV1 {
  readonly code:
    | "KST_ROUTE_RECORD_NOT_STATIC"
    | "KST_ROUTE_RECORD_UNKNOWN_COLLECTION"
    | "KST_ROUTE_RECORD_PATH_INVALID"
    | "KST_ROUTE_RECORD_MISMATCH";
  readonly fault: "user";
  readonly message: string;
  /** The module holding the route object. */
  readonly file: string;
  readonly repair: Readonly<{
    id: "fix-route-record" | "retarget-route-record";
    params: Readonly<Record<string, string | readonly string[]>>;
  }>;
}

function diagnostic(
  code: NativeRecordRouteDiagnosticV1["code"],
  message: string,
  file: string,
  id: NativeRecordRouteDiagnosticV1["repair"]["id"],
  params: Readonly<Record<string, string | readonly string[]>>,
): NativeRecordRouteDiagnosticV1 {
  return Object.freeze({
    code,
    fault: "user",
    message,
    file,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
}

/** The B2 checks over every route of `project` that declares `info.record`; one diagnostic per route at most. */
export function nativeRecordRouteDiagnosticsV1(
  project: NativeFactsProjectV1,
  projection: NativeRouteProjectionV1,
): readonly NativeRecordRouteDiagnosticV1[] {
  const rows = nativeRecordRouteRowsV1(project, projection);
  if (rows.length === 0) return Object.freeze([]);
  const statements = new Map(
    project.files.flatMap((file) =>
      moduleStatements(file.module.nf).flatMap((statement) => {
        const entity = entityStatementFromNorm(statement);
        return entity === null ? [] : [[entity.name, entity] as const];
      }),
    ),
  );
  const collections = [...statements.keys()].sort(canonicalBytewiseCompare);
  const diagnostics: NativeRecordRouteDiagnosticV1[] = [];
  for (const row of rows) {
    // A route without a static full path is refused by Router admission with its own code.
    if (row.fullPaths.length === 0) continue;
    const file = row.at.path;
    const path = row.fullPaths[0]!;
    if (row.record.kind === "non-literal") {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RECORD_NOT_STATIC",
          `route ${path}: info.record must be a string literal in an info object literal`,
          file,
          "fix-route-record",
          { path, reason: "non-literal" },
        ),
      );
      continue;
    }
    const record = row.record.record;
    const wrong = row.fullPaths.find((fullPath) => routeRecordParamV1(fullPath) === undefined);
    if (wrong !== undefined) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RECORD_PATH_INVALID",
          `route ${wrong} declares info.record ${JSON.stringify(record)}, but it does not have exactly one required parameter`,
          file,
          "fix-route-record",
          { path: wrong, reason: "path", record },
        ),
      );
      continue;
    }
    const entity = statements.get(record);
    // The parameter is the id or a unique text field: one value names one record.
    const unkeyed =
      entity === undefined
        ? undefined
        : row.fullPaths.find((fullPath) => {
            const param = routeRecordParamV1(fullPath)!;
            const spec = entity.fields[param];
            return param !== "id" && (spec?.type.kind !== "string" || spec.unique !== true);
          });
    if (unkeyed !== undefined) {
      const param = routeRecordParamV1(unkeyed)!;
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RECORD_PATH_INVALID",
          `route ${unkeyed} declares info.record ${JSON.stringify(record)}, but its parameter :${param} is neither :id nor a unique text field of ${record}`,
          file,
          "fix-route-record",
          { path: unkeyed, reason: "key-field", record, param },
        ),
      );
      continue;
    }
    if (entity === undefined) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RECORD_UNKNOWN_COLLECTION",
          `route ${path} declares info.record ${JSON.stringify(record)}, which no collection declares`,
          file,
          "retarget-route-record",
          { path, record, collections },
        ),
      );
      continue;
    }
    const collection = recordPageCollection(project, row.component);
    if (collection !== undefined && collection !== record) {
      diagnostics.push(
        diagnostic(
          "KST_ROUTE_RECORD_MISMATCH",
          `route ${path} declares info.record ${JSON.stringify(record)}, but its RecordPage shows ${collection === null ? "a collection that is not a literal" : JSON.stringify(collection)}`,
          file,
          "fix-route-record",
          { path, reason: "record-page", record, ...(collection === null ? {} : { collection }) },
        ),
      );
    }
  }
  return Object.freeze(diagnostics);
}
