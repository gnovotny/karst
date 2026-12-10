/**
 * Schema revisions (`docs/specs/execution.md`, In-place server module re-import): an interpreted
 * server successor whose execution differs from the Worker's only in its generated collection
 * schema updates the running interpreter instance in place and swaps the Worker's collection
 * schema in the same Worker turn. A provisional update swaps its schema the same way and an abort
 * assigns the saved one back, spending no re-import slot. Collection packets are recorded by a
 * capability call stub; the host's checks of them are `module-database` tests.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  ModuleExecutor,
  type ModuleExecutionDisposition,
  type ModuleExecutorOptions,
} from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf, nfArtifact } from "./fixtures/nf.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import { nativeImage, tappedWorkerFactory } from "./fixtures/server-reimport.js";

const TENANT = "tenant-schema-revision";
const NOW_MS = 1_577_836_800_000;

const SCHEMA_A =
  'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n';
const SCHEMA_B = `${SCHEMA_A}export const Note = collection("note", { body: { type: "text" } });\n`;
/** `hit` counts in module state; `tasks` reads the `task` collection. */
const MAIN = `"use server";
import { find } from "karst/db";
let visits = 0;
export function hit() { visits += 1; return visits; }
export async function tasks() { return JSON.stringify(await find({ collection: "task", select: { id: true, title: true }, limit: null })); }
`;
const NOTES = `"use server";
import { find } from "karst/db";
export async function notes() { return JSON.stringify(await find({ collection: "note", select: { id: true, body: true }, limit: null })); }
`;
const A_SOURCES = { "app/main.tsx": MAIN, "app/schema.ts": SCHEMA_A };
/** Stage 0's E1 shape: a collection and the module that uses it. */
const B_SOURCES = { "app/main.tsx": MAIN, "app/schema.ts": SCHEMA_B, "app/notes.tsx": NOTES };
const PROGRAM = `import { find } from "karst/db";
export async function listTask() { "use server"; return JSON.stringify(await find({ collection: "task", select: { id: true, title: true }, limit: null })); }
`;

