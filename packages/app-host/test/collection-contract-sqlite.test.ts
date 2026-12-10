/** The contract with no Docker: SQLite, with PGlite beside it to hold the two engines to one answer. */
import { afterEach, describe, expect, it } from "vitest";

import {
  checkAuthoredTransaction,
  checkCollectionContract,
  checkEngineParity,
  checkHandlerTransactions,
  checkLargeIn,
  checkRetainedReferenceDelete,
  openCollectionContract,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";

let harness: CollectionContractHarness | undefined;

afterEach(async () => {
  await harness?.close().catch(() => {});
  harness = undefined;
});

describe.each(["sqlite", "pglite"] as const)("collection contract on %s", (engine) => {
  it("answers ordinary collection work", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract(engine);
    await checkCollectionContract(harness);
  });

  it("answers what engines differ on the same", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract(engine);
    await checkEngineParity(harness);
  });

  it("refuses a delete a retained reference still needs", { timeout: 120_000 }, () =>
    checkRetainedReferenceDelete(engine),
  );
});

describe.each(["sqlite", "pglite"] as const)("an authored transaction on %s", (engine) => {
  it("in a server function", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract(engine);
    await checkAuthoredTransaction(harness);
  });

  it("in an HTTP handler of either mode", { timeout: 120_000 }, () =>
    checkHandlerTransactions(engine),
  );

  it("in an HTTP handler of either mode, with effects analysis off", { timeout: 120_000 }, () =>
    checkHandlerTransactions(engine, false),
  );
});

describe.each(["sqlite", "pglite"] as const)("a large in on %s", (engine) => {
  it.each([1_100, 5_000])("%i values", { timeout: 120_000 }, async (size) => {
    harness = await openCollectionContract(engine);
    await checkLargeIn(harness, size);
  });
});

describe("native SQL on a SQLite host", () => {
  it("refuses in the Worker", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract("sqlite");
    expect(await harness.call("nativeRead", false)).toMatchObject({
      code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
    });
  });

  it("still runs on Postgres", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract("pglite");
    expect(await harness.call("nativeRead")).toEqual([]);
  });
});

describe("a labelled sort on a reference with a uuid target", () => {
  const titles = async (engine: "sqlite" | "pglite") => {
    harness = await openCollectionContract(engine);
    await harness.call("seedRows");
    const rows = await harness.call("labelledSort");
    expect(rows.map((row: { title: string }) => row.title)).toEqual(["C", "D", "A", "B"]);
  };

  it("sorts by the target's title on sqlite", { timeout: 120_000 }, () => titles("sqlite"));

  it("sorts by the target's title on pglite", { timeout: 120_000 }, () => titles("pglite"));
});

describe("the authored drizzle export on a SQLite host", () => {
  const COLLECTION = `const Items = collection("items", { title: { type: "text", required: true } });`;
  const THROUGH_NAMESPACE = `export async function viaNamespace() {
  return db.drizzle.select();
}
export async function collectionsStillWork() {
  await db.create({ collection: "items", data: { title: "kept" } });
  return (await db.find({ collection: "items", select: { title: true } })).map((row) => row.title);
}`;

  it(
    "refuses KST_DRIZZLE_ON_SQLITE_AT_RUNTIME through a namespace, while collection operations work",
    { timeout: 120_000 },
    async () => {
      harness = await openCollectionContract("sqlite", {
        source: `"use server";\nimport * as db from "karst/db";\nimport { collection } from "karst/db";\n${COLLECTION}\n${THROUGH_NAMESPACE}\n`,
      });
      expect(await harness.call("viaNamespace", false)).toMatchObject({
        code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
      });
      expect(await harness.call("collectionsStillWork")).toEqual(["kept"]);
    },
  );

  it(
    "refuses KST_DRIZZLE_ON_SQLITE_AT_RUNTIME on a project with no collection",
    { timeout: 120_000 },
    async () => {
      harness = await openCollectionContract("sqlite", {
        source: `"use server";\nimport * as db from "karst/db";\nexport async function viaNamespace() { return db.drizzle.select(); }\n`,
      });
      expect(await harness.call("viaNamespace", false)).toMatchObject({
        code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
      });
    },
  );

  it("keeps the Postgres builder on PGlite", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract("pglite", {
      source: `"use server";\nimport * as db from "karst/db";\nexport async function kind() { return typeof db.drizzle.select; }\n`,
    });
    expect(await harness.call("kind")).toBe("function");
  });
});

describe("a Worker's dialect and its host's engine", () => {
  it.each([
    ["sqlite", "postgres"],
    ["pglite", "sqlite"],
  ] as const)(
    "%s with a %s dialect refuses the read coded",
    { timeout: 120_000 },
    async (engine, databaseEngine) => {
      harness = await openCollectionContract(engine, { databaseEngine });
      expect(await harness.call("jsonRead", false)).toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "collection-dialect-mismatch" } },
      });
    },
  );
});
