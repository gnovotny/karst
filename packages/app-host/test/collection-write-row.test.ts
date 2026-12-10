/**
 * A write's result is the row its own statement returned. A real host answers for each field kind on
 * each engine, and the host's chain from a Worker packet to the row answers for a guarded delete.
 */
import type { ReleaseImageId } from "@karst/atlas";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import { createApplicationWriteStage } from "../src/application-write-stage.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
} from "../src/module-database.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import {
  openCollectionContract,
  prepareCollectionDatabase,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";
import {
  SQL_TEST_ENGINES,
  type TestEngine,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

type WorkerPacket = {
  readonly sql?: string;
  readonly operation?: { readonly kind?: string };
};
const workerPackets = vi.hoisted(() => ({ seen: [] as unknown[] }));
vi.mock("../src/module-database.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/module-database.js")>();
  return {
    ...actual,
    admitWorkerDatabasePacketArgs(
      path: readonly string[],
      args: readonly unknown[],
      trusted: boolean,
    ) {
      if (path.join(".") === "db.query") workerPackets.seen.push(args[0]);
      return actual.admitWorkerDatabasePacketArgs(path, args, trusted);
    },
  };
});

const HASH = `sha256-${"e".repeat(64)}`;
const OTHER_HASH = `sha256-${"d".repeat(64)}`;

const control = (engine: TestEngine, table: string): string =>
  engine === "sqlite" ? `karst_${table}` : `karst.${table}`;

const seedStorageObjects = async (database: TestEngineDatabase): Promise<void> => {
  for (const hash of [HASH, OTHER_HASH]) {
    await database.query(
      `insert into ${control(database.engine, "storage_object")}
         (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt")
       values ($1, 1, 'application/octet-stream', 'uploader', 'attached', '2026-01-01T00:00:00.000Z')`,
      [hash],
    );
  }
};

const refs = async (database: TestEngineDatabase): Promise<readonly unknown[]> =>
  (
    await database.query(
      `select hash from ${control(database.engine, "storage_ref")} order by hash`,
    )
  ).rows.map((row) => row.hash);

const SOURCE = `"use server";
import { collection, create, findById, remove, update } from "karst/db";
const Owners = collection("owners", { name: { type: "text", required: true } });
const Kinds = collection("kinds", {
  label: { type: "text" },
  amount: { type: "number" },
  flag: { type: "boolean" },
  at: { type: "date" },
  state: { type: "enum", values: ["open", "done"] },
  owner: { type: "relationship", collection: "owners" },
  doc: { type: "json" },
  file: { type: "blob" },
  defaulted: { type: "number", default: 7 },
});
// The Worker's own view of a row: key order, each value's type, and its value.
const typed = (row) => Object.entries(row).map(([key, value]) =>
  [key, Object.prototype.toString.call(value), JSON.stringify(value)]);
async function read(id) { return typed(await findById({ collection: "kinds", id })); }
export async function roundTrip(input) {
  const owner = await create({ collection: "owners", data: { name: "Ada" } });
  const created = await create({ collection: "kinds", data: {
    label: "text", amount: 1.5, flag: true, at: new Date(86400000), state: "open",
    ownerId: owner.id.toUpperCase(), doc: { b: [1, null, { a: true }], a: "" }, file: { ref: input.data.hash },
  } });
  const id = created.id;
  const pairs = { created: [typed(created), await read(id)] };
  const updated = await update({ collection: "kinds", id, data: {
    label: "", amount: { $inc: 1 }, flag: false, at: new Date(1), state: "done", doc: [false, 0], file: { ref: input.data.other },
  } });
  pairs.updated = [typed(updated), await read(id)];
  const nulled = await update({ collection: "kinds", id, data: {
    label: null, amount: null, flag: null, at: null, state: null, ownerId: null, doc: null, file: null,
  } });
  pairs.nulled = [typed(nulled), await read(id)];
  const empty = await create({ collection: "kinds", data: {} });
  pairs.empty = [typed(empty), await read(empty.id)];
  const beforeRemove = await read(empty.id);
  pairs.removed = [typed(await remove({ collection: "kinds", id: empty.id })), beforeRemove];
  const named = await update({ collection: "kinds", id, data: { label: "named", amount: 2 }, select: { amount: true, at: true } });
  const relation = await update({ collection: "kinds", id, data: { ownerId: owner.id }, select: { label: true, owner: { select: { name: true } } } });
  const relationRemoved = await remove({ collection: "kinds", id, select: { label: true, owner: { select: { name: true } } } });
  return { pairs, named, relation, relationRemoved, gone: await findById({ collection: "kinds", id }) };
}
export async function plainCreate() { return create({ collection: "kinds", data: { amount: 1 } }); }
export async function plainUpdate(input) { return update({ collection: "kinds", id: input.data.id, data: { label: "l" } }); }
export async function incrementUpdate(input) { return update({ collection: "kinds", id: input.data.id, data: { amount: { $inc: 1 } } }); }
export async function plainRemove(input) { return remove({ collection: "kinds", id: input.data.id }); }
export async function blobCreate(input) {
  const select = { id: true, file: true };
  const row = await create({ collection: "kinds", data: { file: { ref: input.data.hash } }, select });
  return { row, read: await findById({ collection: "kinds", id: row.id, select }) };
}
`;

