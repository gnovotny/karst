import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";

import {
  buildPartitionedVersionArtifact,
  BOUNDED_SERVER_NF_PROFILE,
} from "../../authoring/src/publish";
import { deriveProject } from "../../authoring/src/project-derive";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ModuleExecutor,
  type FloatingRejection,
  type LinkedCallbackFault,
  type ModuleHttpBody,
} from "../src/module-executor.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf, interpretedRoutesOf } from "./fixtures/nf.js";

/**
 * Floating async work on the server: an async call a route does not await, and a host Promise's
 * `then` callback, keep running after the route answered. The interpreter runs them as `"use esm"`
 * does, through the real Worker, under both context modes; the interpreter also bounds them by the
 * invocation's fuel and deadline.
 */

type ContextMode = "node-async-local" | "explicit-browser";

const resources: Array<{ executor: ModuleExecutor; root: string }> = [];
afterEach(async () => {
  for (const { executor, root } of resources.splice(0)) {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The invocation deadline of the interpreted records: short, so a tail can outlive it. */
const DEADLINE_MS = 1000;

const BODY = `
import { Storage } from "karst/storage";
const log = [];
let cell = 0;
const gates = [];
function gate() { return new Promise((resolve) => { gates.push(resolve); }); }
async function write(tag) {
  log.push(tag + ":s0");
  await 0;
  await 0;
  await 0;
  await 0;
  cell = cell + 1;
  log.push(tag + ":wrote " + cell);
}
async function grant(tag, ask) {
  await ask();
  log.push(tag + ":granted");
  await ask();
  log.push(tag + ":unreachable");
}
async function reject(tag) {
  await 0;
  await 0;
  await 0;
  log.push(tag + ":threw");
  throw new Error(tag + ":thrown");
}
async function late(tag) {
  await gate();
  log.push(tag + ":ran");
}
export async function floatWrite() { void write("w"); return "ok"; }
export function floatWriteSync() { void write("ws"); return "ok"; }
export async function floatGrant() {
  void grant("g", () => Storage.grantUpload({ accept: "" }));
  return "ok";
}
export async function floatReject() { void reject("r"); return "ok"; }
export function floatThen() {
  gate().then((value) => { cell = cell + value; log.push("t:then " + cell); });
  return "ok";
}
export function floatLate() { void late("l"); return "ok"; }
export function open() {
  const next = gates.shift();
  if (next !== undefined) next(100);
  return "opened";
}
export function read() { return { log: log.slice(), cell }; }
function* ids() { let n = 0; while (n >= 0) { n = n + 1; yield n; } }
const idSource = ids();
export function nextId() { return idSource.next().value; }
`;

/** Runs until fuel ends it: interpreted only (the browser executor's ESM lowering refuses it). */
const SPIN = `
async function spin() {
  await 0;
  let i = 0;
  while (i >= 0) i = i + 1;
}
export function floatSpin() { void spin(); return "ok"; }
`;

const PROFILE = {
  ...BOUNDED_SERVER_NF_PROFILE,
  invocationResources: {
    ...BOUNDED_SERVER_NF_PROFILE.invocationResources,
    deadlineMs: DEADLINE_MS,
  },
};

async function open(directive: "use interpreter" | "use esm", contextMode: ContextMode) {
  const source = `"use server";\n"${directive}";\n${BODY}${directive === "use esm" ? "" : SPIN}`;
  const project = await deriveProject([{ path: "app/main.tsx", source }], {
    routing: undefined,
    effectsAnalysis: false,
  });
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "floating-async-work",
    profile: PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
      effectsAnalysis: false as const,
    },
    base: { modulePath: carrier.path, imports: carrier.imports, contextMode },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-floating-"));
  const store = new FsArtifactStore(root);
  const imageId = await store.publish(artifact);
  const stored = await store.getImage(artifact.tenantId, artifact.v);
  const floating: FloatingRejection[] = [];
  const faults: LinkedCallbackFault[] = [];
  const grants: string[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
    contextMode,
    onLinkedFault: (fault) => faults.push(fault),
    onFloatingRejection: (rejection) => floating.push(rejection),
  });
  resources.push({ executor, root });
  const selected = await admitSelectedArtifactForServing({
    artifact: stored.artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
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
  const routes = [...stored.artifact.routes, ...interpretedRoutesOf(stored.artifact)];
  const interpreted = interpretedRoutesOf(stored.artifact).length > 0;
  expect(interpreted).toBe(directive === "use interpreter");
  const invoke = (entry: string, requestId = entry) => {
    const route = routes.find((row) => row.path.endsWith(`/${entry}`));
    if (route === undefined) throw new Error(`no route ${entry}`);
    return executor.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
      requestId,
      capabilityCall: async (path: readonly string[]) => {
        grants.push(`${requestId}:${path.join(".")}`);
        await sleep(20);
        return { url: "u", key: "k" };
      },
    });
  };
  const read = async () =>
    (await invoke("read", `read:${Date.now()}`)) as { log: string[]; cell: number };
  return { invoke, read, floating, faults, grants };
}

type Host = Awaited<ReturnType<typeof open>>;

/** What a floating call left behind, as a later request and the Worker's reports see it. */
async function observe(host: Host) {
  const answers: unknown[] = [];
  answers.push(await host.invoke("floatWrite"));
  answers.push(await host.invoke("floatWriteSync"));
  await expect.poll(async () => (await host.read()).cell).toBe(2);
  answers.push(await host.invoke("floatGrant"));
  answers.push(await host.invoke("floatReject"));
  answers.push(await host.invoke("floatThen"));
  answers.push(await host.invoke("open"));
  await expect.poll(() => host.floating.length).toBe(2);
  await expect.poll(async () => (await host.read()).cell).toBe(102);
  await sleep(50);
  return {
    answers,
    state: await host.read(),
    grants: host.grants,
    floating: host.floating
      .map(({ requestId, error }) => ({
        requestId,
        code: (error as { code?: string }).code,
        message: error.message,
      }))
      .sort((a, b) => String(a.requestId).localeCompare(String(b.requestId))),
    faults: host.faults,
  };
}

/** What every floating call left behind once it finished, on the interpreter and on node ESM. */
const FINISHED = {
  answers: ["ok", "ok", "ok", "ok", "ok", "opened"],
  state: {
    log: ["w:s0", "w:wrote 1", "ws:s0", "ws:wrote 2", "g:granted", "r:threw", "t:then 102"],
    cell: 102,
  },
  // A capability call made before the first await is granted; one after an I/O await finds the
  // request ended (KST_CAPABILITY_USED_OUTSIDE_REQUEST).
  grants: ["floatGrant:storage.grantUpload"],
  floating: [
    {
      requestId: "floatGrant",
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      message: expect.any(String),
    },
    { requestId: "floatReject", code: "KST_UNCAUGHT_THROW", message: "Error: r:thrown" },
  ],
  faults: [],
};

const HTTP_ROUTING = { directory: "app/routes", pages: "explicit" } as const;

/** HTTP entries whose handlers float calls of a shared module; the body of `long` ends late. */
function httpSources(directive: "use interpreter" | "use esm"): Record<string, string> {
  const work = `import { write, late, open, read } from "../../work";`;
  return {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/tools.ts": `"use esm";
export function settle(ms: number): Promise<void> { return new Promise((resolve) => { setTimeout(() => resolve(), ms); }); }
`,
    "app/work.ts": `"${directive}";
const log: string[] = [];
let cell = 0;
const gates: ((value: number) => void)[] = [];
export async function write(tag: string) {
  log.push(tag + ":s0");
  await 0;
  await 0;
  await 0;
  cell = cell + 1;
  log.push(tag + ":wrote " + cell);
}
export async function late(tag: string) {
  await new Promise((resolve) => { gates.push(resolve); });
  log.push(tag + ":ran");
}
export function open() {
  const next = gates.shift();
  if (next !== undefined) next(1);
  return "opened";
}
export function read() { return JSON.stringify({ log, cell }); }
`,
    "app/routes/api/float.ts": `"${directive}";\n${work}\nexport function GET() { void write("h"); return "ok"; }\n`,
    "app/routes/api/long.ts": `"${directive}";\n${work}
import { settle } from "../../tools";
export function GET() {
  void late("l");
  let step = 0;
  // The first pull runs while the handler's request is current; the slow one runs in a body read.
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      step = step + 1;
      if (step === 1) {
        controller.enqueue(new Uint8Array([108]));
        return;
      }
      await settle(${DEADLINE_MS + 300});
      controller.close();
    },
  }));
}
`,
    "app/routes/api/open.ts": `"${directive}";\n${work}\nexport function POST() { return open(); }\n`,
    "app/routes/api/state.ts": `"${directive}";\n${work}\nexport function GET() { return read(); }\n`,
    ...(directive === "use esm" ? ESM_TIMER_ROUTES : {}),
  };
}

/** ESM handlers whose timers throw while their request runs, or after it answered. */
const ESM_TIMER_ROUTES: Record<string, string> = {
  "app/routes/api/live.ts": `"use esm";
