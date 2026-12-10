/**
 * `data_update` on the database cleanup hold, on SQLite and PGlite: the hold owner with the runtime's
 * cleanup database (`projectCleanupDatabase`) over a real project database, a real hold file, and a
 * basis whose saved files and active manifest a case changes to stand for a save or a restart. The
 * cases run in order on one database per engine, each on the rows the one before left.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EntityStatement } from "@karst/nf-core";
import type { DatabaseCleanupRowUpdatePlanV1 } from "@karst/authoring-surface/final-authoring-surface";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DatabasePort } from "../../app-host/src/database-port.js";
import {
  projectRowsBinding,
  readProjectServiceRowsById,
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

const CUSTOMERS: EntityStatement = {
  ...entity("customers", {
    name: S,
    email: { ...S, optional: true, unique: true },
    notes: { ...S, optional: true },
  }),
  title: "name",
};
/** No title: a row's label is its first text field, `description`. */
const ORDERS = entity("orders", {
  customerId: { type: { kind: "reference", entity: "customers" } },
  description: S,
  status: { type: { kind: "enum", values: ["open", "paid"] }, default: "open" },
  total: { type: { kind: "number" }, optional: true },
  createdAt: { type: { kind: "date" }, optional: true },
  receipt: { type: { kind: "blob" }, optional: true },
});
const TAGS = entity("tags", { label: S });
/** `resolvedAt` holds when `status` became Resolved (`stampWhen`); `status` may be empty. */
const TICKETS: EntityStatement = {
  ...entity("tickets", {
    title: S,
    status: { type: { kind: "enum", values: ["Open", "Resolved"] }, optional: true },
    resolvedAt: {
      type: { kind: "date" },
      optional: true,
      stampWhen: { field: "status", value: "Resolved" },
    },
  }),
  title: "title",
};
const ENTITIES = [CUSTOMERS, ORDERS, TAGS, TICKETS];

const UNUSED = ID(1);
const PRIYA = ID(2);
const ELLIOT = ID(3);
const LONG = "x".repeat(2_000);
const TAG = (n: number) => ID(100 + n);
const WARNING = "Permanently overwrites these values. Undo and restore do not bring them back.";
const HASH = `sha256-${"d".repeat(64)}`;

type Engine = "SQLite" | "PGlite";

