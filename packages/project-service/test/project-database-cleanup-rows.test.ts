/**
 * `data_remove` on the database cleanup hold, on SQLite and PGlite: the hold owner with the runtime's
 * cleanup database (`projectCleanupDatabase`) over a real project database, a real hold file, and a
 * basis whose saved files and active manifest a case changes to stand for a save or a restart. The
 * cases run in order on one database per engine; each adds the rows it removes.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EntityStatement } from "@karst/nf-core";
import type { DatabaseCleanupRowRemovePlanV1 } from "@karst/authoring-surface/final-authoring-surface";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DatabasePort } from "../../app-host/src/database-port.js";
import {
  projectRowsBinding,
  type ProjectServiceRowsBinding,
} from "../../app-host/src/project-rows.js";
import { STORAGE_DDL } from "../../app-host/src/storage/index.js";
import {
  contentId,
  createProject,
  entity,
  ID,
  openPGlite,
  openSqlite,
  S,
  write,
  type TestDatabase,
} from "../../app-host/test/fixtures/shape-undo-project.js";
import {
  createFsProjectDatabaseCleanupHoldStore,
  createProjectDatabaseCleanup,
  ProjectDatabaseCleanupRefusal,
  type ProjectDatabaseCleanupContext,
  type ProjectDatabaseCleanupDatabase,
  type ProjectDatabaseCleanupHold,
} from "../src/project-database-cleanup.js";
import { projectCleanupDatabase } from "../src/project-database-cleanup-runtime.js";

const CUSTOMERS = entity("customers", { name: S, notes: { ...S, optional: true } });
const orders = (receipt: boolean): EntityStatement =>
  entity("orders", {
    customerId: { type: { kind: "reference", entity: "customers" } },
    description: S,
    status: { type: { kind: "enum", values: ["open", "paid"] }, default: "open" },
    createdAt: { type: { kind: "date" }, optional: true },
    ...(receipt ? { receipt: { type: { kind: "blob" }, optional: true } } : {}),
  });
const TAGS = entity("tags", { label: S });
const FIRST = [CUSTOMERS, orders(true), TAGS];
/** The next revision removes `orders.receipt`, whose column and blob references stay retained. */
const NEXT = [CUSTOMERS, orders(false), TAGS];
const shapesOf = (entities: readonly EntityStatement[]) =>
  new Map(entities.map((declared) => [declared.name, contentId(declared)]));

const UNUSED = ID(1);
const PRIYA = ID(2);
const ELLIOT = ID(3);
const LONG = "x".repeat(2_000);
const TAG = (n: number) => ID(100 + n);
const WARNING = "Permanently deletes these rows. Undo and restore do not bring them back.";

type Engine = "SQLite" | "PGlite";