import { settle } from "../../tools";
export async function GET() {
  setTimeout(() => { throw new Error("live timer failure"); }, 1);
  await settle(50);
  return "ok";
}
`,
  "app/routes/api/throw.ts": `"use esm";
export function GET() { setTimeout(() => { throw new Error("timer failure"); }, 1); return "ok"; }
`,
  // The first pull runs while the handler's request is current; its timer fires after the body.
  "app/routes/api/pull.ts": `"use esm";
export function GET() {
  return new Response(new ReadableStream({
    pull: (controller: ReadableStreamDefaultController<Uint8Array>) => {
      setTimeout(() => { throw new Error("pull timer failure"); }, 1);
      controller.enqueue(new Uint8Array([112]));
      controller.close();
    },
  }));
}
`,
  // The second pull runs in a host read of the body, after the handler returned.
  "app/routes/api/later.ts": `"use esm";
export function GET() {
  let step = 0;
  return new Response(new ReadableStream({
    pull: (controller: ReadableStreamDefaultController<Uint8Array>) => {
      step = step + 1;
      if (step === 2) setTimeout(() => { throw new Error("later pull timer failure"); }, 1);
      controller.enqueue(new Uint8Array([96 + step]));
      if (step === 2) controller.close();
    },
  }));
}
`,
};

async function openHttp(directive: "use interpreter" | "use esm", contextMode: ContextMode) {
  const files = Object.entries(httpSources(directive)).map(([path, source]) => ({ path, source }));
  const httpRoots = files
    .filter(({ path }) => path.startsWith("app/routes/"))
    .flatMap(({ path, source }) =>
      [...source.matchAll(/export (?:async )?function ([A-Z]+)\(/gu)].map((match) => ({
        modulePath: path,
        localName: match[1]!,
      })),
    );
  const artifactPins = { programId: "program:floating-http", activationId: "activation:floating" };
  const project = await deriveProject(files, { artifactPins, routing: HTTP_ROUTING, httpRoots });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing: HTTP_ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        HTTP_ROUTING,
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
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing: HTTP_ROUTING },
    project,
    tenantId: "floating-async-work",
    profile: PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports, contextMode },
    http: {
      projectScope: "project-floating-http",
      structure: inventory.http,
      serverOnly: [
        ...new Set(inventory.http.entries.map((entry) => entry.file)),
        "app/tools.ts",
        "app/work.ts",
      ],
    },
  });
  expect(artifact.httpEntries!.entries[0]!.binding.executor).toBe(
    directive === "use interpreter" ? "interpreter" : "esm",
  );
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-floating-http-"));
  const faults: LinkedCallbackFault[] = [];
  const floating: FloatingRejection[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
    contextMode,
    onLinkedFault: (fault) => faults.push(fault),
    onFloatingRejection: (rejection) => floating.push(rejection),
  });
  resources.push({ executor, root });
  await executor.activateVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages ?? [],
    artifact.v,
    interpretedRecordOf(artifact),
    selected,
  );
  const statuses: number[] = [];
  const text = async (method: "GET" | "POST", path: string): Promise<string> => {
    const entry = artifact.httpEntries!.entries.find(
      (row) => row.path === path && row.method === method,
    )!;
    const response = await executor.invokeHttpEntry(
      imageId,
      {
        entryId: entry.entryId,
        method,
        path: entry.path,
        file: entry.file,
        export: entry.export,
        params: {},
        request: { url: `http://karst.test${path}`, method, headers: [] },
      },
      { currentUser: null, capabilityCall: () => undefined },
    );
    statuses.push(response.status);
    const body: ModuleHttpBody = response.body;
    let all = new TextDecoder().decode(body.head);
    for (let chunk = await body.next(); chunk !== null; chunk = await body.next())
      all += new TextDecoder().decode(chunk);
    await body.settled;
    return all;
  };
  const state = async () =>
    JSON.parse(await text("GET", "/api/state")) as { log: string[]; cell: number };
  return { text, state, faults, floating, statuses };
}

