import {
  hashCanonicalId,
  bytesToHex,
  canonicalBytewiseCompare,
  sha256,
  uvarint,
} from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import {
  isReleaseImageId,
  releaseImageIdOf,
  type ReleaseImageId,
  type ReleaseImageManifest,
} from "./release-image";
import {
  RevisionManifestError,
  exactKeys,
  ownArray as detachedArray,
  ownRecord,
  stringValue,
} from "./own-walk";
import type { SlotId } from "./site-table";

/** Only this parser's detached, frozen outputs can bypass its local checks on reassembly. */
const ADMITTED_ROWS = new WeakMap<object, WeakSet<object>>();
function ownArray<T>(value: unknown, at: string, parse: (value: unknown, index: number) => T): T[] {
  let admitted = ADMITTED_ROWS.get(parse);
  if (admitted === undefined) ADMITTED_ROWS.set(parse, (admitted = new WeakSet()));
  return detachedArray(value, at, (row, index) => {
    if (row !== null && typeof row === "object" && admitted.has(row)) return row as T;
    const result = parse(row, index);
    if (result !== null && typeof result === "object") admitted.add(result);
    return result;
  });
}

export const NATIVE_SOLID_DATA_OPERATIONS_REVISION = 5 as const;
export const NATIVE_SOLID_DATA_OPERATIONS_DOMAIN = "native-solid-data-index-v2" as const;
export const NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY = "native-solid/data-operations.bin" as const;
export const NATIVE_SERVER_REFERENCE_ID_DOMAIN = "native-server-reference-v1" as const;
export const NATIVE_ROUTE_ID_INFO_KEY = "_$karstRouteId" as const;

const UTF8 = new TextEncoder();

function referenceConcat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function framedString(value: string): Uint8Array {
  const bytes = UTF8.encode(value);
  return referenceConcat([uvarint(bytes.length), bytes]);
}

/** Ids of recent field tuples; the id is a pure function of the four strings. */
const SERVER_REFERENCE_IDS = new Map<string, string>();
/**
 * Canonical identity shared by service projection and host registration. It excludes the
 * artifact's `programId` pin, so an edit that does not reach the callable keeps its id.
 */
export function nativeServerReferenceIdOf(input: {
  readonly callableId: string;
  readonly callableVersion: string;
  readonly transport: NativeServerReferenceTransport;
  readonly activationId: string;
}): string {
  const fields = [input.callableId, input.callableVersion, input.transport, input.activationId];
  // JSON keys are injective for strings only; other values hash without the memo.
  const key = fields.every((field) => typeof field === "string")
    ? JSON.stringify(fields)
    : undefined;
  const known = key === undefined ? undefined : SERVER_REFERENCE_IDS.get(key);
  if (known !== undefined) return known;
  const id = `sha256:${bytesToHex(
    sha256(
      referenceConcat([
        framedString(NATIVE_SERVER_REFERENCE_ID_DOMAIN),
        uvarint(fields.length),
        ...fields.map(framedString),
      ]),
    ),
  )}`;
  if (key === undefined) return id;
  if (SERVER_REFERENCE_IDS.size >= 4096) SERVER_REFERENCE_IDS.clear();
  SERVER_REFERENCE_IDS.set(key, id);
  return id;
}

const NATIVE_CALLABLE_KEY_DOMAIN = "native-callable-key-v1" as const;
/** Keys of recent callables; the key is a pure function of the callable id and transport. */
const CALLABLE_KEYS = new Map<string, string>();

/**
 * The source key compiled client code names a server callable by, one-to-one with
 * `(callableId, transport)`. It excludes the callable version, so a body edit keeps it; the
 * release's server identity table maps it to the reference id a request carries. It is also the
 * Solid reference id (`fn.url`), which the host does not resolve.
 */
export function nativeCallableKeyOf(input: {
  readonly callableId: string;
  readonly transport: NativeServerReferenceTransport;
}): string {
  // Memoized for the two transports only: a fixed prefix keeps the joined key injective.
  const key =
    typeof input.callableId === "string" &&
    (input.transport === "operation" || input.transport === "query")
      ? `${input.transport}:${input.callableId}`
      : undefined;
  const known = key === undefined ? undefined : CALLABLE_KEYS.get(key);
  if (known !== undefined) return known;
  const id = `sha256:${bytesToHex(
    sha256(
      referenceConcat([
        framedString(NATIVE_CALLABLE_KEY_DOMAIN),
        framedString(input.callableId),
        framedString(input.transport),
      ]),
    ),
  )}`;
  if (key === undefined) return id;
  if (CALLABLE_KEYS.size >= 4096) CALLABLE_KEYS.clear();
  CALLABLE_KEYS.set(key, id);
  return id;
}

export type NativeServerReferenceTransport = "operation" | "query";
export type NativeQuerySettlement = "route-preload" | "active-key" | "ordinary-revalidation";
export type NativeExportSide = "client" | "server";

export type NativePreloadLiteral = string | number | boolean | null;

export type NativePreloadExpression =
  | Readonly<{
      kind: "literal";
      value: NativePreloadLiteral;
    }>
  | Readonly<{
      kind: "route-param";
      name: string;
    }>;

export interface NativeServerReferenceRecord {
  readonly serverReferenceId: string;
  readonly transport: NativeServerReferenceTransport;
  readonly callableId: string;
  readonly declarationId: string;
  readonly callableVersion: string;
  readonly modulePath: string;
  readonly exportName: string;
}

/** Private compiler binding; executable authority remains `serverReferenceId`. */
export function nativeDirectiveBindingName(callableId: string): string {
  return `_$server_${bytesToHex(UTF8.encode(callableId))}`;
}

export interface NativeRouterQueryRecord {
  readonly queryId: string;
  readonly queryVersion: string;
  readonly declarationId: string;
  readonly sourceServerReferenceId: string;
  readonly routerKey: string;
  readonly modulePath: string;
  /** The declaration's binding name: a module binding, or a component local when nested. */
  readonly exportName: string;
  /**
   * A declaration inside a component: its NF path in the module (`root.<statement>.<body>.<index>`).
   * Absent for a module-level declaration.
   */
  readonly declarationOccurrencePath?: string;
}

export interface NativeRouterActionRecord {
  readonly actionProjectionId: string;
  readonly declarationSiteId: string;
  readonly serverReferenceId: string;
}

export type NativeOptimisticTerm =
  | Readonly<{ kind: "literal"; value: NativePreloadLiteral }>
  | Readonly<{ kind: "argument"; index: number; path: readonly string[] }>
  | Readonly<{ kind: "array"; items: readonly NativeOptimisticTerm[] }>
  | Readonly<{ kind: "record"; fields: Readonly<Record<string, NativeOptimisticTerm>> }>;

export type NativeOptimisticPrediction =
  | Readonly<{
      op: "set";
      key: NativeOptimisticTerm;
      fields: Readonly<Record<string, NativeOptimisticTerm>>;
    }>
  | Readonly<{ op: "add"; by: NativeOptimisticTerm; key?: NativeOptimisticTerm; field?: string }>
  | Readonly<{ op: "remove"; key: NativeOptimisticTerm }>
  | Readonly<{
      op: "insert";
      row: Readonly<Record<string, NativeOptimisticTerm>>;
      resultKey: Readonly<{ path: readonly string[]; optional: boolean }>;
    }>;

/** Closed, image-bound prediction metadata; it grants no callable authority. */
export interface OptimisticMappingV1 {
  readonly revision: 1;
  readonly mappingSiteId: string;
  readonly actionSiteId: string;
  readonly actionProjectionId: string;
  readonly operationServerReferenceId: string;
  readonly querySiteId: string;
  readonly queryServerReferenceId: string;
  readonly queryArguments: readonly NativeOptimisticTerm[];
  readonly predictions: readonly NativeOptimisticPrediction[];
  readonly view: Readonly<{ kind: "number" } | { kind: "list"; key: string }>;
}

export interface NativeRouteRecord {
  readonly routeId: string;
  readonly parentRouteId?: string;
  readonly pathContract: string;
  readonly preloadSiteId?: string;
}

/** A node of module `path`, by NF occurrence. */
export interface NativeRouteSourceAnchorV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
}

/**
 * The one owner of a project's page tree. `declaration`: the module-level `const` initialized by
 * an authored `createRouter({ routes })` table, whose `routes` value (`anchor`) holds the declared
 * rows and which the client entry renders. `file-routes`: the authored
 * `fileRoutes(pageRoutes)` call inside the module-level `const = createRouter({ routes: ... })`
 * declaration, over the route directory's inventory. `generated-root`: no authored tree; a
 * generated `/` root renders the client entry.
 */
export type NativeRouteRootOwnerV1 =
  | {
      readonly kind: "declaration";
      readonly rootId: string;
      readonly call: NativeRouteSourceAnchorV1;
      readonly slot: SlotId;
      /** The `createRouter` table's `routes` value. */
      readonly anchor: NativeRouteSourceAnchorV1;
    }
  | {
      readonly kind: "file-routes";
      readonly rootId: string;
      readonly directory: string;
      /** The authored `fileRoutes(pageRoutes)` call. */
      readonly anchor: NativeRouteSourceAnchorV1;
      /** The module-level `const` initialized by `createRouter({ routes: <anchor> })`. */
      readonly routerSlot: SlotId;
      readonly structureVersion: string;
    }
  | { readonly kind: "generated-root"; readonly rootId: string; readonly entrySlot: SlotId };

/**
 * Where one route row comes from. `declared`: an authored route object literal. `file`: a route
 * file (`page`/`layout`) or a generated outlet, whose `file` is the generated manifest specifier.
 * `config` is the `route` export's configuration object literal, or its initializer when that is
 * not one.
 */
export type NativeRouteSourceV1 =
  | { readonly kind: "declared"; readonly at: NativeRouteSourceAnchorV1 }
  | {
      readonly kind: "file";
      readonly fileRouteId: string;
      readonly file: string;
      readonly role: "page" | "layout" | "outlet";
      readonly component: { readonly path: string; readonly export: "default" } | null;
      readonly config: NativeRouteSourceAnchorV1 | null;
    };

/**
 * One row of the file-page structure: the root outlet (`role: "outlet"`, `file` the generated
 * manifest specifier) or a page/layout file. `path` is the Router path relative to the parent
 * row, `fullPath` the served path; both have groups and one trailing slash removed.
 */
export interface NativeFileRoutePageRecordV1 {
  readonly routeId: string;
  readonly parentId: string | null;
  readonly role: "outlet" | "page" | "layout";
  readonly file: string;
  readonly path: string;
  readonly fullPath: string;
  /** The page module exports `route` configuration. */
  readonly config: boolean;
}

/**
 * The file-page structure an image binds: the route root, its routing
 * configuration and its rows in manifest (pre-)order, root outlet first. Structure only: no page
 * body, configuration value or executable binding enters it, so it changes exactly when the
 * inventory's structure does. The generated `virtual:file-routes` manifest is derived from it.
 */
export interface NativeFileRoutePagesV1 {
  readonly revision: 1;
  readonly rootId: string;
  readonly directory: string;
  readonly pages: "files";
  readonly structureVersion: string;
  readonly routes: readonly NativeFileRoutePageRecordV1[];
}

/**
 * Compiler-emitted server Router definition. Unlike `NativeRouteRecord`,
 * these rows carry the ordered child tree consumed by Solid's matcher.
 * The flat route records remain an independently checked identity sidecar.
 */
