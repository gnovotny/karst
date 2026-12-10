import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  browserInvocationContextModule,
  BrowserContextSourceError,
  type InvocationFrameNames,
  verifyInvocationFrames,
} from "../src/browser-invocation-context.js";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree.js";
import { deriveProject } from "../src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
  SERVER_MODULE_EMITTER_ABI,
} from "../src/publish.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { BROWSER_MODULE_EMITTER_ABI, issuedServerRecordOf } from "@karst/app-host/publication";

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

type MainModule = {
  run(wait: () => Promise<void>): Promise<unknown>;
  save(): () => unknown;
  args(a: unknown, b?: unknown): number;
};

/** `source` as `app/main.js`, through the browser rewrite unless it is already published bytes. */
async function loadedModule<T = MainModule>(
  source: string,
  published = false,
  files: Readonly<Record<string, string>> = {},
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-context-"));
  temporary.push(root);
  await mkdir(join(root, "app"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await mkdir(join(root, "__karst", "capabilities"), { recursive: true });
  await writeFile(join(root, "package.json"), '{"type":"module"}\n');
  await writeFile(
    join(root, "__karst", "runtime.js"),
    `
    let current;
    export const left = [];
    export function captureInvocation() { return current; }
    export function withInvocation(token, run) {
      if (token && !token.active) throw Object.assign(new Error("closed"), { code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
      const previous = current;
      current = token;
      try { return run(); } catch (error) { left.push([token, error]); throw error; } finally { current = previous; }
    }
    // The emitted frames, over the same slot: the request is fixed at entry.
    function check(token) {
      if (token && !token.active) throw Object.assign(new Error("closed"), { code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
    }
    export function enterInvocation(captured, outer, lends) {
      const token = captured ?? (lends === 1 ? outer?.token : undefined);
      check(token);
      const frame = { token, inside: true, saved: current };
      current = token;
      return frame;
    }
    export function suspendInvocation(frame, value) {
      if (frame.inside) { frame.inside = false; current = frame.saved; frame.saved = undefined; }
      return value;
    }
    export function exitInvocation(frame) { suspendInvocation(frame); }
    export function resumeInvocation(frame, value) {
      if (frame.inside) return value;
      if (current !== undefined) {
        current = undefined;
        throw new Error("browser invocation slot was still set at an async resumption");
      }
      check(frame.token);
      frame.saved = current; frame.inside = true; current = frame.token;
      return value;
    }
    export function escapeInvocation(frame, error) { if (frame.inside) left.push([frame.token, error]); }
    export function forAwaitInvocation(frame, iterable) {
      const iterator = iterable[Symbol.asyncIterator] ? iterable[Symbol.asyncIterator]()
        : (async function* () { yield* iterable; })();
      const next = iterator.next;
      const wrapper = {
        [Symbol.asyncIterator]() { return wrapper; },
        next() { const result = next.call(iterator); suspendInvocation(frame); return result; },
        get return() {
          const close = iterator.return;
          return close == null ? undefined
            : (value) => { const result = close.call(iterator, value); suspendInvocation(frame); return result; };
        },
      };
      return wrapper;
    }
    export function streamSourceInvocation(source) { return source; }
    export function registerAuthoredClass() {}
    export function me() { return current === undefined ? "<none>" : current.user; }
  `,
  );
  await writeFile(
    join(root, "__karst", "capabilities", "auth.js"),
    `
    import { captureInvocation } from "../runtime.js";
    export function currentUser() {
      const token = captureInvocation();
      if (!token || !token.active) throw Object.assign(new Error("unbound"), { code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
      return token.user;
    }
  `,
  );
  await writeFile(
    join(root, "app", "helper.js"),
    browserInvocationContextModule(
      `
    import { currentUser } from "../__karst/capabilities/auth.js";
    export async function helper() { await Promise.resolve(); return currentUser(); }
  `,
      "app/helper.js",
    ),
  );
  await writeFile(
    join(root, "app", "main.js"),
    published ? source : browserInvocationContextModule(source, "app/main.js"),
  );
  return import(pathToFileURL(join(root, "app", "main.js")).href) as Promise<T>;
}

async function loadedRuntime(): Promise<{
  withInvocation<T>(token: unknown, run: () => T): T;
}> {
  return import(
    new URL("../__karst/runtime.js", pathToFileURL(join(temporary[0]!, "app", "main.js"))).href
  );
}

/** `app/main.tsx` published for the browser host: the server emitter's bytes, browser-rewritten. */
async function browserPublished(source: string): Promise<string> {
  const project = await deriveProject([{ path: "app/main.tsx", source }]);
  const carrier = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "browser-context-test",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
  });
  return artifact.serverModules!["app/main.js"]!;
}

