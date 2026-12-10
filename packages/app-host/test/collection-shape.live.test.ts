import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { emitCollectionDts } from "@karst/nf-transform";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { renderApprovedKitBootstrap, renderApprovedKitDiff } from "../../db/src/shape/kit-diff.js";
import { entityContentIdsFromArtifact } from "../src/accepted-artifact-codec.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import {
  createPGliteDatabasePort,
  type DatabasePort,
  type PGliteDatabaseSource,
} from "../src/database-port.js";
import { ServerHost } from "../src/host.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const TOKEN = "collection-shape";
const SOURCE = (joinName: string, assignmentName: string): string => `"use server";
import { collection, create, find } from "karst/db";
const Users = collection("users", {
  name: { type: "text", required: true },
  ${joinName}: { type: "join", collection: "tasks", on: "creator" },
});
const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  creator: { type: "relationship", collection: "users" },
  ${assignmentName}: { type: "relationship", collection: "users" },
});
export async function seedRows() {
  const user = await create({ collection: "users", data: { name: "Ada" } });
  const task = await create({ collection: "tasks", data: {
    title: "Build", creatorId: user.id, ${assignmentName}Id: user.id,
  } });
  return { userId: user.id, taskId: task.id };
}
export async function inspectRows() {
  return {
    users: await find({ collection: "users", select: {
      id: true, name: true, ${joinName}: { select: { id: true, title: true } },
    } }),
    tasks: await find({ collection: "tasks", select: {
      id: true, creatorId: true, ${assignmentName}Id: true,
      ${assignmentName}: { select: { id: true, name: true } },
    } }),
  };
}
`;

const REFERENCE_SOURCE = (extra: string): string => `"use server";
import { collection } from "karst/db";
const Users = collection("users", {
  name: { type: "text" },
  workItems: { type: "join", collection: "tasks", on: "creator" },
});
const Teams = collection("teams", { name: { type: "text" } });
const Tasks = collection("tasks", {
  title: { type: "text" },
  creator: { type: "relationship", collection: "users" },
  ${extra}
});
export function shapeProbe() { return true; }
`;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

