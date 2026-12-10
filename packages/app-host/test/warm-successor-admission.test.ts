/**
 * Work of the project-service child's successor path (warm-edit W05): decode the file-delivered
 * deploy wire against the host's content, compute the image once, admit it. Deterministic work
 * counters show what a warm edit re-decodes and re-hashes.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bindNativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsPiecesV1,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { projectShape } from "@karst/db/shape";
import type { AssetEntry, RouteEntry, VersionArtifact } from "../src/artifact.js";
import {
  admitPreviewArtifact,
  previewAdmissionOf,
  recordPreviewAdmission,
} from "../src/artifact.js";
import {
  computeReleaseImage,
  computedReleaseImageOf,
  releaseImageIdOfArtifact,
} from "../src/artifact-image.js";
import {
  acceptedServerArtifactPiecesOf,
  encodeAcceptedServerArtifact,
} from "../src/accepted-artifact-codec.js";
import { ModuleExecutor } from "../src/module-executor.js";
import {
  HostContent,
  decodeSignedProductionDeployArtifact,
  encodeProductionDeployArtifactReferences,
} from "../src/production-deploy-artifact.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
  type AdmittedSelectedArtifact,
  type SelectedArtifactAuthority,
} from "../src/selected-artifact-admission.js";
import { decodedArtifactPieceOf } from "../src/accepted-artifact-pieces.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";

// @isolated-worker: asserts exact counts on the process-global work sink, and failed once in a shared
// worker for a reason not yet identified.
const TENANT = "tenant-warm-successor";
const ROUTE_ID = "nf:decl:counter@stable";
/** Above the former 256-entry content cache bound. */
const ASSET_COUNT = 300;
const roots: string[] = [];
const executors: ModuleExecutor[] = [];

afterEach(async () => {
  delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface Work {
  readonly counts: Map<string, number>;
  readonly calls: Map<string, number>;
}

/** Observe the work of one step. */
async function observe<T>(
  step: () => Promise<T>,
): Promise<{ readonly value: T; readonly work: Work }> {
  const work: Work = { counts: new Map(), calls: new Map() };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) =>
      work.counts.set(name, (work.counts.get(name) ?? 0) + amount),
    span: (name: string) => work.calls.set(name, (work.calls.get(name) ?? 0) + 1),
    mark: () => undefined,
  };
  try {
    return { value: await step(), work };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

const count = (work: Work, name: string): number => work.counts.get(name) ?? 0;
const calls = (work: Work, name: string): number => work.calls.get(name) ?? 0;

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

function asset(index: number, text: string): AssetEntry {
  return Object.freeze({
    path: `lib/module-${String(index).padStart(3, "0")}.js`,
    contentType: "text/javascript" as const,
    bytesBase64: Buffer.from(text).toString("base64"),
    contentId: hashCanonicalId("b3:", Buffer.from(text)),
  });
}

/** The issuer's serving artifact: one server module route and `texts` as client assets. */
function issuerArtifact(
  v: string,
  serverSource: string,
  texts: readonly string[],
): VersionArtifact {
  return Object.freeze({
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([route]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({
      "app/main.js": serverSource,
      "__karst/db-schema.js": "export {};\n",
    }),
    serverPackages: Object.freeze([]),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new TextEncoder().encode(v),
    assets: Object.freeze(texts.map((text, index) => asset(index, text))),
  });
}

/** The file-delivered revision-4 line of `artifact` to a host retaining `base`, and its ids. */
function deployLine(
  artifact: VersionArtifact,
  base: ReadonlySet<string> = new Set(),
): { readonly wire: unknown; readonly ids: ReadonlySet<string> } {
  const { assets, ...accepted } = artifact;
  const encoded = encodeAcceptedServerArtifact(accepted as VersionArtifact);
  const { wire, ids } = encodeProductionDeployArtifactReferences(
    Buffer.from(encoded).toString("base64"),
    acceptedServerArtifactPiecesOf(encoded).map((piece) => ({
      id: piece.id,
      bytesBase64: () => Buffer.from(piece.bytes).toString("base64"),
    })),
    assets ?? [],
    base,
  );
  return { wire, ids };
}

const outside = (ids: ReadonlySet<string>, base: ReadonlySet<string>): number =>
  [...ids].filter((id) => !base.has(id)).length;

/** The child's signed decode of a successor and its one image computation. */
async function decodeSuccessor(content: HostContent, wire: unknown, revision: string) {
  const bytes = Buffer.from(JSON.stringify(wire));
  const digest = hashCanonicalId("b3:", bytes);
  const artifact = decodeSignedProductionDeployArtifact(bytes, digest, content, revision);
  return { artifact, releaseImageId: await releaseImageIdOfArtifact(artifact) };
}

/** The child's successor path: signed decode, one image computation, selected-image admission. */
async function receive(content: HostContent, wire: unknown, revision: string) {
  const { artifact, releaseImageId } = await decodeSuccessor(content, wire, revision);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId },
  });
  const slot = selectedArtifactExecutionSlotOf(selected)!;
  return { artifact, releaseImageId, selected, slot };
}

