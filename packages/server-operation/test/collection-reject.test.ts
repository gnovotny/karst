// The collection runtime's own drizzle instance; this package has no drizzle-orm dependency.
import { boolean, pgTable, text } from "../../db/node_modules/drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { handlerRejectDiagnostic } from "../src/handler-reject-diagnostic";
import { publishHandlerReject, validatePublishedHandlerReject } from "../src/handler-reject";
import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
  CollectionOperationError,
  type CollectionOperationPort,
  type CollectionSchema,
} from "../../db/src/collection-runtime";
import { collectionDialect } from "../../db/src/collection-dialect-pg";

const repair = {
  id: "correct-collection-operation",
  params: {
    reason: "invalid-value",
    operation: "update",
    collection: "task",
    path: "options.data.done",
  },
};

describe("access rule refusals", () => {
  const cases = [
    [
      "KST_ACCESS_RULE_DENIED",
      "satisfy-access-rule",
      { reason: "row-fails-access-rule", collection: "task", operation: "update" },
    ],
    [
      "KST_FIELD_ACCESS_DENIED",
      "omit-denied-field",
      { reason: "field-write-denied", collection: "task", field: "status" },
    ],
    [
      "KST_OWNER_FIELD_DENIED",
      "omit-owner-field",
      { reason: "owner-field-refused", collection: "task", field: "ownerId" },
    ],
  ] as const;

  it.each(cases)("%s keeps its closed repair through the journal", (code, id, params) => {
    const repair = { id, params };
    const published = publishHandlerReject({ code, fault: "user", repair });
    expect(published).toEqual({ code, fault: "user", repair });
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual({
      code,
      fault: "user",
      repair,
    });
    expect(handlerRejectDiagnostic(code, "user", repair)).toEqual({
      code,
      fault: "user",
      message: `${code}: ${params.reason}`,
      repair,
    });
  });

  it.each(cases)("%s drops anything outside its closed shape", (code, id, params) => {
    for (const candidate of [
      { id: "other", params },
      { id, params: { ...params, rule: "members" } },
      { id, params: { ...params, reason: "other" } },
      { id, params: { reason: params.reason } },
    ])
      expect(publishHandlerReject({ code, fault: "user", repair: candidate })?.repair).toBe(
        undefined,
      );
    expect(publishHandlerReject({ code, fault: "system", repair: { id, params } })?.repair).toBe(
      undefined,
    );
  });

  it("a bulk create lists a field or owner refusal per row, and drops a stranger's", () => {
    const row = (code: string, repair: unknown) => ({
      index: 1,
      diagnostic: { code, fault: "user", message: `${code}: refused`, repair },
    });
    const outer = (errors: readonly unknown[]) => ({
      id: "correct-create-rows",
      params: { reason: "invalid-create-rows", collection: "task", errors },
    });
    const denied = {
      id: "omit-denied-field",
      params: { reason: "field-write-denied", collection: "task", field: "status" },
    };
    expect(
      handlerRejectDiagnostic(
        "KST_BULK_CREATE_ROWS_INVALID",
        "user",
        outer([row("KST_FIELD_ACCESS_DENIED", denied)]),
      ),
    ).toEqual({
      code: "KST_BULK_CREATE_ROWS_INVALID",
      fault: "user",
      message: "KST_BULK_CREATE_ROWS_INVALID: invalid-create-rows",
      repair: outer([
        {
          index: 1,
          diagnostic: {
            code: "KST_FIELD_ACCESS_DENIED",
            fault: "user",
            message: "KST_FIELD_ACCESS_DENIED: field-write-denied",
            repair: denied,
          },
        },
      ]),
    });
    const elsewhere = {
      ...denied,
      params: { ...denied.params, collection: "other" },
    };
    expect(
      handlerRejectDiagnostic(
        "KST_BULK_CREATE_ROWS_INVALID",
        "user",
        outer([row("KST_FIELD_ACCESS_DENIED", elsewhere)]),
      ),
    ).toBeUndefined();
  });
});

