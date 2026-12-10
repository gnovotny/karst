/**
 * Every server preview read through the product binding equals the same read after the real save,
 * on SQLite on Node, PGlite and PostgreSQL (`fixtures/shape-preview-read-set.ts`): the main
 * scenario under three access modes, the field and entity rename, the removal, the rename onto a
 * dropped retained column with a retained-field rename, a case-only entity rename, and one step
 * per answered row rule kind. One
 * database per engine carries the whole history; each case steps it on from the last.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createShapePreviewReadSet,
  SHAPE_PREVIEW_MAIN_READS,
} from "./fixtures/shape-preview-read-set.js";
import {
  openTestEngineDatabase,
  TEST_ENGINES,
  type TestEngine,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

// The cases are ordered: each steps the shared database on from the shape the previous one saved.
describe.each(TEST_ENGINES)("%s shape preview reads", (engine: TestEngine) => {
  let database: TestEngineDatabase;
  let readSet: ReturnType<typeof createShapePreviewReadSet>;

  beforeAll(async () => {
    database = await openTestEngineDatabase(engine, { hostTables: true });
    readSet = createShapePreviewReadSet(database);
  }, 60_000);
  afterAll(async () => {
    await database?.close();
  });

  it("the main scenario reads equal after the save, access off, with a Task rule and with path rules", async () => {
    await expect(readSet.main()).resolves.toMatchObject({
      reads: 3 * SHAPE_PREVIEW_MAIN_READS.length,
      // Task and Gone changed; Person and Comment new.
      views: 4,
    });
  }, 240_000);

  it("a field and an entity rename read equal after the save", async () => {
    await expect(readSet.rename()).resolves.toMatchObject({ reads: 7, views: 2 });
  }, 60_000);

  it("a removed field and collection read equal after the save, with no view", async () => {
    await expect(readSet.removal()).resolves.toMatchObject({ reads: 3, views: 0 });
  }, 60_000);

  it("a rename onto a dropped retained column and a retained-field rename read equal after the save", async () => {
    await expect(readSet.renameOntoDropped()).resolves.toMatchObject({ reads: 4, views: 1 });
  }, 60_000);

  it("a case-only entity rename reads equal after the save", async () => {
    await expect(readSet.caseOnlyRename()).resolves.toMatchObject({ reads: 2, views: 1 });
  }, 60_000);

  it("each answered row rule reads equal after the save that applies it", async () => {
    const reports = await readSet.rowRules();
    expect(reports.map((report) => [report.step, report.views])).toEqual([
      ["enum delete-rows", 1],
      ["set-value and delete-removed", 1],
      ["delete-rows of NULLs on a renamed field", 1],
      ["map-value then keep-one", 1],
      ["keep-one with a default", 1],
      ["keep-one on a new column with a default", 1],
      ["set-value on a unique field with one NULL row", 1],
      ["set-value on a new column", 1],
      ["delete-rows of every row", 1],
    ]);
  }, 240_000);

  it("a multiple enum's map, drop and delete read equal after the save that applies them", async () => {
    const reports = await readSet.multipleEnum();
    expect(reports.map((report) => [report.step, report.views])).toEqual([
      ["multiple enum map-value and remove-value", 1],
      ["multiple enum delete-rows", 1],
    ]);
  }, 120_000);
});
