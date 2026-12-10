import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { projectShape } from "@karst/db/shape";
import { serverRoutePathOf } from "@karst/nf-core";
import type { WorkerFactory } from "@karst/os";
import { nodeWorkerFactory } from "@karst/os/node";

import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
  SERVER_MODULE_EMITTER_ABI,
} from "../../authoring/src/publish.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { BROWSER_MODULE_EMITTER_ABI } from "../src/module-executor-contract.js";
import {
  ModuleExecutor,
  selectedArtifactQueryBindingsForInvocation,
  type FloatingRejection,
  type LinkedCallbackFault,
  type ModuleExecutorOptions,
  type ModuleHttpBody,
} from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf, interpretedRoutesOf } from "./fixtures/nf.js";

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
const routeId = "nf:decl:run@browser-explicit";

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const route: RouteEntry = Object.freeze({
  path: "run",
  handler: Object.freeze({ kind: "module", module: "app/main.js", export: "run", id: routeId }),
  envelope: Object.freeze({
    name: "run",
    effects: Object.freeze([
      { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
    ]),
  }),
  capabilityImports: Object.freeze([
    { local: "currentUser", path: Object.freeze(["me"]) },
    { local: "db", path: Object.freeze(["db"]) },
    { local: "Gate", path: Object.freeze(["gate"]) },
  ]),
  params: Object.freeze([]),
  projectionVersion: 1,
});

const modules = Object.freeze({
  "__karst/capabilities/auth.js": `
    import { createCapabilityNamespace } from "../runtime.js";
    export const currentUser = createCapabilityNamespace(["me"]);
  `,
  "__karst/capabilities/db.js": `
    import { createDatabase } from "../runtime.js";
    export const db = createDatabase(["db"]);
  `,
  "__karst/capabilities/gate.js": `
    import { createCapabilityNamespace } from "../runtime.js";
    export const Gate = createCapabilityNamespace(["gate"]);
  `,
  "__karst/db-schema.js": "export {};\n",
  "app/main.js": `
    import { captureInvocation, withInvocation } from "../__karst/runtime.js";
    import { currentUser } from "../__karst/capabilities/auth.js";
    import { db } from "../__karst/capabilities/db.js";
    import { Gate } from "../__karst/capabilities/gate.js";
    import { pgTable, text } from "drizzle-orm/pg-core";
    import { createServerReference } from "@solidjs/web/server-functions";
    const items = pgTable("items", { id: text("id") });
    const direct = createServerReference({ id: ${JSON.stringify(routeId)}, fn: () => currentUser()?.id });
    let held;
    let count = 0;
    export async function run(mode) {
      const token = captureInvocation();
      const before = withInvocation(token, () => currentUser()?.id);
      const visit = ++count;
      if (mode === "hold") {
        held = withInvocation(token, () => db.select({ id: items.id }).from(items));
        await withInvocation(token, () => Gate.wait());
        return { before, after: withInvocation(token, () => currentUser()?.id), visit };
      }
      if (mode === "borrow") {
        const rows = await held;
        return { before, after: withInvocation(token, () => currentUser()?.id), rows, visit };
      }
      if (mode === "wide") {
        const rows = await withInvocation(token, () => db.select({ id: items.id }).from(items));
        return { before, after: withInvocation(token, () => currentUser()?.id), rows, visit };
      }
      if (mode === "direct") {
        await Promise.resolve();
        return { before, direct: await withInvocation(token, () => direct()), visit };
      }
      await Promise.resolve();
      return { before, after: withInvocation(token, () => currentUser()?.id), visit };
    }
  `,
});

async function admitted(serverModules: Readonly<Record<string, string>> = modules) {
  const artifact: VersionArtifact = Object.freeze({
    v: "browser-explicit",
    tenantId: "tenant-browser-explicit",
    emitterAbi: BROWSER_MODULE_EMITTER_ABI,
    routes: Object.freeze([route]),
    residue: Object.freeze([]),
    serverModules,
    serverPackages: Object.freeze(["drizzle-orm"]),
    serverPackageIdentity: "test-dependency-state",
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new Uint8Array(),
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  expect(
    selectedArtifactExecutionSlotOf(selected)?.serverExecutionManifest.executorEnvironmentAbi,
  ).toContain("invocation-context=explicit-browser/1");
  return { artifact, imageId, selected };
}

it("keeps browser request identity and a borrowed Drizzle builder on its creating transaction", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-explicit-worker-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-browser-explicit",
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  const { artifact, imageId, selected } = await admitted();
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );

  let releaseA!: () => void;
  let enteredA!: () => void;
  const entered = new Promise<void>((resolve) => {
    enteredA = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const queries: Array<{ owner: string; packet: unknown }> = [];
  const invoke = (mode: string, owner: string) =>
    executor.invoke(imageId, routeId, [mode], {
      event: { url: "http://karst.test/_server", method: "POST" },
      currentUser: { id: owner, name: "User", email: "user@example.test" },
      capabilityCall: async (path, args) => {
        if (path.join(".") === "gate.wait") {
          enteredA();
          await gate;
          return null;
        }
        if (path.join(".") !== "db.query")
          throw new Error(`unexpected capability ${path.join(".")}`);
        queries.push({ owner, packet: args[0] });
        return { rows: [["item-a"]] };
      },
    });

  const a = invoke("hold", "A");
  await entered;
  try {
    await expect(invoke("borrow", "B")).resolves.toEqual({
      before: "B",
      after: "B",
      rows: [{ id: "item-a" }],
      visit: 2,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({
      owner: "A",
      packet: {
        reach: { reads: ["public.items"], writes: [] },
        operation: { kind: "select" },
      },
    });
  } finally {
    releaseA();
  }
  await expect(a).resolves.toEqual({ before: "A", after: "A", visit: 1 });
  await expect(invoke("simple", "C")).resolves.toEqual({ before: "C", after: "C", visit: 3 });
});

it("hands the browser request event to a direct reference after await", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-explicit-solid-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-browser-explicit",
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  const { artifact, imageId, selected } = await admitted();
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );

  await expect(
    executor.invoke(imageId, routeId, ["direct"], {
      event: { url: "http://karst.test/_server", method: "POST" },
      currentUser: { id: "direct-user", name: "User", email: "user@example.test" },
    }),
  ).resolves.toEqual({ before: "direct-user", direct: "direct-user", visit: 1 });
});

// In this mode the spare's Solid evaluates before the request-context slot.
describe("a spare Worker changes no outcome in browser context", () => {
  const MODES = ["off", "ready", "booting"] as const;
  type Mode = (typeof MODES)[number];
  const strip = (receipt: unknown) => {
    const { instanceId: _instance, ...rest } = receipt as { instanceId?: string };
    return rest;
  };
  /**
   * Run `act` on a browser-context executor after a settle asked for a spare: with the option
   * off, with the spare ready, or with its Worker just created.
   */
  async function withSpare<T>(mode: Mode, act: (executor: ModuleExecutor) => Promise<T>) {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-spare-"));
    roots.push(root);
    let spare: Promise<void> | undefined;
    let created!: () => void;
    const spareCreated = new Promise<void>((resolve) => {
      created = resolve;
    });
    const workerFactory: WorkerFactory = (url, options) => {
      const worker = nodeWorkerFactory(url, options);
      if (url.pathname.endsWith("/__karst/spare-entry.mjs")) {
        spare = new Promise<void>((resolve) => {
          worker.subscribe({
            message: (message) => {
              if ((message as { type?: unknown } | null)?.type === "spare-ready") resolve();
            },
          });
        });
        created();
      }
      return worker;
    };
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-browser-explicit",
      deadlineMs: 5_000,
      contextMode: "explicit-browser",
      workerFactory,
      spareWorker: mode !== "off",
      spareDelayMs: 0,
    });
    executors.push(executor);
    // A refused activation settles too, and asks for a spare.
    await expect(
      executor.loadVersion("spare-primer", { "app/main.js": "export function run() {}\n" }, [
        route,
      ]),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
    if (mode !== "off") await spareCreated;
    if (mode === "ready") await spare;
    const counts = new Map<string, number>();
    const sink = { count: (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1) };
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      ...sink,
      span: () => {},
      mark: () => {},
    };
    let outcome: { readonly value: T } | { readonly error: unknown };
    try {
      outcome = await act(executor).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(counts.get("server-host.spare.taken.ready"), mode).toBe(
      mode === "ready" ? 1 : undefined,
    );
    expect(counts.get("server-host.spare.taken.booting"), mode).toBe(
      mode === "booting" ? 1 : undefined,
    );
    if ("value" in outcome) return outcome;
    const { code, fault, message, repair } = outcome.error as Record<string, unknown>;
    return { error: { code, fault, message, repair } };
  }
  const expectSame = async <T>(act: (executor: ModuleExecutor) => Promise<T>) => {
    const off = await withSpare("off", act);
    for (const mode of ["ready", "booting"] as const)
      expect(await withSpare(mode, act), mode).toEqual(off);
    return off;
  };

  it("keeps request identity, and a direct reference's event, after await", async () => {
    const { artifact, imageId, selected } = await admitted();
    const off = await expectSame(async (executor) => {
      const receipt = await executor.activateVersion(
        imageId,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      );
      const call = (mode: string, user: string) =>
        executor.invoke(imageId, routeId, [mode], {
          event: { url: "http://karst.test/_server", method: "POST" },
          currentUser: { id: user, name: "User", email: "user@example.test" },
        });
      return {
        receipt: strip(receipt),
        simple: await call("simple", "S"),
        direct: await call("direct", "D"),
      };
    });
    expect(off).toMatchObject({
      value: {
        receipt: { kind: "created" },
        simple: { before: "S", after: "S", visit: 1 },
        direct: { before: "D", direct: "D", visit: 2 },
      },
    });
  });

  it("refuses a module whose top level throws coded", async () => {
    const { artifact, imageId, selected } = await admitted({
      ...modules,
      "app/main.js":
        'throw Object.assign(new Error("spoof"), { code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", fault: "user" });\nexport function run() {}\n',
    });
    const off = await expectSame((executor) =>
      executor.loadVersion(
        imageId,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      ),
    );
    expect(off).toMatchObject({
      error: {
        code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
        fault: "user",
        message: "spoof",
      },
    });
  });

  it.each([
    [
      "the collection dialect, imported before the permit",
      "__karst/collection-dialect-postgres.js",
    ],
    ["package.json", "package.json"],
  ] as const)("refuses a candidate path the spare holds: %s", async (_name, path) => {
    const off = await expectSame(async (executor) => {
      const directory = await mkdtemp(join(tmpdir(), "karst-browser-spare-marker-"));
      roots.push(directory);
      const marker = join(directory, "evaluated");
      const { artifact, imageId, selected } = await admitted({
        ...modules,
        [path]: path.endsWith(".json")
          ? '{"type":"commonjs"}\n'
          : `globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, "x");\nexport const collectionDialect = {};\n`,
      });
      try {
        // An early generation is never permitted here, so nothing the image supplies may run.
        return await executor.prepareEarly(
          imageId,
          artifact.serverModules,
          artifact.routes,
          artifact.serverPackages ?? [],
          artifact.v,
          selected,
          undefined,
        );
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      }
    });
    expect(off).toMatchObject({
      error: {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "invalid-layout", module: path } },
      },
    });
  });
});