describe.each(["SQLite", "PGlite"] as const)("data_update's hold on %s", (engine: Engine) => {
  let database: TestDatabase;
  let port: DatabasePort;
  let root: string;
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
              ENTITIES,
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
  const rowsOf = async (table: string, columns: string) =>
    database.query(`select id,${columns} from public.${table} order by id`);
  const planOf = (result: { readonly preview: { readonly plan: unknown } | null }) =>
    result.preview!.plan as DatabaseCleanupRowUpdatePlanV1;
  const order = (id: string, values: Record<string, unknown>) =>
    write(database, ENTITIES, [
      {
        kind: "insert",
        entity: "orders",
        rowId: id,
        values: { customerId: ELLIOT, status: "open", ...values },
      },
    ]);
  const refusedWith = (message: string) => ({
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

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-row-update-"));
    store = createFsProjectDatabaseCleanupHoldStore(join(root, ".karst"));
    database = engine === "SQLite" ? await openSqlite() : await openPGlite();
    await database.exec(STORAGE_DDL);
    port = database.port();
    await createProject(database).step(ENTITIES);
    binding = projectRowsBinding(
      ENTITIES,
      new Map(ENTITIES.map((declared) => [declared.name, contentId(declared)])),
    );
    await database.query(
      `insert into karst.storage_object
        (hash,"sizeBytes","contentType","uploaderPrincipal",state,"createdAt")
        values ($1,1,'application/pdf','owner','pending','2026-01-01T00:00:00.000Z')`,
      [HASH],
    );
    await database.query(
      `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',1)`,
    );
    await write(database, ENTITIES, [
      { kind: "insert", entity: "customers", rowId: UNUSED, values: { name: "Unused" } },
      {
        kind: "insert",
        entity: "customers",
        rowId: PRIYA,
        values: { name: "Priya Natarajan", email: "priya@example.com", notes: LONG },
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
        values: { customerId: PRIYA, description: "Linen napkins", status: "paid", total: 12 },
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

  it("holds the change once with a label per row, changes nothing unconfirmed, then exactly the named fields on the pinned ids", async () => {
    const owner = ownerFor();
    const request = {
      collection: "orders",
      where: { status: { equals: "open" } },
      data: { status: "paid", createdAt: "2026-11-05" },
    };
    const held = await owner.requestRowUpdate(request);
    expect(held, JSON.stringify(held)).toMatchObject({
      revision: 1,
      outcome: "confirmation-required",
      diagnostics: [],
      preview: { dataLossWarning: WARNING, blockingRevisions: [] },
    });
    const plan = planOf(held);
    expect(plan).toMatchObject({
      scope: "row-update",
      collection: "orders",
      entity: "orders",
      columns: [],
      // Held once, the date as the stored value reads.
      after: { status: "paid", createdAt: "2026-11-05T00:00:00.000Z" },
      labels: { fields: { status: "Status", createdAt: "Created at" }, references: {} },
    });
    expect(plan.rows).toEqual([
      {
        id: ID(11),
        label: "Stoneware dinner set",
        before: { status: "open", createdAt: "2026-11-04T00:00:00.000Z" },
        stamped: {},
        cut: [],
      },
      {
        id: ID(13),
        label: "Teapot",
        before: { status: "open", createdAt: null },
        stamped: {},
        cut: [],
      },
    ]);
    // The request alone changes nothing, and a repeat returns the same hold.
    const unchanged = await rowsOf("orders", "status,description");
    expect(await owner.requestRowUpdate(request)).toEqual(held);

    // A row added since matches `where`, and stays as it is.
    await order(ID(14), { description: "Saucer" });
    const everyField = `"customerId",description,status,total,"createdAt"`;
    const allBefore = await rowsOf("orders", everyField);
    expect(await rowsOf("orders", "status,description")).toEqual([
      ...unchanged,
      { id: ID(14), status: "open", description: "Saucer" },
    ]);
    expect(await owner.confirm(held.operationId!)).toMatchObject({
      outcome: "completed",
      operationId: held.operationId,
    });
    expect(await rowsOf("orders", "status,description")).toEqual([
      { id: ID(11), status: "paid", description: "Stoneware dinner set" },
      { id: ID(12), status: "paid", description: "Linen napkins" },
      { id: ID(13), status: "paid", description: "Teapot" },
      { id: ID(14), status: "open", description: "Saucer" },
    ]);
    // Only the named fields of the pinned rows changed; no other field or row did.
    const allAfter = await rowsOf("orders", everyField);
    expect(allAfter).toHaveLength(allBefore.length);
    for (const [index, row] of allBefore.entries()) {
      const { status, createdAt, ...others } = allAfter[index]!;
      const { status: oldStatus, createdAt: oldCreatedAt, ...oldOthers } = row;
      expect(others).toEqual(oldOthers);
      if (row.id === ID(11) || row.id === ID(13)) expect(status).toBe("paid");
      else expect({ status, createdAt }).toEqual({ status: oldStatus, createdAt: oldCreatedAt });
    }
    const dates = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(11), ID(13)] } },
      data: { createdAt: "2026-11-05T00:00:00Z" },
    });
    expect(dates, "the confirmed dates are stored").toMatchObject(
      refusedWith("already holds these values"),
    );

    // A repeat selects again: only the row that does not hold `data` yet is pinned.
    const again = await owner.requestRowUpdate(request);
    expect(again.operationId).not.toBe(held.operationId);
    expect(planOf(again).rows.map((row) => row.id)).toEqual([ID(14)]);
    const some = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(12), ID(14)] } },
      data: { status: "paid" },
    });
    expect(planOf(some).rows).toEqual([
      { id: ID(14), label: "Saucer", before: { status: "open" }, stamped: {}, cut: [] },
    ]);
  });

  it("goes stale, changing nothing, when a pinned row changed only in an unnamed date, after a save, and after a restart", async () => {
    const owner = ownerFor();
    const request = {
      collection: "orders",
      where: { id: { in: [ID(14)] } },
      data: { description: "Blue saucer" },
    };
    const at = (iso: string) =>
      write(database, ENTITIES, [
        { kind: "update", entity: "orders", rowId: ID(14), values: { createdAt: new Date(iso) } },
      ]);
    await at("2026-11-05T00:00:00.000Z");
    const dated = await owner.requestRowUpdate(request);
    await at("2026-11-05T00:00:00.001Z");
    expect(await owner.confirm(dated.operationId!)).toMatchObject({
      outcome: "stale",
      diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED", repair: { params: { reason: "stale" } } }],
    });

    // Changed after the confirmation is recorded as waiting: only the transaction's compare sees it.
    const locked = await owner.requestRowUpdate(request);
    afterReplace = async (hold) => {
      if (hold.result.outcome === "waiting") await at("2026-11-05T00:00:00.002Z");
    };
    try {
      expect(await owner.confirm(locked.operationId!)).toMatchObject({
        outcome: "stale",
        diagnostics: [{ message: expect.stringContaining("nothing was changed") }],
      });
    } finally {
      afterReplace = undefined;
    }

    const beforeSave = await owner.requestRowUpdate(request);
    workspace = "workspace-2";
    expect(await owner.confirm(beforeSave.operationId!)).toMatchObject({ outcome: "stale" });

    const beforeRestart = await owner.requestRowUpdate(request);
    manifest = "manifest-2";
    const restarted = ownerFor();
    await restarted.recover();
    expect(await restarted.confirm(beforeRestart.operationId!)).toMatchObject({
      outcome: "stale",
    });
    expect(await rowsOf("orders", "description")).toContainEqual({
      id: ID(14),
      description: "Saucer",
    });
  });

  it("clears an optional field with null and keeps a blob it leaves out", async () => {
    await order(ID(15), {
      description: "Receipted",
      createdAt: new Date("2026-11-03T00:00:00.000Z"),
      receipt: { ref: HASH, name: "receipt.pdf" },
    });
    const refs = await database.query(`select hash from karst.storage_ref`);
    expect(refs).toEqual([{ hash: HASH }]);
    const owner = ownerFor();
    const held = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(15)] } },
      data: { createdAt: null, total: 20 },
    });
    expect(planOf(held)).toMatchObject({
      after: { createdAt: null, total: 20 },
      rows: [
        {
          id: ID(15),
          label: "Receipted",
          before: { createdAt: "2026-11-03T00:00:00.000Z", total: null },
        },
      ],
    });
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
    const [row] = await database.query(`select "createdAt",total from public.orders where id=$1`, [
      ID(15),
    ]);
    expect(row).toEqual({ createdAt: null, total: 20 });
    // The blob is not in `after`, so its reference and object stay.
    expect(await database.query(`select hash from karst.storage_ref`)).toEqual(refs);
    expect(
      await database.query(`select state from karst.storage_object where hash=$1`, [HASH]),
    ).not.toEqual([{ state: "orphaned" }]);
  });

  it("refuses with no hold replaced: id, a blob field, $inc, a wrong type or enum, null on a required field, an unknown field, an oversized preview, an oversized value, empty data and 51 rows", async () => {
    const owner = ownerFor();
    const held = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(14)] } },
      data: { status: "paid" },
    });
    expect(held.outcome).toBe("confirmation-required");
    const orders = { collection: "orders", where: { id: { in: [ID(14)] } } };
    const refusals: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ ...orders, data: { id: ID(99) } }, "KST_COLLECTION_OPERATION_INVALID"],
      [{ ...orders, data: { receipt: null } }, "receipt is a blob field of orders"],
      [
        { ...orders, data: { total: { $inc: 1 } } },
        "KST_PROJECT_CHANGE_INVALID: $inc is not taken",
      ],
      [
        { ...orders, data: { total: "ten" } },
        'KST_FIELD_TYPE_MISMATCH: field "total" expects a finite number',
      ],
      [{ ...orders, data: { status: "lost" } }, "KST_ENUM_VALUE_INVALID"],
      [{ ...orders, data: { description: null } }, 'KST_FIELD_TYPE_MISMATCH: field "description"'],
      [{ ...orders, data: { status: null } }, "KST_ENUM_VALUE_INVALID"],
      [{ ...orders, data: { colour: "red" } }, "KST_COLLECTION_OPERATION_INVALID"],
      [{ ...orders, data: { createdAt: "2026-02-31" } }, "KST_FIELD_TYPE_MISMATCH"],
      [
        {
          collection: "tags",
          where: { id: { in: Array.from({ length: 30 }, (_, n) => TAG(n)) } },
          data: { label: "short" },
        },
        "bytes; the limit is 24000: narrow `where`",
      ],
      [
        {
          collection: "tags",
          where: { id: { in: [TAG(40)] } },
          data: { label: "z".repeat(30_000) },
        },
        "The new values are too large to show for confirmation",
      ],
      [{ ...orders, data: {} }, "`data` names no field of orders: nothing is held"],
      [
        { collection: "tags", where: {}, data: { label: "same" } },
        "`where` matches 51 rows in tags; the limit is 50",
      ],
    ];
    for (const [request, message] of refusals) {
      expect(await owner.requestRowUpdate(request as never), JSON.stringify(request)).toEqual(
        refusedWith(message),
      );
      expect(owner.status().operation).toEqual(held);
    }
    expect((await store.read())?.result).toEqual(held);
    // A where that matches no row completes with nothing changed and leaves the held request.
    expect(
      await owner.requestRowUpdate({
        collection: "orders",
        where: { description: { equals: "nothing" } },
        data: { status: "paid" },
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
            'No row of orders matched where {"description":{"equals":"nothing"}}; nothing was changed. Check the where values with data_find.',
          params: { tool: "data_update", collection: "orders" },
        },
      ],
    });
    expect(owner.status().operation).toEqual(held);
    expect((await store.read())?.result).toEqual(held);

    // An unanswered hold blocks no later request: a removal replaces it, and its id then refuses.
    const removal = await owner.requestRowRemove(orders);
    expect(removal.outcome).toBe("confirmation-required");
    expect(await owner.confirm(held.operationId!)).toMatchObject({
      outcome: "refused",
      preview: null,
    });
    expect(await rowsOf("orders", "status")).toContainEqual({ id: ID(14), status: "open" });
  });

  it("is not-eligible, changing no row, when a unique value collides or a reference is missing at confirm", async () => {
    const owner = ownerFor();
    // Both emails are empty, so the fill runs at once and answers the collision itself.
    const shared = await owner.requestRowUpdate({
      collection: "customers",
      where: { id: { in: [UNUSED, ELLIOT] } },
      data: { email: "same@example.com" },
    });
    expect(planOf(shared).rows.map((row) => row.label)).toEqual(["Unused", "Elliot"]);
    expect(shared).toMatchObject({
      outcome: "not-eligible",
      diagnostics: [
        {
          code: "KST_DATA_CHANGE_REFUSED",
          message: expect.stringContaining("KST_UNIQUE_FIELD_CONFLICT"),
          repair: { params: { reason: "not-eligible" } },
        },
      ],
    });
    expect(await rowsOf("customers", "email")).toEqual([
      { id: UNUSED, email: null },
      { id: PRIYA, email: "priya@example.com" },
      { id: ELLIOT, email: null },
    ]);

    // Overwriting a stored email holds; the collision is found when the person confirms.
    expect(
      await owner.requestRowUpdate({
        collection: "customers",
        where: { id: { in: [UNUSED] } },
        data: { email: "unused@example.com" },
      }),
    ).toMatchObject({ outcome: "completed" });
    const taken = await owner.requestRowUpdate({
      collection: "customers",
      where: { id: { in: [PRIYA] } },
      data: { email: "unused@example.com" },
    });
    expect(taken.outcome).toBe("confirmation-required");
    expect(await owner.confirm(taken.operationId!)).toMatchObject({
      outcome: "not-eligible",
      diagnostics: [{ message: expect.stringContaining("KST_UNIQUE_FIELD_CONFLICT") }],
    });
    expect(await rowsOf("customers", "email")).toEqual([
      { id: UNUSED, email: "unused@example.com" },
      { id: PRIYA, email: "priya@example.com" },
      { id: ELLIOT, email: null },
    ]);

    const ghost = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(12), ID(13)] } },
      data: { customerId: ID(99) },
    });
    // The card reads a field by its label and a referenced row by its title; a missing row has none.
    expect(planOf(ghost).labels).toEqual({
      fields: { customerId: "Customer" },
      references: { customerId: { [PRIYA]: "Priya Natarajan", [ELLIOT]: "Elliot" } },
    });
    expect(await owner.confirm(ghost.operationId!)).toMatchObject({
      outcome: "not-eligible",
      diagnostics: [{ message: expect.stringContaining("KST_REFERENCE_CONSTRAINT_VIOLATED") }],
    });
    expect(
      (await rowsOf("orders", `"customerId"`)).filter((row) =>
        [ID(12), ID(13)].includes(row.id as string),
      ),
    ).toEqual([
      { id: ID(12), customerId: PRIYA },
      { id: ID(13), customerId: ELLIOT },
    ]);
  });

  it("names a cut before while after stays whole, and settles a committed write whose reply was lost as completed", async () => {
    const owner = ownerFor();
    const short = "s".repeat(1_500);
    const held = await owner.requestRowUpdate({
      collection: "customers",
      where: { name: { equals: "Priya Natarajan" } },
      data: { notes: short },
    });
    const plan = planOf(held);
    expect(plan.after).toEqual({ notes: short });
    expect(plan.rows).toEqual([
      {
        id: PRIYA,
        label: "Priya Natarajan",
        before: { notes: "x".repeat(1_024) },
        stamped: {},
        cut: [{ field: "notes", bytes: 2_000 }],
      },
    ]);
    wrap = (inner) => ({
      ...inner,
      cleanup: async (expected) => {
        await inner.cleanup(expected);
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
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await rowsOf("customers", "notes")).toContainEqual({ id: PRIYA, notes: short });
  });

  it("settles a committed write that clears an optional field with null as completed", async () => {
    await order(ID(16), {
      description: "Dated",
      total: 5,
      createdAt: new Date("2026-11-02T00:00:00.000Z"),
    });
    const owner = ownerFor();
    const held = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(16)] } },
      data: { createdAt: null },
    });
    expect(held.outcome).toBe("confirmation-required");
    wrap = (inner) => ({
      ...inner,
      cleanup: async (expected) => {
        await inner.cleanup(expected);
        throw new Error("lost reply");
      },
    });
    try {
      expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "unknown" });
    } finally {
      wrap = (inner) => inner;
    }
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await rowsOf("orders", `total,"createdAt"`)).toContainEqual({
      id: ID(16),
      total: 5,
      createdAt: null,
    });
  });

  it("fills empty values at once with no hold, holds a change to a stored value, and goes stale when a value is set before the fill writes", async () => {
    await order(ID(17), { description: "Bowl" });
    await order(ID(18), { description: "Cup" });
    const owner = ownerFor();
    const held = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(17)] } },
      data: { description: "Blue bowl" },
    });
    expect(held.outcome).toBe("confirmation-required");

    // Both totals are empty: the fill runs at once and leaves the unanswered hold in place.
    const filled = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(17), ID(18)] } },
      data: { total: 7 },
    });
    expect(filled).toMatchObject({
      outcome: "completed",
      diagnostics: [],
      preview: { dataLossWarning: "Fills empty values only; no stored value is overwritten." },
    });
    expect(filled.operationId).toMatch(/^dbc1_/);
    expect(owner.status().operation?.operationId).toBe(held.operationId);
    expect(await rowsOf("orders", "total")).toEqual(
      expect.arrayContaining([
        { id: ID(17), total: 7 },
        { id: ID(18), total: 7 },
      ]),
    );

    // A field that already holds its value does not count as a change: the empty date fills.
    expect(
      await owner.requestRowUpdate({
        collection: "orders",
        where: { id: { in: [ID(17)] } },
        data: { total: 7, createdAt: "2026-11-06" },
      }),
    ).toMatchObject({ outcome: "completed" });

    // A stored value that would change holds as before.
    const overwrite = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(17), ID(18)] } },
      data: { total: 9 },
    });
    expect(overwrite.outcome).toBe("confirmation-required");
    expect(await rowsOf("orders", "total")).toContainEqual({ id: ID(18), total: 7 });

    // A value set between the read and the write: the locked compare refuses, nothing is overwritten.
    await order(ID(19), { description: "Plate" });
    wrap = (inner) => ({
      ...inner,
      cleanup: async (expected) => {
        await write(database, ENTITIES, [
          { kind: "update", entity: "orders", rowId: ID(19), values: { total: 3 } },
        ]);
        return inner.cleanup(expected);
      },
    });
    try {
      expect(
        await owner.requestRowUpdate({
          collection: "orders",
          where: { id: { in: [ID(19)] } },
          data: { total: 8 },
        }),
      ).toMatchObject({ outcome: "stale", diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED" }] });
    } finally {
      wrap = (inner) => inner;
    }
    expect(await rowsOf("orders", "total")).toContainEqual({ id: ID(19), total: 3 });

    // A fill whose reply was lost holds nothing to confirm: unknown, naming no operation.
    const before = owner.status().operation?.operationId;
    wrap = (inner) => ({
      ...inner,
      cleanup: async () => {
        throw new Error("lost reply");
      },
    });
    try {
      expect(
        await owner.requestRowUpdate({
          collection: "orders",
          where: { id: { in: [ID(18)] } },
          data: { createdAt: "2026-11-07" },
        }),
      ).toMatchObject({
        outcome: "unknown",
        operationId: null,
        preview: null,
        diagnostics: [{ code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN" }],
      });
    } finally {
      wrap = (inner) => inner;
    }
    expect(owner.status().operation?.operationId).toBe(before);
  });

  // BUGS #6457: a change of `status` moves the stampWhen date `resolvedAt`, which `after` does not
  // name. The hold lists it per row (`stamped`) as the write stores it, and the result digest
  // includes it, so a write whose reply was lost settles as completed.
  it("lists each stampWhen date a change moves, writes it as listed, and holds a change that empties one", async () => {
    const TICKET = (n: number) => ID(200 + n);
    const OLD = "2026-10-01T00:00:00.000Z";
    const tickets: [string, string | null, string | null][] = [
      ["Printer jam", "Open", null],
      ["Login loop", "Resolved", OLD],
      ["Untriaged", null, OLD],
    ];
    await write(
      database,
      ENTITIES,
      tickets.map(([title, status, resolvedAt], index) => ({
        kind: "insert" as const,
        entity: "tickets",
        rowId: TICKET(index + 1),
        values: { title, status, resolvedAt: resolvedAt === null ? null : new Date(resolvedAt) },
      })),
    );
    const stored = async (n: number) =>
      (await readProjectServiceRowsById(port, binding, "tickets", [TICKET(n)]))[0]!;
    const owner = ownerFor();
    const started = Date.now();
    const held = await owner.requestRowUpdate({
      collection: "tickets",
      where: { id: { in: [TICKET(1), TICKET(2)] } },
      data: { status: "Resolved", title: "Checked" },
    });
    expect(held.outcome).toBe("confirmation-required");
    const plan = planOf(held);
    expect(plan.after).toEqual({ status: "Resolved", title: "Checked" });
    // The open ticket's date is stamped; the resolved one keeps its own, so nothing moves it.
    expect(plan.rows).toEqual([
      {
        id: TICKET(1),
        label: "Printer jam",
        before: { status: "Open", title: "Printer jam", resolvedAt: null },
        stamped: { resolvedAt: expect.any(String) },
        cut: [],
      },
      {
        id: TICKET(2),
        label: "Login loop",
        before: { status: "Resolved", title: "Login loop" },
        stamped: {},
        cut: [],
      },
    ]);
    // A repeat, at a later time, returns the same hold with its first time.
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(
      await owner.requestRowUpdate({
        collection: "tickets",
        where: { id: { in: [TICKET(1), TICKET(2)] } },
        data: { status: "Resolved", title: "Checked" },
      }),
    ).toEqual(held);
    const stamp = plan.rows[0]!.stamped.resolvedAt as string;
    expect(Date.parse(stamp)).toBeGreaterThanOrEqual(started - 1);
    expect(Date.parse(stamp)).toBeLessThanOrEqual(Date.now());
    expect(plan.labels.fields).toMatchObject({ resolvedAt: "Resolved at" });
    wrap = (inner) => ({
      ...inner,
      cleanup: async (expected) => {
        await inner.cleanup(expected);
        throw new Error("lost reply");
      },
    });
    try {
      expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "unknown" });
    } finally {
      wrap = (inner) => inner;
    }
    expect(await owner.confirm(held.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await stored(1)).toMatchObject({ status: "Resolved", resolvedAt: stamp });
    expect(await stored(2)).toMatchObject({ status: "Resolved", resolvedAt: OLD });

    // Setting an empty status to Open empties a stored date: not a fill, so it holds first.
    const emptied = await owner.requestRowUpdate({
      collection: "tickets",
      where: { id: { in: [TICKET(3)] } },
      data: { status: "Open" },
    });
    expect(emptied.outcome).toBe("confirmation-required");
    expect(planOf(emptied).rows).toEqual([
      {
        id: TICKET(3),
        label: "Untriaged",
        before: { status: null, resolvedAt: OLD },
        stamped: { resolvedAt: null },
        cut: [],
      },
    ]);
    expect(await stored(3)).toMatchObject({ resolvedAt: OLD });
    expect(await owner.confirm(emptied.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await stored(3)).toMatchObject({ status: "Open", resolvedAt: null });
  });

  it("changes at once, with no hold, rows the calling chat created; holds a selection with any other row", async () => {
    await order(ID(30), { description: "Spoke", total: 20 });
    await order(ID(31), { description: "Rim", total: 4 });
    const owner = ownerFor();
    // The chat created ID(30) only; ID(31) is the person's or the app's.
    const created = new Map([["orders", new Set([ID(30)])]]);
    const waiting = await owner.requestRowUpdate({
      collection: "orders",
      where: { id: { in: [ID(31)] } },
      data: { description: "Front rim" },
    });
    expect(waiting.outcome).toBe("confirmation-required");

    const mixed = await owner.requestRowUpdate(
      { collection: "orders", where: { id: { in: [ID(30), ID(31)] } }, data: { total: 19 } },
      created,
    );
    expect(mixed.outcome).toBe("confirmation-required");
    expect(planOf(mixed).rows.map((row) => row.id)).toEqual([ID(30), ID(31)]);
    // Another collection's rows, or no chat at all (a terminal, or a restart), change nothing at once.
    for (const rows of [new Map([["tags", new Set([ID(30)])]]), undefined])
      expect(
        (
          await owner.requestRowUpdate(
            { collection: "orders", where: { id: { in: [ID(30)] } }, data: { total: 19 } },
            rows,
          )
        ).outcome,
      ).toBe("confirmation-required");
    expect(await rowsOf("orders", "total")).toEqual(
      expect.arrayContaining([
        { id: ID(30), total: 20 },
        { id: ID(31), total: 4 },
      ]),
    );

    const own = await owner.requestRowUpdate(
      { collection: "orders", where: { id: { in: [ID(30)] } }, data: { total: 19 } },
      created,
    );
    expect(own).toMatchObject({
      outcome: "completed",
      diagnostics: [],
      preview: { dataLossWarning: "Changes only rows this chat created." },
    });
    expect(own.operationId).toMatch(/^dbc1_/);
    expect(await rowsOf("orders", "total")).toEqual(
      expect.arrayContaining([
        { id: ID(30), total: 19 },
        { id: ID(31), total: 4 },
      ]),
    );
    // The hold the write did not touch is still the held one.
    expect(owner.status().operation?.outcome).toBe("confirmation-required");

    // A value set between the read and the write: the locked compare refuses, nothing is overwritten.
    wrap = (inner) => ({
      ...inner,
      cleanup: async (expected) => {
        await write(database, ENTITIES, [
          { kind: "update", entity: "orders", rowId: ID(30), values: { total: 3 } },
        ]);
        return inner.cleanup(expected);
      },
    });
    try {
      expect(
        await owner.requestRowUpdate(
          { collection: "orders", where: { id: { in: [ID(30)] } }, data: { total: 18 } },
          created,
        ),
      ).toMatchObject({ outcome: "stale", diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED" }] });
    } finally {
      wrap = (inner) => inner;
    }
    expect(await rowsOf("orders", "total")).toContainEqual({ id: ID(30), total: 3 });
  });
});
