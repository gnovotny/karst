import { describe, expect, it } from "vitest";
import type { NfExecutionProfile } from "@karst/nf-core";
import { deriveProject } from "../src/project-derive";
import {
  deriveApplicationExecutionPlan,
  applicationServerBindingFactsOf,
  applicationServerModuleCandidatesOf,
  serverExternalBinding,
} from "../src/nf-partition";
import {
  buildPartitionedVersionArtifact,
  NfPublicationError,
  partitionedArtifactLinkedOwnerSelectionV1,
} from "../src/publish";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import {
  issuedServerRecordOf,
  releaseImageIdOfArtifact,
  type IssuedServerRecord,
} from "@karst/app-host/publication";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeReleaseImage,
  releaseImageManifestOf,
  serializeServedArtifactLayout,
} from "../../app-host/src/artifact-image";
import { SERVER_RECORD_ENTRY_KEY } from "../../app-host/src/artifact";
import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { deriveServerExecutionManifest } from "../../app-host/src/selected-artifact-admission";

const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const resources = {
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic",
  externalMetering: "worker-ops-ceilings-only",
} as const;
const profile: NfExecutionProfile = {
  id: "bounded-nf/server-v1",
  projection: "server",
  interpreterAbi: "interpreter/1",
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: resources,
  invocationResources: resources,
};
/** `effectsAnalysis` true: the derivation and the `publish`/`publishAt` that take it run analysis. */
const derive = (files: Record<string, string>, effectsAnalysis?: true) =>
  deriveProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    {
      routing: undefined,
      artifactPins: { programId: "application", activationId: "placement" },
      effectsAnalysis: effectsAnalysis === true,
    },
  );

describe("application executor placement", () => {
  it("owns server declarations and shared helpers without swallowing an explicit ESM dependency", async () => {
    const project = await derive({
      "app/both.tsx":
        'import { nativeValue } from "./native"; let n = 0; function increment() { n += 1; return nativeValue(n); } export function load() { "use server"; return increment(); } export default function App() { return <p>{increment()}</p>; }',
      "app/native.ts": '"use esm"; export function nativeValue(n: number) { return n; }',
    });
    const prepared = preparedOf(await publish(project, "app/both.tsx"));
    expect([...prepared.units.keys()]).toEqual(["app/both.tsx"]);
    expect(
      prepared.units
        .get("app/both.tsx")!
        .unit.owned.map((row) => row.localName)
        .sort(),
    ).toEqual(["increment", "load", "n"]);
    expect(prepared.record.entries.map((row) => [row.modulePath, row.exportName])).toEqual([
      ["app/both.tsx", "load"],
    ]);
    expect(prepared.record.externalTargets.map((row) => [row.exportName, row.callAbi])).toEqual([
      ["nativeValue", "linked-call/1"],
    ]);
  });

  it("keeps an unrelated native client import out of a mixed module server projection", async () => {
    const project = await derive({
      "app/tool.tsx":
        '"use interpreter"; import { Badge } from "./badge"; export function greetTool() { "use server"; return "hello"; } export function Tool() { return <Badge />; }',
      "app/badge.tsx": '"use esm"; export function Badge() { return <p>native</p>; }',
    });
    const prepared = preparedOf(await publish(project, "app/tool.tsx"));
    expect(prepared.units.get("app/tool.tsx")!.unit.owned.map((row) => row.localName)).toEqual([
      "greetTool",
    ]);
    expect(prepared.record.externalTargets).toEqual([]);
  });

  it("SSR follows imported declarations: function-level server transport passes, mixed rendering helpers refuse", async () => {
    const project = await derive({
      "app/main.tsx":
        '"use esm"; import { load } from "./mixed"; export default function App() { return <button onClick={() => load()}>load</button>; }',
      "app/mixed.ts":
        'export function load() { "use server"; return helper(); } export function helper() { return 7; }',
    });
    expect(
      deriveApplicationExecutionPlan({
        project,
        defaults,
        ssr: true,
        renderingRoots: ["app/main.tsx"],
      }).ok,
    ).toBe(true);
    const rendering = await derive({
      "app/main.tsx":
        '"use esm"; import { load, helper } from "./mixed"; export default function App() { return <button onClick={() => load()}>{helper()}</button>; }',
      "app/mixed.ts":
        'export function load() { "use server"; return helper(); } export function helper() { return 7; }',
    });
    expect(
      deriveApplicationExecutionPlan({
        project: rendering,
        defaults,
        ssr: true,
        renderingRoots: ["app/main.tsx"],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ modulePath: "app/mixed.ts", reason: "unsupported-projection" }),
      ],
    });
  });

  it('SSR on a split default refuses an interpreted rendered page with its "use esm" repair; "use esm" passes', async () => {
    const split = {
      defaultExecutor: { client: "interpreter", server: "esm" },
      interpreterProfile: "relaxed",
    } as const;
    const page = "export default function App() { return <p>page</p>; }";
    const refused = deriveApplicationExecutionPlan({
      project: await derive({ "app/main.tsx": page }),
      defaults: split,
      ssr: true,
      renderingRoots: ["app/main.tsx"],
    });
    expect(refused).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          modulePath: "app/main.tsx",
          reason: "unsupported-projection",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              projection: "ssr",
              modulePath: "app/main.tsx",
              setting: "execution.defaultExecutor",
              value: "esm",
              directive: "use esm",
              replacement: expect.stringContaining("defaultExecutor"),
            }),
          },
        }),
      ],
    });
    expect(
      deriveApplicationExecutionPlan({
        project: await derive({ "app/main.tsx": `"use esm"; ${page}` }),
        defaults: split,
        ssr: true,
        renderingRoots: ["app/main.tsx"],
      }).ok,
    ).toBe(true);
    expect(
      deriveApplicationExecutionPlan({
        project: await derive({ "app/main.tsx": page }),
        defaults: split,
        ssr: false,
        renderingRoots: [],
      }).ok,
    ).toBe(true);
  });
});