describe.each(["SQLite", "PGlite"] as const)("data_remove's hold on %s", (engine: Engine) => {
  let database: TestDatabase;
  let port: DatabasePort;
  let project: ReturnType<typeof createProject>;
  let root: string;
  let entities: readonly EntityStatement[] = FIRST;
  let binding: ProjectServiceRowsBinding;
  let manifest = "manifest-1";
  let workspace = "workspace-1";
  /** Stands in for a fault around the runtime's cleanup database. */
  let wrap = (inner: ProjectDatabaseCleanupDatabase) => inner;
  /** Runs after each hold write, as other work could between two steps of a confirmation. */
  let afterReplace: ((hold: ProjectDatabaseCleanupHold) => Promise<void>) | undefined;
  let store: ReturnType<typeof createFsProjectDatabaseCleanupHoldStore>;

  /** One service process's owner; a new one over the same hold file is a restart. */
  const ownerFor = () =>
    createProjectDatabaseCleanup({
      store: {
        read: () => store.read(),
        replace: async (value) => {
          await store.replace(value);
          await afterReplace?.(value);
        },
      },
      withCurrentDatabase: (operation) => {
        const saved = workspace;
        const context: ProjectDatabaseCleanupContext = {
          acceptedHead: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: "project" },
          basis: {
            projectRoot: root,
            database: { kind: engine === "SQLite" ? "sqlite" : "pglite", identity: "database" },
            acceptedRevisionId: "revision",
            acceptedRecordId: "record",
            activeVersionId: "version",
            activeManifestDigest: manifest,
            workspaceRevision: saved,
          },
          blockingRevisions: () => [],
          drained: true,
          database: wrap(
            projectCleanupDatabase(
              port,
              entities,
              () => binding,
              () => {
                if (workspace !== saved)
                  throw new ProjectDatabaseCleanupRefusal("stale", "Saved files changed.");
              },
            ),
          ),
        };
        return operation(context);
      },
    });
  const idsOf = async (table: string) =>
    (await database.query(`select id from public.${table} order by id`)).map((row) => row.id);
  const addOrders = (...ids: readonly string[]) =>
    write(
      database,
      entities,
      ids.map((id) => ({
        kind: "insert" as const,
        entity: "orders",
        rowId: id,
        values: { customerId: ELLIOT, description: `order ${id.slice(-2)}`, status: "open" },
      })),
    );
  const planOf = (result: { readonly preview: { readonly plan: unknown } | null }) =>
    result.preview!.plan as DatabaseCleanupRowRemovePlanV1;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-row-hold-"));
    store = createFsProjectDatabaseCleanupHoldStore(join(root, ".karst"));
    database = engine === "SQLite" ? await openSqlite() : await openPGlite();
    await database.exec(STORAGE_DDL);
    port = database.port();
    project = createProject(database);
    await project.step(FIRST);
    binding = projectRowsBinding(FIRST, shapesOf(FIRST));
    await write(database, FIRST, [
      { kind: "insert", entity: "customers", rowId: UNUSED, values: { name: "Unused" } },
      {
        kind: "insert",
        entity: "customers",
        rowId: PRIYA,
        values: { name: "Priya Natarajan", notes: LONG },
      },
      { kind: "insert", entity: "customers", rowId: ELLIOT, values: { name: "Elliot" } },
      {
        kind: "insert",
        entity: "orders",
        rowId: ID(11),
        values: {
          customerId: PRIYA,
          description: "Stoneware dinner set",
          status: "open",
          createdAt: new Date("2026-11-04T00:00:00.000Z"),
        },
      },
      {
        kind: "insert",
        entity: "orders",
        rowId: ID(12),
        values: { customerId: PRIYA, description: "Linen napkins", status: "paid" },
      },
      {
        kind: "insert",
        entity: "orders",
        rowId: ID(13),
        values: { customerId: ELLIOT, description: "Teapot", status: "open" },
      },
      // Thirty tags too long for one preview together, and twenty-one short ones.
      ...Array.from({ length: 51 }, (_, n) => ({
        kind: "insert" as const,
        entity: "tags",
        rowId: TAG(n),
        values: { label: n < 30 ? "t".repeat(900) : `tag ${n}` },
      })),
    ]);
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("holds the rows where selects, removes nothing unconfirmed, then exactly the pinned ids", async () => {
    const owner = ownerFor();
    const request = { collection: "orders", where: { status: { equals: "open" } } };
    const held = await owner.requestRowRemove(request);
    expect(held, JSON.stringify(held)).toMatchObject({
      revision: 1,
      outcome: "confirmation-required",
      diagnostics: [],
      preview: { dataLossWarning: WARNING, blockingRevisions: [] },
    });
    const plan = planOf(held);
    expect(plan).toMatchObject({
      scope: "row-remove",
      collection: "orders",
      entity: "orders",
      columns: [],
    });
    expect(plan.rows).toEqual([
      {
        id: ID(11),
        cells: {
          customerId: PRIYA,
          description: "Stoneware dinner set",
          status: "open",
          createdAt: "2026-11-04T00:00:00.000Z",
          receipt: null,
        },
        cut: [],
      },
      {
        id: ID(13),
        cells: {
          customerId: ELLIOT,
          description: "Teapot",
          status: "open",
          createdAt: null,
          receipt: null,
        },
        cut: [],
      },
    ]);
    // The request alone removes nothing, and a repeat returns the same hold.
    expect(await idsOf("orders")).toEqual([ID(11), ID(12), ID(13)]);
    expect(await owner.requestRowRemove(request)).toEqual(held);
    expect((await store.read())?.result).toEqual(held);

    // A row added since matches `where`, and stays.
    await addOrders(ID(14));
    expect(await owner.confirm(held.operationId!)).toMatchObject({
      outcome: "completed",
      operationId: held.operationId,
    });
    expect(await idsOf("orders")).toEqual([ID(12), ID(14)]);
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });

    // A repeat after `completed` selects again.
    const again = await owner.requestRowRemove(request);
    expect(again.operationId).not.toBe(held.operationId);
    expect(planOf(again).rows.map((row) => row.id)).toEqual([ID(14)]);
  });

  it("goes stale, removing nothing, when a pinned row changed only in a date, after a save, and after a restart", async () => {
    const owner = ownerFor();
    const request = { collection: "orders", where: { id: { in: [ID(14)] } } };
    const at = (iso: string) =>
      write(database, entities, [
        {
          kind: "update",
          entity: "orders",
          rowId: ID(14),
          values: { createdAt: new Date(iso) },
        },
      ]);
    await at("2026-11-05T00:00:00.000Z");
    const dated = await owner.requestRowRemove(request);
    expect(planOf(dated).rows[0]!.cells.createdAt).toBe("2026-11-05T00:00:00.000Z");
    await at("2026-11-05T00:00:00.001Z");
    expect(await owner.confirm(dated.operationId!)).toMatchObject({
      outcome: "stale",
      diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED", repair: { params: { reason: "stale" } } }],
    });

    const beforeSave = await owner.requestRowRemove(request);
    workspace = "workspace-2";
    expect(await owner.confirm(beforeSave.operationId!)).toMatchObject({ outcome: "stale" });

    const beforeRestart = await owner.requestRowRemove(request);
    manifest = "manifest-2";
    const restarted = ownerFor();
    await restarted.recover();
    expect(await restarted.confirm(beforeRestart.operationId!)).toMatchObject({
      outcome: "stale",
    });
    expect(await idsOf("orders")).toEqual([ID(12), ID(14)]);
  });

  it("completes a where that matches no row with nothing deleted, keeping the held request", async () => {
    const owner = ownerFor();
    const held = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(14)] } },
    });
    expect(held.outcome).toBe("confirmation-required");
    expect(
      await owner.requestRowRemove({
        collection: "orders",
        where: { description: { equals: "nothing" } },
      }),
    ).toEqual({
      revision: 1,
      outcome: "completed",
      operationId: null,
      preview: null,
      diagnostics: [],
      matched: 0,
      notices: [
        {
          code: "KST_DATA_CHANGE_NO_MATCH",
          fault: "user",
          message:
            'No row of orders matched where {"description":{"equals":"nothing"}}; nothing was deleted. Check the where values with data_find.',
          params: { tool: "data_remove", collection: "orders" },
        },
      ],
    });
    expect(owner.status().operation).toEqual(held);
    expect((await store.read())?.result).toEqual(held);
    expect(await idsOf("orders")).toContain(ID(14));
  });

  it("refuses with no hold replaced: 51 rows, an oversized preview, a bad where, an unsaved collection, and while waiting or unknown", async () => {
    const owner = ownerFor();
    const held = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(14)] } },
    });
    expect(held.outcome).toBe("confirmation-required");
    const refusals: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ collection: "tags", where: {} }, "`where` matches 51 rows in tags; the limit is 50"],
      [
        { collection: "tags", where: { id: { in: Array.from({ length: 30 }, (_, n) => TAG(n)) } } },
        "bytes; the limit is 24000: narrow `where`",
      ],
      [
        { collection: "orders", where: { colour: { equals: "red" } } },
        "KST_COLLECTION_OPERATION_INVALID",
      ],
      [{ collection: "notes", where: {} }, "Saved collections: customers, orders, tags."],
    ];
    for (const [request, message] of refusals) {
      expect(
        await owner.requestRowRemove(request as { collection: string }),
        JSON.stringify(request),
      ).toEqual({
        revision: 1,
        outcome: "refused",
        operationId: null,
        preview: null,
        diagnostics: [
          {
            code: "KST_DATA_CHANGE_REFUSED",
            fault: "user",
            message: expect.stringContaining(message),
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
      });
      expect(owner.status().operation).toEqual(held);
    }
    expect((await store.read())?.result).toEqual(held);

    // A confirmation was interrupted after it was recorded as waiting.
    await store.replace({
      consented: true,
      waited: false,
      result: { ...held, outcome: "waiting" },
    });
    const crashed = ownerFor();
    const another = { collection: "orders", where: { id: { in: [ID(12)] } } };
    // The refusal names the pending id in its message, and echoes neither it nor its rows.
    expect(await crashed.requestRowRemove(another)).toMatchObject({
      outcome: "refused",
      operationId: null,
      preview: null,
      diagnostics: [
        {
          message: expect.stringContaining(`Operation ${held.operationId} has not settled`),
          repair: { params: { cleanupId: "", operationId: "" } },
        },
      ],
    });
    expect((await store.read())?.result.outcome).toBe("waiting");
    await crashed.recover();
    expect(crashed.status().operation).toMatchObject({
      outcome: "unknown",
      diagnostics: [{ code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN" }],
    });
    expect(await crashed.requestRowRemove(another)).toMatchObject({
      outcome: "refused",
      operationId: null,
      preview: null,
    });
    // Confirming again finds the rows unchanged, so it deletes them now.
    expect(await crashed.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await idsOf("orders")).toEqual([ID(12)]);
  });

  it("settles a confirmation whose delete committed but whose reply was lost as completed", async () => {
    await addOrders(ID(15));
    const owner = ownerFor();
    const held = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(15)] } },
    });
    wrap = (inner) => ({
      ...inner,
      cleanup: async (plan) => {
        await inner.cleanup(plan);
        throw new Error("lost reply");
      },
    });
    try {
      expect(await owner.confirm(held.operationId!)).toMatchObject({
        outcome: "unknown",
        diagnostics: [{ code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN" }],
      });
    } finally {
      wrap = (inner) => inner;
    }
    expect(await idsOf("orders")).toEqual([ID(12)]);
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
  });

  it("goes stale, removing nothing, when a pinned row changes after the confirmation is recorded as waiting", async () => {
    await addOrders(ID(19), ID(20));
    const owner = ownerFor();
    const held = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(19), ID(20)] } },
    });
    // The re-inspection before `waiting` saw the rows unchanged; only the transaction's compare sees this.
    afterReplace = async (hold) => {
      if (hold.result.outcome === "waiting")
        await write(database, entities, [
          { kind: "update", entity: "orders", rowId: ID(20), values: { description: "changed" } },
        ]);
    };
    try {
      expect(await owner.confirm(held.operationId!)).toMatchObject({
        outcome: "stale",
        diagnostics: [{ message: expect.stringContaining("nothing was removed") }],
      });
    } finally {
      afterReplace = undefined;
    }
    expect(await idsOf("orders")).toEqual([ID(12), ID(19), ID(20)]);
    await write(database, entities, [
      { kind: "delete", entity: "orders", rowId: ID(19), values: {} },
      { kind: "delete", entity: "orders", rowId: ID(20), values: {} },
    ]);
  });

  it("leaves every row when a reference blocks a delete, or a pinned row goes before the transaction reads it", async () => {
    const owner = ownerFor();
    // UNUSED deletes first, in id order; PRIYA's paid order then blocks hers, and both stay.
    const blocked = await owner.requestRowRemove({
      collection: "customers",
      where: { id: { in: [PRIYA, UNUSED] } },
    });
    const priya = planOf(blocked).rows[1]!;
    expect(priya.cut).toEqual([{ field: "notes", bytes: 2_000 }]);
    expect(priya.cells.notes).toBe("x".repeat(1_024));
    expect(await owner.confirm(blocked.operationId!)).toMatchObject({
      outcome: "not-eligible",
      diagnostics: [
        {
          code: "KST_DATA_CHANGE_REFUSED",
          message: expect.stringContaining("KST_REFERENCE_CONSTRAINT_VIOLATED"),
          repair: { params: { reason: "not-eligible" } },
        },
      ],
    });
    expect(await idsOf("customers")).toEqual([UNUSED, PRIYA, ELLIOT]);

    await addOrders(ID(16), ID(17));
    const pair = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(16), ID(17)] } },
    });
    afterReplace = async (hold) => {
      if (hold.result.outcome === "waiting")
        await write(database, entities, [
          { kind: "delete", entity: "orders", rowId: ID(17), values: {} },
        ]);
    };
    try {
      expect(await owner.confirm(pair.operationId!)).toMatchObject({
        outcome: "stale",
        diagnostics: [{ message: expect.stringContaining("nothing was removed") }],
      });
    } finally {
      afterReplace = undefined;
    }
    expect(await idsOf("orders")).toEqual([ID(12), ID(16)]);
  });

  it("replaces a held column cleanup, refuses its old id, and releases a retained blob's reference on delete", async () => {
    const hash = `sha256-${"c".repeat(64)}`;
    await database.query(
      `insert into karst.storage_object
        (hash,"sizeBytes","contentType","uploaderPrincipal",state,"createdAt")
        values ($1,1,'application/pdf','owner','pending','2026-01-01T00:00:00.000Z')`,
      [hash],
    );
    await database.query(
      `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',1)`,
    );
    await write(database, entities, [
      {
        kind: "insert",
        entity: "orders",
        rowId: ID(18),
        values: {
          customerId: ELLIOT,
          description: "Receipted",
          status: "paid",
          receipt: { ref: hash, name: "receipt.pdf" },
        },
      },
    ]);
    const owner = ownerFor();
    const shown = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(18)] } },
    });
    expect(planOf(shown).rows[0]!.cells.receipt).toBe("[file: receipt.pdf]");

    await project.step(NEXT);
    entities = NEXT;
    binding = projectRowsBinding(NEXT, shapesOf(NEXT));
    manifest = "manifest-3";
    await owner.refresh();
    const columns = owner.status().plans?.find((plan) => plan.entity === "orders");
    expect(columns).toMatchObject({ scope: "columns", columns: [{ field: "receipt" }] });
    const columnHold = await owner.request(columns!.cleanupId);
    expect(columnHold.outcome).toBe("confirmation-required");

    const rowHold = await owner.requestRowRemove({
      collection: "orders",
      where: { id: { in: [ID(18)] } },
    });
    expect(rowHold.outcome).toBe("confirmation-required");
    expect(planOf(rowHold).rows[0]!.cells).not.toHaveProperty("receipt");
    expect(await owner.confirm(columnHold.operationId!)).toMatchObject({
      outcome: "refused",
      preview: null,
    });
    expect(await owner.confirm(rowHold.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await idsOf("orders")).toEqual([ID(12), ID(16)]);
    expect(await database.query(`select field,hash from karst.storage_ref`)).toEqual([]);
    expect(
      await database.query(`select state from karst.storage_object where hash=$1`, [hash]),
    ).toEqual([{ state: "orphaned" }]);
  });

  it("deletes at once, with no hold, rows the calling chat created; holds a selection with any other row", async () => {
    await addOrders(ID(20), ID(21), ID(22));
    const owner = ownerFor();
    // The chat created ID(20) and ID(21); ID(22) is the person's or the app's.
    const created = new Map([["orders", new Set([ID(20), ID(21)])]]);
    const mixed = await owner.requestRowRemove(
      { collection: "orders", where: { id: { in: [ID(20), ID(22)] } } },
      created,
    );
    expect(mixed.outcome).toBe("confirmation-required");
    // Another collection's rows, or no chat at all (a terminal, or a restart), delete nothing at once.
    for (const rows of [new Map([["tags", new Set([ID(20)])]]), undefined])
      expect(
        (
          await owner.requestRowRemove(
            { collection: "orders", where: { id: { in: [ID(20)] } } },
            rows,
          )
        ).outcome,
      ).toBe("confirmation-required");
    expect(await idsOf("orders")).toEqual([ID(12), ID(16), ID(20), ID(21), ID(22)]);

    const own = await owner.requestRowRemove(
      { collection: "orders", where: { id: { in: [ID(20), ID(21)] } } },
      created,
    );
    expect(own).toMatchObject({
      outcome: "completed",
      diagnostics: [],
      preview: { dataLossWarning: "Deletes only rows this chat created." },
    });
    expect(own.operationId).toMatch(/^dbc1_/);
    expect(planOf(own).rows.map((row) => row.id)).toEqual([ID(20), ID(21)]);
    expect(await idsOf("orders")).toEqual([ID(12), ID(16), ID(22)]);
    expect(owner.status().operation?.outcome).toBe("confirmation-required");
  });
});