let version = 0;
async function image(sources: Readonly<Record<string, string>>) {
  version += 1;
  const artifact = await nfArtifact({
    v: `schema-revision-${version}`,
    tenantId: TENANT,
    source: sources["app/main.tsx"]!,
    additionalSources: Object.entries(sources)
      .filter(([path]) => path !== "app/main.tsx")
      .map(([path, source]) => ({ path, source })),
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  return {
    artifact,
    imageId,
    selected,
    interpreted: interpretedRecordOf(artifact)!,
    generation: artifact.serverCollectionFacts!.generation,
    routeId: (path: string) => interpretedRouteOf(artifact, path).handler.id,
    /** The program fixture's view of the image's application files (`nfArtifact`'s carrier path). */
    appFiles: Object.entries(sources).map(([path, source]) => ({
      path: path === "app/main.tsx" ? "app/linked.tsx" : path,
      source,
    })),
  };
}
type Image = Awaited<ReturnType<typeof image>>;

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
afterEach(async () => {
  for (const executor of executors.splice(0)) {
    await executor.closeProgram();
    await executor.disposeAll();
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function executorOf(options: Partial<ModuleExecutorOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "karst-schema-revision-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: TENANT,
    deadlineMs: 4_000,
    databaseEngine: "sqlite",
    ...options,
  });
  executors.push(executor);
  return executor;
}

const args = (target: Image, serverModules = target.artifact.serverModules) =>
  [
    target.imageId,
    serverModules,
    target.artifact.routes,
    target.artifact.serverPackages ?? [],
    target.artifact.v,
    target.interpreted,
    target.selected,
  ] as const;

/** A disposition of an image with server code: it names its Worker's instance. */
function live(disposition: ModuleExecutionDisposition) {
  if (disposition.kind === "none") throw new Error("the image has no Worker");
  return disposition;
}

const publish = async (executor: ModuleExecutor, target: Image, predecessor?: Image) =>
  live(await executor.activateVersion(...args(target), predecessor?.imageId));

/** The collection packets a call sends, recorded; each answers no rows. */
function recorder() {
  const packets: { readonly generation: unknown; readonly sql: unknown }[] = [];
  return {
    packets,
    capabilityCall: (_path: readonly string[], packet: readonly unknown[]) => {
      const query = packet[0] as { collectionGeneration?: unknown; sql?: unknown };
      packets.push({ generation: query.collectionGeneration, sql: query.sql });
      return { rows: [] };
    },
  };
}

const call = (
  executor: ModuleExecutor,
  target: Image,
  route: string,
  capabilityCall?: (path: readonly string[], args: readonly unknown[]) => unknown,
) =>
  executor.invoke(target.imageId, target.routeId(route), [], {
    event: { url: "http://karst.test/_server", method: "POST", headers: [] },
    nowMs: NOW_MS,
    ...(capabilityCall === undefined ? {} : { capabilityCall }),
  });

/** Work counters with one of `prefixes` that `run` counted in this thread, and every mark's name. */
async function counted<T>(
  run: () => Promise<T>,
  prefixes: readonly string[] = ["server-host.schema-update.", "server-host.reimport."],
): Promise<{
  readonly value: T;
  readonly counts: Readonly<Record<string, number>>;
  readonly marks: readonly string[];
}> {
  const counts: Record<string, number> = {};
  const marks: string[] = [];
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      if (prefixes.some((prefix) => name.startsWith(prefix)))
        counts[name] = (counts[name] ?? 0) + amount;
    },
    span: () => undefined,
    mark: (name: string) => marks.push(name),
  };
  try {
    return { value: await run(), counts, marks };
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

/**
 * A Worker factory that delays each `interpreted-apply` by `delayMs`; `posted` resolves when the
 * parent posts one, so the publication's hold is set and its program check made.
 */
function delayedApply(delayMs: number) {
  let posted!: () => void;
  const applyPosted = new Promise<void>((resolve) => {
    posted = resolve;
  });
  return {
    applyPosted,
    workerFactory: tappedWorkerFactory((message) => {
      if (message.type !== "interpreted-apply") return "pass";
      posted();
      return { delayMs };
    }),
  };
}

/** What a program activation binds, without its per-activation ids. */
const bound = (active: Awaited<ReturnType<ModuleExecutor["activateProgram"]>>) => ({
  binding: active.binding,
  sourceReleaseImageId: active.sourceReleaseImageId,
  pinnedReleaseImageId: active.pinnedReleaseImageId,
  entryIds: active.entryIds,
  querySourceIds: active.querySourceIds,
});

async function programOf(source: Image) {
  return await programServerSuccessor({
    selected: source.selected,
    appFiles: source.appFiles,
    programPath: "karst-programs/tasks/Main.tsx",
    programSource: PROGRAM,
    live: [],
  });
}

describe("schema revision", () => {
  it.each(["sqlite", "postgres"] as const)(
    "a schema-only change updates the running Worker in place on %s; it then reads as a fresh generation of the successor, and a call held under the predecessor refuses KST_SERVER_OPERATION_IDENTITY_REFUSED",
    async (databaseEngine) => {
      const a = await image(A_SOURCES);
      const b = await image(B_SOURCES);
      expect(b.generation).not.toBe(a.generation);
      const tap = delayedApply(100);
      const executor = await executorOf({ databaseEngine, workerFactory: tap.workerFactory });
      const booted = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toBe(1);
      const before = recorder();
      await call(executor, a, "tasks", before.capabilityCall);
      expect(before.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);

      const { value, counts } = await counted(async () => {
        const prepared = await executor.prepareVersion(...args(b), a.imageId);
        const publication = prepared.publish();
        // The publication holds new interpreted calls from before the apply until its answer; this
        // one, made under A once the apply is posted, waits for it.
        await tap.applyPosted;
        const held = call(executor, a, "hit").then(
          () => "ran",
          (error: unknown) => error,
        );
        return { publication: live(await publication), held: await held };
      });
      expect(value.publication).toEqual({
        kind: "updated",
        serverExecutionImageId: expect.not.stringMatching(booted.serverExecutionImageId),
        instanceId: booted.instanceId,
        interpreterInstanceId: booted.interpreterInstanceId,
      });
      expect(value.held).toMatchObject({ code: "KST_SERVER_OPERATION_IDENTITY_REFUSED" });
      expect(counts).toEqual({
        "server-host.reimport.ineligible.interpreted-changed": 1,
        "server-host.schema-update.prepared": 1,
        "server-host.schema-update.applied": 1,
      });
      // Module state is kept; a later call under A refuses too.
      await expect(call(executor, b, "hit")).resolves.toBe(2);
      await expect(call(executor, a, "tasks")).rejects.toMatchObject({
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      });

      const swapped = recorder();
      await call(executor, b, "tasks", swapped.capabilityCall);
      await call(executor, b, "notes", swapped.capabilityCall);
      const fresh = recorder();
      const freshExecutor = await executorOf({ databaseEngine });
      expect(await publish(freshExecutor, b)).toMatchObject({
        kind: "created",
        serverExecutionImageId: value.publication.serverExecutionImageId,
      });
      await call(freshExecutor, b, "tasks", fresh.capabilityCall);
      await call(freshExecutor, b, "notes", fresh.capabilityCall);
      expect(swapped.packets).toEqual(fresh.packets);
      expect(swapped.packets.map((packet) => packet.generation)).toEqual([
        b.generation,
        b.generation,
      ]);
      expect(swapped.packets[1]!.sql).toMatch(/from "note"/u);
      // The swapped Worker serves B's descriptor and entry ids as a fresh generation of B does.
      const program = (await programOf(b)).bytes;
      const swappedProgram = await executor.activateProgram(program);
      const freshProgram = await freshExecutor.activateProgram(program);
      expect(bound(swappedProgram)).toEqual(bound(freshProgram));
      expect(bound(swappedProgram)).toMatchObject({
        binding: "exact",
        pinnedReleaseImageId: b.imageId,
      });
      await executor.retireProgram(swappedProgram.activationId);
      await freshExecutor.retireProgram(freshProgram.activationId);
    },
  );

  it("a program activation started while the apply waits binds after the swap: one pinned to the predecessor refuses KST_PROGRAM_SOURCE_IMAGE_UNPROVEN", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    // The apply reaches the Worker 300 ms after the parent posts it.
    const tap = delayedApply(300);
    const executor = await executorOf({ workerFactory: tap.workerFactory });
    await publish(executor, a);
    const program = (await programOf(a)).bytes;
    const prepared = await executor.prepareVersion(...args(b), a.imageId);
    const publication = prepared.publish();
    await tap.applyPosted;
    const activation = executor.activateProgram(program);
    await expect(publication).resolves.toMatchObject({ kind: "updated" });
    await expect(activation).rejects.toMatchObject({
      code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN",
      repair: { params: { reason: "unproved-image-alias" } },
    });
    expect(executor.programActivations()).toEqual([]);
  });

  it("a program pinned to the successor binds its served descriptor after the swap; one pinned to the predecessor refuses KST_PROGRAM_SOURCE_IMAGE_UNPROVEN", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf();
    await publish(executor, a);
    await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    // A database program on A would run B's schema under A's generation, which the host refuses.
    await expect(executor.activateProgram((await programOf(a)).bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN",
      repair: { params: { reason: "unproved-image-alias" } },
    });
    // B's descriptor verifies through the revision's module table.
    const active = await executor.activateProgram((await programOf(b)).bytes);
    expect(active).toMatchObject({ binding: "exact", sourceReleaseImageId: b.imageId });
    const packets = recorder();
    await executor.invokeProgram(active.activationId, active.entryIds[0]!, [], {
      nowMs: 1,
      capabilityCall: async (path, values) => packets.capabilityCall(path, values),
    });
    expect(packets.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
    await executor.retireProgram(active.activationId);
  });

  it("a live program activation keeps the predecessor's schema: the successor takes a new Worker", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    const active = await executor.activateProgram((await programOf(a)).bytes);
    const { value, counts } = await counted(() => publish(executor, b, a));
    expect(value).toMatchObject({
      kind: "created",
      stateReset: {
        code: "KST_SERVER_STATE_RESET",
        reason: "execution-image-changed",
        message: expect.stringContaining("no schema revision: program-live"),
      },
    });
    expect(value.instanceId).not.toBe(booted.instanceId);
    expect(counts["server-host.schema-update.ineligible.program-live"]).toBe(1);
    await executor.retireProgram(active.activationId);
  });

  it("a SQLite schema revision imports no module", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    // The revision's copy would throw if it were imported.
    const unimportable = {
      ...b.artifact.serverModules,
      "__karst/db-schema.js": 'throw new Error("the schema copy was imported");\n',
    };
    await expect(
      executor.activateVersion(...args(b, unimportable), a.imageId),
    ).resolves.toMatchObject({ kind: "updated", instanceId: booted.instanceId });
    const swapped = recorder();
    await call(executor, b, "notes", swapped.capabilityCall);
    expect(swapped.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
  });

  it("a KST_SERVER_MODULE_INIT_FAILED apply leaves the schema unswapped and the predecessor serving; a later successor swaps it", async () => {
    const a = await image(A_SOURCES);
    const failing = await image({
      ...B_SOURCES,
      "app/notes.tsx": `${NOTES}const limit: number = JSON.parse("not json");\nexport function cap() { return limit; }\n`,
    });
    const b = await image(B_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    await expect(publish(executor, failing, a)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_INIT_FAILED",
    });
    await expect(call(executor, a, "hit")).resolves.toBe(2);
    const kept = recorder();
    await call(executor, a, "tasks", kept.capabilityCall);
    expect(kept.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);
    // The failed revision was discarded: the next one prepares and swaps as revision 2.
    const { value, counts } = await counted(() => publish(executor, b, a));
    expect(value).toMatchObject({ kind: "updated", instanceId: booted.instanceId });
    expect(counts["server-host.schema-update.applied"]).toBe(1);
    await expect(call(executor, b, "hit")).resolves.toBe(3);
  });

  it("a swap that throws after the interpreted commit retires the Worker; the successor serves from a new one", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf({ schemaSwapFault: () => true });
    const booted = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    const { value, counts } = await counted(() => publish(executor, b, a));
    expect(value).toMatchObject({
      kind: "created",
      stateReset: { code: "KST_SERVER_STATE_RESET", reason: "execution-image-changed" },
    });
    expect(value.instanceId).not.toBe(booted.instanceId);
    expect(counts["server-host.schema-update.fallback.apply-failed"]).toBe(1);
    expect(counts["server-host.schema-update.applied"] ?? 0).toBe(0);
    await expect(call(executor, b, "hit")).resolves.toBe(1);
    const fresh = recorder();
    await call(executor, b, "notes", fresh.capabilityCall);
    expect(fresh.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
  });
});

/** Every field kind, read whole: the packets show each column the tables build. */
const SCHEMA_K = `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text" } });
export const Item = collection("item", { label: { type: "text" }, size: { type: "number" }, open: { type: "boolean" }, at: { type: "date" }, doc: { type: "json" }, status: { type: "enum", values: ["a", "b"] }, task: { type: "relationship", collection: "task" }, file: { type: "blob" } });
`;
const ITEMS = `"use server";
import { find } from "karst/db";
export async function items() { return JSON.stringify(await find({ collection: "item", select: { id: true, label: true, size: true, open: true, at: true, doc: true, status: true, task: true, file: true }, where: { status: { equals: "a" } }, limit: 5 })); }
`;
const K1_SOURCES = { "app/main.tsx": MAIN, "app/schema.ts": SCHEMA_K, "app/items.tsx": ITEMS };
const K2_SOURCES = {
  ...K1_SOURCES,
  "app/schema.ts": `${SCHEMA_K}export const Note = collection("note", { body: { type: "text" } });\n`,
  "app/notes.tsx": NOTES,
};

const STALE = { code: "KST_SERVER_OPERATION_IDENTITY_REFUSED" };

/** A call to `target`'s route `route`, admitted under the alias `key` (a provisional key). */
const callAs = (
  executor: ModuleExecutor,
  key: string,
  target: Image,
  route: string,
  capabilityCall?: (path: readonly string[], args: readonly unknown[]) => unknown,
) => call(executor, { ...target, imageId: key as Image["imageId"] }, route, capabilityCall);

let previews = 0;
/**
 * Prepare `target` as a provisional update of the generation serving `saved` under a fresh
 * provisional key; its schema, if it changes one, is a preview revision.
 */
type Previewed = Pick<Image, "artifact" | "selected"> & { readonly imageId: string };
async function previewOf(
  executor: ModuleExecutor,
  saved: Previewed,
  target: Previewed,
  onEnded: (key: string, reason: string, activationImageKey?: string) => void = () => {
    throw new Error("the executor ended the preview on its own");
  },
) {
  const input = provisionalInput(saved, target, onEnded);
  const prepared = await executor.prepareProvisional(input);
  if ("refused" in prepared) throw new Error(`the preview did not prepare: ${prepared.reason}`);
  return { key: input.provisionalKey, prepared };
}

/** `prepareProvisional`'s input for `target` against `saved`, under a fresh provisional key. */
function provisionalInput(
  saved: Previewed,
  target: Previewed,
  onEnded: (key: string, reason: string, activationImageKey?: string) => void = () => {
    throw new Error("the executor ended the preview on its own");
  },
) {
  previews += 1;
  return {
    provisionalKey: `preview:1:${previews}`,
    savedKey: saved.imageId,
    savedRecordId: saved.artifact.serverRecordId!,
    serverModules: target.artifact.serverModules,
    routes: target.artifact.routes,
    serverPackages: target.artifact.serverPackages ?? [],
    logicalVersion: target.artifact.v,
    interpreted: interpretedRecordOf(target.artifact)!,
    selectedArtifact: target.selected,
    fallback: {
      serverModules: saved.artifact.serverModules,
      routes: saved.artifact.routes,
      serverPackages: saved.artifact.serverPackages ?? [],
      logicalVersion: saved.artifact.v,
      interpreted: interpretedRecordOf(saved.artifact)!,
      selectedArtifact: saved.selected,
    },
    onEnded,
  };
}

/** The revision ids written as directories under an executor's artifact root. */
const revisionDirectories = async (root: string) =>
  (await readdir(root, { recursive: true }))
    .map((path) => /__karst\/reimport\/(\d+)$/u.exec(path)?.[1])
    .filter((revision) => revision !== undefined);

describe("provisional schema swap", () => {
  it.each(["sqlite", "postgres"] as const)(
    "a provisional swap and its abort restore the saved schema on %s: packets before and after equal a fresh generation's and no re-import slot is spent",
    async (databaseEngine) => {
      const a = await image(A_SOURCES);
      const b = await image(B_SOURCES);
      const executor = await executorOf({ databaseEngine });
      const root = roots.at(-1)!;
      const booted = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toBe(1);
      const before = recorder();
      await call(executor, a, "tasks", before.capabilityCall);

      // More pairs than the generation's 32 re-import slots.
      for (let pair = 0; pair < 40; pair += 1) {
        const { key, prepared } = await previewOf(executor, a, b);
        await expect(prepared.apply()).resolves.toBe("applied");
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        await executor.disposeVersion(key);
      }
      expect(await revisionDirectories(root)).toEqual([]);

      // Module state of an unchanged declaration is kept; the saved schema reads as before.
      await expect(call(executor, a, "hit")).resolves.toBe(2);
      const after = recorder();
      await call(executor, a, "tasks", after.capabilityCall);
      const fresh = recorder();
      const freshExecutor = await executorOf({ databaseEngine });
      await publish(freshExecutor, a);
      await call(freshExecutor, a, "tasks", fresh.capabilityCall);
      expect(before.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);
      expect(after.packets).toEqual(before.packets);
      expect(after.packets).toEqual(fresh.packets);

      // A saved schema-only successor still swaps in place, taking the first slot.
      const { value, counts } = await counted(() => publish(executor, b, a));
      expect(value).toMatchObject({ kind: "updated", instanceId: booted.instanceId });
      expect(counts).toEqual({
        "server-host.reimport.ineligible.interpreted-changed": 1,
        "server-host.schema-update.prepared": 1,
        "server-host.schema-update.applied": 1,
      });
      // The saved revision takes the next id after the 40 previews'.
      expect(await revisionDirectories(root)).toEqual(["41"]);
      const swapped = recorder();
      await call(executor, b, "notes", swapped.capabilityCall);
      expect(swapped.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
    },
  );

  it.each(["sqlite", "postgres"] as const)(
    "on %s a call admitted under the aborted key refuses KST_SERVER_OPERATION_IDENTITY_REFUSED; a saved-image call during the schema preview refuses KST_SERVER_OPERATION_IDENTITY_REFUSED; a call held by the abort's hold runs on the saved record after the abort",
    async (databaseEngine) => {
      const a = await image(A_SOURCES);
      const b = await image(B_SOURCES);
      let abortPosted!: () => void;
      const posted = new Promise<void>((resolve) => {
        abortPosted = resolve;
      });
      const executor = await executorOf({
        databaseEngine,
        workerFactory: tappedWorkerFactory((message) => {
          if (message.type !== "interpreted-abort") return "pass";
          abortPosted();
          return { delayMs: 100 };
        }),
      });
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toBe(1);
      const { key, prepared } = await previewOf(executor, a, b);
      await expect(prepared.apply()).resolves.toBe("applied");
      // Under the preview the candidate runs with its schema.
      const previewed = recorder();
      await expect(callAs(executor, key, a, "hit")).resolves.toBe(2);
      await callAs(executor, key, a, "tasks", previewed.capabilityCall);
      expect(previewed.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
      // A call under the saved image runs nothing.
      await expect(call(executor, a, "hit")).rejects.toMatchObject(STALE);

      const aborting = executor.abortProvisional(key);
      await posted;
      const held = recorder();
      const heldCall = call(executor, a, "tasks", held.capabilityCall);
      await expect(aborting).resolves.toEqual({ kind: "aborted" });
      await heldCall;
      expect(held.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);
      await expect(call(executor, a, "hit")).resolves.toBe(3);
      // The aborted key: stale, never malformed, never run on the saved record.
      await expect(callAs(executor, key, a, "hit")).rejects.toMatchObject(STALE);
      await expect(call(executor, a, "hit")).resolves.toBe(4);
    },
  );

  it("the provisional schema imports no module on either engine; a saved revision on Postgres still imports", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    // The saved revision's copy would throw if it were imported.
    const unimportable = {
      ...b.artifact.serverModules,
      "__karst/db-schema.js": 'throw new Error("the schema copy was imported");\n',
    };
    for (const databaseEngine of ["sqlite", "postgres"] as const) {
      const executor = await executorOf({ databaseEngine });
      const root = roots.at(-1)!;
      await publish(executor, a);
      // The preview writes no copy: an import would find the saved schema module, whose tables
      // disagree with the preview's projection, and the prepare would refuse.
      const { key, prepared } = await previewOf(executor, a, b);
      await expect(prepared.apply()).resolves.toBe("applied");
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      expect(await revisionDirectories(root)).toEqual([]);
      const { counts } = await counted(() =>
        executor.activateVersion(...args(b, unimportable), a.imageId).catch(() => undefined),
      );
      if (databaseEngine === "sqlite") expect(counts["server-host.schema-update.applied"]).toBe(1);
      else expect(counts["server-host.schema-update.fallback.prepare-refused"]).toBe(1);
      // The saved revision takes the next id (the preview took 1) and writes its directory; the
      // preview's has none.
      expect(await revisionDirectories(root)).toEqual(["2"]);
    }
  });

  it("the Postgres facts tables produce the packets the generated module's tables produce", async () => {
    const k1 = await image(K1_SOURCES);
    const k2 = await image(K2_SOURCES);
    const executor = await executorOf({ databaseEngine: "postgres" });
    await publish(executor, k1);
    const { key, prepared } = await previewOf(executor, k1, k2);
    await expect(prepared.apply()).resolves.toBe("applied");
    const previewed = recorder();
    await callAs(executor, key, k1, "tasks", previewed.capabilityCall);
    await callAs(executor, key, k1, "items", previewed.capabilityCall);
    const freshExecutor = await executorOf({ databaseEngine: "postgres" });
    await publish(freshExecutor, k2);
    const fresh = recorder();
    await call(freshExecutor, k2, "tasks", fresh.capabilityCall);
    await call(freshExecutor, k2, "items", fresh.capabilityCall);
    expect(previewed.packets).toEqual(fresh.packets);
    expect(fresh.packets.map((packet) => packet.generation)).toEqual([
      k2.generation,
      k2.generation,
    ]);
    expect(fresh.packets[1]!.sql).toMatch(/from "item"/u);
  });

  it("a save during a schema preview's prepare round trip waits for both discards and updates in place", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    let armed = false;
    const workers: string[] = [];
    const executor = await executorOf({
      onWorkerCreated: (id) => workers.push(id),
      workerFactory: tappedWorkerFactory((message) => {
        if (!armed || message.type !== "schema-preview-prepare") return "pass";
        armed = false;
        return { delayMs: 200 };
      }),
    });
    const booted = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    armed = true;
    const previewing = previewOf(executor, a, b).then(
      () => "prepared",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const saved = await publish(executor, b, a);
    expect(saved).toMatchObject({ kind: "updated", instanceId: booted.instanceId });
    await expect(previewing).resolves.toContain("predecessor-busy");
    expect(workers).toHaveLength(1);
    await expect(call(executor, b, "hit")).resolves.toBe(2);
  });

  it("a provisional swap that throws refuses the apply and retires the Worker; the saved image serves from a new one when the refusal answers", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const workers: string[] = [];
    const executor = await executorOf({
      schemaSwapFault: () => true,
      onWorkerCreated: (id) => workers.push(id),
    });
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    const { prepared } = await previewOf(executor, a, b);
    await expect(prepared.apply()).resolves.toMatchObject({
      refused: true,
      reason: "swap-failed",
      detail: expect.stringContaining("the saved image took a new generation"),
    });
    expect(workers).toHaveLength(2);
    // A fresh instance: the saved record's state starts over.
    await expect(call(executor, a, "hit")).resolves.toBe(1);
  });

  it("interpreted query producers after an abort are the saved record's", async () => {
    const files = (queries: readonly string[]) => ({
      "src/ops.ts": `import { GET } from "@solidjs/web/server-functions";\n${queries.map((name) => `export const ${name} = GET(async (): Promise<string> => { "use server"; return "${name}"; });\n`).join("")}let calls = 0;\nexport async function hit(): Promise<number> { "use server"; calls += 1; return calls; }\n`,
      "src/App.tsx": `import { action, query, createAsync } from "@solidjs/router";
import { ${["hit", ...queries].join(", ")} } from "./ops";
${queries.map((name) => `const ${name}Query = query(${name}, "${name}");\n`).join("")}const hitAction = action(hit, "hit");
export function App() {
  ${queries.map((name) => `createAsync(() => ${name}Query());`).join("\n  ")}
  return <main />;
}
`,
    });
    const [a, b] = await Promise.all([
      nativeImage("preview-producers-a", files(["readOld"]), [], undefined, true),
      nativeImage("preview-producers-b", files(["readOld", "readMore"]), [], undefined, true),
    ]);
    const record = (target: typeof a) => interpretedRecordOf(target.artifact)!;
    const executor = await executorOf();
    await executor.activateVersion(
      a.imageId,
      a.artifact.serverModules,
      a.artifact.routes,
      a.artifact.serverPackages ?? [],
      a.artifact.v,
      record(a),
      a.selected,
    );
    const hit = () =>
      executor.invoke(a.imageId, interpretedRouteOf(a.artifact, "hit").handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: NOW_MS,
      });
    await expect(hit()).resolves.toBe(1);
    const { key, prepared } = await previewOf(executor, a, b);
    await expect(prepared.apply()).resolves.toBe("applied");
    // A saved-image call runs nothing during the preview.
    await expect(hit()).rejects.toMatchObject(STALE);
    await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
    // A's bindings lack the preview's added producer: after the abort they match the Worker's.
    await expect(hit()).resolves.toBe(2);
  });
});

