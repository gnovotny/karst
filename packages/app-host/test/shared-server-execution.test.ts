import { serverRoutePathOf } from "@karst/nf-core";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import type { InvocationFrame } from "@karst/nf-interpreter/evaluator";
import { MODULE_EXECUTOR_ENVIRONMENT_ABI } from "../src/module-executor-contract.js";
import { applyServerEnvironment, installApplicationInterpreted } from "../src/nf-worker-runtime.js";
import {
  buildPartitionedVersionArtifact,
  BOUNDED_SERVER_NF_PROFILE,
} from "../../authoring/src/publish";
import { deriveProject } from "../../authoring/src/project-derive";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ModuleExecutor,
  selectedArtifactQueryBindingsForInvocation,
  type FloatingRejection,
  type LinkedCallbackFault,
} from "../src/module-executor.js";
import {
  encodeTransportTuple,
  decodeTransportTuple,
  encodeOperationResult,
  decodeOperationResult,
  handlerRejectDiagnostic,
} from "@karst/server-operation";
import { publishHandlerReject, type HandlerRejectFields } from "@karst/server-operation/host";
import { projectShape } from "@karst/db/shape";
import type { ApplicationTransaction } from "../src/application-transaction.js";
import { moduleCapabilityCall, wireRepairOf } from "../src/host.js";
import { mintModuleDatabaseAuthority } from "../src/module-database.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import { interpretedRecordOf, interpretedRouteOf, interpretedRoutesOf } from "./fixtures/nf.js";

