/**
 * The per-request `access` value in the real Worker: every entry kind refuses without it when auth is
 * enabled, every context reads it, and it reaches no authored code. The host's own sites are proven by
 * `user-assertion-host.test.ts`, `program-server-host-routes.test.ts` and
 * `program-native-query-http.test.ts`, whose auth-enabled cases would refuse KST_WORKER_INVOCATION_ACCESS_MISSING if one missed it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { COLLECTION_OPERATION_NAMES } from "@karst/db";
import { projectShape } from "@karst/db/shape";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";

import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import type { VersionArtifact } from "../src/artifact.js";
import type { InvocationAccess } from "../src/me-stage.js";
import {
  isModuleExecutorRefusal,
  ModuleExecutor,
  type ModuleCapabilityCall,
} from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRoutesOf } from "./fixtures/nf.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const ADA: InvocationAccess = {
  caller: { id: "user-ada", roles: ["staff"] },
  userScopeProgram: false,
};
const SIGNED_OUT: InvocationAccess = { caller: null, userScopeProgram: false };
const REFUSED = { code: "KST_WORKER_INVOCATION_ACCESS_MISSING", fault: "system" };
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const SCHEMA = {
  path: "app/schema.ts",
  source: `import { collection } from "karst/db";
export const Notes = collection("notes", { ownerId: { type: "text" }, body: { type: "text" } }, {
  access: { ownerField: "ownerId", read: "owner" },
});
`,
};
const LOADS = `import { find, transaction } from "karst/db";
import { getRequestEvent } from "@solidjs/web";
const later = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
// A timer the module set while it loaded: what it calls runs under no invocation.
let waiting;
setInterval(async () => {
  const done = waiting;
  waiting = undefined;
  if (!done) return;
  try {
    await mine();
    done("ran");
  } catch (error) {
    done(error.code);
  }
}, 5).unref?.();
let retained;
export async function mine() { return find({ collection: "notes" }); }
export async function mineInTransaction() {
  return transaction(() => find({ collection: "notes" }));
}
export async function authoredView(...args) {
  const event = getRequestEvent();
  return JSON.stringify({ args, locals: event.locals, keys: Object.keys(event) });
}
export async function closureMadeInRequest() {
  return new Promise((resolve) => {
    setTimeout(() => {
      find({ collection: "notes" }).then(() => resolve("ran"), (error) => resolve(error.code));
    }, 5);
  });
}
export async function outsideAnyInvocation() {
  return new Promise((resolve) => {
    waiting = resolve;
  });
}
export async function retain() {
  retained = later(30).then(() => find({ collection: "notes" })).then(() => "ran", (error) => error.code);
  return true;
}
export async function retainedOutcome() { return retained; }
let stored;
// Admitted only because the analysis misses a promise resolving to a function (BACKLOG #1355).
export async function store() {
  stored = later(0).then(() => () => find({ collection: "notes" }));
  await stored;
  return true;
}
export async function callStored() {
  try {
    const run = await stored;
    await run();
    return "ran";
  } catch (error) {
    return error.code;
  }
}
`;

async function published(
  sources: readonly { path: string; source: string }[],
  contextMode: "node-async-local" | "explicit-browser",
  authEnabled: boolean,
) {
  const http = sources.find((file) => file.path.startsWith("app/routes/"));
  const httpRoots = http === undefined ? [] : [{ modulePath: http.path, localName: "GET" }];
  const project = await deriveProject(sources, {
    artifactPins: { programId: "program:access", activationId: "activation:access" },
    httpRoots,
    routing: ROUTING,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory =
    http === undefined
      ? undefined
      : fileRouteInventoryV1({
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
  const carrier = project.files.find((file) => file.path === "app/main.ts")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(http === undefined ? {} : { routing: ROUTING }),
      interpreterProfile: "relaxed",
      ssr: false,
    },
    project,
    tenantId: "tenant-access",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports, contextMode },
    ...(inventory === undefined
      ? {}
      : { http: { projectScope: "project-access", structure: inventory.http } }),
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: { programId: "program:access", activationId: "activation:access" },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-invocation-access-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 20_000,
    contextMode,
    authEnabled,
  });
  cleanups.push(async () => {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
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
  return { artifact, executor, imageId };
}

const database = (): { calls: unknown[]; capabilityCall: ModuleCapabilityCall } => {
  const calls: unknown[] = [];
  return {
    calls,
    capabilityCall: (path, args) => {
      calls.push({ path, packet: args[0] });
      return path[1] === "query" ? { rows: [] } : null;
    },
  };
};

function routeIdOf(artifact: VersionArtifact, name: string): { id: string; interpreted: boolean } {
  const route = [...artifact.routes, ...interpretedRoutesOf(artifact)].find(
    (entry) =>
      (entry.handler.kind === "module" && entry.handler.export === name) ||
      (entry.handler.kind === "nf" && entry.handler.id.startsWith(`nf:decl:${name}@`)),
  );
  if (route === undefined || (route.handler.kind !== "module" && route.handler.kind !== "nf"))
    throw new Error(`the fixture publishes no route ${name}`);
  return { id: route.handler.id, interpreted: route.handler.kind === "nf" };
}

describe.each([
  ["node", "node-async-local"],
  ["browser", "explicit-browser"],
] as const)("in %s mode", (_name, contextMode) => {
  const sources = [
    { path: "app/main.ts", source: `"use server";\n"use esm";\n${LOADS}` },
    {
      path: "app/linked.ts",
      source: `"use server";\n"use interpreter";\nexport async function who() { return 1; }\n`,
    },
    SCHEMA,
  ];
  const open = async (authEnabled: boolean) => {
    const opened = await published(sources, contextMode, authEnabled);
    const call = (name: string, options: { access?: InvocationAccess }, args: unknown[] = []) => {
      const { id } = routeIdOf(opened.artifact, name);
      const { calls, capabilityCall } = database();
      const value = opened.executor.invoke(opened.imageId, id, args, {
        event: { url: "http://karst.test/_server", method: "POST" },
        nowMs: 1,
        requestId: `request-${name}`,
        ...options,
        capabilityCall,
      });
      return { calls, value };
    };
    return { ...opened, call };
  };

  it("with auth enabled, a route with no karst/auth import reads as the caller, in a transaction too", async () => {
    const { call } = await open(true);
    for (const name of ["mine", "mineInTransaction"]) {
      const ada = call(name, { access: ADA });
      await expect(ada.value).resolves.toEqual([]);
      expect(JSON.stringify(ada.calls)).toContain("user-ada");
      const out = call(name, { access: SIGNED_OUT });
      await expect(out.value).resolves.toEqual([]);
      expect(JSON.stringify(out.calls)).not.toContain("user-ada");
    }
  }, 120_000);

  it("with auth enabled and no value, a compiled and an interpreted route refuse KST_WORKER_INVOCATION_ACCESS_MISSING and run nothing", async () => {
    const { call } = await open(true);
    const compiled = call("mine", {});
    await expect(compiled.value).rejects.toMatchObject(REFUSED);
    expect(compiled.calls).toEqual([]);
    const linked = call("who", {});
    await expect(linked.value).rejects.toMatchObject(REFUSED);
    expect(linked.calls).toEqual([]);
    await expect(call("who", { access: ADA }).value).resolves.toBe(1);
  }, 120_000);

  it("with auth disabled the compile adds nothing, whatever arrives", async () => {
    const { call } = await open(false);
    for (const options of [{}, { access: ADA }]) {
      const read = call("mine", options);
      await expect(read.value).resolves.toEqual([]);
      expect(read.calls).toHaveLength(1);
      expect(JSON.stringify(read.calls)).not.toContain("user-ada");
    }
  }, 120_000);

  it("reaches no authored code", async () => {
    const { call } = await open(true);
    const view = (await call("authoredView", { access: ADA }, ["x"]).value) as string;
    expect(view).not.toContain("user-ada");
    expect(view).not.toContain("staff");
    expect(JSON.parse(view)).toMatchObject({ args: ["x"] });
  }, 120_000);

  it("code outside any invocation and a retained callback still refuse KST_CAPABILITY_USED_OUTSIDE_REQUEST, never read as off", async () => {
    const { call } = await open(true);
    const outside = call("outsideAnyInvocation", { access: ADA });
    await expect(outside.value).resolves.toBe("KST_CAPABILITY_USED_OUTSIDE_REQUEST");
    if (contextMode === "node-async-local") {
      await expect(call("retain", { access: ADA }).value).resolves.toBe(true);
      await expect(call("retainedOutcome", { access: ADA }).value).resolves.toBe(
        "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      );
    } else {
      // An emitted browser closure keeps the token of the request that made it, which is still
      // active here and reads as that caller. A stored one reads as the request that calls it.
      // A closure that resumes after its request ended refuses at `withInvocation`, before any read.
      const made = call("closureMadeInRequest", { access: ADA });
      await expect(made.value).resolves.toBe("ran");
      expect(JSON.stringify(made.calls)).toContain("user-ada");
      await expect(call("store", { access: ADA }).value).resolves.toBe(true);
      const stored = call("callStored", { access: SIGNED_OUT });
      await expect(stored.value).resolves.toBe("ran");
      expect(JSON.stringify(stored.calls)).not.toContain("user-ada");
    }
  }, 120_000);

  it("an HTTP entry with no value refuses KST_WORKER_INVOCATION_ACCESS_MISSING, and with one reads as the caller", async () => {
    const path = "app/routes/api/notes.ts";
    const { artifact, executor, imageId } = await published(
      [
        { path: "app/main.ts", source: "export const ready = true;\n" },
        SCHEMA,
        {
          path,
          source: `import { find } from "karst/db";
export async function GET() { return find({ collection: "notes" }); }
`,
        },
      ],
      contextMode,
      true,
    );
    const entry = artifact.httpEntries!.entries.find((row) => row.method === "GET")!;
    const invocation = {
      entryId: entry.entryId,
      method: "GET",
      path: entry.path,
      file: entry.file,
      export: entry.export,
      params: {},
      request: { url: "http://karst.test/api/notes", method: "GET", headers: [] },
    };
    const refused = database();
    await expect(
      executor.invokeHttpEntry(imageId, invocation, { capabilityCall: refused.capabilityCall }),
    ).rejects.toMatchObject(REFUSED);
    expect(refused.calls).toEqual([]);
    const allowed = database();
    const response = await executor.invokeHttpEntry(imageId, invocation, {
      capabilityCall: allowed.capabilityCall,
      access: ADA,
    });
    expect(response.status).toBe(200);
    expect(JSON.stringify(allowed.calls)).toContain("user-ada");
  }, 120_000);
});

const BOB: InvocationAccess = {
  caller: { id: "user-bob", roles: [] },
  userScopeProgram: false,
};

/** The same behaviors for a compiled and an interpreted module, in both context modes. */
const AS_SYSTEM = `import { asSystem } from "karst/auth";
import { find, transaction } from "karst/db";
function notes() { return find({ collection: "notes" }); }
async function later() {
  await 0;
  await 0;
}
let stored;
export async function sysInside() { return asSystem(() => notes()); }
export async function sysAfterAwait() {
  return asSystem(async () => {
    await later();
    return notes();
  });
}
export async function sysThen() {
  await asSystem(() => notes());
  return notes();
}
export async function sysSyncValue() { return asSystem(() => 7); }
export async function sysSyncThrow() {
  try {
    await asSystem(() => { throw new Error("declined"); });
  } catch (error) {
    await notes();
    return error.message;
  }
  return "no throw";
}
export async function sysRejects() {
  try {
    await asSystem(async () => {
      await notes();
      throw new Error("declined");
    });
  } catch (error) {
    await notes();
    return error.message;
  }
  return "no throw";
}
export async function sysNested() {
  return asSystem(async () => {
    await asSystem(() => notes());
    return notes();
  });
}
export async function sysNestedThrows() {
  return asSystem(async () => {
    try {
      await asSystem(() => { throw new Error("declined"); });
    } catch (error) {
      await notes();
    }
    return notes();
  });
}
export async function sysRetained() {
  let held;
  await asSystem(() => { held = () => notes(); });
  return held();
}
export async function sysUnawaited() {
  let left = Promise.resolve();
  await asSystem(() => { left = later().then(() => notes()); });
  return left;
}
// Admitted only because the analysis misses a promise resolving to a function (BACKLOG #1355).
export async function sysStore() {
  await asSystem(() => { stored = later().then(() => () => notes()); });
  return true;
}
export async function sysCallStored() {
  const run = await stored;
  return run();
}
export async function sysCallBound() {
  await later();
  return notes();
}
export async function sysInTransaction() {
  return asSystem(() => transaction(async () => notes()));
}
export async function sysInsideTransaction() {
  return transaction(async () => {
    await asSystem(() => notes());
    return notes();
  });
}
`;

