/** Closed typed handler-rejection projection shared by durable publication and native HTTP consumers. */
export interface TypedHandlerRejectDiagnostic {
  readonly code:
    | "KST_FUEL_EXHAUSTED"
    | "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS"
    | "KST_STORAGE_ACCESS_DENIED"
    | "KST_STORAGE_REQUEST_INVALID"
    | "KST_UNCAUGHT_THROW"
    | "KST_BULK_CREATE_ROWS_INVALID"
    | "KST_COLLECTION_OPERATION_INVALID"
    | "KST_REQUIRED_FIELD_MISSING"
    | "KST_ENUM_VALUE_INVALID"
    | "KST_FIELD_TYPE_MISMATCH"
    | "KST_RESERVED_FIELD_WRITTEN"
    | "KST_UNKNOWN_FIELD"
    | "KST_UNIQUE_FIELD_CONFLICT"
    | "KST_REFERENCE_CONSTRAINT_VIOLATED"
    | "KST_WRITE_TARGET_STALE"
    | "KST_PREVIEW_BLOCKS_DATA_ACCESS"
    | "KST_PREVIEW_BLOCKS_UPLOAD_GRANT"
    | "KST_ACCESS_RULE_DENIED"
    | "KST_FIELD_ACCESS_DENIED"
    | "KST_OWNER_FIELD_DENIED"
    | "KST_DATABASE_EXECUTION_FAILED"
    | "KST_WRITE_IN_QUERY"
    | "KST_QUERY_HOST_AUTHORITY_FAILED"
    | "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED"
    | "KST_BROWSER_STORAGE_QUOTA_EXCEEDED"
    | "KST_RELATIONSHIP_OPTIONS_TOO_MANY";
  readonly fault: "user" | "system";
  readonly message: string;
  readonly thrown?: string;
  readonly repair: {
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  };
}

const TYPED_CODES: ReadonlySet<string> = new Set<TypedHandlerRejectDiagnostic["code"]>([
  "KST_FUEL_EXHAUSTED",
  "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
  "KST_STORAGE_ACCESS_DENIED",
  "KST_STORAGE_REQUEST_INVALID",
  "KST_UNCAUGHT_THROW",
  "KST_BULK_CREATE_ROWS_INVALID",
  "KST_COLLECTION_OPERATION_INVALID",
  "KST_REQUIRED_FIELD_MISSING",
  "KST_ENUM_VALUE_INVALID",
  "KST_FIELD_TYPE_MISMATCH",
  "KST_RESERVED_FIELD_WRITTEN",
  "KST_UNKNOWN_FIELD",
  "KST_UNIQUE_FIELD_CONFLICT",
  "KST_REFERENCE_CONSTRAINT_VIOLATED",
  "KST_WRITE_TARGET_STALE",
  "KST_PREVIEW_BLOCKS_DATA_ACCESS",
  "KST_PREVIEW_BLOCKS_UPLOAD_GRANT",
  "KST_ACCESS_RULE_DENIED",
  "KST_FIELD_ACCESS_DENIED",
  "KST_OWNER_FIELD_DENIED",
  "KST_DATABASE_EXECUTION_FAILED",
  "KST_WRITE_IN_QUERY",
  "KST_QUERY_HOST_AUTHORITY_FAILED",
  "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
  "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
  "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
]);

/** Whether {@link handlerRejectDiagnostic} has a row for `code`, which then alone decides its shape. */
export const isTypedHandlerRejectCode = (code: unknown): boolean =>
  typeof code === "string" && TYPED_CODES.has(code);

const REASONS = new Set([
  "unknown-collection",
  "unknown-field",
  "invalid-value",
  "invalid-option",
  "invalid-filter",
  "invalid-select",
  "invalid-sort",
  "invalid-pagination",
  "stale-generation",
]);
const OPERATIONS = new Set([
  "find",
  "findById",
  "findOne",
  "count",
  "aggregate",
  "distinct",
  "create",
  "createMany",
  "update",
  "remove",
  "updateMany",
  "removeMany",
  "relationshipOptions",
]);

