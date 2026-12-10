import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

import { projectShape, renderKarstMetadataDdl } from "../../db/src/shape/index";
import { deriveProject } from "../../authoring/src/project-derive";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish";
import { renderApprovedKitBootstrap } from "../../db/src/shape/kit-diff";
import { entityContentIdsFromArtifact } from "../../app-host/src/accepted-artifact-codec";
import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { ServerHost } from "../../app-host/src/host";
import { openPostgresTestDatabase } from "../../app-host/test/fixtures/postgres-test-database";
import { parseCsvImport, type CsvImportRow } from "../src/solid/composite/csv-import";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

test("one confirmed createMany imports converted CSV rows, and a later row's database failure commits none of its batch", async () => {
  const project = await deriveProject([
    {
      path: "app/import.ts",
      source: `"use server";
import { collection, createMany } from "karst/db";
const Tasks = collection("tasks", {
  title: { type: "text", required: true, unique: true },
  amount: { type: "number" },
});
export async function importRows(input) {
  return createMany({ collection: "tasks", data: input.data });
}
`,
    },
  ]);
  const file = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "csv-import",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-csv-import-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await new FsArtifactStore(root).publish(artifact);
  const database = await openPostgresTestDatabase();
  cleanups.push(() => database.close());
  await database.exec(
    renderKarstMetadataDdl() +
      "\n" +
      (await renderApprovedKitBootstrap(projectShape(artifact.entities ?? []))),
  );
  for (const [name, contentId] of entityContentIdsFromArtifact(artifact)) {
    await database.query(
      'insert into karst.shape_registry ("entity","ordinal","contentId","lsn") values ($1,0,$2,\'0/0\')',
      [name, contentId],
    );
  }
  const writes: string[] = [];
  const host = new ServerHost({
    tenantId: artifact.tenantId,
    artifactRoot: root,
    port: 0,
    pg: database.config,
    applicationDatabasePort: database.port((sql) => {
      if (/^insert into "?tasks"?/iu.test(sql)) writes.push(sql);
    }),
    authToken: "csv-test",
    budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
  });
  cleanups.push(() => host.close());
  await host.listen();
  await host.activate(artifact.v);
  let invocations = 0;
  const run = async (data: readonly CsvImportRow[]) => {
    invocations += 1;
    const response = await fetch(`http://127.0.0.1:${host.port()}/app/import.ts/importRows`, {
      method: "POST",
      headers: { authorization: "Bearer csv-test", "content-type": "application/json" },
      body: JSON.stringify({ data }),
    });
    return { status: response.status, body: await response.json() };
  };
  const fields = [
    { name: "title", label: "Title", input: "text", required: true },
    { name: "amount", label: "Amount", input: "number", required: false },
  ] as const;
  const successful = parseCsvImport("Title,Amount\nExisting,1\nSecond,2", fields);
  expect(await run(successful)).toMatchObject({
    status: 200,
    body: { ok: true, value: { count: 2 } },
  });
  expect(invocations).toBe(1);
  const before = (await database.query("select title,amount from tasks order by title")).rows;
  expect(before).toEqual([
    { title: "Existing", amount: 1 },
    { title: "Second", amount: 2 },
  ]);
  const beforeFacts = (await database.query("select count(*)::int as n from karst.change_facts"))
    .rows;

  writes.length = 0;
  const failing = parseCsvImport("Title,Amount\nMust roll back,3\nExisting,4", fields);
  const refused = await run(failing);
  expect(refused.status).not.toBe(200);
  expect(refused.body).toMatchObject({ ok: false, code: "KST_UNIQUE_FIELD_CONFLICT" });
  expect(invocations).toBe(2);
  // Both rows passed conversion and create validation; storage attempted the first before the second failed.
  expect(writes.length).toBeGreaterThan(0);
  expect((await database.query("select title,amount from tasks order by title")).rows).toEqual(
    before,
  );
  expect((await database.query("select count(*)::int as n from karst.change_facts")).rows).toEqual(
    beforeFacts,
  );
});