/** An interpreted module binds no timer. */
const AS_SYSTEM_TIMER = `export async function sysTimer() {
  let rows;
  await asSystem(() => { setTimeout(() => { rows = notes(); }, 5); });
  await new Promise((resolve) => setTimeout(() => resolve(), 20));
  return rows;
}
`;

describe.each([
  ["node", "node-async-local"],
  ["browser", "explicit-browser"],
] as const)("asSystem in %s mode", (_name, contextMode) => {
  const open = async (directive: string, authEnabled: boolean) => {
    const opened = await published(
      [
        { path: "app/main.ts", source: `"use server";\n"use esm";\n${LOADS}` },
        {
          path: "app/system.ts",
          source: `"use server";\n${directive}${AS_SYSTEM}${directive.includes("esm") ? AS_SYSTEM_TIMER : ""}`,
        },
        SCHEMA,
      ],
      contextMode,
      authEnabled,
    );
    const call = (name: string, access?: InvocationAccess) => {
      const { id } = routeIdOf(opened.artifact, name);
      const { calls, capabilityCall } = database();
      const value = opened.executor.invoke(opened.imageId, id, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        nowMs: 1,
        requestId: `request-${name}`,
        ...(access === undefined ? {} : { access }),
        capabilityCall,
      });
      // Whether each read the host received names the caller, which is the rule's condition.
      const reads = () =>
        calls
          .filter((row) => (row as { path: string[] }).path[1] === "query")
          .map((row) => JSON.stringify(row).includes((access?.caller?.id ?? "user-") as string));
      return { calls, reads, value };
    };
    return { ...opened, call };
  };

  describe.each([
    ["compiled", '"use esm";\n'],
    ["interpreted", '"use interpreter";\n'],
  ] as const)("%s", (_kind, directive) => {
    it("turns rules off for the extent of fn and no longer", async () => {
      const { artifact, call } = await open(directive, true);
      expect(routeIdOf(artifact, "sysInside").interpreted).toBe(directive.includes("interpreter"));
      const expected: readonly (readonly [string, readonly boolean[], unknown])[] = [
        ["sysInside", [false], []],
        ["sysAfterAwait", [false], []],
        ["sysThen", [false, true], []],
        ["sysSyncValue", [], 7],
        ["sysSyncThrow", [true], "Error: declined"],
        ["sysRejects", [false, true], "Error: declined"],
        ["sysNested", [false, false], []],
        ["sysNestedThrows", [false, false], []],
        ["sysRetained", [true], []],
        ...(directive.includes("esm") ? ([["sysTimer", [true], []]] as const) : []),
        ["sysUnawaited", [true], []],
        ["sysInTransaction", [false], []],
        ["sysInsideTransaction", [false, true], []],
      ];
      for (const [name, reads, value] of expected) {
        const run = call(name, ADA);
        const settled = await run.value;
        expect([name, run.reads()]).toEqual([name, reads]);
        if (typeof value === "string") expect(settled).toContain("declined");
        else expect(settled).toEqual(value);
      }
    }, 120_000);

    it("a callback stored inside reads as whoever calls it later, with rules on", async () => {
      const { call } = await open(directive, true);
      await expect(call("sysStore", ADA).value).resolves.toBe(true);
      const later = call("sysCallStored", BOB);
      await later.value;
      expect(later.reads()).toEqual([true]);
      expect(JSON.stringify(later.calls)).not.toContain("user-ada");
    }, 120_000);

    it("refuses KST_AS_SYSTEM_REFUSED at the call in a non-author's program, and fn never runs", async () => {
      const { call } = await open(directive, true);
      for (const name of ["sysInside", "sysNested", "sysSyncValue"]) {
        const run = call(name, { ...ADA, userScopeProgram: true });
        await expect(run.value).rejects.toMatchObject({
          code: "KST_AS_SYSTEM_REFUSED",
          fault: "user",
          repair: { id: "remove-as-system", params: { reason: "user-scope-program" } },
        });
        expect(run.calls).toEqual([]);
      }
    }, 120_000);

    it("with auth disabled it just runs fn", async () => {
      const { call } = await open(directive, false);
      for (const options of [undefined, { ...ADA, userScopeProgram: true }]) {
        const read = call("sysInside", options);
        await expect(read.value).resolves.toEqual([]);
        expect(read.calls).toHaveLength(1);
        expect(JSON.stringify(read.calls)).not.toContain("user-ada");
        await expect(call("sysSyncValue", options).value).resolves.toBe(7);
      }
    }, 120_000);
  });

  it("two concurrent invocations keep their own extents", async () => {
    const { call } = await open('"use esm";\n', true);
    const inside = call("sysAfterAwait", ADA);
    const outside = call("sysCallBound", ADA);
    await Promise.all([inside.value, outside.value]);
    expect(inside.reads()).toEqual([false]);
    expect(outside.reads()).toEqual([true]);
  }, 120_000);
});

