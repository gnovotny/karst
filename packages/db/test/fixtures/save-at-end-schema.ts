import type { EntityStatement } from "@karst/nf-core";

import { sqliteTablesOf } from "../../src/collection-dialect-sqlite";
import { runInstalledCollectionOperation } from "../../src/collection-runtime";
import { standaloneSchemaProjection } from "../../src/shape/standalone-files";
import { generateStandaloneSqliteCollectionMigration } from "../../src/shape/standalone-migration";
import { runInRequestScope } from "../../src/standalone-scope";
import type { StandaloneCollectionSchema } from "../../src/standalone-schema";

/**
 * Users with a unique `team` and a number of `seats`, and tasks that reference a user: the
 * Cloudflare bindings' tests.
 */
const statements: EntityStatement[] = [
  {
    stmt: "entity",
    name: "users",
    fields: {
      name: { type: { kind: "string" } },
      team: { type: { kind: "string" }, optional: true, unique: true },
      seats: { type: { kind: "number" }, optional: true },
    },
  },
  {
    stmt: "entity",
    name: "tasks",
    fields: {
      title: { type: { kind: "string" } },
      ownerId: { type: { kind: "reference", entity: "users" }, optional: true },
    },
    relations: {
      owner: {
        kind: "relationship",
        target: "users",
        sourceField: "ownerId",
        targetField: "id",
        required: false,
        unique: false,
      },
    },
  },
];
const projection = standaloneSchemaProjection(statements);
type Facts = { collections: Record<string, { fields: Record<string, { kind: string }> }> };
/** The field kinds the export's schema module gives the runtime (`runtimeSchema`). */
const RUNTIME_KIND: Record<string, string> = { id: "uuid", "relationship-id": "reference" };
const facts = projection.collectionFacts as unknown as Facts;

export const input: StandaloneCollectionSchema = {
  entities: Object.values(projection.validators),
  tables: sqliteTablesOf(projection),
  collectionSchema: {
    ...facts,
    collections: Object.fromEntries(
      Object.entries(facts.collections).map(([key, collection]) => [
        key,
        {
          ...collection,
          fields: Object.fromEntries(
            Object.entries(collection.fields).map(([name, field]) => [
              name,
              { ...field, kind: RUNTIME_KIND[field.kind] ?? field.kind },
            ]),
          ),
        },
      ]),
    ),
  } as unknown as StandaloneCollectionSchema["collectionSchema"],
};

/** The export's bundled migrations: each folder's `migration.sql` by folder name. */
export async function bundledMigrations(): Promise<Record<string, string>> {
  const files = await generateStandaloneSqliteCollectionMigration(projection);
  return Object.fromEntries(
    [...files]
      .filter(([path]) => path.endsWith("/migration.sql"))
      .map(([path, text]) => [path.split("/").at(-2)!, text]),
  );
}

type Row = Record<string, unknown>;
export const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<Row>(method, options);
export const create = (name: string, team?: string) =>
  run("create", { collection: "users", data: { name, ...(team ? { team } : {}) } });
/** Runs `handler` as an HTTP route whose writes are saved together at its end. */
export const whole = <T>(handler: () => T | Promise<T>) =>
  runInRequestScope(
    { kind: "http", method: "POST", path: "/api/users", file: "src/routes/api/users.ts", export: "POST" },
    handler,
    undefined,
    "transaction",
  );

/**
 * CreateLinkedRecordAction's server function with `totalField` (`templates/create-linked.tsx`),
 * on a user's `seats` and the tasks linked through `ownerId`: count, take the row's lock, count
 * again, create. False when the user is full. `beforeSave` runs as the handler returns, before
 * the request's writes are saved.
 */
export function book(userId: string, beforeSave?: () => Promise<void>): Promise<boolean> {
  const counted = async () =>
    (await run("findById", {
      collection: "users",
      id: userId,
      select: { seats: true },
      rollups: { taken: { from: "tasks", on: "ownerId", count: "all" } },
    })) as (Row & { readonly _rollups: { readonly taken: number } }) | null;
  const handler = async () => {
    const before = await counted();
    if (before === null) return false;
    const capacity = before.seats;
    if (typeof capacity === "number") {
      if (before._rollups.taken >= capacity) return false;
      await run("update", {
        collection: "users",
        id: userId,
        where: { seats: { equals: capacity } },
        data: { seats: { $inc: 0 } },
      });
      const after = await counted();
      if (after === null || after._rollups.taken >= capacity) return false;
    }
    await run("create", { collection: "tasks", data: { title: "booking", ownerId: userId } });
    return true;
  };
  return whole(async () => {
    try {
      return await handler();
    } finally {
      await beforeSave?.();
    }
  });
}

/** A wait that returns once `parties` callers are in it. */
export function barrier(parties: number): () => Promise<void> {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((done) => (release = done));
  return async () => {
    arrived += 1;
    if (arrived === parties) release();
    await all;
  };
}