/** Why `Storage.grantUpload` refused: KST_STORAGE_REQUEST_INVALID `correct-storage-request`. */
export type StorageGrantRefusalReason =
  | "bad-policy"
  | "accept"
  | "max-bytes"
  | "no-project-database"
  | "query";

export const STORAGE_GRANT_REFUSAL_REASONS: ReadonlySet<string> =
  new Set<StorageGrantRefusalReason>([
    "bad-policy",
    "accept",
    "max-bytes",
    "no-project-database",
    "query",
  ]);

function dataRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => typeof key !== "string" || ![...required, ...optional].includes(key))
  )
    return undefined;
  const copy: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.enumerable !== true || !("value" in descriptor)) return undefined;
    Object.defineProperty(copy, key, { value: descriptor.value, enumerable: true });
  }
  return copy;
}

/** Never publish an authored exception message; reconstruct the producer's fixed reason message. */
function collectionOperationDiagnostic(
  code: unknown,
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (code !== "KST_COLLECTION_OPERATION_INVALID" || fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    if (row?.id !== "correct-collection-operation") return undefined;
    const params = dataRecord(row.params, ["reason", "operation", "path"], ["collection"]);
    if (
      params === undefined ||
      typeof params.reason !== "string" ||
      !REASONS.has(params.reason) ||
      typeof params.operation !== "string" ||
      !OPERATIONS.has(params.operation) ||
      typeof params.path !== "string" ||
      params.path.length === 0 ||
      (Object.hasOwn(params, "collection") && typeof params.collection !== "string")
    )
      return undefined;
    return Object.freeze({
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      message: `KST_COLLECTION_OPERATION_INVALID: ${params.reason}`,
      repair: Object.freeze({
        id: "correct-collection-operation",
        params: Object.freeze({
          reason: params.reason,
          operation: params.operation,
          path: params.path,
          ...(typeof params.collection === "string" ? { collection: params.collection } : {}),
        }),
      }),
    });
  } catch {
    return undefined;
  }
}

const ACCESS_RULE_REFUSALS = {
  KST_ACCESS_RULE_DENIED: {
    id: "satisfy-access-rule",
    reason: "row-fails-access-rule",
    detail: "operation",
  },
  KST_FIELD_ACCESS_DENIED: {
    id: "omit-denied-field",
    reason: "field-write-denied",
    detail: "field",
  },
  KST_OWNER_FIELD_DENIED: {
    id: "omit-owner-field",
    reason: "owner-field-refused",
    detail: "field",
  },
} as const;

/** A write the collection's access rule refused: its collection and one name, never rule content. */
function accessRuleDiagnostic(
  code: unknown,
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (
    code !== "KST_ACCESS_RULE_DENIED" &&
    code !== "KST_FIELD_ACCESS_DENIED" &&
    code !== "KST_OWNER_FIELD_DENIED"
  )
    return undefined;
  if (fault !== "user") return undefined;
  try {
    const { id, reason, detail } = ACCESS_RULE_REFUSALS[code];
    const row = dataRecord(repair, ["id", "params"]);
    if (row?.id !== id) return undefined;
    const params = dataRecord(row.params, ["reason", "collection", detail]);
    if (
      params?.reason !== reason ||
      !boundedName(params.collection) ||
      !boundedName(params[detail])
    )
      return undefined;
    return Object.freeze({
      code,
      fault: "user",
      message: `${code}: ${reason}`,
      repair: Object.freeze({
        id,
        params: Object.freeze({
          reason,
          collection: params.collection,
          [detail]: params[detail],
        }),
      }),
    });
  } catch {
    return undefined;
  }
}