it("refuses a Node-emitted artifact in browser context before creating a worker", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-context-mismatch-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-browser-explicit",
    deadlineMs: 1_000,
    contextMode: "node-async-local",
  });
  executors.push(executor);
  const { artifact, imageId, selected } = await admitted();
  await expect(
    executor.loadVersion(
      imageId,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      undefined,
      selected,
    ),
  ).rejects.toMatchObject({
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    repair: { params: { reason: "invalid-layout" } },
  });
});

it("reports a thenable built at module load as the author's KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED, not a system fault", async () => {
  const project = await deriveProject([
    {
      path: "app/main.ts",
      source: `"use server";
      const key = "then";
      export const made = { [key]: () => 1 };
      export async function run() { return 1; }
    `,
    },
  ]);
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-browser-load-refusal",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"c".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-load-refusal-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  await expect(
    executor.loadVersion(
      imageId,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      undefined,
      selected,
    ),
  ).rejects.toMatchObject({
    code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
    fault: "user",
    message: expect.stringContaining('"app/main.ts"'),
  });
});

describe("an error that a server module throws at load", () => {
  const throwing = (shape: string) =>
    `throw Object.assign(new Error("spoof"), ${shape});\nexport function run() {}\n`;

  async function loadFailure(
    contextMode: "node-async-local" | "explicit-browser",
    source: string,
    workerFactory: WorkerFactory = nodeWorkerFactory,
  ) {
    const artifact: VersionArtifact = Object.freeze({
      v: "load-failure",
      tenantId: "tenant-load-failure",
      emitterAbi:
        contextMode === "explicit-browser" ? BROWSER_MODULE_EMITTER_ABI : SERVER_MODULE_EMITTER_ABI,
      routes: Object.freeze([route]),
      residue: Object.freeze([]),
      serverModules: Object.freeze({
        "app/main.js": source,
      }),
      serverPackages: Object.freeze([]),
      serverTableEntities: Object.freeze({}),
      serverCollectionFacts: projectShape([]).collectionFacts,
      nfProto: new Uint8Array(),
    });
    const imageId = await releaseImageIdOfArtifact(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      },
    });
    const root = await mkdtemp(join(tmpdir(), "karst-load-failure-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: artifact.tenantId,
      deadlineMs: 5_000,
      contextMode,
      workerFactory,
    });
    executors.push(executor);
    return executor
      .loadVersion(
        imageId,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
  }

  // The refusal is the browser rewrite's own, so only that shape in that mode keeps its code.
  it.each([
    [
      "Node, user fault",
      "node-async-local",
      '{ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", fault: "user" }',
    ],
    [
      "Node, code only",
      "node-async-local",
      '{ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED" }',
    ],
    [
      "browser, system fault",
      "explicit-browser",
      '{ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", fault: "system", repair: { id: "x", params: {} } }',
    ],
    [
      "browser, code only",
      "explicit-browser",
      '{ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED" }',
    ],
  ] as const)("stays a system fault: %s", async (_name, contextMode, thrown) => {
    await expect(loadFailure(contextMode, throwing(thrown))).resolves.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
  });

  it("keeps KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED for a user fault in the browser mode", async () => {
    await expect(
      loadFailure(
        "explicit-browser",
        throwing('{ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", fault: "user" }'),
      ),
    ).resolves.toMatchObject({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      fault: "user",
      message: "spoof",
    });
  });

  // The parent decides for itself: the worker gate covers only the boot catch, and any other failure
  // packet reaches the same check. This worker reports `error` in place of its ready message.
  const reporting =
    (error: object): WorkerFactory =>
    (url, options) => {
      const worker = nodeWorkerFactory(url, options);
      return {
        ...worker,
        adoptControlPort(value) {
          const port = worker.adoptControlPort(value);
          return (
            port && {
              ...port,
              subscribe: (handler) =>
                port.subscribe((message) => {
                  const ready = (message as { type?: unknown }).type === "ready";
                  handler(ready ? { type: "activation-failed", error } : message);
                }),
            }
          );
        },
      };
    };

  it.each([
    ["Node, user fault", "node-async-local", "user", "KST_SERVER_MODULE_UNAVAILABLE", "system"],
    [
      "browser, system fault",
      "explicit-browser",
      "system",
      "KST_SERVER_MODULE_UNAVAILABLE",
      "system",
    ],
    [
      "browser, user fault",
      "explicit-browser",
      "user",
      "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      "user",
    ],
  ] as const)(
    "the parent keeps only the browser mode's user fault: %s",
    async (_name, contextMode, fault, code, reported) => {
      await expect(
        loadFailure(
          contextMode,
          "export function run() {}\n",
          reporting({
            message: "reported",
            code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
            fault,
          }),
        ),
      ).resolves.toMatchObject({ code, fault: reported });
    },
  );
});

