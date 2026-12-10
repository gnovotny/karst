/**
 * A second process on one SQLite file. `hold`: holds a write transaction until killed. `rebuild`:
 * rebuilds `item` without its `note` column and stops, until killed, with the old table dropped and
 * the new one not yet renamed. `open`: on a line from stdin, opens and closes each of the files named,
 * writing one row in each.
 */
import { createInterface } from "node:readline/promises";

import { sqlitePhysicalEngine } from "../../src/physical-database-sqlite.js";
import { openSqliteDatabaseSource } from "../../src/sqlite-database.js";

const [mode, ...paths] = process.argv.slice(2);
const insert = (id: string) =>
  ({
    sql: "insert into item (id) values ($1)",
    params: [id],
    result: "affected-rows",
  }) as const;

if (mode === "hold") {
  const source = await openSqliteDatabaseSource({ projectInstanceId: "test-project", path: paths[0]! });
  await source.port.transaction(async (session) => {
    await session.execute(insert("killed"));
    process.stdout.write("held\n");
    await new Promise(() => setInterval(() => undefined, 1_000));
  });
} else if (mode === "rebuild") {
  const source = await openSqliteDatabaseSource({ projectInstanceId: "test-project", path: paths[0]! });
  await source.port.transaction(
    (session) =>
      sqlitePhysicalEngine.dropColumns(
        {
          async query(sql, params = []) {
            if (sql.startsWith("alter table")) {
              process.stdout.write("held\n");
              await new Promise(() => setInterval(() => undefined, 1_000));
            }
            const { rows } = await session.execute({
              sql,
              params: params as never,
              result: "rows",
            });
            return { rows: rows as Array<Record<string, unknown>> };
          },
        },
        '"item"',
        ["note"],
      ),
    { foreignKeys: "checked-at-commit" },
  );
} else {
  const lines = createInterface({ input: process.stdin });
  process.stdout.write("ready\n");
  for await (const _go of lines) break;
  for (const path of paths) {
    const source = await openSqliteDatabaseSource({ projectInstanceId: "test-project",
      path,
      bootDdl: "create table if not exists item (id text primary key)",
    });
    await source.port.transaction((session) => session.execute(insert(String(process.pid))));
    source.close();
  }
  process.stdout.write("done\n");
  process.exit(0);
}
