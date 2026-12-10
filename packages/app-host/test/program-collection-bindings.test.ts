import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { COLLECTION_OPERATION_NAMES } from "@karst/db";
import { projectShape } from "@karst/db/shape";
import type { VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { ModuleExecutor, type ProgramActivationFault } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { programServerSuccessor, updateOf } from "./fixtures/program-server-successor.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness() {
  const root = await mkdtemp(join(tmpdir(), "karst-program-collections-"));
  const artifact: VersionArtifact = {
    tenantId: "program-collections",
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
  const faults: ProgramActivationFault[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 20_000,
    disposeWaitMs: 300,
    onProgramFault: (fault) => faults.push(fault),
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
  const successorOf = (
    source: string,
    revision = "1",
    activationId?: string,
    moduleProfile?: "strict",
  ) =>
    programServerSuccessor({
      selected,
      appFiles: [],
      programPath: "program/ops.ts",
      programSource: source,
      live: [],
      programRevisionId: `mpr1_b3:${revision.repeat(32)}`,
      ...(activationId === undefined ? {} : { activationId }),
      ...(moduleProfile === undefined ? {} : { moduleProfile }),
    });
  return { executor, successorOf, faults };
}

it("binds named collection aliases by identity and restores their environment after a failed update", async () => {
  const { executor, successorOf } = await harness();
  const first = await successorOf(`import { find, find as again } from "karst/db";
export function same() { "use server"; return find === again; }`);
  await executor.activateProgram(first.bytes);
  const invoke = (fixture: typeof first, name: string) =>
    executor.invokeProgram(first.binding.activationId, fixture.entries.get(name)!, [], {
      nowMs: 1,
      requestId: "binding-check",
    });
  expect((await invoke(first, "same")).value).toBe(true);

  const second = await successorOf(
    `import { find, find as again } from "karst/db";
export function same() { "use server"; return find === again && true; }`,
    "2",
    first.binding.activationId,
  );
  await executor.updateProgram(updateOf(second, first));
  expect((await invoke(second, "same")).value).toBe(true);

  const invalid = await successorOf(
    `import { find, find as again } from "karst/db";
function load() { "use server"; return find({ collection: "absent" }); }
const rows = load();
export function same() { "use server"; return find === again && rows; }`,
    "3",
    first.binding.activationId,
  );
  // The re-run's host call stops the update under the write guard, which rolls it back.
  await expect(executor.updateProgram(updateOf(invalid, second))).rejects.toMatchObject({
    code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
    reason: "module-state-written",
    repair: { params: { detail: "program/ops.ts#rows calls host function find" } },
  });
  expect((await invoke(second, "same")).value).toBe(true);
});

it.each([
  ["create", `create({ collection: "absent", data: {} })`],
  ["relationshipOptions", `relationshipOptions({ collection: "absent", field: "ownerId" })`],
  ["transaction", `transaction(async () => undefined)`],
])("refuses %s during activation before any database packet can run", async (operation, call) => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(`import { ${operation} } from "karst/db";
function initialize() { "use server"; return ${call}; }
const row = initialize();
export function run() { "use server"; return row; }`);
  await expect(executor.activateProgram(candidate.bytes)).rejects.toMatchObject({
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    reason: "initialization-threw",
    repair: { params: { causeCode: "KST_CALLABLE_OUTSIDE_INVOCATION" } },
  });
});

it("runs a relaxed program's transaction callback, a closure crossing as a handle", async () => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(`import { transaction } from "karst/db";
export async function run() {
  "use server";
  await 0;
  const nested = await transaction(async () => { await 0; return transaction(async () => "inner"); });
  return nested + ":outer";
}`);
  await executor.activateProgram(candidate.bytes);
  const actions: string[] = [];
  await expect(
    executor.invokeProgram(candidate.binding.activationId, candidate.entries.get("run")!, [], {
      nowMs: 1,
      requestId: "program-transaction",
      capabilityCall: (path, args) => {
        expect(path).toEqual(["db", "operation"]);
        actions.push((args[0] as { action: string }).action);
        return null;
      },
    }),
  ).resolves.toMatchObject({ value: "inner:outer" });
  expect(actions).toEqual([
    "transaction-open",
    "transaction-open",
    "transaction-commit",
    "transaction-commit",
  ]);
});

it("refuses transaction in a strict program (KST_STRICT_MODULE_IMPORTS_TRANSACTION)", async () => {
  const { successorOf } = await harness();
  await expect(
    successorOf(
      `"use server"; "use strict-profile";
import { transaction } from "karst/db";
function save() { return 1; }
export function run() { return transaction(save); }`,
      "7",
      undefined,
      "strict",
    ),
  ).rejects.toMatchObject({
    code: "KST_STRICT_MODULE_IMPORTS_TRANSACTION",
    repair: { id: "remove-strict-transaction", params: { module: "program/ops.ts" } },
  });
});