/** A: `ping` added, the schema unchanged. */
const A2_SOURCES = {
  ...A_SOURCES,
  "app/main.tsx": `${MAIN}export function ping() { return "pong"; }\n`,
};
/** A: `hit` counts by two, the schema unchanged. */
const A3_SOURCES = { ...A_SOURCES, "app/main.tsx": MAIN.replace("visits += 1", "visits += 2") };
/** An image's server execution image id (`sei1`). */
const seiOf = (target: Pick<Image, "selected">) =>
  selectedArtifactExecutionSlotOf(target.selected)!.serverExecutionImageId;
const COMMIT_COUNTERS = [
  "server-host.schema-update.",
  "server-host.reimport.",
  "server-host.preview.",
  "server-host.interpreted-update",
];

describe("commit when equal", () => {
  it.each(["sqlite", "postgres"] as const)(
    "on %s a schema preview committed by an equal save takes exactly one slot, keeps the preview's module state and reads as a fresh generation of the save; calls under the provisional key refuse KST_SERVER_OPERATION_IDENTITY_REFUSED",
    async (databaseEngine) => {
      const a = await image(A_SOURCES);
      const b = await image(B_SOURCES);
      // One slot: the preview takes none, the save's own schema revision takes it.
      const executor = await executorOf({ databaseEngine, serverReimportsPerGeneration: 1 });
      const root = roots.at(-1)!;
      const booted = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toBe(1);
      const { key, prepared } = await previewOf(executor, a, b);
      await expect(prepared.apply()).resolves.toBe("applied");
      await expect(callAs(executor, key, a, "hit")).resolves.toBe(2);

      const { value, counts, marks } = await counted(
        () => publish(executor, b, a),
        COMMIT_COUNTERS,
      );
      expect(value).toEqual({
        kind: "updated",
        serverExecutionImageId: seiOf(b),
        instanceId: booted.instanceId,
        interpreterInstanceId: booted.interpreterInstanceId,
      });
      expect(counts).toEqual({
        "server-host.schema-update.prepared": 1,
        "server-host.schema-update.applied": 1,
        "server-host.preview.committed": 1,
      });
      expect(marks).toContain("server-host.preview.commit");
      expect(marks).not.toContain("server-host.interpreted-update");
      expect(executor.provisionalApplied(key)).toBe(false);
      // The preview took revision 1 and wrote nothing; the save's revision 2 wrote its directory.
      expect(await revisionDirectories(root)).toEqual(["2"]);
      // Q27: the state preview calls wrote is kept.
      await expect(call(executor, b, "hit")).resolves.toBe(3);
      // The provisional key's revision precedes the save's schema revision.
      await expect(callAs(executor, key, a, "hit")).rejects.toMatchObject(STALE);
      await expect(call(executor, a, "hit")).rejects.toMatchObject(STALE);

      const committed = recorder();
      await call(executor, b, "tasks", committed.capabilityCall);
      await call(executor, b, "notes", committed.capabilityCall);
      const freshExecutor = await executorOf({ databaseEngine });
      await publish(freshExecutor, b);
      const fresh = recorder();
      await call(freshExecutor, b, "tasks", fresh.capabilityCall);
      await call(freshExecutor, b, "notes", fresh.capabilityCall);
      expect(committed.packets).toEqual(fresh.packets);
      expect(committed.packets.map((packet) => packet.generation)).toEqual([
        b.generation,
        b.generation,
      ]);

      // The one slot is spent: the next schema-only save takes a new generation.
      const c = await image(A_SOURCES);
      const next = await counted(() => publish(executor, c, b));
      expect(next.value).toMatchObject({ kind: "created" });
      expect(next.counts["server-host.schema-update.ineligible.generation-full"]).toBe(1);
    },
  );

  it("a save equal to its preview updates no instance and serves the same entries and packets", async () => {
    const a = await image(A_SOURCES);
    const a2 = await image(A2_SOURCES);
    expect(seiOf(a2)).toBe(seiOf(a));
    const executor = await executorOf();
    const booted = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    const { key, prepared } = await previewOf(executor, a, a2);
    await expect(prepared.apply()).resolves.toBe("applied");
    await expect(callAs(executor, key, a2, "hit")).resolves.toBe(2);

    const { value, counts, marks } = await counted(() => publish(executor, a2, a), COMMIT_COUNTERS);
    expect(value).toEqual({
      kind: "updated",
      serverExecutionImageId: booted.serverExecutionImageId,
      instanceId: booted.instanceId,
      interpreterInstanceId: booted.interpreterInstanceId,
    });
    expect(counts).toEqual({ "server-host.preview.committed": 1 });
    expect(marks).not.toContain("server-host.interpreted-update");
    // Module state from the preview's calls, and the preview's entry, serve under the save.
    await expect(call(executor, a2, "hit")).resolves.toBe(3);
    await expect(call(executor, a2, "ping")).resolves.toBe("pong");
    // Without a schema swap the provisional key's calls run the committed record.
    await expect(callAs(executor, key, a2, "hit")).resolves.toBe(4);

    const committed = recorder();
    await call(executor, a2, "tasks", committed.capabilityCall);
    const freshExecutor = await executorOf();
    await publish(freshExecutor, a2);
    const fresh = recorder();
    await call(freshExecutor, a2, "tasks", fresh.capabilityCall);
    expect(committed.packets).toEqual([{ generation: a2.generation, sql: expect.any(String) }]);
    expect(committed.packets).toEqual(fresh.packets);
  });

  it("an unequal save aborts the preview and updates as today", async () => {
    const a = await image(A_SOURCES);
    const a2 = await image(A2_SOURCES);
    const a3 = await image(A3_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    const ended: unknown[] = [];
    const { key, prepared } = await previewOf(executor, a, a2, (...end) => ended.push(end));
    await expect(prepared.apply()).resolves.toBe("applied");
    const { value, counts } = await counted(() => publish(executor, a3, a), COMMIT_COUNTERS);
    expect(value).toMatchObject({ kind: "updated", instanceId: booted.instanceId });
    expect(value.stateReset).toBeUndefined();
    expect(counts).toMatchObject({
      "server-host.preview.commit-refused.record": 1,
      "server-host.preview.aborted": 1,
      "server-host.interpreted-update": 1,
    });
    expect(counts["server-host.preview.committed"]).toBeUndefined();
    expect(ended).toEqual([[key, "activation", a3.imageId]]);
    await expect(call(executor, a3, "hit")).resolves.toBe(2);
    await expect(callAs(executor, key, a2, "hit")).rejects.toMatchObject(STALE);
  });

  it("a save with its preview's record and another sei1 aborts the preview and takes the ordinary path", async () => {
    // An ESM module's bytes are in `sei1`, not in the record that links its export.
    const tools = (value: number) => `"use esm";\nexport function settle() { return ${value}; }\n`;
    const linked = (main: string, value: number) => ({
      ...A_SOURCES,
      "app/main.tsx": `${main.replace('import { find } from "karst/db";', 'import { find } from "karst/db";\nimport { settle } from "./tools";')}export function tool() { return settle(); }\n`,
      "app/tools.tsx": tools(value),
    });
    const saved = await image(linked(MAIN, 1));
    const previewed = await image(linked(A2_SOURCES["app/main.tsx"], 1));
    const save = await image(linked(A2_SOURCES["app/main.tsx"], 2));
    expect(save.interpreted.recordId).toBe(previewed.interpreted.recordId);
    expect(seiOf(save)).not.toBe(seiOf(previewed));
    const executor = await executorOf();
    await publish(executor, saved);
    const ended: unknown[] = [];
    const { key, prepared } = await previewOf(executor, saved, previewed, (...end) =>
      ended.push(end),
    );
    await expect(prepared.apply()).resolves.toBe("applied");
    const { value, counts } = await counted(() => publish(executor, save, saved), COMMIT_COUNTERS);
    expect(counts).toMatchObject({
      "server-host.preview.commit-refused.execution-image": 1,
      "server-host.preview.aborted": 1,
    });
    expect(counts["server-host.preview.committed"]).toBeUndefined();
    expect(ended).toEqual([[key, "activation", save.imageId]]);
    await expect(call(executor, save, "tool")).resolves.toBe(2);
    // The ordinary path for an ESM change with a record change: a new generation.
    expect(value).toMatchObject({
      kind: "created",
      stateReset: { code: "KST_SERVER_STATE_RESET", reason: "execution-image-changed" },
    });
  });

  it("a save equal to its preview whose shape commit fails leaves the preview applied, and a later abort restores the saved record", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf();
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toBe(1);
    const { key, prepared } = await previewOf(executor, a, b);
    await expect(prepared.apply()).resolves.toBe("applied");
    // The host discards the decided commit when a step before its publish throws.
    const save = await executor.prepareVersion(...args(b), a.imageId);
    await save.discard();
    expect(executor.provisionalApplied(key)).toBe(true);
    const previewed = recorder();
    await expect(callAs(executor, key, a, "hit")).resolves.toBe(2);
    await callAs(executor, key, b, "notes", previewed.capabilityCall);
    expect(previewed.packets).toEqual([{ generation: b.generation, sql: expect.any(String) }]);
    await expect(call(executor, a, "hit")).rejects.toMatchObject(STALE);

    await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
    await expect(call(executor, a, "hit")).resolves.toBe(3);
    const restored = recorder();
    await call(executor, a, "tasks", restored.capabilityCall);
    expect(restored.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);
    // Nothing of the discarded commit is held: a later save swaps its schema in place.
    const { value, counts } = await counted(() => publish(executor, b, a));
    expect(value).toMatchObject({ kind: "updated" });
    expect(counts["server-host.schema-update.applied"]).toBe(1);
  });

  it("an abort requested during an equal save's activation waits for it and is then a no-op", async () => {
    const a = await image(A_SOURCES);
    const a2 = await image(A2_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    const { key, prepared } = await previewOf(executor, a, a2);
    await expect(prepared.apply()).resolves.toBe("applied");
    const save = await executor.prepareVersion(...args(a2), a.imageId);
    let aborted = false;
    const aborting = executor.abortProvisional(key).then((outcome) => {
      aborted = true;
      return outcome;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(aborted).toBe(false);
    await expect(save.publish()).resolves.toMatchObject({
      kind: "updated",
      instanceId: booted.instanceId,
    });
    await expect(aborting).resolves.toEqual({ kind: "aborted" });
    // Committed, not aborted: the preview's entry serves under the save.
    await expect(call(executor, a2, "ping")).resolves.toBe("pong");
  });

  it("an unequal save started while an equal save's commit is decided waits for its publish, then updates the committed record in place without aborting", async () => {
    const a = await image(A_SOURCES);
    const a2 = await image(A2_SOURCES);
    const a3 = await image(A3_SOURCES);
    const executor = await executorOf();
    const booted = await publish(executor, a);
    const ended: unknown[] = [];
    const { key, prepared } = await previewOf(executor, a, a2, (...end) => ended.push(end));
    await expect(prepared.apply()).resolves.toBe("applied");
    // The equal save's commit is decided (`committing`) and not yet published.
    const save = await executor.prepareVersion(...args(a2), a.imageId);
    let settled = false;
    const unequal = counted(() => publish(executor, a3, a), COMMIT_COUNTERS).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    await expect(save.publish()).resolves.toMatchObject({
      kind: "updated",
      instanceId: booted.instanceId,
    });
    const { value, counts } = await unequal;
    // Nothing was left to abort: the committed record updates in place.
    expect(value).toMatchObject({ kind: "updated", instanceId: booted.instanceId });
    expect(value.stateReset).toBeUndefined();
    expect(counts["server-host.preview.aborted"]).toBeUndefined();
    expect(Object.keys(counts).filter((name) => name.includes("commit-refused"))).toEqual([]);
    expect(counts["server-host.interpreted-update"]).toBe(1);
    expect(ended).toEqual([]);
    expect(executor.provisionalApplied(key)).toBe(false);
    await expect(call(executor, a3, "hit")).resolves.toBe(2);
  });

  it("an equal schema save with no revision room aborts the preview and takes a new generation (generation-full)", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf({ serverReimportsPerGeneration: 0 });
    const booted = await publish(executor, a);
    const ended: unknown[] = [];
    const { key, prepared } = await previewOf(executor, a, b, (...end) => ended.push(end));
    // The preview needs no slot.
    await expect(prepared.apply()).resolves.toBe("applied");
    const { value, counts } = await counted(() => publish(executor, b, a), COMMIT_COUNTERS);
    expect(value).toMatchObject({
      kind: "created",
      stateReset: {
        code: "KST_SERVER_STATE_RESET",
        reason: "execution-image-changed",
        message: expect.stringContaining("no schema revision: generation-full"),
      },
    });
    expect(value.instanceId).not.toBe(booted.instanceId);
    expect(counts).toMatchObject({
      "server-host.preview.commit-refused.generation-full": 1,
      "server-host.preview.aborted": 1,
      "server-host.schema-update.ineligible.generation-full": 1,
    });
    expect(ended).toEqual([[key, "activation", b.imageId]]);
  });

  it("a schema preview committed while a program is live retires the program and commits in place; an interpreted-only commit keeps the program live", async () => {
    const a = await image(A_SOURCES);
    const a2 = await image(A2_SOURCES);
    const b = await image(B_SOURCES);
    const program = (await programOf(a)).bytes;
    const invoke = (
      executor: ModuleExecutor,
      active: { activationId: string; entryIds: readonly string[] },
    ) =>
      executor.invokeProgram(active.activationId, active.entryIds[0]!, [], {
        nowMs: 1,
        capabilityCall: async (path, values) => recorder().capabilityCall(path, values),
      });

    const schemaExecutor = await executorOf();
    const schemaBooted = await publish(schemaExecutor, a);
    const retired = await schemaExecutor.activateProgram(program);
    const schemaPreview = await previewOf(schemaExecutor, a, b);
    await expect(schemaPreview.prepared.apply()).resolves.toBe("applied");
    const committed = await counted(() => publish(schemaExecutor, b, a), COMMIT_COUNTERS);
    expect(committed.value).toMatchObject({
      kind: "updated",
      instanceId: schemaBooted.instanceId,
    });
    expect(committed.counts).toMatchObject({
      "server-host.preview.commit.programs-retired": 1,
      "server-host.preview.committed": 1,
    });
    expect(schemaExecutor.programActivations()).toEqual([]);
    await expect(invoke(schemaExecutor, retired)).rejects.toMatchObject({
      code: "KST_PROGRAM_DISPATCH_REFUSED",
      repair: { params: { reason: "retired-activation" } },
    });

    const executor = await executorOf();
    const booted = await publish(executor, a);
    const live = await executor.activateProgram(program);
    const preview = await previewOf(executor, a, a2);
    await expect(preview.prepared.apply()).resolves.toBe("applied");
    await expect(publish(executor, a2, a)).resolves.toMatchObject({
      kind: "updated",
      instanceId: booted.instanceId,
    });
    expect(executor.programActivations()).toHaveLength(1);
    await expect(invoke(executor, live)).resolves.toMatchObject({ value: "[]" });
    await executor.retireProgram(live.activationId);
  });

  it("a save that differs from its preview only by a client-only file commits (equal record id and sei1)", async () => {
    const ops = (body: string) =>
      `import { GET } from "@solidjs/web/server-functions";\nlet calls = 0;\nexport async function hit(): Promise<number> { "use server"; calls += 1; return calls; }\nexport const read = GET(async (): Promise<string> => { "use server"; return "${body}"; });\n`;
    const app = (
      markup: string,
      extra = "",
    ) => `import { action, query, createAsync } from "@solidjs/router";
import { hit, read } from "./ops";
${extra}const readQuery = query(read, "read");
const hitAction = action(hit, "hit");
export function App() {
  const value = createAsync(() => readQuery());
  return ${markup};
}
`;
    const [a, b, edited, added] = await Promise.all([
      nativeImage(
        "client-only-a",
        { "src/ops.ts": ops("a"), "src/App.tsx": app("<main>{value()}</main>") },
        [],
        undefined,
        true,
      ),
      nativeImage(
        "client-only-b",
        { "src/ops.ts": ops("b"), "src/App.tsx": app("<main>{value()}</main>") },
        [],
        undefined,
        true,
      ),
      // The carrier's markup changes.
      nativeImage(
        "client-only-edited",
        { "src/ops.ts": ops("b"), "src/App.tsx": app('<main class="wide">{value()}</main>') },
        [],
        undefined,
        true,
      ),
      // A client component module is added and rendered.
      nativeImage(
        "client-only-added",
        {
          "src/ops.ts": ops("b"),
          "src/Badge.tsx": "export function Badge() { return <span>new</span>; }\n",
          "src/App.tsx": app(
            "<main><Badge />{value()}</main>",
            'import { Badge } from "./Badge";\n',
          ),
        },
        [],
        undefined,
        true,
      ),
    ]);
    const record = (target: typeof a) => interpretedRecordOf(target.artifact)!;
    // The record holds the server module alone: a client-only edit leaves it and `sei1` equal.
    expect(record(b).recordId).not.toBe(record(a).recordId);
    for (const save of [edited, added]) {
      expect(record(save).recordId).toBe(record(b).recordId);
      expect(save.sei).toBe(b.sei);
      expect(save.imageId).not.toBe(b.imageId);
    }
    const executor = await executorOf();
    const activate = (target: typeof a, predecessor?: typeof a) =>
      executor.activateVersion(
        target.imageId,
        target.artifact.serverModules,
        target.artifact.routes,
        target.artifact.serverPackages ?? [],
        target.artifact.v,
        record(target),
        target.selected,
        predecessor?.imageId,
      );
    const hit = (target: typeof a, key = target.imageId) =>
      executor.invoke(key, interpretedRouteOf(target.artifact, "hit").handler.id, [], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: NOW_MS,
      });
    const booted = live(await activate(a));
    await expect(hit(a)).resolves.toBe(1);
    const { key, prepared } = await previewOf(executor, a, b);
    await expect(prepared.apply()).resolves.toBe("applied");
    await expect(hit(b, key)).resolves.toBe(2);
    const { value, counts } = await counted(() => activate(edited, a), COMMIT_COUNTERS);
    expect(value).toMatchObject({
      kind: "updated",
      instanceId: booted.instanceId,
      interpreterInstanceId: booted.interpreterInstanceId,
    });
    expect(counts).toEqual({ "server-host.preview.committed": 1 });
    await expect(hit(edited)).resolves.toBe(3);
  });
});

describe("preview continuity", () => {
  it("a preview's continuity answers in place for a schema-only change with no revision room left", async () => {
    const a = await image(A_SOURCES);
    const b = await image(B_SOURCES);
    const executor = await executorOf({ serverReimportsPerGeneration: 0 });
    await publish(executor, a);
    expect(executor.provisionalDecision(provisionalInput(a, b))).toBe("in-place");
    expect(executor.provisionalDecision(provisionalInput(a, a))).toBe("unchanged");
    const { key, prepared } = await previewOf(executor, a, b);
    await expect(prepared.apply()).resolves.toBe("applied");
    await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
  });

  it("a preview never re-imports: an ESM change is refused esm-module, also while another preview is applied", async () => {
    // An ESM module's bytes are in `sei1`, not in the record that links its export.
    const linked = (value: number) => ({
      ...A_SOURCES,
      "app/main.tsx": `${MAIN.replace('import { find } from "karst/db";', 'import { find } from "karst/db";\nimport { settle } from "./tools";')}export function tool() { return settle(); }\n`,
      "app/tools.tsx": `"use esm";\nexport function settle() { return ${value}; }\n`,
    });
    const saved = await image(linked(1));
    const changed = await image(linked(2));
    const other = await image({
      ...linked(1),
      "app/main.tsx": `${linked(1)["app/main.tsx"]}export function ping() { return "pong"; }\n`,
    });
    expect(changed.interpreted.recordId).toBe(saved.interpreted.recordId);
    const executor = await executorOf();
    await publish(executor, saved);
    const refusal = { refused: true, reason: "esm-module" };
    expect(executor.provisionalDecision(provisionalInput(saved, changed))).toMatchObject(refusal);
    await expect(
      executor.prepareProvisional(provisionalInput(saved, changed)),
    ).resolves.toMatchObject(refusal);
    // Decided against the saved state while another preview is applied, which it leaves applied.
    const { key, prepared } = await previewOf(executor, saved, other);
    await expect(prepared.apply()).resolves.toBe("applied");
    expect(executor.provisionalDecision(provisionalInput(saved, changed))).toMatchObject(refusal);
    expect(executor.provisionalApplied(key)).toBe(true);
    await expect(callAs(executor, key, other, "ping")).resolves.toBe("pong");
  });
});
