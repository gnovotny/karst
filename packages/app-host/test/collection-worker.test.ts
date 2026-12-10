import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import { deriveShapeTransition, projectShape } from "@karst/db/shape";

import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";

import { projectCollectionStatementsV1 } from "../../authoring/src/entity-statement.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  mintModuleDatabaseAuthority,
  runtimeCollectionSchema,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import type { ApplicationTransaction } from "../src/application-transaction.js";
import { moduleCapabilityCall } from "../src/host.js";
import { httpEntryRoute } from "../src/http-entry.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";

const active: Array<{ executor: ModuleExecutor; root: string }> = [];
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
afterEach(async () => {
  for (const { executor, root } of active.splice(0)) {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
});

it("a rule-only edit publishes with no shape transition, and the new image's Worker holds the new rule", async () => {
  const publish = async (read: string) => {
    const project = await deriveProject([
      {
        path: "app/main.ts",
        source: `"use server";
import { collection, find } from "karst/db";
collection("tasks", { title: { type: "text" }, ownerId: { type: "text" } }, {
  access: { ownerField: "ownerId", read: ${read} },
});
export async function run() {
  return find({ collection: "tasks" });
}
`,
      },
    ]);
    const file = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-collection-rule",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: file.imports, modulePath: file.path },
    });
    return { artifact, statements: [...projectCollectionStatementsV1(project).values()] };
  };
  const before = await publish(`"none"`);
  const after = await publish(`{ role: "staff" }`);

  const transition = deriveShapeTransition({
    prior: before.statements,
    target: after.statements,
    retained: [],
    retainedEntities: [],
  });
  expect(transition.changed).toBe(false);
  expect(transition.rowChecks).toEqual([]);
  expect(transition.physicalAfter).toEqual(transition.physicalBefore);

  const facts = after.artifact.serverCollectionFacts!;
  expect(facts.generation).not.toBe(before.artifact.serverCollectionFacts!.generation);
  expect(runtimeCollectionSchema(facts).collections.tasks?.access).toEqual({
    ownerField: "ownerId",
    read: { role: "staff" },
  });

  // The real Worker of the new image names the generation that digests the new rule.
  const selected = await admitSelectedArtifactForServing({
    artifact: after.artifact,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(after.artifact),
      artifactPins: { programId: "program:collection-rule", activationId: "activation:rule" },
      runtimePackageMaterialIdentity: "test-runtime-material",
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-collection-rule-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: after.artifact.tenantId,
    deadlineMs: 20_000,
  });
  active.push({ executor, root });
  await executor.activateVersion(
    selected.releaseImageId,
    after.artifact.serverModules,
    after.artifact.routes,
    after.artifact.serverPackages,
    after.artifact.v,
    undefined,
    selected,
  );
  const route = after.artifact.routes.find((entry) => entry.handler.kind === "module");
  if (route?.handler.kind !== "module") throw new Error("the fixture publishes no module route");
  const capabilityCall = vi.fn(async () => ({ rows: [] }));
  await executor.invoke(selected.releaseImageId, route.handler.id, [], {
    event: { url: "http://karst.test/_server", method: "GET" },
    capabilityCall,
  });
  const [path, args] = capabilityCall.mock.calls[0] as unknown as [string[], unknown[]];
  expect(path).toEqual(["db", "query"]);
  expect(args[0]).toMatchObject({ collectionGeneration: facts.generation });
});