/** The write-shape codes a create row may carry with no repair (`@karst/db/shape` `validate`). */
const CREATE_ROW_SHAPE_CODES: ReadonlySet<string> = new Set([
  "KST_REQUIRED_FIELD_MISSING",
  "KST_ENUM_VALUE_INVALID",
  "KST_FIELD_TYPE_MISMATCH",
  "KST_RESERVED_FIELD_WRITTEN",
  "KST_UNKNOWN_FIELD",
]);

/** Batch validation keeps only known create diagnostics, indexed in authored row order. */
function createRowsDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    if (row?.id !== "correct-create-rows") return undefined;
    const params = dataRecord(row.params, ["reason", "collection", "errors"]);
    if (
      params?.reason !== "invalid-create-rows" ||
      typeof params.collection !== "string" ||
      !Array.isArray(params.errors) ||
      params.errors.length === 0
    )
      return undefined;
    const errors = [];
    let previous = -1;
    for (let offset = 0; offset < params.errors.length; offset++) {
      const member = Object.getOwnPropertyDescriptor(params.errors, String(offset));
      const item = dataRecord(member && "value" in member ? member.value : undefined, [
        "index",
        "diagnostic",
      ]);
      if (!item || !Number.isSafeInteger(item.index) || (item.index as number) <= previous)
        return undefined;
      const diagnostic = dataRecord(item.diagnostic, ["code", "fault", "message"], ["repair"]);
      if (!diagnostic || diagnostic.fault !== "user" || typeof diagnostic.message !== "string")
        return undefined;
      let admitted;
      if (diagnostic.code === "KST_COLLECTION_OPERATION_INVALID") {
        admitted = collectionOperationDiagnostic(
          diagnostic.code,
          diagnostic.fault,
          diagnostic.repair,
        );
        if (
          admitted?.repair.params.operation !== "create" ||
          admitted.repair.params.collection !== params.collection
        )
          return undefined;
      } else if (
        diagnostic.code === "KST_FIELD_ACCESS_DENIED" ||
        diagnostic.code === "KST_OWNER_FIELD_DENIED"
      ) {
        admitted = accessRuleDiagnostic(diagnostic.code, diagnostic.fault, diagnostic.repair);
        if (admitted?.repair.params.collection !== params.collection) return undefined;
      } else {
        if (
          typeof diagnostic.code !== "string" ||
          !CREATE_ROW_SHAPE_CODES.has(diagnostic.code) ||
          Object.hasOwn(diagnostic, "repair")
        )
          return undefined;
        // Shape validation's message is part of this closed row diagnostic, never the outer throw.
        admitted = Object.freeze({
          code: diagnostic.code,
          fault: "user" as const,
          message: diagnostic.message,
        });
      }
      previous = item.index as number;
      errors.push(Object.freeze({ index: previous, diagnostic: admitted }));
    }
    return Object.freeze({
      code: "KST_BULK_CREATE_ROWS_INVALID",
      fault: "user",
      message: "KST_BULK_CREATE_ROWS_INVALID: invalid-create-rows",
      repair: Object.freeze({
        id: "correct-create-rows",
        params: Object.freeze({
          reason: "invalid-create-rows",
          collection: params.collection,
          errors: Object.freeze(errors),
        }),
      }),
    });
  } catch {
    return undefined;
  }
}

function dataValue(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value;
}