export interface NativeRouterOutputRoute {
  readonly routeId: string;
  readonly pathContract: string;
  readonly children: readonly string[];
  readonly preloadQueryUseSiteIds: readonly string[];
  /**
   * The collection whose record page this route is: the gated route's `info.record`.
   * Its full path has exactly one required parameter: `:id`, or a unique text field such as `:slug`.
   */
  readonly record?: string;
  /** The collection whose list page this route is: the route's string literal `info.list`. */
  readonly list?: string;
}

export interface NativeRouterOutput {
  readonly rootRouteId: string;
  readonly routes: readonly NativeRouterOutputRoute[];
}

export interface NativeQueryReadRecord {
  readonly queryUseSiteId: string;
  readonly ownerId: string;
  readonly occurrence: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly ownerRouteIds: readonly string[];
  readonly arguments: readonly NativePreloadExpression[];
  readonly settlement: NativeQuerySettlement;
}

export interface NativeActiveViewRosterEntry {
  readonly leafRouteId: string;
  readonly queryUseSiteId: string;
}

export interface NativeExportRosterRecord {
  readonly modulePath: string;
  readonly exportName: string;
  readonly side: NativeExportSide;
  readonly projectionId: string;
}

export interface NativeSolidDataOperations {
  readonly revision: typeof NATIVE_SOLID_DATA_OPERATIONS_REVISION;
  readonly serverReferences: readonly NativeServerReferenceRecord[];
  readonly queries: readonly NativeRouterQueryRecord[];
  readonly actions: readonly NativeRouterActionRecord[];
  readonly optimisticMappings?: readonly OptimisticMappingV1[];
  readonly router: NativeRouterOutput;
  readonly routes: readonly NativeRouteRecord[];
  readonly reads: readonly NativeQueryReadRecord[];
  readonly activeView: readonly NativeActiveViewRosterEntry[];
  readonly exports: readonly NativeExportRosterRecord[];
}

const BOUND_NATIVE_SOLID_DATA_OPERATIONS: unique symbol = Symbol("BoundNativeSolidDataOperations");
const boundNativeSolidDataOperations = new WeakSet<object>();

export interface BoundNativeSolidDataOperations {
  readonly releaseImageId: ReleaseImageId;
  readonly operations: NativeSolidDataOperations;
  readonly [BOUND_NATIVE_SOLID_DATA_OPERATIONS]: true;
}

const ADMITTED_NATIVE_SOLID_DATA_OPERATIONS_ARTIFACT: unique symbol = Symbol(
  "AdmittedNativeSolidDataOperationsArtifact",
);
/** Process-admitted artifacts and their exact canonical entry bytes. */
const admittedNativeSolidDataOperationsArtifacts = new WeakMap<object, Uint8Array>();
/** Issued byte copies retain their canonical origin; mutation must still fail the byte comparison. */

/** The sole ReleaseImage payload exposed by complete data-operation assembly admission. */
export interface AdmittedNativeSolidDataOperationsArtifact {
  readonly [ADMITTED_NATIVE_SOLID_DATA_OPERATIONS_ARTIFACT]: true;
  readonly operations: NativeSolidDataOperations;
  /** The canonical entry bytes stay private; read them with `nativeSolidDataOperationsEntryBytesOf`. */
  readonly entry: Readonly<{
    readonly key: typeof NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY;
  }>;
}

export type NativeSolidDataOperationsErrorReason =
  | "malformed-artifact"
  | "duplicate-server-reference"
  | "duplicate-query"
  | "duplicate-action"
  | "duplicate-optimistic-mapping"
  | "missing-optimistic-action"
  | "missing-optimistic-query"
  | "duplicate-route"
  | "duplicate-read"
  | "duplicate-active-view"
  | "duplicate-export"
  | "missing-query-source"
  | "missing-action-source"
  | "missing-read-query"
  | "missing-query-use"
  | "missing-route"
  | "missing-route-parent"
  | "version-mismatch"
  | "settlement-arguments"
  | "route-cycle"
  | "route-root"
  | "active-view"
  | "roster-disagreement"
  | "release-image-mismatch"
  | "image-entry-missing"
  | "image-entry-digest-mismatch";

export class NativeSolidDataOperationsError extends Error {
  readonly code = "KST_DATA_OPERATION_ARTIFACT_INVALID" as const;
  readonly fault = "system" as const;
  readonly params: Readonly<{
    reason: NativeSolidDataOperationsErrorReason;
    at: string;
  }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: Readonly<{
      reason: NativeSolidDataOperationsErrorReason;
      at: string;
    }>;
  }>;

  constructor(
    readonly reason: NativeSolidDataOperationsErrorReason,
    readonly at: string,
  ) {
    super(
      `KST_DATA_OPERATION_ARTIFACT_INVALID: native Solid data-operation artifact refused: ${reason} at ${at}`,
    );
    this.name = "NativeSolidDataOperationsError";
    this.params = Object.freeze({ reason, at });
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: this.params,
    });
  }
}

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });

function refuse(reason: NativeSolidDataOperationsErrorReason, at: string): never {
  throw new NativeSolidDataOperationsError(reason, at);
}

function compareStrings(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function compareServerReferences(
  left: NativeServerReferenceRecord,
  right: NativeServerReferenceRecord,
): number {
  return (
    compareStrings(left.callableId, right.callableId) ||
    compareStrings(left.transport, right.transport) ||
    compareStrings(left.modulePath, right.modulePath) ||
    compareStrings(left.exportName, right.exportName)
  );
}

function compareQueries(left: NativeRouterQueryRecord, right: NativeRouterQueryRecord): number {
  return compareStrings(left.queryId, right.queryId);
}

function compareActions(left: NativeRouterActionRecord, right: NativeRouterActionRecord): number {
  return compareStrings(left.actionProjectionId, right.actionProjectionId);
}

function compareRoutes(left: NativeRouteRecord, right: NativeRouteRecord): number {
  return compareStrings(left.routeId, right.routeId);
}

function compareRouterOutputRoutes(
  left: NativeRouterOutputRoute,
  right: NativeRouterOutputRoute,
): number {
  return compareStrings(left.routeId, right.routeId);
}

function compareReads(left: NativeQueryReadRecord, right: NativeQueryReadRecord): number {
  return (
    compareStrings(left.ownerId, right.ownerId) ||
    compareStrings(left.occurrence, right.occurrence) ||
    compareStrings(left.queryUseSiteId, right.queryUseSiteId)
  );
}

function compareActiveView(
  left: NativeActiveViewRosterEntry,
  right: NativeActiveViewRosterEntry,
): number {
  return (
    compareStrings(left.leafRouteId, right.leafRouteId) ||
    compareStrings(left.queryUseSiteId, right.queryUseSiteId)
  );
}

function compareExports(left: NativeExportRosterRecord, right: NativeExportRosterRecord): number {
  return (
    compareStrings(left.side, right.side) ||
    compareStrings(left.modulePath, right.modulePath) ||
    compareStrings(left.exportName, right.exportName) ||
    compareStrings(left.projectionId, right.projectionId)
  );
}

/** A Router path contract; "" is a pathless route (Router next.40 `createBranches`). */
function pathContract(value: unknown, at: string): string {
  const string = stringValue(value, at);
  return hasUnpairedSurrogate(string) ? refuse("malformed-artifact", at) : string;
}

function nonEmptyString(value: unknown, at: string): string {
  const string = stringValue(value, at, false);
  return hasUnpairedSurrogate(string) ? refuse("malformed-artifact", at) : string;
}

function optionalNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  at: string,
): string | undefined {
  if (!Object.hasOwn(record, key)) return undefined;
  return nonEmptyString(record[key], at);
}

function scalarLiteral(value: unknown, at: string): NativePreloadLiteral {
  if (typeof value === "string" && hasUnpairedSurrogate(value)) {
    return refuse("malformed-artifact", at);
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Object.is(value, -0) ? 0 : value;
  }
  return refuse("malformed-artifact", at);
}

function preloadExpression(value: unknown, at: string): NativePreloadExpression {
  const record = ownRecord(value, at);
  const kind = nonEmptyString(record["kind"], `${at}.kind`);
  if (kind === "literal") {
    exactKeys(record, ["kind", "value"], [], at);
    return Object.freeze({
      kind,
      value: scalarLiteral(record["value"], `${at}.value`),
    });
  }
  if (kind === "route-param") {
    exactKeys(record, ["kind", "name"], [], at);
    return Object.freeze({
      kind,
      name: nonEmptyString(record["name"], `${at}.name`),
    });
  }
  return refuse("malformed-artifact", `${at}.kind`);
}