it("runs a published collection query in its admitted worker generation", async () => {
  const project = await deriveProject([
    {
      path: "app/main.ts",
      source: `"use server";
import { collection, create, find, remove, update, updateMany, drizzle } from "karst/db";
import { notes, tasks } from "karst/db/schema";
import { Table, commonStringChunks, count, eq, sql } from "drizzle-orm";
const Tasks = collection("tasks", {
  title: { type: "text" },
  notes: { type: "join", collection: "notes", on: "task" },
}, { title: "title" });
const Notes = collection("notes", {
  body: { type: "text" },
  task: { type: "relationship", collection: "tasks", required: true },
});
const Counters = collection("counters", { stock: { type: "number" }, label: { type: "text" } });
export async function run() {
  return find({ collection: "tasks", select: { title: true }, where: { title: { equals: "open" } } });
}
export async function createOne() {
  return create({ collection: "tasks", data: { title: "fresh" }, select: { title: true } });
}
export async function omittedPatch() {
  return update({ collection: "tasks", id: "00000000-0000-8000-8000-000000000001", data: { title: undefined }, select: { title: true } });
}
export async function incrementPatch() {
  return update({ collection: "counters", id: "00000000-0000-8000-8000-000000000002", data: { stock: { $inc: -1 } }, select: { stock: true } });
}
export async function incrementMany() {
  return updateMany({ collection: "counters", where: { stock: { greater_than: 0 } }, data: { stock: { $inc: 2 }, label: "topped" } });
}
export async function guardedPatch() {
  return update({ collection: "tasks", id: "00000000-0000-8000-8000-000000000001", where: { notes: { some: { body: { equals: "open" } } } },
    data: { title: "paid" }, select: { title: true } });
}
export async function removeOne() {
  return remove({ collection: "tasks", id: "00000000-0000-8000-8000-000000000001", select: { title: true } });
}
export async function removeRelated() {
  return remove({ collection: "tasks", id: "00000000-0000-8000-8000-000000000001", select: { title: true, notes: { select: { body: true } } } });
}
export async function omittedBulkPatch() {
  return updateMany({ collection: "tasks", where: {}, data: { title: undefined } });
}
export async function nativeProbe() {
  const refused = !Reflect.set(tasks.title, "name", "id");
  const rows = await drizzle.select({ title: tasks.title }).from(tasks);
  return { refused, rows };
}
export async function ordinaryRelated() {
  return find({ collection: "tasks", where: { notes: { some: { body: { equals: "open" } } } },
    select: { title: true, notes: { select: { body: true } } } });
}
export async function completeRelated() {
  return find({ collection: "tasks", select: { title: true, notes: true } });
}
export async function nativeRelated() {
  return drizzle.select({ title: tasks.title, body: notes.body }).from(tasks)
    .leftJoin(notes, eq(tasks.id, notes.taskId));
}
export async function nestedCteField() {
  const selected = drizzle.$with("selected").as(
    drizzle.select({ label: sql\`\${tasks.title}\`.as("label") }).from(tasks)
  );
  const column = selected.label.sql.queryChunks[0];
  if (Reflect.set(column, "name", "id") ||
      Reflect.set(column.table, Table.Symbol.Name, "notes")) {
    throw new Error("nested CTE column escaped its frozen projection");
  }
  return drizzle.select({ title: column }).from(tasks);
}
export async function nativeCte() {
  const totals = drizzle.$with("totals").as(
    drizzle.select({ title: tasks.title, n: count().as("n") }).from(tasks).groupBy(tasks.title)
  );
  if (Reflect.set(totals.title, "name", "id") || Reflect.set(totals.title.table, "name", "id")) {
    throw new Error("CTE field escaped its frozen projection");
  }
  return drizzle.with(totals).select({ title: totals.title, n: totals.n }).from(totals);
}
export async function nativeValueKey() {
  return drizzle.select({
    value: "",
    title: tasks.title,
    other: sql\`(select body from public.notes limit 1)\`,
  }).from(tasks);
}
export async function nativeSharedChunks() {
  if (Reflect.set(commonStringChunks[", "], "value", ", (select body from public.notes), ")) {
    throw new Error("shared string chunk escaped its freeze");
  }
  return drizzle.select({ title: tasks.title }).from(tasks);
}
export async function nativePrepared(title) {
  const query = drizzle.select({ title: tasks.title }).from(tasks)
    .where(eq(tasks.title, sql.placeholder("title"))).prepare("tasks_by_title");
  return query.execute({ title });
}
let retainedPrepared = null;
export async function retainPrepared() {
  retainedPrepared = drizzle.select({ title: tasks.title }).from(tasks)
    .where(eq(tasks.title, sql.placeholder("title"))).prepare("retained_tasks");
  return true;
}
export async function reusePrepared() {
  return retainedPrepared.execute({ title: "open" });
}
let retainedCte = null;
export async function retainCte() {
  retainedCte = drizzle.$with("retained").as(drizzle.select({ title: tasks.title }).from(tasks));
  return true;
}
export async function reuseCte() {
  return drizzle.with(retainedCte).select({ title: retainedCte.title }).from(retainedCte);
}
`,
    },
  ]);
  const file = project.files[0]!;
  // Analysis on: the case below narrows a route's envelope and expects KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS.
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: "tenant-collection-worker",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
  if (artifact.serverModules === undefined) {
    throw new Error(
      `collection publication has no modules: ${JSON.stringify({ routes: artifact.routes, entities: artifact.entities, packages: artifact.serverPackages })}`,
    );
  }
  if (
    artifact.serverPackages === undefined ||
    artifact.serverTableEntities === undefined ||
    artifact.serverCollectionFacts === undefined
  ) {
    throw new Error(
      `collection publication lacks companions: ${JSON.stringify({ packages: artifact.serverPackages, tables: artifact.serverTableEntities, facts: artifact.serverCollectionFacts, routes: artifact.routes })}`,
    );
  }
  // The worker's collection schema carries the declared title.
  const workerSchema = runtimeCollectionSchema(artifact.serverCollectionFacts);
  expect(workerSchema.collections.tasks?.title).toBe("title");
  expect(workerSchema.collections.notes).not.toHaveProperty("title");
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: {
        programId: "program:collection-worker",
        activationId: "activation:collection-worker",
      },
      runtimePackageMaterialIdentity: "test-runtime-material",
    },
  });
  const taskFacts = artifact.serverCollectionFacts?.collections.tasks;
  if (taskFacts === undefined) throw new Error("published task collection facts are absent");
  const withoutNotesRelation = {
    ...artifact,
    serverCollectionFacts: {
      ...artifact.serverCollectionFacts!,
      collections: {
        ...artifact.serverCollectionFacts!.collections,
        tasks: { ...taskFacts, relations: {} },
      },
    },
  };
  await expect(
    admitSelectedArtifactForServing({
      artifact: withoutNotesRelation,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(withoutNotesRelation),
        artifactPins: {
          programId: "program:collection-worker",
          activationId: "activation:collection-worker",
        },
        runtimePackageMaterialIdentity: "test-runtime-material",
      },
    }),
  ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  const route = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/run",
  );
  if (route?.handler.kind !== "module" || artifact.serverCollectionFacts === undefined) {
    throw new Error("published collection route is absent");
  }
  const root = await mkdtemp(join(tmpdir(), "karst-collection-worker-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 10_000,
  });
  active.push({ executor, root });
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const queries: ModuleDatabaseQuery[] = [];
  const capabilityCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery: (packet) => {
        queries.push(packet);
        return [["open"]];
      },
    },
  );
  await expect(
    executor.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall,
    }),
  ).resolves.toEqual([{ title: "open" }]);
  expect(queries).toHaveLength(1);
  expect(queries[0]).toMatchObject({
    collectionGeneration: artifact.serverCollectionFacts.generation,
    reach: { reads: ["public.tasks"], writes: [] },
    operation: { kind: "select" },
    method: "all",
  });
  const stale = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: "stale-generation",
      databaseQuery: () => {
        throw new Error("stale packet reached the adapter");
      },
    },
  );
  await expect(
    executor.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: stale,
    }),
  ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });

  for (const [name, result] of [
    ["omittedPatch", { title: "open" }],
    ["omittedBulkPatch", { count: 1 }],
  ] as const) {
    const noopRoute = artifact.routes.find((entry) => entry.path === `app/main.ts/${name}`);
    if (noopRoute?.handler.kind !== "module")
      throw new Error("published empty-patch route is absent");
    const statements: ModuleDatabaseQuery[] = [];
    const noopCall = moduleCapabilityCall(
      {},
      {
        version: artifact.v,
        route: noopRoute,
        serverTableEntities: artifact.serverTableEntities,
        collectionGeneration: artifact.serverCollectionFacts.generation,
        databaseQuery(packet) {
          expect(packet.operation?.kind).toBe("select");
          statements.push(packet);
          return name === "omittedPatch" ? [["open"]] : [["00000000-0000-8000-8000-000000000001"]];
        },
      },
    );
    await expect(
      executor.invoke(imageId, noopRoute.handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: noopCall,
      }),
    ).resolves.toEqual(result);
    expect(statements).toHaveLength(1);
    expect(statements[0]?.reach.writes).toEqual([]);
  }

  const createRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/createOne",
  );
  if (createRoute?.handler.kind !== "module") throw new Error("published create route is absent");
  const projection = projectShape(artifact.entities ?? []);
  const authority = mintModuleDatabaseAuthority(
    artifact.serverTableEntities,
    artifact.serverTableEntities,
    projection,
  );
  const writes: unknown[] = [];
  let createReads = 0;
  const transaction = {
    project: {
      executeAuthorized: async () => {
        createReads += 1;
        return [];
      },
    },
  } as unknown as ApplicationTransaction;
  const staged = stagedModuleDatabaseQuery({
    transaction,
    authority,
    projection,
    writeStage: {
      writeRowsIn: async (_transaction, ops) => {
        writes.push(...ops);
        return [{ affectedRows: 1, rows: [{ id: ops[0]!.targetId, title: "fresh" }] }];
      },
    },
  });
  const taskSnapshot = artifact.entities?.find((entity) => entity.name === "tasks");
  if (taskSnapshot === undefined) throw new Error("published task entity is absent");
  const counterSnapshot = artifact.entities?.find((entity) => entity.name === "counters");
  if (counterSnapshot === undefined) throw new Error("published counter entity is absent");
  const insertPreparation = {
    mutationId: "collection-worker-create",
    contexts: Object.freeze({
      "public.tasks": Object.freeze({ entity: taskSnapshot }),
      "public.counters": Object.freeze({ entity: counterSnapshot }),
    }),
  };
  const createCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: createRoute,
      serverTableEntities: artifact.serverTableEntities,
      moduleAuthority: authority,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      insertPreparation,
      databaseQuery: staged,
    },
  );
  let created: unknown;
  try {
    created = await executor.invoke(imageId, createRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: createCall,
      insertPreparation,
    });
  } catch (error) {
    throw new Error(`create failed after writes ${JSON.stringify(writes)}: ${String(error)}`);
  }
  expect(created).toEqual({ title: "fresh" });
  expect(writes).toMatchObject([
    { entity: "tasks", op: "insert", values: { title: "fresh" }, returning: ["id", "title"] },
  ]);
  expect(createReads).toBe(0);

  const guardedRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/guardedPatch",
  );
  if (guardedRoute?.handler.kind !== "module") throw new Error("published guard route is absent");
  const guardedHandlerId = guardedRoute.handler.id;
  const guardedPackets: unknown[] = [];
  const guardedInvoke = async (
    route: typeof guardedRoute,
    respond: boolean,
    handlerId: string = guardedHandlerId,
    readRows: readonly (readonly unknown[])[] = [["paid"]],
  ) => {
    const guardedCall = moduleCapabilityCall(
      {},
      {
        version: artifact.v,
        route,
        serverTableEntities: artifact.serverTableEntities,
        moduleAuthority: authority,
        collectionGeneration: artifact.serverCollectionFacts!.generation,
        insertPreparation,
        databaseQuery: stagedModuleDatabaseQuery({
          transaction: {
            project: { executeAuthorized: async () => readRows },
          } as unknown as ApplicationTransaction,
          authority,
          projection,
          writeStage: {
            writeRowsIn: async (_transaction, ops) => {
              writes.push(...ops);
              return [
                respond
                  ? { affectedRows: 1, rows: [{ id: ops[0]!.targetId, title: "paid", stock: 4 }] }
                  : { affectedRows: 0, rows: [] },
              ];
            },
          },
        }),
      },
    );
    return executor.invoke(imageId, handlerId, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: (path, args, ...rest) => {
        guardedPackets.push(args[0]);
        return guardedCall(path, args, ...rest);
      },
      insertPreparation,
    });
  };
  writes.length = 0;
  await expect(guardedInvoke(guardedRoute, true)).resolves.toEqual({ title: "paid" });
  const guard = { notes: { some: { body: { equals: "open" } } } };
  expect(writes).toEqual([
    {
      entity: "tasks",
      op: "update",
      targetId: "00000000-0000-8000-8000-000000000001",
      values: { title: "paid" },
      guard,
      returning: ["id", "title"],
    },
  ]);
  // A direct packet: no SQL, the guard's reads stated, and the row in its own statement's result.
  expect(guardedPackets[0]).not.toHaveProperty("sql");
  expect(guardedPackets[0]).toMatchObject({
    method: "all",
    collectionGeneration: artifact.serverCollectionFacts.generation,
    reach: { reads: ["public.notes", "public.tasks"], writes: ["public.tasks"] },
    operation: {
      kind: "update",
      guard,
      targetId: "00000000-0000-8000-8000-000000000001",
      returning: { id: "id", title: "title" },
    },
  });
  expect(guardedPackets).toHaveLength(1);
  await expect(guardedInvoke(guardedRoute, false)).rejects.toMatchObject({
    code: "KST_WRITE_TARGET_STALE",
    repair: {
      id: "refresh-row-and-retry",
      params: { op: "update", entity: "tasks", id: "00000000-0000-8000-8000-000000000001" },
    },
  });
  writes.length = 0;
  await expect(
    guardedInvoke(
      {
        ...guardedRoute,
        envelope: {
          ...guardedRoute.envelope,
          effects: guardedRoute.envelope.effects.filter((effect) => effect.subject !== "notes"),
        },
      },
      true,
    ),
  ).rejects.toMatchObject({ code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" });
  expect(writes).toEqual([]);

  const routeNamed = (name: string) => {
    const found = artifact.routes.find((entry) => entry.path === `app/main.ts/${name}`);
    if (found?.handler.kind !== "module") throw new Error(`published ${name} route is absent`);
    return { route: found, handlerId: found.handler.id };
  };
  const statementKinds = () =>
    (guardedPackets as { operation?: { kind?: string } }[]).flatMap((packet) =>
      typeof packet.operation === "object" ? [packet.operation.kind] : [],
    );
  // A remove with no relation names its fields on the delete, which also states it reads the table.
  const removing = routeNamed("removeOne");
  guardedPackets.length = 0;
  await expect(guardedInvoke(removing.route, true, removing.handlerId)).resolves.toEqual({
    title: "paid",
  });
  expect(statementKinds()).toEqual(["delete"]);
  expect(guardedPackets[0]).toMatchObject({
    reach: { reads: ["public.tasks"], writes: ["public.tasks"] },
    operation: {
      kind: "delete",
      targetId: "00000000-0000-8000-8000-000000000001",
      returning: { id: "id", title: "title" },
    },
  });
  // A relation reads while the row still exists, and the delete then returns only the id.
  const removingRelated = routeNamed("removeRelated");
  guardedPackets.length = 0;
  await expect(
    guardedInvoke(removingRelated.route, true, removingRelated.handlerId, [
      ["paid", [{ body: "open" }]],
    ]),
  ).resolves.toEqual({ title: "paid", notes: [{ body: "open" }] });
  expect(statementKinds()).toEqual(["select", "delete"]);
  expect(guardedPackets[1]).toMatchObject({
    reach: { reads: [], writes: ["public.tasks"] },
    operation: { kind: "delete", returning: { id: "id" } },
  });
  // An increment alone has empty values: it still sends a packet, and the stage still writes.
  const increment = routeNamed("incrementPatch");
  guardedPackets.length = 0;
  writes.length = 0;
  await expect(guardedInvoke(increment.route, true, increment.handlerId, [[4]])).resolves.toEqual({
    stock: 4,
  });
  expect(writes).toEqual([
    {
      entity: "counters",
      op: "update",
      targetId: "00000000-0000-8000-8000-000000000002",
      values: {},
      increments: { stock: -1 },
      returning: ["id", "stock"],
    },
  ]);
  expect(guardedPackets[0]).not.toHaveProperty("sql");
  expect(guardedPackets[0]).toMatchObject({
    operation: {
      kind: "update",
      values: {},
      increments: { stock: -1 },
      targetId: "00000000-0000-8000-8000-000000000002",
    },
    reach: { writes: ["public.counters"] },
  });
  expect(guardedPackets[0]).not.toHaveProperty("operation.guard");
  await expect(
    guardedInvoke(increment.route, false, increment.handlerId, [[4]]),
  ).rejects.toMatchObject({
    code: "KST_WRITE_TARGET_STALE",
    repair: {
      params: { op: "update", entity: "counters", id: "00000000-0000-8000-8000-000000000002" },
    },
  });
  // Each row of an updateMany takes the structured path, with no guard.
  const many = routeNamed("incrementMany");
  writes.length = 0;
  await expect(
    guardedInvoke(many.route, true, many.handlerId, [
      ["00000000-0000-8000-8000-000000000002"],
      ["counter2"],
    ]),
  ).resolves.toEqual({ count: 2 });
  expect(writes).toEqual(
    ["00000000-0000-8000-8000-000000000002", "counter2"].map((targetId) => ({
      entity: "counters",
      op: "update",
      targetId,
      values: { label: "topped" },
      increments: { stock: 2 },
      returning: ["id"],
    })),
  );
  await expect(
    guardedInvoke(many.route, false, many.handlerId, [["00000000-0000-8000-8000-000000000002"]]),
  ).rejects.toMatchObject({
    code: "KST_WRITE_TARGET_STALE",
    repair: {
      params: { op: "updateMany", entity: "counters", id: "00000000-0000-8000-8000-000000000002" },
    },
  });

  const nativeRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/nativeProbe",
  );
  if (nativeRoute?.handler.kind !== "module") throw new Error("published native route is absent");
  let nativeSql = "";
  const nativeCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: nativeRoute,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery: (packet) => {
        nativeSql = packet.sql;
        return [["safe"]];
      },
    },
  );
  await expect(
    executor.invoke(imageId, nativeRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: nativeCall,
    }),
  ).resolves.toEqual({ refused: true, rows: [{ title: "safe" }] });
  expect(nativeSql).toContain('select "title" from "tasks"');

  const nestedRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/nestedCteField",
  );
  if (nestedRoute?.handler.kind !== "module")
    throw new Error("published nested CTE route is absent");
  let nestedPacket: ModuleDatabaseQuery | undefined;
  const nestedCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: nestedRoute,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery: (packet) => {
        nestedPacket = packet;
        return [["safe"]];
      },
    },
  );
  await expect(
    executor.invoke(imageId, nestedRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: nestedCall,
    }),
  ).resolves.toEqual([{ title: "safe" }]);
  expect(nestedPacket?.sql).toContain('select "title" from "tasks"');

  const taskEntity = artifact.serverTableEntities["public.tasks"];
  if (taskEntity === undefined) throw new Error("published task table identity is absent");
  for (const exportName of ["ordinaryRelated", "completeRelated", "nativeRelated"]) {
    const relatedRoute = artifact.routes.find(
      (entry) => entry.handler.kind === "module" && entry.path === `app/main.ts/${exportName}`,
    );
    if (relatedRoute?.handler.kind !== "module") {
      throw new Error(`published ${exportName} route is absent`);
    }
    const narrowedRoute = {
      ...relatedRoute,
      envelope: {
        ...relatedRoute.envelope,
        effects: [{ kind: "reads" as const, subject: taskEntity, tier: "entity" as const }],
      },
    };
    let adapterCalls = 0;
    const narrowCall = moduleCapabilityCall(
      {},
      {
        version: artifact.v,
        route: narrowedRoute,
        serverTableEntities: artifact.serverTableEntities,
        collectionGeneration: artifact.serverCollectionFacts.generation,
        databaseQuery: () => {
          adapterCalls += 1;
          return [];
        },
      },
    );
    await expect(
      executor.invoke(imageId, relatedRoute.handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: narrowCall,
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" });
    expect(adapterCalls).toBe(0);
  }

  const completeRoute = artifact.routes.find(
    (entry) => entry.path === "app/main.ts/completeRelated",
  );
  if (completeRoute?.handler.kind !== "module")
    throw new Error("complete relation route is absent");
  const completeQueries: ModuleDatabaseQuery[] = [];
  const completeCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: completeRoute,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery(packet) {
        completeQueries.push(packet);
        return [
          [
            "open",
            [{ id: "note1", taskId: "00000000-0000-8000-8000-000000000001", body: "complete" }],
          ],
        ];
      },
    },
  );
  await expect(
    executor.invoke(imageId, completeRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: completeCall,
    }),
  ).resolves.toEqual([
    {
      title: "open",
      notes: [{ id: "note1", taskId: "00000000-0000-8000-8000-000000000001", body: "complete" }],
    },
  ]);
  // The relation loads inside the one relational statement.
  expect(completeQueries).toHaveLength(1);
  for (const packet of completeQueries)
    expect(packet.reach).toEqual({ reads: ["public.notes", "public.tasks"], writes: [] });

  const cteRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/nativeCte",
  );
  if (cteRoute?.handler.kind !== "module") throw new Error("published CTE route is absent");
  let ctePacket: ModuleDatabaseQuery | undefined;
  const cteCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: cteRoute,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery: (packet) => {
        ctePacket = packet;
        return [["open", 2]];
      },
    },
  );
  await expect(
    executor.invoke(imageId, cteRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: cteCall,
    }),
  ).resolves.toEqual([{ title: "open", n: 2 }]);
  expect(ctePacket?.reach).toEqual({ reads: ["public.tasks"], writes: [] });
  expect(ctePacket?.sql).toMatch(/with "totals" as/i);

  for (const [name, expected] of [
    // An object key named `value` is not a string chunk, so its siblings still count.
    ["nativeValueKey", { reads: ["db.*", "public.tasks"], writes: [] }],
    ["nativeSharedChunks", { reads: ["public.tasks"], writes: [] }],
  ] as const) {
    const route = artifact.routes.find(
      (entry) => entry.handler.kind === "module" && entry.path === `app/main.ts/${name}`,
    );
    if (route?.handler.kind !== "module") throw new Error(`published ${name} route is absent`);
    let packet: ModuleDatabaseQuery | undefined;
    const call = moduleCapabilityCall(
      {},
      {
        version: artifact.v,
        route,
        serverTableEntities: artifact.serverTableEntities,
        collectionGeneration: artifact.serverCollectionFacts.generation,
        databaseQuery: (query) => {
          packet = query;
          return [["open", "body"]];
        },
      },
    );
    await executor.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: call,
    });
    expect(packet?.reach).toEqual(expected);
  }

  const preparedRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/nativePrepared",
  );
  if (preparedRoute?.handler.kind !== "module")
    throw new Error("published prepared route is absent");
  let preparedPacket: ModuleDatabaseQuery | undefined;
  const preparedCall = moduleCapabilityCall(
    {},
    {
      version: artifact.v,
      route: preparedRoute,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: artifact.serverCollectionFacts.generation,
      databaseQuery: (packet) => {
        preparedPacket = packet;
        return [["open"]];
      },
    },
  );
  await expect(
    executor.invoke(imageId, preparedRoute.handler.id, ["open"], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: preparedCall,
    }),
  ).resolves.toEqual([{ title: "open" }]);
  expect(preparedPacket?.reach).toEqual({ reads: ["public.tasks"], writes: [] });
  expect(preparedPacket?.params).toEqual(["open"]);

  for (const [retain, reuse] of [
    ["retainPrepared", "reusePrepared"],
    ["retainCte", "reuseCte"],
  ] as const) {
    const retainRoute = artifact.routes.find(
      (entry) => entry.handler.kind === "module" && entry.path === `app/main.ts/${retain}`,
    );
    const reuseRoute = artifact.routes.find(
      (entry) => entry.handler.kind === "module" && entry.path === `app/main.ts/${reuse}`,
    );
    if (retainRoute?.handler.kind !== "module" || reuseRoute?.handler.kind !== "module") {
      throw new Error(`published ${retain}/${reuse} route is absent`);
    }
    await expect(
      executor.invoke(imageId, retainRoute.handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: () => {
          throw new Error("retention must not dispatch");
        },
      }),
    ).resolves.toBe(true);
    await expect(
      executor.invoke(imageId, reuseRoute.handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: () => {
          throw new Error("cross-request reuse must not dispatch");
        },
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
  }
}, 60_000);