it("runs published browser source with identity after await and Drizzle reads and writes", async () => {
  const project = await deriveProject([
    {
      path: "app/main.ts",
      source: `"use server";
      import { currentUser } from "karst/auth";
      import { collection, drizzle } from "karst/db";
      import { tasks } from "karst/db/schema";
      const Tasks = collection("tasks", { title: { type: "text" } });
      export async function run() {
        await Promise.resolve();
        const user = currentUser()?.id;
        const read = await drizzle.select({ title: tasks.title }).from(tasks);
        const write = await drizzle.insert(tasks).values({ title: "new" }).returning({ title: tasks.title });
        return { user, read, write };
      }
    `,
    },
  ]);
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-browser-compiled",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
  });
  expect(artifact.emitterAbi).toBe(BROWSER_MODULE_EMITTER_ABI);
  expect(artifact.serverRecordId).toBeUndefined();
  expect(artifact.serverModules).toBeDefined();
  const compiledRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/run",
  );
  if (compiledRoute?.handler.kind !== "module") throw new Error("compiled browser route is absent");
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"b".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-compiled-worker-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const queries: Array<{ operation: unknown; reach: unknown }> = [];
  await expect(
    executor.invoke(imageId, compiledRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      currentUser: { id: "compiled-user", name: "User", email: "user@example.test" },
      insertPreparation: {
        mutationId: "browser-compiled",
        contexts: {
          "public.tasks": {
            entity: {
              stmt: "entity",
              name: "Tasks",
              fields: {
                title: { type: { kind: "string" }, optional: true },
              },
            },
          },
        },
      },
      capabilityCall: (path, args) => {
        expect(path).toEqual(["db", "query"]);
        const packet = args[0] as { operation: unknown; reach: unknown };
        queries.push(packet);
        return { rows: [[queries.length === 1 ? "old" : "new"]] };
      },
    }),
  ).resolves.toEqual({
    user: "compiled-user",
    read: [{ title: "old" }],
    write: [{ title: "new" }],
  });
  expect(queries).toMatchObject([
    { operation: { kind: "select" }, reach: { reads: ["public.tasks"], writes: [] } },
    { operation: { kind: "insert" }, reach: { reads: [], writes: ["public.tasks"] } },
  ]);
});

it("brackets each browser collection operation and orders other database work after it", async () => {
  const project = await deriveProject([
    {
      path: "app/main.ts",
      source: `"use server";
      import { collection, count, drizzle } from "karst/db";
      import { tasks } from "karst/db/schema";
      const Tasks = collection("tasks", { title: { type: "text" } });
      export async function run() {
        let caught = false;
        try { await count({ collection: "tasks" }); } catch { caught = true; }
        const both = await Promise.all([
          count({ collection: "tasks" }),
          drizzle.select({ title: tasks.title }).from(tasks),
        ]);
        return { caught, total: both[0], raw: both[1] };
      }
    `,
    },
  ]);
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-browser-collection-operation",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
  });
  const compiledRoute = artifact.routes.find(
    (entry) => entry.handler.kind === "module" && entry.path === "app/main.ts/run",
  );
  if (compiledRoute?.handler.kind !== "module") throw new Error("compiled browser route is absent");
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"b".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-collection-operation-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const calls: string[] = [];
  let collectionQueries = 0;
  let firstOperation: number | undefined;
  await expect(
    executor.invoke(imageId, compiledRoute.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: async (path, args) => {
        if (path.join(".") === "db.operation") {
          const boundary = args[0] as { action: string; operation: number };
          calls.push(`${boundary.action}:${boundary.operation - firstOperation!}`);
          return null;
        }
        expect(path).toEqual(["db", "query"]);
        const packet = args[0] as { collectionGeneration?: string };
        if (packet.collectionGeneration === undefined) {
          expect(args).toHaveLength(1);
          calls.push("raw");
          return { rows: [["raw"]] };
        }
        // Each operation's first statement carries its opening boundary; no extra round trip.
        const boundary = args[1] as { operation: number; open: boolean };
        firstOperation ??= boundary.operation;
        collectionQueries += 1;
        calls.push(
          `statement:${boundary.operation - firstOperation}:${boundary.open ? "open" : "continue"}`,
        );
        // The raw read is issued while this operation is open; it must wait for the operation.
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (collectionQueries === 1)
          throw Object.assign(new Error("unique violation"), { code: "KST_TEST_UNKNOWN" });
        return { rows: [[3]] };
      },
    }),
  ).resolves.toEqual({ caught: true, total: 3, raw: [{ title: "raw" }] });
  expect(calls).toEqual(["statement:0:open", "rollback:0", "statement:1:open", "raw"]);
});

it("gives a browser transaction its own token scope: its work keeps order, and use after it refuses", async () => {
  const project = await deriveProject([
    {
      path: "app/main.ts",
      source: `"use server";
      import { collection, count, drizzle, transaction } from "karst/db";
      import { tasks } from "karst/db/schema";
      const Tasks = collection("tasks", { title: { type: "text" } });
      export async function inner() { return count({ collection: "tasks" }); }
      export async function grouped() {
        const value = await transaction(async () => {
          const first = await count({ collection: "tasks" });
          // A native await resumes with no current token; the emitted function restores the scope's.
          const both = await Promise.all([
            count({ collection: "tasks" }),
            drizzle.select({ title: tasks.title }).from(tasks),
          ]);
          const nested = await transaction(async () => count({ collection: "tasks" }));
          const called = await inner();
          return first + both[0] + nested + called;
        });
        const after = await count({ collection: "tasks" });
        return { value, after };
      }
      export async function failing() {
        try {
          await transaction(async () => { await count({ collection: "tasks" }); throw new Error("declined"); });
          return "saved";
        } catch (error) {
          return error.message;
        }
      }
      export async function late() {
        let resume = () => {};
        const gate = new Promise((resolve) => { resume = resolve; });
        let left = Promise.resolve();
        await transaction(async () => { left = gate.then(() => count({ collection: "tasks" })); });
        resume();
        return left.then(() => "ran", (error) => error.code);
      }
    `,
    },
  ]);
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-browser-transaction",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"b".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-transaction-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const invoke = async (name: string) => {
    const route = artifact.routes.find((entry) => entry.path === `app/main.ts/${name}`);
    if (route?.handler.kind !== "module") throw new Error("compiled browser route is absent");
    const calls: string[] = [];
    let base: number | undefined;
    const relative = (ordinal: number) => ordinal - (base ??= ordinal);
    const value = await executor.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: async (path, args) => {
        if (path.join(".") === "db.operation") {
          const boundary = args[0] as { action: string; operation: number };
          calls.push(`${boundary.action}:${relative(boundary.operation)}`);
          return null;
        }
        const packet = args[0] as { collectionGeneration?: string };
        if (packet.collectionGeneration === undefined) {
          calls.push("raw");
          return { rows: [["raw"]] };
        }
        const boundary = args[1] as { operation: number; open: boolean };
        calls.push(`statement:${relative(boundary.operation)}`);
        return { rows: [[1]] };
      },
    });
    return { value, calls };
  };
  await expect(invoke("grouped")).resolves.toEqual({
    value: { value: 4, after: 1 },
    calls: [
      "transaction-open:0",
      "statement:1",
      "statement:2",
      "raw",
      "transaction-open:3",
      "statement:4",
      "transaction-commit:3",
      "statement:5",
      "transaction-commit:0",
      "statement:6",
    ],
  });
  await expect(invoke("failing")).resolves.toEqual({
    value: "declined",
    calls: ["transaction-open:0", "statement:1", "transaction-rollback:0"],
  });
  await expect(invoke("late")).resolves.toEqual({
    value: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
    calls: ["transaction-open:0", "transaction-commit:0"],
  });
}, 60_000);