const resources: Array<{ executor: ModuleExecutor; root: string }> = [];
/** Directories a case made without an executor. */
const roots: string[] = [];
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
afterEach(async () => {
  for (const { executor, root } of resources.splice(0)) {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function open(
  source: string,
  interpreterProfile: "relaxed" | "strict" = "relaxed",
  additionalFiles: readonly { path: string; source: string }[] = [],
  effectsAnalysis?: true,
  contextMode?: "explicit-browser",
) {
  const project = await deriveProject([{ path: "app/main.tsx", source }, ...additionalFiles], {
    routing: undefined,
    effectsAnalysis: effectsAnalysis === true,
  });
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "shared-server",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile,
      ssr: false,
      candidateDiscoveryMode: "nf",
      ...(effectsAnalysis === true ? {} : { effectsAnalysis: false as const }),
    },
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      ...(contextMode === undefined ? {} : { contextMode }),
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-shared-server-"));
  const store = new FsArtifactStore(root);
  const imageId = await store.publish(artifact);
  const stored = await store.getImage(artifact.tenantId, artifact.v);
  const faults: LinkedCallbackFault[] = [];
  const floating: FloatingRejection[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
    ...(contextMode === undefined ? {} : { contextMode }),
    onLinkedFault: (fault) => {
      faults.push(fault);
    },
    onFloatingRejection: (rejection) => {
      floating.push(rejection);
    },
  });
  resources.push({ executor, root });
  const selected = await admitSelectedArtifactForServing({
    artifact: stored.artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  await executor.loadVersion(
    imageId,
    stored.artifact.serverModules,
    stored.artifact.routes,
    stored.artifact.serverPackages,
    stored.artifact.v,
    interpretedRecordOf(stored.artifact),
    selected,
  );
  const interpreted = interpretedRecordOf(stored.artifact)!;
  return {
    faults,
    floating,
    artifact: stored.artifact,
    interpreted,
    invokeMetered: (entry: string, args: readonly unknown[] = []) => {
      const id = interpretedRouteOf(stored.artifact, entry).handler.id;
      return executor.invokeLinked(imageId, id, args, {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: 1234,
      });
    },
    invoke: (
      entry: string,
      args: readonly unknown[] = [],
      options: Partial<NonNullable<Parameters<ModuleExecutor["invoke"]>[3]>> = {},
    ) => {
      const id = interpretedRouteOf(stored.artifact, entry).handler.id;
      return executor.invoke(imageId, id, args, {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: 1234,
        currentUser: { id: "alice", name: "Alice", email: "alice@example.test" },
        ...options,
      });
    },
  };
}

/** Each interpreted unit's resolved module profile, by path. */
function moduleProfilesOf(interpreted: NonNullable<ReturnType<typeof interpretedRecordOf>>) {
  return interpreted.units.map((unit) => {
    const row = unit as { readonly path: string; readonly profile: string };
    return { modulePath: row.path, profile: row.profile };
  });
}

/** The record's external targets as (export name, call ABI), by export name. */
function externalTargetsOf(interpreted: NonNullable<ReturnType<typeof interpretedRecordOf>>) {
  return interpreted.record.externalTargets
    .map((row) => [row.exportName, row.callAbi])
    .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
}

test("ordinary relaxed default uses the shared production worker with retained state and async request bindings", async () => {
  const host = await open(`"use server";
import { currentUser } from "karst/auth";
let count = 0;
export async function run() { const before = currentUser(); await 0; count = count + 1; return [before.id, currentUser().id, count]; }
`);
  expect(host.interpreted.record.profile).toMatchObject({
    sourceOwner: "project",
    projection: "server",
  });
  expect(moduleProfilesOf(host.interpreted)).toEqual([
    { modulePath: "app/main.tsx", profile: "relaxed" },
  ]);
  expect(await host.invoke("run")).toEqual(["alice", "alice", 1]);
  expect(await host.invoke("run")).toEqual(["alice", "alice", 2]);
});

test.each(["relaxed", "strict"] as const)(
  "%s server code reads the caller's id, name and email as a frozen copy, and null signed out",
  async (profile) => {
    const host = await open(
      `"use server";
import { currentUser } from "karst/auth";
export function who() {
  const user = currentUser();
  return user === null ? null : [user.id, user.name, user.email, Object.isFrozen(user)];
}
`,
      profile,
    );
    expect(moduleProfilesOf(host.interpreted)).toEqual([{ modulePath: "app/main.tsx", profile }]);
    expect(await host.invoke("who")).toEqual(["alice", "Alice", "alice@example.test", true]);
    const unnamed = { id: "bob", name: "", email: "bob@example.test" };
    expect(await host.invoke("who", [], { currentUser: unnamed })).toEqual([
      "bob",
      "",
      "bob@example.test",
      true,
    ]);
    expect(await host.invoke("who", [], { currentUser: null })).toBeNull();
  },
);

test("ordinary relaxed server code refuses a code-evaluating constructor reached through a host read", async () => {
  const host = await open(`"use server";
export function reflective() {
  return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Date), "constructor").value("return typeof process")();
}
export function ordinary() { return new Date(0).toISOString(); }
`);
  await expect(host.invoke("reflective")).rejects.toMatchObject({
    code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
  });
  expect(await host.invoke("ordinary")).toBe("1970-01-01T00:00:00.000Z");
});

// With effects analysis on, as by default. A typed-array element assignment (`floats[1] = 2.5`) is
// outside its slice (KST_UNSUPPORTED_SOURCE_FORM `unsupported-member-write`), so the source writes through `set`.
test("relaxed server code runs the server table's authority-free intrinsics and Fetch body types", async () => {
  const host = await open(
    `"use server";
const seen = new WeakMap<object, string>();
const key = {};
seen.set(key, "module");
export async function intrinsics() {
  const form = new FormData();
  form.set("name", "Zoë");
  form.set("file", new File(["hi"], "a.txt", { type: "text/plain" }));
  const read = await new Request("http://karst.test/upload", { method: "POST", body: form }).formData();
  const file = read.get("file") as File;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, 1.5);
  const floats = new Float64Array(2);
  floats.set([2.5], 1);
  const marks = new WeakSet<object>();
  marks.add(key);
  return [
    read.get("name"), file.name, await file.text(), await new Blob(["ab", "c"]).text(),
    seen.get(key), marks.has(key), new WeakRef(key).deref() === key,
    Reflect.ownKeys({ a: 1, b: 2 }), Reflect.apply((n: number) => n + 1, undefined, [1]),
    Reflect.construct(Date, [0]).getTime(), Array.from(floats), view.getFloat64(0),
    Array.from(new Int8Array([127, 128])), Array.from(new Uint8ClampedArray([300])),
    String(BigInt(Number.MAX_SAFE_INTEGER) * BigInt(2)), String(new BigInt64Array(1)[0]),
    new AggregateError([new Error("x")], "all").errors.length,
    new DOMException("gone", "AbortError").name,
  ];
}
`,
    "relaxed",
    [],
    true,
  );
  expect(await host.invoke("intrinsics")).toEqual([
    "Zoë",
    "a.txt",
    "hi",
    "abc",
    "module",
    true,
    true,
    ["a", "b"],
    2,
    0,
    [0, 2.5],
    1.5,
    [127, -128],
    [255],
    "18014398509481982",
    "0",
    1,
    "AbortError",
  ]);
});

test("an ordinary relaxed floating rejection is reported once with its request, and keeps serving", async () => {
  const host = await open(`"use server";
export function start() {
  const fail = async () => { throw new Error("nobody awaits this"); };
  void fail();
  return 1;
}
export function ok() { return 1; }
`);
  expect(await host.invoke("start", [], { requestId: "floating" })).toBe(1);
  await expect.poll(() => host.floating.length).toBe(1);
  expect(host.floating[0]!.requestId).toBe("floating");
  // An interpreted authored throw reports as a compiled one: KST_UNCAUGHT_THROW with its display.
  expect(host.floating[0]!.error).toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    message: "Error: nobody awaits this",
  });
  expect(await host.invoke("ok")).toBe(1);
  expect(host.floating).toHaveLength(1);
  expect(host.faults).toEqual([]);
});

test("explicit strict retains bounded server execution under the ordinary shared descriptor", async () => {
  const host = await open(`"use server"; "use strict-profile";
export function add(value: number) { return value + 1; }
`);
  expect(moduleProfilesOf(host.interpreted)).toEqual([
    { modulePath: "app/main.tsx", profile: "strict" },
  ]);
  expect(await host.invoke("add", [4])).toBe(5);
});

test.each(["relaxed", "strict"] as const)(
  "ordinary %s server processes 1,000 records within deterministic limits and refuses exhaustion at 1,000,000 fuel",
  async (profile) => {
    const host = await open(
      `"use server";
export function summarize(rows: { amount: number }[]) {
  let total = 0;
  for (const row of rows) total = total + row.amount;
  return { count: rows.length, total };
}
export function countDown(n: number) { let remaining = n; while (remaining > 0) remaining = remaining - 1; return remaining; }
export function sumMod(n: number) { let s = 0; for (let i = 0; i < n; i++) s += i % 7; return s; }
`,
      profile,
    );
    const rows = Array.from({ length: 1000 }, (_, index) => ({ amount: index }));
    const first = await host.invokeMetered("summarize", [rows]);
    const second = await host.invokeMetered("summarize", [rows]);
    expect(first.value).toEqual({ count: 1000, total: 499500 });
    expect(second.meters).toEqual(first.meters);
    const limits = host.interpreted.record.profile.relaxed.invocationResources;
    expect(first.meters.fuelUsed).toBeGreaterThan(1000);
    expect(first.meters.fuelUsed).toBeLessThan(limits.fuel);
    expect(first.meters.allocUnits).toBeLessThan(limits.allocation);
    // Application code runs under 1,000,000 fuel: a loop past a program's 100,000 completes,
    // and one past 1,000,000 refuses KST_FUEL_EXHAUSTED at exactly that budget.
    const fits = await host.invokeMetered("countDown", [50_000]);
    expect(fits.value).toBe(0);
    expect(fits.meters.fuelUsed).toBeGreaterThan(100_000);
    await expect(host.invokeMetered("countDown", [150_000])).rejects.toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
      linkedMeters: { fuelUsed: 1_000_000 },
    });
    // The refusal names the module and function that ran out, and offers `"use esm"` beside
    // doing less work; the server-function, query and HTTP entry answers keep that repair.
    const refused = await host.invokeMetered("sumMod", [100_000]).catch((error: unknown) => error);
    const repair = {
      id: "reduce-iteration-or-split-node",
      params: {
        reason: "fuel-exhausted",
        modulePath: "app/main.tsx",
        exportName: "sumMod",
        budget: 1_000_000,
        directive: "use esm",
      },
    };
    const message =
      'KST_FUEL_EXHAUSTED: sumMod in app/main.tsx ran out of interpreter fuel (1000000 steps per call). Do less work per call, or add "use esm" to app/main.tsx to run it as compiled JavaScript, which has no step budget.';
    expect(refused).toMatchObject({ code: "KST_FUEL_EXHAUSTED", fault: "user", message, repair });
    expect(publishHandlerReject(refused as HandlerRejectFields)).toEqual({
      code: "KST_FUEL_EXHAUSTED",
      fault: "user",
      repair,
    });
    expect(handlerRejectDiagnostic("KST_FUEL_EXHAUSTED", "user", repair)?.message).toBe(message);
    expect(wireRepairOf(refused)).toEqual(repair);
  },
);