/** Publishes `sources` with their route files' GET handlers and serves them from one Worker. */
async function servedHttpRoutes(
  sources: Readonly<Record<string, string>>,
  defaultCommit?: "autocommit",
  options: {
    readonly contextMode?: "node-async-local" | "explicit-browser";
    /** `admission.effectsAnalysis`; absent is on. */
    readonly effectsAnalysis?: false;
  } = {},
) {
  const roots = Object.keys(sources)
    .filter((path) => path.startsWith("app/routes/"))
    .map((modulePath) => ({ modulePath, localName: "GET" }));
  const pins = { programId: "program:immediate", activationId: "activation:immediate" };
  const project = await deriveProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    {
      artifactPins: pins,
      httpRoots: roots,
      routing: ROUTING,
      ...(defaultCommit === undefined ? {} : { defaultCommit }),
      ...(options.effectsAnalysis === undefined ? {} : { effectsAnalysis: false }),
    },
  );
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing: ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        ROUTING,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: ROUTING,
      ...(defaultCommit === undefined ? {} : { commit: defaultCommit }),
      ...(options.effectsAnalysis === undefined ? {} : { effectsAnalysis: false as const }),
    },
    project,
    tenantId: "collection-worker-immediate",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
    },
    http: { projectScope: "project-immediate", structure: inventory.http },
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: pins,
      runtimePackageMaterialIdentity: "test-runtime-material",
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-collection-immediate-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 10_000,
    ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
  });
  active.push({ executor, root });
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );

  const serve = async (
    path: string,
    immediate: boolean,
    end: (operation: number) => Promise<void> = async () => undefined,
  ): Promise<{ readonly events: readonly string[]; readonly body: Promise<string> }> => {
    const entry = artifact.httpEntries!.entries.find((row) => row.path === path)!;
    const events: string[] = [];
    const databaseQuery = Object.assign(
      async (packet: { readonly method: string }) => {
        events.push("statement");
        // An `execute` statement answers object rows.
        return packet.method === "execute" ? [] : [["open"]];
      },
      {
        collectionOperations: {
          statement: <T>(operation: number, open: boolean, run: () => Promise<T>): Promise<T> => {
            if (open) events.push(`open:${operation}`);
            return run();
          },
          rollback: async (operation: number) => {
            events.push(`rollback:${operation}`);
          },
          end: async (operation: number) => {
            events.push(`end:${operation}`);
            // A slow commit: the handler's next operation must wait for it.
            await new Promise((resolve) => setTimeout(resolve, 20));
            await end(operation);
          },
          transactionOpen: async (transaction: number) => {
            events.push(`begin:${transaction}`);
          },
          transactionCommit: async (transaction: number) => {
            events.push(`commit:${transaction}`);
          },
          transactionRollback: async (transaction: number) => {
            events.push(`discard:${transaction}`);
          },
        },
      },
    );
    const body = executor
      .invokeHttpEntry(
        imageId,
        {
          entryId: entry.entryId,
          method: "GET",
          path: entry.path,
          file: entry.file,
          export: entry.export,
          params: {},
          ...(immediate ? { immediate: true as const } : {}),
          request: { url: `http://karst.test${path}`, method: "GET", headers: [] },
        },
        {
          capabilityCall: moduleCapabilityCall(
            {},
            {
              version: artifact.v,
              route: httpEntryRoute(entry),
              serverTableEntities: artifact.serverTableEntities,
              collectionGeneration: artifact.serverCollectionFacts!.generation,
              databaseQuery,
            },
          ),
        },
      )
      .then((response) => new TextDecoder().decode(response.body.head));
    return { events, body };
  };
  // Operation ordinals count per Worker, so read them relative to the invocation's first.
  // `statements` keeps the native statements, which have no ordinal.
  const boundaries = (events: readonly string[], statements = false) => {
    const rows = events.filter((event) => statements || event !== "statement");
    const first = Number(rows.find((event) => event !== "statement")?.split(":")[1]);
    return rows.map((event) => {
      if (event === "statement") return event;
      const [kind, ordinal] = event.split(":");
      return `${kind}:${Number(ordinal) - first + 1}`;
    });
  };
  return { artifact, serve, boundaries };
}

