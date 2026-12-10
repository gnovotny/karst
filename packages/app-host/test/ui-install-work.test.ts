/**
 * Work of UI route requests in the module executor (warm-edit W06): the UI install is keyed by
 * the plan digest bound at admission and its server modules are checked against the digests the
 * host admitted. Requests after the first encode and hash nothing. Hand-built UI carriers: the Worker's answer to the plan is not under
 * test, only the host work around it.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1,
  authoredSiteRoster,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  encodeUiArtifactV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  type AuthoredSiteRosterRow,
  type UiPlanV1,
} from "@karst/atlas";
import { projectShape } from "@karst/db/shape";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ModuleExecutor, modulePackageSourcesFromEnvironment } from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const TENANT = "tenant-ui-install-work";
const MATERIAL = `b3:${"a".repeat(32)}`;
const ROUTE_ID = "nf:decl:counter@stable";
const hash = (value: string) => hashCanonicalId("b3:", new TextEncoder().encode(value));
const roots: string[] = [];
const executors: ModuleExecutor[] = [];

afterEach(async () => {
  delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Observe the work of one step: counted names and the number of spans per name. */
async function observe<T>(step: () => Promise<T>) {
  const counts = new Map<string, number>();
  const calls = new Map<string, number>();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: (name: string) => calls.set(name, (calls.get(name) ?? 0) + 1),
    mark: () => undefined,
  };
  try {
    const value = await step();
    return {
      value,
      count: (name: string) => counts.get(name) ?? 0,
      calls: (name: string) => calls.get(name) ?? 0,
    };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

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

const nativeData = nativeSolidDataOperationsEntryBytesOf(
  admitNativeSolidDataOperationsArtifact({
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: [],
    queries: [],
    actions: [],
    reads: [],
    activeView: [],
    exports: [],
    router: {
      rootRouteId: "root",
      routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
    },
    routes: [{ routeId: "root", pathContract: "/" }],
  }),
);

/** A server-only UI carrier whose one generated module is `uiSource`. */
function uiCarrier(
  uiSource: string,
  extraModules: Readonly<Record<string, string>> = {},
): Uint8Array {
  const row: AuthoredSiteRosterRow = {
    kind: "declaration",
    nfKind: "ComponentDecl",
    ref: { container: { kind: "module", modulePath: "app.tsx" }, siteId: "s0" },
    sourceParent: null,
    occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
    contentId: hash("Page"),
    span: { start: 0, end: 90 },
    declarations: [{ scope: "module", modulePath: "app.tsx", localName: "Page" }],
  };
  const sourceRoster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "s",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${hash("project").slice(3)}`,
    },
    rows: [row],
  });
  const server = {
    entryKey: "uiModules/page.js",
    exportName: "default",
    declarationSlot: "app.tsx#Page",
  };
  const plan: UiPlanV1 = admitUiPlanV1({
    revision: 1,
    sourceRosterId: sourceRoster.rosterId,
    compilerInputId: hash("inputs"),
    nativeDataDigest: hashCanonicalId("b3:", nativeData),
    entry: { server, client: null },
    modules: [
      { entryKey: server.entryKey, digest: hash(uiSource), side: "server" },
      ...Object.entries(extraModules)
        .filter(([key]) => key === "uiModules/runtime.js")
        .map(([entryKey, source]) => ({ entryKey, digest: hash(source), side: "server" as const })),
    ],
    sites: [
      {
        site: row.ref,
        placement: "server",
        initial: "ssr",
        server,
        client: null,
        errorOwner: null,
        recovery: "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      },
    ],
    slots: [],
    regions: [],
    routeIds: ["root"],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  return encodeUiArtifactV1({
    plan,
    sourceRoster,
    serverModules: { [server.entryKey]: uiSource, ...extraModules },
  });
}

function artifact(v: string, extra: Partial<VersionArtifact>): VersionArtifact {
  return Object.freeze({
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([route]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({
      "app/main.js": "export function counter() { return 1; }",
      "__karst/db-schema.js": "export {};\n",
    }),
    serverPackages: Object.freeze([]),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new TextEncoder().encode(v),
    assets: Object.freeze([
      {
        path: "lib/client.js",
        contentType: "text/javascript" as const,
        bytesBase64: Buffer.from(`export const v = "${v}";\n`).toString("base64"),
        contentId: hashCanonicalId("b3:", Buffer.from(`export const v = "${v}";\n`)),
      },
    ]),
    ...extra,
  });
}

async function open(extra: (nonce: string) => Partial<VersionArtifact>, version: string) {
  const root = await mkdtemp(join(tmpdir(), "karst-ui-install-work-"));
  roots.push(root);
  const executor = new ModuleExecutor({ artifactRoot: root, tenantId: TENANT, deadlineMs: 5_000 });
  executors.push(executor);
  const store = new FsArtifactStore(root);
  const published = artifact(version, extra(globalThis.crypto.randomUUID()));
  const imageId = await store.publish(published);
  const restored = await store.getImage(TENANT, version);
  const selected = await admitSelectedArtifactForServing({
    artifact: restored.artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: MATERIAL },
    enableUiPlanBinding: true,
  });
  const activate = (predecessor?: string) =>
    executor.activateVersion(
      imageId,
      restored.artifact.serverModules,
      restored.artifact.routes,
      restored.artifact.serverPackages,
      version,
      undefined,
      selected,
      predecessor,
    );
  return { executor, imageId, selected, activate };
}

/** A UI route request the install answers without any route: the first one installs the plan. */
const uiRequest = (executor: ModuleExecutor, imageId: string, path = "/") =>
  executor.levelSearchUi(imageId, { url: `http://127.0.0.1${path}`, routeIds: [] });

describe("UI route requests", () => {
  it("keys a UI install by the bound plan digest and verifies modules against admitted digests", async () => {
    const image = await open(
      (nonce) => ({
        nativeSolidDataOperations: nativeData,
        uiArtifact: uiCarrier(`export default function initialize() {} // ${nonce}\n`),
      }),
      "plan",
    );
    const slot = selectedArtifactExecutionSlotOf(image.selected)!;
    const uiPlan = image.selected.uiPlan!;
    expect(uiPlan.planDigest).toMatch(/^b3:/u);
    // The structured manifest sits beside the serialized record and holds the admitted digest.
    expect(JSON.parse(new TextDecoder().decode(slot.imageRecordBytes)).manifest).toEqual(
      slot.manifest,
    );
    expect(slot.manifest.entries.find((entry) => entry.key === "uiModules/page.js")?.digest).toBe(
      uiPlan.plan.modules[0]!.digest,
    );
    expect((await image.activate()).kind).toBe("created");

    // The first request installs: it reads the admitted digests, and hashes no module bytes.
    const first = await observe(() => uiRequest(image.executor, image.imageId));
    expect(first.count("server-host.ui-install")).toBe(1);
    expect(first.calls("program.encode-ui-plan")).toBe(0);
    // Later requests, whichever UI path, install and encode nothing.
    const again = await observe(async () => {
      await uiRequest(image.executor, image.imageId, "/a");
      await uiRequest(image.executor, image.imageId, "/b");
    });
    expect(again.count("server-host.ui-install")).toBe(0);
    expect(again.calls("program.encode-ui-plan")).toBe(0);
  });

  it("keeps the worker of an unchanged server execution image across a client-only edit", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-ui-install-work-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 5_000,
    });
    executors.push(executor);
    const store = new FsArtifactStore(root);
    const nonce = globalThis.crypto.randomUUID();
    const uiSource = `export default function initialize() {} // ${nonce}\n`;
    const admit = async (version: string) => {
      const imageId = await store.publish(
        artifact(version, {
          nativeSolidDataOperations: nativeData,
          uiArtifact: uiCarrier(uiSource),
        }),
      );
      const restored = await store.getImage(TENANT, version);
      const selected = await admitSelectedArtifactForServing({
        artifact: restored.artifact,
        authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: MATERIAL },
        enableUiPlanBinding: true,
      });
      return { imageId, restored, selected };
    };
    const a = await admit("a");
    const b = await admit("b");
    const created = await executor.activateVersion(
      a.imageId,
      a.restored.artifact.serverModules,
      a.restored.artifact.routes,
      a.restored.artifact.serverPackages,
      "a",
      undefined,
      a.selected,
    );
    expect(created.kind).toBe("created");
    await uiRequest(executor, a.imageId);
    const reused = await executor.activateVersion(
      b.imageId,
      b.restored.artifact.serverModules,
      b.restored.artifact.routes,
      b.restored.artifact.serverPackages,
      "b",
      undefined,
      b.selected,
      a.imageId,
    );
    expect(b.imageId).not.toBe(a.imageId);
    expect(reused).toMatchObject({
      kind: "reused",
      instanceId: created.kind === "none" ? undefined : created.instanceId,
    });
  });

  it("a changed helper runtime uses separate module records while retained runtime modules are not rewritten", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-ui-install-runtime-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 5_000,
    });
    executors.push(executor);
    const store = new FsArtifactStore(root);
    const owner = `import { label } from "./runtime.js"; export default function read() { return label; }\n`;
    const ownerName = `${hash(owner).slice(3)}.js`;
    const admit = async (version: string, label: string, predecessor?: string) => {
      const uiSource = `import read from "./${ownerName}";
export default function initialize(context) { if (read() !== "${label}") throw new Error("stale runtime");
  context._$define("app.tsx#Page", { match() { return []; } }); } // ${version}\n`;
      const imageId = await store.publish(
        artifact(version, {
          nativeSolidDataOperations: nativeData,
          uiArtifact: uiCarrier(uiSource, {
            "uiModules/runtime.js": `export const label = "${label}";\n`,
            [`uiModules/${ownerName}`]: owner,
          }),
        }),
      );
      // Restoration reads owners omitted from plan.modules through the image manifest.
      const restored = await store.getImage(TENANT, version);
      const selected = await admitSelectedArtifactForServing({
        artifact: restored.artifact,
        authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: MATERIAL },
        enableUiPlanBinding: true,
      });
      const activated = await executor.activateVersion(
        imageId,
        restored.artifact.serverModules,
        restored.artifact.routes,
        restored.artifact.serverPackages,
        version,
        undefined,
        selected,
        predecessor,
      );
      return { imageId, activated };
    };
    const first = await admit("a", "A");
    const render = (id: string) => uiRequest(executor, id);
    const initial = await observe(() => render(first.imageId));
    expect(initial.value).toEqual({});
    expect(initial.count("server-host.ui-install.written-modules")).toBe(3);
    const retained = await admit("b", "A", first.imageId);
    expect(retained.activated.kind).toBe("reused");
    const second = await observe(() => render(retained.imageId));
    expect(second.value).toEqual({});
    expect(second.count("server-host.ui-install.written-modules")).toBe(1);
    const changed = await admit("c", "B", retained.imageId);
    expect(changed.activated.kind).toBe("reused");
    const third = await observe(() => render(changed.imageId));
    expect(third.value).toEqual({});
    expect(third.count("server-host.ui-install.written-modules")).toBe(3);
    expect(await render(first.imageId)).toEqual({});
  });

  it("a new generation links unchanged UI modules from a live one, scans only unseen digests and outlives its source", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-ui-install-generation-"));
    roots.push(root);
    const packages = await mkdtemp(join(tmpdir(), "karst-ui-install-packages-"));
    roots.push(packages);
    await mkdir(join(packages, "ui-label"), { recursive: true });
    await writeFile(
      join(packages, "ui-label", "package.json"),
      JSON.stringify({ name: "ui-label", version: "1.0.0", type: "module", exports: "./index.js" }),
    );
    await writeFile(join(packages, "ui-label", "index.js"), 'export const label = "packaged";\n');
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 5_000,
      packageSources: { ...modulePackageSourcesFromEnvironment(), project: packages },
    });
    executors.push(executor);
    const store = new FsArtifactStore(root);
    // Only the unchanged owner imports the package: a generation that links and never scans it
    // still links the package for it.
    const owner = `import { label } from "ui-label"; export default function read() { return label; }\n`;
    const ownerName = `${hash(owner).slice(3)}.js`;
    const admit = async (version: string, predecessor?: string) => {
      const uiSource = `import read from "./${ownerName}";
export default function initialize(context) { if (read() !== "packaged") throw new Error("unresolved package");
  context._$define("app.tsx#Page", { match() { return []; } }); } // ${version}\n`;
      const imageId = await store.publish(
        artifact(version, {
          // A changed server module: every image starts its own generation.
          serverModules: Object.freeze({
            "app/main.js": `export function counter() { return "${version}"; }`,
            "__karst/db-schema.js": "export {};\n",
          }),
          nativeSolidDataOperations: nativeData,
          uiArtifact: uiCarrier(uiSource, {
            "uiModules/runtime.js": "export const runtime = 1;\n",
            [`uiModules/${ownerName}`]: owner,
          }),
        }),
      );
      const restored = await store.getImage(TENANT, version);
      const selected = await admitSelectedArtifactForServing({
        artifact: restored.artifact,
        authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: MATERIAL },
        enableUiPlanBinding: true,
      });
      const activated = await executor.activateVersion(
        imageId,
        restored.artifact.serverModules,
        restored.artifact.routes,
        restored.artifact.serverPackages,
        version,
        undefined,
        selected,
        predecessor,
      );
      expect(activated.kind).toBe("created");
      return imageId;
    };
    const render = (imageId: string) => uiRequest(executor, imageId);
    const install = async (imageId: string) => {
      const step = await observe(() => render(imageId));
      // A refused render answers undefined.
      expect(step.value).toEqual({});
      return ["written", "reused", "scanned", "scan-cached"].map((name) =>
        step.count(`server-host.ui-install.${name}-modules`),
      );
    };
    const a = await admit("a");
    expect(await install(a)).toEqual([3, 0, 3, 0]);
    const b = await admit("b", a);
    // Only the page module changed: the runtime and owner files are links to generation a's.
    expect(await install(b)).toEqual([1, 2, 1, 2]);
    await executor.disposeVersion(a);
    // Generation a's directory is gone; c links b's files, the same inodes, and runs them.
    const c = await admit("c", b);
    expect(await install(c)).toEqual([1, 2, 1, 2]);
    expect(await render(b)).toEqual({});
  });
});