describe("warm successor admission work", () => {
  it("decodes and hashes only changed entries, keeps the worker on a client-only edit, and takes released content inline again", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-warm-successor-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 1_000,
    });
    executors.push(executor);
    // Unique per run: server module digests are reused across artifacts for identical sources.
    const nonce = globalThis.crypto.randomUUID();
    const serverA = `let count = 0; export function counter() { return ++count; } // ${nonce}`;
    const serverC = `let count = 40; export function counter() { return ++count; } // ${nonce}`;
    const textsA = Array.from(
      { length: ASSET_COUNT },
      (_, index) => `export const m${index} = "${nonce}";\n`,
    );
    const textsB = [`export const m0 = "edited ${nonce}";\n`, ...textsA.slice(1)];
    const content = new HostContent();

    // First activation: every id comes inline and is verified once; the image reuses its id.
    const lineA = deployLine(issuerArtifact("a", serverA, textsA));
    const a = await observe(() => receive(content, lineA.wire, "a"));
    expect(count(a.work, "server-host.inline-content.ids")).toBe(lineA.ids.size);
    expect(count(a.work, "server-host.artifact-piece-verify")).toBe(lineA.ids.size);
    expect(count(a.work, "server-host.asset-blake3")).toBe(0);
    expect(count(a.work, "server-host.served-layout-asset-decode")).toBe(0);
    expect(count(a.work, "server-host.asset-base64-decode")).toBe(0);
    expect(count(a.work, "server-host.server-module-hash")).toBe(2);
    expect(content.retainedCount).toBe(lineA.ids.size);
    const workerA = await executor.activateVersion(
      a.value.releaseImageId,
      a.value.artifact.serverModules,
      a.value.artifact.routes,
      a.value.artifact.serverPackages,
      "a",
      undefined,
      a.value.selected,
    );
    expect(workerA.kind).toBe("created");

    // Client-only edit against A's ids: the changed asset and nf.bin piece come inline and are
    // verified once; nothing else is decoded, and the unchanged server execution image keeps the
    // worker.
    const lineB = deployLine(issuerArtifact("b", serverA, textsB), lineA.ids);
    const b = await observe(() => receive(content, lineB.wire, "b"));
    expect(count(b.work, "server-host.inline-content.ids")).toBe(2);
    expect(count(b.work, "server-host.retained-content.ids")).toBe(lineB.ids.size - 2);
    expect(count(b.work, "server-host.asset-blake3")).toBe(0);
    // Only routes.json needs an entry hash. The edited asset takes its id; the changed nf.bin
    // piece's entry digest is that piece id.
    expect(count(b.work, "server-host.entry-blake3")).toBe(1);
    expect(count(b.work, "server-host.deploy-piece-cache.miss")).toBe(2);
    expect(count(b.work, "server-host.artifact-piece-verify")).toBe(2);
    expect(count(b.work, "server-host.served-layout-asset-decode")).toBe(0);
    expect(count(b.work, "server-host.asset-base64-decode")).toBe(0);
    expect(count(b.work, "server-host.server-module-hash")).toBe(0);
    expect(calls(b.work, "server-host.artifact-codec-decode")).toBe(1);
    // The accepted artifact was admitted when encoded; only the serving assets are admitted here.
    expect(calls(b.work, "server-host.admit-preview-artifact")).toBe(0);
    expect(calls(b.work, "server-host.admit-artifact-assets")).toBe(1);
    expect(calls(b.work, "server-host.served-layout-serialize")).toBe(1);
    expect(calls(b.work, "server-host.image-id")).toBe(1);
    expect(calls(b.work, "server-host.admit-selected-artifact")).toBe(1);
    expect(b.value.releaseImageId).not.toBe(a.value.releaseImageId);
    expect(b.value.slot.serverExecutionImageId).toBe(a.value.slot.serverExecutionImageId);
    // Unchanged content keeps its verified entry, and the admitted snapshot shares it.
    expect(b.value.artifact.assets![1]).toBe(a.value.artifact.assets![1]);
    expect(b.value.slot.artifact.assets![1]).toBe(a.value.artifact.assets![1]);
    const workerB = await executor.activateVersion(
      b.value.releaseImageId,
      b.value.artifact.serverModules,
      b.value.artifact.routes,
      b.value.artifact.serverPackages,
      "b",
      undefined,
      b.value.selected,
      a.value.releaseImageId,
    );
    expect(workerB).toMatchObject({
      kind: "reused",
      instanceId: workerA.kind === "none" ? undefined : workerA.instanceId,
    });

    // Server edit: only the changed server module is hashed; no asset is carried or decoded.
    const lineC = deployLine(issuerArtifact("c", serverC, textsB), lineB.ids);
    const c = await observe(() => receive(content, lineC.wire, "c"));
    expect(count(c.work, "server-host.inline-content.ids")).toBe(2);
    expect(count(c.work, "server-host.asset-blake3")).toBe(0);
    expect(count(c.work, "server-host.served-layout-asset-decode")).toBe(0);
    expect(count(c.work, "server-host.asset-base64-decode")).toBe(0);
    expect(count(c.work, "server-host.server-module-hash")).toBe(1);
    // The changed entries only: the image hashes routes.json and the edited server module; the
    // changed nf.bin and server-module pieces come inline and are verified once each.
    expect(count(c.work, "server-host.entry-blake3")).toBe(2);
    expect(count(c.work, "server-host.deploy-piece-cache.miss")).toBe(2);
    expect(count(c.work, "server-host.artifact-piece-verify")).toBe(2);
    expect(c.value.slot.serverExecutionImageId).not.toBe(b.value.slot.serverExecutionImageId);

    // A -> B -> A after A's last reference is released, against C's ids: every id C lacks comes
    // inline; only A's own released content (its first asset and nf.bin) is verified again.
    content.release("a");
    expect(content.retainedCount).toBe(new Set([...lineB.ids, ...lineC.ids]).size);
    const lineAgain = deployLine(issuerArtifact("a", serverA, textsA), lineC.ids);
    const again = await observe(() => receive(content, lineAgain.wire, "a-again"));
    expect(count(again.work, "server-host.inline-content.ids")).toBe(
      outside(lineAgain.ids, lineC.ids),
    );
    expect(count(again.work, "server-host.artifact-piece-verify")).toBe(2);
    expect(count(again.work, "server-host.asset-blake3")).toBe(0);
    expect(again.value.releaseImageId).toBe(a.value.releaseImageId);

    // Disposal: releasing every live revision drops every retained content.
    for (const revision of ["b", "c", "a-again"]) content.release(revision);
    expect(content.retainedCount).toBe(0);
  });

  it("releases a refused candidate's content", async () => {
    const content = new HostContent();
    const nonce = globalThis.crypto.randomUUID();
    const texts = Array.from(
      { length: 50 },
      (_, index) => `export const m${index} = "${nonce}";\n`,
    );
    const { wire } = deployLine(
      issuerArtifact("refused", "export function counter() { return 1; }", texts),
    ) as { wire: { assets: Array<Record<string, unknown>> } };
    // Taken in wire order: the entries before the forged one are held when it is refused.
    wire.assets[25] = { ...wire.assets[25], bytesBase64: Buffer.from("forged").toString("base64") };
    await expect(receive(content, wire, "refused")).rejects.toThrow(/differs from its bytes/u);
    expect(content.retainedCount).toBeGreaterThan(25);
    content.release("refused");
    expect(content.retainedCount).toBe(0);
  });

  it("refuses wire bytes that do not match the signed digest", () => {
    const content = new HostContent();
    const { wire } = deployLine(
      issuerArtifact("unsigned", "export function counter() { return 1; }", []),
    );
    const bytes = Buffer.from(JSON.stringify(wire));
    expect(() =>
      decodeSignedProductionDeployArtifact(bytes, `b3:${"0".repeat(32)}`, content, "r"),
    ).toThrow(/digest mismatch/u);
  });
});

