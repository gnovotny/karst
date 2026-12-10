/**
 * With `admission.effectsAnalysis: false` every route carries the open authority (`writes db.*`):
 * a compiled module route inserts through a collection and through Drizzle on a real host, with
 * every selected table's insert context prepared before the call. PGlite: SQLite admits no Drizzle.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape } from "@karst/db/shape";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { openTestEngineDatabase, type TestEngineDatabase } from "./fixtures/test-engine.js";

const TENANT = "effects-analysis-off";
const BEARER = "effects-analysis-off-bearer";
const MAIN = `"use server";
import { collection, create, drizzle } from "karst/db";
import { note } from "karst/db/schema";
collection("note", { label: { type: "text" } });
export async function viaCreate(input) {
  await create({ collection: "note", data: { label: input.label } });
  return input.label;
}
export async function viaInsert(input) {
  await drizzle.insert(note).values({ label: input.label });
  return input.label;
}
`;

let artifact: VersionArtifact;

beforeAll(async () => {
  const files = [{ path: "app/main.ts", source: MAIN }];
  const project = await deriveProject(files, { routing: undefined, effectsAnalysis: false });
  const file = project.files.find((entry) => entry.path === "app/main.ts")!;
  artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false },
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
}, 120_000);

describe("a compiled module route with effects analysis off", () => {
  let host: ServerHost;
  let database: TestEngineDatabase;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-effects-off-route-"));
    database = await openTestEngineDatabase("pglite", { hostTables: true });
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
    await new FsArtifactStore(root).publish(artifact);
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: {} as HostConfig["pg"],
      authToken: BEARER,
      applicationDatabasePort: database.port,
      budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    await database?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("carries the open authority on its routes", () => {
    expect(artifact.effectsAnalysis).toBe(false);
    for (const route of artifact.routes) {
      expect(route.envelope.effects.map((effect) => `${effect.kind} ${effect.subject}`)).toEqual([
        "reads ctx.*",
        "reads db.*",
        "writes db.*",
      ]);
    }
  });

  it.each(["viaCreate", "viaInsert"])("inserts through %s", async (entry) => {
    const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${entry}`, {
      method: "POST",
      headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/json" },
      body: JSON.stringify({ label: entry }),
    });
    const body = await response.json();
    expect(body, JSON.stringify(body)).toMatchObject({ ok: true, value: entry });
    const rows = await database.query("select label from note");
    expect(rows.rows.filter((row) => row["label"] === entry)).toHaveLength(1);
  });
});
