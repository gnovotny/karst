/** The data tools at the protocol layer: request shape, the host port and result ownership. */
import { describe, expect, it, vi } from "vitest";

import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core.js";
import {
  dataCountResultV1,
  dataCreatedResultV1,
  dataFindResultV1,
  dataSchemaCollectionsResultV1,
  dataToolFenceRefusedResultV1,
  DATA_CREATE_LIMITS_V1,
} from "../src/data-tools-contract.js";
import type { ProtocolHost } from "../src/final-protocol-host.js";
import { modelToolContentV1 } from "../src/model-tool-text.js";
import { preCapabilityProjection } from "../src/serving.js";
import {
  extractMcpToolInvocationContextV1,
  TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1,
  type ToolInvocationContextV1,
} from "../src/tool-invocation-context-v1.js";

const context: ToolInvocationContextV1 = {
  revision: 1,
  invocationId: `ati1_b3:${"a".repeat(32)}`,
  transport: "program-direct",
};
const DATA_TOOLS = [
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
];
const surfaceFor = (host: Partial<ProtocolHost>) =>
  createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface(
    host as ProtocolHost,
  );
const coded = (code: string, fault: "user" | "system", repair: object) =>
  Object.assign(new Error(`${code} refusal`), { code, fault, repair });

describe("data tools", () => {
  it("are advertised with a result schema, and the reads leave their options to the operation", () => {
    const specs = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).toolSpecs;
    const data = specs.filter((spec) => spec.name.startsWith("data_"));
    expect(data.map((spec) => spec.name)).toEqual(DATA_TOOLS);
    for (const spec of data) expect(spec.outputSchema).toBeDefined();
    const find = data.find((spec) => spec.name === "data_find")!.inputSchema as Record<
      string,
      unknown
    >;
    expect(find).not.toHaveProperty("additionalProperties");
    expect(Object.keys(find.properties as object)).toEqual([
      "collection",
      "where",
      "sort",
      "limit",
      "offset",
      "select",
      "wholeCells",
    ]);
  });

  it("refuse KST_DATA_TOOL_APP_UNAVAILABLE no-application while the session serves no application database", async () => {
    const surface = surfaceFor({});
    const args: Record<string, Record<string, unknown>> = {
      data_aggregate: { collection: "orders", measures: { n: { count: true } } },
      data_count: { collection: "orders" },
      data_create: { collection: "orders", data: [{ total: 1 }] },
      data_distinct: { collection: "orders", field: "status" },
      data_find: { collection: "orders" },
      data_remove: { collection: "orders", where: {} },
      data_schema: {},
      data_update: { collection: "orders", where: {}, data: { status: "paid" } },
    };
    for (const tool of DATA_TOOLS) {
      expect(await surface.call(tool, args[tool]!, context)).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_DATA_TOOL_APP_UNAVAILABLE",
            repair: { id: "retry-after", params: { reason: "no-application" } },
          },
        ],
      });
    }
    expect(dataToolFenceRefusedResultV1("revision-not-active")).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_DATA_TOOL_APP_UNAVAILABLE",
          repair: { params: { reason: "revision-not-active" } },
        },
      ],
    });
  });

  it("refuse a malformed request KST_PROJECT_CHANGE_INVALID before the host sees it", async () => {
    const dataCreate = vi.fn();
    const dataSchema = vi.fn();
    const dataRead = vi.fn();
    const dataRemove = vi.fn();
    const dataUpdate = vi.fn();
    const surface = surfaceFor({ dataCreate, dataSchema, dataRead, dataRemove, dataUpdate });
    const row = { name: "Priya" };
    const cases: [string, Record<string, unknown>, string][] = [
      ["data_find", { where: {} }, "collection"],
      ["data_count", { collection: "" }, "collection"],
      ["data_schema", { collection: "orders", where: {} }, "unknown field where"],
      ["data_create", { collection: "customers", data: [] }, "non-empty array"],
      ["data_create", { collection: "customers", data: [row, [row]] }, "data[1] must be an object"],
      ["data_create", { collection: "customers", data: [row], id: "x" }, "unknown field id"],
      [
        "data_remove",
        { collection: "orders", id: "x", where: {} },
        "takes no id: select named rows with where: {id: {in: [...]}}",
      ],
      ["data_remove", { collection: "orders", where: { total: { equals: Infinity } } }, "finite"],
      [
        "data_update",
        { collection: "orders", id: "x", where: {}, data: { status: "paid" } },
        "takes no id: select named rows with where: {id: {in: [...]}}",
      ],
      [
        "data_update",
        { collection: "orders", where: {}, data: [{ status: "paid" }, { status: "open" }] },
        "data must be one object applied to every selected row; rows needing different values take separate calls",
      ],
      ["data_update", { collection: "orders", where: {} }, "data must be one object"],
      ["data_update", { collection: "orders", where: {}, data: { total: NaN } }, "finite"],
      [
        "data_create",
        { collection: "customers", data: Array.from({ length: 501 }, () => row) },
        "501 rows; at most 500",
      ],
      [
        "data_create",
        {
          collection: "customers",
          data: [{ notes: "x".repeat(DATA_CREATE_LIMITS_V1.bytes) }],
        },
        `at most ${DATA_CREATE_LIMITS_V1.bytes}`,
      ],
    ];
    for (const [tool, args, reason] of cases) {
      const result = (await surface.call(tool, args, context)) as {
        diagnostics: { code: string; repair: { params: { reason: string; path: string } } }[];
      };
      expect(result).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }],
      });
      expect(result.diagnostics[0]!.repair.params.reason).toContain(reason);
      expect(result.diagnostics[0]!.repair.params.path).toBe(tool);
    }
    expect(dataCreate).not.toHaveBeenCalled();
    expect(dataSchema).not.toHaveBeenCalled();
    expect(dataRead).not.toHaveBeenCalled();
    expect(dataRemove).not.toHaveBeenCalled();
    expect(dataUpdate).not.toHaveBeenCalled();
    const atLimit = { collection: "customers", data: Array.from({ length: 500 }, () => row) };
    dataCreate.mockResolvedValueOnce(
      dataCreatedResultV1(
        "customers",
        atLimit.data.map((_, index) => `id-${index}`),
      ),
    );
    expect(await surface.call("data_create", atLimit, context)).toMatchObject({
      outcome: "created",
    });
  });

  it("pass a read's options untouched and own the answer", async () => {
    const where = { customer: { name: { equals: "Priya Natarajan" } } };
    const dataRead = vi.fn(async () =>
      dataFindResultV1({
        collection: "orders",
        rowCount: 0,
        rows: [],
        nextOffset: null,
        omittedFields: [],
        cutCells: [],
      }),
    );
    const surface = surfaceFor({ dataRead });
    expect(
      await surface.call("data_find", { collection: "orders", where, labels: true }, context),
    ).toEqual({
      revision: 1,
      outcome: "fetched",
      collection: "orders",
      rowCount: 0,
      rows: [],
      nextOffset: null,
      omittedFields: [],
      cutCells: [],
    });
    expect(dataRead).toHaveBeenCalledWith({
      operation: "find",
      options: { collection: "orders", where, labels: true },
    });
  });

  it("answer a coded refusal with its diagnostic, and an answer that is not JSON as a system fault", async () => {
    const dataRead = vi.fn<NonNullable<ProtocolHost["dataRead"]>>();
    const surface = surfaceFor({ dataRead });
    dataRead.mockRejectedValueOnce(
      coded("KST_COLLECTION_OPERATION_INVALID", "user", {
        id: "correct-collection-operation",
        params: {
          operation: "count",
          collection: "order",
          path: "collection",
          reason: "unknown-collection",
        },
      }),
    );
    expect(await surface.call("data_count", { collection: "order" }, context)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_OPERATION_INVALID",
          repair: { params: { reason: "unknown-collection" } },
        },
      ],
    });
    dataRead.mockResolvedValueOnce(
      Object.freeze({
        revision: 1,
        outcome: "fetched",
        collection: "orders",
        rows: [{ createdAt: new Date(0) }],
      }) as never,
    );
    expect(
      await surface.call(
        "data_aggregate",
        { collection: "orders", measures: { first: { min: "createdAt" } } },
        context,
      ),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system" }],
    });
    dataRead.mockResolvedValueOnce(dataCountResultV1({ collection: "customers", count: 2 }));
    expect(await surface.call("data_count", { collection: "orders" }, context)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT" }],
    });
  });

  it("answer data_create's unproved commit as uncertain, and a user-fault throw as refused", async () => {
    const dataCreate = vi.fn<NonNullable<ProtocolHost["dataCreate"]>>();
    const surface = surfaceFor({ dataCreate });
    const request = { collection: "customers", data: [{ name: "Priya" }, { name: "Elliot" }] };
    dataCreate.mockResolvedValueOnce(dataCreatedResultV1("customers", ["a", "b"]));
    expect(await surface.call("data_create", request, context)).toEqual({
      revision: 1,
      outcome: "created",
      collection: "customers",
      ids: ["a", "b"],
    });
    expect(dataCreate).toHaveBeenLastCalledWith(request, undefined);
    const uncertain = {
      outcome: "uncertain",
      collection: "customers",
      diagnostics: [
        {
          code: "KST_DATA_CREATE_OUTCOME_UNKNOWN",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: { reason: "commit-unproved", collection: "customers" },
          },
        },
      ],
    };
    dataCreate.mockResolvedValueOnce(dataCreatedResultV1("customers", ["a"]));
    expect(await surface.call("data_create", request, context)).toMatchObject(uncertain);
    dataCreate.mockRejectedValueOnce(new Error("connection reset"));
    const result = (await surface.call("data_create", request, context)) as {
      diagnostics: { message: string }[];
    };
    expect(result).toMatchObject(uncertain);
    expect(result.diagnostics[0]!.message).toContain("Check with data_find before retrying");
    dataCreate.mockRejectedValueOnce(
      coded("KST_BULK_CREATE_ROWS_INVALID", "user", {
        id: "correct-create-rows",
        params: { reason: "invalid-create-rows", collection: "customers", errors: [] },
      }),
    );
    expect(await surface.call("data_create", request, context)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_BULK_CREATE_ROWS_INVALID" }],
    });
  });

  it("pass a replay's recorded row ids from the call's private metadata, never from arguments", async () => {
    const dataCreate = vi.fn<NonNullable<ProtocolHost["dataCreate"]>>();
    const surface = surfaceFor({ dataCreate });
    const ids = ["713c0d3d-7516-8f92-9839-4f02682160e5", "7a043ae4-2e18-8ccd-b125-2e714282c4ca"];
    const request = { collection: "customers", data: [{ name: "Priya" }, { name: "Elliot" }] };
    const meta = (rowIds: unknown) => ({
      "io.karst/invocation": { revision: 1, id: context.invocationId },
      [TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1]: rowIds,
    });
    const replayed = extractMcpToolInvocationContextV1(meta(ids));
    expect(replayed.replayRowIds).toEqual(ids);
    dataCreate.mockResolvedValueOnce(dataCreatedResultV1("customers", ids));
    expect(await surface.call("data_create", request, replayed)).toMatchObject({ ids });
    expect(dataCreate).toHaveBeenLastCalledWith(request, ids);
    for (const bad of [[], ["row-1"], "713c0d3d-7516-8f92-9839-4f02682160e5", [1]])
      expect(() => extractMcpToolInvocationContextV1(meta(bad))).toThrow(
        /replay row ids are invalid/u,
      );
  });

  it("pass a chat's created rows from the call's in-process context to data_update and data_remove", async () => {
    const answer = {
      revision: 1,
      outcome: "refused",
      operationId: null,
      preview: null,
      diagnostics: [
        {
          code: "KST_DATA_CHANGE_REFUSED",
          fault: "user",
          message: "refused",
          repair: {
            id: "review-database-cleanup",
            params: {
              component: "project-database-cleanup",
              reason: "refused",
              cleanupId: "",
              operationId: "",
            },
          },
        },
      ],
    } as const;
    const dataUpdate = vi.fn<NonNullable<ProtocolHost["dataUpdate"]>>(async () => answer);
    const dataRemove = vi.fn<NonNullable<ProtocolHost["dataRemove"]>>(async () => answer);
    const surface = surfaceFor({ dataUpdate, dataRemove });
    const createdRows = new Map([["parts", new Set(["713c0d3d-7516-8f92-9839-4f02682160e5"])]]);
    const update = { collection: "parts", where: {}, data: { stock: 19 } };
    const remove = { collection: "parts", where: {} };
    await surface.call("data_update", update, { ...context, createdRows });
    await surface.call("data_remove", remove, { ...context, createdRows });
    expect(dataUpdate).toHaveBeenLastCalledWith(update, createdRows);
    expect(dataRemove).toHaveBeenLastCalledWith(remove, createdRows);
    // A call with no chat names none.
    await surface.call("data_update", update, context);
    expect(dataUpdate).toHaveBeenLastCalledWith(update, undefined);
  });

  it("describe the saved collections through data_schema", async () => {
    const dataSchema = vi.fn(async () =>
      dataSchemaCollectionsResultV1([{ name: "customers", title: "name", fieldCount: 2 }]),
    );
    const surface = surfaceFor({ dataSchema });
    expect(await surface.call("data_schema", {}, context)).toEqual({
      revision: 1,
      outcome: "described",
      collections: [{ name: "customers", title: "name", fieldCount: 2 }],
    });
    expect(dataSchema).toHaveBeenCalledWith({});
  });

  it("keep empty rows and values in the model's text", () => {
    const [found] = modelToolContentV1(
      dataFindResultV1({
        collection: "orders",
        rowCount: 0,
        rows: [],
        nextOffset: null,
        omittedFields: [],
        cutCells: [],
      }),
    );
    expect(JSON.parse(found!.text)).toMatchObject({ rows: [], rowCount: 0, nextOffset: null });
    const blocks = modelToolContentV1({
      revision: 1,
      outcome: "fetched",
      collection: "orders",
      rows: [{ status: "open", n: 2 }],
    });
    expect(blocks).toHaveLength(1);
    expect(JSON.parse(blocks[0]!.text)).toMatchObject({ rows: [{ status: "open", n: 2 }] });
  });
});