describe.each(SQL_TEST_ENGINES)("a write's result on %s", (engine) => {
  let harness: CollectionContractHarness;
  beforeAll(async () => {
    harness = await openCollectionContract(engine, { source: SOURCE });
    await seedStorageObjects(harness.database);
  }, 120_000);
  afterAll(() => harness?.close());

  it("deep-equals a findById of that row, for every field kind", async () => {
    const { pairs, named, relation, relationRemoved, gone } = await harness.call(
      "roundTrip",
      true,
      [{ hash: HASH, other: OTHER_HASH }],
    );
    for (const [name, [written, row]] of Object.entries<[unknown, unknown]>(pairs)) {
      expect(written, name).toEqual(row);
    }
    const kinds = (rows: readonly (readonly string[])[]) =>
      Object.fromEntries(rows.map(([key, type]) => [key, type]));
    expect(kinds(pairs.created[0])).toEqual({
      id: "[object String]",
      label: "[object String]",
      amount: "[object Number]",
      flag: "[object Boolean]",
      at: "[object Date]",
      state: "[object String]",
      ownerId: "[object String]",
      doc: "[object Object]",
      file: "[object Object]",
      defaulted: "[object Number]",
    });
    expect(new Set(Object.values(kinds(pairs.nulled[0])))).toEqual(
      new Set(["[object String]", "[object Null]", "[object Number]"]),
    );
    // Shaped by `select`, a selected field the write did not set included.
    expect(named).toEqual({ amount: 2, at: null });
    expect(relation).toEqual({ label: "named", owner: { name: "Ada" } });
    expect(relationRemoved).toEqual({ label: "named", owner: { name: "Ada" } });
    expect(gone).toBeNull();
  }, 60_000);

  it("sends one packet per write with no select, and reads nothing back", async () => {
    const sent = async (route: string, id?: string): Promise<Record<string, unknown>> => {
      workerPackets.seen.length = 0;
      const row = await harness.call(route, true, id === undefined ? [] : [{ id }]);
      expect(
        (workerPackets.seen as WorkerPacket[]).map((packet) =>
          packet.sql === undefined ? packet.operation?.kind : "read",
        ),
        route,
      ).toEqual([
        route === "plainCreate" ? "insert" : route === "plainRemove" ? "delete" : "update",
      ]);
      return row;
    };
    const { id } = (await sent("plainCreate")) as { id: string };
    expect(await sent("plainUpdate", id)).toMatchObject({ id, label: "l", defaulted: 7 });
    expect(await sent("incrementUpdate", id)).toMatchObject({ id, label: "l", amount: 2 });
    expect(await sent("plainRemove", id)).toMatchObject({ id, label: "l", amount: 2 });
  }, 60_000);

  it("plans a blob-bearing row's storage write", async () => {
    const before = await refs(harness.database);
    const { row, read } = await harness.call("blobCreate", true, [{ hash: OTHER_HASH }]);
    expect(row).toEqual(read);
    expect(row).toMatchObject({ file: { ref: OTHER_HASH } });
    expect(await refs(harness.database)).toEqual([...before, OTHER_HASH].sort());
  }, 60_000);
});

const string = { type: { kind: "string" as const } };
const ENTITIES: readonly EntityStatement[] = [
  { stmt: "entity", name: "Owner", fields: { name: string } },
  {
    stmt: "entity",
    name: "Job",
    fields: {
      title: string,
      ownerId: { type: { kind: "reference", entity: "Owner" }, optional: true },
      payload: { type: { kind: "blob" }, optional: true },
    },
    relations: {
      owner: {
        kind: "relationship",
        target: "Owner",
        sourceField: "ownerId",
        targetField: "id",
        required: false,
        unique: false,
      },
    },
  },
  {
    stmt: "entity",
    name: "Ticket",
    fields: { jobId: { type: { kind: "reference", entity: "Job" } } },
  },
];
const OWNER = "00000000-0000-8000-8000-0000000000a1";
const JOB = "00000000-0000-8000-8000-0000000000b1";
const TICKET = "00000000-0000-8000-8000-0000000000c1";