// Activation (every module's initialization) runs under 1,000,000 fuel and
// allocation, so module-level setup of thousands of rows starts; load-time work past it refuses
// the start as the author's fault with a typed repair, not a system fault.
test("module-level setup of 5,000 rows fits the activation budget, and work past it refuses KST_SERVER_MODULE_INIT_FAILED", async () => {
  const host = await open(`"use server";
const TABLE = Array.from({ length: 5000 }, (_, i) => ({ i, d: i * 2 }));
export async function tableSize() { return TABLE.length; }
`);
  expect(host.interpreted.record.profile.relaxed.activationResources).toMatchObject({
    fuel: 1_000_000,
    allocation: 1_000_000,
  });
  expect(await host.invoke("tableSize")).toBe(5000);
  await expect(
    open(`"use server";
let total = 0;
for (let i = 0; i < 200_000; i++) total = total + i;
export async function sum() { return total; }
`),
  ).rejects.toMatchObject({
    code: "KST_SERVER_MODULE_INIT_FAILED",
    fault: "user",
    message: expect.stringContaining("KST_FUEL_EXHAUSTED: fuel exhausted"),
    repair: {
      id: "fix-server-initializer",
      params: { reason: "initialization-threw", causeCode: "KST_FUEL_EXHAUSTED" },
    },
  });
  // A built-in's own throw names the interpreter's code for it, as an interpreter-raised error does.
  await expect(
    open(`"use server";
const config: { n: number } = JSON.parse("{");
export async function never() { return config.n; }
`),
  ).rejects.toMatchObject({
    code: "KST_SERVER_MODULE_INIT_FAILED",
    fault: "user",
    repair: {
      id: "fix-server-initializer",
      params: { reason: "initialization-threw", causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED" },
    },
  });
});

test("an interpreted code change keeps the by-record server execution image and updates its worker in place", async () => {
  const build = async (v: string, source: string) => {
    const project = await deriveProject([{ path: "app/main.tsx", source }]);
    return buildPartitionedVersionArtifact({
      project,
      tenantId: "shared-server",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      base: {
        modulePath: "app/main.tsx",
        imports: project.files[0]!.imports,
        publication: { versionId: v, carrierPath: "app/main.tsx" },
      },
    });
  };
  const first = await build("shared-a", '"use server"; export function run() { return 1; }');
  const changed = await build("shared-b", '"use server"; export function run() { return 2; }');
  expect(changed.serverRecordId).not.toBe(first.serverRecordId);
  const select = async (value: typeof first) => {
    const releaseImageId = await releaseImageIdOfArtifact(value);
    return {
      releaseImageId,
      selected: await admitSelectedArtifactForServing({
        artifact: value,
        authority: {
          releaseImageId,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    };
  };
  const a = await select(first);
  const b = await select(changed);
  // The server execution image is by record: interpreted code does not enter it.
  expect(selectedArtifactExecutionSlotOf(b.selected)!.serverExecutionImageId).toBe(
    selectedArtifactExecutionSlotOf(a.selected)!.serverExecutionImageId,
  );
  const root = await mkdtemp(join(tmpdir(), "karst-shared-reuse-"));
  const workers: string[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: first.tenantId,
    deadlineMs: 4000,
    onWorkerCreated: (instanceId) => workers.push(instanceId),
  });
  resources.push({ executor, root });
  const activate = (value: typeof first, entry: typeof a, predecessor?: string) =>
    executor.activateVersion(
      entry.releaseImageId,
      value.serverModules,
      value.routes,
      value.serverPackages,
      value.v,
      interpretedRecordOf(value),
      entry.selected,
      predecessor,
    );
  const invoke = (value: typeof first, entry: typeof a) =>
    executor.invoke(entry.releaseImageId, interpretedRouteOf(value, "run").handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
    });
  await activate(first, a);
  expect(await invoke(first, a)).toBe(1);
  // Equal sei1 with a different record id updates the predecessor's interpreter instance in place.
  const disposition = await activate(changed, b, a.releaseImageId);
  expect(disposition.kind).toBe("updated");
  expect(workers).toHaveLength(1);
  expect(await invoke(changed, b)).toBe(2);
});

/** A relaxed interpreted image as the host child posts it: the record and units by structured clone. */
async function runtimeImage(
  v: string,
  main: string,
  additionalFiles: readonly { path: string; source: string }[] = [],
) {
  const project = await deriveProject([{ path: "app/main.tsx", source: main }, ...additionalFiles]);
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "shared-server",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    },
    base: {
      modulePath: "app/main.tsx",
      imports: project.files[0]!.imports,
      publication: { versionId: v, carrierPath: "app/main.tsx" },
    },
  });
  const interpreted = interpretedRecordOf(artifact)!;
  return { artifact, request: structuredClone(interpreted) };
}

const RUNTIME_CONTROL = { beginActivation: () => true, cancelled: () => false };

/**
 * Install `saved` on the Worker runtime in this realm, over its generation root as the Worker
 * holds it. `environment.names` is read as the Worker's name list is: at each use.
 */