function boundedName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function applicationDatabaseRepairParams(
  code: string | undefined,
  id: string,
  value: unknown,
): Readonly<Record<string, string>> | undefined {
  if (code === "KST_UNIQUE_FIELD_CONFLICT" && id === "deduplicate-values-and-retry") {
    const params = dataRecord(value, ["entity", "field"]);
    const entity = params === undefined ? undefined : dataValue(params, "entity");
    const field = params === undefined ? undefined : dataValue(params, "field");
    return boundedName(entity) && boundedName(field) ? Object.freeze({ entity, field }) : undefined;
  }
  if (code === "KST_REFERENCE_CONSTRAINT_VIOLATED" && id === "resolve-reference-constraint") {
    const params = dataRecord(value, [
      "reason",
      "sourceEntity",
      "field",
      "targetEntity",
      "targetId",
    ]);
    if (params === undefined) return undefined;
    const reason = dataValue(params, "reason");
    const sourceEntity = dataValue(params, "sourceEntity");
    const field = dataValue(params, "field");
    const targetEntity = dataValue(params, "targetEntity");
    const targetId = dataValue(params, "targetId");
    if (
      (reason !== "missing-target" && reason !== "restrict-delete") ||
      !boundedName(sourceEntity) ||
      !boundedName(field) ||
      !boundedName(targetEntity) ||
      typeof targetId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)
    )
      return undefined;
    return Object.freeze({ reason, sourceEntity, field, targetEntity, targetId });
  }
  if (code === "KST_WRITE_TARGET_STALE" && id === "refresh-row-and-retry") {
    const params = dataRecord(value, ["op", "entity", "id"]);
    if (params === undefined) return undefined;
    const op = dataValue(params, "op");
    const entity = dataValue(params, "entity");
    const rowId = dataValue(params, "id");
    return (op === "update" ||
      op === "delete" ||
      op === "remove" ||
      op === "updateMany" ||
      op === "removeMany") &&
      boundedName(entity) &&
      boundedName(rowId)
      ? Object.freeze({ op, entity, id: rowId })
      : undefined;
  }
  if (code === "KST_DATABASE_EXECUTION_FAILED" && id === "report-system-fault") {
    const params = dataRecord(value, ["component", "phase", "reason"]);
    if (params === undefined || dataValue(params, "component") !== "physical-database") {
      return undefined;
    }
    const phase = dataValue(params, "phase");
    const reason = dataValue(params, "reason");
    const valid =
      (phase === "bind" && reason === "vehicle-failure") ||
      (phase === "execute" &&
        (reason === "vehicle-failure" ||
          reason === "malformed-wrapper" ||
          reason === "malformed-write-values" ||
          reason === "change-journal-uninitialized" ||
          reason === "change-journal-incarnation-mismatch" ||
          reason === "change-journal-compaction-refused" ||
          reason === "change-journal-already-appended")) ||
      (phase === "translate" &&
        (reason === "primary-key-collision" ||
          reason === "unresolved-constraint" ||
          reason === "unbranded-cause" ||
          reason === "vehicle-failure")) ||
      (phase === "decode-result" &&
        (reason === "malformed-result" ||
          reason === "malformed-affected-count" ||
          reason === "change-journal-corrupt")) ||
      (phase === "session-scope" && reason === "session-refusal");
    return valid && typeof phase === "string" && typeof reason === "string"
      ? Object.freeze({ component: "physical-database", phase, reason })
      : undefined;
  }
  return undefined;
}

function querySnapshotWriteRepairParams(
  code: string | undefined,
  id: string,
  value: unknown,
): Readonly<Record<string, string>> | undefined {
  if (code !== "KST_QUERY_HOST_AUTHORITY_FAILED" || id !== "report-system-fault") return undefined;
  const params = dataRecord(value, ["reason"]);
  return params !== undefined && dataValue(params, "reason") === "query-snapshot-write"
    ? Object.freeze({ reason: "query-snapshot-write" })
    : undefined;
}

/** KST_WRITE_IN_QUERY as a user fault: the Worker refused a query's write; params name the query. */
function queryWriteDiagnostic(repair: unknown): TypedHandlerRejectDiagnostic | undefined {
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["reason", "query"]);
    const query = params === undefined ? undefined : dataValue(params, "query");
    if (
      row?.id !== "move-write-out-of-query" ||
      params === undefined ||
      dataValue(params, "reason") !== "query-snapshot-write" ||
      !boundedName(query)
    )
      return undefined;
    return Object.freeze({
      code: "KST_WRITE_IN_QUERY",
      fault: "user",
      message: "KST_WRITE_IN_QUERY",
      repair: Object.freeze({
        id: "move-write-out-of-query",
        params: Object.freeze({ reason: "query-snapshot-write", query }),
      }),
    });
  } catch {
    return undefined;
  }
}

