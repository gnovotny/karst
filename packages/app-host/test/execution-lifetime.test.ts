import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { projectShape } from "@karst/db/shape";

import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ModuleExecutor,
  selectedArtifactQueryBindingsForInvocation,
} from "../src/module-executor.js";
import { ServingState } from "../src/serving-state.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import {
  interpretedRecordOf,
  interpretedRouteOf,
  nfArtifact,
  linkedServerOperationArtifact,
} from "./fixtures/nf.js";
import { hashCanonicalId } from "@karst/crypto";

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
const ROUTE_ID = "nf:decl:counter@stable";

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const route: RouteEntry = Object.freeze({
  path: "counter",
  handler: Object.freeze({
    kind: "module" as const,
    module: "app/main.js",
    export: "counter",
    id: ROUTE_ID,
  }),
  envelope: Object.freeze({ name: "counter", effects: Object.freeze([]) }),
  params: Object.freeze([]),
  projectionVersion: 1,
});

function artifact(v: string, source: string): VersionArtifact {
  return Object.freeze({
    v,
    tenantId: "tenant-runtime-lifetime",
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([route]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({
      "app/main.js": source,
      "__karst/db-schema.js": "export {};\n",
    }),
    serverPackages: Object.freeze([]),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new Uint8Array(),
  });
}

function withClientAsset(value: VersionArtifact, label: string): VersionArtifact {
  const bytes = Buffer.from(label);
  return Object.freeze({
    ...value,
    assets: Object.freeze([
      Object.freeze({
        path: "client.js",
        contentType: "text/javascript" as const,
        bytesBase64: bytes.toString("base64"),
        contentId: hashCanonicalId("b3:", bytes),
      }),
    ]),
  });
}

async function admitted(
  value: VersionArtifact,
  artifactPins?: Readonly<{ programId: string; activationId: string }>,
  runtimePackageMaterialIdentity?: string,
) {
  const releaseImageId = await releaseImageIdOfArtifact(value);
  const selected = await admitSelectedArtifactForServing({
    artifact: value,
    authority: {
      releaseImageId,
      ...(artifactPins === undefined ? {} : { artifactPins }),
      ...(runtimePackageMaterialIdentity === undefined ? {} : { runtimePackageMaterialIdentity }),
    },
  });
  const slot = selectedArtifactExecutionSlotOf(selected);
  if (slot === undefined) throw new Error("selected execution slot is absent");
  return { value, releaseImageId, selected, slot };
}

describe("server execution lifetime", () => {
  it("refuses admitted server packages without exact runtime material identity", async () => {
    const packaged = Object.freeze({
      ...artifact("packaged", "export function counter() { return 1; }"),
      serverPackages: Object.freeze(["zod"]),
      serverPackageIdentity: "test-dependency-state",
    });
    await expect(admitted(packaged)).rejects.toThrow(
      /require an exact installed runtime material identity/u,
    );
    await expect(admitted(packaged, undefined, `sha256:${"a".repeat(64)}`)).resolves.toBeDefined();
  });

  it("the dependency identity of linked server packages is another Worker generation", async () => {
    // Same modules, same package names and runtime material, another installed tree (octokit@1 -> @2).
    const linked = (v: string, serverPackageIdentity: string) =>
      Object.freeze({
        ...artifact(v, "export function counter() { return 1; }"),
        serverPackages: Object.freeze(["zod"]),
        serverPackageIdentity,
      });
    const material = `sha256:${"a".repeat(64)}`;
    const first = await admitted(linked("one", `b3:${"1".repeat(64)}`), undefined, material);
    const same = await admitted(linked("same", `b3:${"1".repeat(64)}`), undefined, material);
    const next = await admitted(linked("two", `b3:${"2".repeat(64)}`), undefined, material);
    expect(same.slot.serverExecutionImageId).toBe(first.slot.serverExecutionImageId);
    expect(next.slot.serverExecutionImageId).not.toBe(first.slot.serverExecutionImageId);
    expect(next.slot.serverExecutionManifest.serverPackageIdentity).toBe(`b3:${"2".repeat(64)}`);
  });

  it("derives an execution-only image without rescanning full-image inputs", async () => {
    const source = "let count = 0; export function counter() { return ++count; }";
    const first = await admitted(artifact("v1", source));
    const clientSuccessor = await admitted(artifact("v2", source));
    const serverSuccessor = await admitted(
      artifact("v3", "let count = 40; export function counter() { return ++count; }"),
    );

    expect(first.releaseImageId).not.toBe(clientSuccessor.releaseImageId);
    expect(first.slot.serverExecutionImageId).toBe(clientSuccessor.slot.serverExecutionImageId);
    expect(serverSuccessor.slot.serverExecutionImageId).not.toBe(first.slot.serverExecutionImageId);
    const installedA = await admitted(
      artifact("installed-a", source),
      undefined,
      `sha256:${"a".repeat(64)}`,
    );
    const installedB = await admitted(
      artifact("installed-b", source),
      undefined,
      `sha256:${"b".repeat(64)}`,
    );
    expect(installedA.slot.serverExecutionImageId).not.toBe(installedB.slot.serverExecutionImageId);
    expect(JSON.stringify(first.slot.serverExecutionManifest)).not.toContain(first.releaseImageId);
    expect(first.slot.serverExecutionManifest.routes).toEqual([
      {
        path: "counter",
        envelope: { name: "counter", effects: [] },
        handler: {
          kind: "module",
          module: "app/main.js",
          export: "counter",
          id: "nf:decl:counter@stable",
        },
      },
    ]);
  });

  it("includes Worker route semantics but excludes native activation authority", async () => {
    const source = "let count = 0; export function counter() { return ++count; }";
    const ordinary = await admitted(artifact("route-ordinary", source));
    const wideReadRoute = Object.freeze({
      ...route,
      envelope: Object.freeze({
        name: "counter",
        effects: Object.freeze([
          { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
        ]),
      }),
    });
    const wideRead = await admitted(
      Object.freeze({
        ...artifact("route-wide-read", source),
        routes: Object.freeze([wideReadRoute]),
      }),
    );
    expect(wideRead.slot.serverExecutionManifest.routes[0]).toMatchObject({
      envelope: { effects: [{ kind: "reads", subject: "db.*" }] },
    });
    expect(wideRead.slot.serverExecutionImageId).not.toBe(ordinary.slot.serverExecutionImageId);

    const queryArtifact = (v: string, activationId: string) =>
      linkedServerOperationArtifact({
        v,
        tenantId: "tenant-runtime-lifetime",
        functionName: "querySource",
        pins: { programId: "program-stable", activationId },
        transport: "query",
        query: {
          queryId: "query-stable",
          queryVersion: `query-version-${activationId}`,
          routerKey: "query-key",
          modulePath: "app/linked.tsx",
          exportName: "queryProjection",
          reads: [],
        },
      });
    const queryA = await admitted(
      await queryArtifact("query-a", "activation-a"),
      {
        programId: "program-stable",
        activationId: "activation-a",
      },
      `sha256:${"a".repeat(64)}`,
    );
    const queryB = await admitted(
      await queryArtifact("query-b", "activation-b"),
      {
        programId: "program-stable",
        activationId: "activation-b",
      },
      `sha256:${"a".repeat(64)}`,
    );
    expect(queryA.releaseImageId).not.toBe(queryB.releaseImageId);
    expect(queryA.slot.serverExecutionImageId).toBe(queryB.slot.serverExecutionImageId);
    expect(JSON.stringify(queryA.slot.serverExecutionManifest)).not.toContain("activation-a");
    expect(JSON.stringify(queryB.slot.serverExecutionManifest)).not.toContain("activation-b");
    expect(selectedArtifactQueryBindingsForInvocation(queryA.selected)).not.toEqual(
      selectedArtifactQueryBindingsForInvocation(queryB.selected),
    );
    expect(selectedArtifactQueryBindingsForInvocation(queryA.selected)).toEqual([
      {
        modulePath: "app/linked.tsx",
        exportName: "queryProjection",
        sourceServerReferenceId:
          queryA.selected.nativeSolidDataOperations!.operations.queries[0]!.sourceServerReferenceId,
      },
    ]);
    expect(selectedArtifactQueryBindingsForInvocation(queryB.selected)).toEqual([
      {
        modulePath: "app/linked.tsx",
        exportName: "queryProjection",
        sourceServerReferenceId:
          queryB.selected.nativeSolidDataOperations!.operations.queries[0]!.sourceServerReferenceId,
      },
    ]);
  });

  it("reuses only the immediate predecessor instance and keeps full-image aliases exact", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-execution-lifetime-"));
    roots.push(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-runtime-lifetime",
      deadlineMs: 1_000,
      onWorkerCreated: (instanceId) => workers.push(instanceId),
    });
    executors.push(executor);
    const sourceA = "let count = 0; export function counter() { return ++count; }";
    const a = await admitted(withClientAsset(artifact("a", sourceA), "client-a1"));
    const aClient = await admitted(artifact("a-client", sourceA));
    const b = await admitted(
      artifact("b", "let count = 40; export function counter() { return ++count; }"),
    );
    const aAgain = await admitted(withClientAsset(artifact("a", sourceA), "client-a2"));
    expect(aAgain.value.v).toBe(a.value.v);
    expect(aAgain.releaseImageId).not.toBe(a.releaseImageId);
    const load = (entry: Awaited<ReturnType<typeof admitted>>, predecessor?: string) =>
      executor.activateVersion(
        entry.releaseImageId,
        entry.value.serverModules,
        entry.value.routes,
        entry.value.serverPackages,
        entry.value.v,
        undefined,
        entry.selected,
        predecessor,
      );
    const invoke = (image: string) =>
      executor.invoke(image, "nf:decl:counter@stable", [], {
        event: { url: "http://karst.test/_server", method: "POST" },
      });

    const aReceipt = await load(a);
    if (aReceipt.kind === "none") throw new Error("module execution instance was not created");
    await expect(invoke(a.releaseImageId)).resolves.toBe(1);
    const clientReceipt = await load(aClient, a.releaseImageId);
    expect(clientReceipt).toMatchObject({ kind: "reused", instanceId: aReceipt.instanceId });
    expect(workers).toHaveLength(1);
    await expect(invoke(aClient.releaseImageId)).resolves.toBe(2);
    await executor.disposeVersion(a.releaseImageId);
    await expect(invoke(aClient.releaseImageId)).resolves.toBe(3);

    const bReceipt = await load(b, aClient.releaseImageId);
    expect(bReceipt.kind).toBe("created");
    expect(workers).toHaveLength(2);
    await executor.disposeVersion(aClient.releaseImageId);
    await expect(invoke(b.releaseImageId)).resolves.toBe(41);

    const aAgainReceipt = await load(aAgain, b.releaseImageId);
    if (aAgainReceipt.kind === "none") throw new Error("module execution instance was not created");
    expect(aAgainReceipt.kind).toBe("created");
    expect(aAgainReceipt.instanceId).not.toBe(aReceipt.instanceId);
    expect(workers).toHaveLength(3);
    await expect(invoke(aAgain.releaseImageId)).resolves.toBe(1);
  });

  it("binds capability calls to the parent-selected alias and drains only that alias", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-execution-alias-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-runtime-lifetime",
      deadlineMs: 1_000,
    });
    executors.push(executor);
    const capabilityRoute: RouteEntry = Object.freeze({
      ...route,
      capabilityImports: Object.freeze([{ local: "Gate", path: Object.freeze(["gate"]) }]),
    });
    const source = `
      import { Gate } from "../__karst/capabilities/gate.js";
      export async function counter() { return await Gate.control.wait(); }
    `;
    const value = (v: string): VersionArtifact =>
      Object.freeze({
        ...artifact(v, source),
        routes: Object.freeze([capabilityRoute]),
        serverModules: Object.freeze({
          "__karst/capabilities/gate.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const Gate = createCapabilityNamespace(["gate"]);
        `,
          "__karst/db-schema.js": "export {};\n",
          "app/main.js": source,
        }),
      });
    const first = await admitted(value("cap-a"));
    const successor = await admitted(value("cap-b"));
    await executor.activateVersion(
      first.releaseImageId,
      first.value.serverModules,
      first.value.routes,
      [],
      first.value.v,
      undefined,
      first.selected,
    );
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const firstInvocation = executor.invoke(first.releaseImageId, ROUTE_ID, [], {
      event: { url: "http://karst.test/_server", method: "POST" },
      capabilityCall: async () => {
        firstStarted();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return "from-first";
      },
    });
    await started;
    await executor.activateVersion(
      successor.releaseImageId,
      successor.value.serverModules,
      successor.value.routes,
      [],
      successor.value.v,
      undefined,
      successor.selected,
      first.releaseImageId,
    );
    await expect(
      executor.invoke(successor.releaseImageId, ROUTE_ID, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: async () => "from-successor",
      }),
    ).resolves.toBe("from-successor");

    let disposed = false;
    const retiring = executor.disposeVersion(first.releaseImageId).then(() => {
      disposed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(disposed).toBe(false);
    await expect(
      executor.invoke(successor.releaseImageId, ROUTE_ID, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
        capabilityCall: async () => "still-successor",
      }),
    ).resolves.toBe("still-successor");
    releaseFirst();
    await expect(firstInvocation).resolves.toBe("from-first");
    await retiring;
  });

  it("invalidates every full-image alias when their shared Worker crashes", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-execution-crash-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-runtime-lifetime",
      deadlineMs: 1_000,
    });
    executors.push(executor);
    const source = `
      export function counter(mode) {
        if (mode === "crash") process.exit(1);
        return "alive";
      }
    `;
    const first = await admitted(artifact("crash-a", source));
    const successor = await admitted(artifact("crash-b", source));
    await executor.activateVersion(
      first.releaseImageId,
      first.value.serverModules,
      first.value.routes,
      [],
      first.value.v,
      undefined,
      first.selected,
    );
    await executor.activateVersion(
      successor.releaseImageId,
      successor.value.serverModules,
      successor.value.routes,
      [],
      successor.value.v,
      undefined,
      successor.selected,
      first.releaseImageId,
    );
    await expect(
      executor.invoke(successor.releaseImageId, ROUTE_ID, ["crash"], {
        event: { url: "http://karst.test/_server", method: "POST" },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
    for (const image of [first.releaseImageId, successor.releaseImageId]) {
      await expect(
        executor.invoke(image, ROUTE_ID, [], {
          event: { url: "http://karst.test/_server", method: "POST" },
        }),
      ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
    }
  });

  it("reuses NF state for an identical successor and updates it in place for an interpreted edit", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-linked-execution-"));
    roots.push(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-runtime-lifetime",
      deadlineMs: 2_000,
      onWorkerCreated: (instanceId) => workers.push(instanceId),
    });
    executors.push(executor);
    const source = `
      import { currentUser } from "karst/auth";
      let calls = 0;
      export function next() {
        "use server";
        calls += 1;
        return { calls, user: currentUser().id };
      }
    `;
    const linked = (v: string, nextSource = source): Promise<VersionArtifact> =>
      nfArtifact({
        v,
        tenantId: "tenant-runtime-lifetime",
        source: nextSource,
      });
    const installed = `sha256:${"a".repeat(64)}`;
    const first = await admitted(
      withClientAsset(await linked("linked-a"), "linked-client-a1"),
      undefined,
      installed,
    );
    const successor = await admitted(await linked("linked-client"), undefined, installed);
    const changed = await admitted(
      await linked("linked-changed", source.replace("calls = 0", "calls = 40")),
      undefined,
      installed,
    );
    const firstAgain = await admitted(
      withClientAsset(await linked("linked-a"), "linked-client-a2"),
      undefined,
      installed,
    );
    expect(firstAgain.value.v).toBe(first.value.v);
    expect(firstAgain.releaseImageId).not.toBe(first.releaseImageId);
    const activate = (entry: Awaited<ReturnType<typeof admitted>>, predecessor?: string) =>
      executor.activateVersion(
        entry.releaseImageId,
        entry.value.serverModules,
        entry.value.routes,
        entry.value.serverPackages,
        entry.value.v,
        interpretedRecordOf(entry.value),
        entry.selected,
        predecessor,
      );
    const invoke = (entry: Awaited<ReturnType<typeof admitted>>) => {
      const id = interpretedRouteOf(entry.value, "next").handler.id;
      return executor.invoke(entry.releaseImageId, id, [], {
        event: { url: "http://karst.test/__dark/next", method: "POST" },
        requestId: `request:${entry.value.v}`,
        currentUser: { id: `user:${entry.value.v}`, name: "User", email: "user@example.test" },
        nowMs: 1_700_000_000_000,
      });
    };

    const firstReceipt = await activate(first);
    if (firstReceipt.kind === "none") throw new Error("linked execution instance was not created");
    await expect(invoke(first)).resolves.toEqual({ calls: 1, user: "user:linked-a" });
    const successorReceipt = await activate(successor, first.releaseImageId);
    if (successorReceipt.kind === "none")
      throw new Error("linked execution instance was not created");
    expect(workers).toHaveLength(1);
    expect(successorReceipt.interpreterInstanceId).toBe(firstReceipt.interpreterInstanceId);
    await expect(invoke(successor)).resolves.toEqual({ calls: 2, user: "user:linked-client" });
    // An interpreted-only change updates the running interpreter instance in place: the Worker and the
    // interpreter instance stay; the changed initializer re-evaluates.
    const changedReceipt = await activate(changed, successor.releaseImageId);
    if (changedReceipt.kind === "none")
      throw new Error("linked execution instance was not created");
    expect(changedReceipt.kind).toBe("updated");
    expect(changedReceipt.stateReset).toBeUndefined();
    expect(workers).toHaveLength(1);
    expect(changedReceipt.interpreterInstanceId).toBe(firstReceipt.interpreterInstanceId);
    await expect(invoke(changed)).resolves.toEqual({ calls: 41, user: "user:linked-changed" });
    const firstAgainReceipt = await activate(firstAgain, changed.releaseImageId);
    if (firstAgainReceipt.kind === "none")
      throw new Error("linked execution instance was not created");
    expect(firstAgainReceipt.kind).toBe("updated");
    expect(workers).toHaveLength(1);
    expect(firstAgainReceipt.interpreterInstanceId).toBe(firstReceipt.interpreterInstanceId);
    await expect(invoke(firstAgain)).resolves.toEqual({ calls: 1, user: "user:linked-a" });
  }, 15_000);

  // Two modules export `title`; an interpreted module's import moves from one to the other.
  // ESM targets: the external roster names another module, so the generation is replaced.
  // Interpreted targets: the import is an internal alias, updated in place with its readers.
  for (const targets of ["ESM", "interpreted"] as const)
    it(`${targets === "ESM" ? "starts a new generation" : "re-evaluates the readers"} when an interpreted import is retargeted to another ${targets} module's same-named export`, async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-linked-retarget-"));
      roots.push(root);
      const workers: string[] = [];
      const executor = new ModuleExecutor({
        artifactRoot: root,
        tenantId: "tenant-runtime-lifetime",
        deadlineMs: 2_000,
        onWorkerCreated: (instanceId) => workers.push(instanceId),
      });
      executors.push(executor);
      const esm = (tag: string) =>
        `${targets === "ESM" ? '"use esm";\n' : ""}export function title() { return "${tag}"; }\n`;
      // `first` is a module-level value computed through the import; `next` reads the import on each call.
      // Both revisions import both modules, so the ESM execution image is the same.
      const source = (from: string, other: string) => `
      import { title } from "./${from}";
      import { title as other } from "./${other}";
      const first = title();
      let calls = 0;
      export function next() {
        "use server";
        calls += 1;
        return { calls, title: title(), other: other(), first };
      }
    `;
      const installed = `sha256:${"a".repeat(64)}`;
      const linked = async (v: string, from: string, other: string) =>
        admitted(
          await nfArtifact({
            v,
            tenantId: "tenant-runtime-lifetime",
            source: source(from, other),
            additionalSources: [
              { path: "app/a.tsx", source: esm("a") },
              { path: "app/b.tsx", source: esm("b") },
            ],
          }),
          undefined,
          installed,
        );
      const a = await linked("retarget-a", "a", "b");
      const b = await linked("retarget-b", "b", "a");
      expect(b.slot.serverExecutionImageId).toBe(a.slot.serverExecutionImageId);
      const activate = (entry: Awaited<ReturnType<typeof admitted>>, predecessor?: string) =>
        executor.activateVersion(
          entry.releaseImageId,
          entry.value.serverModules,
          entry.value.routes,
          entry.value.serverPackages,
          entry.value.v,
          interpretedRecordOf(entry.value),
          entry.selected,
          predecessor,
        );
      const invoke = (entry: Awaited<ReturnType<typeof admitted>>) =>
        executor.invoke(
          entry.releaseImageId,
          interpretedRouteOf(entry.value, "next").handler.id,
          [],
          {
            event: { url: "http://karst.test/__dark/next", method: "POST" },
            requestId: `request:${entry.value.v}`,
            nowMs: 1_700_000_000_000,
          },
        );

      await activate(a);
      await expect(invoke(a)).resolves.toEqual({ calls: 1, title: "a", other: "b", first: "a" });
      // Either way `first` no longer holds what `app/a.tsx` returned.
      const receipt = await activate(b, a.releaseImageId);
      if (targets === "ESM") {
        expect(receipt).toMatchObject({
          kind: "created",
          stateReset: { code: "KST_SERVER_STATE_RESET", reason: "roster-changed" },
        });
        expect(workers).toHaveLength(2);
        await expect(invoke(b)).resolves.toEqual({ calls: 1, title: "b", other: "a", first: "b" });
      } else {
        expect(receipt).toMatchObject({ kind: "updated" });
        expect(workers).toHaveLength(1);
        await expect(invoke(b)).resolves.toEqual({ calls: 2, title: "b", other: "a", first: "b" });
      }
    }, 15_000);

  // Load-time code an update re-runs stays in place only when the update guard sees it leave
  // state as a fresh start does; otherwise the update starts a fresh generation, which ends where a
  // fresh start of the target does.
  it.each([
    {
      label: "a join over a kept literal stays in place",
      body: `const config = { base: "/a" };\nconst url = [config.base, k].join("/");\nfunction state() { return url; }`,
      reset: undefined,
    },
    {
      label: "a memo over a kept signal stays in place",
      body: `const [n, setN] = createSignal(2);\nconst m = createMemo(() => n() * (k + 1));\nfunction state() { return [m(), typeof setN]; }`,
      reset: undefined,
    },
    {
      label: "a memo filtering a kept signal's array stays in place",
      body: `const [todos, setTodos] = createSignal([{ done: true }, { done: false }]);\nconst m = createMemo(() => todos().filter((t) => t.done).length + k);\nfunction state() { return [m(), typeof setTodos]; }`,
      reset: undefined,
    },
    {
      label: "a memo spreading a kept signal's array stays in place",
      body: `const [xs, setXs] = createSignal([1, 5, 3]);\nconst m = createMemo(() => Math.max(...xs()) + k);\nfunction state() { return [m(), typeof setXs]; }`,
      reset: undefined,
    },
    {
      label: "a memo, with a class defining toJSON elsewhere, stays in place",
      body: `class Money { toJSON() { return 1; } }\nconst [n, setN] = createSignal(2);\nconst m = createMemo(() => n() * (k + 1));\nfunction state() { return [m(), typeof setN, JSON.stringify(new Money())]; }`,
      reset: undefined,
    },
    {
      label: "a deep write through a module literal falls back",
      body: `const store = { n: 0 };\nconst wrap = { s: store, k };\nfunction bump() { wrap.s.n++; return k; }\nconst r = bump();\nfunction state() { return [store.n, r]; }`,
      reset: "module-state-written",
    },
    {
      label: "a read of a member a later statement writes falls back",
      body: `const st = { ready: false };\nconst snap = (st as any).ready ? 0 : k;\nst.ready = true;\nfunction state() { return [st, snap]; }`,
      reset: "module-state-written",
    },
    {
      label: "a conversion of an object with an authored toString falls back",
      body: `const other = { toString() { count += 1; return "o"; } };\nconst config = { o: other };\nconst url = \`\${config.o}\${k}\`;\nfunction state() { return [count, url]; }`,
      reset: "module-state-written",
    },
    {
      label: "a constructor writing kept state falls back",
      body: `class C { static tag = "c"; constructor() { count += 1; } }\nconst made = new C() && k;\nfunction state() { return [count, made]; }`,
      reset: "module-state-written",
    },
  ])(
    "$label",
    async ({ body, reset }) => {
      const root = await mkdtemp(join(tmpdir(), "karst-load-time-inertness-"));
      roots.push(root);
      const executor = new ModuleExecutor({
        artifactRoot: root,
        tenantId: "tenant-runtime-lifetime",
        deadlineMs: 2_000,
      });
      executors.push(executor);
      const source = (k: number) => `
      import { createSignal, createMemo } from "solid-js";
      let count = 0;
      const k = ${k};
      ${body}
      export function next() {
        "use server";
        return JSON.stringify(state());
      }
    `;
      const installed = `sha256:${"a".repeat(64)}`;
      const revision = async (v: string, k: number) =>
        admitted(
          await nfArtifact({ v, tenantId: "tenant-runtime-lifetime", source: source(k) }),
          undefined,
          installed,
        );
      const activate = (entry: Awaited<ReturnType<typeof admitted>>, predecessor?: string) =>
        executor.activateVersion(
          entry.releaseImageId,
          entry.value.serverModules,
          entry.value.routes,
          entry.value.serverPackages,
          entry.value.v,
          interpretedRecordOf(entry.value),
          entry.selected,
          predecessor,
        );
      const invoke = (entry: Awaited<ReturnType<typeof admitted>>) =>
        executor.invoke(
          entry.releaseImageId,
          interpretedRouteOf(entry.value, "next").handler.id,
          [],
          {
            event: { url: "http://karst.test/__dark/next", method: "POST" },
            requestId: `request:${entry.value.v}`,
            nowMs: 1_700_000_000_000,
          },
        );
      const running = await revision("inert-r", 1);
      const target = await revision("inert-t", 2);
      await activate(running);
      await invoke(running);
      const receipt = await activate(target, running.releaseImageId);
      expect(receipt).toMatchObject(
        reset === undefined
          ? { kind: "updated" }
          : { kind: "created", stateReset: { code: "KST_SERVER_STATE_RESET", reason: reset } },
      );
      if (reset === undefined) expect(receipt).not.toHaveProperty("stateReset");
      // What a fresh start of the target answers.
      const freshRoot = await mkdtemp(join(tmpdir(), "karst-load-time-inertness-fresh-"));
      roots.push(freshRoot);
      const fresh = new ModuleExecutor({
        artifactRoot: freshRoot,
        tenantId: "tenant-runtime-lifetime",
        deadlineMs: 2_000,
      });
      executors.push(fresh);
      await fresh.activateVersion(
        target.releaseImageId,
        target.value.serverModules,
        target.value.routes,
        target.value.serverPackages,
        target.value.v,
        interpretedRecordOf(target.value),
        target.selected,
      );
      const freshAnswer = await fresh.invoke(
        target.releaseImageId,
        interpretedRouteOf(target.value, "next").handler.id,
        [],
        {
          event: { url: "http://karst.test/__dark/next", method: "POST" },
          requestId: "request:fresh",
          nowMs: 1_700_000_000_000,
        },
      );
      await expect(invoke(target)).resolves.toEqual(freshAnswer);
    },
    15_000,
  );

  it("preserves immediate-predecessor state when a successor is warmed before activation", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-warm-execution-"));
    roots.push(root);
    const store = new FsArtifactStore(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-runtime-lifetime",
      deadlineMs: 1_000,
      onWorkerCreated: (instanceId) => workers.push(instanceId),
    });
    executors.push(executor);
    const source = "let count = 0; export function counter() { return ++count; }";
    const a = await admitted(artifact("warm-a", source));
    const b = await admitted(artifact("warm-b", source));
    for (const entry of [a, b]) await store.publish(entry.value);
    const serving = new ServingState(store, "tenant-runtime-lifetime");
    serving.onRetire((_v, image) => executor.disposeVersion(image));
    const byVersion = new Map([
      [a.value.v, a],
      [b.value.v, b],
    ]);
    const materialize = async (v: string, predecessor?: string) => {
      const entry = byVersion.get(v);
      if (entry === undefined) throw new Error("warm artifact is absent");
      return Object.freeze({
        artifact: entry.value,
        releaseImageId: entry.releaseImageId,
        selected: entry.selected,
        materialize: async () => {
          await executor.activateVersion(
            entry.releaseImageId,
            entry.value.serverModules,
            entry.value.routes,
            entry.value.serverPackages,
            entry.value.v,
            undefined,
            entry.selected,
            predecessor,
          );
        },
      });
    };
    await serving.activate(a.value.v, materialize);
    const first = executor.dispositionFor(a.releaseImageId);
    expect(first).toMatchObject({ kind: "created" });
    await expect(
      executor.invoke(a.releaseImageId, ROUTE_ID, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
      }),
    ).resolves.toBe(1);

    await serving.warm(b.value.v, materialize);
    expect(workers).toHaveLength(1);
    const warmed = executor.dispositionFor(b.releaseImageId);
    expect(warmed).toMatchObject({
      kind: "reused",
      instanceId: first?.kind === "none" ? undefined : first?.instanceId,
    });
    await serving.activate(b.value.v, materialize);
    expect(executor.dispositionFor(b.releaseImageId)).toEqual(warmed);
    await expect(
      executor.invoke(b.releaseImageId, ROUTE_ID, [], {
        event: { url: "http://karst.test/_server", method: "POST" },
      }),
    ).resolves.toBe(2);
    await serving.disposeAll();
  });

  it("selects each immediate predecessor inside the serialized activation queue", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-serving-predecessor-"));
    roots.push(root);
    const store = new FsArtifactStore(root);
    const entries = [
      await admitted(artifact("queue-a", "export function counter() { return 'a'; }")),
      await admitted(artifact("queue-b", "export function counter() { return 'b'; }")),
      await admitted(artifact("queue-c", "export function counter() { return 'c'; }")),
    ];
    for (const entry of entries) await store.publish(entry.value);
    const serving = new ServingState(store, "tenant-runtime-lifetime");
    const predecessors: Array<string | undefined> = [];
    let releaseSecond!: () => void;
    let secondStarted!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const secondEntered = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const materialize = async (v: string, predecessor?: string) => {
      predecessors.push(predecessor);
      if (v === "queue-b") {
        secondStarted();
        await secondGate;
      }
      const selected = entries.find((entry) => entry.value.v === v);
      if (selected === undefined) throw new Error("queued artifact is absent");
      return Object.freeze({
        artifact: selected.value,
        releaseImageId: selected.releaseImageId,
        selected: selected.selected,
        materialize: async () => undefined,
      });
    };
    await serving.activate("queue-a", materialize);
    const held = serving.pin();
    const second = serving.activate("queue-b", materialize);
    await secondEntered;
    const third = serving.activate("queue-c", materialize);
    releaseSecond();
    await Promise.all([second, third]);
    held.release();

    expect(predecessors).toEqual([
      undefined,
      entries[0]!.releaseImageId,
      entries[1]!.releaseImageId,
    ]);
    await serving.disposeAll();
  });
});