/** Counts and spans by name while `run` executes (the `@karst/crypto/work` sink). */
async function observeWork<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly calls: ReadonlyMap<string, number> }> {
  const calls = new Map<string, number>();
  // A span counts its calls; a counter adds its amounts under `count:<name>`.
  const sink = {
    count: (name: string, amount: number) => {
      calls.set(`count:${name}`, (calls.get(`count:${name}`) ?? 0) + amount);
    },
    span: (name: string) => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
    },
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  try {
    return { value: await run(), calls };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

const interpreted = {
  ...DEFAULT_ADMISSION_CONFIGURATION_V1,
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
/** The prepared server NF record the producer registered for the image's record id. */
const issuedOf = (artifact: { readonly serverRecordId?: string }): IssuedServerRecord => {
  const issued = issuedServerRecordOf(artifact.serverRecordId!);
  if (issued === undefined)
    throw new Error("the producer registered no server NF record for the image");
  return issued;
};
const publish = (
  project: Awaited<ReturnType<typeof derive>>,
  carrier: string,
  effectsAnalysis?: true,
) =>
  buildPartitionedVersionArtifact({
    project,
    tenantId: "placement",
    profile,
    admissionConfiguration:
      effectsAnalysis === true ? interpreted : { ...interpreted, effectsAnalysis: false as const },
    base: {
      modulePath: carrier,
      imports: project.files.find((file) => file.path === carrier)!.imports,
    },
  });

describe("application server projection publication", () => {
  it("prepares the server projection's units once, cold, and never links or relinks", async () => {
    const project = await derive({
      "app/ops.ts":
        '"use server"; import { nativeValue } from "./native"; import { currentUser } from "karst/auth"; export async function load(n: number) { return nativeValue(n) + currentUser().id; }',
      "app/native.ts": '"use esm"; export function nativeValue(n: number) { return n; }',
    });
    const {
      value: { artifact, imageId },
      calls,
    } = await observeWork(async () => {
      const artifact = await publish(project, "app/ops.ts");
      return { artifact, imageId: await releaseImageIdOfArtifact(artifact) };
    });
    // Build plus image id: the image names the record by id and encodes no record.
    // The publisher's cold successor prepares each server unit once and the record once.
    expect(calls.get("count:service.interpreted.units-prepared.server")).toBe(1);
    expect(calls.get("nf.prepare-cold") ?? 0).toBe(0);
    expect(artifact.serverRecordId).toMatch(/^b3:/u);
    const { record } = issuedOf(artifact);
    expect(record.hostBindings.map((row) => row.slot)).toEqual(["app/ops.ts#currentUser"]);
    expect(record.externalTargets.map((row) => [row.slot, row.callAbi])).toEqual([
      ["app/ops.ts#nativeValue", "linked-call/1"],
    ]);
    // The prepared record and units stay with the publisher's claim selection and its issuer.
    const prepared = partitionedArtifactLinkedOwnerSelectionV1(artifact)!.nf!.prepared!;
    expect(prepared.id).toBe(artifact.serverRecordId);
    expect(issuedOf(artifact).recordBytes).toEqual(prepared.recordBytes);
    expect([...prepared.units.keys()]).toEqual(["app/ops.ts"]);
    expect(prepared.units.get("app/ops.ts")!.id).toBe(prepared.record.units[0]!.unitId);
    expect(JSON.stringify(prepared.record)).not.toContain("artifactDigest");
    // A copied artifact (no producer-retained state) names the same image.
    expect(await releaseImageIdOfArtifact({ ...artifact })).toBe(imageId);
  });

  it("re-analyzes only plain helpers: a server function missing from the callable analysis still refuses", async () => {
    const project = await derive(
      {
        "app/ops.ts":
          '"use server"; import { stamp } from "./native"; export async function load() { return stamp(); }',
        "app/native.ts": '"use esm"; export async function stamp() { "use server"; return 1; }',
      },
      true,
    );
    const analysis = project.serverCallableAnalysis!;
    expect(
      analysis.closures.some(
        (closure) =>
          closure.root.modulePath === "app/native.ts" && closure.root.localName === "stamp",
      ),
    ).toBe(true);
    await expect(publish(project, "app/ops.ts", true)).resolves.toBeDefined();
    const missing = {
      ...project,
      serverCallableAnalysis: {
        ...analysis,
        closures: analysis.closures.filter(
          (closure) => closure.root.modulePath !== "app/native.ts",
        ),
      },
    };
    const refused = await publish(missing, "app/ops.ts", true).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(NfPublicationError);
    expect((refused as NfPublicationError).diagnostics).toMatchObject([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
        modulePath: "app/native.ts",
        localName: "stamp",
      },
    ]);
  });

  // The analyzer cannot follow a hand-written iterator (KST_UNSUPPORTED_SOURCE_FORM). A called helper's summary reads
  // only that helper's closure, so a client component beside it is never analyzed.
  const handWritten =
    "for (const f of {[Symbol.iterator]() { return {next() { return {value: () => 1, done: false}; }}; }}) f();";
  it("summarizes a called plain ESM helper by its own closure, not its module's client code", async () => {
    const project = await derive({
      "app/ops.ts":
        '"use server"; import { helper } from "./lib"; export async function load() { return helper(); }',
      "app/lib.tsx": `"use esm"; export function helper() { return 7; } export function Widget() { ${handWritten} return <p>w</p>; }`,
    });
    const artifact = await publish(project, "app/ops.ts");
    expect(issuedOf(artifact).record.externalTargets.map((row) => [row.slot, row.callAbi])).toEqual(
      [["app/ops.ts#helper", "linked-call/1"]],
    );
  });

  // A helper called only from a server module's top-level code is in no derivation closure, so its
  // publication summary is its only analysis.
  it("refuses a called plain ESM helper whose own closure the analyzer cannot follow", async () => {
    const project = await derive(
      {
        "app/ops.ts":
          '"use server"; import { helper } from "./lib"; export const x = helper(); export async function load() { return 1; }',
        "app/lib.ts": `"use esm"; function inner() { ${handWritten} return 7; } export function helper() { return inner(); }`,
      },
      true,
    );
    const refused = await publish(project, "app/ops.ts", true).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(NfPublicationError);
    expect((refused as NfPublicationError).diagnostics).toMatchObject([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
        modulePath: "app/lib.ts",
        localName: "helper",
      },
    ]);
  });

  // A route that reads the value is charged what its initializer names, so derivation reaches it.
  it("refuses the same helper at derivation when a route reads its result", async () => {
    await expect(
      derive(
        {
          "app/ops.ts":
            '"use server"; import { helper } from "./lib"; const x = helper(); export async function load() { return x; }',
          "app/lib.ts": `"use esm"; function inner() { ${handWritten} return 7; } export function helper() { return inner(); }`,
        },
        true,
      ),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("hand-written iterator"),
    });
  });

  // The live value runs with analysis on: off mode admits an escaping one under the open authority.
  it("binds a plain ESM value live and refuses a component read by server code with its target", async () => {
    const value = await derive(
      {
        "app/ops.ts":
          '"use server"; import { PREFIX } from "./native"; export async function load() { return PREFIX + "x"; }',
        "app/native.ts": '"use esm"; export const PREFIX = "p:";',
      },
      true,
    );
    const artifact = await publish(value, "app/ops.ts", true);
    expect(issuedOf(artifact).record.externalTargets.map((row) => row.callAbi)).toEqual([
      "live-value/1",
    ]);
    // A live value that escapes may be called later; it has no call summary, so the effect projection refuses.
    const escaping = await derive(
      {
        "app/ops.ts":
          '"use server"; import { PREFIX } from "./native"; export async function load() { return PREFIX; }',
        "app/native.ts": '"use esm"; export const PREFIX = "p:";',
      },
      true,
    );
    const escaped = await publish(escaping, "app/ops.ts", true).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect((escaped as NfPublicationError).diagnostics).toMatchObject([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
        localName: "PREFIX",
        repair: {
          params: {
            failure: "missing-exact-external-summary",
            exportName: "PREFIX",
            callAbi: "live-value/1",
          },
        },
      },
    ]);
    // A component read refuses in both modes; this one runs with analysis off.
    const component = await derive({
      "app/ops.ts":
        '"use server"; import { Badge } from "./badge"; export async function load() { return typeof Badge; }',
      "app/badge.tsx": '"use esm"; export function Badge() { return <p>native</p>; }',
    });
    const refused = await publish(component, "app/ops.ts").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(NfPublicationError);
    expect((refused as NfPublicationError).diagnostics).toEqual([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        reason: "unsupported-external-binding",
        modulePath: "app/ops.ts",
        localName: "Badge",
        repair: {
          id: "choose-supported-execution-profile",
          params: {
            reason: "unsupported-external-binding",
            binding: "Badge",
            kind: "component",
            projection: "server",
            callee: "app/badge.tsx#Badge",
          },
        },
      },
    ]);
  });
});