function serverReference(value: unknown, index: number): NativeServerReferenceRecord {
  const at = `serverReferences[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(
    record,
    [
      "serverReferenceId",
      "transport",
      "callableId",
      "declarationId",
      "callableVersion",
      "modulePath",
      "exportName",
    ],
    [],
    at,
  );
  const transport = nonEmptyString(record["transport"], `${at}.transport`);
  if (transport !== "operation" && transport !== "query") {
    return refuse("malformed-artifact", `${at}.transport`);
  }
  return Object.freeze({
    serverReferenceId: nonEmptyString(record["serverReferenceId"], `${at}.serverReferenceId`),
    transport,
    callableId: nonEmptyString(record["callableId"], `${at}.callableId`),
    declarationId: nonEmptyString(record["declarationId"], `${at}.declarationId`),
    callableVersion: nonEmptyString(record["callableVersion"], `${at}.callableVersion`),
    modulePath: nonEmptyString(record["modulePath"], `${at}.modulePath`),
    exportName: nonEmptyString(record["exportName"], `${at}.exportName`),
  });
}

function routerQuery(value: unknown, index: number): NativeRouterQueryRecord {
  const at = `queries[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(
    record,
    [
      "queryId",
      "queryVersion",
      "declarationId",
      "sourceServerReferenceId",
      "routerKey",
      "modulePath",
      "exportName",
    ],
    ["declarationOccurrencePath"],
    at,
  );
  const nested = record["declarationOccurrencePath"];
  if (
    nested !== undefined &&
    (typeof nested !== "string" || !/^root(?:\.(?:0|[1-9]\d*)){3}$/u.test(nested))
  ) {
    return refuse("malformed-artifact", `${at}.declarationOccurrencePath`);
  }
  return Object.freeze({
    queryId: nonEmptyString(record["queryId"], `${at}.queryId`),
    queryVersion: nonEmptyString(record["queryVersion"], `${at}.queryVersion`),
    declarationId: nonEmptyString(record["declarationId"], `${at}.declarationId`),
    sourceServerReferenceId: nonEmptyString(
      record["sourceServerReferenceId"],
      `${at}.sourceServerReferenceId`,
    ),
    routerKey: nonEmptyString(record["routerKey"], `${at}.routerKey`),
    modulePath: nonEmptyString(record["modulePath"], `${at}.modulePath`),
    exportName: nonEmptyString(record["exportName"], `${at}.exportName`),
    ...(nested === undefined ? {} : { declarationOccurrencePath: nested }),
  });
}

function routerAction(value: unknown, index: number): NativeRouterActionRecord {
  const at = `actions[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(record, ["actionProjectionId", "declarationSiteId", "serverReferenceId"], [], at);
  return Object.freeze({
    actionProjectionId: nonEmptyString(record["actionProjectionId"], `${at}.actionProjectionId`),
    declarationSiteId: nonEmptyString(record["declarationSiteId"], `${at}.declarationSiteId`),
    serverReferenceId: nonEmptyString(record["serverReferenceId"], `${at}.serverReferenceId`),
  });
}

function optimisticTerm(value: unknown, at: string, depth = 0): NativeOptimisticTerm {
  if (depth > 16) return refuse("malformed-artifact", at);
  const record = ownRecord(value, at);
  const kind = nonEmptyString(record["kind"], `${at}.kind`);
  if (kind === "literal") {
    exactKeys(record, ["kind", "value"], [], at);
    return Object.freeze({ kind, value: scalarLiteral(record["value"], `${at}.value`) });
  }
  if (kind === "argument") {
    exactKeys(record, ["kind", "index", "path"], [], at);
    const index = record["index"];
    if (!Number.isSafeInteger(index) || (index as number) < 0)
      return refuse("malformed-artifact", `${at}.index`);
    return Object.freeze({
      kind,
      index: index as number,
      path: stringList(record["path"], `${at}.path`),
    });
  }
  if (kind === "array") {
    exactKeys(record, ["kind", "items"], [], at);
    return Object.freeze({
      kind,
      items: Object.freeze(
        ownArray(record["items"], `${at}.items`, (item, index) =>
          optimisticTerm(item, `${at}.items[${index}]`, depth + 1),
        ),
      ),
    });
  }
  if (kind === "record") {
    exactKeys(record, ["kind", "fields"], [], at);
    return Object.freeze({
      kind,
      fields: optimisticFields(record["fields"], `${at}.fields`, depth + 1),
    });
  }
  return refuse("malformed-artifact", `${at}.kind`);
}

function optimisticFields(
  value: unknown,
  at: string,
  depth = 0,
): Readonly<Record<string, NativeOptimisticTerm>> {
  const fields = ownRecord(value, at);
  const result: Record<string, NativeOptimisticTerm> = Object.create(null);
  for (const key of Object.keys(fields).sort(compareStrings)) {
    if (key.length === 0 || hasUnpairedSurrogate(key)) return refuse("malformed-artifact", at);
    result[key] = optimisticTerm(fields[key], `${at}.${key}`, depth);
  }
  return Object.freeze(result);
}

function optimisticPrediction(value: unknown, at: string): NativeOptimisticPrediction {
  const record = ownRecord(value, at);
  const op = nonEmptyString(record["op"], `${at}.op`);
  if (op === "set") {
    exactKeys(record, ["op", "key", "fields"], [], at);
    return Object.freeze({
      op,
      key: optimisticTerm(record["key"], `${at}.key`),
      fields: optimisticFields(record["fields"], `${at}.fields`),
    });
  }
  if (op === "add") {
    exactKeys(record, ["op", "by"], ["key", "field"], at);
    const field = optionalNonEmptyString(record, "field", `${at}.field`);
    if ((record["key"] === undefined) !== (field === undefined))
      return refuse("malformed-artifact", at);
    return Object.freeze({
      op,
      by: optimisticTerm(record["by"], `${at}.by`),
      ...(field === undefined ? {} : { key: optimisticTerm(record["key"], `${at}.key`), field }),
    });
  }
  if (op === "remove") {
    exactKeys(record, ["op", "key"], [], at);
    return Object.freeze({ op, key: optimisticTerm(record["key"], `${at}.key`) });
  }
  if (op === "insert") {
    exactKeys(record, ["op", "row", "resultKey"], [], at);
    const resultKey = ownRecord(record["resultKey"], `${at}.resultKey`);
    exactKeys(resultKey, ["path", "optional"], [], `${at}.resultKey`);
    if (typeof resultKey["optional"] !== "boolean")
      return refuse("malformed-artifact", `${at}.resultKey.optional`);
    const path = stringList(resultKey["path"], `${at}.resultKey.path`);
    if (path.length === 0) return refuse("malformed-artifact", `${at}.resultKey.path`);
    return Object.freeze({
      op,
      row: optimisticFields(record["row"], `${at}.row`),
      resultKey: Object.freeze({ path, optional: resultKey["optional"] }),
    });
  }
  return refuse("malformed-artifact", `${at}.op`);
}

function optimisticMapping(value: unknown, index: number): OptimisticMappingV1 {
  const at = `optimisticMappings[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(
    record,
    [
      "revision",
      "mappingSiteId",
      "actionSiteId",
      "actionProjectionId",
      "operationServerReferenceId",
      "querySiteId",
      "queryServerReferenceId",
      "queryArguments",
      "predictions",
      "view",
    ],
    [],
    at,
  );
  if (record["revision"] !== 1) return refuse("malformed-artifact", `${at}.revision`);
  const view = ownRecord(record["view"], `${at}.view`);
  const kind = nonEmptyString(view["kind"], `${at}.view.kind`);
  if (kind !== "number" && kind !== "list") return refuse("malformed-artifact", `${at}.view.kind`);
  exactKeys(view, kind === "number" ? ["kind"] : ["kind", "key"], [], `${at}.view`);
  return Object.freeze({
    revision: 1,
    mappingSiteId: nonEmptyString(record["mappingSiteId"], `${at}.mappingSiteId`),
    actionSiteId: nonEmptyString(record["actionSiteId"], `${at}.actionSiteId`),
    actionProjectionId: nonEmptyString(record["actionProjectionId"], `${at}.actionProjectionId`),
    operationServerReferenceId: nonEmptyString(
      record["operationServerReferenceId"],
      `${at}.operationServerReferenceId`,
    ),
    querySiteId: nonEmptyString(record["querySiteId"], `${at}.querySiteId`),
    queryServerReferenceId: nonEmptyString(
      record["queryServerReferenceId"],
      `${at}.queryServerReferenceId`,
    ),
    queryArguments: Object.freeze(
      ownArray(record["queryArguments"], `${at}.queryArguments`, (item, termIndex) =>
        optimisticTerm(item, `${at}.queryArguments[${termIndex}]`),
      ),
    ),
    predictions: Object.freeze(
      ownArray(record["predictions"], `${at}.predictions`, (item, predictionIndex) =>
        optimisticPrediction(item, `${at}.predictions[${predictionIndex}]`),
      ),
    ),
    view: Object.freeze(
      kind === "number" ? { kind } : { kind, key: nonEmptyString(view["key"], `${at}.view.key`) },
    ),
  });
}

function routeRecord(value: unknown, index: number): NativeRouteRecord {
  const at = `routes[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(record, ["routeId", "pathContract"], ["parentRouteId", "preloadSiteId"], at);
  const parentRouteId = optionalNonEmptyString(record, "parentRouteId", `${at}.parentRouteId`);
  const preloadSiteId = optionalNonEmptyString(record, "preloadSiteId", `${at}.preloadSiteId`);
  return Object.freeze({
    routeId: nonEmptyString(record["routeId"], `${at}.routeId`),
    ...(parentRouteId === undefined ? {} : { parentRouteId }),
    pathContract: pathContract(record["pathContract"], `${at}.pathContract`),
    ...(preloadSiteId === undefined ? {} : { preloadSiteId }),
  });
}

function stringList(value: unknown, at: string): readonly string[] {
  return Object.freeze(
    ownArray(value, at, (entry, index) => nonEmptyString(entry, `${at}[${index}]`)),
  );
}

function routerOutputRoute(value: unknown, index: number): NativeRouterOutputRoute {
  const at = `router.routes[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(
    record,
    ["routeId", "pathContract", "children", "preloadQueryUseSiteIds"],
    ["record", "list"],
    at,
  );
  const recordCollection = optionalNonEmptyString(record, "record", `${at}.record`);
  const listCollection = optionalNonEmptyString(record, "list", `${at}.list`);
  return Object.freeze({
    routeId: nonEmptyString(record["routeId"], `${at}.routeId`),
    pathContract: pathContract(record["pathContract"], `${at}.pathContract`),
    children: stringList(record["children"], `${at}.children`),
    preloadQueryUseSiteIds: Object.freeze(
      [...stringList(record["preloadQueryUseSiteIds"], `${at}.preloadQueryUseSiteIds`)].sort(
        compareStrings,
      ),
    ),
    ...(recordCollection === undefined ? {} : { record: recordCollection }),
    ...(listCollection === undefined ? {} : { list: listCollection }),
  });
}

// Router 2.0.0-next.40 path joining, mirrored exactly (solid-router src/utils.ts `normalizePath`,
// `joinPaths`).
const trimPathRegex = /^\/+|(\/)\/+$/g;
function routerNormalizePath(path: string): string {
  const s = path.replace(trimPathRegex, "$1");
  return s ? (/^[?#]/.test(s) ? s : "/" + s) : "";
}
/** Router's `joinPaths`: a child pattern appended to its parent's (a parent's splat is dropped). */
export function nativeRouterJoinPathsV1(from: string, to: string): string {
  return routerNormalizePath(from).replace(/\/*(\*.*)?$/g, "") + routerNormalizePath(to);
}

/** Each route with its full path, in route order (depth-first pre-order from the root). */
function routeRows(
  router: NativeRouterOutput,
): readonly Readonly<{ route: NativeRouterOutputRoute; fullPath: string }>[] {
  const byId = new Map(router.routes.map((route) => [route.routeId, route]));
  const rows: { route: NativeRouterOutputRoute; fullPath: string }[] = [];
  const visit = (routeId: string, base: string): void => {
    const route = byId.get(routeId);
    if (route === undefined) return refuse("roster-disagreement", `router:${routeId}:missing`);
    const fullPath = nativeRouterJoinPathsV1(base, route.pathContract);
    rows.push({ route, fullPath });
    for (const child of route.children) visit(child, fullPath);
  };
  visit(router.rootRouteId, "");
  return rows;
}

/**
 * Appends `path` to `collection`'s paths, in route order, once: a layout and its index child can
 * both declare the same collection at the same full path.
 */
function addRoute(result: Map<string, string[]>, collection: string, path: string): void {
  const paths = result.get(collection);
  if (paths === undefined) result.set(collection, [path]);
  else if (!paths.includes(path)) paths.push(path);
}

/**
 * The record-page lookup of one admitted Router tree: collection → the full path
 * patterns (`/people/:id`) of its record routes in route order. A link picks one by the current
 * location (`karst/catalog` `recordHref`); the first wins otherwise. Every render mode builds its
 * lookup with this function from the same native rows, so server and browser agree.
 */
export function nativeRecordRoutesV1(
  router: NativeRouterOutput,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, string[]>();
  for (const { route, fullPath } of routeRows(router)) {
    if (route.record !== undefined) addRoute(result, route.record, fullPath);
  }
  return result;
}

/** A full path with no `:param`, `*` or optional segment: one page to link to. */
function staticFullPath(path: string): boolean {
  return path.startsWith("/") && !path.split("/").some((segment) => /^[:*]|\?$/u.test(segment));
}

/**
 * The leaf routes of one admitted Router tree whose full path is static, in route order, each with
 * that path (`/` for the root's, which joins to the empty path).
 */
export function nativeStaticLeafRoutesV1(
  router: NativeRouterOutput,
): readonly Readonly<{ routeId: string; fullPath: string }>[] {
  return routeRows(router).flatMap(({ route, fullPath }) => {
    const path = fullPath === "" ? "/" : fullPath;
    return route.children.length === 0 && staticFullPath(path)
      ? [{ routeId: route.routeId, fullPath: path }]
      : [];
  });
}

/**
 * The list-page lookup of one admitted Router tree, beside `nativeRecordRoutesV1`: collection →
 * full paths, in route order, of the leaf routes whose `info.list` names it and whose full path
 * has no parameter. A list route under a parameter is no one page and is skipped; the producer
 * carries `list` only on leaf routes with a component.
 */
export function nativeListRoutesV1(
  router: NativeRouterOutput,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, string[]>();
  for (const { route, fullPath } of routeRows(router)) {
    if (route.list !== undefined && route.children.length === 0 && staticFullPath(fullPath))
      addRoute(result, route.list, fullPath);
  }
  return result;
}

/** One read of a leaf route's active view, with the query version its release serves. */
export interface NativeServerIdentityReadV1 {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly settlement: "route-preload" | "active-key";
}

/** One leaf route and the reads of its active view. */
export interface NativeServerIdentityRouteV1 {
  readonly leafRouteId: string;
  readonly reads: readonly NativeServerIdentityReadV1[];
}

/** A server callable's reference id in one release, by its source key. */
export interface NativeServerIdentityCallableV1 {
  readonly callableKey: string;
  readonly serverReferenceId: string;
}

/** A managed Router action's identities in one release. */
export interface NativeServerIdentityActionV1 {
  readonly actionProjectionId: string;
  readonly declarationSiteId: string;
  readonly serverReferenceId: string;
}

/** A native Router query's identities in one release. */
export interface NativeServerIdentityQueryV1 {
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly routerKey: string;
  readonly declarationId: string;
}

/**
 * The per-release server identities compiled client code does not embed: each callable's reference
 * id by its source key, each action's and query's identities, and the single-flight roster
 * (active-view reads by leaf route with their query versions, optimistic mappings). Compiled code
 * names callables, actions and queries only by source keys and reads these values when it sends a
 * request, so a server body edit changes this table and no island byte. The browser installs it
 * from its release's carrier (island: the revision's native data; whole root: the patch
 * manifest); the SSR Worker receives it with its plan.
 */
export interface NativeServerIdentitiesV1 {
  readonly revision: 2;
  /** In callable key order. */
  readonly callables: readonly NativeServerIdentityCallableV1[];
  readonly actions: readonly NativeServerIdentityActionV1[];
  /** In query id order. */
  readonly queries: readonly NativeServerIdentityQueryV1[];
  readonly routes: readonly NativeServerIdentityRouteV1[];
  /** Closed prediction templates from this exact admitted image. */
  readonly optimisticMappings: readonly OptimisticMappingV1[];
}

/**
 * The server identity table of one admitted native data set, beside `nativeRecordRoutesV1`: a
 * pure function of the rows the image already admits, so every reader derives the same table.
 * Routes are the leaf routes in route order, each with its active-view reads in roster order.
 */
export function nativeServerIdentitiesV1(
  operations: NativeSolidDataOperations,
): NativeServerIdentitiesV1 {
  const readsBySite = new Map(operations.reads.map((row) => [row.queryUseSiteId, row] as const));
  const parentRouteIds = new Set(
    operations.routes.flatMap((row) =>
      row.parentRouteId === undefined ? [] : [row.parentRouteId],
    ),
  );
  const leafRouteIds = new Set(
    operations.routes.filter((row) => !parentRouteIds.has(row.routeId)).map((row) => row.routeId),
  );
  const activeByLeaf = new Map<string, NativeServerIdentityReadV1[]>();
  for (const active of operations.activeView) {
    const read = readsBySite.get(active.queryUseSiteId);
    if (
      !leafRouteIds.has(active.leafRouteId) ||
      read === undefined ||
      read.settlement === "ordinary-revalidation"
    )
      return refuse(
        "roster-disagreement",
        `single-flight:${active.leafRouteId}:${active.queryUseSiteId}`,
      );
    const rows = activeByLeaf.get(active.leafRouteId) ?? [];
    rows.push(
      Object.freeze({
        queryUseSiteId: read.queryUseSiteId,
        queryId: read.queryId,
        queryVersion: read.queryVersion,
        settlement: read.settlement,
      }),
    );
    activeByLeaf.set(active.leafRouteId, rows);
  }
  return Object.freeze({
    revision: 2 as const,
    callables: Object.freeze(
      operations.serverReferences
        .map((reference) =>
          Object.freeze({
            callableKey: nativeCallableKeyOf(reference),
            serverReferenceId: reference.serverReferenceId,
          }),
        )
        .sort((left, right) => compareStrings(left.callableKey, right.callableKey)),
    ),
    actions: Object.freeze(
      operations.actions.map((action) =>
        Object.freeze({
          actionProjectionId: action.actionProjectionId,
          declarationSiteId: action.declarationSiteId,
          serverReferenceId: action.serverReferenceId,
        }),
      ),
    ),
    queries: Object.freeze(
      operations.queries
        .map((query) =>
          Object.freeze({
            queryId: query.queryId,
            queryVersion: query.queryVersion,
            sourceServerReferenceId: query.sourceServerReferenceId,
            routerKey: query.routerKey,
            declarationId: query.declarationId,
          }),
        )
        .sort((left, right) => compareStrings(left.queryId, right.queryId)),
    ),
    routes: Object.freeze(
      operations.routes
        .filter((route) => leafRouteIds.has(route.routeId))
        .map((route) =>
          Object.freeze({
            leafRouteId: route.routeId,
            reads: Object.freeze([...(activeByLeaf.get(route.routeId) ?? [])]),
          }),
        ),
    ),
    optimisticMappings: Object.freeze([...(operations.optimisticMappings ?? [])]),
  });
}

/**
 * Admit a server identity table that crossed a wire (the whole-root patch manifest): exact keys,
 * unique actions, routes and reads, and each optimistic mapping naming an admitted action and its
 * exact server reference.
 */
export function admitNativeServerIdentitiesV1(value: unknown): NativeServerIdentitiesV1 {
  const at = "serverIdentities";
  const record = ownRecord(value, at);
  exactKeys(
    record,
    ["revision", "callables", "actions", "queries", "routes", "optimisticMappings"],
    [],
    at,
  );
  if (record["revision"] !== 2) return refuse("malformed-artifact", `${at}.revision`);
  const callableKeys = new Set<string>();
  const references = new Set<string>();
  const callables = detachedArray(record["callables"], `${at}.callables`, (raw, index) => {
    const rowAt = `${at}.callables[${index}]`;
    const row = ownRecord(raw, rowAt);
    exactKeys(row, ["callableKey", "serverReferenceId"], [], rowAt);
    const callableKey = nonEmptyString(row["callableKey"], `${rowAt}.callableKey`);
    if (callableKeys.has(callableKey)) return refuse("duplicate-server-reference", callableKey);
    callableKeys.add(callableKey);
    const serverReferenceId = nonEmptyString(
      row["serverReferenceId"],
      `${rowAt}.serverReferenceId`,
    );
    if (references.has(serverReferenceId))
      return refuse("duplicate-server-reference", serverReferenceId);
    references.add(serverReferenceId);
    return Object.freeze({ callableKey, serverReferenceId });
  });
  const actionIds = new Map<string, string>();
  const actions = detachedArray(record["actions"], `${at}.actions`, (raw, index) => {
    const rowAt = `${at}.actions[${index}]`;
    const row = ownRecord(raw, rowAt);
    exactKeys(row, ["actionProjectionId", "declarationSiteId", "serverReferenceId"], [], rowAt);
    const actionProjectionId = nonEmptyString(
      row["actionProjectionId"],
      `${rowAt}.actionProjectionId`,
    );
    const declarationSiteId = nonEmptyString(
      row["declarationSiteId"],
      `${rowAt}.declarationSiteId`,
    );
    const serverReferenceId = nonEmptyString(
      row["serverReferenceId"],
      `${rowAt}.serverReferenceId`,
    );
    if (actionIds.has(actionProjectionId)) return refuse("duplicate-action", actionProjectionId);
    if (!references.has(serverReferenceId))
      return refuse("missing-action-source", actionProjectionId);
    actionIds.set(actionProjectionId, serverReferenceId);
    return Object.freeze({ actionProjectionId, declarationSiteId, serverReferenceId });
  });
  const queryIds = new Set<string>();
  const queries = detachedArray(record["queries"], `${at}.queries`, (raw, index) => {
    const rowAt = `${at}.queries[${index}]`;
    const row = ownRecord(raw, rowAt);
    exactKeys(
      row,
      ["queryId", "queryVersion", "sourceServerReferenceId", "routerKey", "declarationId"],
      [],
      rowAt,
    );
    const queryId = nonEmptyString(row["queryId"], `${rowAt}.queryId`);
    if (queryIds.has(queryId)) return refuse("duplicate-query", queryId);
    queryIds.add(queryId);
    const sourceServerReferenceId = nonEmptyString(
      row["sourceServerReferenceId"],
      `${rowAt}.sourceServerReferenceId`,
    );
    if (!references.has(sourceServerReferenceId)) return refuse("missing-query-source", queryId);
    return Object.freeze({
      queryId,
      queryVersion: nonEmptyString(row["queryVersion"], `${rowAt}.queryVersion`),
      sourceServerReferenceId,
      routerKey: nonEmptyString(row["routerKey"], `${rowAt}.routerKey`),
      declarationId: nonEmptyString(row["declarationId"], `${rowAt}.declarationId`),
    });
  });
  const routeIds = new Set<string>();
  const routes = detachedArray(record["routes"], `${at}.routes`, (raw, index) => {
    const rowAt = `${at}.routes[${index}]`;
    const row = ownRecord(raw, rowAt);
    exactKeys(row, ["leafRouteId", "reads"], [], rowAt);
    const leafRouteId = nonEmptyString(row["leafRouteId"], `${rowAt}.leafRouteId`);
    if (routeIds.has(leafRouteId)) return refuse("duplicate-route", leafRouteId);
    routeIds.add(leafRouteId);
    const sites = new Set<string>();
    const reads = detachedArray(row["reads"], `${rowAt}.reads`, (readRaw, readIndex) => {
      const readAt = `${rowAt}.reads[${readIndex}]`;
      const read = ownRecord(readRaw, readAt);
      exactKeys(read, ["queryUseSiteId", "queryId", "queryVersion", "settlement"], [], readAt);
      const queryUseSiteId = nonEmptyString(read["queryUseSiteId"], `${readAt}.queryUseSiteId`);
      const settlement = read["settlement"];
      if (settlement !== "route-preload" && settlement !== "active-key")
        return refuse("malformed-artifact", `${readAt}.settlement`);
      if (sites.has(queryUseSiteId)) return refuse("duplicate-active-view", queryUseSiteId);
      sites.add(queryUseSiteId);
      return Object.freeze({
        queryUseSiteId,
        queryId: nonEmptyString(read["queryId"], `${readAt}.queryId`),
        queryVersion: nonEmptyString(read["queryVersion"], `${readAt}.queryVersion`),
        settlement,
      });
    });
    return Object.freeze({ leafRouteId, reads: Object.freeze(reads) });
  });
  const mappingIds = new Set<string>();
  const optimisticMappings = detachedArray(
    record["optimisticMappings"],
    `${at}.optimisticMappings`,
    (raw, index) => {
      const mapping = optimisticMapping(raw, index);
      if (mappingIds.has(mapping.mappingSiteId))
        return refuse("duplicate-optimistic-mapping", mapping.mappingSiteId);
      mappingIds.add(mapping.mappingSiteId);
      if (actionIds.get(mapping.actionProjectionId) !== mapping.operationServerReferenceId)
        return refuse("missing-optimistic-action", mapping.mappingSiteId);
      return mapping;
    },
  );
  return Object.freeze({
    revision: 2 as const,
    callables: Object.freeze(callables),
    actions: Object.freeze(actions),
    queries: Object.freeze(queries),
    routes: Object.freeze(routes),
    optimisticMappings: Object.freeze(optimisticMappings),
  });
}

function routerOutput(value: unknown): NativeRouterOutput {
  const record = ownRecord(value, "router");
  exactKeys(record, ["rootRouteId", "routes"], [], "router");
  return Object.freeze({
    rootRouteId: nonEmptyString(record["rootRouteId"], "router.rootRouteId"),
    routes: Object.freeze(
      ownArray(record["routes"], "router.routes", routerOutputRoute).sort(
        compareRouterOutputRoutes,
      ),
    ),
  });
}

function queryRead(value: unknown, index: number): NativeQueryReadRecord {
  const at = `reads[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(
    record,
    [
      "queryUseSiteId",
      "ownerId",
      "occurrence",
      "queryId",
      "queryVersion",
      "ownerRouteIds",
      "arguments",
      "settlement",
    ],
    [],
    at,
  );
  const settlement = nonEmptyString(record["settlement"], `${at}.settlement`);
  if (
    settlement !== "route-preload" &&
    settlement !== "active-key" &&
    settlement !== "ordinary-revalidation"
  ) {
    return refuse("malformed-artifact", `${at}.settlement`);
  }
  const args = Object.freeze(
    ownArray(record["arguments"], `${at}.arguments`, (entry, argumentIndex) =>
      preloadExpression(entry, `${at}.arguments[${argumentIndex}]`),
    ),
  );
  if (settlement !== "route-preload" && args.length !== 0) {
    return refuse("settlement-arguments", `${at}.arguments`);
  }
  const ownerRouteIds = [...stringList(record["ownerRouteIds"], `${at}.ownerRouteIds`)].sort(
    compareStrings,
  );
  // Only an ordinary-revalidation read has no owner route: it belongs to no active view.
  if (
    (ownerRouteIds.length === 0) !== (settlement === "ordinary-revalidation") ||
    ownerRouteIds.some(
      (routeId, routeIndex) => routeIndex > 0 && ownerRouteIds[routeIndex - 1] === routeId,
    ) ||
    (settlement === "route-preload" && ownerRouteIds.length !== 1)
  ) {
    return refuse("malformed-artifact", `${at}.ownerRouteIds`);
  }
  return Object.freeze({
    queryUseSiteId: nonEmptyString(record["queryUseSiteId"], `${at}.queryUseSiteId`),
    ownerId: nonEmptyString(record["ownerId"], `${at}.ownerId`),
    occurrence: nonEmptyString(record["occurrence"], `${at}.occurrence`),
    queryId: nonEmptyString(record["queryId"], `${at}.queryId`),
    queryVersion: nonEmptyString(record["queryVersion"], `${at}.queryVersion`),
    ownerRouteIds: Object.freeze(ownerRouteIds),
    arguments: args,
    settlement,
  });
}

function activeViewEntry(value: unknown, index: number): NativeActiveViewRosterEntry {
  const at = `activeView[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(record, ["leafRouteId", "queryUseSiteId"], [], at);
  return Object.freeze({
    leafRouteId: nonEmptyString(record["leafRouteId"], `${at}.leafRouteId`),
    queryUseSiteId: nonEmptyString(record["queryUseSiteId"], `${at}.queryUseSiteId`),
  });
}

function exportRow(value: unknown, index: number): NativeExportRosterRecord {
  const at = `exports[${index}]`;
  const record = ownRecord(value, at);
  exactKeys(record, ["modulePath", "exportName", "side", "projectionId"], [], at);
  const side = nonEmptyString(record["side"], `${at}.side`);
  if (side !== "client" && side !== "server") {
    return refuse("malformed-artifact", `${at}.side`);
  }
  return Object.freeze({
    modulePath: nonEmptyString(record["modulePath"], `${at}.modulePath`),
    exportName: nonEmptyString(record["exportName"], `${at}.exportName`),
    side,
    projectionId: nonEmptyString(record["projectionId"], `${at}.projectionId`),
  });
}

function claimUnique(
  seen: Set<string>,
  key: string,
  reason: NativeSolidDataOperationsErrorReason,
  at: string,
): void {
  if (seen.has(key)) return refuse(reason, at);
  seen.add(key);
}

function tupleKey(...values: readonly string[]): string {
  return JSON.stringify(values);
}

function ancestorIds(routeId: string, routesById: Map<string, NativeRouteRecord>): Set<string> {
  const ancestors = new Set<string>();
  let current: string | undefined = routeId;
  while (current !== undefined) {
    if (ancestors.has(current)) return refuse("route-cycle", current);
    ancestors.add(current);
    current = routesById.get(current)?.parentRouteId;
  }
  return ancestors;
}

function admitDetached(value: unknown): NativeSolidDataOperations {
  const record = ownRecord(value, "operations");
  exactKeys(
    record,
    [
      "revision",
      "serverReferences",
      "queries",
      "actions",
      "router",
      "routes",
      "reads",
      "activeView",
      "exports",
    ],
    ["optimisticMappings"],
    "operations",
  );
  if (record["revision"] !== NATIVE_SOLID_DATA_OPERATIONS_REVISION) {
    return refuse("malformed-artifact", "operations.revision");
  }

  const serverReferences = ownArray(
    record["serverReferences"],
    "serverReferences",
    serverReference,
  ).sort(compareServerReferences);
  const queries = ownArray(record["queries"], "queries", routerQuery).sort(compareQueries);
  const actions = ownArray(record["actions"], "actions", routerAction).sort(compareActions);
  const optimisticMappings = Object.hasOwn(record, "optimisticMappings")
    ? ownArray(record["optimisticMappings"], "optimisticMappings", optimisticMapping).sort(
        (left, right) => compareStrings(left.mappingSiteId, right.mappingSiteId),
      )
    : [];
  const router = routerOutput(record["router"]);
  const routes = ownArray(record["routes"], "routes", routeRecord).sort(compareRoutes);
  const reads = ownArray(record["reads"], "reads", queryRead).sort(compareReads);
  const activeView = ownArray(record["activeView"], "activeView", activeViewEntry).sort(
    compareActiveView,
  );
  const exports = ownArray(record["exports"], "exports", exportRow).sort(compareExports);

  const referencesById = new Map<string, NativeServerReferenceRecord>();
  const referenceIds = new Set<string>();
  const referenceCallableTransport = new Set<string>();
  const declarationCorrespondenceByCallable = new Map<string, string>();
  const projectionIds = new Set<string>();
  for (const reference of serverReferences) {
    claimUnique(
      referenceIds,
      reference.serverReferenceId,
      "duplicate-server-reference",
      reference.serverReferenceId,
    );
    claimUnique(
      referenceCallableTransport,
      tupleKey(reference.callableId, reference.transport),
      "duplicate-server-reference",
      reference.callableId,
    );
    const callableCorrespondence = tupleKey(
      reference.modulePath,
      reference.declarationId,
      reference.callableVersion,
    );
    const seenSubject = declarationCorrespondenceByCallable.get(reference.callableId);
    if (seenSubject !== undefined && seenSubject !== callableCorrespondence) {
      return refuse("duplicate-server-reference", reference.callableId);
    }
    declarationCorrespondenceByCallable.set(reference.callableId, callableCorrespondence);
    referencesById.set(reference.serverReferenceId, reference);
    projectionIds.add(reference.serverReferenceId);
  }

  const queriesById = new Map<string, NativeRouterQueryRecord>();
  const queryIds = new Set<string>();
  for (const query of queries) {
    claimUnique(queryIds, query.queryId, "duplicate-query", query.queryId);
    if (projectionIds.has(query.queryId)) {
      return refuse("duplicate-query", query.queryId);
    }
    const reference = referencesById.get(query.sourceServerReferenceId);
    if (reference === undefined || reference.transport !== "query") {
      return refuse("missing-query-source", query.queryId);
    }
    queriesById.set(query.queryId, query);
    projectionIds.add(query.queryId);
  }

  // A declaration site is the declaration's content id. Two files may hold the same action
  // declaration, so only the projection id, which commits the module, is unique.
  const actionIds = new Set<string>();
  for (const action of actions) {
    claimUnique(
      actionIds,
      action.actionProjectionId,
      "duplicate-action",
      action.actionProjectionId,
    );
    if (projectionIds.has(action.actionProjectionId)) {
      return refuse("duplicate-action", action.actionProjectionId);
    }
    const reference = referencesById.get(action.serverReferenceId);
    if (reference === undefined || reference.transport !== "operation") {
      return refuse("missing-action-source", action.actionProjectionId);
    }
    projectionIds.add(action.actionProjectionId);
  }
  const mappingSites = new Set<string>();
  const mappingCoordinates = new Set<string>();
  for (const mapping of optimisticMappings) {
    claimUnique(
      mappingSites,
      mapping.mappingSiteId,
      "duplicate-optimistic-mapping",
      mapping.mappingSiteId,
    );
    // A query site is a content id too, so the coordinate also names the query's server reference.
    claimUnique(
      mappingCoordinates,
      tupleKey(
        mapping.actionProjectionId,
        mapping.querySiteId,
        mapping.queryServerReferenceId,
        JSON.stringify(mapping.queryArguments),
      ),
      "duplicate-optimistic-mapping",
      mapping.mappingSiteId,
    );
    const action = actions.find((row) => row.actionProjectionId === mapping.actionProjectionId);
    if (
      action === undefined ||
      action.declarationSiteId !== mapping.actionSiteId ||
      action.serverReferenceId !== mapping.operationServerReferenceId
    ) {
      return refuse("missing-optimistic-action", mapping.mappingSiteId);
    }
    const queryReference = referencesById.get(mapping.queryServerReferenceId);
    const sited = queries.filter((row) => row.declarationId === mapping.querySiteId);
    if (
      queryReference?.transport !== "query" ||
      (sited.length > 0 &&
        !sited.some((row) => row.sourceServerReferenceId === mapping.queryServerReferenceId))
    ) {
      return refuse("missing-optimistic-query", mapping.mappingSiteId);
    }
    if (mapping.view.kind === "list") {
      for (const prediction of mapping.predictions) {
        if (prediction.op === "set" && Object.hasOwn(prediction.fields, mapping.view.key))
          return refuse("malformed-artifact", `${mapping.mappingSiteId}:key-edit`);
        if (prediction.op === "insert" && Object.hasOwn(prediction.row, mapping.view.key))
          return refuse("malformed-artifact", `${mapping.mappingSiteId}:key-edit`);
      }
    }
  }

  const routesById = new Map<string, NativeRouteRecord>();
  const routeIds = new Set<string>();
  const preloadSites = new Set<string>();
  const parentIds = new Set<string>();
  for (const route of routes) {
    claimUnique(routeIds, route.routeId, "duplicate-route", route.routeId);
    if (route.preloadSiteId !== undefined) {
      claimUnique(preloadSites, route.preloadSiteId, "duplicate-route", route.preloadSiteId);
    }
    if (route.parentRouteId !== undefined) {
      parentIds.add(route.parentRouteId);
    }
    routesById.set(route.routeId, route);
  }
  for (const route of routes) {
    if (route.parentRouteId !== undefined && !routesById.has(route.parentRouteId)) {
      return refuse("missing-route-parent", route.routeId);
    }
  }
  const roots = routes.filter((route) => route.parentRouteId === undefined);
  if (roots.length !== 1) {
    return refuse("route-root", "routes");
  }
  for (const route of routes) {
    const ancestors = ancestorIds(route.routeId, routesById);
    if (!ancestors.has(roots[0]!.routeId)) {
      return refuse("route-root", route.routeId);
    }
  }

  const readSites = new Set<string>();
  const readPositions = new Set<string>();
  const readsBySite = new Map<string, NativeQueryReadRecord>();
  for (const read of reads) {
    claimUnique(readSites, read.queryUseSiteId, "duplicate-read", read.queryUseSiteId);
    claimUnique(
      readPositions,
      tupleKey(read.ownerId, read.occurrence),
      "duplicate-read",
      read.occurrence,
    );
    const query = queriesById.get(read.queryId);
    if (query === undefined) return refuse("missing-read-query", read.queryUseSiteId);
    if (query.queryVersion !== read.queryVersion) {
      return refuse("version-mismatch", read.queryUseSiteId);
    }
    for (const routeId of read.ownerRouteIds) {
      if (!routesById.has(routeId)) return refuse("missing-route", routeId);
    }
    readsBySite.set(read.queryUseSiteId, read);
  }

  const outputRoutesById = new Map<string, NativeRouterOutputRoute>();
  const outputRouteIds = new Set<string>();
  const outputChildren = new Set<string>();
  const outputPreloadSites = new Set<string>();
  for (const output of router.routes) {
    claimUnique(outputRouteIds, output.routeId, "roster-disagreement", output.routeId);
    const sidecar = routesById.get(output.routeId);
    if (sidecar === undefined || sidecar.pathContract !== output.pathContract) {
      return refuse("roster-disagreement", `router:${output.routeId}:sidecar`);
    }
    const localChildren = new Set<string>();
    for (const childRouteId of output.children) {
      claimUnique(
        localChildren,
        childRouteId,
        "roster-disagreement",
        `router:${output.routeId}:children`,
      );
      claimUnique(
        outputChildren,
        childRouteId,
        "roster-disagreement",
        `router:${childRouteId}:parent`,
      );
      const child = routesById.get(childRouteId);
      if (child === undefined || child.parentRouteId !== output.routeId) {
        return refuse("roster-disagreement", `router:${childRouteId}:parent`);
      }
    }
    for (const queryUseSiteId of output.preloadQueryUseSiteIds) {
      claimUnique(
        outputPreloadSites,
        queryUseSiteId,
        "roster-disagreement",
        `router:${queryUseSiteId}:preload`,
      );
      const read = readsBySite.get(queryUseSiteId);
      if (
        read === undefined ||
        read.ownerRouteIds.length !== 1 ||
        read.ownerRouteIds[0] !== output.routeId ||
        read.settlement !== "route-preload"
      ) {
        return refuse("roster-disagreement", `router:${queryUseSiteId}:preload`);
      }
    }
    outputRoutesById.set(output.routeId, output);
  }
  if (
    router.rootRouteId !== roots[0]!.routeId ||
    router.routes.length !== routes.length ||
    !outputRoutesById.has(router.rootRouteId)
  ) {
    return refuse("roster-disagreement", "router:root");
  }
  for (const route of routes) {
    const output = outputRoutesById.get(route.routeId);
    if (output === undefined) {
      return refuse("roster-disagreement", `router:${route.routeId}:missing`);
    }
    if (route.parentRouteId === undefined && route.routeId !== router.rootRouteId) {
      return refuse("roster-disagreement", `router:${route.routeId}:root`);
    }
    if (route.parentRouteId !== undefined && !outputChildren.has(route.routeId)) {
      return refuse("roster-disagreement", `router:${route.routeId}:unreachable`);
    }
  }
  const visitedOutputRoutes = new Set<string>();
  const visitOutput = (routeId: string): void => {
    if (visitedOutputRoutes.has(routeId)) {
      return refuse("roster-disagreement", `router:${routeId}:cycle`);
    }
    visitedOutputRoutes.add(routeId);
    const output = outputRoutesById.get(routeId);
    if (output === undefined) return refuse("roster-disagreement", `router:${routeId}:missing`);
    for (const childRouteId of output.children) visitOutput(childRouteId);
  };
  visitOutput(router.rootRouteId);
  if (visitedOutputRoutes.size !== router.routes.length) {
    return refuse("roster-disagreement", "router:unreachable");
  }
  // A record route's full path has exactly one required parameter, `:id` or a unique text field's
  // (the gate refuses others).
  for (const { route, fullPath } of routeRows(router)) {
    // A list route is a leaf page (the producer copies `info.list` only there).
    if (route.list !== undefined && route.children.length !== 0)
      return refuse("malformed-artifact", `router:${route.routeId}:list`);
    if (route.record === undefined) continue;
    const parameters = fullPath
      .split("/")
      .filter((segment) => segment.startsWith(":") || segment.startsWith("*"));
    if (parameters.length !== 1 || !/^:[^?*]+$/u.test(parameters[0]!)) {
      return refuse("malformed-artifact", `router:${route.routeId}:record`);
    }
  }
  const requiredPreloadSites = new Set(
    reads.filter((read) => read.settlement === "route-preload").map((read) => read.queryUseSiteId),
  );
  if (requiredPreloadSites.size !== outputPreloadSites.size) {
    return refuse("roster-disagreement", "router:preload-roster");
  }
  for (const queryUseSiteId of requiredPreloadSites) {
    if (!outputPreloadSites.has(queryUseSiteId)) {
      return refuse("roster-disagreement", `router:${queryUseSiteId}:preload-missing`);
    }
  }

  const leafIds = new Set(
    routes.filter((route) => !parentIds.has(route.routeId)).map((route) => route.routeId),
  );
  const requiredActive = new Set<string>();
  for (const read of reads) {
    const activeOwnersByLeaf = new Map<string, string>();
    for (const ownerRouteId of read.ownerRouteIds) {
      for (const leafId of leafIds) {
        if (!ancestorIds(leafId, routesById).has(ownerRouteId)) continue;
        if (activeOwnersByLeaf.has(leafId)) {
          return refuse("active-view", read.queryUseSiteId);
        }
        activeOwnersByLeaf.set(leafId, ownerRouteId);
      }
    }
  }
  for (const leafId of leafIds) {
    const ancestors = ancestorIds(leafId, routesById);
    for (const read of reads) {
      if (read.settlement === "ordinary-revalidation") continue;
      if (read.ownerRouteIds.some((routeId) => ancestors.has(routeId))) {
        requiredActive.add(tupleKey(leafId, read.queryUseSiteId));
      }
    }
  }
  const actualActive = new Set<string>();
  for (const entry of activeView) {
    claimUnique(
      actualActive,
      tupleKey(entry.leafRouteId, entry.queryUseSiteId),
      "duplicate-active-view",
      entry.queryUseSiteId,
    );
    if (!routesById.has(entry.leafRouteId)) {
      return refuse("missing-route", entry.leafRouteId);
    }
    if (!leafIds.has(entry.leafRouteId)) {
      return refuse("active-view", entry.leafRouteId);
    }
    if (!readsBySite.has(entry.queryUseSiteId)) {
      return refuse("missing-query-use", entry.queryUseSiteId);
    }
    const read = readsBySite.get(entry.queryUseSiteId)!;
    if (read.settlement === "ordinary-revalidation") {
      return refuse("active-view", entry.queryUseSiteId);
    }
    if (!requiredActive.has(tupleKey(entry.leafRouteId, entry.queryUseSiteId))) {
      return refuse("active-view", entry.queryUseSiteId);
    }
  }
  if (actualActive.size !== requiredActive.size) {
    for (const key of requiredActive) {
      if (!actualActive.has(key)) return refuse("active-view", key);
    }
    return refuse("active-view", "activeView");
  }

  const exportSites = new Map<string, NativeExportRosterRecord>();
  const exportProjections = new Set<string>();
  for (const row of exports) {
    const site = tupleKey(row.side, row.modulePath, row.exportName);
    const prior = exportSites.get(site);
    if (prior !== undefined) {
      const left = referencesById.get(prior.projectionId);
      const right = referencesById.get(row.projectionId);
      // One physical callable binding can serve its two transport references.
      // Projection identity, rather than the binding, still owns authority.
      if (
        row.side !== "server" ||
        left === undefined ||
        right === undefined ||
        left.transport === right.transport ||
        left.callableId !== right.callableId ||
        left.declarationId !== right.declarationId ||
        left.callableVersion !== right.callableVersion ||
        left.modulePath !== row.modulePath ||
        right.modulePath !== row.modulePath ||
        left.exportName !== row.exportName ||
        right.exportName !== row.exportName
      ) {
        return refuse("duplicate-export", `${row.side}:${row.exportName}`);
      }
    }
    exportSites.set(site, row);
    claimUnique(
      exportProjections,
      tupleKey(row.side, row.projectionId),
      "duplicate-export",
      row.projectionId,
    );
    if (!projectionIds.has(row.projectionId)) {
      return refuse("roster-disagreement", row.projectionId);
    }
  }

  return Object.freeze({
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: Object.freeze(serverReferences),
    queries: Object.freeze(queries),
    actions: Object.freeze(actions),
    optimisticMappings: Object.freeze(optimisticMappings),
    router,
    routes: Object.freeze(routes),
    reads: Object.freeze(reads),
    activeView: Object.freeze(activeView),
    exports: Object.freeze(exports),
  });
}

export function admitNativeSolidDataOperations(value: unknown): NativeSolidDataOperations {
  try {
    return admitDetached(value);
  } catch (error) {
    if (error instanceof NativeSolidDataOperationsError) throw error;
    if (error instanceof RevisionManifestError) {
      throw new NativeSolidDataOperationsError("malformed-artifact", error.message);
    }
    throw error;
  }
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function lp(value: string): Uint8Array {
  if (hasUnpairedSurrogate(value)) {
    return refuse("malformed-artifact", "encoded string");
  }
  const bytes = ENC.encode(value);
  return concat([uvarint(bytes.length), bytes]);
}

const NATIVE_INDEX_DOMAIN = NATIVE_SOLID_DATA_OPERATIONS_DOMAIN;
const NATIVE_PART_DOMAIN = "native-solid-data-module-v1";
const NATIVE_SERVING_DOMAIN = "native-solid-data-serving-v1";
const NATIVE_FAMILIES = [
  "serverReferences",
  "queries",
  "actions",
  "routes",
  "reads",
  "activeView",
  "exports",
  "optimisticMappings",
  "routerRoutes",
] as const;
export type NativeSolidDataOperationsFamilyV1 = (typeof NATIVE_FAMILIES)[number];
export interface NativeSolidDataOperationsPieceV1 {
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}
type NativePartRows = Record<NativeSolidDataOperationsFamilyV1, readonly object[]>;
type NativeIndex = Readonly<{
  domain: string;
  revision: number;
  rootRouteId: string;
  parts: readonly `b3:${string}`[];
}>;
type NativeCarrier = Readonly<{
  bytes: Uint8Array;
  pieces: readonly NativeSolidDataOperationsPieceV1[];
  operations: NativeSolidDataOperations;
}>;
const CARRIERS = new WeakMap<Uint8Array, NativeCarrier>();
const SERVED_CARRIERS = new WeakMap<Uint8Array, { canonical: Uint8Array; index: Uint8Array }>();
const OPERATIONS_CARRIERS = new WeakMap<NativeSolidDataOperations, NativeCarrier>();
const PIECE_BYTES = new WeakMap<NativeSolidDataOperationsPieceV1, Uint8Array>();
const EXTERNAL_CARRIERS = new Map<string, NativeCarrier>();
const CARRIERS_BY_PIECE = new WeakMap<NativeSolidDataOperationsPieceV1, NativeCarrier>();
const PARTS_BY_ROW = new WeakMap<
  object,
  { modulePath: string; rows: NativePartRows; piece: NativeSolidDataOperationsPieceV1 }
>();
/**
 * The admitted rows of each external module part a closure bind proved: the part's verified bytes
 * are exactly the canonical encoding of `modulePath` with these rows, each row its parser's own
 * frozen output. A later bind naming the same part token takes them instead of parsing, admitting
 * and encoding the part again, so a bind costs the parts that changed plus the checks across
 * rows, which always run on the whole table. An entry lives no longer than its part token.
 */
const ADMITTED_PART_ROWS = new WeakMap<
  NativeSolidDataOperationsPieceV1,
  { modulePath: string; rows: NativePartRows }
>();

function exactEncodedBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
  return true;
}
/**
 * The newest module part encoded per module path. A successor whose part bytes equal it takes the
 * piece, whose id hashes exactly those bytes, instead of hashing them again.
 */
const LAST_PART_BY_MODULE = new Map<string, NativeSolidDataOperationsPieceV1>();
const LAST_PART_BY_MODULE_LIMIT = 1024;
function encodedPieceOf(modulePath: string, body: Uint8Array): NativeSolidDataOperationsPieceV1 {
  const prior = LAST_PART_BY_MODULE.get(modulePath);
  let piece: NativeSolidDataOperationsPieceV1;
  if (prior !== undefined && exactEncodedBytes(body, pieceBytes(prior))) {
    workCount("program.native-data-module-part.reused-by-bytes");
    piece = prior;
  } else piece = pieceOf(body);
  LAST_PART_BY_MODULE.delete(modulePath);
  LAST_PART_BY_MODULE.set(modulePath, piece);
  if (LAST_PART_BY_MODULE.size > LAST_PART_BY_MODULE_LIMIT)
    LAST_PART_BY_MODULE.delete(LAST_PART_BY_MODULE.keys().next().value!);
  return piece;
}
function nativeJsonBytes(value: unknown): Uint8Array {
  const json = JSON.stringify(value);
  // JSON escapes preserve UTF-16, but native-operation identities require Unicode scalar strings.
  const check = (value: unknown): void => {
    if (typeof value === "string" && hasUnpairedSurrogate(value))
      refuse("malformed-artifact", "encoded string");
    else if (Array.isArray(value)) for (const item of value) check(item);
    else if (value !== null && typeof value === "object")
      for (const [key, item] of Object.entries(value)) {
        check(key);
        check(item);
      }
  };
  check(value);
  return ENC.encode(json);
}
function pieceOf(bytes: Uint8Array): NativeSolidDataOperationsPieceV1 {
  workCount("program.native-data-module-part.encoded");
  workCount("program.native-data-module-part.encoded.bytes", bytes.length);
  workCount("program.native-data-module-part.hashed.bytes", bytes.length);
  const piece = Object.freeze({
    id: hashCanonicalId("b3:", bytes),
    get bytes() {
      return bytes.slice();
    },
  });
  PIECE_BYTES.set(piece, bytes);
  return piece;
}
/** External module bytes are copied and verified once; the returned token owns them. */
export function admitNativeSolidDataOperationsPieceV1(
  input: NativeSolidDataOperationsPieceV1,
): NativeSolidDataOperationsPieceV1 {
  if (PIECE_BYTES.has(input)) return input;
  const id = input.id;
  const body = Uint8Array.from(input.bytes);
  workCount("program.native-data-module-part.external-hashed.bytes", body.length);
  if (!/^b3:[0-9a-f]{32}$/u.test(id) || hashCanonicalId("b3:", body) !== id)
    return refuse("malformed-artifact", "native part digest");
  const piece = Object.freeze({
    id,
    get bytes() {
      return body.slice();
    },
  });
  PIECE_BYTES.set(piece, body);
  return piece;
}
function pieceBytes(piece: NativeSolidDataOperationsPieceV1): Uint8Array {
  return PIECE_BYTES.get(piece) ?? piece.bytes;
}
function rowsOf(
  operations: NativeSolidDataOperations,
  family: NativeSolidDataOperationsFamilyV1,
): readonly object[] {
  return family === "routerRoutes" ? operations.router.routes : (operations[family] ?? []);
}
function rowKey(family: NativeSolidDataOperationsFamilyV1, row: object): string {
  const fields = row as Record<string, string>;
  switch (family) {
    case "serverReferences":
      return fields.serverReferenceId!;
    case "queries":
      return fields.queryId!;
    case "actions":
      return fields.actionProjectionId!;
    case "routes":
    case "routerRoutes":
      return fields.routeId!;
    case "reads":
      return fields.queryUseSiteId!;
    case "activeView":
      return JSON.stringify([fields.leafRouteId, fields.queryUseSiteId]);
    case "exports":
      return JSON.stringify([
        fields.side,
        fields.modulePath,
        fields.exportName,
        fields.projectionId,
      ]);
    case "optimisticMappings":
      return fields.mappingSiteId!;
  }
}
function createCarrier(
  operations: NativeSolidDataOperations,
  owner?: (family: NativeSolidDataOperationsFamilyV1, row: object) => string,
  externalPieces?: readonly NativeSolidDataOperationsPieceV1[],
): NativeCarrier {
  const references = new Map(
    operations.serverReferences.map((row) => [row.serverReferenceId, row.modulePath]),
  );
  const groups = new Map<string, Record<NativeSolidDataOperationsFamilyV1, object[]>>();
  for (const family of NATIVE_FAMILIES)
    for (const row of rowsOf(operations, family)) {
      const fields = row as Record<string, string>;
      const path =
        owner?.(family, row) ??
        fields.modulePath ??
        references.get(fields.serverReferenceId!) ??
        "";
      let rows = groups.get(path);
      if (rows === undefined) {
        rows = {
          serverReferences: [],
          queries: [],
          actions: [],
          routes: [],
          reads: [],
          activeView: [],
          exports: [],
          optimisticMappings: [],
          routerRoutes: [],
        };
        groups.set(path, rows);
      }
      rows[family].push(row);
    }
  // One part per module, in module path order; the index names the parts, each part its module.
  const pieces: NativeSolidDataOperationsPieceV1[] = [];
  for (const [modulePath, rows] of [...groups].sort(([left], [right]) =>
    canonicalBytewiseCompare(left, right),
  )) {
    const first = NATIVE_FAMILIES.flatMap((family) => rows[family])[0]!;
    const prior = PARTS_BY_ROW.get(first);
    let piece: NativeSolidDataOperationsPieceV1;
    if (
      prior?.modulePath === modulePath &&
      NATIVE_FAMILIES.every(
        (family) =>
          prior.rows[family].length === rows[family].length &&
          rows[family].every((row, index) => prior.rows[family][index] === row),
      )
    ) {
      piece = prior.piece;
      workCount("program.native-data-module-part.reused");
    } else {
      for (const family of NATIVE_FAMILIES) Object.freeze(rows[family]);
      Object.freeze(rows);
      const body = nativeJsonBytes({ domain: NATIVE_PART_DOMAIN, modulePath, rows });
      const external = externalPieces?.[pieces.length];
      if (external !== undefined) {
        if (!exactEncodedBytes(body, pieceBytes(external)))
          throw new RangeError("noncanonical native module");
        piece = external;
        ADMITTED_PART_ROWS.set(external, { modulePath, rows });
      } else piece = encodedPieceOf(modulePath, body);
      PARTS_BY_ROW.set(first, { modulePath, rows, piece });
    }
    pieces.push(piece);
  }
  if (externalPieces !== undefined && externalPieces.length !== pieces.length)
    throw new RangeError("noncanonical native parts");
  const bytes = nativeJsonBytes({
    domain: NATIVE_INDEX_DOMAIN,
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    rootRouteId: operations.router.rootRouteId,
    parts: pieces.map((piece) => piece.id),
  });
  workCount("program.native-data-index.encoded");
  workCount("program.native-data-index.encoded.bytes", bytes.length);
  const carrier = Object.freeze({ bytes, pieces: Object.freeze(pieces), operations });
  CARRIERS.set(bytes, carrier);
  if (pieces[0] !== undefined) CARRIERS_BY_PIECE.set(pieces[0], carrier);
  OPERATIONS_CARRIERS.set(operations, carrier);
  return carrier;
}
function readIndex(bytes: Uint8Array): NativeIndex {
  const record = ownRecord(JSON.parse(DEC.decode(bytes)), "native index");
  exactKeys(record, ["domain", "revision", "rootRouteId", "parts"], [], "native index");
  if (
    record.domain !== NATIVE_INDEX_DOMAIN ||
    record.revision !== NATIVE_SOLID_DATA_OPERATIONS_REVISION
  )
    throw new RangeError("native index domain/revision");
  const rootRouteId = stringValue(record.rootRouteId, "rootRouteId");
  const parts = detachedArray(record.parts, "parts", (value) => {
    const partId = stringValue(value, "partId");
    if (!/^b3:[0-9a-f]{32}$/u.test(partId)) throw new RangeError("native part id");
    return partId as `b3:${string}`;
  });
  if (new Set(parts).size !== parts.length) throw new RangeError("duplicate native part");
  const result = {
    domain: NATIVE_INDEX_DOMAIN,
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    rootRouteId,
    parts,
  };
  if (!exactEncodedBytes(bytes, nativeJsonBytes(result)))
    throw new RangeError("noncanonical native index");
  return result;
}
/** Index enumeration never requires the module bodies. */
export function nativeSolidDataOperationsPieceIdsV1(bytes: Uint8Array): readonly `b3:${string}`[] {
  try {
    return Object.freeze([...readIndex(servingIndex(bytes)).parts]);
  } catch {
    return refuse("malformed-artifact", "native index");
  }
}
export function nativeSolidDataOperationsPieceEntryKeyV1(id: string): string {
  if (!/^b3:[0-9a-f]{32}$/u.test(id)) return refuse("malformed-artifact", "native part id");
  return `native-solid/data-parts/${id.slice(3)}.bin`;
}
/** Copy and admit the exact declared closure before retaining any external material. */
export function bindNativeSolidDataOperationsPiecesV1(
  bytes: Uint8Array,
  supplied: readonly NativeSolidDataOperationsPieceV1[],
): void {
  try {
    const prior =
      CARRIERS.get(bytes) ??
      (supplied[0] === undefined ? undefined : CARRIERS_BY_PIECE.get(supplied[0]));
    if (
      prior !== undefined &&
      exactEncodedBytes(bytes, prior.bytes) &&
      prior.pieces.length === supplied.length &&
      prior.pieces.every((piece, index) => piece === supplied[index])
    ) {
      CARRIERS.set(bytes, prior);
      workCount("program.native-data-closure.reused");
      return;
    }
    const index = readIndex(bytes);
    const pieces = new Map<string, NativeSolidDataOperationsPieceV1>();
    for (const input of supplied) {
      const piece = admitNativeSolidDataOperationsPieceV1(input);
      if (pieces.has(piece.id)) throw new RangeError("duplicate native part");
      pieces.set(piece.id, piece);
    }
    if (pieces.size !== index.parts.length) throw new RangeError("native closure size");
    const digest = hashCanonicalId("b3:", bytes);
    const retained = EXTERNAL_CARRIERS.get(digest);
    if (
      retained !== undefined &&
      exactEncodedBytes(bytes, retained.bytes) &&
      index.parts.every((id) => pieces.has(id))
    ) {
      const carrier = Object.freeze({
        ...retained,
        pieces: Object.freeze(index.parts.map((id) => pieces.get(id)!)),
      });
      CARRIERS.set(bytes, carrier);
      CARRIERS_BY_PIECE.set(carrier.pieces[0]!, carrier);
      workCount("program.native-data-decode.reused");
      return;
    }
    workCount("program.native-data-decode");
    const all: Record<NativeSolidDataOperationsFamilyV1, object[]> = {
      serverReferences: [],
      queries: [],
      actions: [],
      routes: [],
      reads: [],
      activeView: [],
      exports: [],
      optimisticMappings: [],
      routerRoutes: [],
    };
    const owners = new Map<string, string>();
    for (const partId of index.parts) {
      const piece = pieces.get(partId);
      if (piece === undefined) throw new RangeError(`missing native part ${partId}`);
      const admitted = ADMITTED_PART_ROWS.get(piece);
      let modulePath: string;
      let rowsOfFamily: (family: NativeSolidDataOperationsFamilyV1) => readonly object[];
      if (admitted !== undefined) {
        workCount("program.native-data-module-part.rows-reused");
        modulePath = admitted.modulePath;
        rowsOfFamily = (family) => admitted.rows[family];
      } else {
        workCount("program.native-data-module-part.rows-parsed");
        const part = ownRecord(JSON.parse(DEC.decode(pieceBytes(piece))), "native part");
        exactKeys(part, ["domain", "modulePath", "rows"], [], "native part");
        if (part.domain !== NATIVE_PART_DOMAIN) throw new RangeError("native part domain");
        modulePath = stringValue(part.modulePath, "modulePath");
        const rows = ownRecord(part.rows, "native part rows");
        exactKeys(rows, [...NATIVE_FAMILIES], [], "native part rows");
        rowsOfFamily = (family) =>
          detachedArray(rows[family], family, (value) => ownRecord(value, family));
      }
      for (const family of NATIVE_FAMILIES)
        for (const row of rowsOfFamily(family)) {
          all[family].push(row);
          const key = JSON.stringify([family, rowKey(family, row)]);
          if (owners.has(key)) throw new RangeError("duplicate native row");
          owners.set(key, modulePath);
        }
    }
    const operations = admitNativeSolidDataOperations({
      revision: index.revision,
      serverReferences: all.serverReferences,
      queries: all.queries,
      actions: all.actions,
      routes: all.routes,
      reads: all.reads,
      activeView: all.activeView,
      exports: all.exports,
      optimisticMappings: all.optimisticMappings,
      router: { rootRouteId: index.rootRouteId, routes: all.routerRoutes },
    });
    const carrier = createCarrier(
      operations,
      (family, row) => owners.get(JSON.stringify([family, rowKey(family, row)]))!,
      index.parts.map((id) => pieces.get(id)!),
    );
    if (
      !exactEncodedBytes(bytes, carrier.bytes) ||
      carrier.pieces.some(
        (piece) => !exactEncodedBytes(pieceBytes(piece), pieceBytes(pieces.get(piece.id)!)),
      )
    )
      throw new RangeError("noncanonical native parts");
    CARRIERS.set(bytes, carrier);
    EXTERNAL_CARRIERS.delete(digest);
    EXTERNAL_CARRIERS.set(digest, carrier);
    if (EXTERNAL_CARRIERS.size > 16)
      EXTERNAL_CARRIERS.delete(EXTERNAL_CARRIERS.keys().next().value!);
  } catch (error) {
    if (error instanceof NativeSolidDataOperationsError) throw error;
    return refuse("malformed-artifact", "native parts closure");
  }
}
function checkedCarrier(bytes: Uint8Array): NativeCarrier {
  const carrier = CARRIERS.get(bytes);
  if (carrier === undefined || !exactEncodedBytes(bytes, carrier.bytes))
    return refuse("malformed-artifact", "unbound native index");
  return carrier;
}
export function nativeSolidDataOperationsPiecesV1(
  bytes: Uint8Array,
): readonly NativeSolidDataOperationsPieceV1[] {
  return checkedCarrier(servingIndex(bytes)).pieces;
}
export function copyNativeSolidDataOperationsEntryV1(bytes: Uint8Array): Uint8Array {
  const carrier = checkedCarrier(servingIndex(bytes));
  const copy = carrier.bytes.slice();
  CARRIERS.set(copy, carrier);
  return copy;
}
/** The browser transport is self-contained and explicitly names exactly the indexed closure. */
export function nativeSolidDataOperationsServingBytesV1(bytes: Uint8Array): Uint8Array {
  const carrier = checkedCarrier(bytes);
  return concat([
    lp(NATIVE_SERVING_DOMAIN),
    uvarint(carrier.bytes.length),
    carrier.bytes,
    uvarint(carrier.pieces.length),
    ...carrier.pieces.flatMap((piece) => {
      const body = pieceBytes(piece);
      return [lp(piece.id), uvarint(body.length), body];
    }),
  ]);
}
function servingIndex(value: Uint8Array): Uint8Array {
  const retained = SERVED_CARRIERS.get(value);
  if (retained !== undefined && exactEncodedBytes(value, retained.canonical)) return retained.index;
  // JSON's opening object byte distinguishes the canonical index from the binary transport.
  if (value[0] === 123) return value;
  let offset = 0;
  const integer = (): number => {
    let result = 0,
      shift = 0;
    while (true) {
      const byte = value[offset++];
      if (byte === undefined || shift > 49) throw new RangeError("native serving integer");
      result += (byte & 127) * 2 ** shift;
      if (!Number.isSafeInteger(result)) throw new RangeError("native serving integer");
      if (byte < 128) return result;
      shift += 7;
    }
  };
  const body = (): Uint8Array => {
    const size = integer();
    if (size > value.length - offset) throw new RangeError("native serving size");
    const result = value.slice(offset, offset + size);
    offset += size;
    return result;
  };
  if (DEC.decode(body()) !== NATIVE_SERVING_DOMAIN) throw new RangeError("native serving domain");
  const index = body();
  const count = integer();
  if (count > value.length - offset) throw new RangeError("native serving count");
  const pieces = Array.from({ length: count }, () => ({
    id: DEC.decode(body()) as `b3:${string}`,
    bytes: body(),
  }));
  if (offset !== value.length) throw new RangeError("native serving trailing bytes");
  bindNativeSolidDataOperationsPiecesV1(index, pieces);
  if (!exactEncodedBytes(value, nativeSolidDataOperationsServingBytesV1(index)))
    throw new RangeError("noncanonical native serving");
  SERVED_CARRIERS.set(value, { canonical: value.slice(), index });
  return index;
}
export function nativeSolidDataOperationsEntryDigestV1(value: Uint8Array): `b3:${string}` {
  try {
    const index = servingIndex(value);
    readIndex(index);
    workCount("program.native-data-index.hashed.bytes", index.length);
    return hashCanonicalId("b3:", index);
  } catch (error) {
    if (error instanceof NativeSolidDataOperationsError) throw error;
    return refuse("malformed-artifact", "native serving entry");
  }
}
export function decodeNativeSolidDataOperations(value: unknown): NativeSolidDataOperations {
  try {
    const bytes =
      value instanceof Uint8Array
        ? value
        : Array.isArray(value) &&
            value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
          ? Uint8Array.from(value)
          : undefined;
    if (bytes === undefined) throw new RangeError("native entry bytes");
    const known = CARRIERS.has(bytes) || SERVED_CARRIERS.has(bytes);
    const carrier = checkedCarrier(servingIndex(bytes));
    if (known) workCount("program.native-data-decode.reused");
    return carrier.operations;
  } catch (error) {
    if (error instanceof NativeSolidDataOperationsError && error.reason !== "malformed-artifact")
      throw error;
    return refuse("malformed-artifact", "encoded entry");
  }
}
export function encodeNativeSolidDataOperations(value: unknown): Uint8Array {
  const retained =
    typeof value === "object" && value !== null
      ? OPERATIONS_CARRIERS.get(value as NativeSolidDataOperations)
      : undefined;
  const carrier = retained ?? createCarrier(admitNativeSolidDataOperations(value));
  return nativeSolidDataOperationsServingBytesV1(carrier.bytes);
}

/**
 * Admit the one complete value and encode exactly that detached admitted copy.
 * Compiler lanes consume this interface instead of retaining partial manifests.
 */
export function admitNativeSolidDataOperationsArtifact(
  value: unknown,
  owner?: (family: NativeSolidDataOperationsFamilyV1, row: object) => string,
): AdmittedNativeSolidDataOperationsArtifact {
  const operations = admitNativeSolidDataOperations(value);
  const bytes = createCarrier(operations, owner).bytes;
  const artifact: AdmittedNativeSolidDataOperationsArtifact = Object.freeze({
    [ADMITTED_NATIVE_SOLID_DATA_OPERATIONS_ARTIFACT]: true as const,
    operations,
    entry: Object.freeze({ key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY }),
  });
  admittedNativeSolidDataOperationsArtifacts.set(artifact, bytes);
  return artifact;
}

/**
 * Checked publication accessor: structural lookalikes never expose entry bytes. Each call returns a
 * fresh copy of the admitted canonical bytes.
 */
export function nativeSolidDataOperationsEntryBytesOf(value: unknown): Uint8Array {
  const bytes =
    typeof value === "object" && value !== null
      ? admittedNativeSolidDataOperationsArtifacts.get(value)
      : undefined;
  if (bytes === undefined) {
    throw new NativeSolidDataOperationsError("roster-disagreement", "admitted-artifact");
  }
  return copyNativeSolidDataOperationsEntryV1(bytes);
}

/** Checked consumer accessor: only the assembly's process-admitted artifact exposes its roster. */
export function nativeSolidDataOperationsOf(value: unknown): NativeSolidDataOperations {
  if (
    typeof value !== "object" ||
    value === null ||
    !admittedNativeSolidDataOperationsArtifacts.has(value)
  ) {
    throw new NativeSolidDataOperationsError("roster-disagreement", "admitted-artifact");
  }
  return (value as AdmittedNativeSolidDataOperationsArtifact).operations;
}

export async function bindNativeSolidDataOperations(input: {
  readonly operations: unknown;
  readonly imageManifest: ReleaseImageManifest;
  readonly releaseImageId: string;
}): Promise<BoundNativeSolidDataOperations> {
  const retained =
    typeof input.operations === "object" && input.operations !== null
      ? OPERATIONS_CARRIERS.get(input.operations as NativeSolidDataOperations)
      : undefined;
  const operations = retained?.operations ?? admitNativeSolidDataOperations(input.operations);
  if (!isReleaseImageId(input.releaseImageId)) {
    return refuse("release-image-mismatch", "releaseImageId");
  }
  let recomputed: ReleaseImageId;
  try {
    recomputed = await releaseImageIdOf(input.imageManifest);
  } catch {
    return refuse("release-image-mismatch", "imageManifest");
  }
  if (recomputed !== input.releaseImageId) {
    return refuse("release-image-mismatch", "releaseImageId");
  }
  const entry = input.imageManifest.entries.find(
    (candidate) => candidate.key === NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  );
  if (entry === undefined) {
    return refuse("image-entry-missing", NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
  }
  const digest = nativeSolidDataOperationsEntryDigestV1(
    (retained ?? createCarrier(operations)).bytes,
  );
  if (digest !== entry.digest) {
    return refuse("image-entry-digest-mismatch", NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
  }
  const bound = Object.freeze({
    releaseImageId: recomputed,
    operations,
    [BOUND_NATIVE_SOLID_DATA_OPERATIONS]: true as const,
  });
  boundNativeSolidDataOperations.add(bound);
  return bound;
}

/** Checked serving accessor: structural image/roster pairs carry no authority. */
export function boundNativeSolidDataOperationsOf(value: unknown): BoundNativeSolidDataOperations {
  if (typeof value !== "object" || value === null || !boundNativeSolidDataOperations.has(value)) {
    throw new NativeSolidDataOperationsError("release-image-mismatch", "bound-artifact");
  }
  return value as BoundNativeSolidDataOperations;
}
