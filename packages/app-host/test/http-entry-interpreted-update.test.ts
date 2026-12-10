import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import type { VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf } from "./fixtures/nf.js";

// Relaxed HTTP entries across in-place updates of the interpreter instance, and their
// invocation deadline.
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const PINS = { programId: "program:http-update", activationId: "activation:http-update" };
const TOOLS = `"use esm";
export function settle(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
export function never(): Promise<void> { return new Promise(() => {}); }
`;
/** A relaxed route file whose `GET` counts calls in module state and answers `tag`. */
const route = (tag: string, extra = "", imports = "") => `"use interpreter";
import { settle, never } from "../../tools";${imports}
let hits = 0;
export async function GET(event: { request: Request }) {
  const wait = Number(event.request.headers.get("x-wait") ?? "0");
  if (wait < 0) await never();
  if (wait > 0) await settle(wait);
  hits = hits + 1;${extra}
  return { tag: "${tag}", hits };
}
`;

async function image(routeSource: string) {
  const sources = {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/tools.ts": TOOLS,
    "app/routes/api/count.ts": routeSource,
  };
  const files = Object.entries(sources).map(([path, source]) => ({ path, source }));
  // Analysis on: an entry's authority follows its capability imports (off, it is one constant).
  const project = await deriveProject(files, {
    artifactPins: PINS,
    routing: ROUTING,
    httpRoots: [{ modulePath: "app/routes/api/count.ts", localName: "GET" }],
    effectsAnalysis: true,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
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
  expect(inventory.diagnostics).toEqual([]);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact: VersionArtifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: ROUTING,
    },
    project,
    tenantId: "tenant-test",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports },
    // The gate's server-only set (`fileRouteClientProjectionV1.serverOnly`): the route file and its ESM helper.
    http: {
      projectScope: "project-http-update",
      structure: inventory.http,
      serverOnly: ["app/routes/api/count.ts", "app/tools.ts"],
    },
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  const interpreted = interpretedRecordOf(artifact);
  if (interpreted === undefined) throw new Error("image has no interpreted server record");
  const entry = artifact.httpEntries!.entries[0]!;
  expect(entry.binding.executor).toBe("interpreter");
  return { artifact, imageId, selected, interpreted, entry };
}
type Image = Awaited<ReturnType<typeof image>>;

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
afterEach(async () => {
  for (const executor of executors.splice(0)) await executor.disposeAll().catch(() => undefined);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function executorOf(deadlineMs = 4_000) {
  const root = await mkdtemp(join(tmpdir(), "karst-http-update-"));
  roots.push(root);
  const workers: string[] = [];
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-test",
    deadlineMs,
    onWorkerCreated: (id) => workers.push(id),
  });
  executors.push(executor);
  return { executor, workers };
}

const publish = (executor: ModuleExecutor, target: Image, predecessor?: Image) =>
  executor.activateVersion(
    target.imageId,
    target.artifact.serverModules,
    target.artifact.routes,
    target.artifact.serverPackages ?? [],
    target.artifact.v,
    target.interpreted,
    target.selected,
    predecessor?.imageId,
  );

/** Calls `GET /api/count` under `target`'s image, as the host does after matching its table. */
async function get(executor: ModuleExecutor, target: Image, wait = 0) {
  const { entry } = target;
  const response = await executor.invokeHttpEntry(target.imageId, {
    entryId: entry.entryId,
    method: "GET",
    path: entry.path,
    file: entry.file,
    export: entry.export,
    params: {},
    request: {
      url: "http://local.test/api/count",
      method: "GET",
      headers: [["x-wait", String(wait)]],
    },
  });
  return {
    status: response.status,
    body: JSON.parse(new TextDecoder().decode(response.body.head)) as unknown,
  };
}

describe("relaxed HTTP entries and in-place updates", () => {
  it("updates a handler edit in place: same Worker, kept module state; the old alias keeps its authority", async () => {
    const { executor, workers } = await executorOf();
    const a = await image(route("a"));
    const b = await image(route("b"));
    expect(b.entry.entryId).toBe(a.entry.entryId);
    expect(b.entry.binding.version).not.toBe(a.entry.binding.version);
    await publish(executor, a);
    await expect(get(executor, a)).resolves.toEqual({ status: 200, body: { tag: "a", hits: 1 } });
    await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    expect(workers).toHaveLength(1);
    await expect(get(executor, b)).resolves.toEqual({ status: 200, body: { tag: "b", hits: 2 } });
    // The edit kept the entry's capability imports and effects: a request matched under A runs B.
    await expect(get(executor, a)).resolves.toEqual({ status: 200, body: { tag: "b", hits: 3 } });
  }, 60_000);

  it("drains a running handler before the update and refuses a request matched under a superseded authority", async () => {
    const { executor } = await executorOf();
    const a = await image(route("a"));
    // A capability import changes the handler's authority (this request never calls it).
    const c = await image(
      route(
        "c",
        "\n  if (wait === 999 && currentUser() !== null) hits = -1;",
        '\nimport { currentUser } from "karst/auth";',
      ),
    );
    expect(c.entry.binding.capabilityImports).not.toEqual(a.entry.binding.capabilityImports);
    await publish(executor, a);
    const slow = get(executor, a, 300);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const updated = publish(executor, c, a);
    await expect(slow).resolves.toEqual({ status: 200, body: { tag: "a", hits: 1 } });
    await expect(updated).resolves.toMatchObject({ kind: "updated" });
    await expect(get(executor, a)).rejects.toMatchObject({
      code: "KST_HTTP_HANDLER_SUPERSEDED",
      repair: { id: "retry-http-request", params: { method: "GET", path: "/api/count" } },
    });
    await expect(get(executor, c)).resolves.toEqual({ status: 200, body: { tag: "c", hits: 2 } });
  }, 60_000);

  it("abandons a handler that never settles at the invocation deadline; the next request runs", async () => {
    const { executor } = await executorOf(500);
    const a = await image(route("a"));
    await publish(executor, a);
    await expect(get(executor, a, -1)).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
    });
    await expect(get(executor, a)).resolves.toEqual({ status: 200, body: { tag: "a", hits: 1 } });
  }, 60_000);
});