it("refuses asSystem in a strict program at binding (KST_AS_SYSTEM_REFUSED)", async () => {
  const { successorOf } = await harness();
  await expect(
    successorOf(
      `"use server"; "use strict-profile";
import { asSystem } from "karst/auth";
function read() { return 1; }
export function run() { return asSystem(read); }`,
      "8",
      undefined,
      "strict",
    ),
  ).rejects.toMatchObject({
    code: "KST_AS_SYSTEM_REFUSED",
    repair: {
      id: "remove-as-system",
      params: { reason: "strict-module", module: "program/ops.ts" },
    },
  });
});

it("refuses a program that returned with database work still queued (KST_CAPABILITY_USED_AFTER_RETURN)", async () => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(`import { transaction } from "karst/db";
export function run() {
  "use server";
  void transaction(async () => undefined);
  return "returned";
}`);
  await executor.activateProgram(candidate.bytes);
  await expect(
    executor.invokeProgram(candidate.binding.activationId, candidate.entries.get("run")!, [], {
      nowMs: 1,
      requestId: "program-unawaited",
      capabilityCall: () => null,
    }),
  ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
});

it("binds the admitted database builder through the shared server host registry", async () => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(
    'import { drizzle } from "karst/db";\nexport function run() { "use server"; return typeof drizzle; }',
  );
  await executor.activateProgram(candidate.bytes);
  expect(
    (
      await executor.invokeProgram(
        candidate.binding.activationId,
        candidate.entries.get("run")!,
        [],
        { nowMs: 1, requestId: "builder-binding" },
      )
    ).value,
  ).toBe("object");
});

// A strict module's collection calls are strict call grants (backlog #1028); the host keeps its
// lifecycle hooks over them.
it("refuses a strict collection call during activation before any database packet can run", async () => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(
    `"use server"; "use strict-profile";
import { create } from "karst/db";
export function initialize() { return create({ collection: "absent", data: {} }); }
const row = initialize();
export function run() { return row; }`,
    "4",
    undefined,
    "strict",
  );
  // The strict evaluator resolves no environment binding outside an invocation frame, so the call
  // refuses before the program collection guard (which also covers strict calls) is reached.
  await expect(executor.activateProgram(candidate.bytes)).rejects.toMatchObject({
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    reason: "initialization-threw",
    repair: { params: { causeCode: "KST_INTERPRETER_EVALUATION_INVALID" } },
  });
});

it("retires only the activation whose unawaited strict collection call rejected", async () => {
  const { executor, successorOf, faults } = await harness();
  const source = `"use server"; "use strict-profile";
import { find } from "karst/db";
export function fire() { find({ collection: "absent" }); return "fired"; }
export function ok() { return "ok"; }`;
  const loose = await successorOf(source, "5", undefined, "strict");
  const other = await successorOf(source, "6", undefined, "strict");
  await executor.activateProgram(loose.bytes);
  await executor.activateProgram(other.bytes);
  const invoke = (fixture: typeof loose, name: string) =>
    executor.invokeProgram(fixture.binding.activationId, fixture.entries.get(name)!, [], {
      nowMs: 1,
      requestId: `strict-${name}`,
    });
  expect((await invoke(loose, "fire")).value).toBe("fired");
  const deadline = Date.now() + 5_000;
  while (faults.length === 0 && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(faults).toEqual([{ activationId: loose.binding.activationId, error: expect.anything() }]);
  await expect(invoke(loose, "ok")).rejects.toMatchObject({
    code: "KST_PROGRAM_DISPATCH_REFUSED",
    reason: "retired-activation",
  });
  // The shared Worker and the other activation keep serving.
  expect((await invoke(other, "ok")).value).toBe("ok");
});

it("admits createMany by name and binds it in a program use server invocation", async () => {
  const { executor, successorOf } = await harness();
  const candidate = await successorOf(`import { createMany, createMany as again } from "karst/db";
export function same() { "use server"; return createMany === again; }
export function run() { "use server"; return createMany({ collection: "absent", data: [] }); }`);
  await executor.activateProgram(candidate.bytes);
  expect(
    (
      await executor.invokeProgram(
        candidate.binding.activationId,
        candidate.entries.get("same")!,
        [],
        { nowMs: 1, requestId: "bulk-binding" },
      )
    ).value,
  ).toBe(true);
  await expect(
    executor.invokeProgram(candidate.binding.activationId, candidate.entries.get("run")!, [], {
      nowMs: 1,
      requestId: "bulk-call",
    }),
  ).rejects.toMatchObject({ code: "KST_COLLECTION_OPERATION_INVALID" });
});