it("ends each operation of an immediate HTTP entry before the handler continues, and only there", async () => {
  const FIND = `find({ collection: "tasks", select: { title: true } })`;
  const sources: Record<string, string> = {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/tasks.ts": `"use server";
import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });
`,
    "app/routes/api/two.ts": `import { find } from "karst/db";
export async function GET() { await ${FIND}; await ${FIND}; return "two"; }
`,
    "app/routes/api/both.ts": `import { find } from "karst/db";
export async function GET() { await Promise.all([${FIND}, ${FIND}]); return "both"; }
`,
    "app/routes/api/caught.ts": `import { find } from "karst/db";
export async function GET() {
  try { await ${FIND}; return "committed"; }
  catch (error) { return "rejected " + (error as { code?: string }).code; }
}
`,
    "app/routes/api/unawaited.ts": `import { find } from "karst/db";
export async function GET() { void ${FIND}; return "returned"; }
`,
    "app/routes/api/finished.ts": `import { find } from "karst/db";
export async function GET() { const running = ${FIND}; await running; return "finished"; }
`,
    "app/routes/api/grouped.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  const value = await transaction(async () => { await ${FIND}; await ${FIND}; return "grouped"; });
  await ${FIND};
  return value;
}
`,
    "app/routes/api/grouped-empty.ts": `import { transaction } from "karst/db";
export async function GET() { return transaction(async () => "empty"); }
`,
    "app/routes/api/grouped-namespace.ts": `import * as db from "karst/db";
export async function GET() {
  return db.transaction(async () => { await db.find({ collection: "tasks", select: { title: true } }); return "namespace"; });
}
`,
    "app/routes/api/grouped-all.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  // Serialized by the transaction's own queue: a parent queue here would wait for itself.
  await transaction(async () => { await Promise.all([${FIND}, ${FIND}]); });
  return "all";
}
`,
    "app/routes/api/grouped-throws.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  try {
    await transaction(async () => { await ${FIND}; throw new Error("declined"); });
    return "saved";
  } catch (error) {
    return (error as Error).message;
  }
}
`,
    "app/routes/api/grouped-nested.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  return transaction(async () => {
    await ${FIND};
    const inner = await transaction(async () => { await ${FIND}; throw new Error("inner"); }).catch((error) => (error as Error).message);
    await ${FIND};
    return inner;
  });
}
`,
    "app/routes/api/grouped-late.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  let resume = () => {};
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let late: Promise<unknown> = Promise.resolve();
  await transaction(async () => { late = gate.then(() => ${FIND}); });
  resume();
  return late.then(() => "ran", (error) => (error as { code?: string }).code);
}
`,
    "app/routes/api/grouped-running.ts": `import { find, transaction } from "karst/db";
export async function GET() {
  return transaction(async () => { void ${FIND}; return "returned"; }).catch((error) => (error as { code?: string }).code);
}
`,
    "app/routes/api/grouped-unawaited.ts": `import { find, transaction } from "karst/db";
export async function GET() { void transaction(async () => { await ${FIND}; }); return "returned"; }
`,
    "app/routes/api/grouped-callee.ts": `import { transaction } from "karst/db";
import { read } from "../../reads";
export async function GET() { return transaction(async () => { await read(); return "callee"; }); }
`,
    "app/reads.ts": `import { find } from "karst/db";
export async function read() { "use server"; return ${FIND}; }
`,
    "app/routes/api/drizzle-transaction.ts": `import { drizzle } from "karst/db";
export async function GET() {
  try {
    await (drizzle as unknown as { transaction(run: () => Promise<void>): Promise<void> }).transaction(async () => {});
    return "ran";
  } catch (error) {
    return (error as { code?: string }).code;
  }
}
`,
  };
  const { serve, boundaries } = await servedHttpRoutes(sources);

  // Whole-handler: no message beyond the statements.
  const whole = await serve("/api/two", false);
  await expect(whole.body).resolves.toBe("two");
  expect(boundaries(whole.events)).toEqual(["open:1", "open:2"]);

  // Immediate: one end per operation, ordered before the next opens.
  const two = await serve("/api/two", true);
  await expect(two.body).resolves.toBe("two");
  expect(boundaries(two.events)).toEqual(["open:1", "end:1", "open:2", "end:2"]);
  const both = await serve("/api/both", true);
  await expect(both.body).resolves.toBe("both");
  expect(boundaries(both.events)).toEqual(["open:1", "end:1", "open:2", "end:2"]);

  // A failed commit rejects the operation for the handler, with its code.
  const failed = await serve("/api/caught", true, async () => {
    throw Object.assign(new Error("commit failed"), {
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
    });
  });
  await expect(failed.body).resolves.toBe("rejected KST_DATABASE_EXECUTION_FAILED");

  // An operation still running at the return finishes under the request, and the response refuses.
  const unawaited = await serve("/api/unawaited", true);
  await expect(unawaited.body).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
  expect(boundaries(unawaited.events)).toEqual(["open:1", "end:1"]);
  const finished = await serve("/api/finished", true);
  await expect(finished.body).resolves.toBe("finished");

  // The Worker serves the next request after a refusal; its immediate mark did not outlive it.
  const after = await serve("/api/two", false);
  await expect(after.body).resolves.toBe("two");
  expect(boundaries(after.events)).toEqual(["open:1", "open:2"]);

  // Authored transaction. The Worker's messages are the same on both modes, except that an
  // operation outside the transaction ends on an immediate entry and one inside never does.
  for (const immediate of [false, true]) {
    const grouped = await serve("/api/grouped", immediate);
    await expect(grouped.body).resolves.toBe("grouped");
    expect(boundaries(grouped.events)).toEqual([
      "begin:1",
      "open:2",
      "open:3",
      "commit:1",
      "open:4",
      ...(immediate ? ["end:4"] : []),
    ]);
    const empty = await serve("/api/grouped-empty", immediate);
    await expect(empty.body).resolves.toBe("empty");
    expect(boundaries(empty.events)).toEqual(["begin:1", "commit:1"]);
    const namespace = await serve("/api/grouped-namespace", immediate);
    await expect(namespace.body).resolves.toBe("namespace");
    expect(boundaries(namespace.events)).toEqual(["begin:1", "open:2", "commit:1"]);
    const all = await serve("/api/grouped-all", immediate);
    await expect(all.body).resolves.toBe("all");
    expect(boundaries(all.events)).toEqual(["begin:1", "open:2", "open:3", "commit:1"]);
    const threw = await serve("/api/grouped-throws", immediate);
    await expect(threw.body).resolves.toBe("declined");
    expect(boundaries(threw.events)).toEqual(["begin:1", "open:2", "discard:1"]);
    const nested = await serve("/api/grouped-nested", immediate);
    await expect(nested.body).resolves.toBe("inner");
    expect(boundaries(nested.events)).toEqual([
      "begin:1",
      "open:2",
      "begin:3",
      "open:4",
      "discard:3",
      "open:5",
      "commit:1",
    ]);
    // Work the callback left behind reaches a closed scope and writes nothing.
    const late = await serve("/api/grouped-late", immediate);
    await expect(late.body).resolves.toBe("KST_TRANSACTION_WORK_OUTLIVED_CALLBACK");
    expect(boundaries(late.events)).toEqual(["begin:1", "commit:1"]);
    // Work still running at the callback's return finishes, and the group refuses and discards.
    const running = await serve("/api/grouped-running", immediate);
    await expect(running.body).resolves.toBe("KST_TRANSACTION_WORK_OUTLIVED_CALLBACK");
    expect(boundaries(running.events)).toEqual(["begin:1", "open:2", "discard:1"]);
    // A server function called inside the callback runs on its queue, not the one it holds.
    const callee = await serve("/api/grouped-callee", immediate);
    await expect(callee.body).resolves.toBe("callee");
    expect(boundaries(callee.events)).toEqual(["begin:1", "open:2", "commit:1"]);
    const refused = await serve("/api/drizzle-transaction", immediate);
    await expect(refused.body).resolves.toBe("KST_DRIZZLE_TRANSACTION_UNAVAILABLE");
  }
  // On an immediate entry an unawaited transaction drains before the response refuses.
  const unawaitedGroup = await serve("/api/grouped-unawaited", true);
  await expect(unawaitedGroup.body).rejects.toMatchObject({
    code: "KST_CAPABILITY_USED_AFTER_RETURN",
  });
  expect(boundaries(unawaitedGroup.events)).toEqual(["begin:1", "open:2", "commit:1"]);
}, 120_000);

