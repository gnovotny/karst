import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";

import { build } from "esbuild";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";
import * as nfSchema from "@karst/nf-core";
import type { NfExecutionProfile } from "@karst/nf-core";

import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
  NfPublicationError,
} from "../../authoring/src/publish";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs";
import { deriveProject } from "../../authoring/src/project-derive";
import type { VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { programServerHostErrorOf } from "../src/program-server-host-protocol.js";
import { isModuleExecutorRefusal, ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf, nfArtifact } from "./fixtures/nf.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";

const TENANT = "tenant-linked-differential";
const NOW_MS = 1_704_067_200_000;
const CURRENT_USER = Object.freeze({
  id: "user:differential",
  name: "Differential",
  email: "differential@example.test",
});
const EVENT = Object.freeze({
  url: "http://karst.test/_server",
  method: "POST",
  headers: [] as const,
});

const PROFILE: NfExecutionProfile = Object.freeze({
  id: "bounded-nf/server-v1",
  interpreterAbi: INTERPRETER_ABI,
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  projection: "server",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: Object.freeze({
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
  invocationResources: Object.freeze({
    fuel: 100_000,
    allocation: 100_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
});

interface Observation {
  readonly values: readonly unknown[];
  readonly state: readonly unknown[];
  readonly order: readonly string[];
  readonly exceptions: readonly { readonly name: string; readonly caught: boolean }[];
  readonly effects: readonly string[];
  readonly callbackIdentity: readonly boolean[];
}

type Sources = Readonly<Record<string, string>>;

const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const INTERPRETED_ADMISSION = Object.freeze({
  ...DEFAULT_ADMISSION_CONFIGURATION_V1,
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const);

const roots: string[] = [];
const executors: ModuleExecutor[] = [];

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function sourceRows(sources: Sources) {
  return Object.entries(sources).map(([path, source]) => ({ path, source }));
}

function request() {
  return { event: EVENT, nowMs: NOW_MS, currentUser: CURRENT_USER };
}

async function storedImage(root: string, artifact: VersionArtifact) {
  const store = new FsArtifactStore(root);
  const publishedId = await store.publish(artifact);
  const stored = await store.getImage(artifact.tenantId, artifact.v);
  expect(stored.releaseImageId).toBe(publishedId);
  return stored;
}

async function executorAt(root: string): Promise<ModuleExecutor> {
  const executor = new ModuleExecutor({ artifactRoot: root, tenantId: TENANT, deadlineMs: 4_000 });
  executors.push(executor);
  return executor;
}

async function runEsm(sources: Sources, entry: string, args: readonly unknown[]): Promise<unknown> {
  return (await activateEsm(sources))(entry, args);
}

/**
 * Build, store and load a complete-ESM image once; returns the invoker by entry name. Complete ESM
 * treats `"use interpreter"` as a no-op string statement, while the publisher would place that
 * module in the linked partition, so this vehicle publishes the sources without the directive.
 */
async function activateEsm(sources: Sources, effectsAnalysis = true) {
  const esmSources = Object.fromEntries(
    Object.entries(sources).map(([path, source]) => [
      path,
      source.replace(/^"use interpreter";\n/gmu, ""),
    ]),
  );
  const project = await deriveProject(
    sourceRows(esmSources),
    effectsAnalysis ? undefined : { routing: undefined, effectsAnalysis: false },
  );
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    ...(effectsAnalysis
      ? {}
      : {
          admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false },
        }),
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
  const root = await tempRoot("karst-linked-differential-esm-");
  const stored = await storedImage(root, artifact);
  const executor = await executorAt(root);
  await executor.loadVersion(
    stored.releaseImageId,
    stored.artifact.serverModules,
    stored.artifact.routes,
    stored.artifact.serverPackages,
    stored.artifact.v,
  );
  return (entry: string, args: readonly unknown[]) => {
    const route = stored.artifact.routes.find(
      (candidate) => candidate.path === `app/main.tsx/${entry}`,
    );
    if (route?.handler.kind !== "module") throw new Error(`missing admitted ESM route ${entry}`);
    return executor.invoke(stored.releaseImageId, route.handler.id, args, request());
  };
}

/** The producer's artifact under an explicit admission configuration (no fixture overlay). */
async function buildLinked(
  sources: Sources,
  admissionConfiguration: typeof DEFAULT_ADMISSION_CONFIGURATION_V1 = INTERPRETED_ADMISSION,
  profile: NfExecutionProfile = PROFILE,
) {
  const project = await deriveProject(
    sourceRows(sources),
    admissionConfiguration.effectsAnalysis === false
      ? { routing: undefined, effectsAnalysis: false }
      : undefined,
  );
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile,
    admissionConfiguration,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
}

let linkedVersion = 0;

/** The producer-built interpreted fixture: `app/main.tsx` is its carrier, other sources ride beside it. */
function linkedOf(
  sources: Sources,
  profile: NfExecutionProfile = PROFILE,
): Promise<VersionArtifact> {
  linkedVersion += 1;
  return nfArtifact({
    v: `linked-differential-${linkedVersion}`,
    tenantId: TENANT,
    source: sources["app/main.tsx"]!,
    additionalSources: Object.entries(sources)
      .filter(([path]) => path !== "app/main.tsx")
      .map(([path, source]) => ({ path, source })),
    profile,
  });
}

/** Store, admit and activate an interpreted image; returns the invoker by route path. */
async function activateLinked(executor: ModuleExecutor, root: string, artifact: VersionArtifact) {
  return (await loadLinked(executor, root, artifact)).invoke;
}

/** `activateLinked`, also returning the admitted image a program pins. */
async function loadLinked(executor: ModuleExecutor, root: string, artifact: VersionArtifact) {
  const stored = await storedImage(root, artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact: stored.artifact,
    authority: {
      releaseImageId: stored.releaseImageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  await executor.loadVersion(
    stored.releaseImageId,
    stored.artifact.serverModules,
    stored.artifact.routes,
    stored.artifact.serverPackages,
    stored.artifact.v,
    interpretedRecordOf(stored.artifact),
    selected,
  );
  const invoke = (entry: string, args: readonly unknown[] = []) =>
    executor.invoke(
      stored.releaseImageId,
      interpretedRouteOf(stored.artifact, entry).handler.id,
      args,
      request(),
    );
  return { invoke, selected };
}

async function runLinked(
  sources: Sources,
  entry: string,
  args: readonly unknown[],
): Promise<unknown> {
  const artifact = await linkedOf(sources);
  const root = await tempRoot("karst-linked-differential-nf-");
  const invoke = await activateLinked(await executorAt(root), root, artifact);
  return invoke(entry, args);
}

async function runNative(
  sources: Sources,
  entry: string,
  args: readonly unknown[],
): Promise<unknown> {
  const root = await tempRoot("karst-linked-differential-native-");
  for (const [path, source] of Object.entries(sources)) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, source, "utf8");
  }
  const driver = join(root, "driver.ts");
  await writeFile(
    driver,
    [
      'import { parentPort, workerData } from "node:worker_threads";',
      'import { createRoot } from "solid-js";',
      'import { __setCurrentUser } from "karst/auth";',
      `import { ${entry} as entry } from "./app/main.tsx";`,
      "__setCurrentUser(workerData.currentUser);",
      "Promise.resolve(createRoot(() => entry(...workerData.args))).then(",
      "  (value) => {",
      "    try { parentPort.postMessage({ ok: true, value }); }",
      "    catch { parentPort.postMessage({ ok: false, error: { name: 'ResultValueError', code: 'KST_SERVER_RESULT_NOT_TRANSPORTABLE', fault: 'user' } }); }",
      "  },",
      "  (error) => parentPort.postMessage({ ok: false, error: { name: error?.name, message: error?.message, code: error?.code, fault: error?.fault } }),",
      ");",
      "",
    ].join("\n"),
    "utf8",
  );
  const compiled = await build({
    entryPoints: [driver],
    absWorkingDir: root,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    write: false,
    logLevel: "silent",
    nodePaths: [join(import.meta.dirname, "../node_modules")],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "true" },
    plugins: [
      solidBuildTokensPlugin(false),
      {
        name: "differential-current-user",
        setup(plugin) {
          plugin.onResolve({ filter: /^karst\/auth$/ }, () => ({
            path: "current-user",
            namespace: "differential",
          }));
          plugin.onLoad({ filter: /.*/, namespace: "differential" }, () => ({
            loader: "js",
            contents: [
              "let value = null;",
              "export function __setCurrentUser(next) { value = next; }",
              "export function currentUser() { return value; }",
            ].join("\n"),
          }));
        },
      },
    ],
  });
  const output = compiled.outputFiles[0]?.text;
  if (output === undefined) throw new Error("native compiler produced no Worker output");
  return new Promise((resolve, reject) => {
    const worker = new Worker(output, {
      eval: true,
      workerData: { args, currentUser: CURRENT_USER },
    });
    worker.once(
      "message",
      (message: {
        readonly ok: boolean;
        readonly value?: unknown;
        readonly error?: { readonly name?: string; readonly message?: string };
      }) => {
        void worker.terminate().then(() => {
          if (message.ok) resolve(message.value);
          else reject(Object.assign(new Error(message.error?.message), message.error));
        }, reject);
      },
    );
    worker.once("error", reject);
  });
}

const SEMANTIC_SOURCES: Sources = {
  "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
import { drive as crossFileAlias, throwEsm } from "./tools";
import { callImportedRequires } from "./requires-bridge";

let nfState = 0;
const privateOffset = 4;
function requires(value) { return value + 1; }
export function shared(value) { nfState = nfState + 1; return value + privateOffset; }
export function selected(value) { return value + privateOffset; }
export function invokeSync(callback, value) { return callback(value); }
export function writeThenThrow() { nfState = nfState + 1; throw new Error("write-then-throw"); }
export function first(value) { return shared(value); }
export function second(value) { return shared(value); }

export function observe(input) {
  let esmExceptionName = "missing";
  try { throwEsm(); } catch (error) { esmExceptionName = error.name; }
  let caughtName = "missing";
  try { throw new Error("caught-in-nf"); } catch (error) { caughtName = error.name; }
  const firstValue = first(input.seed);
  const secondValue = second(input.seed);
  const selectedFunction = selected;
  const syncValue = invokeSync((value) => value + privateOffset, input.seed);
  const localRequiresValue = requires(input.seed);
  const importedRequiresValue = callImportedRequires(input.seed);
  let writeExceptionName = "missing";
  try { writeThenThrow(); } catch (error) { writeExceptionName = error.name; }
  return crossFileAlias(
    input,
    firstValue,
    secondValue,
    nfState,
    selectedFunction(input.seed),
    selectedFunction === selected,
    syncValue, localRequiresValue, importedRequiresValue,
    currentUser().id,
    caughtName,
    esmExceptionName,
    writeExceptionName,
  );
}
`,
  "app/tools.tsx": `"use server";
"use esm";
import { currentUser } from "karst/auth";

let esmState = 0;
export function requires(value) { return value + 2; }
export function throwEsm() { throw new Error("esm-authored"); }
export function drive(
  input, firstValue, secondValue, nfState, selectedValue, selectedIdentity,
  syncValue, localRequiresValue, importedRequiresValue,
  capabilityValue, caughtName, esmExceptionName, writeExceptionName,
) {
  const order = [];
  const effects = [];
  const exceptions = [
    { name: caughtName, caught: true },
    { name: esmExceptionName, caught: true },
    { name: writeExceptionName, caught: true },
  ];
  order.push("first");
  order.push("second");
  esmState = esmState + 1;
  effects.push("capability:" + capabilityValue);
  effects.push("esm-capability:" + currentUser().id);
  order.push("esm");
  order.push("complete");
  effects.push("write-before-throw");
  return {
    values: [
      firstValue, secondValue, selectedValue, input.nowMs, selectedValue + 1,
      [selectedValue + 2, selectedValue + 3], syncValue,
      localRequiresValue, importedRequiresValue, input.nowMs,
    ],
    state: [nfState, esmState],
    order,
    exceptions,
    effects,
    callbackIdentity: [selectedIdentity],
  };
}
`,
  "app/requires-bridge.tsx": `"use server";
"use esm";
import { requires } from "./tools";
export function callImportedRequires(value) { return requires(value); }
`,
};

function simpleSources(executionDirective?: "use esm" | "use interpreter"): Sources {
  return {
    "app/main.tsx": [
      '"use server";',
      ...(executionDirective === undefined ? [] : [`"${executionDirective}";`]),
      "export function observe(input) {",
      '  return { values: [input.nowMs], state: [1], order: ["run"], exceptions: [], effects: [], callbackIdentity: [true] };',
      "}",
      "",
    ].join("\n"),
  };
}

describe("NF three-vehicle differential", () => {
  it("compares one cloneable observation built independently in all three realms", async () => {
    const input = Object.freeze({ seed: 3, nowMs: NOW_MS });
    const native = (await runNative(SEMANTIC_SOURCES, "observe", [input])) as Observation;
    const esm = (await runEsm(SEMANTIC_SOURCES, "observe", [input])) as Observation;
    const linked = (await runLinked(SEMANTIC_SOURCES, "observe", [input])) as Observation;
    expect(linked).toEqual(esm);
    expect(esm).toEqual(native);
    expect(linked.values).toEqual([7, 7, 7, NOW_MS, 8, [9, 10], 7, 4, 5, NOW_MS]);
    expect(linked.state).toEqual([3, 1]);
    expect(linked.order).toEqual(["first", "second", "esm", "complete"]);
    expect(linked.callbackIdentity).toEqual([true]);
    expect(linked.exceptions).toEqual([
      { name: "Error", caught: true },
      { name: "Error", caught: true },
      { name: "Error", caught: true },
    ]);
    expect(linked.effects).toEqual([
      "capability:user:differential",
      "esm-capability:user:differential",
      "write-before-throw",
    ]);
  }, 30_000);

  it("refuses the same uncaught authored exception in every vehicle", async () => {
    const sources: Sources = {
      "app/main.tsx":
        '"use server";\n"use interpreter";\nexport function read() { throw new Error("uncaught-authored"); }\n',
    };
    await expect(runLinked(sources, "read", [])).rejects.toBeDefined();
    await expect(runEsm(sources, "read", [])).rejects.toBeDefined();
    await expect(runNative(sources, "read", [])).rejects.toBeDefined();
  }, 30_000);

  it("treats use interpreter as a native/ESM no-op and a linked ownership constraint", async () => {
    const sources = simpleSources("use interpreter");
    const input = { nowMs: NOW_MS };
    const native = await runNative(sources, "observe", [input]);
    const esm = await runEsm(sources, "observe", [input]);
    const linked = await runLinked(sources, "observe", [input]);
    expect(linked).toEqual(esm);
    expect(esm).toEqual(native);
  }, 30_000);

  it("treats use esm as an ordinary directive in native and complete ESM", async () => {
    const sources = simpleSources("use esm");
    const input = { nowMs: NOW_MS };
    expect(await runEsm(sources, "observe", [input])).toEqual(
      await runNative(sources, "observe", [input]),
    );
    expect((await buildLinked(sources)).serverRecordId).toBeUndefined();
  }, 30_000);

  it("keeps an inferred server module on complete ESM while preserving native behavior", async () => {
    const sources = simpleSources();
    const input = { nowMs: NOW_MS };
    expect(await runEsm(sources, "observe", [input])).toEqual(
      await runNative(sources, "observe", [input]),
    );
    expect(
      (await buildLinked(sources, DEFAULT_ADMISSION_CONFIGURATION_V1)).serverRecordId,
    ).toBeUndefined();
  }, 30_000);

  it("preserves ESM Promises and NF callbacks through overlapping async work", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { drive } from "./tools";

const privateOffset = 4;
export function observe(input) {
  return drive(
    input,
    (value) => value + privateOffset,
    (value) => value + privateOffset,
  );
}
`,
      "app/tools.tsx": `"use server";
"use esm";

export async function drive(input, firstCallback, secondCallback) {
  const order = [];
  const values = [];
  const first = Promise.resolve().then(() => {
    order.push("first-callback");
    values.push(firstCallback(input.seed));
  });
  const second = Promise.resolve().then(() => {
    order.push("second-callback");
    values.push(secondCallback(input.seed + 1));
  });
  const promiseIdentity = Promise.resolve(first) === first;
  const callbackIdentity = firstCallback === firstCallback && secondCallback === secondCallback;
  await Promise.all([first, second]);
  order.push("complete");
  return {
    values: [values[0], values[1], input.nowMs],
    state: [],
    order,
    exceptions: [],
    effects: [],
    callbackIdentity: [callbackIdentity, promiseIdentity],
  };
}
`,
    };
    const input = Object.freeze({ seed: 3, nowMs: NOW_MS });
    const native = (await runNative(sources, "observe", [input])) as Observation;
    const esm = (await runEsm(sources, "observe", [input])) as Observation;
    const linked = (await runLinked(sources, "observe", [input])) as Observation;
    expect(linked).toEqual(esm);
    expect(esm).toEqual(native);
    expect(linked).toEqual({
      values: [7, 8, NOW_MS],
      state: [],
      order: ["first-callback", "second-callback", "complete"],
      exceptions: [],
      effects: [],
      callbackIdentity: [true, true],
    });
  }, 30_000);

  it("returns the ESM-owned async result through a non-async NF entry", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { later } from "./tools";
export function read(value) { return later(value); }
`,
      "app/tools.tsx": `"use server";
"use esm";
export async function later(value) { return value + 1; }
`,
    };
    const native = await runNative(sources, "read", [3]);
    const esm = await runEsm(sources, "read", [3]);
    const linked = await runLinked(sources, "read", [3]);
    expect(linked).toEqual(esm);
    expect(esm).toEqual(native);
    expect(linked).toBe(4);
  }, 30_000);

  it("invokes an NF callback before its ESM Promise settles", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
import { beforeSettlement } from "./tools";
export function observeCurrent(next) { return [next + 1, currentUser().id]; }
export function read(value) { return beforeSettlement(observeCurrent, value); }
`,
      "app/tools.tsx": `"use server";
"use esm";
export function beforeSettlement(callback, value) {
  const observed = callback(value);
  return Promise.resolve(observed);
}
`,
    };
    const native = await runNative(sources, "read", [3]);
    const esm = await runEsm(sources, "read", [3]);
    const linked = await runLinked(sources, "read", [3]);
    expect(linked).toEqual(esm);
    expect(esm).toEqual(native);
    expect(linked).toEqual([4, "user:differential"]);
  }, 30_000);

  it("agrees on non-entry typed async Promise behavior in every vehicle", async () => {
    const source = [
      '"use server";',
      '"use interpreter";',
      "export async function inner(value: number): Promise<number> { return value + 1; }",
      "export function read(value: number) { return typeof inner(value).then; }",
      "",
    ].join("\n");
    await expect(runNative({ "app/main.tsx": source }, "read", [3])).resolves.toBe("function");
    await expect(runEsm({ "app/main.tsx": source }, "read", [3])).resolves.toBe("function");

    // Ordinary relaxed interpretation runs async declarations; the Promise is a native one.
    await expect(runLinked({ "app/main.tsx": source }, "read", [3])).resolves.toBe("function");
  }, 30_000);

  it("refuses an ESM-retained NF callback after its invocation settles", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { armLate, readLateCode } from "./tools";
export function callbackValue() { return 7; }
export function arm() { return armLate(callbackValue); }
export function probe() { return readLateCode(); }
`,
      "app/tools.tsx": `"use server";
"use esm";
let lateCode = "pending";
export function armLate(callback) {
  Promise.resolve().then(() => {
    try { callback(); lateCode = "called"; }
    catch (error) { lateCode = error.code ?? "missing-code"; }
  });
  return "settled";
}
export function readLateCode() { return lateCode; }
`,
    };
    const root = await tempRoot("karst-linked-retained-callback-");
    const invoke = await activateLinked(await executorAt(root), root, await linkedOf(sources));
    await expect(invoke("arm")).resolves.toBe("settled");
    // The shared runtime refuses the retained handle once its invocation drained (KST_CALLABLE_OUTSIDE_INVOCATION).
    await expect(invoke("probe")).resolves.toBe("KST_CALLABLE_OUTSIDE_INVOCATION");
  }, 30_000);

  // The other excluded rows are proven at their owners: nf qualification.test.ts
  // ("refuses an NF module cycle…", "refuses property mutation of a frozen invocation input")
  // and daemon publish.test.ts ("a forced linked module refuses an unsupported package library…",
  // "both execution directives refuse…", "a function-prologue execution directive refuses…",
  // "an unsupported NF initializer alias refuses…"). A non-callable ESM value binding has no
  // owner-level proof, so it stays here. NF-authored await, yield and promise continuations are
  // qualification.test.ts "refuses Await anywhere…", "refuses Yield anywhere…" and
  // "refuses an NF-authored direct then continuation".
  it("refuses an external project value binding before store publication or Worker activation", async () => {
    const root = await tempRoot("karst-linked-refusal-");
    let publishes = 0;
    let caught: unknown;
    try {
      // With effects analysis on: off mode binds the escaping value live under the open authority.
      const artifact = await buildLinked(
        {
          "app/main.tsx":
            '"use server";\n"use interpreter";\nimport { value } from "./tools";\nexport function read() { return value; }\n',
          "app/tools.tsx": '"use esm";\nexport const value = 1;\n',
        },
        INTERPRETED_ADMISSION,
      );
      publishes += 1;
      await activateLinked(await executorAt(root), root, artifact);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NfPublicationError);
    expect((caught as NfPublicationError).diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
      }),
    );
    expect(publishes).toBe(0);
    expect(await readdir(root)).toEqual([]);
  }, 30_000);

  it("keeps runtime fuel outside authored observations and never falls back on activation failure", async () => {
    const sources: Sources = {
      "app/main.tsx":
        '"use server";\n"use interpreter";\nconst initialized = 7;\nexport function read() { return initialized; }\n',
    };
    const root = await tempRoot("karst-linked-nonfallback-");
    const executor = await executorAt(root);
    const readGood = await activateLinked(executor, root, await linkedOf(sources));
    await expect(readGood("read")).resolves.toBe(7);

    const wrap = vi.spyOn(nfSchema, "wrapFnAsModule");
    await expect(
      linkedOf(sources, {
        ...PROFILE,
        workerEnvironmentAbi: "worker-environment/2",
      }),
    ).rejects.toMatchObject({
      diagnostics: [
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          reason: "profile-descriptor-mismatch",
        }),
      ],
    });
    await expect(readGood("read")).resolves.toBe(7);

    const exhausted = await linkedOf(sources, {
      ...PROFILE,
      activationResources: { ...PROFILE.activationResources, fuel: 0 },
    });
    // The interpreted route stays a record route even when activation rejects the worker
    // profile; it is never rewritten as a fallback module route.
    const failedRoute = interpretedRouteOf(exhausted, "read");
    expect(
      exhausted.routes.some(
        (row) => row.handler.kind === "module" && row.handler.id === failedRoute.handler.id,
      ),
    ).toBe(false);
    // Load-time work past the activation fuel is the author's: a fresh start reports KST_SERVER_MODULE_INIT_FAILED
    // and names the KST_FUEL_EXHAUSTED cause.
    await expect(activateLinked(executor, root, exhausted)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_INIT_FAILED",
      repair: { params: { causeCode: "KST_FUEL_EXHAUSTED" } },
    });
    await expect(readGood("read")).resolves.toBe(7);
    expect(wrap).not.toHaveBeenCalled();
    wrap.mockRestore();
  }, 30_000);

  it("keeps native and complete ESM executable where only linked qualification refuses", async () => {
    const awaitSources: Sources = {
      "app/main.tsx":
        '"use server";\n"use interpreter";\nimport { later } from "./tools";\nexport async function read(value) { return await later(value); }\n',
      "app/tools.tsx":
        '"use server";\n"use esm";\nexport async function later(value) { return value + 1; }\n',
    };
    await expect(runNative(awaitSources, "read", [3])).resolves.toBe(4);
    await expect(runEsm(awaitSources, "read", [3])).resolves.toBe(4);

    const continuationSources: Sources = {
      "app/main.tsx":
        '"use server";\n"use interpreter";\nimport { later } from "./tools";\nexport function read() { return later().then((value) => value + 1); }\n',
      "app/tools.tsx": '"use server";\n"use esm";\nexport async function later() { return 1; }\n',
    };
    await expect(runNative(continuationSources, "read", [])).resolves.toBe(2);
    await expect(runEsm(continuationSources, "read", [])).resolves.toBe(2);

    const directiveSources: Sources = {
      "app/main.tsx":
        '"use server";\n"use esm";\n"use interpreter";\nexport function read() { return 1; }\n',
    };
    await expect(runNative(directiveSources, "read", [])).resolves.toBe(1);
    await expect(runEsm(directiveSources, "read", [])).resolves.toBe(1);
  }, 30_000);

  it("binds exactly the transported arguments to a rest parameter in ESM and the interpreter", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
export function read(name, ...rest) { return [name, rest.length, rest[0] === undefined, rest[0] ?? null]; }
`,
    };
    const esm = await activateEsm(sources);
    const root = await tempRoot("karst-linked-differential-rest-");
    const linked = await activateLinked(await executorAt(root), root, await linkedOf(sources));
    // An omitted trailing argument and an explicit `undefined` differ in `rest.length`.
    for (const [args, expected] of [
      [["new"], ["new", 0, true, null]],
      [
        ["new", undefined],
        ["new", 1, true, null],
      ],
      [
        ["rename", "p1"],
        ["rename", 1, false, "p1"],
      ],
    ] as const) {
      expect(await esm("read", args)).toEqual(expected);
      expect(await linked("read", args)).toEqual(expected);
    }
  }, 30_000);

  it("runs object-literal methods with the same results in ESM and the interpreter", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
export async function observe(base) {
  const key = "dyn";
  const log = [];
  const counter = {
    count: base,
    add(step = 1) { this.count += step; return this.count; },
    async later() { const value = await this.count; return value * 2; },
    lifted() { return [1, 2].map((x) => x + this.count); },
    self() { return this; },
  };
  const named = { [(log.push("key"), key + "amic")](x) { return [x, counter.count]; } };
  const plain = { next(x) { return x + 1; }, async wait() { return 1; }, 7() {} };
  const borrowed = counter.self;
  const copy = { ...counter, count: 100 };
  const unbound = borrowed() === undefined;
  return {
    calls: [counter.add(), counter.add(2), named.dynamic("v"), await counter.later(), counter.lifted()],
    receivers: [copy.add(), counter.count, counter.add.call({ count: 7 }), counter.add.bind(copy)(5), unbound],
    plain: [plain.next.name, plain.wait.name, plain[7].name, plain.next.length, typeof plain.wait],
    callbacks: [3, 4].map(plain.next),
    shape: [Object.keys(plain), await plain.wait(), log],
  };
}
`,
    };
    const expected = {
      calls: [2, 4, ["v", 4], 8, [5, 6]],
      receivers: [101, 4, 8, 106, true],
      plain: ["next", "wait", "7", 1, "function"],
      callbacks: [4, 5],
      shape: [["7", "next", "wait"], 1, ["key"]],
    };
    expect(await runEsm(sources, "observe", [1])).toEqual(expected);
    expect(await runLinked(sources, "observe", [1])).toEqual(expected);
  }, 30_000);

  it("runs Symbol keys as ESM does", async () => {
    // A host stream iterates through its Symbol.asyncIterator; a Symbol-keyed record spreads,
    // freezes, converts and serializes natively; a template on a Symbol throws the native TypeError.
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";

export async function observe() {
  const res = new Response("abc");
  const it = res.body[Symbol.asyncIterator]();
  let bytes = 0;
  let step = await it.next();
  while (!step.done) {
    bytes += step.value.length;
    step = await it.next();
  }
  const tagged = { [Symbol.toStringTag]: "Box", n: 1 };
  const copy = { ...tagged };
  const frozen = Object.freeze({ ...copy, m: 2 });
  let template = "none";
  try {
    template = \`\${Symbol.iterator}\`;
  } catch (error: any) {
    template = error.name + ":" + error.message;
  }
  return {
    bytes,
    text: [String(copy), \`\${copy}\`, copy + ""],
    keys: Object.keys(copy),
    json: JSON.stringify(frozen),
    frozen: [Object.isFrozen(frozen), frozen[Symbol.toStringTag]],
    template,
  };
}
`,
    };
    const esm = await runEsm(sources, "observe", []);
    expect(await runLinked(sources, "observe", [])).toEqual(esm);
    expect(esm).toEqual(await runNative(sources, "observe", []));
    expect(esm).toEqual({
      bytes: 3,
      text: ["[object Box]", "[object Box]", "[object Box]"],
      keys: ["n"],
      json: '{"n":1,"m":2}',
      frozen: [true, "Box"],
      template: "TypeError:Cannot convert a Symbol value to a string",
    });
  }, 60_000);

  it("coerces objects in operators, templates, join and sort as ESM does", async () => {
    // Authored valueOf and toString run in hint order, once each, left operand first; a module
    // record converts at initialization; a throwing method is catchable.
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";

const LABEL = \`\${[1, [2, 3]]}|\${{}}\`;

export async function observe() {
  const log = [];
  const at = (n) => ({
    valueOf() { log.push("v" + n); return n; },
    toString() { log.push("s" + n); return "#" + n; },
  });
  const label = (n) => ({ toString() { return "#" + n; } });
  const tagged = [1, 2];
  tagged.join = function () { return "joined" + this.length; };
  const own = { n: 3, valueOf() { return this.n * 10; } };
  let counter = own;
  counter++;
  let caught = "none";
  try {
    caught = \`\${{ toString() { throw new RangeError("no text"); } }}\`;
  } catch (error: any) {
    caught = error.name + ":" + error.message;
  }
  let primitive = "none";
  try {
    primitive = 1 + { valueOf() { return {}; }, toString() { return {}; } };
  } catch (error: any) {
    primitive = error.name + ":" + error.message;
  }
  return {
    operators: [+[], Number.isNaN(-{}), [] == 0, [1] < [3], ({}) < 1, "" + {}, at(1) + at(2), at(3) < at(4), at(5) - 1, at(6) == 6],
    templates: [\`\${at(7)}\`, \`\${tagged}\`, "" + tagged, \`\${own}\`],
    // A join result is text; the "" + keeps effects analysis from treating it as the elements.
    joined: ["" + [at(8), null, [own, [9]]].join("/"), "" + [1, 2].join({ toString() { return "+"; } })],
    sorted: [label(2), label(10), label(1)].sort().map((o) => o.toString()),
    dates: [new Date(0) - 0, typeof (new Date(0) + 1)],
    update: [counter, own * 2],
    errors: [caught, primitive],
    label: LABEL,
    log,
  };
}
`,
    };
    const esm = await runEsm(sources, "observe", []);
    expect(await runLinked(sources, "observe", [])).toEqual(esm);
    expect(esm).toEqual(await runNative(sources, "observe", []));
    expect(esm).toMatchObject({
      operators: [0, true, true, true, false, "[object Object]", 3, true, 4, true],
      templates: ["#7", "joined2", "joined2", "[object Object]"],
      joined: ["#8//[object Object],9", "1+2"],
      sorted: ["#1", "#10", "#2"],
      dates: [0, "string"],
      update: [31, 60],
      errors: ["RangeError:no text", "TypeError:Cannot convert object to primitive value"],
      label: "1,2,3|[object Object]",
      log: ["v1", "v2", "v3", "v4", "v5", "v6", "s7", "s8"],
    });
  }, 60_000);

  it("names functions, answers in and joins as ESM does, and refuses function text", async () => {
    // A value the interpreter cannot reproduce refuses with a code instead of differing silently.
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";

const initial = () => 1;

export function observe() {
  const f = () => 1;
  const o = { g: () => 1, ["k" + 1]: function () {} };
  const pick = (p = () => 1) => p;
  const { d = () => 1 } = {};
  let later;
  later = () => 1;
  const a = [1, 2];
  return {
    names: [initial.name, f.name, o.g.name, o.k1.name, pick().name, d.name, later.name, [() => 1][0].name],
    present: ["toString" in {}, "map" in [], "x" in {}, "name" in f, "prototype" in f],
    methods: ["" + [].push === String([].push), \`\${"".trim}\`.includes("trim")],
    separator: a.join({ toString() { return "<" + a.join() + ">"; } }),
  };
}

export function text() {
  const f = () => 1;
  return String(f);
}

export function nested() {
  const f = () => 1;
  return encodeURIComponent([f]);
}

export function clone() {
  return structuredClone({ f: () => 1 });
}

export function cycle() {
  const a = [1];
  a.push({ toString() { return a.join(); } });
  return String(a);
}
`,
    };
    const esm = await activateEsm(sources);
    const root = await tempRoot("karst-linked-silent-differences-");
    const linked = await activateLinked(await executorAt(root), root, await linkedOf(sources));
    const observed = await esm("observe", []);
    expect(await linked("observe", [])).toEqual(observed);
    expect(observed).toEqual(await runNative(sources, "observe", []));
    expect(observed).toEqual({
      names: ["initial", "f", "g", "k1", "p", "d", "later", ""],
      present: [true, true, false, true, false],
      methods: [true, true],
      separator: "1<1,2>2",
    });
    // ESM answers source text, a clone error naming it, and a join that sees its own cycle.
    await expect(esm("text", [])).resolves.toBe("() => 1");
    await expect(esm("cycle", [])).resolves.toBe("1,");
    for (const entry of ["text", "nested", "clone", "cycle"])
      await expect(linked(entry, []), entry).rejects.toMatchObject({
        code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      });
  }, 60_000);

  it("applies public transport refusal identically to every vehicle", async () => {
    const sources: Sources = {
      "app/main.tsx":
        '"use server";\n"use interpreter";\nexport function read() { return () => 1; }\n',
    };
    const transportFault = async (result: Promise<unknown>) => {
      try {
        await result;
        throw new Error("expected public transport refusal");
      } catch (error) {
        return {
          code: (error as { code?: unknown }).code,
          fault: (error as { fault?: unknown }).fault,
        };
      }
    };
    const linked = await transportFault(runLinked(sources, "read", []));
    const esm = await transportFault(runEsm(sources, "read", []));
    const native = await transportFault(runNative(sources, "read", []));
    // A returned function is the author's: the user rejection KST_SERVER_RESULT_NOT_TRANSPORTABLE.
    expect(linked).toEqual({ code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE", fault: "user" });
    expect(esm).toEqual(linked);
    expect(native).toEqual(linked);
  });

  it("runs call, apply and bind on method references and stdlib callables as ESM does", async () => {
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { later } from "./tools";

export async function observe() {
  const xs: unknown[] = [1];
  [].push.call(xs, 2);
  await later(3).then(xs.push.bind(xs));
  const parsed = JSON.parse('{"k":1}');
  return [
    xs,
    Math.max.apply(null, [4, 9, 2]),
    ({}).toString.call([]),
    ({}).hasOwnProperty.call(parsed, "k"),
    [].slice.call({ length: 2, 0: "a", 1: "b" }),
    "".trim.call({ toString() { return " t "; } }),
    [Math.min.bind(null, 5).name, xs.push.bind(xs).length],
  ];
}
`,
      "app/tools.tsx":
        '"use server";\n"use esm";\nexport async function later(value) { return value; }\n',
    };
    const esm = await runEsm(sources, "observe", []);
    expect(await runLinked(sources, "observe", [])).toEqual(esm);
    expect(esm).toEqual(await runNative(sources, "observe", []));
    expect(esm).toEqual([[1, 2, 3], 9, "[object Array]", true, ["a", "b"], "t", ["bound min", 1]]);
  }, 60_000);

  it("resumes await in new arguments, optional chains and member assignment as ESM does", async () => {
    // Each form logs its evaluation order: callee and receiver before the awaited argument, a
    // short circuit skips it, and a write evaluates its target, then the value, then stores.
    const tools =
      '"use server";\n"use esm";\nexport async function later(value) { return value; }\n';
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { later } from "./tools";

class Counter {
  n: number;
  constructor(log: string[], n: number, m: number) { log.push("construct"); this.n = n + m; }
  add(x: number) { return this.n + x; }
}

export async function observe() {
  const log: string[] = [];
  const note = (label: string, value?: any) => { log.push(label); return value; };
  const out: unknown[] = [];
  const own = new Counter(log, note("n", 1), await note("m", later(2)));
  out.push(own.n, new Date(await later(5)).getTime());
  out.push(own?.add(await later(2)), own?.["add"](await later(3)));
  out.push(((await note("receiver", own))?.add)(10));
  const none: any = note("none", null);
  out.push(none?.add(await note("skipped-arg", later(1))), none?.[await note("skipped-key", later("k"))]);
  const box: any = { n: 3, inner: null };
  out.push(box?.missing?.(await note("skipped-call", later(1))), box.inner?.deep);
  const base = () => note("base", box);
  const key = () => note("key", "slot");
  base()[key()] = await note("value", later("stored"));
  box.n += await later(2);
  box.n *= await later(2);
  box["n"] -= await later(1);
  out.push(box.slot, box.n);
  return { out, log };
}
`,
      "app/tools.tsx": tools,
    };
    const esm = await runEsm(sources, "observe", []);
    expect(await runLinked(sources, "observe", [])).toEqual(esm);
    expect(esm).toEqual(await runNative(sources, "observe", []));
    expect(esm).toEqual({
      out: [3, 5, 5, 6, 13, undefined, undefined, undefined, undefined, "stored", 9],
      log: ["n", "m", "construct", "receiver", "none", "base", "key", "value"],
    });

    // Effects analysis refuses a write to a base it cannot identify, so these run with it off.
    const bases: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { later } from "./tools";

export async function observe() {
  const log: string[] = [];
  const out: string[] = [];
  const note = (label: string, value?: any) => { log.push(label); return value; };
  const writes: [string, () => Promise<void>][] = [
    ["null", async () => { const n: any = null; n.x = await note("null-value", later(1)); }],
    ["null-compound", async () => { const n: any = null; n.x += await note("compound-value", later(1)); }],
    ["string", async () => { const t: any = "s"; t.x = await note("string-value", later(1)); }],
  ];
  for (const [label, write] of writes) {
    try {
      await write();
      out.push(label + ":none");
    } catch (error: any) {
      out.push(label + ":" + error.name + ":" + error.message);
    }
  }
  return { out, log };
}
`,
      "app/tools.tsx": tools,
    };
    const off = { ...INTERPRETED_ADMISSION, effectsAnalysis: false } as const;
    const root = await tempRoot("karst-linked-differential-await-bases-");
    const linked = await activateLinked(
      await executorAt(root),
      root,
      await buildLinked(bases, off),
    );
    const esmBases = await (await activateEsm(bases, false))("observe", []);
    // Not `runNative`: its CJS bundle is sloppy mode, where the string write succeeds silently.
    expect(await linked("observe", [])).toEqual(esmBases);
    expect(esmBases).toEqual({
      out: [
        "null:TypeError:Cannot set properties of null (setting 'x')",
        "null-compound:TypeError:Cannot read properties of null (reading 'x')",
        "string:TypeError:Cannot create property 'x' on string 's'",
      ],
      log: ["null-value", "string-value"],
    });
  }, 60_000);

  it("runs for await over host streams, async iterables and arrays of promises as ESM does", async () => {
    const streams: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { body, later, stream } from "./tools";

export async function observe() {
  const out: unknown[] = [];
  for await (const value of [later(1), 2, later(3)]) out.push(value);
  for await (const [key, value] of [later(["a", 1]), ["b", 2]]) {
    if (key === "a") continue;
    out.push(key + value);
  }
  for await (const chunk of stream(["a", "b"])) out.push(chunk);
  let size = 0;
  for await (const chunk of body("hello")) size += chunk.length;
  out.push(size);
  return out;
}
`,
      "app/tools.tsx": `"use server";
"use esm";
export async function later(value) { return value; }
export function stream(values) {
  return new ReadableStream({ start(controller) { for (const value of values) controller.enqueue(value); controller.close(); } });
}
export function body(text) { return new Response(text).body; }
`,
    };
    const esm = await runEsm(streams, "observe", []);
    expect(await runLinked(streams, "observe", [])).toEqual(esm);
    expect(esm).toEqual([1, 2, 3, "b2", "a", "b", 5]);

    // A hand-written host protocol records each `next` and `return` call; effects analysis refuses
    // the returned object's methods as escaping callbacks, so this part runs with it off.
    const protocols: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";
import { protocol, ticks } from "./tools";

async function first(values: number[]) {
  for await (const value of ticks(values, "ok")) return value;
  return 0;
}

export async function observe() {
  const out: unknown[] = [];
  for await (const value of ticks([1, 2], "ok")) out.push(value);
  out.push(protocol());
  for await (let value of ticks([1, 2], "ok")) {
    value = value * 10;
    out.push(value);
    if (value === 10) break;
  }
  out.push(await first([7, 8]), protocol());
  try {
    for await (const value of ticks([1], "reject")) break;
  } catch (error: any) {
    out.push("break:" + error.message);
  }
  try {
    for await (const value of ticks([1], "reject")) throw new Error("body " + value);
  } catch (error: any) {
    out.push("throw:" + error.message);
  }
  out.push(protocol());
  return out;
}
`,
      "app/tools.tsx": `"use server";
"use esm";
const calls = [];
export function ticks(values, mode) {
  let index = 0;
  return {
    [Symbol.asyncIterator]() { return this; },
    async next() { calls.push("next"); return index < values.length ? { value: values[index++], done: false } : { value: undefined, done: true }; },
    async return() { calls.push("return"); if (mode === "reject") throw new Error("return"); return { done: true }; },
  };
}
export function protocol() { return calls.splice(0); }
`,
    };
    const off = { ...INTERPRETED_ADMISSION, effectsAnalysis: false } as const;
    const root = await tempRoot("karst-linked-differential-for-await-");
    const linked = await activateLinked(
      await executorAt(root),
      root,
      await buildLinked(protocols, off),
    );
    const esmProtocols = await (await activateEsm(protocols, false))("observe", []);
    expect(await linked("observe", [])).toEqual(esmProtocols);
    expect(esmProtocols).toEqual([
      1,
      2,
      ["next", "next", "next"],
      10,
      7,
      ["next", "return", "next", "return"],
      "break:return",
      "throw:body 1",
      ["next", "return", "next", "return"],
    ]);
  }, 60_000);

  it("runs a name directory module with the same result on the interpreter and ESM", async () => {
    // One ordinary module through the producer, the artifact store, serving admission and a route
    // call, with effects analysis on and the published server profile: the exported route reads a
    // host stream with `for await`, and a helper sorts with `toSorted` and `localeCompare`, slugs
    // through an object-literal method and `replace` with a `RegExp`, and counts `TextEncoder` bytes.
    const sources: Sources = {
      "app/main.tsx": `"use server";
"use interpreter";

function summarize(names: string[]) {
  const encoder = new TextEncoder();
  const marks = new RegExp("[\\u0300-\\u036f]", "g");
  const separators = new RegExp("[^a-z0-9]+", "g");
  const edges = new RegExp("^-+|-+$", "g");
  const format = {
    fold(name: string) { return name.normalize("NFD").replace(marks, "").toLowerCase(); },
    slug(name: string) { return this.fold(name).replace(separators, "-").replace(edges, ""); },
  };
  return names
    .map((name) => name.trim())
    .filter((name) => name !== "")
    .toSorted((a, b) => a.localeCompare(b))
    .map((name) => ({ name, slug: format.slug(name), bytes: encoder.encode(name).length }));
}

export async function directory(upload: string) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of new Response(upload).body) {
    text += decoder.decode(chunk, { stream: true });
  }
  return summarize((text + decoder.decode()).split("\\n"));
}
`,
    };
    const upload = "  Zoë Ångström\nbob\n\nÉmile Zola\nalice-marie \n";
    const esm = await (await activateEsm(sources))("directory", [upload]);
    const root = await tempRoot("karst-linked-differential-directory-");
    const linked = await activateLinked(
      await executorAt(root),
      root,
      await buildLinked(sources, INTERPRETED_ADMISSION, BOUNDED_SERVER_NF_PROFILE),
    );
    expect(await linked("directory", [upload])).toEqual(esm);
    expect(esm).toEqual([
      { name: "alice-marie", slug: "alice-marie", bytes: 11 },
      { name: "bob", slug: "bob", bytes: 3 },
      { name: "Émile Zola", slug: "emile-zola", bytes: 11 },
      { name: "Zoë Ångström", slug: "zoe-angstrom", bytes: 15 },
    ]);
  }, 60_000);

  it("runs the class outcome source with equal results on ESM, project interpretation and a program", async () => {
    // The outcome module, with the ES5-era prototype repair; NotFound shows the repair resets a
    // subclass instance's prototype on every vehicle.
    const model = `export class HttpError extends Error {
  static readonly kind = "http";
  status: number;
  constructor(message: string, status: number) {
    super(message);
    Object.setPrototypeOf(this, HttpError.prototype);
    this.name = this.constructor.name;
    this.status = status;
  }
  get retryable(): boolean { return this.status >= 500; }
}
export class NotFound extends HttpError {}
export class Counter {
  private value = 0;
  label?: string;
  increment() { this.value++; return this.value; }
}
`;
    // Module initialization constructs only: qualification refuses an instance method call there.
    const entries = (prologue: string) => `const counter = new Counter();
export function observe() {
  ${prologue}
  const error = new HttpError("unavailable", 503);
  const missing = new NotFound("missing", 404);
  const fresh = new Counter();
  let caught = "none";
  try { throw new HttpError("gone", 410); }
  catch (thrown) {
    caught = thrown instanceof HttpError ? thrown.name + ":" + thrown.status + ":" + thrown.retryable : "other";
  }
  return {
    error: [error.name, error.message, error.status, error.retryable, error instanceof HttpError, error instanceof Error, Object.keys(error)],
    missing: [missing.name, missing.status, missing instanceof NotFound, missing instanceof HttpError],
    statics: [HttpError.kind, NotFound.kind],
    counter: [fresh.increment(), fresh.increment(), Object.keys(fresh)],
    caught,
  };
}
export function tick() { ${prologue} return counter.increment(); }
export function fail() { ${prologue} throw new HttpError(HttpError.kind + " " + 503, 404); }
`;
    // One module, so the project and the program run the same text. Preparation refuses a
    // server route that reads a static member of an imported class (ProjectCallableAnalysisError).
    const sources: Sources = {
      "app/main.tsx": `"use server";\n"use interpreter";\n${model}${entries("")}`,
    };
    const expected = {
      error: ["HttpError", "unavailable", 503, true, true, true, ["status", "name"]],
      missing: ["HttpError", 404, false, true],
      statics: ["http", "http"],
      counter: [1, 2, ["value", "label"]],
      caught: "HttpError:410:false",
    };
    /** What the client sees of a rejected call. */
    const rejectionOf = async (result: Promise<unknown>) => {
      const error = await result.then(
        () => {
          throw new Error("expected a rejection");
        },
        (caught: unknown) => caught as Record<string, unknown>,
      );
      return {
        code: error.code,
        fault: error.fault,
        thrown: error.thrown,
        repair: error.repair,
        status: Object.hasOwn(error, "status"),
        errorPrototype: Object.getPrototypeOf(error) === Error.prototype,
      };
    };

    const esm = await activateEsm(sources);
    const root = await tempRoot("karst-linked-differential-classes-");
    const executor = await executorAt(root);
    const linked = await loadLinked(executor, root, await linkedOf(sources));
    const program = await programServerSuccessor({
      selected: linked.selected,
      appFiles: [],
      programPath: "program/panel.tsx",
      programSource: `${model}${entries('"use server";')}`,
      live: [],
    });
    await executor.activateProgram(program.bytes);
    const callProgram = async (entry: string) => {
      const entryId = program.entries.get(entry)!;
      const options = { nowMs: NOW_MS };
      return (await executor.invokeProgram(program.binding.activationId, entryId, [], options))
        .value;
    };

    expect(await esm("observe", [])).toEqual(expected);
    expect(await linked.invoke("observe")).toEqual(expected);
    expect(await callProgram("observe")).toEqual(expected);
    // A module-scope instance keeps its state across invocations.
    for (const tick of [
      () => esm("tick", []),
      () => linked.invoke("tick"),
      () => callProgram("tick"),
    ]) {
      expect([await tick(), await tick()]).toEqual([1, 2]);
    }
    // A project server function's caller receives a coded rejection, not the instance.
    const rejection = {
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      status: false,
      errorPrototype: true,
    };
    // ESM and the interpreted entry boundary show one display, `name: message`.
    const display = { ...rejection, thrown: "HttpError: http 503" };
    expect(await rejectionOf(esm("fail", []))).toEqual(display);
    expect(await rejectionOf(linked.invoke("fail"))).toEqual(display);
    // A program entry's authored throw answers the client with its name and message only.
    const programError = await callProgram("fail").then(
      () => {
        throw new Error("expected a rejection");
      },
      (caught: unknown) => caught,
    );
    expect(programServerHostErrorOf(programError, isModuleExecutorRefusal(programError))).toEqual({
      origin: "authored",
      name: "HttpError",
      message: "http 503",
    });
  }, 60_000);
});