describe.each(["node-async-local", "explicit-browser"] as const)(
  "floating async work (%s)",
  (contextMode) => {
    it("finishes a floating call's writes, capability calls and rejection as under use esm", async () => {
      const interpreted = await observe(await open("use interpreter", contextMode));
      expect(interpreted).toEqual(FINISHED);
      // The browser executor's ESM lowering refuses compiled code after its request ended
      // (KST_CAPABILITY_USED_OUTSIDE_REQUEST), so the interpreter's tail is compared with ESM on Node's async context only.
      if (contextMode === "node-async-local")
        expect(await observe(await open("use esm", contextMode))).toEqual(interpreted);
    }, 60_000);

    it("resumes a module-level generator on each request's own frame", async () => {
      const host = await open("use interpreter", contextMode);
      expect(await host.invoke("nextId", "first")).toBe(1);
      expect(await host.invoke("nextId", "second")).toBe(2);
      expect(host.faults).toEqual([]);
    }, 60_000);

    it("ends an interpreted tail at the invocation's fuel and deadline, coded", async () => {
      const host = await open("use interpreter", contextMode);
      expect(await host.invoke("floatSpin")).toBe("ok");
      await expect.poll(() => host.floating.length).toBe(1);
      expect(host.floating[0]).toMatchObject({
        requestId: "floatSpin",
        error: { code: "KST_FUEL_EXHAUSTED" },
      });
      // The gate opens after the invocation deadline: the continuation refuses without running.
      expect(await host.invoke("floatLate")).toBe("ok");
      await sleep(DEADLINE_MS + 300);
      expect(await host.invoke("open")).toBe("opened");
      await expect.poll(() => host.faults.length).toBe(1);
      expect(host.faults[0]).toMatchObject({
        requestId: "floatLate",
        error: { code: "KST_SERVER_DEADLINE_EXCEEDED" },
      });
      expect((await host.read()).log).toEqual([]);
    }, 60_000);

    it("finishes an HTTP handler's floating call after its body, to the invocation deadline", async () => {
      const host = await openHttp("use interpreter", contextMode);
      expect(await host.text("GET", "/api/float")).toBe("ok");
      await expect.poll(async () => (await host.state()).cell).toBe(1);
      const finished = await host.state();
      expect(finished).toEqual({ log: ["h:s0", "h:wrote 1"], cell: 1 });
      if (contextMode === "node-async-local") {
        const esm = await openHttp("use esm", contextMode);
        expect(await esm.text("GET", "/api/float")).toBe("ok");
        await expect.poll(async () => (await esm.state()).cell).toBe(1);
        expect(await esm.state()).toEqual(finished);
      }
      // The body settles after the invocation deadline: the handler's floating call, held until
      // then, refuses KST_SERVER_DEADLINE_EXCEEDED once its gate opens.
      expect(await host.text("GET", "/api/long")).toBe("l");
      expect(await host.text("POST", "/api/open")).toBe("opened");
      await expect.poll(() => host.faults.length).toBe(1);
      expect(host.faults[0]).toMatchObject({ error: { code: "KST_SERVER_DEADLINE_EXCEEDED" } });
      expect((await host.state()).log).toEqual(["h:s0", "h:wrote 1"]);
    }, 60_000);

    it("reports an ESM timer that throws after its request and keeps serving (#1360, #1374)", async () => {
      const host = await openHttp("use esm", contextMode);
      const reported = () =>
        host.floating.map(({ kind, error }) => ({
          kind,
          code: (error as { code?: string }).code,
          message: error.message,
        }));
      // While the request runs, the authored throw itself is reported.
      expect(await host.text("GET", "/api/live")).toBe("ok");
      await expect.poll(() => host.floating.length).toBe(1);
      expect(reported()).toEqual([
        { kind: "exception", code: "KST_UNCAUGHT_THROW", message: "Error: live timer failure" },
      ]);
      // After it, browser lowering refuses compiled code (KST_CAPABILITY_USED_OUTSIDE_REQUEST) before the throw: a
      // capability call there refuses the same way.
      const late = (message: string) =>
        contextMode === "node-async-local"
          ? { kind: "exception", code: "KST_UNCAUGHT_THROW", message: `Error: ${message}` }
          : {
              kind: "exception",
              code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
              message: expect.any(String),
            };
      expect(await host.text("GET", "/api/throw")).toBe("ok");
      await expect.poll(() => host.floating.length).toBe(2);
      expect(reported()[1]).toEqual(late("timer failure"));
      expect(await host.text("GET", "/api/pull")).toBe("p");
      await expect.poll(() => host.floating.length).toBe(3);
      expect(reported()[2]).toEqual(late("pull timer failure"));
      // Node runs a later pull in a host read of the body; browser lowering refuses that pull.
      if (contextMode === "node-async-local") {
        expect(await host.text("GET", "/api/later")).toBe("ab");
        await expect.poll(() => host.floating.length).toBe(4);
        expect(reported()[3]).toEqual(late("later pull timer failure"));
      }
      expect(await host.text("GET", "/api/state")).toBe(JSON.stringify({ log: [], cell: 0 }));
      expect(new Set(host.statuses)).toEqual(new Set([200]));
      expect(host.faults).toEqual([]);
    }, 60_000);
  },
);