/** Lets other work of the request run first: emitted browser code passes no callable to a timer. */
const YIELD = (turns: number) => "await null; ".repeat(turns);

/** How many delays, in turns, the cases that leave database work running sweep. */
const LEFT_TURNS = 8;

/** Server functions of both modes and the GET routes that call them, for the commit-boundary cases. */
function commitBoundarySources(): Record<string, string> {
  const REMOVE = `removeMany({ collection: "tasks", where: { title: { equals: "x" } } })`;
  const FIND = `find({ collection: "tasks", select: { title: true } })`;
  // Bound first: browser code passes no package value straight into a call.
  const RAW = "const statement = sql`select 1`; await drizzle.execute(statement);";
  const NATIVE = `drizzle.delete(tasks).where(eq(tasks.id, "00000000-0000-4000-8000-000000000001"))`;
  const route = (body: string) =>
    `import { transaction } from "karst/db";
import { ${[...body.matchAll(/callees\.(\w+)/g)].map((match) => match[1]).join(", ")} } from "../../callees";
export async function GET() { ${body.replaceAll("callees.", "")} }
`;
  const caught = (call: string) =>
    `try { return await ${call}; } catch (error) { const failure = error as { code: string; repair: { params: { reason: string } } }; return failure.code + " " + failure.repair.params.reason; }`;
  return {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/tasks.ts": `"use server";
import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });
`,
    "app/callees.ts": `import { drizzle, find, removeMany } from "karst/db";