const RESPONSE_HELPER_REASONS = new Set(["thrown", "unsupported-response", "outside-action"]);

/** KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: an unsupported server action response helper (closed `reason`). */
function responseHelperDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["reason"]);
    const reason = params === undefined ? undefined : dataValue(params, "reason");
    if (
      row?.id !== "use-supported-response-helper" ||
      typeof reason !== "string" ||
      !RESPONSE_HELPER_REASONS.has(reason)
    )
      return undefined;
    return Object.freeze({
      code: "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
      fault: "user",
      message: `KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: ${reason}`,
      repair: Object.freeze({
        id: "use-supported-response-helper",
        params: Object.freeze({ reason }),
      }),
    });
  } catch {
    return undefined;
  }
}

/** KST_RELATIONSHIP_OPTIONS_TOO_MANY: `relationshipOptions` found more than 500 targets (`karst/db`). */
function relationshipOptionsDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["collection", "limit"]);
    const collection = params === undefined ? undefined : dataValue(params, "collection");
    if (
      row?.id !== "narrow-relationship-options" ||
      !boundedName(collection) ||
      dataValue(params!, "limit") !== 500
    )
      return undefined;
    return Object.freeze({
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      message:
        "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
      repair: Object.freeze({
        id: "narrow-relationship-options",
        params: Object.freeze({ collection, limit: 500 }),
      }),
    });
  } catch {
    return undefined;
  }
}

/**
 * KST_FUEL_EXHAUSTED from an interpreted application server entry: the module and export that ran out of
 * their per-call fuel, and the `"use esm"` directive that runs the module compiled, with no fuel.
 * The Worker mints it (`nf-worker-runtime.ts`); every consumer rebuilds it from its params.
 */
export function serverFuelExhaustedDiagnostic(
  modulePath: string,
  exportName: string,
  budget: number,
): TypedHandlerRejectDiagnostic {
  return Object.freeze({
    code: "KST_FUEL_EXHAUSTED",
    fault: "user",
    message:
      `KST_FUEL_EXHAUSTED: ${exportName} in ${modulePath} ran out of interpreter fuel ` +
      `(${String(budget)} steps per call). Do less work per call, or add "use esm" to ` +
      `${modulePath} to run it as compiled JavaScript, which has no step budget.`,
    repair: Object.freeze({
      id: "reduce-iteration-or-split-node",
      params: Object.freeze({
        reason: "fuel-exhausted",
        modulePath,
        exportName,
        budget,
        directive: "use esm",
      }),
    }),
  });
}

function fuelExhaustedDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params =
      row === undefined
        ? undefined
        : dataRecord(row.params, ["reason", "modulePath", "exportName", "budget", "directive"]);
    if (
      row?.id !== "reduce-iteration-or-split-node" ||
      params === undefined ||
      dataValue(params, "reason") !== "fuel-exhausted" ||
      dataValue(params, "directive") !== "use esm"
    )
      return undefined;
    const modulePath = dataValue(params, "modulePath");
    const exportName = dataValue(params, "exportName");
    const budget = dataValue(params, "budget");
    if (
      !boundedName(modulePath) ||
      !boundedName(exportName) ||
      typeof budget !== "number" ||
      !Number.isSafeInteger(budget) ||
      budget <= 0
    )
      return undefined;
    return serverFuelExhaustedDiagnostic(modulePath, exportName, budget);
  } catch {
    return undefined;
  }
}

/** KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS: capability reach outside the route's declared envelope. */
function capabilityDeniedDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["add", "remove"]);
    const add = params === undefined ? undefined : dataValue(params, "add");
    const remove = params === undefined ? undefined : dataValue(params, "remove");
    if (
      row?.id !== "sync-declaration" ||
      !Array.isArray(add) ||
      !Array.isArray(remove) ||
      ![...add, ...remove].every(boundedName)
    )
      return undefined;
    return Object.freeze({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
      message: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      repair: Object.freeze({
        id: "sync-declaration",
        params: Object.freeze({ add: Object.freeze([...add]), remove: Object.freeze([...remove]) }),
      }),
    });
  } catch {
    return undefined;
  }
}

