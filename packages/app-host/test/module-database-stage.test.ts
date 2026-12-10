import { describe, expect, it } from "vitest";

import type { EntityStatement } from "@karst/nf-core";
import { mintRowId, projectShape } from "@karst/db/shape";

import { invokeApplicationDatabaseWorker } from "../src/application-database-error-roundtrip.js";
import { vehicleError } from "../src/database-port.js";
import { browserStorageQuotaFault } from "../src/physical-database.js";
import type { ApplicationTransaction } from "../src/application-transaction.js";
import type { Signature } from "@karst/nf-effects";
import {
  type AuthorizedModulePacket,
  admitWorkerDatabasePacketArgs,
  mintModuleDatabaseAuthority,
  moduleDatabaseCapabilityCall,
  type ModuleCollectionOperations,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import { createQuerySnapshotProducer } from "../src/query-snapshot-producer.js";
import type { QuerySnapshotRunner } from "../src/query-snapshot.js";
import type { WriteOpSpec } from "../src/write-set.js";

const entity: EntityStatement = Object.freeze({
  stmt: "entity",
  name: "tasks",
  fields: Object.freeze({
    title: Object.freeze({ type: Object.freeze({ kind: "string" }), optional: true }),
  }),
});
const projection = projectShape([entity]);
const physical = Object.freeze({ "public.tasks": "tasks" });
const id = "00000000-0000-8000-8000-000000000021";

const CHANGE_TASKS: Signature = {
  name: "change",
  effects: [
    { kind: "reads", subject: "tasks", tier: "entity" },
    { kind: "writes", subject: "tasks", tier: "entity" },
  ],
};

function harness(envelope: Signature = CHANGE_TASKS) {
  const writes: WriteOpSpec[] = [];
  const batches: number[] = [];
  const selected: unknown[] = [];
  let requestAppends = 0;
  const transaction = {
    project: {
      executeAuthorized: async () => {
        selected.push(true);
        return [{ title: "selected" }];
      },
    },
    request: {
      appendSuccess: async () => {
        requestAppends += 1;
      },
    },
  } as unknown as ApplicationTransaction;
  const authority = mintModuleDatabaseAuthority(physical, physical, projection);
  const staged = stagedModuleDatabaseQuery({
    transaction,
    authority,
    projection,
    writeStage: {
      writeRowsIn: async (_transaction, ops) => {
        writes.push(...ops);
        batches.push(ops.length);
        return ops.map((op) => ({
          affectedRows: 1,
          rows: [
            {
              id: op.targetId,
              title:
                op.op === "delete" ? "before" : op.op === "update" ? "after" : op.values["title"],
            },
          ],
        }));
      },
    },
  });
  const route = { envelope };
  const call = moduleDatabaseCapabilityCall({
    version: "v-stage",
    route,
    serverTableEntities: physical,
    moduleAuthority: authority,
    insertPreparation: {
      mutationId: "mutation-stage",
      contexts: Object.freeze({ "public.tasks": Object.freeze({ entity }) }),
    },
    query: staged,
  });
  const invoke = (packet: ModuleDatabaseQuery) =>
    call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [packet], true));
  return { invoke, writes, batches, selected, requestAppends: () => requestAppends };
}

