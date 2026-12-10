import { describe, expect, it } from "vitest";

import { TEST_ENGINES, openTestEngineDatabase } from "./fixtures/test-engine.js";

describe.each(TEST_ENGINES)("the %s test engine", (engine) => {
  it("opens an empty database whose port commits and rolls back", async () => {
    const database = await openTestEngineDatabase(engine);
    try {
      expect(database.engine).toBe(engine);
      await database.exec("create table probe (id integer primary key)");
      const insert = { sql: "insert into probe (id) values ($1)", result: "rows" } as const;
      await database.port.transaction((session) => session.execute({ ...insert, params: [1] }));
      await expect(
        database.port.transaction(async (session) => {
          await session.execute({ ...insert, params: [2] });
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      const { rows } = await database.query("select id from probe");
      expect(rows).toEqual([{ id: 1 }]);
    } finally {
      await database.close();
    }
  });
});