/** KST_STORAGE_REQUEST_INVALID, KST_STORAGE_ACCESS_DENIED: `Storage` refused the request or holds no such object. */
function storageDiagnostic(
  code: "KST_STORAGE_ACCESS_DENIED" | "KST_STORAGE_REQUEST_INVALID",
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["reason"]);
    const reason = params === undefined ? undefined : dataValue(params, "reason");
    if (typeof reason !== "string") return undefined;
    const admitted =
      code === "KST_STORAGE_REQUEST_INVALID"
        ? row?.id === "correct-storage-request" &&
          (reason === "bad-request" || STORAGE_GRANT_REFUSAL_REASONS.has(reason))
        : row?.id === "check-storage-authorization" && reason === "not-found";
    if (!admitted) return undefined;
    return Object.freeze({
      code,
      fault: "user",
      message: `${code}: ${reason}`,
      repair: Object.freeze({ id: row!.id as string, params: Object.freeze({ reason }) }),
    });
  } catch {
    return undefined;
  }
}

/**
 * Set to `1` on a page's request while the page shows a partial component preview, by the page
 * itself or by the gateway that showed it. The host and the program owner then refuse the request
 * if it writes (KST_PREVIEW_BLOCKS_DATA_ACCESS). It only takes authority away, so it needs no
 * credential and the gateway passes a browser's copy on.
 */
export const PARTIAL_PREVIEW_HEADER = "x-karst-partial-preview";
/**
 * Set to `agent` on a page's server call while the page runs an agent's app action (`app_act`,
 * `app_observe`); the invocation journal records the row's `requester` from it, `person` without
 * it. It attributes a call and grants nothing, so it needs no credential.
 */
export const REQUESTER_HEADER = "x-karst-requester";
/** KST_PREVIEW_BLOCKS_DATA_ACCESS for a request: the fixed text a page shows, which says why and when to retry. */
export const MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS =
  "KST_PREVIEW_BLOCKS_DATA_ACCESS: this request did not reach the app's data: a preview of an unsaved change to this app is in progress, and nothing can be read or written by actions until it ends, usually within a few seconds. Nothing was written. Try again shortly.";
/** KST_PREVIEW_BLOCKS_DATA_ACCESS `use: "program"`. */
export const MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS =
  "KST_PREVIEW_BLOCKS_DATA_ACCESS: this program call did not run: a preview of an unsaved change to this app is in progress, and programs cannot start or run until it ends, usually within a few seconds. Try again shortly.";
/** KST_PREVIEW_BLOCKS_DATA_ACCESS `reason: "environment-apply"` (always `use: "program"`). */
export const MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS =
  "KST_PREVIEW_BLOCKS_DATA_ACCESS: this program call did not run: a change to this app's environment is being applied, and programs cannot start or run until it ends, usually within a few seconds. Try again shortly.";
export const MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT =
  "KST_PREVIEW_BLOCKS_UPLOAD_GRANT: no upload was granted: a preview of an unsaved change to this app is in progress, and files cannot be stored until it ends, usually within a few seconds. Try again shortly.";
const PREVIEW_DATA_USES = new Set(["read", "write", "transaction", "program"]);

/**
 * KST_PREVIEW_BLOCKS_DATA_ACCESS and KST_PREVIEW_BLOCKS_UPLOAD_GRANT: a server preview refused the request before any statement. The wire
 * carries the fixed message its repair names (`retry-after`, reason `preview-in-progress`, and for
 * KST_PREVIEW_BLOCKS_DATA_ACCESS its `use`). KST_PREVIEW_BLOCKS_DATA_ACCESS `environment-apply` with `use: "program"`: an environment change
 * applying in place refused a program entry point.
 */