/** Deeply freeze plain data; byte arrays cannot be frozen and stay as they are. */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

describe("identity-keyed admission reuse", () => {
  it("reuses preview admission and the computed image only for deeply frozen, unchanged bytes", async () => {
    const fixture = issuerArtifact("reuse", "export function counter() { return 1; }", [
      "export {};\n",
    ]);
    const frozen = deepFreeze(structuredClone(fixture));
    expect(admitPreviewArtifact(frozen)).toEqual([]);
    const image = await computeReleaseImage(frozen);
    expect(previewAdmissionOf(frozen)).toBe("rederived");
    expect(computedReleaseImageOf(frozen)).toBe(image);
    // A snapshot carrying other bytes does not match.
    const other = { ...frozen, nfProto: new TextEncoder().encode("other") };
    expect(computedReleaseImageOf(frozen, other)).toBeUndefined();
    // Byte fields cannot be frozen: a write after registration drops both results.
    const fresh = deepFreeze(structuredClone(fixture));
    expect(admitPreviewArtifact(fresh)).toEqual([]);
    await computeReleaseImage(fresh);
    fresh.nfProto[0] = fresh.nfProto[0]! ^ 0xff;
    expect(previewAdmissionOf(fresh)).toBeUndefined();
    expect(computedReleaseImageOf(fresh)).toBeUndefined();
    // A shallow-frozen artifact over mutable data is never recorded.
    const shallow = Object.freeze({ ...structuredClone(fixture) });
    expect(admitPreviewArtifact(shallow)).toEqual([]);
    await computeReleaseImage(shallow);
    expect(previewAdmissionOf(shallow)).toBeUndefined();
    expect(computedReleaseImageOf(shallow)).toBeUndefined();
  });
});