async function installRuntime(
  saved: Awaited<ReturnType<typeof runtimeImage>>,
  environment: { names: readonly string[] } = { names: [] },
  control: typeof RUNTIME_CONTROL = RUNTIME_CONTROL,
) {
  const releaseImageId = await releaseImageIdOfArtifact(saved.artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact: saved.artifact,
    authority: {
      releaseImageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const moduleRoot = await mkdtemp(join(tmpdir(), "karst-provisional-runtime-"));
  roots.push(moduleRoot);
  const slot = selectedArtifactExecutionSlotOf(selected)!;
  for (const entry of slot.layout) {
    const destination =
      entry.key === "routes.json"
        ? join(moduleRoot, "__karst", "served-routes.json")
        : entry.key.startsWith("serverModules/")
          ? join(moduleRoot, entry.key.slice("serverModules/".length))
          : undefined;
    if (destination === undefined) continue;
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, entry.bytes);
  }
  await mkdir(join(moduleRoot, "__karst"), { recursive: true });
  await writeFile(join(moduleRoot, "__karst", "served-image.json"), slot.imageRecordBytes);
  const frames = new AsyncLocalStorage<InvocationFrame>();
  const runtime = await installApplicationInterpreted(
    {
      moduleRoot,
      version: saved.artifact.v,
      releaseImageId,
      descriptorDirectory: "__karst",
      loaderEnvironmentAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
      namespaces: new Map(),
      importModule: async (path) =>
        (await import(pathToFileURL(join(moduleRoot, path)).href)) as Record<string, unknown>,
      frameCarrier: {
        run: (frame, run) => frames.run(frame, run),
        current: () => frames.getStore(),
      },
      get environmentNames() {
        return environment.names;
      },
    },
    saved.request,
    control,
  );
  let requestId = 0;
  const call = async (name: string, artifact = saved.artifact) =>
    (
      await runtime.invoke({
        id: interpretedRouteOf(artifact, name).handler.id,
        args: [],
        requestId: ++requestId,
        nowMs: 0,
      })
    ).value;
  return { runtime, call };
}

test("the Worker runtime applies an update provisionally: the target's routes and entries run until an abort restores the saved record's; the save path commits at once", async () => {
  const build = runtimeImage;
  const main = (mode: string) =>
    `"use server"; let hits = 0; let mode = "${mode}"; export function hit() { hits = hits + 1; return hits; } export function label() { return mode; }`;
  const saved = await build("runtime-a", main("saved"), [
    { path: "app/old.ts", source: '"use server"; export function legacy() { return 1; }' },
  ]);
  const preview = await build("runtime-b", main("preview"), [
    { path: "app/tasks.ts", source: '"use server"; export function listTasks() { return ["a"]; }' },
  ]);
  const control = RUNTIME_CONTROL;
  const { runtime, call: callOn } = await installRuntime(saved);
  const call = (artifact: typeof saved.artifact, name: string) => callOn(name, artifact);
  const savedAnswer = runtime.answer();
  const routeOf = (artifact: typeof saved.artifact, name: string) =>
    interpretedRouteOf(artifact, name).handler.id;
  expect(await call(saved.artifact, "hit")).toBe(1);

  expect(await runtime.prepareUpdate(preview.request, control)).toMatchObject({ inPlace: true });
  const applied = runtime.applyProvisional(preview.request.recordId, control);
  expect(applied).toMatchObject({ applied: true, answer: { recordId: preview.request.recordId } });
  expect(runtime.answer()).toEqual((applied as { answer: unknown }).answer);
  expect(runtime.has(routeOf(preview.artifact, "listTasks"))).toBe(true);
  expect(runtime.has(routeOf(saved.artifact, "legacy"))).toBe(false);
  expect(await call(preview.artifact, "listTasks")).toEqual(["a"]);
  expect(await call(preview.artifact, "label")).toBe("preview");
  expect(await call(preview.artifact, "hit")).toBe(2);
  // One update at a time: another prepares only after this one commits or aborts.
  await expect(runtime.prepareUpdate(preview.request, control)).rejects.toMatchObject({
    code: "KST_SERVER_MODULE_UNAVAILABLE",
  });

  expect(runtime.abortProvisional(preview.request.recordId)).toEqual({
    aborted: true,
    answer: savedAnswer,
  });
  expect(runtime.answer()).toEqual(savedAnswer);
  expect(runtime.has(routeOf(preview.artifact, "listTasks"))).toBe(false);
  expect(await call(saved.artifact, "legacy")).toBe(1);
  expect(await call(saved.artifact, "label")).toBe("saved");
  // `hits` is no declaration the preview changed: its write stays.
  expect(await call(saved.artifact, "hit")).toBe(3);

  // The save path: prepared, applied and committed in one step.
  await runtime.prepareUpdate(preview.request, control);
  expect(runtime.applyUpdate(preview.request.recordId, control)).toEqual({
    committed: true,
    answer: (applied as { answer: unknown }).answer,
  });
  expect(() => runtime.abortProvisional(preview.request.recordId)).toThrow(
    /KST_SERVER_MODULE_UNAVAILABLE/,
  );
  expect(await call(preview.artifact, "label")).toBe("preview");
  runtime.dispose();
});

test("the Worker runtime applies an environment change with unchanged code to every instance or to none", async () => {
  const SECRET = "KARST_RUNTIME_ENV_SECRET";
  const ORIGIN = "KARST_RUNTIME_ENV_ORIGIN";
  process.env[SECRET] = "sk_test_value_0";
  process.env[ORIGIN] = "https://one.test";
  try {
    const reader = (tag: string) =>
      `"use server"; let hits = 0; const atLoad = process.env.${SECRET} ?? null; export function hit() { hits = hits + 1; return hits; } export function read() { return ["${tag}", process.env.${SECRET} ?? null, atLoad]; }`;
    const guarded = `"use server";
function required(value: string | undefined): string {
  if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
  return value;
}
const origin = required(process.env.${ORIGIN});
export function originOf() { return origin; }`;
    const environment = { names: [SECRET, ORIGIN] };
    const handshakes: number[] = [];
    let admit = true;
    const control = {
      beginActivation: (deadlineMs: number) => {
        handshakes.push(deadlineMs);
        return admit;
      },
      cancelled: () => false,
    };
    const first = await installRuntime(await runtimeImage("env-a", reader("a")), environment);
    const second = await installRuntime(await runtimeImage("env-b", guarded), environment);
    const apply = () =>
      applyServerEnvironment({
        instances: [first.runtime, second.runtime],
        deadlineMs: 250,
        control,
        version: "env",
      });
    expect(await first.call("hit")).toBe(1);
    // No row changed: nothing is prepared and no deadline is armed.
    expect(apply()).toEqual({ applied: true });
    expect(handshakes).toEqual([]);

    process.env[SECRET] = "sk_test_value_1";
    // The parent refuses the handshake: nothing applied.
    admit = false;
    expect(apply).toThrow(/KST_SERVER_MODULE_UNAVAILABLE/);
    expect(await first.call("read")).toEqual(["a", "sk_test_value_0", "sk_test_value_0"]);
    admit = true;
    handshakes.length = 0;
    expect(apply()).toEqual({ applied: true });
    // One handshake covers every instance.
    expect(handshakes).toEqual([250]);
    expect(await first.call("read")).toEqual(["a", "sk_test_value_1", "sk_test_value_1"]);
    expect(await first.call("hit")).toBe(2);

    // The second instance's initializer throws its input: the first, already applied, reverts.
    process.env[SECRET] = "sk_test_value_2";
    process.env[ORIGIN] = "sk_test_value_3";
    const failed = apply();
    expect(failed).toEqual({ applied: false, failed: "initialization-threw" });
    expect(JSON.stringify(failed)).not.toContain("sk_test_value");
    expect(await first.call("read")).toEqual(["a", "sk_test_value_1", "sk_test_value_1"]);
    expect(await first.call("hit")).toBe(3);
    expect(await second.call("originOf")).toBe("https://one.test");

    // Both rows are still changes against what the instances hold.
    process.env[ORIGIN] = "https://two.test";
    expect(apply()).toEqual({ applied: true });
    expect(await first.call("read")).toEqual(["a", "sk_test_value_2", "sk_test_value_2"]);
    expect(await second.call("originOf")).toBe("https://two.test");

    // A prepared code update settles first.
    const edited = await runtimeImage("env-c", reader("c"));
    await first.runtime.prepareUpdate(edited.request, control);
    process.env[SECRET] = "sk_test_value_4";
    expect(apply).toThrow(/KST_SERVER_MODULE_UNAVAILABLE/);
    first.runtime.discardUpdate(edited.request.recordId);
    expect(apply()).toEqual({ applied: true });
    expect(await first.call("read")).toEqual(["a", "sk_test_value_4", "sk_test_value_4"]);
    first.runtime.dispose();
    second.runtime.dispose();
  } finally {
    delete process.env[SECRET];
    delete process.env[ORIGIN];
  }
});

test("ordinary codec preserves native tuples and unit and rejects unsupported values", () => {
  const params = new URLSearchParams([
    ["a", "1"],
    ["a", "2"],
  ]);
  const encoded = encodeTransportTuple([params, { a: 1 }]);
  expect(encoded.ok).toBe(true);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const decoded = decodeTransportTuple(encoded.encoded);
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) throw new Error(decoded.failure.reason);
  expect([...((decoded.value as unknown[])[0] as URLSearchParams)]).toEqual([...params]);
  const unit = encodeOperationResult(undefined);
  expect(unit.ok && decodeOperationResult(unit.encoded)).toEqual({ ok: true, value: undefined });
  const optional = encodeOperationResult({ nested: undefined });
  expect(optional.ok).toBe(true);
  if (!optional.ok) throw new Error(optional.failure.reason);
  const optionalResult = decodeOperationResult(optional.encoded);
  expect(optionalResult.ok).toBe(true);
  if (!optionalResult.ok) throw new Error(optionalResult.failure.reason);
  expect(optionalResult.value).toHaveProperty("nested", undefined);
  expect(encodeOperationResult([undefined]).ok).toBe(false);
  expect(encodeTransportTuple([() => 1]).ok).toBe(false);
});

