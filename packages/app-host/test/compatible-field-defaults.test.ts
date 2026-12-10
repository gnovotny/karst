import { openFreshPGlite } from "./fixtures/fresh-pglite.js";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape, type ActivationInput } from "@karst/db/shape";
import { emitShapeTransition } from "@karst/db/shape/generation";
import { describe, expect, test } from "vitest";
import { createPGliteDatabasePort, type DatabasePort } from "../src/database-port.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { runProductionProjectShapeLifecycle } from "../src/shape-activation.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import { openSqlite } from "./fixtures/shape-undo-project.js";

const ROW = "00000000-0000-8000-8000-000000000001";
const before: EntityStatement = {
  stmt: "entity",
  name: "Order",
  fields: {
    title: { type: { kind: "string" } },
    memo: { type: { kind: "string" }, optional: true, default: "old" },
  },
};
const after: EntityStatement = {
  ...before,
  fields: {
    ...before.fields,
    memo: { type: { kind: "string" }, optional: true, default: "new" },
    lines: { type: { kind: "json" }, optional: true, default: [] },
    status: { type: { kind: "string" }, default: "draft" },
    created: { type: { kind: "date" }, default: 1_700_000_000_000 },
  },
};

function activation(seq: number, ordinal = seq - 1, prior?: ActivationInput): ActivationInput {
  const hex = seq.toString(16).padStart(32, "0");
  return {
    tenantId: "defaults",
    moduleId: `defaults-${seq}`,
    acceptedSelector: {
      head: {
        sessionId: "defaults",
        walEpoch: "epoch",
        seq,
        projectId: "npr2_b3:00000000000000000000000000000001",
      },
      acceptedRevisionId: `apr2_b3:${hex}`,
      acceptedRecordId: `aprr3_b3:${hex}`,
    },
    ...(prior === undefined
      ? {}
      : {
          expectedPriorActivation: {
            moduleId: prior.moduleId,
            acceptedSelector: prior.acceptedSelector,
          },
        }),
    shapes: [{ entity: "Order", ordinal, contentId: `order-${ordinal}` }],
  };
}

