import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  decodeNfSuccessorV1,
  RELAXED_PROFILE_ID,
  type NfProjectEnvelope,
  type RelaxedNfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { projectShape } from "@karst/db/shape";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { InterpretedUnitStore, parseServerSuccessor } from "../src/interpreted-install.js";
import {
  admitProgramServerMaterial,
  pinnedSourceImageDescriptorOf,
  verifiedServedDescriptorOf,
  type ProgramServerAdmissionDiagnostic,
  type ProgramServerInstallRequest,
  type PinnedSourceImageWorker,
} from "../src/program-server-admission.js";
import { servedDescriptorFor } from "../src/program-server-instance.js";
import { serverInterpreterEnvironmentModulePath } from "../src/shared-server-bindings.js";
import { MODULE_EXECUTOR_ENVIRONMENT_ABI } from "../src/module-executor-contract.js";
import type { ServerExecutionImageId } from "../src/selected-artifact-admission.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import {
  programServerFixture,
  type ProgramServerFixture,
} from "./fixtures/program-server-successor.js";

const TENANT = "tenant-program-admission";
const APP_PATH = "app/main.tsx";
const PROGRAM_PATH = "program/panel.tsx";

/**
 * The source image's server module: function declarations, a constant, a live
 * `let` and a function-valued const (bound live, like a signal accessor).
 */
const APP_SOURCE = `"use server";
export const LIMIT = 3;
export let count = 0;
export const shout = (value: string) => value.toUpperCase();
export function greet(name: string) { return "hi " + name; }
export function bump() { count = count + 1; return count; }
`;
const APP_JS = `"use server";
export const LIMIT = 3;
export let count = 0;
export const shout = (value) => value.toUpperCase();
export function greet(name) { return "hi " + name; }
export function bump() { count = count + 1; return count; }
`;

/**
 * A default-client program module: a function-scoped `"use server"` root and a
 * client component that calls it. Only the server projection is admitted here.
 */
const PROGRAM_SOURCE = `import { greet, LIMIT, count, shout } from "../app/main";
export function panel(name: string) { "use server"; return shout(greet(name)) + ":" + LIMIT + ":" + count; }
export function Panel() { return <button onClick={() => panel("ada")}>go</button>; }
`;

const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>(),
});