test.each([undefined, "explicit-browser"] as const)(
  "interpreted server code reads its request event through getRequestEvent, across an await (%s)",
  async (contextMode) => {
    const host = await open(
      `"use server";
import { getRequestEvent } from "@solidjs/web";
export async function read() {
  const before = getRequestEvent();
  await 0;
  const after = getRequestEvent();
  return [before === after, after.request.url, after.request.method, after.request.headers.get("x-marker")];
}
`,
      "relaxed",
      [],
      undefined,
      contextMode,
    );
    const event = (marker: string) => ({
      event: {
        url: `http://karst.test/_server?m=${marker}`,
        method: "POST",
        headers: [["x-marker", marker]] as const,
      },
    });
    const [a, b] = await Promise.all([
      host.invoke("read", [], event("a")),
      host.invoke("read", [], event("b")),
    ]);
    expect(a).toEqual([true, "http://karst.test/_server?m=a", "POST", "a"]);
    expect(b).toEqual([true, "http://karst.test/_server?m=b", "POST", "b"]);
  },
);

test("interpreted server code calls a plain ESM helper and reads an ESM value live", async () => {
  const host = await open(
    `"use server";
import { heading, PREFIX, labels } from "./format";
export async function run(label: string) { return heading(PREFIX + label) + labels.length; }
`,
    "relaxed",
    [
      {
        path: "app/format.ts",
        source:
          '"use esm"; export function heading(label: string): string { return "title " + label; } export const PREFIX = "p:"; export const labels = ["a", "b"];',
      },
    ],
  );
  expect(externalTargetsOf(host.interpreted)).toEqual([
    ["PREFIX", "live-value/1"],
    ["heading", "linked-call/1"],
    ["labels", "live-value/1"],
  ]);
  expect(await host.invoke("run", ["x"])).toBe("title p:x2");
  expect(host.faults).toEqual([]);
});