function previewInProgressDiagnostic(
  code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" | "KST_PREVIEW_BLOCKS_UPLOAD_GRANT",
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    if (row?.id !== "retry-after") return undefined;
    const params = dataRecord(
      row.params,
      code === "KST_PREVIEW_BLOCKS_DATA_ACCESS" ? ["reason", "use"] : ["reason"],
    );
    if (params === undefined) return undefined;
    if (
      code === "KST_PREVIEW_BLOCKS_DATA_ACCESS" &&
      dataValue(params, "reason") === "environment-apply" &&
      dataValue(params, "use") === "program"
    )
      return Object.freeze({
        code,
        fault,
        message: MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS,
        repair: Object.freeze({
          id: "retry-after",
          params: Object.freeze({ reason: "environment-apply", use: "program" }),
        }),
      });
    if (dataValue(params, "reason") !== "preview-in-progress") return undefined;
    if (code === "KST_PREVIEW_BLOCKS_UPLOAD_GRANT")
      return Object.freeze({
        code,
        fault,
        message: MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT,
        repair: Object.freeze({
          id: "retry-after",
          params: Object.freeze({ reason: "preview-in-progress" }),
        }),
      });
    const use = dataValue(params, "use");
    if (typeof use !== "string" || !PREVIEW_DATA_USES.has(use)) return undefined;
    return Object.freeze({
      code,
      fault,
      message:
        use === "program"
          ? MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS
          : MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
      repair: Object.freeze({
        id: "retry-after",
        params: Object.freeze({ reason: "preview-in-progress", use }),
      }),
    });
  } catch {
    return undefined;
  }
}

const STORAGE_QUOTA_COMPONENTS = new Set(["browser-pglite", "browser-sqlite"]);

/**
 * KST_BROWSER_STORAGE_QUOTA_EXCEEDED: the browser refused an application database's durable write for quota. The wire carries
 * only the fixed message and the engine its repair names, never the storage failure itself.
 */
function storageQuotaDiagnostic(
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    const params = row === undefined ? undefined : dataRecord(row.params, ["component"]);
    const component = params === undefined ? undefined : dataValue(params, "component");
    if (
      row?.id !== "free-browser-storage" ||
      typeof component !== "string" ||
      !STORAGE_QUOTA_COMPONENTS.has(component)
    )
      return undefined;
    return Object.freeze({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      message: `KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (${component}): storage is full`,
      repair: Object.freeze({
        id: "free-browser-storage",
        params: Object.freeze({ component }),
      }),
    });
  } catch {
    return undefined;
  }
}

/** Rebuild closed repairs and the explicitly marked, bounded authored throw projection. */
/**
 * KST_REQUIRED_FIELD_MISSING, KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, KST_RESERVED_FIELD_WRITTEN, KST_UNKNOWN_FIELD: a refused write value.
 * Its message is the code and the shape message (`detail`, `writeValueRepair`), such as
 * `KST_FIELD_TYPE_MISMATCH: field "lastWatered" expects a valid Date`.
 */
function writeValueDiagnostic(
  code: TypedHandlerRejectDiagnostic["code"],
  fault: unknown,
  repair: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (fault !== "user") return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    if (row?.id !== "correct-write-value") return undefined;
    const params = dataRecord(row.params, ["entity", "field", "detail"]);
    if (params === undefined) return undefined;
    const entity = dataValue(params, "entity");
    const field = dataValue(params, "field");
    const detail = dataValue(params, "detail");
    if (
      !boundedName(entity) ||
      !boundedName(field) ||
      typeof detail !== "string" ||
      detail.length === 0 ||
      detail.length > 240
    )
      return undefined;
    return Object.freeze({
      code,
      fault,
      message: `${code}: ${detail}`,
      repair: Object.freeze({
        id: "correct-write-value",
        params: Object.freeze({ entity, field, detail }),
      }),
    });
  } catch {
    return undefined;
  }
}