const OPERATION_PINS = Object.freeze({
  programId: "program:warm-rows",
  activationId: "activation:warm-rows",
});
const PACKAGE_MATERIAL = `b3:${"a".repeat(32)}`;

/** The real producer's serving artifact for `sources`, carried by `app/main.tsx#App`. */
async function producedArtifact(sources: Readonly<Record<string, string>>) {
  const project = await deriveProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { routing: undefined, artifactPins: OPERATION_PINS },
  );
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "app/main.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      }),
    },
  });
}

type Outcome =
  | Readonly<{
      ok: true;
      catalog: readonly (readonly [string, unknown])[];
      releaseImageId: string;
      executionImageId: string;
    }>
  | Readonly<{ ok: false; code: unknown; message: string; failures: unknown }>;

async function outcomeOf(admit: () => Promise<AdmittedSelectedArtifact>): Promise<Outcome> {
  try {
    const selected = await admit();
    return {
      ok: true,
      catalog: [...selected.operationCatalog.entries()],
      releaseImageId: selected.releaseImageId,
      executionImageId: selectedArtifactExecutionSlotOf(selected)!.serverExecutionImageId,
    };
  } catch (error) {
    const fault = error as { code?: unknown; message?: unknown; failures?: unknown };
    return {
      ok: false,
      code: fault.code,
      message: String(fault.message),
      failures: fault.failures,
    };
  }
}

/**
 * Issuer-signed data equal to `artifact` whose values were not decoded from pieces: its rows have
 * no reuse key, so its admission is the full admission.
 */
function unkeyed(artifact: VersionArtifact): VersionArtifact {
  const copy = structuredClone(artifact);
  if (artifact.nativeSolidDataOperations !== undefined) {
    bindNativeSolidDataOperationsPiecesV1(
      copy.nativeSolidDataOperations!,
      nativeSolidDataOperationsPiecesV1(artifact.nativeSolidDataOperations),
    );
  }
  deepFreeze(copy);
  recordPreviewAdmission(copy, "issuer-signed");
  return copy;
}

/** A forged successor: issuer-signed `artifact` with `fields` replaced. */
function signedWith(artifact: VersionArtifact, fields: Partial<VersionArtifact>): VersionArtifact {
  const forged = Object.freeze({ ...artifact, ...fields });
  recordPreviewAdmission(forged, "issuer-signed");
  return forged;
}

/**
 * Admit `artifact` on the successor path, where rows with recorded keys are reused, and as unkeyed
 * data, where every row is checked: the two outcomes must be equal.
 */
async function admitBothWays(
  artifact: VersionArtifact,
  pins: NonNullable<SelectedArtifactAuthority["artifactPins"]> = OPERATION_PINS,
) {
  const authority = {
    releaseImageId: await releaseImageIdOfArtifact(artifact),
    artifactPins: pins,
    runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
  };
  const keyed = await observe(() =>
    outcomeOf(() => admitSelectedArtifactForServing({ artifact, authority })),
  );
  const full = await outcomeOf(() =>
    admitSelectedArtifactForServing({ artifact: unkeyed(artifact), authority }),
  );
  expect(keyed.value).toEqual(full);
  return {
    outcome: keyed.value,
    rows: count(keyed.work, "server-host.admit-operations.rows"),
    reused: count(keyed.work, "server-host.admit-operations.rows-reused"),
  };
}