test.each([false, true] as const)(
  "interpreted server code calls an ESM function it default-imports (effects analysis %s)",
  async (effectsAnalysis) => {
    const host = await open(
      `"use server";
import heading from "./format";
export async function run(label: string) { return heading(label); }
`,
      "relaxed",
      [
        {
          path: "app/format.ts",
          source:
            '"use esm"; export default function heading(label: string): string { return "title " + label; }',
        },
      ],
      effectsAnalysis || undefined,
    );
    expect(externalTargetsOf(host.interpreted)).toEqual([["default", "linked-call/1"]]);
    expect(await host.invoke("run", ["x"])).toBe("title x");
    expect(host.faults).toEqual([]);
  },
);

test.each(["relaxed", "strict"] as const)(
  "a %s interpreted module reads an ESM value live through its profile's crossing",
  async (profile) => {
    const host = await open(
      `"use server";
import { labels, tagged } from "./format";
export function read() { return labels.length + 0; }
export function readTagged() { return tagged.length + 0; }
`,
      profile,
      [
        {
          path: "app/format.ts",
          source: '"use esm"; export const labels = ["a", "b"]; export const tagged = [() => 1];',
        },
      ],
    );
    expect(moduleProfilesOf(host.interpreted)).toEqual([{ modulePath: "app/main.tsx", profile }]);
    expect(externalTargetsOf(host.interpreted)).toEqual([
      ["labels", "live-value/1"],
      ["tagged", "live-value/1"],
    ]);
    expect(await host.invoke("read")).toBe(2);
    // Relaxed code reads the ESM value itself. Strict code reads it through the strict crossing
    // adapter (copied, frozen data), which refuses a value that carries an executable.
    if (profile === "relaxed") expect(await host.invoke("readTagged")).toBe(1);
    else
      await expect(host.invoke("readTagged")).rejects.toMatchObject({
        code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      });
  },
);

test("interpreted server code reads another module's const as data, or as a value it is charged for", async () => {
  const theme = {
    path: "app/theme.ts",
    source: "function makeTheme() { return { x: 1 }; }\nexport const theme = makeTheme();",
  };
  const host = await open(
    `"use server";
import { theme } from "./theme";
export function read() { return theme.x + 0; }
`,
    "relaxed",
    [theme],
  );
  expect(await host.invoke("read")).toBe(1);
  // With effects analysis on, a const that may hold a class is a value: a read of it is charged
  // the value's row, which reaches every member of each class its initializer names (a static
  // getter included), so the read runs (effects admission plan T4). A const a static method's
  // `this` fills refuses in its own module, as an ambiguous load-time call.
  const repo = {
    path: "app/r.ts",
    source: "export class Repo { static get v() { return 1; } static self() { return this; } }",
  };
  const aliased = (initializer: string) =>
    open(
      `"use server";
import { Alias } from "./alias";
export function read() { return Alias.v + 0; }
`,
      "relaxed",
      [
        repo,
        {
          path: "app/alias.ts",
          source: `import { Repo } from "./r";\nexport const Alias = ${initializer};`,
        },
      ],
      true,
    );
  expect(await (await aliased("Repo")).invoke("read")).toBe(1);
  await expect(aliased("Repo.self()")).rejects.toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        modulePath: "app/alias.ts",
      }),
    ],
  });
});

test("relaxed server actions carry returned reload/respond selections and a thrown redirect, and refuse other thrown or unsupported helpers (KST_SERVER_ACTION_RESPONSE_UNSUPPORTED)", async () => {
  const host = await open(`"use server";
import { redirect, reload, respond } from "@solidjs/web";
export function act(mode: string) {
  if (mode === "reload") return reload({ revalidate: ["orders[1]", "customers"] });
  if (mode === "respond") return respond({ id: 1 }, { revalidate: [] });
  if (mode === "redirect") return redirect("/elsewhere");
  if (mode === "control") return reload({ revalidate: "orders\\x01" });
  if (mode === "nested-respond") return respond(respond(1, { revalidate: [] }), { revalidate: [] });
  if (mode === "nested-reload") return respond(reload(), { revalidate: [] });
  if (mode === "throw") throw reload({ revalidate: "orders" });
  if (mode === "throw-respond") throw respond(6, { revalidate: "orders" });
  if (mode === "throw-redirect") throw redirect("/about", { revalidate: [] });
  if (mode === "throw-redirect-script") throw redirect("javascript:alert(1)");
  return { plain: true };
}
`);
  const responses: unknown[] = [];
  const onResponse = (response: unknown) => {
    responses.push(response);
  };
  await expect(host.invoke("act", ["reload"], { onResponse })).resolves.toBeUndefined();
  await expect(host.invoke("act", ["respond"], { onResponse })).resolves.toEqual({ id: 1 });
  await expect(host.invoke("act", ["plain"], { onResponse })).resolves.toEqual({ plain: true });
  expect(responses).toEqual([{ revalidate: "orders[1],customers" }, { revalidate: "," }]);
  const refusal = (reason: string) => ({
    code: "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
    fault: "user",
    repair: { id: "use-supported-response-helper", params: { reason } },
  });
  for (const mode of ["redirect", "control", "nested-reload", "nested-respond"]) {
    await expect(host.invoke("act", [mode], { onResponse }), mode).rejects.toMatchObject(
      refusal("unsupported-response"),
    );
  }
  for (const mode of ["throw", "throw-respond"]) {
    await expect(host.invoke("act", [mode], { onResponse }), mode).rejects.toMatchObject(
      refusal("thrown"),
    );
  }
  // A thrown redirect is the action's outcome, as in the compiled executor.
  await expect(host.invoke("act", ["throw-redirect"], { onResponse })).resolves.toBeUndefined();
  expect(responses.at(-1)).toEqual({
    redirect: { status: 302, location: "/about" },
    revalidate: ",",
  });
  await expect(host.invoke("act", ["throw-redirect-script"], { onResponse })).rejects.toMatchObject(
    refusal("unsupported-response"),
  );
  await expect(host.invoke("act", ["reload"])).rejects.toMatchObject(refusal("outside-action"));
  expect(host.faults).toEqual([]);
});