describe("collection operation rejected terminal", () => {
  it("retains the authored throw projection through journal reconstruction", () => {
    const fields = {
      code: "KST_UNCAUGHT_THROW",
      fault: "user" as const,
      thrown: "Insufficient stock; order unchanged.",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    };
    const published = publishHandlerReject(fields);
    expect(published).toEqual(fields);
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual(fields);
    expect(
      handlerRejectDiagnostic(fields.code, fields.fault, fields.repair, fields.thrown),
    ).toEqual({ ...fields, message: fields.thrown });
    let reads = 0;
    const accessor = Object.defineProperty({}, "add", {
      enumerable: true,
      get() {
        reads += 1;
        return [];
      },
    });
    for (const invalid of [
      { id: "other", params: { add: [], remove: [] } },
      { id: "inspect-thrown-value", params: { add: [], remove: [], extra: true } },
      { id: "inspect-thrown-value", params: accessor },
    ]) {
      expect(
        handlerRejectDiagnostic(fields.code, fields.fault, invalid, fields.thrown),
      ).toBeUndefined();
    }
    // Only descriptor inspection participates in the projection.
    expect(reads).toBe(0);
    expect(
      handlerRejectDiagnostic(fields.code, fields.fault, fields.repair, "x".repeat(4097)),
    ).toBeUndefined();
    expect(
      handlerRejectDiagnostic(fields.code, "system", fields.repair, fields.thrown),
    ).toBeUndefined();
  });

  it("keeps the repair of a user fault outside the table through publish and replay", () => {
    for (const repair of [
      { id: "skip-empty-insert" },
      { id: "http-capability-lifetime", params: {} },
      { id: "keep-work-inside-transaction", params: { reason: "after-commit" } },
      { id: "sync-declaration", params: { add: ["a"], remove: [] } },
    ]) {
      const published = publishHandlerReject({ code: "KST_EMPTY_INSERT", fault: "user", repair });
      expect(published).toEqual({ code: "KST_EMPTY_INSERT", fault: "user", repair });
      expect(validatePublishedHandlerReject(published)).toEqual(published);
    }
    for (const repair of [
      { id: "x", params: { reason: 1 } },
      { id: "x", params: { list: [1] } },
      { id: "x", params: { nested: { reason: "y" } } },
      { id: "x", params: [] },
      { id: "x", params: {}, extra: true },
    ]) {
      expect(publishHandlerReject({ code: "KST_EMPTY_INSERT", fault: "user", repair })).toEqual({
        code: "KST_EMPTY_INSERT",
        fault: "user",
      });
    }
    // A system fault's params stay on the server unless its table row names them.
    expect(
      publishHandlerReject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "x" } },
      }),
    ).toEqual({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN", fault: "system" });
  });

  it.each(["browser-pglite", "browser-sqlite"])(
    "retains KST_BROWSER_STORAGE_QUOTA_EXCEEDED's closed repair for %s through journal reconstruction",
    (component) => {
      const fields = {
        code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
        fault: "user" as const,
        repair: { id: "free-browser-storage", params: { component } },
      };
      expect(publishHandlerReject(fields)).toEqual(fields);
      expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(fields)))).toEqual(fields);
      expect(handlerRejectDiagnostic(fields.code, fields.fault, fields.repair)).toEqual({
        ...fields,
        message: `KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (${component}): storage is full`,
      });
      for (const invalid of [
        { id: "other", params: { component } },
        { id: "free-browser-storage", params: { component: "storage-folder" } },
        { id: "free-browser-storage", params: { component, detail: "opfs path" } },
      ]) {
        expect(publishHandlerReject({ ...fields, repair: invalid })).toEqual({
          code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
          fault: "user",
        });
      }
      expect(handlerRejectDiagnostic(fields.code, "system", fields.repair)).toBeUndefined();
    },
  );

  it("preserves the actual remove and bulk missing-row producer repair spellings", async () => {
    const schema: CollectionSchema = {
      generation: "schema:test",
      collections: {
        task: {
          key: "task",
          entity: "task",
          physicalTable: "task",
          relations: {},
          fields: {
            id: { physicalName: "id", kind: "uuid" },
            done: { physicalName: "done", kind: "boolean" },
          },
        },
      },
    };
    const database = prepareCollectionDatabase(
      schema,
      { task: pgTable("task", { id: text("id").notNull(), done: boolean("done") }) },
      collectionDialect,
    );
    const port: CollectionOperationPort = {
      async transaction(run) {
        return run(port);
      },
      // The bulk ID lookup reads only `id`; a plain remove reads nothing.
      query: async () => [["task-1"]],
      insertMany: async () => {
        throw new Error("unexpected batch");
      },
      insert: async () => {
        throw new Error("unexpected insert");
      },
      update: async () => undefined,
      remove: async () => undefined,
    };
    for (const method of ["remove", "updateMany", "removeMany"] as const) {
      const operation = captureCollectionOperation(schema, method, {
        collection: "task",
        ...(method === "remove" ? { id: "task-1" } : { where: { done: { equals: false } } }),
        ...(method === "updateMany" ? { data: { done: true } } : {}),
      });
      const error = await executeCollectionOperation(database, operation, port).catch(
        (error) => error,
      );
      if (!(error instanceof CollectionOperationError))
        throw new Error("expected authentic collection rejection");
      expect(error).toMatchObject({
        code: "KST_WRITE_TARGET_STALE",
        fault: "user",
        repair: {
          id: "refresh-row-and-retry",
          params: { op: method, entity: "task", id: "task-1" },
        },
      });
      expect(publishHandlerReject(error)?.repair).toEqual(error.repair);
    }
  });

  it("retains the exact typed collection repair through journal publication and reconstruction", () => {
    const published = publishHandlerReject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      repair,
    });
    expect(published).toEqual({ code: "KST_COLLECTION_OPERATION_INVALID", fault: "user", repair });
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual(
      published,
    );
    expect(Object.isFrozen(published?.repair)).toBe(true);
    expect(Object.isFrozen((published?.repair as typeof repair)?.params)).toBe(true);
  });

  it("retains a relationshipOptions refusal", () => {
    const options = {
      id: "correct-collection-operation",
      params: {
        reason: "invalid-option",
        operation: "relationshipOptions",
        collection: "deals",
        path: "options.field",
      },
    };
    const published = publishHandlerReject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      repair: options,
    });
    expect(published).toEqual({
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      repair: options,
    });
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual(
      published,
    );
  });

  it("retains the relationshipOptions narrowing refusal with its fixed message", () => {
    const narrow = {
      id: "narrow-relationship-options",
      params: { collection: "contacts", limit: 500 },
    };
    const published = publishHandlerReject({
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      repair: narrow,
    });
    expect(published).toEqual({
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      repair: narrow,
    });
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual(
      published,
    );
    expect(handlerRejectDiagnostic("KST_RELATIONSHIP_OPTIONS_TOO_MANY", "user", narrow)).toEqual({
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      message:
        "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
      repair: narrow,
    });
    for (const candidate of [
      { ...narrow, id: "correct-collection-operation" },
      { ...narrow, params: { collection: "contacts", limit: 501 } },
      { ...narrow, params: { collection: "contacts" } },
      { ...narrow, params: { collection: "", limit: 500 } },
      { ...narrow, params: { collection: "contacts", limit: 500, rawException: "secret" } },
    ]) {
      expect(
        publishHandlerReject({
          code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
          fault: "user",
          repair: candidate,
        })?.repair,
      ).toBeUndefined();
    }
    expect(
      publishHandlerReject({
        code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
        fault: "system",
        repair: narrow,
      })?.repair,
    ).toBeUndefined();
  });

  it("retains every indexed create diagnostic through publication and replay", () => {
    const batchRepair = {
      id: "correct-create-rows",
      params: {
        reason: "invalid-create-rows",
        collection: "task",
        errors: [
          {
            index: 0,
            diagnostic: {
              code: "KST_REQUIRED_FIELD_MISSING",
              fault: "user",
              message: 'required field "title" missing',
            },
          },
          {
            index: 2,
            diagnostic: {
              code: "KST_COLLECTION_OPERATION_INVALID",
              fault: "user",
              message: "KST_COLLECTION_OPERATION_INVALID: invalid-value",
              repair: { ...repair, params: { ...repair.params, operation: "create" } },
            },
          },
        ],
      },
    };
    const published = publishHandlerReject({
      code: "KST_BULK_CREATE_ROWS_INVALID",
      fault: "user",
      repair: batchRepair,
    });
    expect(published?.repair).toEqual(batchRepair);
    expect(validatePublishedHandlerReject(JSON.parse(JSON.stringify(published)))).toEqual(
      published,
    );
    expect(
      handlerRejectDiagnostic("KST_BULK_CREATE_ROWS_INVALID", "user", batchRepair)?.message,
    ).toBe("KST_BULK_CREATE_ROWS_INVALID: invalid-create-rows");
    expect(
      publishHandlerReject({
        code: "KST_BULK_CREATE_ROWS_INVALID",
        fault: "user",
        repair: {
          ...batchRepair,
          params: { ...batchRepair.params, errors: [...batchRepair.params.errors].reverse() },
        },
      })?.repair,
    ).toBeUndefined();
  });

  it("does not publish malformed collection repairs or invoke authored accessors", () => {
    let getterCalls = 0;
    const accessor = Object.defineProperty({ ...repair.params }, "reason", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "invalid-value";
      },
    });
    for (const candidate of [
      { ...repair, id: "arbitrary-repair" },
      { ...repair, params: { ...repair.params, reason: "invented" } },
      { ...repair, params: { ...repair.params, operation: "execute" } },
      { ...repair, params: { ...repair.params, path: [] } },
      { ...repair, params: { ...repair.params, rawException: "secret" } },
      { ...repair, params: accessor },
      new Proxy(repair, {
        get() {
          throw new Error("must not inspect proxy");
        },
      }),
    ]) {
      expect(
        publishHandlerReject({
          code: "KST_COLLECTION_OPERATION_INVALID",
          fault: "user",
          repair: candidate,
        })?.repair,
      ).toBeUndefined();
    }
    expect(
      publishHandlerReject({ code: "KST_COLLECTION_OPERATION_INVALID", fault: "system", repair })
        ?.repair,
    ).toBeUndefined();
    expect(getterCalls).toBe(0);
  });
});