const API = (step: number) => `export async function greet(name: string): Promise<string> {
  "use server";
  return "hi " + name;
}
export async function add(value: number): Promise<number> {
  "use server";
  return value + ${String(step)};
}
`;
const TASKS = (
  counted: boolean,
) => `import { collection${counted ? ", count" : ""} } from "karst/db";
export const Task = collection("task", { title: { type: "text" } });
export async function total(): Promise<number> {
  "use server";
  return ${counted ? 'count({ collection: "task" })' : "0"};
}
`;
const EXTRA = `export async function ping(): Promise<number> {
  "use server";
  return 1;
}
`;
const ADMIN = `export async function archive(id: number): Promise<boolean> {
  "use server";
  return id > 0;
}
`;
/** The carrier calls every named server function it imports and holds one inline one. */
const MAIN = (heading: string, imports: Readonly<Record<string, readonly string[]>>) => {
  const names = Object.values(imports).flat();
  return `${Object.entries(imports)
    .map(([path, imported]) => `import { ${imported.join(", ")} } from "${path}";`)
    .join("\n")}
function Saver() {
  const save = async (title: string): Promise<string> => { "use server"; return title; };
  return <button onClick={() => void save("t")}>Save</button>;
}
export function App() {
  return <main>
    <h1>${heading}</h1>
    <button onClick={() => { ${names.map((name) => `void ${name}(1);`).join(" ")} }}>Go</button>
    <Saver />
  </main>;
}
`;
};