const SEI = `sei1_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ServerExecutionImageId;
const LIVE_EXPORTS = ["LIMIT", "count", "shout"];

const PROFILE: RelaxedNfExecutionProfile = {
  id: RELAXED_PROFILE_ID,
  projection: "server",
  interpreterAbi: "interpreter/1",
  crossing: "relaxed",
  externalCallAbi: "linked-call/1",
  liveValueAbi: "live-value/1",
  activationResources: {
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
  },
  invocationResources: {
    fuel: 100_000,
    allocation: 100_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
  },
};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function artifactOf(
  v: string,
  appJs: string,
  extraModules: Readonly<Record<string, string>>,
): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [],
    residue: [],
    nfProto: new Uint8Array([1]),
    serverModules: { "app/main.js": appJs, ...extraModules },
    serverPackages: [],
    serverTableEntities: {},
    serverCollectionFacts: projectShape([]).collectionFacts,
  };
}

interface PinnedImage {
  readonly imageDir: string;
  /** The worker generation root (`__karst/served-*.json` plus served modules). */
  readonly moduleRoot: string;
  /** What the Worker verifies the generation root against. */
  readonly location: Parameters<typeof pinnedSourceImageDescriptorOf>[0];
  readonly worker: PinnedSourceImageWorker;
  /** Deadlines passed to `beginActivation`, with the namespace count at that moment. */
  readonly activations: { readonly deadlineMs: number; readonly loadedNamespaces: number }[];
}

/**
 * Publish one immutable source image and lay out its worker generation root
 * the way `copyStoredLinkedImage` does: served descriptors under `__karst/`,
 * server modules at their served paths.
 */
async function pinnedImage(
  v: string,
  options: {
    readonly appJs?: string;
    /** Further served modules, by served `.js` key. */
    readonly extraModules?: Readonly<Record<string, string>>;
    readonly worker?: Partial<PinnedSourceImageWorker>;
  } = {},
): Promise<PinnedImage> {
  const root = await tempRoot("karst-program-admission-image-");
  const store = new FsArtifactStore(root);
  const releaseImageId = await store.publish(
    artifactOf(v, options.appJs ?? APP_JS, options.extraModules ?? {}),
  );
  const imageDir = join(root, TENANT, v, "images", releaseImageId);
  const moduleRoot = join(root, "generation");
  await mkdir(join(moduleRoot, "__karst"), { recursive: true });
  await cp(join(imageDir, "serverModules"), moduleRoot, { recursive: true });
  await copyFile(join(imageDir, "routes.json"), join(moduleRoot, "__karst", "served-routes.json"));
  await copyFile(join(imageDir, "image.json"), join(moduleRoot, "__karst", "served-image.json"));
  const namespaces = new Map<string, Record<string, unknown>>();
  const activations: { deadlineMs: number; loadedNamespaces: number }[] = [];
  const location = {
    moduleRoot,
    releaseImageId,
    version: v,
    descriptorDirectory: "__karst",
    loaderEnvironmentAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
  };
  return {
    imageDir,
    moduleRoot,
    location,
    activations,
    worker: {
      releaseImageId,
      version: v,
      // Unmemoized: each admission verifies the generation root afresh.
      servedDescriptor: async () =>
        verifiedServedDescriptorOf(await pinnedSourceImageDescriptorOf(location)),
      namespaces,
      importModule: async (path) =>
        (await import(pathToFileURL(join(moduleRoot, path)).href)) as Record<string, unknown>,
      beginActivation: (deadlineMs) => {
        activations.push({ deadlineMs, loadedNamespaces: namespaces.size });
      },
      serverExecutionImageId: SEI,
      aliases: new Set(),
      admittedActivationIds: new Set(),
      ...options.worker,
    },
  };
}

async function digestTree(root: string): Promise<Readonly<Record<string, string>>> {
  const digests: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    digests[path] = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  }
  return digests;
}

async function programProject(
  appSource: string,
  programSource: string,
  extraFiles: readonly { readonly path: string; readonly source: string }[],
): Promise<NfProjectEnvelope> {
  const project = await normalizeProjectModules(
    [
      { path: PROGRAM_PATH, source: programSource },
      { path: APP_PATH, source: appSource },
      ...extraFiles,
    ],
    VEHICLE,
  );
  return {
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(project.files),
  };
}

interface ProgramOptions {
  /** Imported export names bound live; the rest use the call ABI. */
  readonly live?: readonly string[];
  readonly appSource?: string;
  readonly programSource?: string;
  readonly extraFiles?: readonly { readonly path: string; readonly source: string }[];
  readonly profile?: RelaxedNfExecutionProfile;
  readonly targetImageId?: ReleaseImageId;
  readonly partitionId?: string;
}

/**
 * Submission side, as program submission performs it: declaration-grain ownership, the server projection
 * (server owners, server entries, no cross-host rows), every project import a candidate row
 * targeting the pinned source image's ESM partition, package imports classified as library or
 * capability rows, one cold preparation into a record and units.
 */
async function programFor(
  image: PinnedImage,
  options: ProgramOptions = {},
): Promise<ProgramServerFixture> {
  return programServerFixture({
    project: await programProject(
      options.appSource ?? APP_SOURCE,
      options.programSource ?? PROGRAM_SOURCE,
      options.extraFiles ?? [],
    ),
    programPath: PROGRAM_PATH,
    live: options.live ?? LIVE_EXPORTS,
    descriptor: await pinnedSourceImageDescriptorOf(image.location),
    sourceReleaseImageId: image.worker.releaseImageId,
    ...(options.targetImageId === undefined ? {} : { targetImageId: options.targetImageId }),
    ...(options.partitionId === undefined ? {} : { partitionId: options.partitionId }),
    profile: options.profile ?? PROFILE,
  });
}

async function refusal(
  request: ProgramServerInstallRequest,
  worker: PinnedSourceImageWorker,
): Promise<readonly ProgramServerAdmissionDiagnostic[]> {
  const result = await admitProgramServerMaterial(request, worker);
  if (result.ok) throw new Error("expected a refusal");
  return result.diagnostics;
}

function targetFault(reason: string, module: string, exportName: string) {
  return {
    code: "KST_PROGRAM_EXTERNAL_BINDING_MISSING",
    fault: "system",
    reason,
    repair: { id: "report-system-fault", params: { reason, module, export: exportName } },
  };
}

/** Span calls and counter totals by name while `run` executes (the `@karst/crypto/work` sink). */
async function observeWork<T>(run: () => Promise<T>): Promise<{
  readonly value: T;
  readonly spans: ReadonlyMap<string, number>;
  readonly counts: ReadonlyMap<string, number>;
}> {
  const spans = new Map<string, number>();
  const counts = new Map<string, number>();
  const sink = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: (name: string) => {
      spans.set(name, (spans.get(name) ?? 0) + 1);
    },
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  try {
    return { value: await run(), spans, counts };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

describe("Program server admission against a pinned source image", () => {
  it("admits a declaration-grain server projection binding image functions by call and other exports live", async () => {
    const image = await pinnedImage("v1");
    const fixture = await programFor(image);
    // The message is one canonical form whose ids are its content's (the issuer's bytes).
    const decoded = decodeNfSuccessorV1(fixture.bytes, { verify: "stored" });
    expect(decoded.record.id).toBe(fixture.recordId);
    expect(decoded.binding).toEqual({
      kind: "server",
      sourceReleaseImageId: image.worker.releaseImageId,
      acceptedSelector: fixture.binding.acceptedSelector,
      program: {
        programRevisionId: fixture.binding.programRevisionId,
        activationId: fixture.binding.activationId,
        querySources: [],
      },
    });
    expect(fixture.record.linkingAbi).toBe("nf-declaration-grain/2");
    // The server projection owns only the server root; the client component stays out.
    expect(fixture.prepared.view.partition.owned.map((row) => row.localName)).toEqual(["panel"]);
    const before = {
      image: await digestTree(image.imageDir),
      worker: await digestTree(image.moduleRoot),
    };

    const result = await admitProgramServerMaterial(fixture.request, image.worker);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { admitted } = result;
    expect(admitted.worker).toMatchObject({
      programRevisionId: fixture.binding.programRevisionId,
      recordId: fixture.recordId,
      entryIds: fixture.record.entries.map((entry) => entry.entryId),
      execution: { profileId: "unified-interpreter/v1", projection: "server" },
    });
    expect(admitted.alias).toEqual({
      sourceReleaseImageId: image.worker.releaseImageId,
      pinnedReleaseImageId: image.worker.releaseImageId,
      binding: "exact",
      serverExecutionImageId: SEI,
    });
    expect(admitted.pin).toEqual({
      activationId: fixture.binding.activationId,
      programRevisionId: fixture.binding.programRevisionId,
      acceptedSelector: fixture.binding.acceptedSelector,
      pinnedReleaseImageId: image.worker.releaseImageId,
      pinnedVersion: "v1",
    });
    // The activation bound is armed before the first module import.
    expect(image.activations).toEqual([{ deadlineMs: 1_000, loadedNamespaces: 0 }]);

    const byName = new Map(
      admitted.namespaces.bindings.map((binding) => [binding.row.exportName, binding]),
    );
    expect([...byName.keys()].sort()).toEqual(["LIMIT", "count", "greet", "shout"]);
    expect(byName.get("greet")!.row.abi).toBe("linked-call/1");
    expect(byName.get("greet")!.namespaceKey).toBe("app/main.js");
    expect((byName.get("greet")!.read() as (name: string) => string)("ada")).toBe("hi ada");
    // A function-valued const bound live is callable through the live read.
    expect(byName.get("shout")!.row.abi).toBe("live-value/1");
    expect((byName.get("shout")!.read() as (value: string) => string)("ada")).toBe("ADA");
    expect(byName.get("LIMIT")!.read()).toBe(3);
    // A live binding observes the owner's later write; a copy would stay 0.
    expect(byName.get("count")!.read()).toBe(0);
    (image.worker.namespaces.get("app/main.js")!.bump as () => number)();
    expect(byName.get("count")!.read()).toBe(1);

    expect(await digestTree(image.imageDir)).toEqual(before.image);
    expect(await digestTree(image.moduleRoot)).toEqual(before.worker);
  });

  it("installs a received message with no link, encode or hash work in the host child or the Worker", async () => {
    const image = await pinnedImage("v1");
    const fixture = await programFor(image);
    const store = new InterpretedUnitStore();
    const { value, spans, counts } = await observeWork(async () => {
      // Host child: one parse of the message, the units held by the issuer's ids.
      const parsed = parseServerSuccessor(fixture.bytes);
      store.put(parsed.recordId, parsed.record, parsed.units);
      const interpreted = store.installable(parsed.recordId)!;
      // Worker: one decode per unit, the view by reference, host-only qualification.
      return await admitProgramServerMaterial(
        {
          recordId: interpreted.recordId,
          record: interpreted.record,
          units: interpreted.units,
          binding: fixture.binding,
        },
        image.worker,
      );
    });
    expect(value).toMatchObject({ ok: true });
    for (const span of ["nf.prepare-cold"]) {
      expect(spans.get(span) ?? 0, span).toBe(0);
    }
    for (const counter of [
      "nf.prepare-cold.modules",
      "nf.unit-encode.bytes",
      "nf.record-encode.bytes",
      "program.nf-unit-id.bytes",
      "program.nf-record-id.bytes",
    ]) {
      expect(counts.get(counter) ?? 0, counter).toBe(0);
    }
    expect(counts.get("server-host.program-install.units")).toBe(fixture.record.units.length);
    expect(counts.get("nf.compose-shared.units")).toBe(fixture.record.units.length);
  });

  // An in-place update admits the successor record against the running admission.
  it("reuses the running admission's decoded units, unit store and registry for unchanged unit ids", async () => {
    const image = await pinnedImage("v1");
    const fixture = await programFor(image);
    const first = await admitProgramServerMaterial(fixture.request, image.worker);
    if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
    const request = {
      ...fixture.request,
      binding: { ...fixture.binding, activationId: "1b4e28ba-2fa1-41d2-883f-0016d3cca427" },
    };
    const { value: second, counts } = await observeWork(() =>
      admitProgramServerMaterial(request, image.worker, first.admitted),
    );
    if (!second.ok) throw new Error(JSON.stringify(second.diagnostics));
    const units = fixture.record.units.length;
    expect(counts.get("server-host.program-install.units-reused")).toBe(units);
    expect(counts.get("nf.qualify-unit-host.reused")).toBe(units);
    expect(counts.get("nf.qualify-unit-host.checked") ?? 0).toBe(0);
    // The view takes every kept unit's assembled rows by reference: no unit is assembled again.
    expect(counts.get("nf.view-assembly.units-assembled") ?? 0).toBe(0);
    expect(counts.get("nf.view-assembly.units-reused")).toBe(units);
    // One store serves both admissions: its decoded units and their facts.
    expect(second.admitted.hostUnits).toBe(first.admitted.hostUnits);
    expect(second.admitted.worker.hostRegistry).toBe(first.admitted.worker.hostRegistry);
    // Without the running admission every unit is decoded and checked again.
    const { counts: fresh } = await observeWork(() =>
      admitProgramServerMaterial(
        {
          ...request,
          binding: { ...request.binding, activationId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8" },
        },
        image.worker,
      ),
    );
    expect(fresh.get("nf.qualify-unit-host.checked")).toBe(units);
  });

  it("refuses a different source image unless the live worker already serves it as an alias", async () => {
    const source = await pinnedImage("v1");
    const { request } = await programFor(source);
    // Same server modules, different full image: equal bytes are not correspondence.
    const other = await pinnedImage("v2");
    expect(other.worker.releaseImageId).not.toBe(source.worker.releaseImageId);
    expect(await refusal(request, other.worker)).toEqual([
      {
        code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN",
        fault: "system",
        reason: "unproved-image-alias",
        repair: {
          id: "readmit-program",
          params: {
            reason: "unproved-image-alias",
            sourceReleaseImageId: source.worker.releaseImageId,
            pinnedReleaseImageId: other.worker.releaseImageId,
          },
        },
      },
    ]);

    const aliases = new Set<ReleaseImageId>([source.worker.releaseImageId]);
    const result = await admitProgramServerMaterial(request, { ...other.worker, aliases });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.admitted.alias).toEqual({
      sourceReleaseImageId: source.worker.releaseImageId,
      pinnedReleaseImageId: other.worker.releaseImageId,
      binding: "unchanged-execution-alias",
      serverExecutionImageId: SEI,
    });
  });

  it("refuses external targets whose image or partition is not the source image's ESM partition", async () => {
    const source = await pinnedImage("v1");
    const changed = await pinnedImage("v2", { appJs: `${APP_JS}// changed\n` });
    const targetMismatch = expect.objectContaining({
      code: "KST_PROGRAM_SERVER_BINDING_REFUSED",
      reason: "target-mismatch",
    });
    const wrongImage = await programFor(source, { targetImageId: changed.worker.releaseImageId });
    expect(await refusal(wrongImage.request, source.worker)).toEqual([targetMismatch]);
    const wrongPartition = await programFor(source, { partitionId: "app" });
    expect(await refusal(wrongPartition.request, source.worker)).toEqual([targetMismatch]);
    // Nothing was imported before the refusal.
    expect(source.activations).toEqual([]);
  });

  it("binds an import through a re-export to the declaring module's export", async () => {
    // Publish emits no re-export module: the image serves only the declaring module.
    const image = await pinnedImage("v1", {
      extraModules: {
        "app/impl.js": `"use server";\nexport function twice(value) { return value * 2; }\n`,
      },
    });
    const { request } = await programFor(image, {
      extraFiles: [
        {
          path: "app/impl.tsx",
          source: `"use server";\nexport function twice(value: number) { return value * 2; }\n`,
        },
        { path: "app/api.tsx", source: `export { twice } from "./impl";\n` },
      ],
      programSource: `import { twice } from "../app/api";
export function panel() { "use server"; return twice(2); }
`,
    });
    const result = await admitProgramServerMaterial(request, image.worker);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const [binding] = result.admitted.namespaces.bindings;
    expect(result.admitted.namespaces.bindings).toHaveLength(1);
    expect(binding!.row).toEqual({
      importingModulePath: PROGRAM_PATH,
      localName: "twice",
      targetModulePath: "app/impl.tsx",
      exportName: "twice",
      abi: "linked-call/1",
    });
    expect(binding!.namespaceKey).toBe("app/impl.js");
    expect((binding!.read() as (value: number) => number)(2)).toBe(4);
  });

  it("refuses a module or export the pinned image does not serve", async () => {
    const image = await pinnedImage("v1");
    const missingExport = await programFor(image, {
      appSource: `${APP_SOURCE}export function extra() { return 1; }\n`,
      programSource: `import { extra } from "../app/main";
export function panel() { "use server"; return extra(); }
`,
    });
    expect(await refusal(missingExport.request, image.worker)).toEqual([
      targetFault("export-missing", APP_PATH, "extra"),
    ]);

    const missingModule = await programFor(image, {
      extraFiles: [
        { path: "app/extra.tsx", source: `"use server";\nexport function extra() { return 1; }\n` },
      ],
      programSource: `import { extra } from "../app/extra";
export function panel() { "use server"; return extra(); }
`,
    });
    expect(await refusal(missingModule.request, image.worker)).toEqual([
      targetFault("module-missing", "app/extra.tsx", "extra"),
    ]);
  });

  it("refuses the call ABI on a non-function export", async () => {
    const image = await pinnedImage("v1");
    const { request } = await programFor(image, { live: ["count", "shout"] });
    expect(await refusal(request, image.worker)).toEqual([
      targetFault("export-not-callable", APP_PATH, "LIMIT"),
    ]);
  });

  it("refuses tampered served-module bytes and a failing module loader with KST_SERVER_MODULE_UNAVAILABLE", async () => {
    const tampered = await pinnedImage("v1");
    const { request } = await programFor(tampered);
    await writeFile(join(tampered.moduleRoot, "app/main.js"), `${APP_JS}// tampered\n`);
    expect(await refusal(request, tampered.worker)).toEqual([
      {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        reason: "invalid-layout",
        repair: {
          id: "republish-version",
          params: { version: "v1", reason: "invalid-layout", module: "app/main.js" },
        },
      },
    ]);

    const failing = await pinnedImage("v1", {
      worker: { importModule: () => Promise.reject(new Error("module evaluation threw")) },
    });
    const failingProgram = await programFor(failing);
    expect(await refusal(failingProgram.request, failing.worker)).toEqual([
      {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        reason: "activation-failed",
        repair: {
          id: "republish-version",
          params: { version: "v1", reason: "activation-failed", module: "app/main.js" },
        },
      },
    ]);
  });

  it("refuses environment imports without an installed bridge", async () => {
    const image = await pinnedImage("v1");
    const library = await programFor(image, {
      programSource: `import { z } from "zod";
export function panel() { "use server"; return z; }
`,
    });
    await expect(refusal(library.request, image.worker)).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
  });

  it.each([
    ["karst/auth", "currentUser", "currentUser()"],
    ["karst/storage", "Storage", "Storage.metadata(value)"],
  ])(
    "admits the image-owned %s bridge independently of application imports",
    async (specifier, name, call) => {
      const image = await pinnedImage("v1", {
        extraModules: {
          [serverInterpreterEnvironmentModulePath(specifier)]:
            `export const ${name} = () => null;\n`,
        },
      });
      const capability = await programFor(image, {
        programSource: `import { ${name} } from "${specifier}";\nexport function panel(value: any) { "use server"; return ${call}; }\n`,
      });
      expect(await admitProgramServerMaterial(capability.request, image.worker)).toMatchObject({
        ok: true,
      });
    },
  );

  it("refuses a record and units that do not form one program server program", async () => {
    const image = await pinnedImage("v1");
    const { request } = await programFor(image);
    const record = request.record as Record<string, unknown> & {
      readonly profile: Record<string, unknown> & { readonly relaxed: object };
    };
    // A record of the client projection is not a server program.
    const client = {
      ...record,
      projection: "client",
      profile: {
        ...record.profile,
        projection: "client",
        relaxed: { ...record.profile.relaxed, projection: "client" },
      },
    };
    expect(await refusal({ ...request, record: client }, image.worker)).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-projection",
        repair: expect.objectContaining({
          params: {
            reason: "unsupported-projection",
            projection: "server",
            profileProjection: "client",
          },
        }),
      }),
    ]);
    // The application linking ABI does not install as a program activation.
    expect(
      await refusal(
        { ...request, record: { ...record, linkingAbi: "nf-application/2" } },
        image.worker,
      ),
    ).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        reason: "unsupported-abi",
        field: "record.linkingAbi",
      }),
    ]);
    // A unit that is not the record's roster unit at its path.
    const unit = request.units[0] as Record<string, unknown>;
    expect(
      await refusal({ ...request, units: [{ ...unit, path: "program/other.tsx" }] }, image.worker),
    ).toEqual([
      expect.objectContaining({ code: "KST_EXECUTION_UNIT_UNDECODABLE", reason: "malformed" }),
    ]);
    expect(await refusal({ ...request, units: [] }, image.worker)).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        reason: "malformed",
        field: "units",
      }),
    ]);
    // Decodable record and units that do not form one view: the units contradict their record.
    const uncovered = {
      ...record,
      initialization: (record.initialization as readonly unknown[]).slice(1),
    };
    expect(await refusal({ ...request, record: uncovered }, image.worker)).toEqual([
      {
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        fault: "system",
        reason: "malformed",
        field: "units",
        repair: { id: "report-system-fault", params: { reason: "malformed", field: "units" } },
      },
    ]);
    expect(image.activations).toEqual([]);
  });

  it("refuses a reused activation id", async () => {
    const image = await pinnedImage("v1");
    const { request, binding } = await programFor(image);
    const reused = { ...image.worker, admittedActivationIds: new Set([binding.activationId]) };
    expect(await refusal(request, reused)).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_SERVER_BINDING_REFUSED",
        reason: "activation-reused",
      }),
    ]);
  });

  it("takes the verified descriptor from the worker once and neither reads nor hashes served files itself", async () => {
    const image = await pinnedImage("v1", {
      extraModules: {
        [serverInterpreterEnvironmentModulePath("karst/auth")]:
          "export const currentUser = () => null;\n",
      },
    });
    const { request } = await programFor(image, {
      programSource: `import { currentUser } from "karst/auth";\nexport function panel() { "use server"; return currentUser(); }\n`,
    });
    const verified = verifiedServedDescriptorOf(
      await pinnedSourceImageDescriptorOf(image.location),
    );
    let descriptorCalls = 0;
    const libraryIds: string[] = [];
    const counting = Object.freeze({
      ...verified,
      libraryIdOf: (path: string) => {
        libraryIds.push(path);
        return verified.libraryIdOf(path);
      },
    });
    // Anything that re-verified the generation root would now fail with KST_SERVER_MODULE_UNAVAILABLE.
    await rm(join(image.moduleRoot, "__karst", "served-image.json"));
    await rm(join(image.moduleRoot, "__karst", "served-routes.json"));
    const worker = {
      ...image.worker,
      servedDescriptor: async () => {
        descriptorCalls += 1;
        return counting;
      },
    };
    expect(await admitProgramServerMaterial(request, worker)).toMatchObject({ ok: true });
    expect(descriptorCalls).toBe(1);
    expect(libraryIds).toEqual([serverInterpreterEnvironmentModulePath("karst/auth")]);
  });

  it("verifies a served descriptor once per ReleaseImageId and reverifies a fresh one", async () => {
    const first = await pinnedImage("memo-v1");
    const location = first.location;
    const verified = await servedDescriptorFor(location);
    expect(Object.keys(verified.serverModules)).toEqual(["app/main.js"]);
    expect(verified.libraryIdOf("app/main.js")).toBe(verified.libraryIdOf("app/main.js"));
    // The served files are gone; the memoized verified copy still answers.
    await rm(join(first.moduleRoot, "__karst", "served-routes.json"));
    expect(await servedDescriptorFor(location)).toBe(verified);

    const second = await pinnedImage("memo-v2");
    expect(second.worker.releaseImageId).not.toBe(first.worker.releaseImageId);
    await rm(join(second.moduleRoot, "__karst", "served-routes.json"));
    const failing = second.location;
    const expected = {
      diagnostics: [
        {
          code: "KST_SERVER_MODULE_UNAVAILABLE",
          reason: "invalid-layout",
          repair: {
            id: "republish-version",
            params: { version: "memo-v2", reason: "invalid-layout" },
          },
        },
      ],
    };
    await expect(servedDescriptorFor(failing)).rejects.toMatchObject(expected);
    // A rejection is not retained: restoring the file lets the next call verify and succeed.
    await copyFile(
      join(second.imageDir, "routes.json"),
      join(second.moduleRoot, "__karst", "served-routes.json"),
    );
    expect(Object.keys((await servedDescriptorFor(failing)).serverModules)).toEqual([
      "app/main.js",
    ]);
  });
});