test("relaxed async database reads and writes keep native builders local and cross narrowed packets", async () => {
  const host = await open(
    `"use server";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
import { eq } from "drizzle-orm";
export async function read(id: string) { return await drizzle.select({ id: task.id, title: task.title }).from(task).where(eq(task.id, id)); }
export async function write(id: string, title: string) { return await drizzle.update(task).set({ title }).where(eq(task.id, id)).returning({ id: task.id }); }
`,
    "relaxed",
    [
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db"; export const task = collection("task", { title: { type: "text", required: true } });',
      },
    ],
  );
  const calls: { path: readonly string[]; args: readonly unknown[] }[] = [];
  expect(
    await host.invoke("read", ["task-1"], {
      capabilityCall: (path, args) => {
        calls.push({ path, args });
        return { rows: [["task-1", "first"]] };
      },
    }),
  ).toEqual([{ id: "task-1", title: "first" }]);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    path: ["db", "query"],
    args: [
      {
        params: ["task-1"],
        reach: { reads: ["public.task"], writes: [] },
        operation: { kind: "select" },
      },
    ],
  });
  expect(
    await host.invoke("write", ["task-1", "updated"], {
      capabilityCall: (path, args) => {
        calls.push({ path, args });
        return { rows: [["task-1"]] };
      },
    }),
  ).toEqual([{ id: "task-1" }]);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({
    path: ["db", "query"],
    args: [
      {
        params: ["updated", "task-1"],
        reach: { writes: ["public.task"] },
        operation: { kind: "update" },
      },
    ],
  });
});

test("strict collection operations run as host call grants through the strict data adapter", async () => {
  const project = await deriveProject([
    {
      path: "app/main.tsx",
      source: `"use server"; "use strict-profile";
import { find, create, update, remove } from "karst/db";
export function list() { return find({ collection: "task", select: { title: true } }); }
export async function add(title: string) { return create({ collection: "task", data: { title }, select: { title: true } }); }
export function rename(id: string, title: string) { return update({ collection: "task", id, data: { title }, select: { title: true } }); }
export function drop(id: string) { return remove({ collection: "task", id }); }
export function smuggle() { const probe = () => "x"; return find({ collection: "task", where: { title: { equals: probe } } }); }
export function dated() { return find({ collection: "task", select: { due: true } }); }
`,
    },
    {
      path: "app/schema.ts",
      source:
        'import { collection } from "karst/db"; export const task = collection("task", { title: { type: "text", required: true }, due: { type: "date" } });',
    },
  ]);
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "shared-strict-db",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "strict",
      ssr: false,
      candidateDiscoveryMode: "nf",
    },
    base: { modulePath: "app/main.tsx", imports: project.files[0]!.imports },
  });
  const interpreted = interpretedRecordOf(artifact)!;
  expect(
    moduleProfilesOf(interpreted).find((row) => row.modulePath === "app/main.tsx")!.profile,
  ).toBe("strict");
  expect(
    interpreted.record.hostBindings.map((row) => [
      row.exportName,
      row.profile,
      row.operation,
      row.adapter,
    ]),
  ).toEqual(
    ["create", "find", "remove", "update"].map((name) => [
      name,
      "strict",
      "call",
      "strict-data/v1",
    ]),
  );
  const root = await mkdtemp(join(tmpdir(), "karst-shared-strict-db-"));
  const store = new FsArtifactStore(root);
  const image = await store.publish(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: image,
      artifactPins: { programId: "shared-strict-db", activationId: "shared-strict-db-activation" },
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
  });
  resources.push({ executor, root });
  await executor.loadVersion(
    image,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    interpreted,
    selected,
  );
  const projection = projectShape(artifact.entities ?? []);
  const authority = mintModuleDatabaseAuthority(
    artifact.serverTableEntities!,
    artifact.serverTableEntities!,
    projection,
  );
  const insertPreparation = {
    mutationId: "strict-db-create",
    contexts: Object.freeze({
      "public.task": Object.freeze({
        entity: artifact.entities!.find((row) => row.name === "task")!,
      }),
    }),
  };
  const reads: string[] = [];
  const writes: { op: string; values?: unknown }[] = [];
  let rows: readonly Record<string, unknown>[] = [];
  // Collection reads are relational queries over positional rows, columns in collection field order.
  let readRows: readonly unknown[][] = [];
  const databaseQuery = stagedModuleDatabaseQuery({
    authority,
    projection,
    transaction: {
      project: {
        executeAuthorized: async (statement: { sql: string }) => {
          reads.push(statement.sql);
          return readRows;
        },
      },
    } as unknown as ApplicationTransaction,
    writeStage: {
      writeRowsIn: async (_transaction, ops) => {
        writes.push(
          ...ops.map((op) => ({ op: op.op, ...("values" in op ? { values: op.values } : {}) })),
        );
        return ops.map(() => ({ affectedRows: 1, rows: [...rows] }));
      },
    },
  });
  const invoke = (
    entry: string,
    args: readonly unknown[],
    read: readonly unknown[][],
    written: readonly Record<string, unknown>[] = [],
  ) => {
    readRows = read;
    rows = written;
    const route = interpretedRouteOf(artifact, entry);
    return executor.invoke(image, route.handler.id, args, {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
      insertPreparation,
      capabilityCall: moduleCapabilityCall(
        {},
        {
          version: artifact.v,
          route,
          serverTableEntities: artifact.serverTableEntities,
          moduleAuthority: authority,
          collectionGeneration: artifact.serverCollectionFacts!.generation,
          insertPreparation,
          databaseQuery,
        },
      ),
    });
  };
  expect(await invoke("list", [], [["first"]])).toEqual([{ title: "first" }]);
  expect(
    await invoke(
      "add",
      ["fresh"],
      [["fresh"]],
      [{ id: "00000000-0000-8000-8000-000000000001", title: "fresh" }],
    ),
  ).toEqual({
    title: "fresh",
  });
  expect(
    await invoke(
      "rename",
      ["00000000-0000-8000-8000-000000000001", "renamed"],
      [["renamed"]],
      [{ id: "00000000-0000-8000-8000-000000000001", title: "renamed" }],
    ),
  ).toEqual({ title: "renamed" });
  expect(
    await invoke(
      "drop",
      ["00000000-0000-8000-8000-000000000001"],
      [],
      [{ id: "00000000-0000-8000-8000-000000000001", title: "renamed", due: null }],
    ),
  ).toEqual({
    id: "00000000-0000-8000-8000-000000000001",
    title: "renamed",
    due: null,
  });
  expect(writes).toEqual([
    { op: "insert", values: { title: "fresh" } },
    { op: "update", values: { title: "renamed" } },
    { op: "delete", values: {} },
  ]);
  // A strict closure crosses only as a callable handle, which the collection operation refuses as a value.
  await expect(invoke("smuggle", [], [])).rejects.toMatchObject({
    code: "KST_COLLECTION_OPERATION_INVALID",
  });
  // A date field settles as a host Date with the same epoch, which transport encodes.
  expect(await invoke("dated", [], [[new Date(0)]])).toEqual([{ due: new Date(0) }]);
  expect(writes).toHaveLength(3);
});