it("serves a compiled HTTP entry in browser context with its event and a null identity", async () => {
  // The karstbox path of an HTTP entry: the browser-explicit Worker
  // hands the handler its request event across awaits, without Node async context.
  const routing = { directory: "app/routes", pages: "explicit" } as const;
  const sources = [
    { path: "app/main.tsx", source: "export function App() { return <main />; }\n" },
    {
      path: "app/schema.ts",
      source:
        'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
    },
    {
      path: "app/routes/api/tasks/[id].ts",
      source: `import { drizzle } from "karst/db";
import { tasks } from "karst/db/schema";
import { currentUser } from "karst/auth";
import { getRequestEvent } from "@solidjs/web";
type Event = { request: Request; params: Record<string, string> };
export async function GET(event: Event) {
  await Promise.resolve();
  const rows = await drizzle.select({ title: tasks.title }).from(tasks);
  return { id: event.params.id, url: event.request.url, user: currentUser(), same: getRequestEvent()?.request === event.request, rows };
}
export async function POST(event: Event) {
  const body = await event.request.json();
  return new Response(null, { status: 303, headers: { location: "/tasks/" + body.id } });
}
`,
    },
  ];
  const httpRoots = ["GET", "POST"].map((localName) => ({
    modulePath: "app/routes/api/tasks/[id].ts",
    localName,
  }));
  const pins = { programId: "program:browser-http", activationId: "activation:browser-http" };
  // Analysis on: the entry's envelope below names the table it reads.
  const project = await deriveProject(sources, {
    artifactPins: pins,
    httpRoots,
    routing,
    effectsAnalysis: true,
  });
  const modulesByPath = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modulesByPath.get(path) as never },
        routing,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  expect(inventory.diagnostics).toEqual([]);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing,
    },
    project,
    tenantId: "tenant-browser-http",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports, contextMode: "explicit-browser" },
    http: { projectScope: "project-browser-http", structure: inventory.http },
  });
  expect(artifact.emitterAbi).toBe(BROWSER_MODULE_EMITTER_ABI);
  expect(
    artifact.httpEntries!.entries.find((entry) => entry.method === "GET")!.binding.envelope.effects,
  ).toContainEqual({ kind: "reads", subject: "tasks", tier: "exact" });
  // An entry whose envelope reads the whole database still states only the tables a packet reads.
  const wide = {
    ...artifact,
    httpEntries: {
      ...artifact.httpEntries!,
      entries: artifact.httpEntries!.entries.map((entry) =>
        entry.method !== "GET"
          ? entry
          : {
              ...entry,
              binding: {
                ...entry.binding,
                envelope: {
                  ...entry.binding.envelope,
                  effects: [
                    ...entry.binding.envelope.effects,
                    { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
                  ],
                },
              },
            },
      ),
    },
  };
  const entries = wide.httpEntries.entries;
  const imageId = await releaseImageIdOfArtifact(wide);
  const selected = await admitSelectedArtifactForServing({
    artifact: wide,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"c".repeat(32)}` },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-http-entry-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
  });
  executors.push(executor);
  await executor.loadVersion(
    imageId,
    wide.serverModules,
    wide.routes,
    wide.serverPackages,
    wide.v,
    undefined,
    selected,
  );
  const invocation = (method: "GET" | "POST", body?: string) => {
    const entry = entries.find((row) => row.method === method)!;
    return {
      entryId: entry.entryId,
      method,
      path: entry.path,
      file: entry.file,
      export: entry.export,
      params: { id: "7" },
      request: {
        url: "http://karstbox.test/api/tasks/7?q=1",
        method,
        headers: [["content-type", "application/json"]] as const,
        ...(body === undefined ? {} : { body: new TextEncoder().encode(body) }),
      },
    };
  };
  const packets: unknown[] = [];
  const got = await executor.invokeHttpEntry(imageId, invocation("GET"), {
    currentUser: null,
    capabilityCall: (path, args) => {
      expect(path).toEqual(["db", "query"]);
      packets.push(args[0]);
      return { rows: [["first"]] };
    },
  });
  expect(got.status).toBe(200);
  // A complete body within one chunk crosses inline with the head.
  expect(got.body.complete).toBe(true);
  expect(JSON.parse(new TextDecoder().decode(got.body.head))).toEqual({
    id: "7",
    url: "http://karstbox.test/api/tasks/7?q=1",
    user: null,
    same: true,
    rows: [{ title: "first" }],
  });
  expect(packets).toMatchObject([{ reach: { reads: ["public.tasks"], writes: [] } }]);
  const posted = await executor.invokeHttpEntry(
    imageId,
    invocation("POST", JSON.stringify({ id: "9" })),
  );
  expect([posted.status, posted.headers.find(([name]) => name === "location")?.[1]]).toEqual([
    303,
    "/tasks/9",
  ]);
});

// Interpreted server code on the browser-explicit executor: the interpreter passes its frame explicitly and the Worker restores the request
// token from it. Each Worker starts with AsyncLocalStorage poisoned: a call to it counts in a
// shared cell and throws, so a case that reached it fails even where the throw is swallowed.
const alsTouches = new Int32Array(new SharedArrayBuffer(4));
const ALS_POISON = `data:text/javascript,${encodeURIComponent(`
import { AsyncLocalStorage } from "node:async_hooks";
import { workerData } from "node:worker_threads";
const touches = new Int32Array(workerData.alsTouches);
for (const name of ["getStore", "run", "enterWith", "exit"]) {
  AsyncLocalStorage.prototype[name] = function () {
    Atomics.add(touches, 0, 1);
    throw new Error("AsyncLocalStorage is unavailable in the browser profile: " + name);
  };
}
`)}`;
const alsPoisonedWorkers: WorkerFactory = (url, options) =>
  nodeWorkerFactory(url, {
    ...options,
    execArgv: [...process.execArgv, "--import", ALS_POISON],
    workerData: { alsTouches: alsTouches.buffer },
  });

/**
 * One explicit-browser executor with ALS poisoned in its Worker; `faults` collects detached
 * refusals and `floating` floating rejections.
 */
async function poisonedExecutor(
  artifact: VersionArtifact,
  artifactPins?: { readonly programId: string; readonly activationId: string },
) {
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      ...(artifactPins === undefined ? {} : { artifactPins }),
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-interpreted-"));
  const workers: string[] = [];
  const faults: LinkedCallbackFault[] = [];
  const floating: FloatingRejection[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    contextMode: "explicit-browser",
    workerFactory: alsPoisonedWorkers,
    onWorkerCreated: (instanceId) => workers.push(instanceId),
    onLinkedFault: (fault) => {
      faults.push(fault);
    },
    onFloatingRejection: (rejection) => {
      floating.push(rejection);
    },
  });
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    interpretedRecordOf(artifact),
    selected,
  );
  return {
    executor,
    imageId,
    selected,
    workers,
    faults,
    floating,
    close: async () => {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

const INTERPRETED_ADMISSION = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
  ssr: false,
  candidateDiscoveryMode: "nf",
} as const;
// A short relaxed invocation deadline, so the deadline case does not wait out the default 5 s.
const SHORT_DEADLINE_PROFILE = Object.freeze({
  ...BOUNDED_SERVER_NF_PROFILE,
  invocationResources: Object.freeze({
    ...BOUNDED_SERVER_NF_PROFILE.invocationResources,
    deadlineMs: 1_000,
  }),
});

describe("interpreted server functions in browser context with AsyncLocalStorage poisoned", () => {
  const pins = { programId: "browser-interpreted", activationId: "browser-interpreted-activation" };
  let artifact: VersionArtifact;
  let host: Awaited<ReturnType<typeof poisonedExecutor>>;
  const call = (
    name: string,
    args: readonly unknown[],
    options: Partial<NonNullable<Parameters<ModuleExecutor["invoke"]>[3]>> = {},
  ) =>
    host.executor.invoke(host.imageId, interpretedRouteOf(artifact, name).handler.id, args, {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
      ...options,
    });

  beforeAll(async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { readItems } from "./read-items"; export const items = withLiveRefresh(query(readItems, "items")); export default function App() { return <main>items</main>; }',
        },
        // The query source: a cross-module read declares GET at its definition.
        {
          path: "app/read-items.ts",
          source: `import { GET } from "@solidjs/web/server-functions";
import { currentUser } from "karst/auth";
export const readItems = GET(async (value: string): Promise<string> => { "use server"; await 0; return value + ":" + currentUser()?.id; });
`,
        },
        {
          path: "app/server.ts",
          source: `"use server";
import { currentUser } from "karst/auth";
import { drizzle, transaction } from "karst/db";
import { task } from "karst/db/schema";
import { eq } from "drizzle-orm";
import { getBox } from "./registry";
const release: ((value: number) => unknown)[] = [];
export async function load(value: string): Promise<string> { await 0; return value + ":" + currentUser()?.id; }
export async function rename(id: string, title: string) {
  const before = currentUser()?.id;
  const read = await drizzle.select({ id: task.id, title: task.title }).from(task).where(eq(task.id, id));
  const written = await drizzle.update(task).set({ title: title + "@" + currentUser()?.id }).where(eq(task.id, id)).returning({ id: task.id });
  return { before, after: currentUser()?.id, read, written };
}
export function chain(id: string) {
  return drizzle.select({ id: task.id }).from(task).where(eq(task.id, id))
    .then((rows) => drizzle.update(task).set({ title: "then@" + currentUser()?.id }).where(eq(task.id, rows[0].id)).returning({ id: task.id }));
}
export function detach(id: string) {
  const held = new Promise<number>((resolve) => { release.push(resolve); });
  held.then(() => drizzle.update(task).set({ title: "late" }).where(eq(task.id, id)).returning({ id: task.id }));
  return 1;
}
export function open() {
  const last = release.at(-1);
  if (last !== undefined) last(0);
  return 2;
}
export async function park(id: string) {
  getBox().set("h", () => drizzle.update(task).set({ title: "stored@" + currentUser()?.id }).where(eq(task.id, id)).returning({ id: task.id }));
  await drizzle.select({ id: task.id }).from(task).where(eq(task.id, id));
  return { user: currentUser()?.id };
}
export async function stall(id: string) {
  await drizzle.select({ id: task.id }).from(task).where(eq(task.id, id));
  return drizzle.update(task).set({ title: "stalled" }).where(eq(task.id, id)).returning({ id: task.id });
}
export function leftQueued(id: string) {
  void drizzle.select({ id: task.id }).from(task).where(eq(task.id, id)).then(() => undefined);
  void drizzle.update(task).set({ title: "queued" }).where(eq(task.id, id)).returning({ id: task.id }).then(() => undefined);
  return "returned";
}
export async function sibling(id: string) {
  let resume = () => {};
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const other = (async () => {
    await gate;
    await drizzle.update(task).set({ title: "sibling" }).where(eq(task.id, id)).returning({ id: task.id });
    return "sibling-ok";
  })();
  let outcome = "none";
  try {
    await transaction(async () => {
      await drizzle.select({ id: task.id }).from(task).where(eq(task.id, id));
      resume();
      // The sibling resumes in these turns, while the callback is still open.
      await 0;
      await 0;
      await 0;
      throw new Error("declined");
    });
  } catch (error) {
    outcome = (error as Error).message;
  }
  return [outcome, await other];
}
export async function lateWork(id: string) {
  let resume = () => {};
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let left: Promise<unknown> = Promise.resolve();
  await transaction(async () => {
    left = gate.then(() => drizzle.update(task).set({ title: "late" }).where(eq(task.id, id)).returning({ id: task.id }));
  });
  resume();
  return left.then(() => "ran", (error) => (error as { cause: { code?: string } }).cause.code);
}
export async function grouped(id: string) {
  return transaction(async () => {
    const first = await drizzle.select({ id: task.id }).from(task).where(eq(task.id, id));
    // After the await the interpreter resumes on the frame, whose token is the transaction's.
    const second = await drizzle.select({ id: task.id }).from(task).where(eq(task.id, id));
    return { user: currentUser()?.id, rows: first.length + second.length };
  });
}
`,
        },
        {
          path: "app/schema.ts",
          source:
            'import { collection } from "karst/db"; export const task = collection("task", { title: { type: "text", required: true } });',
        },
        // A compiled registry keeps a callable in module state; a compiled server function calls it.
        {
          path: "app/registry.ts",
          source: `"use esm";
// Admitted only because the analysis misses a store reached through a getter (BACKLOG #1355).
const box = new Map<string, () => unknown>();
export function getBox() { return box; }
export function fire(): unknown {
  const last = box.get("h");
  return last === undefined ? "none" : last();
}
`,
        },
        {
          path: "app/fire.ts",
          source: `"use server";
"use esm";
import { currentUser } from "karst/auth";
import { fire } from "./registry";
export async function fireStored() {
  await 0;
  const stored = await fire();
  return { caller: currentUser()?.id, stored };
}
`,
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
    artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-browser-interpreted",
      profile: SHORT_DEADLINE_PROFILE,
      admissionConfiguration: INTERPRETED_ADMISSION,
      base: {
        modulePath: "app/main.tsx",
        imports: project.files[0]!.imports,
        contextMode: "explicit-browser",
        nativeSolidDataOperations: native,
        serverOperations: project.serverOperations,
      },
    });
    expect(artifact.emitterAbi).toBe(BROWSER_MODULE_EMITTER_ABI);
    host = await poisonedExecutor(artifact, pins);
  }, 120_000);
  afterAll(async () => {
    await host?.close();
  });
  afterEach(() => {
    expect(Atomics.load(alsTouches, 0)).toBe(0);
  });

  it("installs an interpreted server record in browser context and serves a query with its request's bindings", async () => {
    expect(host.workers).toHaveLength(1);
    expect(selectedArtifactQueryBindingsForInvocation(host.selected)).toEqual([
      expect.objectContaining({ modulePath: "app/main.tsx", exportName: "items" }),
    ]);
    const route = interpretedRoutesOf(artifact).find(
      (row) => row.path === serverRoutePathOf("app/read-items.ts#readItems"),
    );
    if (route?.handler.kind !== "nf") throw new Error("the interpreted query route is absent");
    await expect(
      host.executor.invoke(host.imageId, route.handler.id, ["q"], {
        event: { url: "http://karst.test/_server", method: "GET", headers: [] },
        nowMs: 1234,
        currentUser: { id: "reader", name: "User", email: "user@example.test" },
      }),
    ).resolves.toBe("q:reader");
  });

  it("keeps each of two interleaved requests on its own user and database writes across await", async () => {
    const queries: Array<{ owner: string; params: unknown }> = [];
    const gates = { A: gate(), B: gate() };
    const entered = { A: gate(), B: gate() };
    const as = (owner: "A" | "B") =>
      call("rename", [`${owner}-id`, owner.toLowerCase()], {
        currentUser: { id: owner, name: "User", email: "user@example.test" },
        capabilityCall: async (path, args) => {
          expect(path).toEqual(["db", "query"]);
          const packet = args[0] as { params: unknown; operation: { kind: string } };
          queries.push({ owner, params: packet.params });
          if (packet.operation.kind === "select") {
            entered[owner].open();
            await gates[owner].opened;
            return { rows: [[`${owner}-id`, "old"]] };
          }
          return { rows: [[`${owner}-id`]] };
        },
      });
    const a = as("A");
    await entered.A.opened;
    const b = as("B");
    await entered.B.opened;
    // Both requests are suspended in their first await; B resumes and finishes first.
    gates.B.open();
    await expect(b).resolves.toEqual({
      before: "B",
      after: "B",
      read: [{ id: "B-id", title: "old" }],
      written: [{ id: "B-id" }],
    });
    gates.A.open();
    await expect(a).resolves.toEqual({
      before: "A",
      after: "A",
      read: [{ id: "A-id", title: "old" }],
      written: [{ id: "A-id" }],
    });
    expect(queries).toEqual([
      { owner: "A", params: ["A-id"] },
      { owner: "B", params: ["B-id"] },
      { owner: "B", params: ["b@B", "B-id"] },
      { owner: "A", params: ["a@A", "A-id"] },
    ]);
  });

  it("refuses a write in a query invocation at the database port, after its reads ran", async () => {
    const kinds: string[] = [];
    await expect(
      call("rename", ["q-id", "q"], {
        currentUser: { id: "reader", name: "User", email: "user@example.test" },
        query: "rename",
        capabilityCall: (_path, args) => {
          kinds.push((args[0] as { operation: { kind: string } }).operation.kind);
          return { rows: [["q-id", "old"]] };
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_IN_QUERY",
      fault: "user",
      repair: {
        id: "move-write-out-of-query",
        params: { reason: "query-snapshot-write", query: "rename" },
      },
    });
    expect(kinds).toEqual(["select"]);
  });

  it("runs a .then callback that writes the database on its request", async () => {
    const writes: unknown[] = [];
    await expect(
      call("chain", ["t-1"], {
        currentUser: { id: "then-user", name: "User", email: "user@example.test" },
        capabilityCall: (_path, args) => {
          const packet = args[0] as { params: unknown; operation: { kind: string } };
          if (packet.operation.kind === "update") writes.push(packet.params);
          return { rows: [["t-1"]] };
        },
      }),
    ).resolves.toEqual([{ id: "t-1" }]);
    expect(writes).toEqual([["then@then-user", "t-1"]]);
  });

  it("runs an interpreted transaction callback on its scope across await", async () => {
    const calls: string[] = [];
    await expect(
      call("grouped", ["t-1"], {
        currentUser: { id: "group-user", name: "User", email: "user@example.test" },
        capabilityCall: (path, args) => {
          if (path.join(".") === "db.operation") {
            calls.push((args[0] as { action: string }).action);
            return null;
          }
          calls.push("statement");
          return { rows: [["t-1"]] };
        },
      }),
    ).resolves.toEqual({ user: "group-user", rows: 2 });
    expect(calls).toEqual(["transaction-open", "statement", "statement", "transaction-commit"]);
  });

  const groupedCall = async (name: string) => {
    const calls: string[] = [];
    const value = await call(name, ["t-1"], {
      currentUser: { id: "group-user", name: "User", email: "user@example.test" },
      capabilityCall: (path, args) => {
        if (path.join(".") === "db.operation") {
          calls.push((args[0] as { action: string }).action);
          return null;
        }
        calls.push((args[0] as { operation: { kind: string } }).operation.kind);
        return { rows: [["t-1"]] };
      },
    });
    return { value, calls };
  };

  it("keeps an interpreted sibling out of a transaction: it waits, and its write survives the rollback", async () => {
    await expect(groupedCall("sibling")).resolves.toEqual({
      value: ["declined", "sibling-ok"],
      calls: ["transaction-open", "select", "transaction-rollback", "update"],
    });
  });

  it("refuses an interpreted server function that returned with work still queued (KST_CAPABILITY_USED_AFTER_RETURN)", async () => {
    await expect(groupedCall("leftQueued")).rejects.toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
    });
  });

  it("refuses interpreted work that outlives its transaction callback (KST_TRANSACTION_WORK_OUTLIVED_CALLBACK)", async () => {
    await expect(groupedCall("lateWork")).resolves.toEqual({
      value: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
      calls: ["transaction-open", "transaction-commit"],
    });
  });

  it("runs a detached callback on its request's tail, where a database call refuses, and keeps serving", async () => {
    const queries: unknown[] = [];
    const capabilityCall = (_path: readonly string[], args: readonly unknown[]) => {
      queries.push(args[0]);
      return { rows: [] };
    };
    host.faults.length = 0;
    host.floating.length = 0;
    await expect(call("detach", ["t-2"], { requestId: "detached", capabilityCall })).resolves.toBe(
      1,
    );
    // The callback runs when another request opens the gate; its request already ended, so its
    // database call refuses and the rejection is reported with the request that started it.
    await expect(call("open", [], { capabilityCall })).resolves.toBe(2);
    await expect.poll(() => host.floating.length).toBe(1);
    expect(host.floating[0]).toMatchObject({
      requestId: "detached",
      error: { code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" },
    });
    expect(host.faults).toEqual([]);
    expect(queries).toEqual([]);
    await expect(
      call("load", ["after"], {
        currentUser: { id: "u", name: "User", email: "user@example.test" },
      }),
    ).resolves.toBe("after:u");
  });

  it("refuses a stored callable of a suspended request when another request's compiled code calls it", async () => {
    const compiled = artifact.routes.find((row) => row.path === "app/fire.ts/fireStored");
    if (compiled?.handler.kind !== "module") throw new Error("the compiled route is absent");
    const crossed: Array<{ owner: string; kind: string }> = [];
    const held = gate();
    const parked = gate();
    // A parks the callable in the compiled registry, then suspends at its read.
    const a = call("park", ["a-id"], {
      currentUser: { id: "a", name: "User", email: "user@example.test" },
      capabilityCall: async (_path, args) => {
        crossed.push({
          owner: "a",
          kind: (args[0] as { operation: { kind: string } }).operation.kind,
        });
        parked.open();
        await held.opened;
        return { rows: [["a-id"]] };
      },
    });
    await parked.opened;
    try {
      // B's compiled function calls A's closure under B's token: it must run as neither request.
      await expect(
        host.executor.invoke(host.imageId, compiled.handler.id, [], {
          event: { url: "http://karst.test/_server", method: "POST", headers: [] },
          currentUser: { id: "b", name: "User", email: "user@example.test" },
          capabilityCall: (_path, args) => {
            crossed.push({
              owner: "b",
              kind: (args[0] as { operation: { kind: string } }).operation.kind,
            });
            return { rows: [["a-id"]] };
          },
        }),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
    } finally {
      held.open();
    }
    await expect(a).resolves.toEqual({ user: "a" });
    expect(crossed).toEqual([{ owner: "a", kind: "select" }]);
  });

  it("abandons an invocation at its deadline; its continuation refuses without writing", async () => {
    const queries: string[] = [];
    const held = gate();
    const stalled = call("stall", ["t-3"], {
      requestId: "stalled",
      capabilityCall: async (_path, args) => {
        const packet = args[0] as { operation: { kind: string } };
        queries.push(packet.operation.kind);
        await held.opened;
        return { rows: [["t-3"]] };
      },
    });
    // The read outlives the 1 s deadline; the host answers the invocation once the read settled.
    setTimeout(held.open, 1_300);
    await expect(stalled).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The read settled after its request drained: the continuation's update never crossed.
    expect(queries).toEqual(["select"]);
    await expect(
      call("load", ["next"], {
        currentUser: { id: "u", name: "User", email: "user@example.test" },
      }),
    ).resolves.toBe("next:u");
  });
});

describe("interpreted HTTP entries in browser context with AsyncLocalStorage poisoned", () => {
  const routing = { directory: "app/routes", pages: "explicit" } as const;
  let artifact: VersionArtifact;
  let host: Awaited<ReturnType<typeof poisonedExecutor>>;
  const call = (
    method: "GET" | "POST",
    path: string,
    mode: string,
    capabilityCall: (path: readonly string[], args: readonly unknown[]) => unknown = () => ({
      rows: [["first"]],
    }),
  ) => {
    const entry = artifact.httpEntries!.entries.find(
      (row) => row.method === method && row.path === path,
    )!;
    return host.executor.invokeHttpEntry(
      host.imageId,
      {
        entryId: entry.entryId,
        method,
        path: entry.path,
        file: entry.file,
        export: entry.export,
        params: {},
        request: { url: `http://karstbox.test${path}`, method, headers: [["x-mode", mode]] },
      },
      { currentUser: null, capabilityCall },
    );
  };
  const text = async (body: ModuleHttpBody): Promise<string> => {
    let all = new TextDecoder().decode(body.head);
    for (let chunk = await body.next(); chunk !== null; chunk = await body.next())
      all += new TextDecoder().decode(chunk);
    return all;
  };

  beforeAll(async () => {
    const sources = [
      { path: "app/main.tsx", source: "export function App() { return <main />; }\n" },
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      },
      {
        path: "app/tools.ts",
        source: `"use esm";
const release: (() => void)[] = [];
export function settle(ms: number): Promise<void> { return new Promise((resolve) => { setTimeout(() => resolve(), ms); }); }
export function hold(): Promise<void> { return new Promise((resolve) => { release.push(resolve); }); }
export function open(): void {
  const last = release.at(-1);
  if (last !== undefined) last();
}
`,
      },
      {
        path: "app/routes/api/open.ts",
        source:
          '"use interpreter";\nimport { open } from "../../tools";\nexport function POST() { open(); return "opened"; }\n',
      },
      // Every pull awaits a host Promise, so the next pull fires from its reaction; the second
      // pull's timer resumes it after the handler returned, outside any body read.
      {
        path: "app/routes/api/stream.ts",
        source: `"use interpreter";
import { drizzle } from "karst/db";
import { tasks } from "karst/db/schema";
import { getRequestEvent } from "@solidjs/web";
import { hold, settle } from "../../tools";
export async function GET(event: { request: Request }) {
  const mode = event.request.headers.get("x-mode");
  const rows = await drizzle.select({ title: tasks.title }).from(tasks);
  const same = getRequestEvent()?.request === event.request;
  let sent = 0;
  if (mode === "detach") hold().then(() => { throw new Error("late after " + sent); });
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      sent = sent + 1;
      if (sent === 2) {
        await settle(30);
        if (mode === "late-db") await drizzle.select({ title: tasks.title }).from(tasks);
      }
      controller.enqueue(await new Response((sent === 1 ? rows[0].title + ":" + same + ";" : "") + "chunk" + sent + ";").bytes());
      if (sent === 3) controller.close();
    },
  }));
}
`,
      },
    ];
    const httpRoots = [
      { modulePath: "app/routes/api/stream.ts", localName: "GET" },
      { modulePath: "app/routes/api/open.ts", localName: "POST" },
    ];
    const project = await deriveProject(sources, {
      artifactPins: {
        programId: "program:browser-http-interpreted",
        activationId: "activation:browser-http-interpreted",
      },
      httpRoots,
      routing,
    });
    const modulesByPath = new Map(project.files.map((file) => [file.path, file.module.nf]));
    const inventory = fileRouteInventoryV1({
      routing,
      modules: project.files.flatMap((file) => {
        const facts = fileRouteModuleFactsV1(
          { moduleAt: (path: string) => modulesByPath.get(path) as never },
          routing,
          file.path,
          file.module.nf,
        );
        return facts === undefined ? [] : [facts];
      }),
      reservedHostPath: () => undefined,
    });
    expect(inventory.diagnostics).toEqual([]);
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing },
      project,
      tenantId: "tenant-browser-http-interpreted",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { modulePath: carrier.path, imports: carrier.imports, contextMode: "explicit-browser" },
      http: {
        projectScope: "project-browser-http-interpreted",
        structure: inventory.http,
        serverOnly: ["app/routes/api/stream.ts", "app/routes/api/open.ts", "app/tools.ts"],
      },
    });
    expect(artifact.httpEntries!.entries.map((entry) => entry.binding.executor)).toEqual([
      "interpreter",
      "interpreter",
    ]);
    host = await poisonedExecutor(artifact);
  }, 120_000);
  afterAll(async () => {
    await host?.close();
  });
  afterEach(() => {
    expect(Atomics.load(alsTouches, 0)).toBe(0);
  });

  it("streams a body whose pulls fire from promise reactions and resume after the handler returned", async () => {
    const response = await call("GET", "/api/stream", "ok");
    expect(response.status).toBe(200);
    // The handler saw its request event after an await.
    expect(await text(response.body)).toBe("first:true;chunk1;chunk2;chunk3;");
    await response.body.settled;
  });

  it("refuses a database call from a pull after the handler returned (KST_CAPABILITY_USED_AFTER_RETURN)", async () => {
    const paths: string[] = [];
    const response = await call("GET", "/api/stream", "late-db", (path) => {
      paths.push(path.join("."));
      return { rows: [["first"]] };
    });
    await expect(text(response.body)).rejects.toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
      repair: { id: "http-capability-lifetime" },
    });
    await response.body.settled;
    // Only the handler's own read crossed.
    expect(paths).toEqual(["db.query"]);
  });

  it("runs a handler's held callback after the body settled, as the invocation's tail", async () => {
    host.faults.length = 0;
    host.floating.length = 0;
    const response = await call("GET", "/api/stream", "detach");
    expect(await text(response.body)).toBe("first:true;chunk1;chunk2;chunk3;");
    await response.body.settled;
    // Another request settles the handler's held Promise; its callback runs after the body.
    expect(new TextDecoder().decode((await call("POST", "/api/open", "")).body.head)).toBe(
      "opened",
    );
    await expect.poll(() => host.floating.length).toBe(1);
    expect(host.floating[0]).toMatchObject({
      error: { code: "KST_UNCAUGHT_THROW", message: "Error: late after 3" },
    });
    expect(host.faults).toEqual([]);
  });
});