/** A stuck tail blocks its Worker in a host call this long, from this long after its answer. */
const STUCK_AFTER_MS = 600;
const STUCK_MS = DEADLINE_MS * 4;

async function updateHost(options: { readonly watchdogGraceMs?: number } = {}) {
  const build = async (v: string, value: number) => {
    const source = `"use server";
import { block, settle } from "./tools";
let cell = 0;
const gates = [];
async function late() {
  await new Promise((resolve) => { gates.push(resolve); });
  cell = cell + 1;
}
async function stuck() {
  await settle(${STUCK_AFTER_MS});
  block(${STUCK_MS});
}
export function start() { void late(); return "started"; }
export function startStuck() { void stuck(); return "started"; }
export function read() { return [${value}, cell]; }
`;
    const tools = `"use esm";
export function settle(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(() => resolve(), ms); });
}
export function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
`;
    const project = await deriveProject([
      { path: "app/main.tsx", source },
      { path: "app/tools.ts", source: tools },
    ]);
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "floating-async-work",
      profile: PROFILE,
      admissionConfiguration: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      base: {
        modulePath: "app/main.tsx",
        imports: project.files.find((file) => file.path === "app/main.tsx")!.imports,
        publication: { versionId: v, carrierPath: "app/main.tsx" },
      },
    });
    const releaseImageId = await releaseImageIdOfArtifact(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: { releaseImageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
    });
    return { artifact, releaseImageId, selected };
  };
  const first = await build("floating-a", 1);
  const changed = await build("floating-b", 2);
  const root = await mkdtemp(join(tmpdir(), "karst-floating-update-"));
  const faults: LinkedCallbackFault[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: first.artifact.tenantId,
    deadlineMs: 4000,
    onLinkedFault: (fault) => faults.push(fault),
    ...options,
  });
  resources.push({ executor, root });
  const activate = (entry: typeof first, predecessor?: string) =>
    executor.activateVersion(
      entry.releaseImageId,
      entry.artifact.serverModules,
      entry.artifact.routes,
      entry.artifact.serverPackages,
      entry.artifact.v,
      interpretedRecordOf(entry.artifact),
      entry.selected,
      predecessor,
    );
  const invoke = (entry: typeof first, name: string) =>
    executor.invoke(entry.releaseImageId, interpretedRouteOf(entry.artifact, name).handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
    });
  await activate(first);
  return { first, changed, activate, invoke, faults };
}