const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const publishAt = (
  project: Awaited<ReturnType<typeof derive>>,
  carrier: string,
  effectsAnalysis?: true,
) =>
  buildPartitionedVersionArtifact({
    project,
    tenantId: "placement",
    profile,
    admissionConfiguration:
      effectsAnalysis === true ? interpreted : { ...interpreted, effectsAnalysis: false as const },
    base: {
      modulePath: carrier,
      imports: project.files.find((file) => file.path === carrier)!.imports,
      publication: { versionId: "units", carrierPath: carrier },
      serverOperations: project.serverOperations,
    },
  });
const preparedOf = (artifact: Awaited<ReturnType<typeof publish>>) =>
  partitionedArtifactLinkedOwnerSelectionV1(artifact)!.nf!.prepared!;
const OPS =
  '"use server"; import { nativeValue } from "./native"; import { currentUser } from "karst/auth"; export async function load(n: number) { return nativeValue(n) + currentUser().id; } export function ping() { return 1; }';
const NATIVE = '"use esm"; export function nativeValue(n: number) { return n; }';

describe("server units and record at the producer", () => {
  it("server units carry the interpreted route, entry and identity rows; the image names the record id and carries no interpreted route", async () => {
    const project = await derive(
      {
        "app/native.ts": NATIVE,
        "app/ops.ts":
          'import { nativeValue } from "./native"; import { currentUser } from "karst/auth"; export async function load(n: number) { "use server"; return nativeValue(n) + currentUser().id; } export function ping() { "use server"; return 1; }',
        "app/page.tsx":
          'import { load, ping } from "./ops"; export function Page() { return <button onClick={() => load(ping())}>go</button>; }',
      },
      // Analysis on: the route's capability roster below is the derived one.
      true,
    );
    const artifact = await publishAt(project, "app/ops.ts", true);
    const prepared = preparedOf(artifact);
    const server = prepared.units.get("app/ops.ts")!.unit.server!;
    // The interpreted routes are the server unit's rows (interpreted route metadata fields and the NF handler);
    // neither the image routes nor the module-only execution manifest carry them.
    expect(server.routes.map((route) => route.path)).toEqual([
      "app/ops.ts/load",
      "app/ops.ts/ping",
    ]);
    expect(
      artifact.routes.filter(
        (route) => route.path === "app/ops.ts/load" || route.path === "app/ops.ts/ping",
      ),
    ).toEqual([]);
    expect(server.routes.find((route) => route.path === "app/ops.ts/load")).toMatchObject({
      params: ["n"],
      projectionVersion: expect.any(Number),
      capabilityImports: [{ local: "currentUser" }],
    });
    const image = await computeReleaseImage(artifact);
    const { manifest: execution } = deriveServerExecutionManifest(
      artifact,
      image.layout,
      image.manifest,
      undefined,
      RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    );
    expect(execution.routes.map((route) => route.path)).not.toContain("app/ops.ts/load");
    expect(execution.routes.map((route) => route.path)).not.toContain("app/ops.ts/ping");
    // Entries are the record's, with the callable identities clients call them by.
    const issued = issuedOf(artifact);
    expect([...server.entries]).toEqual(
      issued.record.entries.map((entry) => ({
        entryId: entry.entryId,
        exportName: entry.exportName,
        serverReferenceId: project.nativeServerReferences!.references.find(
          (row) => row.callableId === entry.entryId,
        )?.serverReferenceId,
        operationVersion: artifact.serverOperations!.find((row) => row.callableId === entry.entryId)
          ?.operationVersion,
      })),
    );
    expect(server.entries.find((entry) => entry.entryId === "app/ops.ts#load")).toMatchObject({
      serverReferenceId: expect.any(String),
      operationVersion: expect.any(String),
    });
    const moduleId = artifact.canonicalProject!.files.find((file) => file.path === "app/ops.ts")!
      .module.id;
    expect(server.routes.map((route) => route.handler)).toEqual(
      issued.record.entries.map((entry) => ({
        partitionId: "nf",
        entryId: entry.entryId,
        id: `nf:decl:${entry.exportName}@${moduleId}`,
      })),
    );
    // The image commits the record by id; the record and units are not image files.
    expect(artifact.serverRecordId).toBe(prepared.id);
    expect(issued.id).toBe(prepared.id);
    expect((await releaseImageManifestOf(artifact)).entries).toContainEqual({
      key: SERVER_RECORD_ENTRY_KEY,
      digest: prepared.id,
    });
    expect(
      serializeServedArtifactLayout(artifact).some(
        (entry) => entry.key === SERVER_RECORD_ENTRY_KEY,
      ),
    ).toBe(false);
    // The analysis-only project holds the modules the server reads (the contributor projection:
    // the operation closure and the emitted ESM module), not the client-only page.
    const analyzed = artifact.canonicalProject!.files.map((file) => file.path);
    expect(analyzed).toEqual(["app/native.ts", "app/ops.ts"]);
    expect(analyzed).not.toContain("app/page.tsx");
    const root = await mkdtemp(join(tmpdir(), "karst-server-units-"));
    try {
      const store = new FsArtifactStore(root);
      const imageId = await store.publish(artifact);
      expect(imageId).toBe(await releaseImageIdOfArtifact(artifact));
      expect((await store.getImage(artifact.tenantId, artifact.v)).artifact.serverRecordId).toBe(
        prepared.id,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("an unrelated client edit keeps the server units' bytes", async () => {
    const files = {
      "app/ops.ts": OPS,
      "app/native.ts": NATIVE,
      "app/page.tsx": "export function Page() { return <p>one</p>; }",
      "app/badge.tsx": '"use esm"; export function Badge() { return <b>one</b>; }',
    };
    const before = preparedOf(await publishAt(await derive(files), "app/ops.ts"));
    const interpretedClient = preparedOf(
      await publishAt(
        await derive({ ...files, "app/page.tsx": "export function Page() { return <p>two</p>; }" }),
        "app/ops.ts",
      ),
    );
    expect(interpretedClient.units.get("app/ops.ts")!.bytes).toEqual(
      before.units.get("app/ops.ts")!.bytes,
    );
    // The server runs nothing of the client-only page: it has no server unit, so its edit keeps
    // the record.
    expect(before.units.has("app/page.tsx")).toBe(false);
    expect(interpretedClient.id).toBe(before.id);
    const esmClient = preparedOf(
      await publishAt(
        await derive({
          ...files,
          "app/badge.tsx": '"use esm"; export function Badge() { return <b>two</b>; }',
        }),
        "app/ops.ts",
      ),
    );
    expect([...esmClient.units].map(([path, unit]) => [path, unit.id])).toEqual(
      [...before.units].map(([path, unit]) => [path, unit.id]),
    );
    expect(esmClient.id).toBe(before.id);
  });

  it.each([
    ["on", true],
    ["off", undefined],
  ] as const)(
    "an ESM edit the interpreted entry does not reach keeps the server unit and record bytes, analysis %s",
    async (_mode, analysis) => {
      // `other` is served ESM code that no interpreted entry reaches; `nativeValue` is reached by `load`.
      const files = {
        "app/ops.ts": OPS,
        "app/native.ts": NATIVE,
        "app/other.ts": '"use server"; "use esm"; export async function other() { return 1; }',
        "app/schema.ts":
          'import { collection } from "karst/db"; export const task = collection("task", { title: { type: "text", required: true } });',
      };
      const before = preparedOf(
        await publishAt(await derive(files, analysis), "app/ops.ts", analysis),
      );
      const after = preparedOf(
        await publishAt(
          await derive(
            {
              ...files,
              "app/other.ts":
                '"use server"; "use esm"; import { currentUser } from "karst/auth"; export async function other() { return currentUser().id; }',
            },
            analysis,
          ),
          "app/ops.ts",
          analysis,
        ),
      );
      expect(after.units.get("app/ops.ts")!.bytes).toEqual(before.units.get("app/ops.ts")!.bytes);
      expect(after.recordBytes).toEqual(before.recordBytes);
      // A reached ESM callee whose effects change may change the entry's route envelope; off mode
      // gives every route the one open envelope.
      const reached = preparedOf(
        await publishAt(
          await derive(
            {
              ...files,
              "app/native.ts":
                '"use server"; "use esm"; import { drizzle } from "karst/db"; import { task } from "karst/db/schema"; export async function nativeValue(n: number) { return (await drizzle.select({ id: task.id }).from(task)).length + n; }',
            },
            analysis,
          ),
          "app/ops.ts",
          analysis,
        ),
      );
      const envelopeOf = (prepared: typeof before) =>
        prepared.units
          .get("app/ops.ts")!
          .unit.server!.routes.find((route) => route.path === "app/ops.ts/load")!.envelope;
      if (analysis) expect(envelopeOf(reached)).not.toEqual(envelopeOf(before));
      else expect(envelopeOf(reached)).toEqual(envelopeOf(before));
    },
  );

  it("the execution image id leaves interpreted code out of sei1; the record id changes", async () => {
    const publishBody = async (body: string) => {
      const artifact = await publishAt(
        await derive({ "app/ops.ts": OPS.replace("return 1;", body), "app/native.ts": NATIVE }),
        "app/ops.ts",
      );
      const image = await computeReleaseImage(artifact);
      const { imageId } = deriveServerExecutionManifest(
        artifact,
        image.layout,
        image.manifest,
        undefined,
        RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      );
      return { imageId, recordId: artifact.serverRecordId };
    };
    const one = await publishBody("return 1;");
    const two = await publishBody("return 2;");
    expect(two.imageId).toBe(one.imageId);
    expect(two.recordId).not.toBe(one.recordId);
  });
});

describe("application server producer inputs per module", () => {
  const files = {
    "app/native.tsx":
      '"use esm"; export function nativeValue(n: number) { return n; } export const PREFIX = "p:"; export function Panel() { return <p>native</p>; }',
    "app/ops.ts":
      'import { nativeValue, Panel } from "./native"; import { currentUser } from "karst/auth"; export async function load(n: number) { "use server"; return nativeValue(n) + currentUser().id; } export function view() { return Panel; }',
    "app/other.ts":
      'import { PREFIX } from "./native"; export async function ping() { "use server"; return PREFIX + "x"; }',
  };
  let projectPromise: ReturnType<typeof derive> | undefined;
  const setup = async () => {
    const project = await (projectPromise ??= derive(files));
    const selected = deriveApplicationExecutionPlan({
      project,
      defaults,
      ssr: false,
      renderingRoots: [],
    });
    if (!selected.ok) throw new Error("selection refused");
    const sourceModulePaths = selected.plan.modules
      .filter((row) => row.server === "interpreter")
      .map((row) => row.modulePath);
    return { project, sourceModulePaths };
  };

  it("reports one module's candidate bindings and unsupported targets", async () => {
    const { project, sourceModulePaths } = await setup();
    const facts = applicationServerBindingFactsOf(project);
    const ownedPaths = new Set(sourceModulePaths);
    const ops = applicationServerModuleCandidatesOf({
      facts,
      modulePath: "app/ops.ts",
      imports: project.files.find((file) => file.path === "app/ops.ts")!.imports,
      ownedPaths,
    });
    expect(ops.external.map((row) => [row.localSlot, row.callAbi])).toEqual([
      ["app/ops.ts#Panel", "linked-call/1"],
      ["app/ops.ts#nativeValue", "linked-call/1"],
    ]);
    expect(ops.environment.map((row) => [row.localSlot, row.bindingClass])).toEqual([
      ["app/ops.ts#currentUser", "capability"],
    ]);
    expect(ops.targets.get("app/ops.ts#nativeValue")).toEqual({ modulePath: "app/native.tsx" });
    expect([...ops.unsupported.keys()]).toEqual(["app/ops.ts#Panel"]);
  });

  it("binds one ESM export per module from its target's file alone", async () => {
    const { project } = await setup();
    const facts = applicationServerBindingFactsOf(project);
    expect(serverExternalBinding(facts, "app/native.tsx", "nativeValue")).toEqual({
      callAbi: "linked-call/1",
    });
    expect(serverExternalBinding(facts, "app/native.tsx", "PREFIX")).toEqual({
      callAbi: "live-value/1",
    });
    expect(serverExternalBinding(facts, "app/native.tsx", "Panel")).toEqual({
      refused: "component",
    });
    expect(serverExternalBinding(facts, "app/native.tsx", "Missing")).toEqual({
      refused: "declaration",
    });
    expect(serverExternalBinding(facts, "app/absent.ts", "x")).toEqual({ refused: "declaration" });
  });
});