import { tasks } from "karst/db/schema";
import { eq, sql } from "drizzle-orm";
export async function whole() { "use server"; "use transaction"; await ${REMOVE}; return "whole"; }
export async function kept() { "use server"; "use autocommit"; await ${REMOVE}; return "kept"; }
export async function reader() { "use server"; "use autocommit"; await ${FIND}; return "reader"; }
export async function rawReader() { "use server"; "use autocommit"; ${RAW} return "raw"; }
export async function nativeKept() { "use server"; "use autocommit"; await ${NATIVE}; return "native"; }
export async function wholeCallsKept() { "use server"; "use transaction"; return kept(); }
export async function keptUnawaited() { "use server"; "use autocommit"; void ${REMOVE}; return "sent"; }
export async function caughtLate() {
  "use server"; "use transaction"; const sent = kept();
  await new Promise((resolve) => setTimeout(() => resolve(undefined), 5));
  ${caught("sent")}
}
export async function idle() { "use server"; "use transaction"; ${YIELD(1)} return "idle"; }
export async function late() { "use server"; "use transaction"; ${YIELD(5)} await ${REMOVE}; return "late"; }
export async function nativeLate() {
  "use server"; "use transaction"; ${YIELD(5)} ${RAW} await ${NATIVE}; return "nativeLate";
}
export async function long() {
  "use server"; "use transaction"; await ${REMOVE}; ${YIELD(5)} await ${REMOVE}; return "long";
}
export async function twoThenThrow() {
  "use server"; "use transaction"; await ${REMOVE}; await ${REMOVE}; throw new Error("declined");
}
${Array.from(
  { length: LEFT_TURNS },
  (_, turns) => `export async function leaves${turns}() {
  "use server"; "use transaction"; await ${REMOVE};
  const later = async () => { ${YIELD(turns)} await ${REMOVE}; }; void later(); return "left";
}
export async function leavesNative${turns}() {
  "use server"; "use transaction"; await ${REMOVE};
  const later = async () => { ${YIELD(turns)} await ${NATIVE}; }; void later(); return "left";
}
`,
).join("")}const table = { kept, whole };
export function keptViaClosure() { return table.kept(); }
export function wholeViaClosure() { return table.whole(); }
`,
    "app/routes/api/whole.ts": route(`return callees.whole();`),
    "app/routes/api/kept.ts": route(`return callees.kept();`),
    "app/routes/api/reader.ts": route(`return callees.reader();`),
    "app/routes/api/kept-unawaited.ts": route(`return callees.keptUnawaited();`),
    "app/routes/api/caught-late.ts": route(`return callees.caughtLate();`),
    "app/routes/api/grouped-caught-left.ts": route(
      `return transaction(async () => { try { await callees.kept(); } catch {} void callees.whole(); return "left"; });`,
    ),
    "app/routes/api/raw.ts": route(caught(`callees.rawReader()`)),
    "app/routes/api/native.ts": route(caught(`callees.nativeKept()`)),
    "app/routes/api/grouped-kept.ts": route(
      `return transaction(async () => { ${caught("callees.kept()")} });`,
    ),
    "app/routes/api/grouped-whole.ts": route(`return transaction(async () => callees.whole());`),
    "app/routes/api/whole-kept.ts": route(caught(`callees.wholeCallsKept()`)),
    "app/routes/api/idle.ts": route(`return callees.idle();`),
    "app/routes/api/lazy.ts": route(
      `const both = await Promise.all([callees.late(), callees.kept()]); return both[0] + " " + both[1];`,
    ),
    "app/routes/api/native-lazy.ts": route(
      `const both = await Promise.all([callees.nativeLate(), callees.kept()]); return both[0] + " " + both[1];`,
    ),
    "app/routes/api/held.ts": route(
      `const both = await Promise.all([callees.long(), (async () => { ${YIELD(2)} return callees.kept(); })()]); return both[0] + " " + both[1];`,
    ),
    "app/routes/api/throws.ts": route(`return callees.twoThenThrow();`),
    ...Object.fromEntries(
      Array.from({ length: LEFT_TURNS }, (_, turns) => [
        [`app/routes/api/leaves-${turns}.ts`, route(`return callees.leaves${turns}();`)],
        [
          `app/routes/api/leaves-native-${turns}.ts`,
          route(`return callees.leavesNative${turns}();`),
        ],
      ]).flat(),
    ),
    "app/routes/api/closure-kept.ts": route(
      `return transaction(async () => { ${caught("callees.keptViaClosure()")} });`,
    ),
    "app/routes/api/closure-whole.ts": route(`return callees.wholeViaClosure();`),
  };
}

it.each([
  ["node-async-local", "on"],
  ["explicit-browser", "on"],
  ["node-async-local", "off"],
  ["explicit-browser", "off"],
] as const)(
  "a direct call follows the callee's commit mode, decided by what it does (%s, effects analysis %s)",
  async (contextMode, analysis) => {
    const { serve, boundaries } = await servedHttpRoutes(commitBoundarySources(), undefined, {
      contextMode,
      ...(analysis === "off" ? { effectsAnalysis: false as const } : {}),
    });
    const REFUSED = "KST_COMMIT_MODE_CONFLICT immediate-inside-transaction";

    // From an immediate caller: a whole-handler callee opens its own transaction.
    const whole = await serve("/api/whole", true);
    await expect(whole.body).resolves.toBe("whole");
    expect(boundaries(whole.events)).toEqual(["begin:1", "open:2", "commit:1"]);
    // An immediate callee stays immediate.
    const kept = await serve("/api/kept", true);
    await expect(kept.body).resolves.toBe("kept");
    expect(boundaries(kept.events)).toEqual(["open:1", "end:1"]);

    // An immediate callee in a whole-handler request runs there, and refuses at its first write:
    // removeMany's read ran in the caller's transaction, and its operation rolled back.
    const wholeCaller = await serve("/api/kept", false);
    await expect(wholeCaller.body).rejects.toMatchObject({
      code: "KST_COMMIT_MODE_CONFLICT",
      repair: { id: "fix-commit-directive", params: { reason: "immediate-inside-transaction" } },
    });
    expect(boundaries(wholeCaller.events)).toEqual(["open:1", "rollback:1"]);
    // Unawaited, the refused write still ends its request refused, and writes nothing.
    const unawaited = await serve("/api/kept-unawaited", false);
    await expect(unawaited.body).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
    expect(boundaries(unawaited.events)).toEqual(["open:1", "rollback:1"]);
    // Caught after it was reported unhandled, a refusal is still the code's own choice.
    await expect((await serve("/api/caught-late", false)).body).resolves.toBe(REFUSED);
    // A caught refusal is not why a transaction that left other work running rolled back.
    await expect((await serve("/api/grouped-caught-left", true)).body).rejects.toMatchObject({
      code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
    });
    // A function that only reads runs in any transaction.
    const reader = await serve("/api/reader", false);
    await expect(reader.body).resolves.toBe("reader");
    expect(boundaries(reader.events)).toEqual(["open:1"]);
    // `execute` counts as a write even when it reads, and so does a native builder write. Neither
    // reached the database.
    const raw = await serve("/api/raw", false);
    await expect(raw.body).resolves.toBe(REFUSED);
    expect(raw.events).toEqual([]);
    const native = await serve("/api/native", false);
    await expect(native.body).resolves.toBe(REFUSED);
    expect(native.events).toEqual([]);
    // So does a transaction callback on an immediate caller, and a whole-handler callee between.
    const grouped = await serve("/api/grouped-kept", true);
    await expect(grouped.body).resolves.toBe(REFUSED);
    expect(boundaries(grouped.events)).toEqual(["begin:1", "open:2", "rollback:2", "commit:1"]);
    const between = await serve("/api/whole-kept", true);
    await expect(between.body).resolves.toBe(REFUSED);
    // A whole-handler callee nests inside a transaction callback.
    const nested = await serve("/api/grouped-whole", true);
    await expect(nested.body).resolves.toBe("whole");
    expect(boundaries(nested.events)).toEqual([
      "begin:1",
      "begin:2",
      "open:3",
      "commit:2",
      "commit:1",
    ]);

    // A whole-handler callee opens at its first database call: none without one, and immediate
    // work of the caller that reaches the database first commits before it.
    const idle = await serve("/api/idle", true);
    await expect(idle.body).resolves.toBe("idle");
    expect(idle.events).toEqual([]);
    const lazy = await serve("/api/lazy", true);
    await expect(lazy.body).resolves.toBe("late kept");
    expect(boundaries(lazy.events)).toEqual(["open:1", "end:1", "begin:2", "open:3", "commit:2"]);
    // `execute` and a native write open it too.
    const nativeLazy = await serve("/api/native-lazy", true);
    await expect(nativeLazy.body).resolves.toBe("nativeLate kept");
    expect(boundaries(nativeLazy.events, true)).toEqual([
      "open:1",
      "statement",
      "statement",
      "end:1",
      "begin:2",
      "statement",
      "statement",
      "commit:2",
    ]);
    // Once open it holds the caller's queue: immediate work started meanwhile waits for its commit,
    // so on a one-session engine it never runs inside the callee's transaction.
    const held = await serve("/api/held", true);
    await expect(held.body).resolves.toBe("long kept");
    expect(boundaries(held.events)).toEqual([
      "begin:1",
      "open:2",
      "open:3",
      "commit:1",
      "open:4",
      "end:4",
    ]);
    // A callee that throws after two writes discards both.
    const throws = await serve("/api/throws", true);
    await expect(throws.body).rejects.toThrow("declined");
    expect(boundaries(throws.events)).toEqual(["begin:1", "open:2", "open:3", "discard:1"]);
    // Work a callee leaves running, a collection operation or a native statement, either finishes
    // inside its transaction, which then rolls back and refuses, or starts after the transaction
    // ended and refuses: it never reaches the database after the commit.
    let rolledBack = 0;
    for (let turns = 0; turns < LEFT_TURNS; turns += 1) {
      for (const name of [`leaves-${turns}`, `leaves-native-${turns}`]) {
        const left = await serve(`/api/${name}`, true);
        const outcome = await left.body.then(
          (body) => body,
          (error: { code?: string }) => error.code,
        );
        // Let work the callee left finish or refuse before reading what reached the database.
        await new Promise((settled) => setTimeout(settled, 20));
        const events = boundaries(left.events, true);
        if (outcome === "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK") {
          rolledBack += 1;
          expect(events.at(-1), name).toBe("discard:1");
        } else {
          // Committed: only the awaited removal ran; the left work refused without a statement.
          expect(outcome, name).toBe("left");
          expect(events, name).toEqual(["begin:1", "open:2", "statement", "statement", "commit:1"]);
        }
      }
    }
    expect(rolledBack).toBeGreaterThan(0);

    // Reached through a closure, a server function keeps its own mode.
    const closureKept = await serve("/api/closure-kept", true);
    await expect(closureKept.body).resolves.toBe(REFUSED);
    const closureWhole = await serve("/api/closure-whole", true);
    await expect(closureWhole.body).resolves.toBe("whole");
    expect(boundaries(closureWhole.events)).toEqual(["begin:1", "open:2", "commit:1"]);
  },
  120_000,
);

it.each(["node-async-local", "explicit-browser"] as const)(
  "an inline server function no top-level const binds keeps its mode where it is written (%s)",
  async (contextMode) => {
    const REMOVE = `removeMany({ collection: "tasks", where: { title: { equals: "x" } } })`;
    const FIND = `find({ collection: "tasks", select: { title: true } })`;
    const sources: Record<string, string> = {
      "app/main.tsx": "export function App() { return <main />; }\n",
      "app/tasks.ts": `"use server";