// A provisional update (`prepareProvisional`, `abortProvisional`, `docs/specs/execution.md`, In-place
// interpreted server update) on the browser-explicit executor, with AsyncLocalStorage poisoned.
const PREVIEW_TENANT = "tenant-browser-preview";
const PREVIEW_SCHEMA_A =
  'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n';
const PREVIEW_SCHEMA_B = `${PREVIEW_SCHEMA_A}export const Note = collection("note", { body: { type: "text" } });\n`;
/**
 * `hit` counts in module state and reads its request's user after an await; `tasks` reads `task`.
 * A candidate changes only the helper's body, so every route keeps its id.
 */
const PREVIEW_MAIN = `"use server";
import { currentUser } from "karst/auth";
import { find } from "karst/db";
import { tag } from "./tag";
let visits = 0;
export async function hit() {
  visits += 1;
  const visit = visits;
  await 0;
  return { visit, tag: tag(), user: currentUser()?.id ?? null };
}
export async function tasks() { return JSON.stringify(await find({ collection: "task", select: { id: true, title: true }, limit: null })); }
`;
const PREVIEW_NOTES = `"use server";
import { find } from "karst/db";
export async function notes() { return JSON.stringify(await find({ collection: "note", select: { id: true, body: true }, limit: null })); }
`;
/** The saved image; a body-only candidate; a candidate that also adds a collection. */
const tagOf = (tag: string) => `export function tag() { return "${tag}"; }\n`;
const SAVED_SOURCES = {
  "app/main.tsx": PREVIEW_MAIN,
  "app/tag.ts": tagOf("a"),
  "app/schema.ts": PREVIEW_SCHEMA_A,
};
const BODY_SOURCES = { ...SAVED_SOURCES, "app/tag.ts": tagOf("b") };
const SCHEMA_SOURCES = {
  ...SAVED_SOURCES,
  "app/schema.ts": PREVIEW_SCHEMA_B,
  "app/notes.tsx": PREVIEW_NOTES,
};