describe("a refused write value", () => {
  // The shape message crosses as `detail`, so a page and app_act show what the field expects.
  const repair = {
    id: "correct-write-value",
    params: {
      entity: "plants",
      field: "lastWatered",
      detail: 'field "lastWatered" expects a valid Date',
    },
  };

  it.each([
    "KST_REQUIRED_FIELD_MISSING",
    "KST_ENUM_VALUE_INVALID",
    "KST_FIELD_TYPE_MISMATCH",
    "KST_RESERVED_FIELD_WRITTEN",
    "KST_UNKNOWN_FIELD",
  ])("keeps %s and the field through publication and replay", (code) => {
    expect(handlerRejectDiagnostic(code, "user", repair)).toEqual({
      code,
      fault: "user",
      message: `${code}: field "lastWatered" expects a valid Date`,
      repair,
    });
    expect(publishHandlerReject({ code, fault: "user", repair })?.repair).toEqual(repair);
    expect(validatePublishedHandlerReject({ code, fault: "user", repair })?.repair).toEqual(repair);
  });

  it.each([
    ["a system fault", "KST_FIELD_TYPE_MISMATCH", "system", repair],
    ["no repair", "KST_FIELD_TYPE_MISMATCH", "user", undefined],
    ["another repair", "KST_FIELD_TYPE_MISMATCH", "user", { id: "fix-it", params: repair.params }],
    [
      "an extra param",
      "KST_FIELD_TYPE_MISMATCH",
      "user",
      { ...repair, params: { ...repair.params, value: "x" } },
    ],
    [
      "no field",
      "KST_FIELD_TYPE_MISMATCH",
      "user",
      { ...repair, params: { entity: "plants", detail: repair.params.detail } },
    ],
    [
      "an empty field",
      "KST_FIELD_TYPE_MISMATCH",
      "user",
      { ...repair, params: { ...repair.params, field: "" } },
    ],
    [
      "no detail",
      "KST_FIELD_TYPE_MISMATCH",
      "user",
      { ...repair, params: { entity: "plants", field: "lastWatered" } },
    ],
    [
      "a detail past 240 characters",
      "KST_FIELD_TYPE_MISMATCH",
      "user",
      { ...repair, params: { ...repair.params, detail: "x".repeat(241) } },
    ],
    ["another code", "KST_TEST_OTHER", "user", repair],
  ])("refuses %s", (_name, code, fault, malformed) => {
    expect(handlerRejectDiagnostic(code, fault, malformed)).toBeUndefined();
  });
});