interface TestDatabase {
  query(sql: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  port(): DatabasePort;
  close(): Promise<void>;
}
async function openDatabase(kind: "PostgreSQL" | "PGlite" | "SQLite"): Promise<TestDatabase> {
  if (kind === "PostgreSQL") return openPostgresTestDatabase();
  if (kind === "SQLite") {
    const database = await openSqlite();
    return {
      query: async (sql, params) => ({ rows: [...(await database.query(sql, params))] }),
      port: () => database.port(),
      close: () => database.close(),
    };
  }
  const database = await openFreshPGlite();
  return {
    query: (sql, params) => database.query(sql, params === undefined ? undefined : [...params]),
    port: () =>
      createPGliteDatabasePort({
        query: (sql, params, options) => database.query(sql, params, options),
        transaction: (callback) =>
          database.transaction((tx) =>
            callback({ query: (sql, params, options) => tx.query(sql, params, options) }),
          ),
      }),
    close: () => database.close(),
  };
}

async function initialRow(database: TestDatabase, port: DatabasePort): Promise<void> {
  await createShapeDatabaseTransactionBinding(port, projectShape([before])).bootstrap();
  await database.query(`insert into public."order" (id,title,memo) values ($1,'kept',null)`, [ROW]);
}

describe.each(["PostgreSQL", "PGlite", "SQLite"] as const)(
  "%s compatible field defaults",
  (kind) => {
    const sqlite = kind === "SQLite";
    const engine = sqlite ? "sqlite" : "postgres";
    // SQLite stores a date as milliseconds and JSON as canonical text.
    const stored = {
      empty: sqlite ? "[]" : [],
      created: sqlite ? 1_700_000_000_000 : new Date(1_700_000_000_000),
    };
    test("populates genuinely new fields, preserving existing NULLs, later edits and default changes", async () => {
      const database = await openDatabase(kind);
      try {
        const port = database.port();
        await initialRow(database, port);
        const target = projectShape([after]);
        const generated = await emitShapeTransition([before], [], [], target, [], [], engine);
        const binding = createShapeDatabaseTransactionBinding(port, target);
        const first = activation(1);
        await binding.activate(first, { kind: "compatible", packet: generated.packet });
        expect(
          (await database.query(`select title,memo,lines,status,created from public."order"`)).rows,
        ).toEqual([
          {
            title: "kept",
            memo: null,
            lines: stored.empty,
            status: "draft",
            created: stored.created,
          },
        ]);
        expect(
          (
            await database.query(
              sqlite
                ? `select dflt_value as column_default from pragma_table_xinfo('order') where name in ('lines','status','created')`
                : `select column_default from information_schema.columns where table_schema='public' and table_name='order' and column_name in ('lines','status','created')`,
            )
          ).rows,
        ).toEqual([{ column_default: null }, { column_default: null }, { column_default: null }]);
        await database.query(`update public."order" set lines=null,status='edited'`);
        await binding.activate(first, { kind: "compatible", packet: generated.packet });
        const changedDefault: EntityStatement = {
          ...after,
          fields: {
            ...after.fields,
            lines: { ...after.fields.lines!, default: ["changed"] },
          },
        };
        const changedTarget = projectShape([changedDefault]);
        const changed = await emitShapeTransition([after], [], [], changedTarget, [], [], engine);
        await createShapeDatabaseTransactionBinding(port, changedTarget).activate(
          activation(2, 1, first),
          { kind: "compatible", packet: changed.packet },
        );
        expect(
          (await database.query(`select title,memo,lines,status from public."order"`)).rows,
        ).toEqual([{ title: "kept", memo: null, lines: null, status: "edited" }]);
      } finally {
        await database.close();
      }
    }, 30_000);

    test("rolls default population and its new columns back with a failed activation", async () => {
      const database = await openDatabase(kind);
      try {
        const port = database.port();
        await initialRow(database, port);
        const target = projectShape([after]);
        const generated = await emitShapeTransition([before], [], [], target, [], [], engine);
        const broken = createShapeDatabaseTransactionBinding(port, target, undefined, () => {
          throw new Error("injected activation failure");
        });
        await expect(
          broken.activate(activation(1), { kind: "compatible", packet: generated.packet }),
        ).rejects.toThrow("injected activation failure");
        expect((await database.query(`select title,memo from public."order"`)).rows).toEqual([
          { title: "kept", memo: null },
        ]);
        expect(
          (
            await database.query(
              sqlite
                ? `select name from pragma_table_xinfo('order') where name = 'lines'`
                : `select column_name from information_schema.columns where table_schema='public' and table_name='order' and column_name='lines'`,
            )
          ).rows,
        ).toEqual([]);
        expect((await database.query(`select * from karst.version_activations`)).rows).toEqual([]);
        await createShapeDatabaseTransactionBinding(port, target).activate(activation(1), {
          kind: "compatible",
          packet: generated.packet,
        });
        expect((await database.query(`select lines,status from public."order"`)).rows).toEqual([
          { lines: stored.empty, status: "draft" },
        ]);
      } finally {
        await database.close();
      }
    }, 30_000);

    test("reintroducing a retained defaulted column preserves values and fills only required NULLs", async () => {
      const database = await openDatabase(kind);
      try {
        const port = database.port();
        const first = activation(1);
        const second = activation(2, 1, first);
        const third = activation(3, 0, second);
        const run = (entity: EntityStatement, input: ActivationInput) =>
          runProductionProjectShapeLifecycle({
            port,
            projection: projectShape([entity]),
            tenantId: input.tenantId,
            activeVersion: input.moduleId,
            activationInput: input,
            readVersionEntities: async (version) =>
              version === second.moduleId ? [before] : [after],
          });
        await run(after, first);
        await database.query(
          `insert into public."order" (id,title,memo,lines,status,created) values ($1,'kept',null,null,'edited',null)`,
          [ROW],
        );
        await expect(run(before, second)).resolves.toMatchObject({
          transaction: { kind: sqlite ? "sqlite-seq" : "pg-lsn" },
        });
        await run(after, third);
        // `lines` is optional, so its NULL stays; `created` is required with a default.
        expect(
          (await database.query(`select title,lines,status,created from public."order"`)).rows,
        ).toEqual([{ title: "kept", lines: null, status: "edited", created: stored.created }]);
      } finally {
        await database.close();
      }
    }, 30_000);
  },
);
