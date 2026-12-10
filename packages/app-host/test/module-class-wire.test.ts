import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeTransportTuple, type ServerCallableContract } from "@karst/server-operation";
import {
  createExecutionCoordinator,
  createMemoryJournal,
  mintInvocationId,
  type DomainOp,
} from "@karst/server-operation/host";
import { afterEach, expect, it } from "vitest";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import type { RouteEntry } from "../src/artifact.js";
import * as moduleExecution from "../src/module-executor.js";

let executor: moduleExecution.ModuleExecutor | undefined;
let root: string | undefined;

afterEach(async () => {
  await executor?.disposeAll();
  executor = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function newExecutor(prefix: string): Promise<moduleExecution.ModuleExecutor> {
  root = await mkdtemp(join(tmpdir(), prefix));
  executor = new moduleExecution.ModuleExecutor({
    artifactRoot: root,
    tenantId: "test",
    deadlineMs: 2000,
  });
  return executor;
}

const options = { event: { url: "http://karst.test/_server", method: "POST" } };

const CANONICAL_CONTRACT: ServerCallableContract = {
  callableId: "app.route",
  version: "1",
  meaning: "create",
  effects: { direct: [], transitive: [] },
  authorization: { narrowing: ["tenant", "session"] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
  args: { elements: [{ kind: "canonical" }] },
  result: { kind: "canonical" },
};

/** One operation attempt, as the coordinator settles a server function's outcome. */
async function attemptOutcome(domainOp: DomainOp) {
  const execution = createExecutionCoordinator(createMemoryJournal());
  const invocationId = mintInvocationId("inv:class-instance-result");
  const encoded = encodeTransportTuple(["counter"]);
  if (!encoded.ok) throw new Error("fixture must encode");
  const accepted = await execution.accept({
    invocationId,
    contract: CANONICAL_CONTRACT,
    encodedArgs: encoded.encoded,
    frozenArgs: ["counter"],
    domainOp,
  });
  if (!accepted.ok) throw new Error("expected acceptance");
  const attempt = await execution.openAttempt(invocationId);
  if (!attempt.ok) throw new Error("expected an attempt");
  return execution.executeAttempt(invocationId, attempt.value.fence);
}

/** `app/main.tsx` through preparation and the server emitter, as a version publishes it. */
async function publishServerSource(source: string) {
  const project = await deriveProject([{ path: "app/main.tsx", source }]);
  const carrier = project.files[0]!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: "test",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
}

it("an emitted authored Error subclass throw is KST_UNCAUGHT_THROW; own-key, realm and returned instances keep coded diagnostics", async () => {
  const artifact = await publishServerSource(`
class HttpError extends Error {
  static readonly kind = "http";
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
  }
  get retryable(): boolean { return this.status >= 500; }
}
class NotFound extends HttpError {}
class DbError extends Error { code = "X"; }
class AppError extends Error { code?: string; }
class FieldNamed extends Error { name = "Fielded"; }
class GetterNamed extends Error { get name() { return "Getter"; } }
class Counter {
  private value = 0;
  increment() { this.value++; return this.value; }
}
async function route(mode: string) {
  "use server";
  if (mode === "http") throw new HttpError("gone", 410);
  if (mode === "derived") throw new NotFound("missing", 404);
  if (mode === "caught") {
    try { throw new HttpError("gone", 410); }
    catch (caught) {
      return caught instanceof HttpError && caught.status === 410 && !caught.retryable &&
        HttpError.kind === "http";
    }
  }
  if (mode === "field-name") throw new FieldNamed("a");
  if (mode === "getter-name") throw new GetterNamed("b");
  if (mode === "own-code") throw new DbError("raw");
  if (mode === "optional-code") throw new AppError("unset code");
  if (mode === "binary") return { bytes: new Uint8Array([1, 2]), count: new Counter().increment() };
  if (mode === "realm") throw new TypeError("realm subclass");
  if (mode === "counter") return new Counter();
  if (mode === "nested-counter") return { rows: [{ c: new Counter() }] };
  return { plain: new Counter().increment() };
}
`);
  const module = Object.entries(artifact.serverModules ?? {}).find(([path]) =>
    path.startsWith("app/"),
  )![1];
  expect(module).toMatch(/import \{ registerAuthoredClass as __karstAuthoredClass\$0 \}/u);
  for (const name of ["HttpError", "NotFound", "DbError", "AppError", "Counter"]) {
    expect(module).toContain(`__karstAuthoredClass$0(${name});`);
  }
  const route = artifact.routes[0]!;
  if (route.handler.kind !== "module") throw new Error("expected a native module route");
  const id = route.handler.id;
  const run = await newExecutor("karst-class-wire-");
  await run.loadVersion("v1", artifact.serverModules, artifact.routes, artifact.serverPackages);
  const invoke = (mode: string) => run.invoke("v1", id, [mode], options);
  const rejection = (mode: string) => invoke(mode).catch((error: unknown) => error);

  // The display is `name: message`: `this.name = this.constructor.name` is an own name, so the
  // subclass names itself; a class that sets none shows `Error`.
  for (const [mode, thrown] of [
    ["http", "HttpError: gone"],
    ["derived", "NotFound: missing"],
    // A declared optional field is an own `code` holding undefined under define semantics.
    ["optional-code", "Error: unset code"],
    // A field is an own name; a prototype getter is not, as in the interpreter.
    ["field-name", "Fielded: a"],
    ["getter-name", "Error: b"],
  ] as const) {
    const error = await rejection(mode);
    expect(error, mode).toMatchObject({
      name: "Error",
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      thrown,
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    });
    // The caller receives a coded rejection, not the instance: no prototype, no own fields.
    expect(Object.getPrototypeOf(error), mode).toBe(Error.prototype);
    expect(error, mode).not.toHaveProperty("status");
    expect(moduleExecution.isModuleAuthoredThrow(error), mode).toBe(true);
  }
  await expect(invoke("caught")).resolves.toBe(true);
  await expect(invoke("plain")).resolves.toEqual({ plain: 1 });
  await expect(invoke("binary")).resolves.toEqual({ bytes: new Uint8Array([1, 2]), count: 1 });

  const ownCode = await rejection("own-code");
  expect(ownCode).toMatchObject({ code: "X", message: "raw" });
  expect(moduleExecution.isModuleAuthoredThrow(ownCode)).toBe(false);
  const realm = await rejection("realm");
  expect(realm).toMatchObject({ name: "TypeError", message: "realm subclass" });
  expect(realm).not.toHaveProperty("code");
  expect(moduleExecution.isModuleAuthoredThrow(realm)).toBe(false);

  // Structured cloning would hand the host the instance's own fields as plain data. The Worker
  // refuses it with KST_SERVER_RESULT_NOT_TRANSPORTABLE and the value's path, which the operation
  // runtime completes with the operation; a live instance reaching the coordinator, as an
  // interpreted one does, is refused by its result validation with the same code.
  class LiveCounter {
    value = 0;
  }
  expect(await attemptOutcome(() => ({ rows: [new LiveCounter()] }))).toMatchObject({
    ok: true,
    state: "rolled-back",
    reject: {
      code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
      fault: "user",
      repair: {
        id: "return-plain-data",
        params: { operation: "create", path: "result.rows[0]", type: "LiveCounter instance" },
      },
    },
  });
  for (const [mode, path] of [
    ["counter", "result"],
    ["nested-counter", "result.rows[0].c"],
  ] as const) {
    const error = await rejection(mode);
    expect(error, mode).toMatchObject({
      code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
      fault: "user",
      repair: { id: "return-plain-data", params: { path, type: "Counter instance" } },
    });
    expect(moduleExecution.isModuleExecutorRefusal(error), mode).toBe(true);
  }
});

it("runs the outcome module's server function: caught by instanceof on the server, KST_UNCAUGHT_THROW to the caller", async () => {
  const project = await deriveProject(
    [
      {
        path: "app/model.ts",
        source: `export class HttpError extends Error {
  static readonly kind = "http";
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
  }
  get retryable(): boolean { return this.status >= 500; }
}
export class Counter {
  private value = 0;
  label?: string;
  increment() { this.value++; return this.value; }
}
`,
      },
      {
        path: "app/server.ts",
        source: `import { HttpError } from "./model";
export async function check(mode: string): Promise<string> {
  "use server";
  try {
    throw new HttpError("unavailable", 503);
  } catch (caught) {
    if (!(caught instanceof HttpError)) throw caught;
    if (mode === "throw") throw new HttpError(HttpError.kind + " " + caught.status, 404);
    return HttpError.kind + ":" + caught.retryable;
  }
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
import { Counter } from "./model";
import { check } from "./server";
const counter = new Counter();
export function App() {
  const [count, setCount] = createSignal(0);
  const [reply, setReply] = createSignal("");
  return (
    <main>
      <button onClick={() => setCount(counter.increment())}>{count()}</button>
      <button onClick={async () => setReply(await check("throw"))}>{reply()}</button>
    </main>
  );
}
`,
      },
    ],
    {
      routing: undefined,
      artifactPins: { programId: "program:classes", activationId: "activation:classes" },
    },
  );
  const carrier = project.files.find((file) => file.path === "app/server.ts")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "test",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
  const route = artifact.routes.find(
    (row) => row.handler.kind === "module" && row.handler.export === "check",
  );
  if (route?.handler.kind !== "module") throw new Error("expected the check module route");
  const id = route.handler.id;
  const run = await newExecutor("karst-class-outcome-");
  await run.loadVersion("v1", artifact.serverModules, artifact.routes, artifact.serverPackages);
  const invoke = (mode: string) => run.invoke("v1", id, [mode], options);
  // The getter and the static read run on the instance the server caught.
  await expect(invoke("caught")).resolves.toBe("http:true");
  const error = await invoke("throw").catch((caught: unknown) => caught);
  expect(error).toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
    thrown: "HttpError: http 503",
  });
  expect(error).not.toHaveProperty("status");
});

it("a library Error subclass stays unmarked, also beneath a registered authored subclass", async () => {
  const route: RouteEntry = {
    path: "run",
    handler: { kind: "module", module: "app/main.js", export: "run", id: "library-error" },
    envelope: { name: "run", effects: [] },
  };
  const run = await newExecutor("karst-class-library-");
  await run.loadVersion(
    "v1",
    {
      "app/main.js": `
      import { markAuthoredThrow, registerAuthoredClass } from "../__karst/runtime.js";
      import { DrizzleError } from "drizzle-orm";
      class AppError extends DrizzleError {}
      registerAuthoredClass(AppError);
      export function run(mode) {
        if (mode === "library") throw markAuthoredThrow(new DrizzleError({ message: "raw query" }));
        throw markAuthoredThrow(new AppError({ message: "raw query" }));
      }
    `,
    },
    [route],
    ["drizzle-orm"],
  );
  for (const mode of ["library", "authored-over-library"]) {
    const error = await run
      .invoke("v1", "library-error", [mode], options)
      .catch((caught: unknown) => caught);
    expect(error, mode).toMatchObject({ message: "raw query" });
    expect(error, mode).not.toHaveProperty("code");
    expect(moduleExecution.isModuleAuthoredThrow(error), mode).toBe(false);
  }
});

it("an ESM server revision re-imports every module, so no module-scope value outlives it", async () => {
  const route: RouteEntry = {
    path: "run",
    handler: { kind: "module", module: "app/main.js", export: "run", id: "revision" },
    envelope: { name: "run", effects: [] },
  };
  const state = `const state = { hits: 0 };\nexport function hit() { return ++state.hits; }\n`;
  const main = (label: string) =>
    `import { hit } from "./state.js";\nexport function run() { return { label: "${label}", hits: hit() }; }\n`;
  const run = await newExecutor("karst-esm-revision-");
  await run.activateVersion("v1", { "app/main.js": main("v1"), "app/state.js": state }, [route]);
  await run.invoke("v1", "revision", [], options);
  await expect(run.invoke("v1", "revision", [], options)).resolves.toEqual({
    label: "v1",
    hits: 2,
  });
  // Only the route module changes; the unchanged state module is imported afresh too.
  const disposition = await run.activateVersion(
    "v2",
    { "app/main.js": main("v2"), "app/state.js": state },
    [route],
    [],
    "v2",
    undefined,
    undefined,
    "v1",
  );
  const predecessor = run.dispositionFor("v1");
  if (disposition.kind === "none" || predecessor?.kind === "none")
    throw new Error("expected Worker generations");
  expect(disposition.kind).toBe("created");
  expect(disposition.instanceId).not.toBe(predecessor?.instanceId);
  await expect(run.invoke("v2", "revision", [], options)).resolves.toEqual({
    label: "v2",
    hits: 1,
  });
});