describe.each(SQL_TEST_ENGINES)("a guarded delete on %s, from packet to row", (engine) => {
  const projection = projectShape(ENTITIES);
  const serverTableEntities = Object.freeze(
    Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
  );
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: `b3:${"c".repeat(64)}` as ReleaseImageId,
    entities: ENTITIES,
    serverTableEntities,
  });
  let database: TestEngineDatabase;
  beforeAll(async () => {
    database = await prepareCollectionDatabase(engine, projection);
    await seedStorageObjects(database);
  }, 120_000);
  afterAll(() => database?.close());

  const inTransaction = <T>(
    work: Parameters<
      ReturnType<typeof createApplicationTransactionRunner>["transaction"]
    >[0] extends (transaction: infer Transaction) => unknown
      ? (transaction: Transaction) => Promise<T>
      : never,
  ): Promise<T> =>
    createApplicationTransactionRunner(database.port, binding.binder).transaction(work);
  const writeStage = () => createApplicationWriteStage(database.port, binding);
  const send = (packet: Readonly<Record<string, unknown>>) =>
    inTransaction(async (transaction) => {
      const moduleAuthority = binding.modulePackets!.moduleAuthority!;
      const call = moduleDatabaseCapabilityCall({
        version: "v-guarded-delete",
        route: {
          envelope: {
            name: "remove",
            effects: [
              { kind: "reads", subject: "Job", tier: "entity" },
              { kind: "reads", subject: "Owner", tier: "entity" },
              { kind: "writes", subject: "Job", tier: "entity" },
            ],
          },
        },
        serverTableEntities,
        moduleAuthority,
        collectionGeneration: projection.collectionFacts.generation,
        insertPreparation: createModuleInsertPreparation({
          mutationId: "guarded-delete",
          entities: ENTITIES,
          serverTableEntities,
        }),
        query: stagedModuleDatabaseQuery({
          transaction,
          authority: moduleAuthority,
          projection,
          writeStage: writeStage(),
        }),
      });
      return call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [packet], true));
    });
  const job = "public.job";
  const removeJob = (guard: Readonly<Record<string, unknown>>, reads = [job, "public.owner"]) =>
    send({
      method: "all",
      reach: { reads, writes: [job] },
      collectionGeneration: projection.collectionFacts.generation,
      operation: {
        kind: "delete",
        metadataKind: "delete",
        physical: job,
        targetId: JOB,
        guard,
        returning: { id: "id", title: "title" },
      },
    });
  const jobRow = () => inTransaction((transaction) => transaction.project.selectById("Job", JOB));
  const hidden = { owner: { name: { equals: "Grace" } } };
  const visible = { owner: { name: { equals: "Ada" } } };

  it("returns what a write named, and a blob-bearing row still plans its storage write", async () => {
    const [, written] = await inTransaction((transaction) =>
      writeStage().writeRowsIn(transaction, [
        { entity: "Owner", op: "insert", targetId: OWNER, values: { name: "Ada" } },
        {
          entity: "Job",
          op: "insert",
          targetId: JOB,
          values: { title: "before", ownerId: OWNER, payload: { ref: HASH } },
          returning: ["title", "payload"],
        },
      ]),
    );
    expect(written!.rows).toEqual([{ id: JOB, title: "before", payload: { ref: HASH } }]);
    expect(await jobRow()).toMatchObject(written!.rows[0]!);
    expect(await refs(database)).toEqual([HASH]);
    const [updated] = await inTransaction((transaction) =>
      writeStage().writeRowsIn(transaction, [
        {
          entity: "Job",
          op: "update",
          targetId: JOB,
          values: { payload: { ref: OTHER_HASH } },
          returning: [],
        },
      ]),
    );
    expect(updated!.rows).toEqual([{ id: JOB }]);
    expect(await refs(database)).toEqual([OTHER_HASH]);
    await inTransaction((transaction) =>
      writeStage().writeRowsIn(transaction, [
        { entity: "Ticket", op: "insert", targetId: TICKET, values: { jobId: JOB } },
      ]),
    );
  });

  it("deletes nothing on a hidden row, whose reference must not refuse it by name", async () => {
    await expect(removeJob(hidden)).resolves.toEqual({ rows: [] });
    expect(await jobRow()).toMatchObject({ id: JOB, title: "before" });
    expect(await refs(database)).toEqual([OTHER_HASH]);
  });

  it("refuses a packet that omits a read the guard needs, and deletes nothing", async () => {
    await expect(removeJob(visible, [job])).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    expect(await jobRow()).toMatchObject({ id: JOB });
  });

  it("answers a visible row's reference as an unguarded delete does", async () => {
    await expect(removeJob(visible)).rejects.toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    });
    expect(await jobRow()).toMatchObject({ id: JOB });
  });

  it("deletes a visible row in one statement, returning only what it named", async () => {
    await inTransaction((transaction) =>
      writeStage().writeRowsIn(transaction, [
        { entity: "Ticket", op: "delete", targetId: TICKET, values: {} },
      ]),
    );
    await expect(removeJob(visible)).resolves.toEqual({ rows: [[JOB, "before"]] });
    expect(await jobRow()).toBeUndefined();
    expect(await refs(database)).toEqual([]);
  });
});