describe.each(["pglite", "postgres"] as const)("accepted collection shape on %s", (kind) => {
  it("projects added, removed and retargeted references into types, roster and Kit schema", async () => {
    const tenantId = `collection-reference-${kind}`;
    const sources = [
      REFERENCE_SOURCE('owner: { type: "relationship", collection: "users" },'),
      REFERENCE_SOURCE(
        'owner: { type: "relationship", collection: "users" }, reviewer: { type: "relationship", collection: "users" },',
      ),
      REFERENCE_SOURCE(""),
      REFERENCE_SOURCE('owner: { type: "relationship", collection: "teams" },'),
    ];
    const artifacts = await Promise.all(
      sources.map(async (source) => {
        const project = await deriveProject([{ path: "app/main.ts", source }]);
        const file = project.files[0]!;
        return buildPartitionedVersionArtifact({
          project,
          tenantId,
          profile: BOUNDED_SERVER_NF_PROFILE,
          base: { imports: file.imports, modulePath: file.path },
        });
      }),
    );
    const projections = artifacts.map((artifact) => projectShape(artifact.entities ?? []));
    for (const [index, artifact] of artifacts.entries()) {
      expect(artifact.serverCollectionFacts).toEqual(projections[index]!.collectionFacts);
    }
    const generations = artifacts.map((artifact) => artifact.serverCollectionFacts!.generation);
    expect(new Set(generations).size).toBe(artifacts.length);
    const descriptors = artifacts.map(
      (artifact) => artifact.serverCollectionFacts!.collections.tasks!.descriptors,
    );
    expect(descriptors[0]!.owner).toMatchObject({ type: "relationship", collection: "users" });
    expect(descriptors[1]!.reviewer).toMatchObject({ type: "relationship", collection: "users" });
    expect(descriptors[2]!.owner).toBeUndefined();
    expect(descriptors[3]!.owner).toMatchObject({ type: "relationship", collection: "teams" });
    const types = projections.map((projection) =>
      emitCollectionDts(projection.collectionFacts, { topicNames: [] }),
    );
    expect(types[0]).toContain('"owner"');
    expect(types[1]).toContain('"reviewer"');
    expect(types[2]).not.toContain('"owner"');
    expect(types[3]).toContain('"teams"');

    const root = await mkdtemp(join(tmpdir(), `karst-reference-${kind}-`));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const postgres = await openPostgresTestDatabase();
    cleanups.push(() => postgres.close());
    let exec: (sql: string) => Promise<unknown>;
    let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
    if (kind === "pglite") {
      const database = await openFreshPGlite(join(root, "pglite"));
      cleanups.push(() => database.close());
      exec = (sql) => database.exec(sql);
      query = (sql) => database.query(sql);
    } else {
      exec = (sql) => postgres.exec(sql);
      query = (sql) => postgres.query(sql);
    }
    await exec(await renderApprovedKitBootstrap(projections[0]!));
    const columns = async (): Promise<string[]> =>
      (
        await query(
          "select column_name from information_schema.columns where table_schema='public' and table_name='tasks' order by column_name",
        )
      ).rows.map((row) => String(row.column_name));
    expect(await columns()).toContain("ownerId");
    const addedDdl = await renderApprovedKitDiff({
      before: projections[0]!,
      after: projections[1]!,
      hints: [],
    });
    expect(addedDdl).toContain('"reviewerId"');
    await exec(addedDdl);
    expect(await columns()).toContain("reviewerId");
    const removedDdl = await renderApprovedKitDiff({
      before: projections[1]!,
      after: projections[2]!,
      hints: [
        { kind: "drop-column", schema: "public", table: "tasks", column: "ownerId" },
        { kind: "drop-column", schema: "public", table: "tasks", column: "reviewerId" },
      ],
    });
    expect(removedDdl).toContain('"ownerId"');
    await exec(removedDdl);
    expect(await columns()).not.toContain("ownerId");
    expect(await columns()).not.toContain("reviewerId");
    const retargetedDdl = await renderApprovedKitDiff({
      before: projections[2]!,
      after: projections[3]!,
      hints: [],
    });
    expect(retargetedDdl).toContain('"ownerId"');
    await exec(retargetedDdl);
    expect(await columns()).toContain("ownerId");
    const foreignKeys = await query(`select confrelid::regclass::text as target from pg_constraint
      where conrelid = 'public.tasks'::regclass and contype = 'f'`);
    expect(foreignKeys.rows.map((row) => String(row.target))).toContain("teams");
  }, 120_000);

  it("renames a reverse join without DDL and serves it across a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), `karst-collection-shape-${kind}-`));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const postgres = await openPostgresTestDatabase();
    cleanups.push(() => postgres.close());
    const tenantId = `collection-shape-${kind}`;
    const versions = await Promise.all(
      [
        ["createdTasks", "owner"],
        ["workItems", "owner"],
        ["workItems", "assignee"],
      ].map(async ([joinName, assignmentName]) => {
        const project = await deriveProject([
          {
            path: "app/main.ts",
            source: SOURCE(joinName!, assignmentName!),
          },
        ]);
        const file = project.files[0]!;
        return buildPartitionedVersionArtifact({
          project,
          tenantId,
          profile: BOUNDED_SERVER_NF_PROFILE,
          base: { imports: file.imports, modulePath: file.path },
        });
      }),
    );
    const [initial, joinRenamed, referenceRenamed] = versions as [
      VersionArtifact,
      VersionArtifact,
      VersionArtifact,
    ];
    const initialShape = projectShape(initial.entities ?? []);
    const joinedShape = projectShape(joinRenamed.entities ?? []);
    const referenceShape = projectShape(referenceRenamed.entities ?? []);
    expect(
      await renderApprovedKitDiff({ before: initialShape, after: joinedShape, hints: [] }),
    ).toBe("");
    expect(initial.serverCollectionFacts?.generation).not.toBe(
      joinRenamed.serverCollectionFacts?.generation,
    );
    expect(initial.serverCollectionFacts?.relationDigest).not.toBe(
      joinRenamed.serverCollectionFacts?.relationDigest,
    );
    const typeProjection = { topicNames: [] };
    const initialTypes = emitCollectionDts(initialShape.collectionFacts, typeProjection);
    const renamedTypes = emitCollectionDts(joinedShape.collectionFacts, typeProjection);
    expect(initialTypes).toContain('"createdTasks"');
    expect(renamedTypes).toContain('"workItems"');
    expect(renamedTypes).not.toContain('"createdTasks"');

    const bootstrap =
      renderKarstMetadataDdl() + "\n" + (await renderApprovedKitBootstrap(initialShape));
    let databasePort: DatabasePort;
    let query: (
      sql: string,
      params?: readonly unknown[],
    ) => Promise<{ rows: Record<string, unknown>[] }>;
    if (kind === "pglite") {
      const database = await openFreshPGlite(join(root, "pglite"));
      cleanups.push(() => database.close());
      await database.exec(bootstrap);
      const source: PGliteDatabaseSource = {
        query: (sql, params, options) => database.query(sql, params, options),
        transaction: (callback) =>
          database.transaction((tx) =>
            callback({
              query: (sql, params, options) => tx.query(sql, params, options),
            }),
          ),
      };
      databasePort = createPGliteDatabasePort(source);
      query = (sql, params) => database.query(sql, params === undefined ? undefined : [...params]);
    } else {
      await postgres.exec(bootstrap);
      databasePort = postgres.port();
      query = (sql, params) => postgres.query(sql, params);
    }
    const registry = async (artifact: VersionArtifact, ordinal: number): Promise<void> => {
      for (const [name, contentId] of entityContentIdsFromArtifact(artifact)) {
        await query(
          `insert into karst.shape_registry ("entity","ordinal","contentId","lsn") values ($1,$2,$3,'0/0')`,
          [name, ordinal, contentId],
        );
      }
    };
    await registry(initial, 0);
    await registry(joinRenamed, 0);
    const store = new FsArtifactStore(root);
    for (const artifact of versions) await store.publish(artifact);
    let host: ServerHost | undefined;
    const start = async (): Promise<ServerHost> => {
      const next = new ServerHost({
        tenantId,
        artifactRoot: root,
        port: 0,
        pg: postgres.config,
        authToken: TOKEN,
        applicationDatabasePort: databasePort,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
        rpcShellEnabled: true,
      });
      cleanups.push(() => next.close());
      await next.listen();
      host = next;
      return next;
    };
    const call = async (route: string): Promise<any> => {
      if (host === undefined) throw new Error("host is not running");
      const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: "{}",
      });
      const body = await response.json();
      expect({ status: response.status, body }, `${route}: ${JSON.stringify(body)}`).toMatchObject({
        status: 200,
        body: { ok: true },
      });
      return body.value;
    };
    await start();
    await host!.activate(initial.v);
    const seeded = await call("seedRows");
    expect(await call("inspectRows")).toEqual({
      users: [
        { id: seeded.userId, name: "Ada", createdTasks: [{ id: seeded.taskId, title: "Build" }] },
      ],
      tasks: [
        {
          id: seeded.taskId,
          creatorId: seeded.userId,
          ownerId: seeded.userId,
          owner: { id: seeded.userId, name: "Ada" },
        },
      ],
    });
    await host!.activate(joinRenamed.v);
    expect(await call("inspectRows")).toMatchObject({
      users: [{ workItems: [{ id: seeded.taskId, title: "Build" }] }],
      tasks: [{ id: seeded.taskId, ownerId: seeded.userId }],
    });
    await host!.close();
    host = undefined;
    await start();
    await host!.activate(joinRenamed.v);
    expect((await call("inspectRows")).users[0].workItems).toEqual([
      { id: seeded.taskId, title: "Build" },
    ]);

    expect(referenceShape.collectionFacts.generation).not.toBe(
      joinedShape.collectionFacts.generation,
    );
  }, 180_000);
});
