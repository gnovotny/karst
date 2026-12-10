/**
 * A preview view prints each default as activation stores it: on every engine, a table holding one
 * row gains a field per kind and edge default, and the stored cell after the real save equals the
 * view's expression over the saved table, by type and value and in the JSON form reads render.
 */
import type { EntityStatement, FieldSpec, JsonValue } from "@karst/nf-core";
import { sqliteTablesOf } from "@karst/db/collection-dialect-sqlite";
import { deriveShapeTransition, previewViews, projectShape } from "@karst/db/shape";
import { describe, expect, it } from "vitest";

import {
  createProject,
  entity,
  ID,
  openVehicle,
  S,
  write,
  type Vehicle,
} from "./fixtures/shape-undo-project.js";

const HOME = ID(7);
const ROW = ID(1);
const of = (
  kind: "string" | "number" | "boolean" | "date" | "json",
  value: JsonValue,
): FieldSpec => ({
  type: { kind },
  optional: true,
  default: value,
});

/** One new field per kind and edge default. */
const DEFAULTED: Readonly<Record<string, FieldSpec>> = {
  textPlain: of("string", "plain"),
  textQuoted: of("string", `it's "q" \\ \u{1D11E}`),
  textEmpty: of("string", ""),
  textRequired: { type: { kind: "string" }, default: "required" },
  enumValue: {
    type: { kind: "enum", values: ["normal", "high"] },
    optional: true,
    default: "high",
  },
  numberOne: of("number", 1),
  numberNegative: of("number", -1.5),
  numberNegativeZero: of("number", -0),
  numberTwoPow53: of("number", 2 ** 53),
  numberTwoPow70: of("number", 2 ** 70),
  numberE21: of("number", 1e21),
  numberMin: of("number", 5e-324),
  numberMax: of("number", Number.MAX_VALUE),
  numberThird: of("number", 1 / 3),
  numberTwoThirds: of("number", 2 / 3),
  numberPointThree: of("number", 0.1 + 0.2),
  numberSeventeen: of("number", 123456.78901234567),
  booleanTrue: of("boolean", true),
  booleanFalse: of("boolean", false),
  dateMs: of("date", 1700000000123.9),
  dateBefore1970: of("date", -86_400_001),
  dateYear100: of("date", Date.UTC(100, 0, 1)),
  dateYear9999: of("date", Date.UTC(9999, 11, 31, 23, 59, 59, 999)),
  jsonObject: of("json", { b: 1, a: [1, 2.5, { z: null, y: "x" }], é: "ü", q: "it's" }),
  jsonString: of("json", "s"),
  jsonNumber: of("json", 0.1 + 0.2),
  jsonBoolean: of("json", false),
  jsonNullOptional: of("json", null),
  homeId: {
    type: { kind: "reference", entity: "Home" },
    optional: true,
    default: HOME.toUpperCase(),
  },
};

describe.each(["PostgreSQL", "PGlite", "SQLite"] as const)(
  "%s preview literals",
  (vehicle: Vehicle) => {
    const sqlite = vehicle === "SQLite";
    const schema = sqlite ? '"main"' : '"public"';
    /** A cell's type and the JSON text a read renders it as. */
    const typed = (cell: string) =>
      sqlite
        ? `typeof(${cell}) || ':' || coalesce(case when typeof(${cell}) = 'real' then printf('%!.17g', ${cell}) else quote(${cell}) end, '')`
        : `pg_typeof(${cell})::text || ':' || coalesce(to_jsonb(${cell})::text, 'NULL')`;

    it("stores each default as the view prints it, and fills NULLs as the view's COALESCE reads them", async () => {
      const database = await openVehicle(vehicle);
      try {
        const project = createProject(database);
        const home = entity("Home", { name: S });
        const before = entity("Thing", {
          name: S,
          done: { type: { kind: "boolean" }, optional: true },
        });
        await project.step([home, before]);
        await write(
          database,
          [home, before],
          [
            { kind: "insert", entity: "Home", rowId: HOME, values: { name: "h" } },
            { kind: "insert", entity: "Thing", rowId: ROW, values: { name: "one" } },
          ],
        );
        const after = entity("Thing", {
          name: S,
          done: { type: { kind: "boolean" }, default: true },
          ...DEFAULTED,
        });
        const target: readonly EntityStatement[] = [home, after];
        const projection = projectShape(target);
        const views = previewViews({
          ...(sqlite
            ? { engine: "sqlite" as const, sqliteTablesOf }
            : { engine: "postgres" as const }),
          transition: deriveShapeTransition({
            prior: [home, before],
            retained: [],
            retainedEntities: [],
            target,
          }),
          target: projection,
        });
        expect(views.map((view) => view.table)).toEqual(["thing"]);
        const select = views[0]!.sql.replace(/^CREATE TEMP VIEW "thing" AS /u, "");
        const columns = projection.entities
          .find((view) => view.entity === "Thing")!
          .columns.map((column) => `"${column.name}"`);
        const readRow = async (source: string) =>
          (
            await database.query(
              `select ${columns.map((column, index) => `${typed(`r.${column}`)} as c${index}`).join(", ")}
                 from (${source}) r`,
            )
          )[0];

        // The preview read, over the saved table, equals the read after the save.
        const preview = await readRow(select);
        await project.step(target);
        await expect(readRow(`select * from ${schema}."thing"`)).resolves.toEqual(preview);

        // Each stored cell is the view's expression, compared in the database.
        for (const column of columns) {
          const compared = sqlite
            ? `typeof(t.${column}) = typeof(v.${column}) and t.${column} is v.${column}`
            : `pg_typeof(t.${column}) = pg_typeof(v.${column}) and t.${column} is not distinct from v.${column}
               and to_jsonb(t.${column})::text is not distinct from to_jsonb(v.${column})::text`;
          const [row] = await database.query(
            `select (${compared}) as same, ${typed(`t.${column}`)} as stored
               from ${schema}."thing" t join (${select}) v on v."id" = t."id"`,
          );
          expect({ column, same: Boolean(row!.same) }).toEqual({ column, same: true });
          // Only the optional null default stores NULL.
          expect(String(row!.stored).endsWith(":NULL")).toBe(column === '"jsonNullOptional"');
        }
      } finally {
        await database.close();
      }
    });
  },
);