describe("module database row staging", () => {
  it("routes exact insert, update, and delete through one row stage without settling the request", async () => {
    const h = harness();
    await expect(
      h.invoke({
        sql: "insert into tasks values ($1,$2,$3) returning id",
        params: [id, 0, "new"],
        method: "execute",
        reach: { reads: [], writes: ["public.tasks"] },
        operation: {
          kind: "insert",
          metadataKind: "insert",
          physical: "public.tasks",
          rawValues: { id, title: "new" },
          values: { id, title: "new" },
          returning: { id: "id" },
        },
      }),
    ).resolves.toEqual({ rows: [{ id }] });
    await expect(
      h.invoke({
        sql: "update tasks set title=$1 where id=$2 returning title",
        params: ["done", id],
        method: "execute",
        reach: { reads: [], writes: ["public.tasks"] },
        operation: {
          kind: "update",
          metadataKind: "update",
          physical: "public.tasks",
          values: { title: "done" },
          targetId: id,
          returning: { title: "title" },
        },
      }),
    ).resolves.toEqual({ rows: [{ title: "after" }] });
    await expect(
      h.invoke({
        sql: "delete from tasks where id=$1 returning title",
        params: [id],
        method: "execute",
        reach: { reads: [], writes: ["public.tasks"] },
        operation: {
          kind: "delete",
          metadataKind: "delete",
          physical: "public.tasks",
          targetId: id,
          returning: { title: "title" },
        },
      }),
    ).resolves.toEqual({ rows: [{ title: "before" }] });
    expect(h.writes).toEqual([
      { entity: "tasks", op: "insert", targetId: id, values: { title: "new" }, returning: ["id"] },
      {
        entity: "tasks",
        op: "update",
        targetId: id,
        values: { title: "done" },
        returning: ["title"],
      },
      { entity: "tasks", op: "delete", targetId: id, values: {}, returning: ["title"] },
    ]);
    expect(h.requestAppends()).toBe(0);
  });

  it("stages multi-row inserts as ordered row ops and returns one row per input row", async () => {
    const h = harness();
    const first = mintRowId("mutation-stage", 0);
    const third = mintRowId("mutation-stage", 1);
    const rows = [
      { values: { id: first, title: "a" }, rawValues: { title: "a" }, allocationOrdinal: 0 },
      { values: { id, title: "b" }, rawValues: { id, title: "b" } },
      { values: { id: third, title: "c" }, rawValues: { title: "c" }, allocationOrdinal: 1 },
    ];
    const packet = (candidate: typeof rows): ModuleDatabaseQuery => ({
      sql: "insert into tasks values (...), (...), (...) returning id, title",
      params: [],
      method: "all",
      reach: { reads: [], writes: ["public.tasks"] },
      operation: {
        kind: "insert-rows",
        metadataKind: "insert",
        physical: "public.tasks",
        rows: candidate,
        returning: { id: "id", title: "title" },
      },
    });
    await expect(h.invoke(packet(rows))).resolves.toEqual({
      rows: [
        [first, "a"],
        [id, "b"],
        [third, "c"],
      ],
    });
    expect(h.writes).toEqual([
      ...[
        { targetId: first, values: { title: "a" } },
        { targetId: id, values: { title: "b" } },
        { targetId: third, values: { title: "c" } },
      ].map((row) => ({
        entity: "tasks",
        op: "insert",
        ...row,
        returning: ["id", "title"],
      })),
    ]);
    expect(h.batches).toEqual([3]);

    // Host re-preparation refuses a reordered, reused, or forged row list.
    const reordered = harness();
    await expect(reordered.invoke(packet([rows[2]!, rows[1]!, rows[0]!]))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    await expect(h.invoke(packet(rows))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    const forged = harness();
    await expect(
      forged.invoke(
        packet([rows[0]!, rows[1]!, { ...rows[2]!, values: { ...rows[2]!.values, title: "x" } }]),
      ),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    expect([...reordered.writes, ...forged.writes]).toEqual([]);
    expect(h.batches).toEqual([3]);
  });

  it("scrubs an authored KST_BROWSER_STORAGE_QUOTA_EXCEEDED and restores the store's own across the worker round trip", async () => {
    const repair = { id: "free-browser-storage", params: { component: "browser-sqlite" } };
    await expect(
      invokeApplicationDatabaseWorker(undefined, async () => {
        throw Object.assign(new Error("authored"), {
          code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
          fault: "user",
          repair,
        });
      }),
    ).rejects.not.toHaveProperty("code");

    const refused = browserStorageQuotaFault(
      vehicleError("sqlite", Object.assign(new Error("private"), { code: "53100" }), "statement"),
    )!;
    const packet = { operation: { kind: "insert" } } as unknown as AuthorizedModulePacket;
    await expect(
      invokeApplicationDatabaseWorker(
        async () => {
          throw refused;
        },
        async (databaseQuery) => {
          // As a worker reports it: plain data with the original's fields.
          const reported = await Promise.resolve(databaseQuery!(packet)).catch((error: Error) => ({
            message: error.message,
            code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
            fault: "user",
            repair,
          }));
          // oxlint-disable-next-line no-throw-literal -- the shape a worker message rethrows
          throw reported;
        },
      ),
    ).rejects.toBe(refused);
  });

  it("fails the invocation after a caught row-list failure but not after a caught one-row failure", async () => {
    const fault = Object.assign(new Error("app row changed after storage planning"), {
      code: "KST_STORAGE_PROVIDER_INCONSISTENT",
      fault: "system",
    });
    const packet = (kind: "insert" | "insert-rows") =>
      ({ operation: { kind } }) as unknown as AuthorizedModulePacket;
    const caughtAfter = (kind: "insert" | "insert-rows") =>
      invokeApplicationDatabaseWorker(
        async () => {
          throw fault;
        },
        async (databaseQuery) => {
          await Promise.resolve(databaseQuery!(packet(kind))).catch(() => undefined);
          return "returned normally";
        },
      );
    await expect(caughtAfter("insert-rows")).rejects.toBe(fault);
    await expect(caughtAfter("insert")).resolves.toBe("returned normally");
  });

  it("isolates a rolled-back collection operation and makes lost or failed rollbacks sticky", async () => {
    const fault = new Error("unique violation");
    const events: string[] = [];
    const packet = (kind: "insert" | "insert-rows") =>
      ({ operation: { kind } }) as unknown as AuthorizedModulePacket;
    const run = (
      rollbackFails: boolean,
      body: (
        operations: ModuleCollectionOperations,
        query: (kind: "insert" | "insert-rows") => Promise<unknown>,
      ) => Promise<unknown>,
    ) => {
      let ordinal = 0;
      const executeAuthorized = Object.assign(
        async () => {
          throw fault;
        },
        {
          operationSavepoint: async () => {
            const name = ++ordinal;
            events.push(`open:${name}`);
            return {
              release: async () => {
                events.push(`release:${name}`);
              },
              rollback: async () => {
                events.push(`rollback:${name}`);
                if (rollbackFails) throw new Error("rollback failed");
              },
            };
          },
        },
      );
      return invokeApplicationDatabaseWorker(executeAuthorized, async (databaseQuery) => {
        const operations = databaseQuery!.collectionOperations!;
        await body(operations, (kind) => Promise.resolve(databaseQuery!(packet(kind))));
        return "returned normally";
      });
    };
    // A caught failure inside an operation that rolled back is isolated, including a row list.
    await expect(
      run(false, async (operations, query) => {
        await operations.statement(1, true, () => query("insert-rows")).catch(() => undefined);
        await operations.rollback(1);
        await operations.rollback(2);
      }),
    ).resolves.toBe("returned normally");
    expect(events).toEqual(["open:1", "rollback:1"]);
    // A statement failure whose rollback never arrived fails the invocation.
    await expect(
      run(false, async (operations, query) => {
        await operations.statement(3, true, () => query("insert")).catch(() => undefined);
      }),
    ).rejects.toBe(fault);
    // So does a failed rollback, and a later operation releases the earlier savepoint first.
    await expect(
      run(true, async (operations, query) => {
        await operations.statement(4, true, () => query("insert")).catch(() => undefined);
        await operations.rollback(4).catch(() => undefined);
      }),
    ).rejects.toThrow("rollback failed");
    events.length = 0;
    await expect(
      run(false, async (operations, query) => {
        await operations.statement(5, true, async () => "first");
        await operations.statement(6, true, async () => "second");
        await expect(operations.statement(5, false, () => query("insert"))).rejects.toMatchObject({
          code: "KST_REQUEST_RECORD_WRITE_FAILED",
        });
      }),
    ).resolves.toBe("returned normally");
    expect(events).toEqual(["open:1", "release:1", "open:2"]);
  });

  it("refuses KST_REQUEST_TRANSACTION_ABORTED while the transaction is aborted, after the stickier failures", async () => {
    const fault = new Error("statement failed");
    const packet = (kind: "select" | "insert-rows") =>
      ({ operation: { kind } }) as unknown as AuthorizedModulePacket;
    const run = (
      body: (
        query: (kind: "select" | "insert-rows", reachesDatabase?: boolean) => Promise<unknown>,
        operations: ModuleCollectionOperations,
      ) => Promise<unknown>,
      options?: Parameters<typeof invokeApplicationDatabaseWorker>[2],
    ) => {
      let aborted = false;
      const calls: string[] = [];
      let reaches = true;
      const executeAuthorized = Object.assign(
        async () => {
          calls.push("statement");
          // PostgreSQL ran and failed the statement only when it reached the database.
          if (reaches) aborted = true;
          throw fault;
        },
        {
          transactionAborted: () => aborted,
          operationSavepoint: async () => {
            calls.push("savepoint");
            return { release: async () => undefined, rollback: async () => undefined };
          },
        },
      );
      const result = invokeApplicationDatabaseWorker(
        executeAuthorized,
        async (databaseQuery) => {
          await body((kind, reachesDatabase = true) => {
            reaches = reachesDatabase;
            return Promise.resolve(databaseQuery!(packet(kind)));
          }, databaseQuery!.collectionOperations!);
          return "returned normally";
        },
        options,
      );
      return { result, calls };
    };
    const refused = {
      code: "KST_REQUEST_TRANSACTION_ABORTED",
      fault: "user",
      repair: { id: "isolate-failed-statement" },
    };
    // A row list refused before SQL stays sticky; one PostgreSQL failed is the abort.
    await expect(
      run((query) => query("insert-rows", false).catch(() => undefined)).result,
    ).rejects.toBe(fault);
    await expect(
      run((query) => query("insert-rows").catch(() => undefined)).result,
    ).rejects.toMatchObject(refused);
    // The next statement and the next operation refuse without reaching the database.
    const next = run(async (query, operations) => {
      await query("select").catch(() => undefined);
      await expect(query("select")).rejects.toMatchObject(refused);
      await expect(operations.statement(1, true, async () => "opened")).rejects.toMatchObject(
        refused,
      );
    });
    await expect(next.result).rejects.toMatchObject(refused);
    expect(next.calls).toEqual(["statement"]);
    // An operation failure whose rollback never ran wins over the abort.
    await expect(
      run(async (query, operations) => {
        await operations.statement(1, true, () => query("select")).catch(() => undefined);
      }).result,
    ).rejects.toBe(fault);
    // A thrown redirect discards the writes, so the abort refuses nothing at the return.
    await expect(
      run((query) => query("select").catch(() => undefined), { discardsWrites: () => true }).result,
    ).resolves.toBe("returned normally");
  });

  describe("an authored transaction", () => {
    const fault = new Error("statement failed");
    const run = (
      body: (
        operations: ModuleCollectionOperations,
        query: (kind?: "insert" | "insert-rows") => Promise<unknown>,
      ) => Promise<unknown>,
      options: {
        readonly releaseFails?: (name: number) => boolean;
        readonly aborted?: () => boolean;
        readonly scope?: boolean;
        readonly statementsCommitAlone?: boolean;
      } = {},
    ) => {
      const events: string[] = [];
      let ordinal = 0;
      const savepoint = (label: string) => async () => {
        const name = ++ordinal;
        events.push(`${label}:${name}`);
        return {
          release: async () => {
            events.push(`release:${name}`);
            if (options.releaseFails?.(name) === true) throw new Error("commit failed");
          },
          rollback: async () => {
            events.push(`rollback:${name}`);
          },
        };
      };
      const executeAuthorized = Object.assign(
        async () => {
          events.push("statement");
          throw fault;
        },
        {
          operationSavepoint: savepoint("savepoint"),
          ...(options.scope === true ? { transactionScope: savepoint("owner") } : {}),
          ...(options.aborted === undefined ? {} : { transactionAborted: options.aborted }),
        },
      );
      const result = invokeApplicationDatabaseWorker(
        executeAuthorized,
        async (databaseQuery) => {
          await body(databaseQuery!.collectionOperations!, (kind = "insert") =>
            Promise.resolve(
              databaseQuery!({ operation: { kind } } as unknown as AuthorizedModulePacket),
            ),
          );
          return "returned normally";
        },
        options.statementsCommitAlone === true ? { statementsCommitAlone: true } : undefined,
      );
      return { result, events };
    };

    it("settles the open operation first, and releases or rolls back innermost first", async () => {
      const kept = run(async (operations) => {
        await operations.statement(1, true, async () => "first");
        await operations.transactionOpen(2);
        await operations.statement(3, true, async () => "inner");
        await operations.transactionOpen(4);
        await operations.statement(5, true, async () => "nested");
        await operations.transactionRollback(4);
        await operations.statement(6, true, async () => "after");
        await operations.transactionCommit(2);
      });
      await expect(kept.result).resolves.toBe("returned normally");
      expect(kept.events).toEqual([
        "savepoint:1",
        "release:1",
        "savepoint:2",
        "savepoint:3",
        "release:3",
        "savepoint:4",
        "savepoint:5",
        // Rolling the nested scope back covers the operation inside it.
        "rollback:4",
        "savepoint:6",
        "release:6",
        "release:2",
      ]);
    });

    it("opens the owner's scope when it has one", async () => {
      const held = run(
        async (operations) => {
          await operations.transactionOpen(1);
          await operations.statement(2, true, async () => "inner");
          await operations.transactionCommit(1);
        },
        { scope: true },
      );
      await expect(held.result).resolves.toBe("returned normally");
      expect(held.events).toEqual(["owner:1", "savepoint:2", "release:2", "release:1"]);
    });

    it("clears a failure raised inside a scope it rolled back, and refuses to save past one", async () => {
      // A row list's failure is sticky, but the rollback removed what it raised it over.
      const discarded = run(async (operations, query) => {
        await operations.transactionOpen(1);
        await query("insert-rows").catch(() => undefined);
        await operations.transactionRollback(1);
      });
      await expect(discarded.result).resolves.toBe("returned normally");
      // Commit refuses, rolls the scope back and answers the failure; the invocation goes on.
      const refused = run(async (operations, query) => {
        await operations.transactionOpen(1);
        await query("insert-rows").catch(() => undefined);
        await expect(operations.transactionCommit(1)).rejects.toBe(fault);
      });
      await expect(refused.result).resolves.toBe("returned normally");
      expect(refused.events).toEqual(["savepoint:1", "statement", "rollback:1"]);
      // An operation inside that failed and never rolled back counts too.
      const lost = run(async (operations, query) => {
        await operations.transactionOpen(1);
        await operations.statement(2, true, () => query()).catch(() => undefined);
        await expect(operations.transactionCommit(1)).rejects.toBe(fault);
      });
      await expect(lost.result).resolves.toBe("returned normally");
      expect(lost.events).toEqual([
        "savepoint:1",
        "savepoint:2",
        "statement",
        "release:2",
        "rollback:1",
      ]);
      // A failure from before the scope stays the invocation's: the rollback did not remove it.
      const before = run(async (operations, query) => {
        await query("insert-rows").catch(() => undefined);
        await operations.transactionOpen(1);
        await operations.transactionRollback(1);
      });
      await expect(before.result).rejects.toBe(fault);
    });

    it("keeps a row list's failure sticky in a scope even when statements commit alone", async () => {
      const inside = run(
        async (operations, query) => {
          await operations.transactionOpen(1);
          await query("insert-rows").catch(() => undefined);
          await expect(operations.transactionCommit(1)).rejects.toBe(fault);
        },
        { scope: true, statementsCommitAlone: true },
      );
      await expect(inside.result).resolves.toBe("returned normally");
      expect(inside.events).toEqual(["owner:1", "statement", "rollback:1"]);
    });

    it("refuses KST_REQUEST_TRANSACTION_ABORTED at commit while PostgreSQL has aborted it, and rolls it back", async () => {
      let aborted = false;
      const refused = run(
        async (operations) => {
          await operations.transactionOpen(1);
          aborted = true;
          await expect(operations.transactionCommit(1)).rejects.toMatchObject({
            code: "KST_REQUEST_TRANSACTION_ABORTED",
          });
          aborted = false;
        },
        { aborted: () => aborted },
      );
      await expect(refused.result).resolves.toBe("returned normally");
      expect(refused.events).toEqual(["savepoint:1", "rollback:1"]);
    });

    it("reports a commit that failed; only a failed release also stays the owner's failure", async () => {
      const release = () => true;
      const alone = run(
        async (operations) => {
          await operations.transactionOpen(1);
          await expect(operations.transactionCommit(1)).rejects.toThrow("commit failed");
        },
        { scope: true, statementsCommitAlone: true, releaseFails: release },
      );
      await expect(alone.result).resolves.toBe("returned normally");
      const whole = run(
        async (operations) => {
          await operations.transactionOpen(1);
          await expect(operations.transactionCommit(1)).rejects.toThrow("commit failed");
        },
        { releaseFails: release },
      );
      await expect(whole.result).rejects.toThrow("commit failed");
    });

    it("refuses boundaries out of order, and an invocation that returns with a scope open", async () => {
      const unbalanced = { code: "KST_REQUEST_RECORD_WRITE_FAILED" };
      const crossed = run(async (operations) => {
        await operations.transactionOpen(2);
        await expect(operations.transactionOpen(1)).rejects.toMatchObject(unbalanced);
        await operations.transactionOpen(3);
        await expect(operations.transactionCommit(2)).rejects.toMatchObject(unbalanced);
      });
      await expect(crossed.result).rejects.toMatchObject({
        code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
        repair: { id: "keep-work-inside-transaction", params: { reason: "open-at-return" } },
      });
      const open = run(async (operations) => {
        await operations.transactionOpen(1);
        await operations.transactionOpen(2);
      });
      await expect(open.result).rejects.toMatchObject({
        code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
        fault: "user",
      });
      expect(open.events).toEqual(["savepoint:1", "savepoint:2", "rollback:2", "rollback:1"]);
    });
  });

  it("keeps selects on the accounted query path in the same transaction", async () => {
    const h = harness();
    await expect(
      h.invoke({
        sql: "select title from tasks",
        params: [],
        method: "execute",
        reach: { reads: ["public.tasks"], writes: [] },
        operation: { kind: "select", metadataKind: "select" },
      }),
    ).resolves.toEqual({ rows: [{ title: "selected" }] });
    expect(h.selected).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
  });
});

describe("structured update packet", () => {
  const related: readonly EntityStatement[] = Object.freeze([
    Object.freeze({
      stmt: "entity" as const,
      name: "users",
      fields: Object.freeze({
        name: Object.freeze({ type: Object.freeze({ kind: "string" as const }), optional: true }),
      }),
    }),
    Object.freeze({
      stmt: "entity" as const,
      name: "tasks",
      fields: Object.freeze({
        title: Object.freeze({ type: Object.freeze({ kind: "string" as const }), optional: true }),
        points: Object.freeze({ type: Object.freeze({ kind: "number" as const }), optional: true }),
        ownerId: Object.freeze({
          type: Object.freeze({ kind: "reference" as const, entity: "users" }),
          optional: true,
        }),
      }),
      relations: Object.freeze({
        owner: Object.freeze({
          kind: "relationship" as const,
          target: "users",
          sourceField: "ownerId",
          targetField: "id" as const,
          required: false,
          unique: false,
        }),
      }),
    }),
  ]);
  const relatedProjection = projectShape(related);
  const authorityMap = Object.freeze({ "public.tasks": "tasks", "public.users": "users" });
  const generation = relatedProjection.collectionFacts.generation;
  const taskEntity = related[1]!;

  function structuredHarness(
    effects: Signature["effects"] = [
      { kind: "reads", subject: "tasks", tier: "entity" },
      { kind: "reads", subject: "users", tier: "entity" },
      { kind: "writes", subject: "tasks", tier: "entity" },
    ],
  ) {
    const writes: WriteOpSpec[] = [];
    const authority = mintModuleDatabaseAuthority(authorityMap, authorityMap, relatedProjection);
    const transaction = { project: {} } as unknown as ApplicationTransaction;
    let affected = 1;
    const call = moduleDatabaseCapabilityCall({
      version: "v-structured",
      route: { envelope: { name: "change", effects } },
      serverTableEntities: authorityMap,
      moduleAuthority: authority,
      collectionGeneration: generation,
      insertPreparation: {
        mutationId: "mutation-structured",
        contexts: Object.freeze({ "public.tasks": Object.freeze({ entity: taskEntity }) }),
      },
      query: stagedModuleDatabaseQuery({
        transaction,
        authority,
        projection: relatedProjection,
        writeStage: {
          writeRowsIn: async (_transaction, ops) => {
            writes.push(...ops);
            return ops.map((op) => ({
              affectedRows: affected,
              rows: affected === 1 ? [{ id: op.targetId, title: "paid" }] : [],
            }));
          },
        },
      }),
    });
    const invoke = (packet: unknown) =>
      call(
        ["db", "query"],
        admitWorkerDatabasePacketArgs(["db", "query"], [packet as object], true),
      );
    return {
      invoke,
      writes,
      miss: () => {
        affected = 0;
      },
    };
  }
  const guard = { owner: { name: { equals: "Ada" } } };
  const packet = (overrides: Record<string, unknown> = {}, operation = {}) => ({
    method: "all",
    reach: { reads: ["public.tasks", "public.users"], writes: ["public.tasks"] },
    operation: {
      kind: "update",
      metadataKind: "update",
      physical: "public.tasks",
      values: { title: "paid" },
      targetId: id,
      guard,
      returning: { id: "id" },
      ...operation,
    },
    collectionGeneration: generation,
    ...overrides,
  });

  it("stages the guard with no SQL, and reports zero rows as an empty result", async () => {
    const h = structuredHarness();
    await expect(h.invoke(packet())).resolves.toEqual({ rows: [[id]] });
    expect(h.writes).toEqual([
      {
        entity: "tasks",
        op: "update",
        targetId: id,
        values: { title: "paid" },
        guard,
        returning: ["id"],
      },
    ]);
    h.miss();
    await expect(h.invoke(packet())).resolves.toEqual({ rows: [] });
  });

  it("refuses a packet whose reads omit what its guard reads, or the envelope does not grant", async () => {
    const omitted = structuredHarness();
    await expect(
      omitted.invoke(packet({ reach: { reads: ["public.tasks"], writes: ["public.tasks"] } })),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    expect(omitted.writes).toEqual([]);
    const denied = structuredHarness([
      { kind: "reads", subject: "tasks", tier: "entity" },
      { kind: "writes", subject: "tasks", tier: "entity" },
    ]);
    await expect(denied.invoke(packet())).rejects.toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
    });
    expect(denied.writes).toEqual([]);
  });

  it.each([
    ["SQL beside a guard", packet({ sql: "update tasks set title=$1", params: ["x"] })],
    ["no generation", packet({ collectionGeneration: undefined })],
    ["a guard that is not a record", packet({}, { guard: ["not", "a", "record"] })],
    ["an unknown guard field", packet({}, { guard: { nope: { equals: 1 } } })],
    ["no changes", packet({}, { values: {} })],
    ["SQL on no guard or increment", packet({ sql: "" }, { guard: undefined })],
  ])("refuses %s as a malformed packet", async (_label, candidate) => {
    const h = structuredHarness();
    await expect(h.invoke(candidate)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(h.writes).toEqual([]);
  });

  it("stages a plain update with no SQL, as a collection write on any engine does", async () => {
    const h = structuredHarness();
    await expect(
      h.invoke(packet({ reach: { reads: [], writes: ["public.tasks"] } }, { guard: undefined })),
    ).resolves.toEqual({ rows: [[id]] });
    expect(h.writes).toEqual([
      { entity: "tasks", op: "update", targetId: id, values: expect.anything(), returning: ["id"] },
    ]);
  });

  it("stages an increment apart from values, and an increment alone still writes", async () => {
    const h = structuredHarness();
    const unguarded = (operation: Record<string, unknown>) =>
      packet(
        { reach: { reads: ["public.tasks"], writes: ["public.tasks"] } },
        {
          guard: undefined,
          ...operation,
        },
      );
    await expect(h.invoke(unguarded({ values: {}, increments: { points: -1 } }))).resolves.toEqual({
      rows: [[id]],
    });
    await expect(
      h.invoke(unguarded({ values: { title: "x" }, increments: { points: 2 } })),
    ).resolves.toEqual({ rows: [[id]] });
    await expect(h.invoke(packet({}, { values: {}, increments: { points: 3 } }))).resolves.toEqual({
      rows: [[id]],
    });
    expect(h.writes).toEqual([
      {
        entity: "tasks",
        op: "update",
        targetId: id,
        values: {},
        increments: { points: -1 },
        returning: ["id"],
      },
      {
        entity: "tasks",
        op: "update",
        targetId: id,
        values: { title: "x" },
        increments: { points: 2 },
        returning: ["id"],
      },
      {
        entity: "tasks",
        op: "update",
        targetId: id,
        values: {},
        guard,
        increments: { points: 3 },
        returning: ["id"],
      },
    ]);
  });

  describe("a delete's guard", () => {
    const deletePacket = (overrides: Record<string, unknown> = {}, operation = {}) => ({
      method: "all",
      reach: { reads: ["public.tasks", "public.users"], writes: ["public.tasks"] },
      operation: {
        kind: "delete",
        metadataKind: "delete",
        physical: "public.tasks",
        targetId: id,
        guard,
        returning: { id: "id", title: "title" },
        ...operation,
      },
      collectionGeneration: generation,
      ...overrides,
    });

    it("stages the guard and the returned columns, and a miss is an empty result", async () => {
      const h = structuredHarness();
      await expect(h.invoke(deletePacket())).resolves.toEqual({ rows: [[id, "paid"]] });
      expect(h.writes).toEqual([
        {
          entity: "tasks",
          op: "delete",
          targetId: id,
          values: {},
          guard,
          returning: ["id", "title"],
        },
      ]);
      h.miss();
      await expect(h.invoke(deletePacket())).resolves.toEqual({ rows: [] });
    });

    it("refuses a packet that omits a read the guard needs, and writes nothing", async () => {
      const h = structuredHarness();
      await expect(
        h.invoke(deletePacket({ reach: { reads: ["public.tasks"], writes: ["public.tasks"] } })),
      ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
      expect(h.writes).toEqual([]);
    });

    it("refuses a read the envelope does not grant", async () => {
      const denied = structuredHarness([
        { kind: "reads", subject: "tasks", tier: "entity" },
        { kind: "writes", subject: "tasks", tier: "entity" },
      ]);
      await expect(denied.invoke(deletePacket())).rejects.toMatchObject({
        code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      });
      expect(denied.writes).toEqual([]);
    });

    it.each([
      ["SQL beside a guard", deletePacket({ sql: "delete from tasks", params: [id] })],
      ["no generation", deletePacket({ collectionGeneration: undefined })],
      ["a guard that is not a record", deletePacket({}, { guard: ["not", "a", "record"] })],
      ["an unknown guard field", deletePacket({}, { guard: { nope: { equals: 1 } } })],
    ])("refuses %s, never dropping the guard", async (_label, candidate) => {
      const h = structuredHarness();
      await expect(h.invoke(candidate)).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
      expect(h.writes).toEqual([]);
    });
  });

  it("refuses a returned column outside the projection before it writes", async () => {
    const h = structuredHarness();
    await expect(
      h.invoke(packet({}, { returning: { id: "id", nope: "nope" } })),
    ).rejects.toMatchObject({ code: "KST_REQUEST_RECORD_WRITE_FAILED" });
    expect(h.writes).toEqual([]);
  });

  it.each<[string, unknown, Record<string, unknown>?]>([
    ["a non-number field", { title: 1 }],
    ["an undeclared field", { nope: 1 }],
    ["the id", { id: 1 }],
    ["a field values also sets", { points: 1 }, { points: 2 }],
    ["no increments", {}, { title: "x" }],
    ["a string n", { points: "1" }],
    ["NaN", { points: Number.NaN }],
    ["Infinity", { points: Number.POSITIVE_INFINITY }],
    ["a null n", { points: null }],
    ["a nested n", { points: { $inc: 1 } }],
    ["a list", [1]],
  ])("refuses a forged packet: %s", async (_label, increments, values = {}) => {
    const h = structuredHarness();
    await expect(h.invoke(packet({}, { values, increments }))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(h.writes).toEqual([]);
  });

  it("refuses SQL beside increments, and increments with no generation", async () => {
    const h = structuredHarness();
    const increment = { values: {}, increments: { points: 1 }, guard: undefined };
    await expect(
      h.invoke(packet({ sql: "update tasks set points = 1", params: [] }, increment)),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
    await expect(
      h.invoke(packet({ collectionGeneration: undefined }, increment)),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
    expect(h.writes).toEqual([]);
  });

  it("validates the values as an unguarded update does", async () => {
    const h = structuredHarness();
    await expect(h.invoke(packet({}, { values: { title: 7 } }))).rejects.toMatchObject({
      code: "KST_FIELD_TYPE_MISMATCH",
      repair: { id: "correct-write-value", params: { field: "title" } },
    });
    expect(h.writes).toEqual([]);
  });

  it("refuses a packet with no image projection behind its authority", async () => {
    const call = moduleDatabaseCapabilityCall({
      version: "v-structured",
      route: {
        envelope: {
          name: "change",
          effects: [
            { kind: "reads", subject: "tasks", tier: "entity" },
            { kind: "reads", subject: "users", tier: "entity" },
            { kind: "writes", subject: "tasks", tier: "entity" },
          ],
        },
      },
      serverTableEntities: authorityMap,
      collectionGeneration: generation,
      insertPreparation: {
        mutationId: "mutation-structured",
        contexts: Object.freeze({ "public.tasks": Object.freeze({ entity: taskEntity }) }),
      },
      query: () => [],
    });
    await expect(
      call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [packet()], true)),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  });
});

describe("read gate and read dependency", () => {
  const reads = (...subjects: readonly string[]): Signature => ({
    name: "read",
    effects: subjects.map((subject) => ({
      kind: "reads" as const,
      subject,
      tier: "entity" as const,
    })),
  });
  /** Admit one select of `public.tasks` through the real packet gate under `envelope`. */
  const selectTasks = (envelope: Signature) =>
    moduleDatabaseCapabilityCall({
      version: "v-read-dependency",
      route: { envelope },
      serverTableEntities: physical,
      moduleAuthority: mintModuleDatabaseAuthority(physical, physical, projection),
      query: async () => [],
    })(
      ["db", "query"],
      admitWorkerDatabasePacketArgs(
        ["db", "query"],
        [
          {
            sql: "select title from tasks",
            params: [],
            method: "execute",
            reach: { reads: ["public.tasks"], writes: [] },
            operation: { kind: "select", metadataKind: "select" },
          },
        ],
        true,
      ),
    );

  it("admits a packet whose reads the envelope names, and refuses one it does not", async () => {
    // A field read names its entity; the gate admits the packet that reads it.
    await expect(selectTasks(reads("tasks.title"))).resolves.toEqual({ rows: [] });
    // A route with no table reads refuses any table read.
    const writesOnly: Signature = {
      name: "write",
      effects: [{ kind: "writes", subject: "tasks", tier: "entity" }],
    };
    await expect(selectTasks(writesOnly)).rejects.toMatchObject({
      repair: { params: { add: ["reads tasks"] } },
    });
  });

  it("admits a write packet that reads no db.* under an envelope that reads db.*", async () => {
    const h = harness({
      name: "change",
      effects: [
        { kind: "reads", subject: "db.*", tier: "entity" },
        { kind: "writes", subject: "tasks", tier: "entity" },
      ],
    });
    await expect(
      h.invoke({
        sql: "insert into tasks values ($1,$2,$3) returning id",
        params: [id, 0, "new"],
        method: "execute",
        reach: { reads: [], writes: ["public.tasks"] },
        operation: {
          kind: "insert",
          metadataKind: "insert",
          physical: "public.tasks",
          rawValues: { id, title: "new" },
          values: { id, title: "new" },
          returning: { id: "id" },
        },
      }),
    ).resolves.toEqual({ rows: [{ id }] });
  });

  it("binds a query's read union as journal table names, unknown for db.* or a table with none", () => {
    const runner = {} as QuerySnapshotRunner;
    const head = { streamId: "stream", position: "0" };
    const identity = {
      sessionId: "s",
      sessionIncarnation: 0,
      userId: null,
      userSessionId: null,
      callerRoles: null,
      releaseImageId: "b3:read-dependency" as never,
      activationId: "a",
      query: { versionId: "q" as never, encodedArguments: "[]", scope: {} as never },
      generation: 1,
    };
    const unions = new Map([
      ["tasks", new Set(["public.tasks"])],
      ["wide", new Set(["public.tasks", "db.*"])],
      ["ghost", new Set(["public.ghost"])],
    ]);
    const dependencyOf = (
      producer: ReturnType<typeof createQuerySnapshotProducer>,
      callableId: string,
    ) => producer.lookup(producer.mint(identity, head, callableId).handle)?.dependency;
    const bound = createQuerySnapshotProducer(
      runner,
      { projection, modulePackets: { serverTableEntities: physical, moduleAuthority: undefined } },
      undefined,
      () => unions,
    );
    expect(dependencyOf(bound, "tasks")).toEqual({ kind: "tables", tables: new Set(["tasks"]) });
    // A query that has read nothing yet depends on nothing.
    expect(dependencyOf(bound, "unread")).toEqual({ kind: "tables", tables: new Set() });
    expect(dependencyOf(bound, "wide")).toEqual({ kind: "unknown" });
    const orphan = createQuerySnapshotProducer(
      runner,
      {
        projection,
        modulePackets: {
          serverTableEntities: { ...physical, "public.ghost": "ghost" },
          moduleAuthority: undefined,
        },
      },
      undefined,
      () => unions,
    );
    expect(dependencyOf(orphan, "ghost")).toEqual({ kind: "unknown" });
    const noPackets = createQuerySnapshotProducer(runner, { projection }, undefined, () => unions);
    expect(dependencyOf(noPackets, "tasks")).toEqual({ kind: "unknown" });
  });
});