test("native query and action references select one interpreted server route per callable", async () => {
  const pins = { programId: "shared-native", activationId: "shared-native-activation" };
  const project = await deriveProject(
    [
      {
        path: "app/main.tsx",
        source:
          'import { query, action } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { read } from "./read"; import { write } from "./server"; export const tasks = withLiveRefresh(query(read, "tasks")); export const save = action(write, "save"); export default function App() { return <main>tasks</main>; }',
      },
      {
        path: "app/read.ts",
        source:
          'import { GET } from "@solidjs/web/server-functions"; export const read = GET(async (value: string): Promise<string> => { "use server"; await 0; return value; });',
      },
      {
        path: "app/server.ts",
        source:
          '"use server"; export async function write(value: string): Promise<string> { await 0; return value; }',
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  const native = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "shared-native",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    },
    base: {
      modulePath: "app/main.tsx",
      imports: project.files[0]!.imports,
      nativeSolidDataOperations: native,
      serverOperations: project.serverOperations,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-shared-native-"));
  const store = new FsArtifactStore(root);
  const image = await store.publish(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: image,
      artifactPins: pins,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
  });
  resources.push({ executor, root });
  await executor.loadVersion(
    image,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    interpretedRecordOf(artifact),
    selected,
  );
  expect(artifact.routes).toEqual([]);
  expect(interpretedRoutesOf(artifact)).toHaveLength(2);
  for (const row of native.operations.serverReferences) {
    const routes = interpretedRoutesOf(artifact).filter(
      (route) => route.path === serverRoutePathOf(row.callableId),
    );
    expect(routes).toHaveLength(1);
    expect(routes[0]!.handler.kind).toBe("nf");
    if (routes[0]!.handler.kind !== "nf") throw new Error("expected linked route");
    expect(
      await executor.invoke(image, routes[0]!.handler.id, ["native"], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: 1234,
      }),
    ).toBe("native");
  }
});

// A Router key is a Solid cache-sharing key, not a producer identity (backlog #1131).
test.each(["esm", "interpreter"] as const)(
  "two %s Router queries with one Router key each read through their own server function",
  async (defaultExecutor) => {
    const pins = { programId: "shared-key", activationId: "shared-key-activation" };
    const data = (label: string) =>
      `import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; async function load(value: string): Promise<string> { "use server"; return "${label} loaded " + value; } export const items = withLiveRefresh(query(load, "items"));`;
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { createMemo } from "solid-js"; import { items } from "./dashboard/data"; import { items as tasks } from "./tasks/data"; export default function App() { const first = createMemo(() => items("x")); const second = createMemo(() => tasks("x")); return <main>{first()}{second()}</main>; }',
        },
        { path: "app/dashboard/data.ts", source: data("dashboard") },
        { path: "app/tasks/data.ts", source: data("tasks") },
      ],
      { routing: undefined, artifactPins: pins },
    );
    const native = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "app/main.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    expect(
      native.operations.queries
        .map((query) => [query.modulePath, query.exportName, query.routerKey])
        .sort(),
    ).toEqual([
      ["app/dashboard/data.ts", "items", "items"],
      ["app/tasks/data.ts", "items", "items"],
    ]);
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "shared-key",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: {
        defaultExecutor: { client: defaultExecutor, server: defaultExecutor },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      base: {
        modulePath: "app/main.tsx",
        imports: project.files[0]!.imports,
        nativeSolidDataOperations: native,
        serverOperations: project.serverOperations,
      },
    });
    const root = await mkdtemp(join(tmpdir(), "karst-shared-key-"));
    const store = new FsArtifactStore(root);
    const image = await store.publish(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: image,
        artifactPins: pins,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    // A request binds each producer to its own source server reference.
    const bindings = selectedArtifactQueryBindingsForInvocation(selected);
    expect(bindings).toEqual(
      native.operations.queries.map((query) => ({
        modulePath: query.modulePath,
        exportName: query.exportName,
        sourceServerReferenceId: query.sourceServerReferenceId,
      })),
    );
    expect(new Set(bindings.map((binding) => binding.sourceServerReferenceId)).size).toBe(2);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: artifact.tenantId,
      deadlineMs: 4000,
    });
    resources.push({ executor, root });
    await executor.loadVersion(
      image,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      interpretedRecordOf(artifact),
      selected,
    );
    const routes = [...artifact.routes, ...interpretedRoutesOf(artifact)];
    const answers: Record<string, unknown> = {};
    for (const query of native.operations.queries) {
      const source = native.operations.serverReferences.find(
        (row) => row.serverReferenceId === query.sourceServerReferenceId,
      )!;
      const route = routes.find((row) => row.path === serverRoutePathOf(source.callableId))!;
      expect(route.handler.kind).toBe(defaultExecutor === "esm" ? "module" : "nf");
      answers[query.modulePath] = await executor.invoke(
        image,
        (route.handler as { readonly id: string }).id,
        ["x"],
        { event: { url: "http://karst.test/_server", method: "POST", headers: [] }, nowMs: 1234 },
      );
    }
    expect(answers).toEqual({
      "app/dashboard/data.ts": "dashboard loaded x",
      "app/tasks/data.ts": "tasks loaded x",
    });
  },
);