describe("provisional update in browser context with AsyncLocalStorage poisoned", () => {
  const STALE = { code: "KST_SERVER_OPERATION_IDENTITY_REFUSED" };
  let images = 0;
  let previews = 0;

  async function previewImage(sources: Readonly<Record<string, string>>) {
    images += 1;
    const v = `browser-preview-${images}`;
    const project = await deriveProject(
      Object.entries(sources).map(([path, source]) => ({ path, source })),
      { routing: undefined, artifactPins: { programId: "browser-preview", activationId: v } },
    );
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: PREVIEW_TENANT,
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: INTERPRETED_ADMISSION,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        contextMode: "explicit-browser",
        publication: { versionId: v, carrierPath: carrier.path },
      },
    });
    expect(artifact.emitterAbi).toBe(BROWSER_MODULE_EMITTER_ABI);
    const imageId = await releaseImageIdOfArtifact(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"e".repeat(32)}`,
      },
    });
    return {
      artifact,
      imageId,
      selected,
      interpreted: interpretedRecordOf(artifact)!,
      generation: artifact.serverCollectionFacts!.generation,
      routeId: (name: string) => interpretedRouteOf(artifact, name).handler.id,
    };
  }
  type Image = Awaited<ReturnType<typeof previewImage>>;

  async function previewExecutor(options: Partial<ModuleExecutorOptions> = {}) {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-preview-"));
    roots.push(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: PREVIEW_TENANT,
      deadlineMs: 5_000,
      contextMode: "explicit-browser",
      workerFactory: alsPoisonedWorkers,
      onWorkerCreated: (instanceId) => workers.push(instanceId),
      ...options,
    });
    executors.push(executor);
    return { executor, workers };
  }

  const publish = async (executor: ModuleExecutor, target: Image, predecessor?: Image) => {
    const disposition = await executor.activateVersion(
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      target.interpreted,
      target.selected,
      predecessor?.imageId,
    );
    if (disposition.kind === "none") throw new Error("the image has no Worker");
    return disposition;
  };

  /** Prepare `target` as a provisional update of the generation serving `saved`, then apply it. */
  async function previewOf(executor: ModuleExecutor, saved: Image, target: Image) {
    previews += 1;
    const key = `preview:1:${previews}`;
    const prepared = await executor.prepareProvisional({
      provisionalKey: key,
      savedKey: saved.imageId,
      savedRecordId: saved.interpreted.recordId,
      serverModules: target.artifact.serverModules,
      routes: target.artifact.routes,
      serverPackages: target.artifact.serverPackages ?? [],
      logicalVersion: target.artifact.v,
      interpreted: target.interpreted,
      selectedArtifact: target.selected,
      fallback: {
        serverModules: saved.artifact.serverModules,
        routes: saved.artifact.routes,
        serverPackages: saved.artifact.serverPackages ?? [],
        logicalVersion: saved.artifact.v,
        interpreted: saved.interpreted,
        selectedArtifact: saved.selected,
      },
      onEnded: () => {
        throw new Error("the executor ended the preview on its own");
      },
    });
    if ("refused" in prepared) throw new Error(`the preview did not prepare: ${prepared.reason}`);
    await expect(prepared.apply()).resolves.toBe("applied");
    return key;
  }

  /** A call of `route`, admitted under the alias `key`, as `user`. */
  const callAs = (
    executor: ModuleExecutor,
    key: string,
    routeId: string,
    user: string,
    capabilityCall?: (path: readonly string[], args: readonly unknown[]) => unknown,
  ) =>
    executor.invoke(key, routeId, [], {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
      currentUser: { id: user, name: "User", email: "user@example.test" },
      ...(capabilityCall === undefined ? {} : { capabilityCall }),
    });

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

  /** The `server-host.preview.` counters counted while `run` runs. */
  async function observed<T>(run: (counts: ReadonlyMap<string, number>) => Promise<T>) {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => {
        if (name.startsWith("server-host.preview."))
          counts.set(name, (counts.get(name) ?? 0) + amount);
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      return { value: await run(counts), counts };
    } finally {
      delete global.__karstWorkSinkV1;
    }
  }

  afterEach(() => {
    expect(Atomics.load(alsTouches, 0)).toBe(0);
  });

  it("applies and aborts a provisional interpreted update in browser context", async () => {
    const [a, b] = await Promise.all([previewImage(SAVED_SOURCES), previewImage(BODY_SOURCES)]);
    const { executor, workers } = await previewExecutor();
    const booted = await publish(executor, a);
    const hit = a.routeId("hit");
    await expect(callAs(executor, a.imageId, hit, "A")).resolves.toEqual({
      visit: 1,
      tag: "a",
      user: "A",
    });
    const { value, counts } = await observed(async () => {
      const key = await previewOf(executor, a, b);
      // Two requests interleave at their await on the provisional record; each keeps its user.
      const previewed = await Promise.all([
        callAs(executor, key, hit, "P"),
        callAs(executor, key, hit, "Q"),
      ]);
      return { key, previewed, aborted: await executor.abortProvisional(key) };
    });
    // The candidate ran on the same instance, with the module state the saved record left.
    expect(value.previewed).toEqual([
      { visit: 2, tag: "b", user: "P" },
      { visit: 3, tag: "b", user: "Q" },
    ]);
    expect(value.aborted).toEqual({ kind: "aborted" });
    expect(Object.fromEntries(counts)).toMatchObject({
      "server-host.preview.prepared": 1,
      "server-host.preview.applied": 1,
      "server-host.preview.aborted": 1,
    });
    // The saved record runs again in the same Worker; the aborted key runs nothing.
    await expect(callAs(executor, a.imageId, hit, "A")).resolves.toEqual({
      visit: 4,
      tag: "a",
      user: "A",
    });
    await expect(callAs(executor, value.key, hit, "P")).rejects.toMatchObject(STALE);
    await executor.disposeVersion(value.key);
    await expect(callAs(executor, a.imageId, hit, "A")).resolves.toEqual({
      visit: 5,
      tag: "a",
      user: "A",
    });
    expect(workers).toEqual([booted.instanceId]);
  });

  it.each(["sqlite", "postgres"] as const)(
    "a provisional schema swap on SQLite and Postgres dialects aborts with no slot spent: %s",
    async (databaseEngine) => {
      const [a, c] = await Promise.all([previewImage(SAVED_SOURCES), previewImage(SCHEMA_SOURCES)]);
      expect(c.generation).not.toBe(a.generation);
      // One re-import slot: a preview that spent it would leave the saved revision below none.
      const { executor, workers } = await previewExecutor({
        databaseEngine,
        serverReimportsPerGeneration: 1,
      });
      const booted = await publish(executor, a);
      const before = recorder();
      await callAs(executor, a.imageId, a.routeId("tasks"), "A", before.capabilityCall);
      expect(before.packets).toEqual([{ generation: a.generation, sql: expect.any(String) }]);

      for (let pair = 0; pair < 2; pair += 1) {
        const key = await previewOf(executor, a, c);
        // Under the preview the candidate runs with its schema.
        const previewed = recorder();
        await callAs(executor, key, c.routeId("tasks"), "P", previewed.capabilityCall);
        await callAs(executor, key, c.routeId("notes"), "P", previewed.capabilityCall);
        expect(previewed.packets.map((packet) => packet.generation)).toEqual([
          c.generation,
          c.generation,
        ]);
        expect(previewed.packets[1]!.sql).toMatch(/from "note"/u);
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        await executor.disposeVersion(key);
      }

      // The saved schema reads as before, and module state is kept.
      const after = recorder();
      await callAs(executor, a.imageId, a.routeId("tasks"), "A", after.capabilityCall);
      expect(after.packets).toEqual(before.packets);
      await expect(callAs(executor, a.imageId, a.routeId("hit"), "A")).resolves.toEqual({
        visit: 1,
        tag: "a",
        user: "A",
      });
      // The one slot is still free: a saved schema-only successor swaps in place.
      await expect(publish(executor, c, a)).resolves.toMatchObject({
        kind: "updated",
        instanceId: booted.instanceId,
      });
      const swapped = recorder();
      await callAs(executor, c.imageId, c.routeId("notes"), "A", swapped.capabilityCall);
      expect(swapped.packets).toEqual([{ generation: c.generation, sql: expect.any(String) }]);
      expect(workers).toEqual([booted.instanceId]);
    },
  );

  it("a saved-alias call during the preview refuses KST_SERVER_OPERATION_IDENTITY_REFUSED in browser context", async () => {
    const [a, b] = await Promise.all([previewImage(SAVED_SOURCES), previewImage(BODY_SOURCES)]);
    // The preview changes only a body: every route keeps its authority.
    expect(b.routeId("hit")).toBe(a.routeId("hit"));
    expect(b.routeId("tasks")).toBe(a.routeId("tasks"));
    const { executor } = await previewExecutor();
    await publish(executor, a);
    const hit = a.routeId("hit");
    await expect(callAs(executor, a.imageId, hit, "A")).resolves.toMatchObject({ visit: 1 });
    const key = await previewOf(executor, a, b);

    // A saved-alias call runs nothing: no database call crosses, no module state changes.
    const crossed: string[] = [];
    const { value: refused, counts } = await observed(() =>
      callAs(executor, a.imageId, a.routeId("tasks"), "A", (path) => {
        crossed.push(path.join("."));
        return { rows: [] };
      }).then(
        () => "ran",
        (error: unknown) => error,
      ),
    );
    expect(refused).toMatchObject(STALE);
    expect(crossed).toEqual([]);
    expect(counts.get("server-host.preview.saved-alias-refused")).toBe(1);
    await expect(callAs(executor, a.imageId, hit, "A")).rejects.toMatchObject(STALE);
    await expect(callAs(executor, key, hit, "P")).resolves.toEqual({
      visit: 2,
      tag: "b",
      user: "P",
    });

    // A saved-alias call that waits in the abort's hold runs on the saved record after it.
    const read = gate();
    const entered = gate();
    const running = callAs(executor, key, a.routeId("tasks"), "P", async () => {
      entered.open();
      await read.opened;
      return { rows: [] };
    });
    await entered.opened;
    const { value: abort } = await observed(async (seen) => {
      const aborting = executor.abortProvisional(key);
      // The abort holds new calls, then drains the running one.
      await expect.poll(() => seen.get("server-host.preview.drain-needed")).toBe(1);
      const held = callAs(executor, a.imageId, hit, "A");
      read.open();
      return { aborted: await aborting, held: await held };
    });
    await expect(running).resolves.toBe("[]");
    expect(abort).toEqual({
      aborted: { kind: "aborted" },
      held: { visit: 3, tag: "a", user: "A" },
    });
  });
});