function deferred(): { promise: Promise<void>; release(): void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** Two overlapping requests, each awaiting its own release, for a body that may suspend. */
async function eachRequest<T>(
  runtime: Awaited<ReturnType<typeof loadedRuntime>>,
  run: (wait: () => Promise<void>) => Promise<T>,
): Promise<{ A: T; B: T }> {
  const a = deferred();
  const b = deferred();
  const A = runtime.withInvocation(USER_A, () => run(() => a.promise));
  const B = runtime.withInvocation(USER_B, () => run(() => b.promise));
  b.release();
  a.release();
  return { A: await A, B: await B };
}
const USER_A = { user: "A", active: true };
const USER_B = { user: "B", active: true };

/** A value whose every read reports the request it runs in, as a getter outside the module would. */
function reads(user: () => string) {
  return {
    get own() {
      return user();
    },
    *[Symbol.iterator]() {
      yield user();
      yield user();
    },
  };
}

describe("browser invocation context emission", () => {
  it("binds the browser compiler to published ESM bytes and leaves Node emission unchanged", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `"use server";
        import { currentUser } from "karst/auth";
        export async function run() { await Promise.resolve(); return currentUser(); }
      `,
      },
    ]);
    const carrier = project.files[0]!;
    const publish = (contextMode?: "explicit-browser") =>
      buildPartitionedVersionArtifact({
        project,
        tenantId: "browser-context-test",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          imports: carrier.imports,
          modulePath: carrier.path,
          ...(contextMode ? { contextMode } : {}),
        },
      });
    const node = await publish();
    const browser = await publish("explicit-browser");
    expect(node.emitterAbi).toBe(SERVER_MODULE_EMITTER_ABI);
    expect(browser.emitterAbi).toBe(BROWSER_MODULE_EMITTER_ABI);
    expect(node.serverModules?.["app/main.js"]).not.toContain("__karstCaptureInvocation");
    expect(browser.serverModules?.["app/main.js"]).toContain("__karstCaptureInvocation");
    expect(browser.serverModules?.["app/main.js"]).toContain("__karstEnterInvocation");
    expect(browser.serverModules?.["__karst/capabilities/auth.js"]).toEqual(
      node.serverModules?.["__karst/capabilities/auth.js"],
    );
  });

  it("admits a retained server query's generated transport key factory", async () => {
    const project = await deriveProject(
      [
        {
          path: "src/ops.tsx",
          source: `import { GET } from "@solidjs/web/server-functions";
export const getOrders = GET(async (day: string) => { "use server"; return day; });`,
        },
        {
          path: "src/App.tsx",
          source: `import { query, createAsync } from "@solidjs/router";
import { getOrders } from "./ops";
export const orders = query(getOrders, "orders");
export function App() { const value = createAsync(() => orders("a")); return <main>{value()}</main>; }`,
        },
      ],
      {
        routing: undefined,
        artifactPins: {
          programId: "program:browser-context-test",
          activationId: "activation:browser-context-test",
        },
      },
    );
    const carrier = project.files.find((file) => file.path === "src/App.tsx")!;
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    const browser = await buildPartitionedVersionArtifact({
      project,
      tenantId: "browser-context-test",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        imports: carrier.imports,
        modulePath: carrier.path,
        contextMode: "explicit-browser",
        publication: { versionId: "browser-context-test", carrierPath: carrier.path },
        nativeSolidDataOperations,
        ...(project.serverOperations === undefined
          ? {}
          : { serverOperations: project.serverOperations }),
      },
    });
    const app = browser.serverModules?.["src/App.js"] ?? "";
    expect(app).toContain("__karstCaptureInvocation");
    expect(app).toMatch(
      /export const orders = __karstTransportQuery\$0\(query, getOrders, "orders"\)/,
    );
  });

  it("admits the transport key factory nested in another call's argument", () => {
    const source =
      "import { createTransportQuery as __karstTransportQuery$0 } from '../__karst/runtime.js'; " +
      "import { query } from '@solidjs/router'; import { live } from './live.js'; import { getOrders } from './ops.js'; " +
      "export const orders = live(__karstTransportQuery$0(query, getOrders, 'orders'));";
    expect(browserInvocationContextModule(source, "app/main.js")).toContain(
      "live(__karstTransportQuery$0(query, getOrders, 'orders'))",
    );
  });

  it("publishes a browser artifact with its interpreted server NF record", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: '"use server";\n"use interpreter";\nexport function read() { return 1; }\n',
      },
    ]);
    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "browser-context-test",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      base: { imports: carrier.imports, modulePath: carrier.path, contextMode: "explicit-browser" },
    });
    const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
    expect(issued.record.units.map((row) => row.path)).toEqual(["app/main.tsx"]);
    expect(issued.record.entries).toEqual([
      expect.objectContaining({
        entryId: "app/main.tsx#read",
        modulePath: "app/main.tsx",
        exportName: "read",
      }),
    ]);
  });

  it("returns a typed browser source repair before publishing unsupported callbacks", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `"use server";
        function callback() { return 1; }
        export function run() { queueMicrotask(callback); return 1; }
      `,
      },
    ]);
    const carrier = project.files[0]!;
    await expect(
      buildPartitionedVersionArtifact({
        project,
        tenantId: "browser-context-test",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          imports: carrier.imports,
          modulePath: carrier.path,
          contextMode: "explicit-browser",
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      fault: "user",
      repair: {
        id: "rewrite-browser-context-flow",
        params: { module: "app/main.tsx", reason: "opaque-callback-boundary" },
      },
    });
  });

  it("preserves native function identity and retained state across overlapping native awaits", async () => {
    const source = `
      import { currentUser } from "../__karst/capabilities/auth.js";
      import { helper } from "./helper.js";
      let count = 0;
      export async function run(wait) {
        const ordinal = ++count;
        await wait();
        const helperValue = await helper();
        return { ordinal, user: currentUser(), helper: helperValue, same: helper === helper };
      }
      export function save() { const callback = () => currentUser(); return callback; }
      export function args(a, b) { return arguments.length; }
    `;
    const module = await loadedModule(source);
    const runtime = await import(
      new URL("../__karst/runtime.js", pathToFileURL(join(temporary[0]!, "app", "main.js"))).href
    );
    const A = { user: "A", active: true };
    const B = { user: "B", active: true };
    const a = deferred();
    const b = deferred();
    const runA = runtime.withInvocation(A, () => module.run(() => a.promise));
    const runB = runtime.withInvocation(B, () => module.run(() => b.promise));
    b.release();
    expect(await runB).toEqual({ ordinal: 2, user: "B", helper: "B", same: true });
    a.release();
    expect(await runA).toEqual({ ordinal: 1, user: "A", helper: "A", same: true });
    expect(module.run.length).toBe(1);
    expect(runtime.withInvocation(A, () => module.args(1, 2))).toBe(2);
    const callback = runtime.withInvocation(A, () => module.save());
    expect(callback.name).toBe("callback");
    expect(runtime.withInvocation(B, () => callback())).toBe("B");
    A.active = false;
    expect(() => callback()).toThrowError(
      expect.objectContaining({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" }),
    );
  });

  it("raises a thrown value inside the request frame of the function that throws it", async () => {
    const module = await loadedModule<{ save(): () => never; later(): Promise<never> }>(`
      export function save() { const fail = () => { throw new Error("late"); }; return fail; }
      export async function later() { const value = await Promise.resolve(new Error("awaited")); throw value; }
    `);
    const runtime = (await import(
      new URL("../__karst/runtime.js", pathToFileURL(join(temporary[0]!, "app", "main.js"))).href
    )) as { withInvocation<T>(token: unknown, run: () => T): T; left: [unknown, Error][] };
    const A = { active: true };
    const B = { active: true };
    // The throw leaves the frame of whichever request calls `fail`. Called later with no request,
    // a function no scheduler took runs with none, so its throw belongs to no request.
    const fail = runtime.withInvocation(A, () => module.save());
    expect(() => runtime.withInvocation(B, () => fail())).toThrow("late");
    expect(() => fail()).toThrow("late");
    expect(runtime.left.map(([token, error]) => [token, error.message])).toEqual([
      [B, "late"],
      [B, "late"],
      [undefined, "late"],
    ]);
    runtime.left.length = 0;
    await expect(runtime.withInvocation(A, () => module.later())).rejects.toThrow("awaited");
    expect(runtime.left.map(([token, error]) => [token, error.message])).toEqual([[A, "awaited"]]);
  });

  it("runs every class member body with the request of the server function that reaches it", async () => {
    // Members run inside a server function's request: `new` runs the field initializers and the
    // constructor, a call runs a method or accessor. The constructor's `Object.defineProperty`
    // field is the shape TypeScript emits for a field under `useDefineForClassFields` below ES2022.
    const source = `
      import { currentUser } from "../__karst/capabilities/auth.js";
      class Base {
        baseUser = currentUser();
        constructor() { this.baseCtor = currentUser(); }
      }
      export class Repo extends Base {
        static kind = "repo";
        static made = currentUser === undefined ? "none" : "module";
        owner = currentUser();
        who = () => currentUser();
        constructor(label) {
          super();
          this.label = label;
          this.ctorUser = currentUser();
          Object.defineProperty(this, "emitted", { enumerable: true, configurable: true, writable: true, value: currentUser() });
        }
        get user() { return currentUser(); }
        set user(value) { this.assigned = value + ":" + currentUser(); }
        async load(wait) {
          const before = currentUser();
          await wait();
          const after = currentUser();
          return { before, after, inherited: super.toString === Object.prototype.toString };
        }
        static open(label) { return new Repo(label + ":" + currentUser()); }
      }
      export async function run(wait) {
        const repo = Repo.open("r");
        repo.user = "set";
        const loaded = await repo.load(wait);
        return {
          ...loaded,
          kind: Repo.kind,
          made: Repo.made,
          label: repo.label,
          baseUser: repo.baseUser,
          baseCtor: repo.baseCtor,
          owner: repo.owner,
          ctorUser: repo.ctorUser,
          emitted: repo.emitted,
          getter: repo.user,
          assigned: repo.assigned,
          field: repo.who(),
          fieldName: repo.who.name,
        };
      }
      export function make() {
        class Local extends Repo { own = () => currentUser(); local() { return currentUser(); } }
        const Expr = class { async load(w) { await w(); return currentUser(); } };
        return { local: new Local("l"), expr: new Expr() };
      }
    `;
    const module = await loadedModule<{
      run(wait: () => Promise<void>): Promise<Record<string, unknown>>;
      make(): {
        local: { local(): unknown; own(): unknown };
        expr: { load(wait: () => Promise<void>): Promise<unknown> };
      };
    }>(source);
    const runtime = await loadedRuntime();
    const A = { user: "A", active: true };
    const B = { user: "B", active: true };
    const a = deferred();
    const b = deferred();
    const runA = runtime.withInvocation(A, () => module.run(() => a.promise));
    const runB = runtime.withInvocation(B, () => module.run(() => b.promise));
    b.release();
    const expected = (user: string) => ({
      before: user,
      after: user,
      inherited: true,
      kind: "repo",
      made: "module",
      label: `r:${user}`,
      baseUser: user,
      baseCtor: user,
      owner: user,
      ctorUser: user,
      emitted: user,
      getter: user,
      assigned: `set:${user}`,
      field: user,
      fieldName: "who",
    });
    expect(await runB).toEqual(expected("B"));
    a.release();
    expect(await runA).toEqual(expected("A"));
    // A member of a class declared inside a function runs in its caller's request; called with no
    // request, it has none, rather than the request that declared the class.
    const { local, expr } = runtime.withInvocation(A, () => module.make());
    expect(runtime.withInvocation(B, () => local.local())).toBe("B");
    expect(runtime.withInvocation(B, () => local.own())).toBe("B");
    expect(() => local.local()).toThrow(
      expect.objectContaining({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" }),
    );
    expect(() => local.own()).toThrow(
      expect.objectContaining({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" }),
    );
    // A method of a class expression keeps its request across its own `await`.
    const waited = deferred();
    const loading = runtime.withInvocation(B, () => expr.load(() => waited.promise));
    waited.release();
    expect(await loading).toBe("B");
  });

  it("runs the server emitter's ES2020 class shape with the calling request", async () => {
    // The emitter targets ES2020 with define-semantics fields, so a field arrives as
    // `Object.defineProperty` in the constructor. Member bodies reach the request through a server
    // function: a class body cannot import a capability (KST_SERVER_FUNCTION_INVALID).
    const source = await browserPublished(`"use server";
      import { currentUser } from "karst/auth";
      export async function who() { return currentUser(); }
      class Base { baseUser = who(); }
      export class Repo extends Base {
        static kind = "repo";
        owner = who();
        label?: string;
        tag: string;
        later = () => who();
        constructor(tag: string) {
          super();
          this.tag = tag;
        }
        get user() { return who(); }
        async load(wait: () => Promise<void>) {
          const before = await who();
          await wait();
          const after = await who();
          return { before, after };
        }
      }
      export async function run(wait: () => Promise<void>) {
        const repo = new Repo("t");
        const loaded = await repo.load(wait);
        const baseUser = await repo.baseUser;
        const owner = await repo.owner;
        const field = await repo.later();
        const getter = await repo.user;
        const labelOwn = Object.keys(repo).includes("label");
        return { ...loaded, kind: Repo.kind, baseUser, owner, labelOwn, field, getter, tag: repo.tag };
      }
    `);
    expect(source).toContain('Object.defineProperty(this, "owner"');
    const module = await loadedModule<{
      run(wait: () => Promise<void>): Promise<Record<string, unknown>>;
    }>(source, true);
    const runtime = await loadedRuntime();
    const A = { user: "A", active: true };
    const B = { user: "B", active: true };
    const a = deferred();
    const b = deferred();
    const runA = runtime.withInvocation(A, () => module.run(() => a.promise));
    const runB = runtime.withInvocation(B, () => module.run(() => b.promise));
    b.release();
    a.release();
    const expected = (user: string) => ({
      before: user,
      after: user,
      kind: "repo",
      baseUser: user,
      owner: user,
      labelOwn: true,
      field: user,
      getter: user,
      tag: "t",
    });
    expect(await runA).toEqual(expected("A"));
    expect(await runB).toEqual(expected("B"));
  });

  it("refuses a static initializer's request read at module load, which has no request", async () => {
    // Publication refuses it (KST_CAPABILITY_READ_AT_MODULE_LOAD); the browser rewrite of raw JavaScript refuses at load.
    await expect(
      browserPublished(`"use server";
        import { currentUser } from "karst/auth";
        export async function who() { return currentUser(); }
        export class Repo { static owner = who(); }
        export async function run() { return Repo.owner; }`),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_READ_AT_MODULE_LOAD" });
    await expect(
      loadedModule(`import { currentUser } from "../__karst/capabilities/auth.js";
        export class Repo { static owner = currentUser(); }`),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
  });

  it("publishes a class whose instance fields reach a capability through a server function", async () => {
    // Instance field initializers run at construction; `new` at module load runs them, the base
    // class's included.
    const module = (body: string) => `"use server";
      import { currentUser } from "karst/auth";
      export async function who() { return currentUser(); }
      class Base { baseUser = who(); }
      export class Repo extends Base {}
      ${body}`;
    await expect(
      browserPublished(module("export async function run() { return new Repo().baseUser; }")),
    ).resolves.toContain("class Repo extends Base");
    for (const atLoad of ["export const made = new Base();", "export const made = new Repo();"]) {
      await expect(browserPublished(module(atLoad))).rejects.toMatchObject({
        code: "KST_CAPABILITY_READ_AT_MODULE_LOAD",
      });
    }
  });

  it("keeps the request and the value of an object with computed keys, spread and fromEntries", async () => {
    const module = await loadedModule<{
      literal(key: unknown): Promise<unknown>;
      sort(key: string, direction: string): unknown;
      named(key: string): string;
      keyOnce(): { value: unknown; reads: number };
      written(key: string): unknown;
      data(): unknown;
      symbol(): number;
    }>(`
      import { currentUser } from "../__karst/capabilities/auth.js";
      export async function literal(key) {
        await Promise.resolve();
        return { [key]: currentUser(), ...{ also: currentUser() }, listed: Object.fromEntries([[key, currentUser()]]) };
      }
      export function sort(key, direction) { return { sort: [{ [key]: direction }] }; }
      export function named(key) { return { [key]: () => 1 }[key].name; }
      export function keyOnce() {
        let reads = 0;
        const key = { toString: () => { reads += 1; return reads === 1 ? "first" : "then"; } };
        return { value: { [key]: () => 1 }.first !== undefined, reads };
      }
      export function written(key) {
        const out = {};
        out[key] = currentUser();
        const read = () => currentUser();
        out[key + "2"] = read;
        return [out[key], out[key + "2"] === read];
      }
      export function data() {
        const key = "then";
        const out = {};
        out[key] = "written";
        const spelled = { then: "asc", ["then"]: { contains: "a" } };
        const assigned = {};
        assigned.then = null;
        return [{ [key]: "asc" }, { ...{ [key]: 1 } }, Object.fromEntries([[key, null]]), out, spelled, assigned];
      }
      export function symbol() { return { [Symbol.toPrimitive]: () => 7 } * 1; }
    `);
    const runtime = await loadedRuntime();
    const { A, B } = await eachRequest(runtime, () => module.literal("owner"));
    expect(A).toEqual({ owner: "A", also: "A", listed: { owner: "A" } });
    expect(B).toEqual({ owner: "B", also: "B", listed: { owner: "B" } });
    expect(module.sort("title", "asc")).toEqual({ sort: [{ title: "asc" }] });
    expect(module.named("load")).toBe("load");
    // The key is converted once, by the engine; a key that changes its answer cannot pass the check.
    expect(module.keyOnce()).toEqual({ value: true, reads: 1 });
    expect(runtime.withInvocation(USER_A, () => module.written("k"))).toEqual(["A", true]);
    // A data field called `then` is not a thenable: only a callable `then` refuses.
    expect(module.data()).toEqual([
      { then: "asc" },
      { then: 1 },
      { then: null },
      { then: "written" },
      { then: { contains: "a" } },
      { then: null },
    ]);
    expect(module.symbol()).toBe(7);
  });

  it("refuses at run time, inside the request, what becomes a thenable only at run time", async () => {
    const shapes: Readonly<Record<string, string>> = {
      literal: "return { [key]: resolver };",
      awaited: "await Promise.resolve(); return { [key]: resolver };",
      nested: "return { a: { [key]: resolver } };",
      stringified: "return { [{ toString: () => key }]: resolver };",
      changing: 'let n = 0; return { [{ toString: () => (n++ === 0 ? key : "safe") }]: resolver };',
      template: "return { [`${key}`]: resolver };",
      spread: "return { ...{ [key]: resolver } };",
      inherited: "return { __proto__: { [key]: resolver } };",
      inheritedQuoted: 'return { "__proto__": { [key]: resolver } };',
      entries: "return Object.fromEntries([[key, resolver]]);",
      entriesElement: 'return Object["fromEntries"]([[key, resolver]]);',
      entriesReceiver: "return (Object).fromEntries([[key, resolver]]);",
      entriesCallee: "return (Object.fromEntries)([[key, resolver]]);",
      write: "const out = {}; out[key] = resolver; return out;",
      parenthesizedWrite: "const out = {}; (out[key]) = resolver; return out;",
      parenthesizedKey: 'const out = {}; out[("then")] = resolver; return out;',
      templateKey: "const out = {}; out[`then`] = resolver; return out;",
      moduleLevel: "return leaked();",
    };
    const module = await loadedModule<Record<string, (key: string) => unknown>>(`
      const resolver = (resolve) => resolve("escaped");
      const leaked = () => { const key = "then"; return { [key]: resolver }; };
      ${Object.entries(shapes)
        .map(([name, body]) => `export async function ${name}(key) { ${body} }`)
        .join("\n")}
    `);
    const runtime = (await loadedRuntime()) as Awaited<ReturnType<typeof loadedRuntime>> & {
      left: [unknown, Error][];
    };
    for (const name of Object.keys(shapes)) {
      runtime.left.length = 0;
      // A silent thenable would resolve the call with "escaped" instead.
      const refused = await Promise.resolve(
        runtime.withInvocation(USER_A, () => module[name]!("then")),
      ).then(
        (value) => ({ resolved: value }),
        (error: Error & { code?: string; fault?: string }) => error,
      );
      expect(refused, name).toMatchObject({
        code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
        fault: "user",
      });
      expect((refused as Error).message, name).toContain('"app/main.js"');
      expect(
        runtime.left.map(([token]) => token),
        name,
      ).toContain(USER_A);
    }
    // The checks hold for a module-level object too, which has no request at all.
    await expect(
      loadedModule(`const key = "then"; export const made = { [key]: () => 1 };`),
    ).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED" });
    // A key that is not `then` is the same code, and resolves.
    await expect(runtime.withInvocation(USER_A, () => module.literal!("other"))).resolves.toEqual({
      other: expect.any(Function),
    });
  });

  it("runs destructuring bindings in the request of their function, across awaits", async () => {
    const module = await loadedModule<{
      binding(value: object, wait: () => Promise<void>): Promise<unknown>;
      awaited(value: object, wait: () => Promise<void>): Promise<unknown>;
      assigned(value: object): Promise<unknown>;
      caught(value: object): Promise<unknown>;
      rest(): unknown;
      closures(): unknown;
      names(): unknown;
    }>(`
      import { currentUser } from "../__karst/capabilities/auth.js";
      const key = () => "own";
      export async function binding(value, wait) {
        const { own, missing = currentUser(), [key()]: computed, ...others } = value;
        const [first, second] = value;
        await wait();
        const { own: after, nested: { deep } = { deep: currentUser() } } = value;
        return { own, missing, computed, others: Object.keys(others), first, second, after, deep };
      }
      export async function awaited(value, wait) {
        const before = await wait();
        const { own } = await Promise.resolve(value);
        const [first] = await value.list();
        return { before, own, first, last: currentUser() };
      }
      export async function assigned(value) {
        let own, first;
        ({ own } = value);
        [first] = value;
        await Promise.resolve();
        return { own, first };
      }
      export async function caught(value) {
        try { throw value; }
        catch ({ own, late = currentUser() }) {
          await Promise.resolve();
          return { own, late, after: currentUser() };
        }
      }
      export function rest() {
        const [a, , b = 5, ...others] = [1, 2, undefined, 4, 5];
        const { c, ...tail } = { c: 1, d: 2 };
        return { a, b, others, c, tail };
      }
      export function closures() {
        let { n } = { n: 1 };
        const read = () => n;
        n = 2;
        const a = 1, { b } = { b: a + 1 }, c = b + 1;
        return { read: read(), a, b, c };
      }
      export function names() {
        const { cb = () => 1 } = {};
        return cb.name;
      }
    `);
    const runtime = (await loadedRuntime()) as Awaited<ReturnType<typeof loadedRuntime>> & {
      captureInvocation(): { user: string };
    };
    const raw = await import(
      new URL("../__karst/runtime.js", pathToFileURL(join(temporary[0]!, "app", "main.js"))).href
    );
    const current = () => (raw.captureInvocation() as { user: string } | undefined)?.user ?? "NONE";
    const value = () =>
      Object.assign(reads(current), {
        list: () => Promise.resolve([current()]),
      });
    const bound = await eachRequest(runtime, (wait) => module.binding(value(), wait));
    const expected = (user: string) => ({
      own: user,
      missing: user,
      computed: user,
      others: ["list"],
      first: user,
      second: user,
      after: user,
      deep: user,
    });
    expect(bound).toEqual({ A: expected("A"), B: expected("B") });
    const awaited = await eachRequest(runtime, (wait) => module.awaited(value(), wait));
    expect(awaited.A).toEqual({ before: undefined, own: "A", first: "A", last: "A" });
    expect(awaited.B).toEqual({ before: undefined, own: "B", first: "B", last: "B" });
    const assigned = await eachRequest(runtime, () => module.assigned(value()));
    expect(assigned).toEqual({ A: { own: "A", first: "A" }, B: { own: "B", first: "B" } });
    const caught = await eachRequest(runtime, () => module.caught(value()));
    expect(caught.A).toEqual({ own: "A", late: "A", after: "A" });
    expect(caught.B).toEqual({ own: "B", late: "B", after: "B" });
    expect(module.rest()).toEqual({
      a: 1,
      b: 5,
      others: [4, 5],
      c: 1,
      tail: { d: 2 },
    });
    // A closure and a later write see the one binding.
    expect(module.closures()).toEqual({ read: 2, a: 1, b: 2, c: 3 });
    expect(module.names()).toBe("cb");
  });

  it("stores nothing when it refuses a computed write, on an object a later request reads", async () => {
    const module = await loadedModule<{
      poison(key: string): void;
      read(): Promise<unknown>;
      poisonBase(key: string): void;
      child(): Promise<unknown>;
      poisonGlobal(key: string): void;
      write(target: unknown, key: unknown, value: unknown): unknown;
    }>(`
      const resolver = (resolve) => resolve("escaped");
      const shared = {};
      const base = {};
      export function poison(key) { shared[key] = resolver; }
      export async function read() { return shared; }
      export function poisonBase(key) { base[key] = resolver; }
      export async function child() { return { __proto__: base }; }
      export function poisonGlobal(key) { Object.prototype[key] = resolver; }
      export function write(target, key, value) { return target[key] = value; }
    `);
    const refused = expect.objectContaining({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      fault: "user",
    });
    expect(() => module.poison("then")).toThrowError(refused);
    // Stored, the object would be a thenable and this would resolve to "escaped".
    await expect(module.read()).resolves.toEqual({});
    expect(() => module.poisonBase("then")).toThrowError(refused);
    await expect(module.child()).resolves.toEqual({});
    let thrown: unknown;
    try {
      module.poisonGlobal("then");
    } catch (error) {
      thrown = error;
    }
    const leaked = Object.getOwnPropertyDescriptor(Object.prototype, "then");
    // Restored before any assertion can suspend: every object here would become a thenable.
    delete (Object.prototype as { then?: unknown }).then;
    expect(thrown).toEqual(refused);
    expect(leaked).toBeUndefined();

    // The same writes under another key store as usual, and a callable `then` refuses however the
    // key is spelled at run time.
    module.poison("other");
    const stored = (await module.read()) as { other?: unknown };
    expect(stored.other).toEqual(expect.any(Function));
    const target: Record<PropertyKey, unknown> = {};
    const fn = () => 1;
    let conversions = 0;
    const key = {
      toString: () => {
        conversions += 1;
        return conversions === 1 ? "first" : "then";
      },
    };
    // The key converts once, so a key that changes its answer cannot pass the check and then store.
    expect(module.write(target, key, fn)).toBe(fn);
    expect(conversions).toBe(1);
    expect(target).toEqual({ first: fn });
    const symbol = Symbol("s");
    module.write(target, symbol, fn);
    expect(target[symbol]).toBe(fn);
    const numbered: unknown[] = [];
    module.write(numbered, 1, fn);
    expect(numbered[1]).toBe(fn);
    expect(() =>
      module.write({}, { toString: () => "then", valueOf: () => "other" }, function named() {}),
    ).toThrowError(refused);
    // A setter receives the write with the target as `this`.
    const seen: unknown[] = [];
    const withSetter = {
      set member(value: unknown) {
        seen.push(this, value);
      },
    };
    module.write(withSetter, "member", fn);
    expect(seen).toEqual([withSetter, fn]);
    // Data under the key `then` stores, and a frozen target throws as a strict write does.
    const data: Record<string, unknown> = {};
    expect(module.write(data, "then", "text")).toBe("text");
    expect(data).toEqual({ then: "text" });
    expect(() => module.write(Object.freeze({}), "a", fn)).toThrow(TypeError);
    // A function write converts the key before the null target's TypeError; data keeps native order.
    let touched = 0;
    const counted = {
      toString: () => {
        touched += 1;
        return "a";
      },
    };
    expect(() => module.write(null, counted, fn)).toThrow(TypeError);
    expect(touched).toBe(1);
    expect(() => module.write(null, counted, "data")).toThrow(TypeError);
    expect(touched).toBe(1);
  });

  // Patterns and parameters run natively, so each keeps what plain JavaScript does, compared by
  // running both.
  const BINDING_CASES: readonly (string | readonly [source: string, args?: readonly unknown[]])[] =
    [
      // A const stays a const, in every declarator of its statement.
      "export function run() { const { a } = { a: 1 }; a = 2; return a; }",
      "export function run() { const [a] = [1]; a = 2; return a; }",
      "export function run() { const k = 1, { a } = { a: 1 }; k = 7; return [k, a]; }",
      "export function run() { const { a, b = (a = 2) } = { a: 1 }; return [a, b]; }",
      "export function run() { const { a } = { a: 1 }; call(() => { a = 2; }); return a; }",
      // Temporal dead zones hold where they can be observed.
      "export function run() { const { a = call(() => b), b = 1 } = {}; return [a, b]; }",
      "export function run() { const { a } = { a: call(() => a) }; return a; }",
      "export function run() { const f = () => a; const { a } = { a: f() }; return a; }",
      "export function run() { const f = () => a; f(); const { a } = { a: 1 }; return a; }",
      "export function run() { const { a = b, b } = {}; return [a, b]; }",
      "export function run() { const { a = a } = {}; return a; }",
      "export function run() { const { a } = { a: 1 }, b = a; return [a, b]; }",
      "export function run() { const b = a, { a } = { a: 1 }; return [a, b]; }",
      "export function run() { let { a } = { a: call(() => a) }; return a; }",
      "export function run() { const f = () => a; let { a } = { a: f() }; return a; }",
      "export function run() { let { a = b, b } = {}; return [a, b]; }",
      "export function run() { let { a, b = (a = 5) } = { a: 1 }; a += 1; return [a, b]; }",
      ["export function run() { let { a } = { a: 1 }; const r = () => a; a = 2; return r(); }"],
      "export function run() { let r = () => a, { a } = { a: 1 }; a = 2; return r(); }",
      // A closure in a let-like pattern sees the one binding.
      "export function run() { let { a = call(() => b), b = 1 } = {}; return [a, b]; }",
      "export function run() { let { n, r = () => n } = { n: 1 }; n = 2; return r(); }",
      [
        "export function run() { let { n, r = class { m() { return n; } } } = { n: 1 }; return r; }",
      ],
      // A const's closure sees the same value, so it stays.
      "export function run() { const { n, r = () => n } = { n: 1 }; return r(); }",
      "export function run() { const { r = () => n, n = 1 } = {}; return r(); }",
      // Catch parameters are mutable.
      ["export function run() { try { throw {}; } catch ({ a = b, b = 1 }) { return [a, b]; } }"],
      ["export function run() { try { throw { a: 1 }; } catch ({ a }) { a = 2; return a; } }"],
      [
        "export function run() { try { throw {}; } catch ({ a = call(() => b), b = 1 }) { return [a, b]; } }",
      ],
      // Parameters: a later parameter is in its dead zone, and earlier ones are the real bindings.
      "export function run(a = call(() => b), b = 1) { return [a, b]; }",
      "export function run(a = b, b = 1) { return [a, b]; }",
      "export function run(a = a) { return a; }",
      "export function run(a = () => b, b = 1) { b = 2; return a(); }",
      ["export function run({ x }, g = () => x) { x = 5; return g(); }", [{ x: 1 }]],
      "export function run(a = 1, b = a + 1, { c = b + 1 } = {}) { return [a, b, c]; }",
      ["export function run(a, b = a) { a = 2; return [a, b]; }", [1]],
      ["export function run({ a }) { a = 2; return a; }", [{ a: 1 }]],
      ["export function run(...[a, b = a]) { a = 2; return [a, b]; }", [1]],
      "export function run(a = 1) { { const a = 2; } return a; }",
      "export function run(a = call(() => a)) { return a; }",
      ["export function run({ x, g = () => x }) { x = 5; return g(); }", [{ x: 1 }]],
      // A plain later parameter is in its dead zone.
      "export function run(a = b, b) { return [a, b]; }",
      "export function run(a = call(() => b), b) { return [a, b]; }",
      ["export function run({ a = b }, b) { return [a, b]; }", [{}]],
      // A var pattern assigns into a binding that other code may read while it runs.
      "export function run() { var { a } = { a: 1 }; return a; }",
      ["export function run() { const r = () => a; var { a = 1, c = r() } = {}; return [a, c]; }"],
      // A function outside a pattern reads a binding the pattern already set.
      "export function run() { const f = () => a; const { a = 1, c = f() } = {}; return [a, c]; }",
      'export function run() { const f = () => { try { return a; } catch { return "fallback"; } }; const { a = 1, c = f() } = {}; return [a, c]; }',
      // Parameter defaults and patterns keep their own scope next to the body's names.
      "export function run(a = g()) { function g() {} return a; }",
      ["export function run({ a = x }) { var x = 1; return a; }", [{}]],
      ["export function run({ a }) { function a() {} return a; }", [{ a: 1 }]],
      ["export function run(a, g = () => a) { var a = 2; return g(); }", [1]],
    ];

  for (const row of BINDING_CASES) {
    const [body, args = []] = typeof row === "string" ? [row] : row;
    it(`keeps binding semantics: ${body}`, async () => {
      const source = `const call = (g) => g();\n${body}`;
      const outcome = async (published: boolean) => {
        const module = await loadedModule<{ run(...given: readonly unknown[]): unknown }>(
          source,
          published,
        );
        try {
          const value = module.run(...args);
          // Each module makes its own function, so compare a function by its name and kind.
          return { value: typeof value === "function" ? `function ${value.name}` : value };
        } catch (error) {
          return { threw: (error as Error).name };
        }
      };
      expect(await outcome(false)).toEqual(await outcome(true));
    });
  }

  it("keeps a module's exports when one destructures at module level", async () => {
    const source = `
      export const { a, b = a + 1 } = { a: 1 };
      export let [c] = [3];
      export function bump() { c += 1; return c; }
    `;
    const module = await loadedModule<Record<string, unknown> & { bump(): number }>(source);
    expect(Object.keys(module).sort()).toEqual(["a", "b", "bump", "c"]);
    expect(module.bump()).toBe(4);
    expect(module.c).toBe(4);
  });

  it("publishes any other package's imports unchecked, as Node runs them", () => {
    for (const source of [
      "import { ai } from 'js-chess-engine'; export async function run(fen) { const res = ai(fen, { level: 2 }); return Object.entries(res.move)[0]; }",
      "import { EventEmitter } from 'node:events'; export function run() { return new EventEmitter(); }",
      "import debounce from 'debounce'; export function run(f) { return debounce(() => f(), 10); }",
      "import * as pkg from 'pkg'; const { load } = pkg; export async function run() { return await load(); }",
    ])
      expect(() => browserInvocationContextModule(source, "app/main.js"), source).not.toThrow();
  });

  it("publishes a default that only calls a package function", () => {
    expect(() =>
      browserInvocationContextModule(
        `import { asc } from "drizzle-orm";
        export function run({ order = asc("id") } = {}, limit = Math.min(1, 2)) { return [order, limit]; }`,
        "app/main.js",
      ),
    ).not.toThrow();
  });

  it("runs destructured and defaulted parameters in the request, keeping length and scope", async () => {
    const module = await loadedModule<{
      plain(value: object, wait: () => Promise<void>): Promise<unknown>;
      arrow(value: object): unknown;
      restPattern(...args: unknown[]): unknown;
      defaulted(a?: unknown): unknown;
      makes(): { read(value: object): unknown; set v(value: object); got: unknown };
      Built: new (value: object) => { own: unknown; tagged: unknown };
      lengths: Record<string, number>;
      laterSees(value: object): unknown;
      counted(a?: unknown, b?: unknown): number;
      nullDefault(a?: unknown): unknown;
      shadow(): unknown;
      mapped(rows: object[]): unknown;
      named(): unknown;
      rejects(value: object): Promise<unknown>;
    }>(`
      import { currentUser } from "../__karst/capabilities/auth.js";
      export async function plain({ own, later = currentUser() }, wait) {
        await wait();
        return { own, later, after: currentUser() };
      }
      export const arrow = ({ own }) => own + ":" + currentUser();
      export function restPattern(first, ...[second, third = currentUser()]) {
        return [first, second, third];
      }
      export function defaulted(a = currentUser()) { return a; }
      export function makes() {
        return new (class {
          read({ own }) { return own; }
          set v({ own }) { this.got = own; }
        })();
      }
      export class Built {
        constructor({ own }, tagged = currentUser()) { this.own = own; this.tagged = tagged; }
      }
      function len0({ a }, b = 1, c) {}
      const len1 = (a, { b }, ...c) => {};
      const len2 = (a = 1, b) => {};
      function len3(a, b) {}
      export const lengths = { len0: len0.length, len1: len1.length, len2: len2.length, len3: len3.length };
      export function laterSees({ own }, copy = own + "!", other = copy) { return [own, copy, other]; }
      export function counted(a = 1, b = 2) { return arguments.length; }
      export function nullDefault(a = "fallback") { return a; }
      const outer = "module";
      export function shadow({ a } = {}, b = outer) { { const outer = "inner"; return [a, b, outer]; } }
      export function mapped(rows) { return rows.map(({ own }, index = 0) => own + index); }
      export function named(cb = () => 1, { other = () => 2 } = {}) { return [cb.name, other.name]; }
      export async function rejects({ boom }) { return boom; }
    `);
    const runtime = await loadedRuntime();
    const raw = await import(
      new URL("../__karst/runtime.js", pathToFileURL(join(temporary[0]!, "app", "main.js"))).href
    );
    const current = () => (raw.captureInvocation() as { user: string } | undefined)?.user ?? "NONE";
    const value = () => reads(current);
    const plain = await eachRequest(runtime, (wait) => module.plain(value(), wait));
    expect(plain).toEqual({
      A: { own: "A", later: "A", after: "A" },
      B: { own: "B", later: "B", after: "B" },
    });
    const inA = <T>(run: () => T) => runtime.withInvocation(USER_A, run);
    expect(inA(() => module.arrow(value()))).toBe("A:A");
    expect(inA(() => module.restPattern(1, 2))).toEqual([1, 2, "A"]);
    expect(inA(() => module.defaulted())).toBe("A");
    expect(inA(() => module.defaulted("given"))).toBe("given");
    const made = inA(() => module.makes());
    expect(inA(() => made.read(value()))).toBe("A");
    inA(() => {
      made.v = value();
    });
    expect(made.got).toBe("A");
    expect(inA(() => new module.Built(value()))).toMatchObject({ own: "A", tagged: "A" });
    expect(module.lengths).toEqual({ len0: 1, len1: 2, len2: 0, len3: 2 });
    expect(inA(() => module.laterSees(value()))).toEqual(["A", "A!", "A!"]);
    expect(module.counted()).toBe(0);
    expect(module.counted(1, 2)).toBe(2);
    // A default applies to `undefined` only, as a parameter default does.
    expect(module.nullDefault(null)).toBe(null);
    expect(module.nullDefault(undefined)).toBe("fallback");
    // A nested block's own name stays out of the parameter's scope.
    expect(module.shadow()).toEqual([undefined, "module", "inner"]);
    expect(inA(() => module.mapped([value(), value()]))).toEqual(["A0", "A1"]);
    expect(module.named()).toEqual(["cb", "other"]);
    // A getter's throw while binding rejects, as a throwing async parameter binding does.
    await expect(
      inA(() =>
        module.rejects({
          get boom() {
            throw new Error("bound");
          },
        }),
      ),
    ).rejects.toThrow("bound");
  });

  it("publishes a hand-written server sort, and names the source module in a refusal", async () => {
    const source = await browserPublished(`"use server";
      import { currentUser } from "karst/auth";
      export async function list(k: string, wait: () => Promise<void>) {
        const { id } = currentUser() ?? { id: "none" };
        await wait();
        return { sort: [{ [k]: "asc" }], id };
      }
    `);
    expect(source).toContain("__karstRefuseThenable");
    const refusal = browserPublished(`"use server";
      export class Handler { then() {} }
      export async function list() { return new Handler(); }
    `);
    await expect(refusal).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      repair: { params: { module: "app/main.tsx", reason: "opaque-thenable-boundary" } },
    });
    const message = await refusal.catch((error: Error) => error.message);
    expect(message).toContain('"app/main.tsx"');
    expect(message).not.toContain("main.js");
  });

  it("describes the pattern it refuses", () => {
    const words = (source: string) => {
      try {
        browserInvocationContextModule(source, "app/main.js", "app/main.tsx");
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error(`admitted: ${source}`);
    };
    const cases: readonly (readonly [source: string, describes: RegExp])[] = [
      ["export class C { [k]() {} }", /class member with a computed key/u],
      ["export class C { then() {} }", /class member named `then`/u],
      ["export const o = { then: f };", /object literal with a `then` member/u],
      ["export function f(o, g) { o.then = g; }", /assigning a `then` member/u],
      ["export function f(o, k) { o[k] ??= 1; }", /computed key/u],
      ["Object.defineProperty(o, k, {});", /Object\.defineProperty/u],
      ["Reflect.set(o, k, 1);", /Reflect\.set/u],
      ["export function* g() {}", /generator/u],
    ];
    for (const [source, describes] of cases) {
      const message = words(source);
      expect(message, source).toMatch(describes);
      expect(message, source).toContain('"app/main.tsx"');
      expect(message, source).not.toContain("app/main.js");
      expect(message, source).not.toContain("authored thenable");
    }
  });

  it("emits no run-time check for a module whose objects have only fixed keys", () => {
    expect(
      browserInvocationContextModule(
        "export function run(k) { const { a } = k; return { a, b: [a], 'c': 1 }; }",
        "app/main.js",
      ),
    ).not.toContain("__karstRefuseThenable");
  });

  it("imports the capture in every module but calls it only in a function", () => {
    const source = browserInvocationContextModule("export const a = 1;", "app/main.js");
    expect(source).toContain("__karstCaptureInvocation");
    expect(source).not.toContain("__karstCaptureInvocation()");
    expect(
      browserInvocationContextModule("export function run() { return 1; }", "app/main.js"),
    ).toContain("__karstCaptureInvocation()");
  });

  it("refuses source forms whose callback or request provenance is unproved", () => {
    const cases = [
      [
        "import { asc } from 'drizzle-orm'; export function run(f) { return asc(() => f()); }",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; function callback() { return 1; } export function run() { return query(callback, 'x'); }",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; function callback() { return 1; } const payload = { callback }; export function run() { return query(payload, 'x'); }",
        "opaque-callback-boundary",
      ],
      ["export class Handler { then(resolve) { resolve(1); } }", "opaque-thenable-boundary"],
      [
        "export class Handler { static then = (resolve) => resolve(1); }",
        "opaque-thenable-boundary",
      ],
      [
        "const key = 'then'; export class Handler { [key]() { return 1; } }",
        "opaque-thenable-boundary",
      ],
      [
        "export function run(value) { Object.defineProperty(value, 'then', { value: (resolve) => resolve(1) }); return value; }",
        "opaque-thenable-boundary",
      ],
      // A generator resumes in whichever request calls next().
      ["export class Handler { *items() { yield 1; } }", "unsupported-function-form"],
      [
        "export async function* run(items) { for await (const x of items) yield x; }",
        "unsupported-function-form",
      ],
      ["export function run() { function* g() {} return g; }", "unsupported-function-form"],
      // Disposal at scope exit is a suspension the rewrite does not place.
      ["export function run(r) { using held = r; return 1; }", "unsupported-function-form"],
      [
        "import { createRoot } from '@solidjs/web'; class R extends createRoot {} export function run() { return new R(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "class T extends setTimeout {} export function run(later) { return new T(later, 0); }",
        "opaque-callback-boundary",
      ],
      [
        "import { QueryPromise } from 'drizzle-orm'; class Q extends QueryPromise {} export async function run() { return await new Q(); }",
        "opaque-callback-boundary",
      ],
      [
        "import * as web from '@solidjs/web'; const Root = web.createRoot; export function run() { const R = class extends Root {}; return new R(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "import { sql } from 'drizzle-orm'; class Repo { load() { return 1; } } export function run() { return sql(new Repo()); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } export function run() { queueMicrotask(helper); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } const enqueue = queueMicrotask; export function run() { enqueue(helper); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } let enqueue = queueMicrotask; enqueue(helper); enqueue = (cb) => cb();",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } const callbacks = { enqueue: queueMicrotask }; export function run() { callbacks.enqueue(helper); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } const enqueue = queueMicrotask.bind(globalThis); export function run() { enqueue(helper); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } export function run(fn) { fn(queueMicrotask); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } export function run() { globalThis['queueMicrotask'](helper); }",
        "opaque-callback-boundary",
      ],
      ["export function run(callback) { queueMicrotask(callback); }", "opaque-callback-boundary"],
      [
        "function helper() { return 1; } const payload = { helper }; export function run(p) { return p.then(payload); }",
        "opaque-callback-boundary",
      ],
      [
        "function helper() { return 1; } export function run(p) { return p['then'](helper); }",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; const call = query; function helper() { return 1; } export function run() { return call(helper, 'x'); }",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; export function run(callback) { return query(callback, 'x'); }",
        "opaque-callback-boundary",
      ],
      [
        "import { currentUser } from '../__karst/capabilities/auth.js'; function then(resolve) { resolve(currentUser()); } export async function run() { return { then }; }",
        "opaque-thenable-boundary",
      ],
      // Keys the source spells, in every spelling.
      ["export function run(f) { return { ['then']: f }; }", "opaque-thenable-boundary"],
      ["export function run(f) { return { [`then`]: f }; }", "opaque-thenable-boundary"],
      ["export function run(f) { return { 'then': f }; }", "opaque-thenable-boundary"],
      ["export function run(o, f) { o['then'] = f; }", "opaque-thenable-boundary"],
      ["export function run(o, f) { (o.then) = f; }", "opaque-thenable-boundary"],
      ["export function run(o, f) { o.then ??= f; }", "opaque-thenable-boundary"],
      // A computed write the rewrite cannot route through its run-time check.
      ["export function run(o, k, f) { o[k] ??= f; }", "opaque-thenable-boundary"],
      ["export function run(o, k, f) { o[k] ||= f; }", "opaque-thenable-boundary"],
      ["export function run(o, k, f) { o[k] &&= f; }", "opaque-thenable-boundary"],
      [
        "class A { m(k, f) { super[k] = f; } } export function run() { return new A(); }",
        "opaque-thenable-boundary",
      ],
      ["export function run(o, k, x) { ({ a: o[k] } = x); }", "opaque-thenable-boundary"],
      ["export function run(o, k, x) { [o[k]] = x; }", "opaque-thenable-boundary"],
      ["export function run(o, k, x) { [o[k] = 1] = x; }", "opaque-thenable-boundary"],
      ["export function run(o, x) { [o.then] = x; }", "opaque-callback-boundary"],
      ["export function run(o, x) { ({ a: o.then } = x); }", "opaque-callback-boundary"],
      ["export function run(o, x) { ({ a: o.then = 1 } = x); }", "opaque-callback-boundary"],
      // Destructuring must not hide what the callback checks read.
      ["export function run(p) { const { then } = p; return then; }", "opaque-callback-boundary"],
      ["export function run(p) { const { catch: c } = p; return c; }", "opaque-callback-boundary"],
      ["export function run({ then }) { return then; }", "opaque-callback-boundary"],
      [
        "export function run(p) { let t; ({ then: t } = p); return t; }",
        "opaque-callback-boundary",
      ],
      [
        "export function run() { const { setTimeout: later } = globalThis; return later; }",
        "opaque-callback-boundary",
      ],
      [
        "import * as web from '@solidjs/web'; export function run() { const { getRequestEvent: e } = web; return e; }",
        "opaque-callback-boundary",
      ],
      // A default hides a boundary as well as a source does.
      [
        "import { createRoot } from '@solidjs/web'; export function run(c = createRoot) { return c(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "import { createRoot } from '@solidjs/web'; export function run({ c = createRoot }) { return c(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "import { createRoot } from '@solidjs/web'; export function run() { const { c = createRoot } = {}; return c(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "import { createRoot } from '@solidjs/web'; const { c = createRoot } = {}; export function run() { return c(() => 1); }",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; export function run() { const { q = query } = {}; return q(() => 1, 'x'); }",
        "opaque-callback-boundary",
      ],
      [
        "function late() {} export function run() { const { st = setTimeout } = {}; st(late); }",
        "opaque-callback-boundary",
      ],
      [
        "function late() {} export function run(st = setTimeout) { st(late); }",
        "opaque-callback-boundary",
      ],
      [
        "function late() {} export function run(p) { const { t = p.then } = {}; t.call(p, late); }",
        "opaque-callback-boundary",
      ],
      [
        "import * as web from '@solidjs/web'; export function run(c) { const { a } = c ? web : {}; return a; }",
        "opaque-callback-boundary",
      ],
      ["export function* run({ a }) { yield a; }", "unsupported-function-form"],
      [
        "import { currentUser } from '../__karst/capabilities/auth.js'; import { query } from '@solidjs/router'; const payload = { cb: currentUser }; export function run() { return query(payload, 'x'); }",
        "opaque-callback-boundary",
      ],
      ["export function run(p, name) { return p[name](); }", "opaque-callback-boundary"],
      // Only the publisher's imported transport factory may receive the Router query import.
      [
        "import { query } from '@solidjs/router'; function wrap(q, s, n) { return q(s, n); } export const orders = wrap(query, () => 1, 'orders');",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; const __karstTransportQuery$0 = (q) => q; export const orders = __karstTransportQuery$0(query, () => 1, 'orders');",
        "opaque-callback-boundary",
      ],
      [
        "import { createTransportQuery as __karstTransportQuery$0 } from '../__karst/runtime.js'; import { query } from '@solidjs/router'; export function run() { return __karstTransportQuery$0(query, () => 1, 'orders'); }",
        "opaque-callback-boundary",
      ],
      [
        "import { createTransportQuery as __karstTransportQuery$0 } from '../__karst/runtime.js'; import { query } from '@solidjs/router'; import { live } from './live.js'; export const orders = live(__karstTransportQuery$0(query, query, 'orders'));",
        "opaque-callback-boundary",
      ],
      [
        "import { query } from '@solidjs/router'; import { live } from './live.js'; function wrap(q, s, n) { return q(s, n); } export const orders = live(wrap(query, () => 1, 'orders'));",
        "opaque-callback-boundary",
      ],
      // A `catch` or `finally` call reads as a promise callback position on any receiver, so an
      // authored member with that name refuses, as a `then` member does.
      ["export const box = { catch(fn) { return fn; } };", "opaque-thenable-boundary"],
      ["export const box = { finally: (fn) => fn };", "opaque-thenable-boundary"],
      ["export class Box { catch(fn) { return fn; } }", "opaque-thenable-boundary"],
      ["export function f(o) { o.finally = (fn) => fn; }", "opaque-thenable-boundary"],
      [
        "export function f(o) { Object.defineProperty(o, 'catch', { value: () => 1 }); }",
        "opaque-thenable-boundary",
      ],
    ] as const;
    for (const [source, reason] of cases) {
      expect(() => browserInvocationContextModule(source, "app/main.js"), source).toThrowError(
        expect.objectContaining({ reason } satisfies Partial<BrowserContextSourceError>),
      );
    }
  });

  /** Forms that publish only because nothing between suspension points is rewritten. */
  const NATIVE_FORMS: readonly (readonly [source: string, call: string])[] = [
    [
      "export async function run(fn, io) { return fn(await io()); }",
      "run((x) => x + 1, async () => 1)",
    ],
    ["export async function run(p) { return (await p) + 1; }", "run(Promise.resolve(1))"],
    [
      "export async function run(x, g) { const { a = await g() } = x; return a; }",
      "run({}, async () => 5)",
    ],
    [
      "export async function run(g) { class C extends (await g()) {} return new C().m(); }",
      "run(async () => class { m() { return 3; } })",
    ],
    ["export class Handler { static { this.x = 1; } }", "module.Handler.x"],
    ["export const o = { m() { return 1; } };", "module.o.m()"],
    ["const k = 'g'; export const o = { get [k]() { return 1; } };", "module.o.g"],
    ["await Promise.resolve(); export function run() { return 1; }", "run()"],
  ];

  for (const [body, invocation] of NATIVE_FORMS) {
    it(`runs as plain JavaScript does: ${body}`, async () => {
      const results = await Promise.all(
        [false, true].map(async (native) => {
          const module = await loadedModule<Record<string, (...args: unknown[]) => unknown>>(
            body,
            native,
          );
          // oxlint-disable-next-line no-new-func
          const run = new Function("module", "run", `return ${invocation};`) as (
            module: unknown,
            run: unknown,
          ) => unknown;
          try {
            return { value: await run(module, module.run) };
          } catch (error) {
            return { threw: (error as Error).name };
          }
        }),
      );
      expect(results[0]).toEqual(results[1]);
    });
  }

  /**
   * Statement forms with suspension points, each run by two overlapping requests that read their
   * request after every resumption. Some are raw JavaScript the normal form refuses upstream.
   */
  const OVERLAPPING_FORMS: Readonly<Record<string, string>> = {
    loopsAndSwitch: `
      const seen = [];
      for (const n of [2, 1]) {
        switch (await tick(n)) {
          case 1: await tick(1); seen.push(me()); break;
          default: seen.push(me());
        }
      }
      let i = 0;
      while (i < 2) { await tick(i++); seen.push(me()); }
      return seen;`,
    labelledForAwait: `
      const seen = [];
      outer: for await (const v of [tick(1), tick(2)]) {
        for (const w of [1, 2]) { await tick(w); seen.push(me()); if (w === 2) continue outer; }
      }
      seen.push(me());
      return seen;`,
    doWhileForIn: `
      const seen = [];
      let i = 0;
      do { await tick(i); seen.push(me()); } while (++i < 3);
      for (const k in { a: 1, b: 2 }) { await tick(k.length); seen.push(me()); }
      return seen;`,
    getterAndSetter: `
      const box = { get v() { return me(); }, set v(_) { this.w = me(); } };
      await tick(1);
      box.v = 1;
      const after = await (async () => { await tick(2); return box.v; })();
      return [box.w, after, me()];`,
    catchAndFinally: `
      const seen = [];
      try { await tick(1); throw new Error("x"); } catch (e) { seen.push(me()); await tick(2); seen.push(me()); }
      finally { seen.push(me()); await tick(1); seen.push(me()); }
      try { await Promise.reject(new Error("y")); } catch ({ message = "z" }) { seen.push(me(), message); }
      return seen;`,
  };

  for (const [name, body] of Object.entries(OVERLAPPING_FORMS)) {
    it(`keeps each of two overlapping requests on its own request: ${name}`, async () => {
      const module = await loadedModule<{ run(): Promise<unknown[]> }>(`
        import { me } from "../__karst/runtime.js";
        export function tick(n) { return new Promise((resolve) => setTimeout(() => resolve(n), n)); }
        export async function run() { ${body} }`);
      const runtime = await loadedRuntime();
      const [a, b] = await Promise.all([
        runtime.withInvocation(USER_A, () => module.run()),
        runtime.withInvocation(USER_B, () => module.run()),
      ]);
      expect(a.filter((entry) => entry !== "A" && entry !== "y")).toEqual([]);
      expect(b.filter((entry) => entry !== "B" && entry !== "y")).toEqual([]);
      expect(a.length).toBeGreaterThan(1);
    });
  }

  it("runs an instance field's callbacks in the request that constructs the instance", async () => {
    // The class is defined at module load, which has no request; its field initializer runs at
    // construction, so a timer it starts belongs to the constructing request.
    const module = await loadedModule<{ make(): Promise<string> }>(`
      import { me } from "../__karst/runtime.js";
      class Box {
        done = new Promise((resolve) => { this.resolve = resolve; });
        timer = setTimeout(() => this.resolve(me()), 1);
      }
      export function make() { return new Box().done; }
    `);
    const runtime = await loadedRuntime();
    const [a, b] = await Promise.all([
      runtime.withInvocation(USER_A, () => module.make()),
      runtime.withInvocation(USER_B, () => module.make()),
    ]);
    expect([a, b]).toEqual(["A", "B"]);
  });

  // Pondr's shark-brain.ts calls js-chess-engine with plain data. Package code is not rewritten and
  // reads no capability: a callback it runs during the call is the caller's, one it runs later has
  // no request, so a capability read there refuses.
  it("runs a package's calls of authored callbacks in the calling request, or with none later", async () => {
    const module = await loadedModule<{
      data(): number;
      now(): string;
      later(): Promise<string>;
    }>(
      `
      import { twice, callNow, callLater } from "fake-pkg";
      import { currentUser } from "../__karst/capabilities/auth.js";
      export function data() { return twice(21); }
      export function now() { return callNow(() => currentUser()); }
      export async function later() {
        try { return await callLater(() => currentUser()); } catch (error) { return error.code; }
      }
    `,
      false,
      {
        "node_modules/fake-pkg/package.json": '{"type":"module","main":"index.js"}',
        "node_modules/fake-pkg/index.js": `
          export const twice = (n) => n * 2;
          export const callNow = (f) => f();
          export const callLater = (f) =>
            new Promise((resolve, reject) => setTimeout(() => { try { resolve(f()); } catch (error) { reject(error); } }, 0));
        `,
      },
    );
    const runtime = await loadedRuntime();
    expect(runtime.withInvocation(USER_A, () => module.data())).toBe(42);
    expect(runtime.withInvocation(USER_A, () => module.now())).toBe("A");
    expect(await runtime.withInvocation(USER_A, () => module.later())).toBe(
      "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
    );
  });

  it("borrows no request: a job runs a stored method with none, a default's callback in the caller's", async () => {
    // A's method, called by a job no scheduler check sees, runs with no request, not as A. A's
    // function's default schedules its callback in the request that calls it, B.
    const module = await loadedModule<{
      define(): void;
      viaJob(): Promise<string[]>;
      viaDefault(): Promise<string>;
    }>(`
      import { me } from "../__karst/runtime.js";
      let iterator;
      let byDefault;
      export function define() {
        let n = 0;
        iterator = { next() { return n++ < 3 ? { value: me(), done: false } : { value: "", done: true }; } };
        byDefault = (p = Promise.resolve().then(() => me())) => p;
      }
      export async function viaJob() {
        const it = iterator;
        return await Array.fromAsync({ [Symbol.asyncIterator]: () => it });
      }
      export function viaDefault() { return byDefault(); }
    `);
    const runtime = await loadedRuntime();
    runtime.withInvocation(USER_A, () => module.define());
    expect(await runtime.withInvocation(USER_B, () => module.viaDefault())).toBe("B");
    // Array.fromAsync calls the first next() synchronously and the rest from jobs.
    expect(await runtime.withInvocation(USER_B, () => module.viaJob())).toEqual([
      "B",
      "<none>",
      "<none>",
    ]);
  });

  describe("the output check", () => {
    const NAMES: InvocationFrameNames = {
      capture: "__karstCaptureInvocation",
      enter: "__karstEnterInvocation",
      suspend: "__karstSuspendInvocation",
      resume: "__karstResumeInvocation",
      exit: "__karstExitInvocation",
      escape: "__karstEscapeInvocation",
      forAwait: "__karstForAwaitInvocation",
    };
    const source = `
      export async function run(items) {
        for await (const item of items) { try { await item; } catch { return 1; } finally { await 0; } }
        const inner = async () => { await items; };
        items.then(() => inner);
        return inner;
      }`;
    const printed = browserInvocationContextModule(source, "app/main.js");

    it("passes the rewrite's own output", () => {
      expect(() => verifyInvocationFrames(printed, "app/main.js", NAMES)).not.toThrow();
    });

    // Each edit is a rewrite bug the check must refuse before publication: the slot-bookkeeping
    // guards whose loss leaks, and the request-selection inputs.
    const EDITS: Readonly<Record<string, readonly [from: string, to: string]>> = {
      "an await that does not suspend": [
        "await __karstSuspendInvocation(__karstFrame0, 0)",
        "await 0",
      ],
      "a for await over the raw iterable": [
        "__karstForAwaitInvocation(__karstFrame0, items)",
        "items",
      ],
      "a frame that does not exit": ["__karstExitInvocation(__karstFrame0);", ""],
      "an await that suspends another frame": [
        "await __karstSuspendInvocation(__karstFrame1, items)",
        "await __karstSuspendInvocation(__karstFrame0, items)",
      ],
      "a scheduler callback that lends from another frame": [
        "__karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 1)",
        "__karstEnterInvocation(__karstCaptureInvocation(), void 0, 1)",
      ],
      "a scheduler callback that does not lend": [
        "__karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 1)",
        "__karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 0)",
      ],
      "a lend for a function no scheduler takes": [
        "const __karstFrame1 = __karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 0)",
        "const __karstFrame1 = __karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 1)",
      ],
      "an attribution from another frame": [
        "const __karstFrame1 = __karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 0)",
        "const __karstFrame1 = __karstEnterInvocation(__karstCaptureInvocation(), void 0, 0)",
      ],
      "a resumption of another frame": [
        "__karstResumeInvocation(__karstFrame1, await",
        "__karstResumeInvocation(__karstFrame0, await",
      ],
      "a frame opened outside a prologue": [
        "items.then(",
        "__karstEnterInvocation(__karstCaptureInvocation(), __karstFrame0, 0); items.then(",
      ],
      "a frame variable that can be reassigned": ["const __karstFrame0 =", "let __karstFrame0 ="],
      "a generator": ["async function run(items)", "async function* run(items)"],
    };
    for (const [what, [from, to]] of Object.entries(EDITS)) {
      it(`refuses ${what}`, () => {
        expect(printed).toContain(from);
        const edited = printed.replace(from, to);
        expect(() => verifyInvocationFrames(edited, "app/main.js", NAMES)).toThrow(
          /browser invocation rewrite left/u,
        );
      });
    }

    it("wraps a literal stream source, whose members lend no request; only callbacks lend", () => {
      const output = browserInvocationContextModule(
        `export function body(p) {
          const other = { pull() { return 0; } };
          p.then(() => 1);
          return new ReadableStream({ start() {}, pull: (c) => c.close(), cancel() {}, other });
        }`,
        "app/main.js",
      );
      expect(() => verifyInvocationFrames(output, "app/main.js", NAMES)).not.toThrow();
      expect(output).toContain("new ReadableStream(__karstStreamSourceInvocation({");
      const entries = [
        ...output.matchAll(/__karstEnterInvocation\(__karstCaptureInvocation\(\), ([^)]+)\)/gu),
      ].map((match) => match[1]);
      // body, other.pull, the then callback, then the stream's start, pull and cancel.
      expect(entries).toEqual([
        "void 0, 0",
        "__karstFrame0, 0",
        "__karstFrame0, 1",
        "__karstFrame0, 0",
        "__karstFrame0, 0",
        "__karstFrame0, 0",
      ]);
      // A module that binds its own ReadableStream keeps its literal unwrapped.
      expect(
        browserInvocationContextModule(
          "class ReadableStream { constructor(s) { this.s = s; } } export const r = new ReadableStream({ pull() {} });",
          "app/main.js",
        ),
      ).not.toContain("__karstStreamSourceInvocation({");
    });

    it("counts a scheduler only when the module binds no name like it", () => {
      const lends = (source: string): number =>
        (browserInvocationContextModule(source, "app/main.js").match(/, 1\);/gu) ?? []).length;
      expect(lends("export function f() { setTimeout(() => 1); queueMicrotask(() => 2); }")).toBe(
        2,
      );
      const SHADOWS = [
        "let kept; function queueMicrotask(fn) { kept = fn; } export function f() { queueMicrotask(() => 1); }",
        "const setTimeout = (fn) => fn; export function f() { setTimeout(() => 1); }",
        "export function f(setTimeout) { setTimeout(() => 1); }",
        "export function f() { try {} catch (setImmediate) { setImmediate(() => 1); } }",
        "import { setTimeout } from './timers.js'; export function f() { setTimeout(() => 1); }",
        "class Promise { constructor(fn) { this.fn = fn; } } export function f() { return new Promise(() => 1); }",
        "const process = { nextTick(fn) { return fn; } }; export function f() { process.nextTick(() => 1); }",
        "import { makeGlobal } from './global.js'; const globalThis = makeGlobal(); export function f() { globalThis.setTimeout(() => 1); }",
      ];
      for (const source of SHADOWS) expect(lends(source), source).toBe(0);
    });

    // A parameter or instance field initializer runs in the calling or constructing request, so a
    // scheduler callback created there directly would fall back to the defining frame. The rewrite
    // gives such an initializer a frame of its own; the edit puts a scheduler where none was.
    const CALL_TIME: Readonly<Record<string, string>> = {
      "a parameter default": "export function f(p = g(() => 1)) { return p; }",
      "a parameter pattern default": "export function f({ p = g(() => 1) } = {}) { return p; }",
      "an instance field initializer": "export class C { x = g(() => 1); }",
    };
    for (const [where, callTime] of Object.entries(CALL_TIME)) {
      it(`refuses a scheduler callback created directly in ${where}`, () => {
        const output = browserInvocationContextModule(callTime, "app/main.js");
        expect(() => verifyInvocationFrames(output, "app/main.js", NAMES)).not.toThrow();
        const edited = output.replace("g(", "Promise.resolve().then(");
        expect(edited).not.toBe(output);
        expect(() => verifyInvocationFrames(edited, "app/main.js", NAMES)).toThrow(
          /browser invocation rewrite left/u,
        );
        const wrapped = browserInvocationContextModule(
          callTime.replace("g(", "Promise.resolve().then("),
          "app/main.js",
        );
        expect(() => verifyInvocationFrames(wrapped, "app/main.js", NAMES)).not.toThrow();
      });
    }

    it("shows the leak a missing exit opens: another request reads this one", async () => {
      // a()'s reaction enters A from its enclosing frame. b()'s reaction runs next and captures
      // whatever request is set; only a()'s reaction putting the slot back at exit keeps A out.
      const leaky = `
        import { me } from "../__karst/runtime.js";
        export function a(p) { return p.then(() => 1); }
        export function b(p) { return p.then(() => me()); }`;
      const rewritten = browserInvocationContextModule(leaky, "app/main.js");
      const outcome = async (bytes: string) => {
        const module = await loadedModule<{
          a(p: Promise<void>): Promise<number>;
          b(p: Promise<void>): Promise<string>;
        }>(bytes, true);
        const runtime = await import(
          new URL("../__karst/runtime.js", pathToFileURL(join(temporary.at(-1)!, "app", "main.js")))
            .href
        );
        const p = Promise.resolve();
        const a = runtime.withInvocation(USER_A, () => module.a(p));
        const b = await runtime.withInvocation(USER_B, () => module.b(p));
        return { b, a: await a };
      };
      expect(await outcome(rewritten)).toEqual({ b: "B", a: 1 });
      const exit = "__karstExitInvocation(__karstFrame1);";
      expect(rewritten).toContain(exit);
      // No async resumption follows to notice, so the output check is the guard.
      expect(await outcome(rewritten.replace(exit, ""))).toEqual({ b: "A", a: 1 });
    });
  });
});