it("waits for an interpreted tail before updating the instance in place", async () => {
  const { first, changed, activate, invoke, faults } = await updateHost();
  expect(await invoke(first, "start")).toBe("started");
  // The tail awaits a gate nobody opens: the update waits for it until its deadline, then
  // applies in place instead of refusing `invocation-in-flight`.
  const started = Date.now();
  expect((await activate(changed, first.releaseImageId)).kind).toBe("updated");
  expect(Date.now() - started).toBeGreaterThanOrEqual(DEADLINE_MS / 2);
  expect(await invoke(changed, "read")).toEqual([2, 0]);
  expect(faults).toEqual([]);
}, 60_000);

it("falls back to a new generation when a tail stuck in a host call outlives its deadline", async () => {
  const { first, changed, activate, invoke } = await updateHost({ watchdogGraceMs: 200 });
  // The tail blocks the Worker in a host call for four invocation deadlines, after the update
  // started waiting for it: the update falls back before the Worker could answer.
  expect(await invoke(first, "startStuck")).toBe("started");
  const started = Date.now();
  const disposition = await activate(changed, first.releaseImageId);
  expect(Date.now() - started).toBeLessThan(STUCK_AFTER_MS + STUCK_MS);
  expect(disposition).toMatchObject({ stateReset: { reason: "drain-timeout" } });
  expect(disposition.kind).not.toBe("updated");
  expect(await invoke(changed, "read")).toEqual([2, 0]);
}, 60_000);