describe("operation row reuse on the successor path", () => {
  const imports = { "./api": ["greet", "add"], "./tasks": ["total"] } as const;
  const steps: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    [
      "base",
      {
        "app/api.ts": API(1),
        "app/tasks.ts": TASKS(false),
        "app/extra.ts": EXTRA,
        "app/main.tsx": MAIN("Orders", { ...imports, "./extra": ["ping"] }),
      },
    ],
    [
      "text edit",
      {
        "app/api.ts": API(1),
        "app/tasks.ts": TASKS(false),
        "app/extra.ts": EXTRA,
        "app/main.tsx": MAIN("Orders today", { ...imports, "./extra": ["ping"] }),
      },
    ],
    [
      "server function edit",
      {
        "app/api.ts": API(2),
        "app/tasks.ts": TASKS(false),
        "app/extra.ts": EXTRA,
        "app/main.tsx": MAIN("Orders today", { ...imports, "./extra": ["ping"] }),
      },
    ],
    [
      "new route",
      {
        "app/api.ts": API(2),
        "app/tasks.ts": TASKS(false),
        "app/extra.ts": EXTRA,
        "app/admin.ts": ADMIN,
        "app/main.tsx": MAIN("Orders today", {
          ...imports,
          "./extra": ["ping"],
          "./admin": ["archive"],
        }),
      },
    ],
    [
      "removed module",
      {
        "app/api.ts": API(2),
        "app/tasks.ts": TASKS(false),
        "app/admin.ts": ADMIN,
        "app/main.tsx": MAIN("Orders today", { ...imports, "./admin": ["archive"] }),
      },
    ],
    [
      "capability change",
      {
        "app/api.ts": API(2),
        "app/tasks.ts": TASKS(true),
        "app/admin.ts": ADMIN,
        "app/main.tsx": MAIN("Orders today", { ...imports, "./admin": ["archive"] }),
      },
    ],
  ];

  it("re-admits only rows whose inputs changed and equals full admission across edits", async () => {
    const content = new HostContent();
    const results: ({ name: string; artifact: VersionArtifact } & Awaited<
      ReturnType<typeof admitBothWays>
    >)[] = [];
    for (const [name, sources] of steps) {
      const { wire } = deployLine(await producedArtifact(sources));
      const { artifact } = await decodeSuccessor(content, wire, name);
      results.push({ name, artifact, ...(await admitBothWays(artifact)) });
    }
    expect(
      results.map(({ name, outcome, rows, reused }) => [name, outcome.ok, rows, reused]),
    ).toEqual([
      ["base", true, 5, 0],
      // Every row but the carrier's inline `save`, whose module changed.
      ["text edit", true, 5, 4],
      // `add` changed, and `greet` shares its module.
      ["server function edit", true, 5, 3],
      // The new `archive`, and `save` (its module imports `archive`).
      ["new route", true, 6, 4],
      ["removed module", true, 5, 4],
      // `total` gains the `db` capability.
      ["capability change", true, 5, 4],
    ]);
    // Every row is a compiled module route, so route correspondence is checked.
    expect(results.at(-1)!.artifact.routes.map((route) => route.handler.kind)).toEqual(
      Array(5).fill("module"),
    );
    const rowOf = (step: number, callableId: string) => {
      const { outcome } = results[step]!;
      return outcome.ok ? new Map(outcome.catalog).get(callableId) : undefined;
    };
    expect(rowOf(4, "app/tasks.ts#total")).toMatchObject({ capabilityImports: [] });
    expect(rowOf(5, "app/tasks.ts#total")).toMatchObject({
      capabilityImports: [{ local: "count", path: ["db"] }],
    });
  }, 120_000);

  it("re-checks a reused row when an image-wide input changes and keys only verified pieces", async () => {
    const content = new HostContent();
    const { wire } = deployLine(await producedArtifact(steps[0]![1]));
    const { artifact } = await decodeSuccessor(content, wire, "base");
    expect(await admitBothWays(artifact)).toMatchObject({ outcome: { ok: true }, rows: 5 });
    const forgedRow = expect.objectContaining({
      message: expect.stringContaining("operation-row-forged"),
    });

    // The activation id every reference id is derived from: equal row, route and module pieces,
    // pins equal to the host's, and no reference id holds any more.
    const otherPins = Object.freeze({ ...OPERATION_PINS, activationId: "activation:other" });
    const otherActivation = await admitBothWays(
      signedWith(artifact, { operationPins: otherPins }),
      otherPins,
    );
    expect(otherActivation).toMatchObject({
      outcome: { ok: false, code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH", failures: [forgedRow] },
      reused: 0,
    });

    // A second route at an admitted row's route path: the row's route correspondence fails, and
    // only that row's key changed.
    const greet = artifact.routes.find((route) => route.path === "app/api.ts/greet")!;
    const duplicated = await admitBothWays(
      signedWith(artifact, { routes: Object.freeze([...artifact.routes, greet]) }),
    );
    expect(duplicated).toMatchObject({
      outcome: { ok: false, code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH", failures: [forgedRow] },
      reused: 4,
    });

    // A module is keyed by the file piece it was decoded from. An equal file that was not decoded
    // from a piece has none, so the rows its references name (`greet`, `add`) get the full check.
    const files = artifact.canonicalProject!.files;
    const api = files.find((file) => file.path === "app/api.ts")!;
    expect(decodedArtifactPieceOf(api)).toBeDefined();
    const copiedApi = deepFreeze(structuredClone(api));
    expect(decodedArtifactPieceOf(copiedApi)).toBeUndefined();
    const unknownFile = await admitBothWays(
      signedWith(artifact, {
        canonicalProject: Object.freeze({
          ...artifact.canonicalProject!,
          files: Object.freeze(files.map((file) => (file === api ? copiedApi : file))),
        }),
      }),
    );
    expect(unknownFile).toMatchObject({ outcome: { ok: true }, rows: 5, reused: 3 });

    // Bytes cannot change under a piece id: intake verifies inline bytes against their id, so
    // other bytes under the id are refused, and a retained piece is not decoded again.
    const row = artifact.serverOperations!.find((entry) => entry.callableId === "app/api.ts#add")!;
    const piece = decodedArtifactPieceOf(row)!;
    const other = decodedArtifactPieceOf(
      artifact.serverOperations!.find((entry) => entry.callableId === "app/api.ts#greet")!,
    )!;
    const tampered = structuredClone(wire) as { pieces: Array<Record<string, unknown>> };
    tampered.pieces = tampered.pieces.map((entry) =>
      entry.id === piece.id
        ? { id: piece.id, bytesBase64: Buffer.from(other.bytes).toString("base64") }
        : entry,
    );
    await expect(decodeSuccessor(new HostContent(), tampered, "tampered")).rejects.toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    });
    const retained = await decodeSuccessor(content, wire, "retained");
    expect(retained.artifact.serverOperations).toContain(row);
    expect(await admitBothWays(retained.artifact)).toMatchObject({
      outcome: { ok: true },
      reused: 5,
    });
    // A decoded value is frozen, and an equal value that was not decoded from a piece has no key.
    expect(Object.isFrozen(row) && Object.isFrozen(row.contract)).toBe(true);
    expect(decodedArtifactPieceOf(structuredClone(row))).toBeUndefined();
  }, 120_000);
});