it("a program entry with no value refuses KST_WORKER_INVOCATION_ACCESS_MISSING as a host refusal, and runs with one", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-invocation-access-program-"));
  const artifact: VersionArtifact = {
    tenantId: "program-access",
    v: "v1",
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "ping",
        handler: { kind: "module", module: "app/main.js", export: "ping", id: "ping" },
        envelope: { name: "ping", effects: [] },
        params: [],
        projectionVersion: 1,
      },
    ],
    residue: [],
    nfProto: new Uint8Array(),
    serverPackages: [],
    serverModules: {
      "app/main.js": "export function ping() { return 1; }",
      "__karst/db-schema.js": "export {};\n",
      "__karst/capabilities/db.js": `export { collectionDrizzle as drizzle, transaction, ${COLLECTION_OPERATION_NAMES.join(", ")} } from "../runtime.js";\n`,
    },
    serverTableEntities: {},
    serverCollectionFacts: projectShape([]).collectionFacts,
  };
  const image = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: image },
  });
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 20_000,
    disposeWaitMs: 300,
    authEnabled: true,
  });
  cleanups.push(async () => {
    await executor.closeProgram();
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  });
  await executor.activateVersion(
    image,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const fixture = await programServerSuccessor({
    selected,
    appFiles: [],
    programPath: "program/ops.ts",
    programSource: `let runs = 0;
export function run() { "use server"; runs += 1; return runs; }`,
    live: [],
    programRevisionId: `mpr1_b3:${"1".repeat(32)}`,
  });
  await executor.activateProgram(fixture.bytes);
  const invoke = (access?: InvocationAccess) =>
    executor.invokeProgram(fixture.binding.activationId, fixture.entries.get("run")!, [], {
      nowMs: 1,
      requestId: "program-access",
      ...(access === undefined ? {} : { access }),
    });
  const refusal = await invoke().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refusal).toMatchObject(REFUSED);
  expect(isModuleExecutorRefusal(refusal)).toBe(true);
  // The refused call ran nothing, so this is the entry's first run.
  await expect(invoke(ADA)).resolves.toMatchObject({ value: 1 });

  const atLoad = await programServerSuccessor({
    selected,
    appFiles: [],
    programPath: "program/ops.ts",
    programSource: `import { find } from "karst/db";
function load() { "use server"; return find({ collection: "absent" }); }
const rows = load();
export function run() { "use server"; return rows; }`,
    live: [],
    programRevisionId: `mpr1_b3:${"2".repeat(32)}`,
  });
  await expect(executor.activateProgram(atLoad.bytes)).rejects.toMatchObject({
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    reason: "initialization-threw",
    repair: { params: { causeCode: "KST_CALLABLE_OUTSIDE_INVOCATION" } },
  });
});