export function handlerRejectDiagnostic(
  code: unknown,
  fault: unknown,
  repair: unknown,
  thrown?: unknown,
): TypedHandlerRejectDiagnostic | undefined {
  if (code === "KST_UNCAUGHT_THROW") {
    if (fault !== "user" || typeof thrown !== "string" || thrown.length > 4096) return undefined;
    try {
      const row = dataRecord(repair, ["id", "params"]);
      const params = row === undefined ? undefined : dataRecord(row.params, ["add", "remove"]);
      if (
        row?.id !== "inspect-thrown-value" ||
        params === undefined ||
        !Array.isArray(params.add) ||
        params.add.length !== 0 ||
        !Array.isArray(params.remove) ||
        params.remove.length !== 0
      )
        return undefined;
      return Object.freeze({
        code,
        fault,
        message: thrown,
        thrown,
        repair: Object.freeze({
          id: "inspect-thrown-value",
          params: Object.freeze({ add: Object.freeze([]), remove: Object.freeze([]) }),
        }),
      });
    } catch {
      return undefined;
    }
  }
  if (code === "KST_FUEL_EXHAUSTED") return fuelExhaustedDiagnostic(fault, repair);
  if (code === "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS")
    return capabilityDeniedDiagnostic(fault, repair);
  if (code === "KST_STORAGE_ACCESS_DENIED" || code === "KST_STORAGE_REQUEST_INVALID")
    return storageDiagnostic(code, fault, repair);
  if (code === "KST_BULK_CREATE_ROWS_INVALID") return createRowsDiagnostic(fault, repair);
  if (
    code === "KST_ACCESS_RULE_DENIED" ||
    code === "KST_FIELD_ACCESS_DENIED" ||
    code === "KST_OWNER_FIELD_DENIED"
  )
    return accessRuleDiagnostic(code, fault, repair);
  if (code === "KST_COLLECTION_OPERATION_INVALID")
    return collectionOperationDiagnostic(code, fault, repair);
  if (
    code === "KST_REQUIRED_FIELD_MISSING" ||
    code === "KST_ENUM_VALUE_INVALID" ||
    code === "KST_FIELD_TYPE_MISMATCH" ||
    code === "KST_RESERVED_FIELD_WRITTEN" ||
    code === "KST_UNKNOWN_FIELD"
  )
    return writeValueDiagnostic(code, fault, repair);
  if (code === "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED")
    return responseHelperDiagnostic(fault, repair);
  if (code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED") return storageQuotaDiagnostic(fault, repair);
  if (code === "KST_PREVIEW_BLOCKS_DATA_ACCESS" || code === "KST_PREVIEW_BLOCKS_UPLOAD_GRANT")
    return previewInProgressDiagnostic(code, fault, repair);
  if (code === "KST_RELATIONSHIP_OPTIONS_TOO_MANY")
    return relationshipOptionsDiagnostic(fault, repair);
  if (code === "KST_WRITE_IN_QUERY" && fault === "user") return queryWriteDiagnostic(repair);
  const userCode =
    code === "KST_UNIQUE_FIELD_CONFLICT" ||
    code === "KST_REFERENCE_CONSTRAINT_VIOLATED" ||
    code === "KST_WRITE_TARGET_STALE";
  const systemCode =
    code === "KST_DATABASE_EXECUTION_FAILED" || code === "KST_QUERY_HOST_AUTHORITY_FAILED";
  if ((!userCode && !systemCode) || fault !== (userCode ? "user" : "system")) return undefined;
  try {
    const row = dataRecord(repair, ["id", "params"]);
    if (row === undefined || typeof row.id !== "string") return undefined;
    const params =
      applicationDatabaseRepairParams(code, row.id, row.params) ??
      querySnapshotWriteRepairParams(code, row.id, row.params);
    if (params === undefined) return undefined;
    return Object.freeze({
      code,
      fault: userCode ? "user" : "system",
      message: code,
      repair: Object.freeze({ id: row.id, params }),
    });
  } catch {
    return undefined;
  }
}