import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });
`,
      "app/callees.ts": `import { find, removeMany } from "karst/db";
export async function kept() { "use server"; "use autocommit"; await ${REMOVE}; return "kept"; }
export const holder = { run: async () => { "use server"; "use autocommit"; await ${REMOVE}; return "held"; } };
export function make() { return async () => { "use server"; "use autocommit"; await ${REMOVE}; return "made"; }; }
export async function held() { "use server"; "use transaction"; await ${FIND}; return holder.run(); }
export async function made() { "use server"; "use transaction"; await ${FIND}; return make()(); }
`,
      "app/routes/api/held.ts": `import { held } from "../../callees";
export async function GET() { return held(); }
`,
      "app/routes/api/made.ts": `import { made } from "../../callees";
export async function GET() { return made(); }
`,
    };
    // With effects analysis on, publication refuses an immediate inline function that a caller in
    // another mode reaches (KST_COMMIT_MODE_CONFLICT nested-inline); off mode leaves it to the run time.
    const { serve, boundaries } = await servedHttpRoutes(sources, undefined, {
      contextMode,
      effectsAnalysis: false,
    });
    for (const name of ["held", "made"]) {
      // In the request's transaction, and in the one its caller opened from an immediate request.
      const refused = await serve(`/api/${name}`, false);
      await expect(refused.body).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      expect(boundaries(refused.events)).toEqual(["open:1", "open:2", "rollback:2"]);
      const nested = await serve(`/api/${name}`, true);
      await expect(nested.body).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      expect(boundaries(nested.events)).toEqual([
        "begin:1",
        "open:2",
        "open:3",
        "rollback:3",
        "discard:1",
      ]);
    }
  },
  120_000,
);
