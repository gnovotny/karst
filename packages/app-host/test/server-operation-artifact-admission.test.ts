import { hashCanonicalId, hashContentBytes, uvarint } from "@karst/crypto";
/**
 * Host-side structural preview and selected-image admission of server-operation
 * artifact rows (KST_SERVER_OPERATION_ARTIFACT_MISMATCH). No daemon import. The synchronous preview re-derives
 * carrier-local facts; deep async admission owns project identity and execution.
 */
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderEffect } from "@karst/nf-effects";
import {
  entityStatementFromNorm,
  normalizeProjectModules,
  reifyServerFunctionTransport,
  projectExportRowsV1,
} from "@karst/nf-transform";
import { decode, encodeToString, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  bindNativeSolidDataOperationsPiecesV1,
  copyNativeSolidDataOperationsEntryV1,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsPiecesV1,
  nativeServerReferenceIdOf,
  releaseImageIdOf,
} from "@karst/atlas";
import { encodeTransportValue, type ServerCallableContract } from "@karst/server-operation";
import { projectShape } from "@karst/db/shape";
import { FsArtifactStore, IMAGE_POINTER_KEY, IMAGE_RECORD_KEY } from "../src/artifact-store.js";
import { releaseImageManifestOf, serializeServedArtifactLayout } from "../src/artifact-image.js";
import {
  admitPreviewArtifact,
  previewAdmissionOf,
  recordPreviewAdmission,
  type ArtifactAdmissionFailure,
  type ServerOperationArtifactRow,
  type VersionArtifact,
} from "../src/artifact.js";
import { ModuleExecutor } from "../src/module-executor.js";
import {
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  admitSelectedArtifactForServing,
  isAdmittedSelectedArtifact,
  releaseImageIdOfArtifact,
} from "../src/index.js";
import {
  selectedArtifactExecutionSlotOf,
  snapshotVersionArtifactForServing,
} from "../src/selected-artifact-admission.js";
import { serverModuleOutputPathOf } from "../src/server-module-artifact-digest.js";
import {
  NF_TEST_PROFILE,
  interpretedRecordOf,
  interpretedRoutesOf,
  nfArtifact,
} from "./fixtures/nf.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const TENANT = "tenant-operation-admission";
const PINS = { programId: "program:todo", activationId: "activation:1" } as const;
const NARROWING: readonly string[] = [
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
];
const EXECUTION = { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" } as const;
/** The interpreted fixture's producer pins `drizzle-orm`; serving names its installed material. */
const PACKAGE_MATERIAL = `b3:${"a".repeat(32)}`;

/** Opaque, stable stand-ins for the daemon's blake3 fingerprints. */
const V_DEAD = "b3:operation-version-dead";

/** A second component invoking the same callable — two positions, one callable. */

function childNamed(module: NormNode, name: string): NormNode {
  const node = module.children.find((child) => child.atoms[0] === name);
  if (node === undefined) throw new Error(`fixture module has no top-level ${name}`);
  return node;
}

const NO_EFFECTS = { direct: [], transitive: [] } as const;

const TEST_ENCODER = new TextEncoder();

function concatTestBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function testLengthPrefixed(value: string): Uint8Array {
  const bytes = TEST_ENCODER.encode(value);
  return concatTestBytes([uvarint(bytes.length), bytes]);
}

async function testOperationVersion(
  declarationId: string,
  contract: Omit<ServerCallableContract, "version">,
  reachableDeclarationIds: readonly string[],
  activationId: string = PINS.activationId,
): Promise<string> {
  const encoded = (value: unknown): string => {
    const result = encodeTransportValue(value);
    if (!result.ok) throw new Error(result.failure.reason);
    return result.encoded;
  };
  const fields = [
    declarationId,
    encoded(contract.args),
    encoded(contract.result),
    encoded(contract.effects),
    encoded(contract.authorization),
    contract.execution.vehicle,
    activationId,
    ...(reachableDeclarationIds.length === 0 ? [] : [encoded(reachableDeclarationIds)]),
  ];
  return hashContentBytes(
    concatTestBytes([
      testLengthPrefixed("server-operation-version-v1"),
      uvarint(fields.length),
      ...fields.map(testLengthPrefixed),
    ]),
  );
}

/**
 * `echo` calls a same-module helper and is invoked from another file. Interpreted (the default),
 * its route, effects and version are rows of the server NF record; `"use esm"` emits it as
 * a native module whose route and effects selected admission re-derives.
 */
async function selectedCrossFileOperationArtifact(
  executor: "interpreter" | "esm" = "interpreter",
): Promise<VersionArtifact> {
  const callEffect = renderEffect({
    kind: "calls",
    subject: "app/linked.tsx#helper",
    tier: "exact",
  });
  const base = await nfArtifact({
    v: "selected-cross-file-operation",
    tenantId: TENANT,
    effectsAnalysis: true,
    source: [
      ...(executor === "esm" ? ['"use esm";'] : []),
      'export async function echo(value: string): Promise<string> { "use server"; return helper(value); }',
      "function helper(value: string): string { return value; }",
      "",
    ].join("\n"),
    additionalSources: [
      {
        path: "app/main.tsx",
        source:
          'import { echo } from "./linked";\nexport function App() { void echo("x"); return <div />; }\n',
      },
      {
        path: "app/shell.tsx",
        source: "export function Shell() { return <div />; }\n",
      },
      // The fixture producer requires interpreted server code; an ESM `echo` keeps it elsewhere.
      ...(executor === "esm"
        ? [
            {
              path: "app/ping.tsx",
              source: 'export async function ping(): Promise<number> { "use server"; return 1; }\n',
            },
          ]
        : []),
    ],
    carrierPath: "app/shell.tsx",
  });
  const project = base.canonicalProject!;
  const declaring = project.files.find((file) => file.path === "app/linked.tsx")!.module;
  const declaration = childNamed(declaring, "echo");
  const helper = childNamed(declaring, "helper");
  const transport = reifyServerFunctionTransport(declaration)!;
  const contractWithoutVersion = {
    callableId: "app/linked.tsx#echo",
    meaning: "echo",
    args: transport.args,
    result: transport.result,
    effects: { direct: [callEffect], transitive: [] },
    authorization: { narrowing: NARROWING },
    execution: EXECUTION,
  } satisfies Omit<ServerCallableContract, "version">;
  const operationVersion = await testOperationVersion(declaration.id, contractWithoutVersion, [
    helper.id,
  ]);
  const row: ServerOperationArtifactRow<ServerCallableContract> = {
    capabilityImports: [],
    declarationId: declaration.id,
    callableId: "app/linked.tsx#echo",
    operationVersion,
    contract: { ...contractWithoutVersion, version: operationVersion },
    projection: { kind: "server-function-ref", callableId: "app/linked.tsx#echo" },
  };
  const serverReferenceId = nativeServerReferenceIdOf({
    callableId: row.callableId,
    callableVersion: row.operationVersion,
    transport: "operation",
    ...PINS,
  });
  return {
    ...base,
    serverOperations: [row],
    operationPins: PINS,
    nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact({
        revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
        serverReferences: [
          {
            serverReferenceId,
            transport: "operation",
            modulePath: "app/linked.tsx",
            declarationId: row.declarationId,
            exportName: "echo",
            callableId: row.callableId,
            callableVersion: row.operationVersion,
          },
        ],
        queries: [],
        actions: [],
        router: {
          rootRouteId: "root",
          routes: [
            {
              routeId: "root",
              pathContract: "/",
              children: [],
              preloadQueryUseSiteIds: [],
            },
          ],
        },
        routes: [{ routeId: "root", pathContract: "/" }],
        reads: [],
        activeView: [],
        exports: ["client", "server"].map((side) => ({
          modulePath: "app/linked.tsx",
          exportName: "echo",
          side: side as "client" | "server",
          projectionId: serverReferenceId,
        })),
      }),
    ),
  };
}

type RetainedClientCallableForm = "inline" | "named" | "factory" | "browser-ambient" | "collection";

/**
 * One compiled server operation sharing its canonical module with a retained
 * client callback. No callable-fact sidecar is serialized: selected admission
 * must reconstruct the exact occurrence ledger from the canonical project.
 */
async function selectedRetainedClientCallableArtifact(
  form: RetainedClientCallableForm,
): Promise<VersionArtifact> {
  const client =
    form === "collection"
      ? `export function App() { return <div />; }`
      : form === "inline"
        ? `function producer() { clientHits = clientHits + 1; }
export function App() {
  return <button onClick={() => { producer(); }}>Run</button>;
}`
        : form === "named"
          ? `function producer() { clientHits = clientHits + 1; }
export function App() {
  function handler() { producer(); }
  return <button onClick={handler}>Run</button>;
}`
          : form === "browser-ambient"
            ? `export function App() {
  return <button onClick={() => crypto.randomUUID()}>Run</button>;
}`
            : `function makeHandler() {
  return () => undefined;
}
const handler = makeHandler();
export function App() {
  return <button onClick={handler}>Run</button>;
}`;
  const invokesRetainedFactory = form === "factory";
  const normalized = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `import { collection as defineCollection } from "karst/db";
${form === "factory" || form === "collection" ? "" : "let clientHits = 0;\n"}
${form === "collection" ? `export const Task = defineCollection("task", { title: { type: "text", required: true } });` : ""}
${client}
export async function echo(value: string): Promise<string> {
  "use server";
  ${invokesRetainedFactory ? "makeHandler();" : ""}
  return value;
}
`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = normalized.files[0]!;
  const module = file.nf;
  const declaration = childNamed(module, "echo");
  const entities = module.children.flatMap((node) => {
    const statement = entityStatementFromNorm(node);
    return statement === null ? [] : [statement];
  });
  const shape = projectShape(entities);
  const transport = reifyServerFunctionTransport(declaration)!;
  const factoryEffects = {
    direct: ["calls app/main.tsx#makeHandler (exact)"],
    transitive: [],
  } as const;
  const effects = invokesRetainedFactory ? factoryEffects : NO_EFFECTS;
  const reachableDeclarationIds = invokesRetainedFactory
    ? [childNamed(module, "makeHandler").id]
    : [];
  const contractWithoutVersion = {
    callableId: "app/main.tsx#echo",
    meaning: "echo",
    args: transport.args,
    result: transport.result,
    effects,
    authorization: { narrowing: NARROWING },
    execution: EXECUTION,
  } satisfies Omit<ServerCallableContract, "version">;
  const operationVersion = await testOperationVersion(
    declaration.id,
    contractWithoutVersion,
    reachableDeclarationIds,
  );
  const row: ServerOperationArtifactRow<ServerCallableContract> = {
    capabilityImports: [],
    declarationId: declaration.id,
    callableId: "app/main.tsx#echo",
    operationVersion,
    contract: { ...contractWithoutVersion, version: operationVersion },
    projection: { kind: "server-function-ref", callableId: "app/main.tsx#echo" },
  };
  const serverReferenceId = nativeServerReferenceIdOf({
    callableId: row.callableId,
    callableVersion: row.operationVersion,
    transport: "operation",
    ...PINS,
  });
  const outputPath = serverModuleOutputPathOf(file.path);
  return {
    v: module.id,
    carrier: { path: file.path, moduleId: module.id },
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "app/main.tsx/echo",
        handler: {
          kind: "module",
          module: outputPath,
          export: "echo",
          id: "nf:decl:echo@app/main.tsx",
        },
        envelope: {
          name: "echo",
          effects: invokesRetainedFactory
            ? [{ kind: "calls", subject: "app/main.tsx#makeHandler", tier: "exact" }]
            : [],
        },
        capabilityImports: [],
        params: ["value"],
        projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
      },
    ],
    residue: [],
    serverModules: {
      [outputPath]: "export async function echo(value) { return value; }\n",
      "__karst/db-schema.js": "export {};\n",
    },
    serverPackages: [],
    serverTableEntities: Object.fromEntries(
      shape.physicalToEntity.map((row) => [row.physical, row.entity]),
    ),
    serverCollectionFacts: shape.collectionFacts,
    entities,
    nfProto: new TextEncoder().encode(encodeToString(module)),
    canonicalProject: {
      files: [{ path: file.path, module, imports: file.imports }],
      exports: projectExportRowsV1(normalized.files),
    },
    serverOperations: [row],
    operationPins: PINS,
    nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact({
        revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
        serverReferences: [
          {
            serverReferenceId,
            transport: "operation",
            modulePath: file.path,
            declarationId: row.declarationId,
            exportName: "echo",
            callableId: row.callableId,
            callableVersion: row.operationVersion,
          },
        ],
        queries: [],
        actions: [],
        router: {
          rootRouteId: "root",
          routes: [
            {
              routeId: "root",
              pathContract: "/",
              children: [],
              preloadQueryUseSiteIds: [],
            },
          ],
        },
        routes: [{ routeId: "root", pathContract: "/" }],
        reads: [],
        activeView: [],
        exports: ["client", "server"].map((side) => ({
          modulePath: file.path,
          exportName: "echo",
          side: side as "client" | "server",
          projectionId: serverReferenceId,
        })),
      }),
    ),
  };
}

interface Refusal {
  readonly token: string;
  readonly phase: string;
  readonly fault: string;
  readonly repairId: string;
  readonly message: string;
}

function refusals(v: VersionArtifact): readonly Refusal[] {
  return admitPreviewArtifact(v)
    .filter(
      (failure: ArtifactAdmissionFailure) =>
        failure.code === "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
    )
    .map((failure) => {
      // Registry convention 3: the payload rides under `repair.params`.
      const repair = (
        failure as {
          readonly repair: { readonly id: unknown; readonly params: Record<string, unknown> };
        }
      ).repair;
      return {
        token: failure.message.slice(0, failure.message.indexOf(":")),
        phase: String(repair.params["phase"]),
        fault: failure.fault,
        repairId: String(repair.id),
        message: failure.message,
      };
    });
}

const tokens = (v: VersionArtifact): readonly string[] =>
  refusals(v).map((failure) => failure.token);

/** Structural edit of one row, preserving order. */

describe("selected-image operation authority", () => {
  it("does not reclassify collection marker imports as selected runtime authority", async () => {
    // The collection declaration reads the marker, so it is a value binding in the manifest.
    const artifact = await selectedRetainedClientCallableArtifact("collection");
    expect(artifact.canonicalProject?.files[0]?.imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ specifier: "karst/db", imported: "collection" }),
      ]),
    );

    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    expect([...selected.operationCatalog.values()][0]?.capabilityImports).toEqual([]);
  });

  it("admits a collection declaration sharing a module with a server operation and client component", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("collection");
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["app/main.tsx#echo"]);
    expect(selected.artifact.entities).toEqual(artifact.entities);
  });

  it("refuses fabricated capability authority in a collection-bearing operation image", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("collection");
    const forged: VersionArtifact = {
      ...artifact,
      serverOperations: artifact.serverOperations!.map((row) => ({
        ...row,
        capabilityImports: [{ local: "defineCollection", path: ["db"] }],
      })),
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forged),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });
  });

  it.each(["inline", "named", "factory", "browser-ambient"] as const)(
    "independently reconstructs retained %s callable effects without a serialized fact sidecar",
    async (form) => {
      const artifact = await selectedRetainedClientCallableArtifact(form);
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      });

      expect([...selected.operationCatalog.keys()]).toEqual(["app/main.tsx#echo"]);
    },
  );

  it("changes the execution image when retained closure derivation changes server execution", async () => {
    const ordinaryArtifact = await selectedRetainedClientCallableArtifact("named");
    const closureArtifact = await selectedRetainedClientCallableArtifact("factory");
    const ordinary = await admitSelectedArtifactForServing({
      artifact: ordinaryArtifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(ordinaryArtifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    const closure = await admitSelectedArtifactForServing({
      artifact: closureArtifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(closureArtifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    const ordinarySlot = selectedArtifactExecutionSlotOf(ordinary);
    const closureSlot = selectedArtifactExecutionSlotOf(closure);

    expect(ordinarySlot?.artifact.serverModules).toEqual(closureSlot?.artifact.serverModules);
    expect(closureSlot?.serverExecutionManifest.routes[0]?.envelope.effects).toContainEqual({
      kind: "calls",
      subject: "app/main.tsx#makeHandler",
      tier: "exact",
    });
    expect(closureSlot?.serverExecutionImageId).not.toBe(ordinarySlot?.serverExecutionImageId);
  });

  it("refuses uniformly omitted retained factory effects and reachable declaration facts", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("factory");
    const row = artifact.serverOperations![0] as ServerOperationArtifactRow<ServerCallableContract>;
    const omittedContract = { ...row.contract, effects: NO_EFFECTS };
    const omittedVersion = await testOperationVersion(row.declarationId, omittedContract, []);
    const omittedReferenceId = nativeServerReferenceIdOf({
      callableId: row.callableId,
      callableVersion: omittedVersion,
      transport: "operation",
      ...PINS,
    });
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
    const forged: VersionArtifact = {
      ...artifact,
      routes: artifact.routes.map((route) => ({
        ...route,
        envelope: {
          ...route.envelope,
          effects: [],
        },
      })),
      serverOperations: [
        {
          ...row,
          operationVersion: omittedVersion,
          contract: { ...omittedContract, version: omittedVersion },
        },
      ],
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
        admitNativeSolidDataOperationsArtifact({
          ...native,
          serverReferences: native.serverReferences.map((reference) => ({
            ...reference,
            serverReferenceId: omittedReferenceId,
            callableVersion: omittedVersion,
          })),
          exports: native.exports.map((projection) => ({
            ...projection,
            projectionId: omittedReferenceId,
          })),
        }),
      ),
    };

    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forged),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("operation-row-forged"),
          repair: expect.objectContaining({
            id: "report-system-fault",
            params: expect.objectContaining({ phase: "rederive" }),
          }),
        }),
      ],
    });
  });

  it("reports missing selected authority pins as an identity-phase refusal", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    await expect(
      admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("operation-authority-pins-missing"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "identity" }),
          }),
        }),
      ],
    });
  });

  it("refuses a proxy before preview so it cannot hide duplicate entities", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const entity = {
      stmt: "entity" as const,
      name: "Task",
      fields: {},
    };
    const duplicated = { ...artifact, entities: [entity, entity] };
    let getCalls = 0;
    const discrepant = new Proxy(duplicated, {
      get(target, key, receiver) {
        getCalls += 1;
        if (key === "entities") return [];
        return Reflect.get(target, key, receiver);
      },
    });

    expect(admitPreviewArtifact(discrepant)).toEqual([]);
    getCalls = 0;
    await expect(
      admitSelectedArtifactForServing({
        artifact: discrepant,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(duplicated),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
    expect(getCalls).toBe(0);
  });

  it("reports accessor-bearing selected input as a shape-phase refusal", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const accessor = Object.defineProperty({ ...artifact }, "nfProto", {
      enumerable: true,
      get: () => artifact.nfProto,
    }) as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: accessor,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("refuses a Proxy-selected artifact without executing its ownKeys trap", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    let ownKeysCalls = 0;
    const hostile = new Proxy(artifact, {
      ownKeys() {
        ownKeysCalls += 1;
        throw new Error("selected artifact ownKeys trap executed");
      },
    });

    await expect(
      admitSelectedArtifactForServing({
        artifact: hostile,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
    expect(ownKeysCalls).toBe(0);
  });

  it("refuses a Proxy operation row as malformed without executing its traps", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    let traps = 0;
    const row = new Proxy(
      {},
      {
        isExtensible() {
          traps += 1;
          throw new Error("row isExtensible trap executed");
        },
        ownKeys() {
          traps += 1;
          throw new Error("row ownKeys trap executed");
        },
      },
    );
    // Admitting the genuine rows first records their parses; the Proxy row is not one of them.
    expect(tokens(artifact)).toEqual([]);
    expect(tokens({ ...artifact, serverOperations: [row] } as unknown as VersionArtifact)).toEqual([
      "operation-artifacts-malformed",
    ]);
    expect(traps).toBe(0);
  });

  it.each([
    ["callable", { escape: () => "uncommitted authority" }],
    ["data", { escape: { enabled: true } }],
  ])("refuses an extra uncommitted %s field", async (_label, extra) => {
    const artifact = await selectedCrossFileOperationArtifact();
    const malformed = { ...artifact, ...extra } as unknown as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("refuses callable values nested inside the artifact schema", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const malformed = {
      ...artifact,
      serverOperations: [{ ...artifact.serverOperations![0]!, escape: () => "nested authority" }],
    } as unknown as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it.each([
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["infinity", Number.POSITIVE_INFINITY],
    ["negative zero", -0],
    ["bigint", 1n],
    ["symbol", Symbol("uncommitted")],
  ])("refuses nested non-JSON %s values", async (_label, value) => {
    const artifact = await selectedCrossFileOperationArtifact();
    const malformed = {
      ...artifact,
      serverOperations: [{ ...artifact.serverOperations![0]!, uncommitted: value }],
    } as unknown as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("refuses a huge sparse array without walking its declared length", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const sparseRoutes: unknown[] = [];
    sparseRoutes.length = 0xffff_ffff;
    const malformed = {
      ...artifact,
      routes: sparseRoutes,
    } as unknown as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("admits only the bytes of a Uint8Array with a method accessor, without executing it", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const hostileBytes = artifact.nfProto.slice();
    let sliceCalls = 0;
    Object.defineProperty(hostileBytes, "slice", {
      enumerable: true,
      get() {
        sliceCalls += 1;
        throw new Error("nfProto slice accessor executed");
      },
    });

    await expect(
      admitSelectedArtifactForServing({
        artifact: { ...artifact, nfProto: hostileBytes },
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).resolves.toSatisfy(
      (selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>) => {
        // The snapshot copies element bytes through intrinsics, so the hostile key never reaches it.
        const retained = selectedArtifactExecutionSlotOf(selected)!.artifact.nfProto;
        return (
          Object.getPrototypeOf(retained) === Uint8Array.prototype &&
          !Object.hasOwn(retained, "slice") &&
          Buffer.from(retained).equals(Buffer.from(artifact.nfProto))
        );
      },
    );
    expect(sliceCalls).toBe(0);
  });

  it("admits only the bytes of a Uint8Array with a constructor accessor, without executing it", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const hostileBytes = artifact.nfProto.slice();
    let constructorCalls = 0;
    Object.defineProperty(hostileBytes, "constructor", {
      enumerable: true,
      get() {
        constructorCalls += 1;
        throw new Error("nfProto constructor accessor executed");
      },
    });

    await expect(
      admitSelectedArtifactForServing({
        artifact: { ...artifact, nfProto: hostileBytes },
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).resolves.toSatisfy(
      (selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>) => {
        // The snapshot copies element bytes through intrinsics, so the hostile key never reaches it.
        const retained = selectedArtifactExecutionSlotOf(selected)!.artifact.nfProto;
        return (
          Object.getPrototypeOf(retained) === Uint8Array.prototype &&
          !Object.hasOwn(retained, "constructor") &&
          Buffer.from(retained).equals(Buffer.from(artifact.nfProto))
        );
      },
    );
    expect(constructorCalls).toBe(0);
  });

  it("admits only the bytes of a Uint8Array with a species Proxy, without executing its get trap", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const hostileBytes = artifact.nfProto.slice();
    let speciesGetCalls = 0;
    const hostileConstructor = new Proxy(
      {},
      {
        get(target, key, receiver) {
          speciesGetCalls += 1;
          return Reflect.get(target, key, receiver);
        },
      },
    );
    Object.defineProperty(hostileBytes, "constructor", {
      enumerable: true,
      value: hostileConstructor,
    });

    await expect(
      admitSelectedArtifactForServing({
        artifact: { ...artifact, nfProto: hostileBytes },
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).resolves.toSatisfy(
      (selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>) => {
        // The snapshot copies element bytes through intrinsics, so the hostile key never reaches it.
        const retained = selectedArtifactExecutionSlotOf(selected)!.artifact.nfProto;
        return (
          Object.getPrototypeOf(retained) === Uint8Array.prototype &&
          !Object.hasOwn(retained, "constructor") &&
          Buffer.from(retained).equals(Buffer.from(artifact.nfProto))
        );
      },
    );
    expect(speciesGetCalls).toBe(0);
  });

  it("projects residue entries to their exact served fields", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const residue = [{ module: "legacy", source: "export const legacy = true;" }];
    const malformed = {
      ...artifact,
      residue: [{ ...residue[0]!, uncommitted: "ignored residue field" }],
    } as unknown as VersionArtifact;
    const canonical = { ...artifact, residue };
    const imageId = await releaseImageIdOfArtifact(canonical);
    expect(await releaseImageIdOfArtifact(malformed)).toBe(imageId);

    const retained = snapshotVersionArtifactForServing(malformed);

    expect(retained.residue).toEqual(residue);
    expect(await releaseImageIdOfArtifact(retained)).toBe(imageId);
  });

  it("detaches caller artifacts once and reuses its own retained snapshot", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const imageId = await releaseImageIdOfArtifact(artifact);
    const input = { ...artifact, nfProto: artifact.nfProto.slice() };

    const retained = snapshotVersionArtifactForServing(input);
    input.nfProto.fill(0xff);

    expect(retained).not.toBe(input);
    expect(retained.nfProto).not.toBe(input.nfProto);
    expect(await releaseImageIdOfArtifact(retained)).toBe(imageId);
    expect(snapshotVersionArtifactForServing(retained)).toBe(retained);
    expect(snapshotVersionArtifactForServing({ ...retained })).not.toBe(retained);

    // The snapshot copies only element bytes; named and symbol keys never reach it.
    const named = Object.assign(artifact.nfProto.slice(), { extra: 1 });
    const symbol = Symbol("extra");
    const symbolic = Object.assign(artifact.nfProto.slice(), { [symbol]: 1 });
    for (const nfProto of [named, symbolic]) {
      const closed = snapshotVersionArtifactForServing({ ...artifact, nfProto });
      expect(closed.nfProto).toEqual(artifact.nfProto);
      expect(Object.hasOwn(closed.nfProto, "extra")).toBe(false);
      expect(Object.hasOwn(closed.nfProto, symbol)).toBe(false);
    }
  });

  it("preserves immutable native Solid data-operation bytes through selected serving revalidation", async () => {
    const base = await selectedCrossFileOperationArtifact();
    const nativeSolidDataOperations = base.nativeSolidDataOperations;
    if (nativeSolidDataOperations === undefined) {
      throw new Error("selected fixture has no canonical native-data entry");
    }
    // A bare byte copy of the index carries no part closure; the owned copy keeps it bound.
    const artifact: VersionArtifact = {
      ...base,
      nativeSolidDataOperations: copyNativeSolidDataOperationsEntryV1(nativeSolidDataOperations),
    };
    const imageId = await releaseImageIdOfArtifact(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: imageId,
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    const retained = selectedArtifactExecutionSlotOf(selected)?.artifact;
    artifact.nativeSolidDataOperations!.fill(255);

    // The public view returns a fresh copy per read; the retained bytes are detached from the input.
    const exposed = selected.artifact.nativeSolidDataOperations!;
    expect(exposed).toEqual(nativeSolidDataOperations);
    exposed.fill(255);
    expect(selected.artifact.nativeSolidDataOperations).toEqual(nativeSolidDataOperations);
    expect(Reflect.set(selected.artifact, "nativeSolidDataOperations", new Uint8Array())).toBe(
      false,
    );
    expect(retained?.nativeSolidDataOperations).toEqual(nativeSolidDataOperations);
    expect(await releaseImageIdOfArtifact(retained!)).toBe(imageId);
  });

  it("refuses native server references when the executable operation catalog is absent", async () => {
    const base = await selectedCrossFileOperationArtifact();
    const {
      serverOperations: _serverOperations,
      operationPins: _operationPins,
      ...artifact
    } = base;
    const imageId = await releaseImageIdOfArtifact(artifact);

    await expect(
      admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: imageId,
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("operation-native-reference-missing"),
        }),
      ],
    });
  });

  it("checks selected membership without reading through a Proxy", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    let getCalls = 0;
    const hostile = new Proxy(selected, {
      get(target, key, receiver) {
        getCalls += 1;
        return Reflect.get(target, key, receiver);
      },
    });

    expect(isAdmittedSelectedArtifact(hostile)).toBe(false);
    expect(getCalls).toBe(0);
  });

  it("refuses an own __proto__ data field without installing it on the snapshot", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const malformed = Object.defineProperty({ ...artifact }, "__proto__", {
      enumerable: true,
      value: { escape: "uncommitted data" },
    }) as VersionArtifact;

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("turns a cloneable structural-admission throw into a shape-phase refusal", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const malformed = { ...artifact, entities: {} as never };

    await expect(
      admitSelectedArtifactForServing({
        artifact: malformed,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("selected-artifact-malformed"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "shape" }),
          }),
        }),
      ],
    });
  });

  it("admission refuses a self-consistent artifact whose operation pins name another activation", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const row = artifact.serverOperations![0] as ServerOperationArtifactRow<ServerCallableContract>;
    const forgedPins = { ...PINS, activationId: "activation:forged" };
    // Re-mint the version and every reference id under the forged pins so only the pin pair
    // disagrees with the host authority.
    const { version: _version, ...contractWithoutVersion } = row.contract;
    const forgedVersion = await testOperationVersion(
      row.declarationId,
      contractWithoutVersion,
      [
        childNamed(
          artifact.canonicalProject!.files.find((file) => file.path === "app/linked.tsx")!.module,
          "helper",
        ).id,
      ],
      forgedPins.activationId,
    );
    const forgedId = nativeServerReferenceIdOf({
      callableId: row.callableId,
      callableVersion: forgedVersion,
      transport: "operation",
      ...forgedPins,
    });
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
    const forged: VersionArtifact = {
      ...artifact,
      serverOperations: [
        {
          ...row,
          operationVersion: forgedVersion,
          contract: { ...row.contract, version: forgedVersion },
        },
      ],
      operationPins: forgedPins,
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
        admitNativeSolidDataOperationsArtifact({
          ...native,
          serverReferences: native.serverReferences.map((reference) => ({
            ...reference,
            serverReferenceId: forgedId,
            callableVersion: forgedVersion,
          })),
          exports: native.exports.map((projection) => ({ ...projection, projectionId: forgedId })),
        }),
      ),
    };
    expect(tokens(forged)).toEqual([]);
    const image = await releaseImageIdOfArtifact(forged);
    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: image,
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("operation-pins-mismatch"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "identity" }),
          }),
        }),
      ],
    });
  });

  it("preview requires operation pins exactly when the artifact carries operation rows", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    expect(tokens(artifact)).toEqual([]);
    const { operationPins: _operationPins, ...unpinned } = artifact;
    expect(tokens(unpinned)).toEqual(["operation-pins-required"]);
    expect(tokens({ ...artifact, operationPins: { ...PINS, activationId: "" } })).toEqual([
      "operation-pins-required",
    ]);
    expect(tokens({ ...artifact, serverOperations: [] })).toEqual(["operation-pins-unexpected"]);
    const { serverOperations: _serverOperations, ...rowless } = artifact;
    expect(tokens(rowless)).toEqual(["operation-pins-unexpected"]);
  });

  it("admits a carrier server function's direct data effects on the interpreted server", async () => {
    // BUGS #1404: an entry-module (carrier) `"use server"` function that reads the database.
    const relaxed = await nfArtifact({
      v: "carrier-data-effects",
      tenantId: TENANT,
      effectsAnalysis: true,
      serverOperations: true,
      source: [
        'import { collection, find } from "karst/db";',
        'const Customer = collection("customers", { name: { type: "text", required: true } });',
        "async function listCustomers() {",
        '  "use server";',
        '  return find({ collection: "customers", select: { id: true, name: true }, limit: null });',
        "}",
        "export function App() { void listCustomers(); return <div />; }",
        "",
      ].join("\n"),
    });
    const row = relaxed.serverOperations!.find(
      (candidate) => candidate.callableId === "app/linked.tsx#listCustomers",
    ) as ServerOperationArtifactRow<ServerCallableContract>;
    expect(row.contract.effects.direct).toContain("reads customers (exact)");
    expect(tokens(relaxed)).toEqual([]);
  });

  it("decodes the carrier NF once per text: equal text admits alike, changed text decodes again", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const copy = { ...artifact, nfProto: Uint8Array.from(artifact.nfProto) };
    expect(tokens(copy)).toEqual([]);
    const module = decode(new TextDecoder().decode(artifact.nfProto));
    const blockRoot = {
      ...artifact,
      nfProto: new TextEncoder().encode(encodeToString({ ...module, kind: "Block" })),
    };
    expect(refusals(blockRoot)).toEqual([
      expect.objectContaining({
        token: "operation-nf-decode-failed",
        phase: "decode",
        message: expect.stringContaining("artifact nfProto root is not a Module"),
      }),
    ]);
    expect(refusals({ ...artifact, nfProto: new Uint8Array([0, 1, 2, 255]) })).toEqual([
      expect.objectContaining({
        token: "operation-nf-decode-failed",
        message: expect.stringContaining("artifact nfProto is malformed or corrupt"),
      }),
    ]);
    expect(tokens(copy)).toEqual([]);
  });

  it("binds the decoded carrier root to the explicit carrier module id", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    expect(artifact.carrier?.moduleId).toBeDefined();
    expect(
      refusals({
        ...artifact,
        carrier: { ...artifact.carrier!, moduleId: `b3:${"9".repeat(64)}` },
      }),
    ).toEqual([
      expect.objectContaining({ token: "operation-artifact-version-stale", phase: "identity" }),
    ]);
  });

  /**
   * HRD-024. `admitPreviewArtifact` is synchronous and the one blake3 binding
   * (`hashContentBytes`) is async-only, so the fence cannot recompute the
   * version digest. Most fingerprint INPUTS are re-derived structurally
   * instead, so a digest rewritten uniformly across `row.operationVersion`,
   * `contract.version` and every invocation stays self-consistent ONLY together
   * with the residue in the next two rows. Closing this does NOT require the
   * fence to become async: `ServerHost.#materializeVersion` is already `async`.
   */
  it("admission recomputes the operation version fingerprint and refuses a uniformly rewritten digest", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const row = artifact.serverOperations![0]!;
    const forged = {
      ...artifact,
      serverOperations: [
        {
          ...row,
          operationVersion: V_DEAD,
          contract: { ...(row.contract as ServerCallableContract), version: V_DEAD },
        },
      ],
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forged),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });
  });

  /**
   * HRD-025, wholly external half. A legitimate cross-file row can ride a
   * third carrier that witnesses neither its declaration nor its invocation.
   * With only that carrier's NF, a self-consistent fabricated contract and
   * projection are indistinguishable from the legitimate row.
   */
  it("HRD-025 · admission re-derives the content of a wholly external row and refuses a fabricated contract and projection", async () => {
    const admitted = await selectedCrossFileOperationArtifact();
    const selectedId = await releaseImageIdOfArtifact(admitted);
    const selected = await admitSelectedArtifactForServing({
      artifact: admitted,
      authority: {
        releaseImageId: selectedId,
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["app/linked.tsx#echo"]);
    expect(selected.artifact.carrier?.path).toBe("app/shell.tsx");
    expect((selected.operationCatalog as Map<string, unknown>).set).toBeUndefined();
    let callbackMap: ReadonlyMap<string, unknown> | undefined;
    selected.operationCatalog.forEach((_value, _key, map) => {
      callbackMap = map;
    });
    expect((callbackMap as Map<string, unknown>).set).toBeUndefined();
    const selectedRow = selected.operationCatalog.get("app/linked.tsx#echo")!;
    expect(Object.isFrozen(selectedRow)).toBe(true);
    expect(Object.isFrozen(selectedRow.contract)).toBe(true);
    expect(Reflect.set(selectedRow.contract, "meaning", "mutated")).toBe(false);
    expect(selected.operationCatalog.get("app/linked.tsx#echo")!.contract.meaning).toBe("echo");
    const row = admitted.serverOperations![0] as ServerOperationArtifactRow<ServerCallableContract>;

    const fabricated = {
      ...admitted,
      serverOperations: [
        {
          ...row,
          contract: { ...row.contract, meaning: "ghost", result: { kind: "number" as const } },
        },
      ],
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: fabricated,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(fabricated),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });

    const masquerade = {
      ...admitted,
      serverOperations: [{ ...row, contract: { ...row.contract, meaning: "ghost" } }],
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: masquerade,
        authority: {
          releaseImageId: selectedId,
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" });

    expect(Reflect.set(row.contract, "meaning", "source-mutated")).toBe(true);
    expect(selected.operationCatalog.get("app/linked.tsx#echo")!.contract.meaning).toBe("echo");
  });

  it("exposes detached NF and immutable asset data without drifting selected identity or operation authority", async () => {
    const base = await selectedCrossFileOperationArtifact();
    const assetBytes = Buffer.from('{"immutable":true}', "utf8");
    const artifact: VersionArtifact = {
      ...base,
      assets: [
        {
          path: "immutable.json",
          contentType: "application/json",
          bytesBase64: assetBytes.toString("base64"),
          contentId: hashCanonicalId("b3:", assetBytes),
        },
      ],
    };
    const imageId = await releaseImageIdOfArtifact(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: imageId,
        artifactPins: PINS,
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    const nfBefore = [...selected.artifact.nfProto];
    const catalogBefore = [...selected.operationCatalog.entries()];
    const assetBefore = selected.artifact.assets![0]!.bytesBase64;

    expect(Object.isFrozen(selected.artifact)).toBe(true);
    expect(selected.artifact.serverRecordId).toBe(artifact.serverRecordId);
    // Bytes cannot be frozen: each read is a fresh copy, detached from the caller's artifact and
    // from the retained snapshot.
    expect(selected.artifact.nfProto).toBeInstanceOf(Uint8Array);
    expect(selected.artifact.nfProto).not.toBe(selected.artifact.nfProto);
    selected.artifact.nfProto[0] = (selected.artifact.nfProto[0] ?? 0) ^ 0xff;
    artifact.nfProto[0] = (artifact.nfProto[0] ?? 0) ^ 0xff;
    expect(Object.isFrozen(selected.artifact.assets)).toBe(true);
    expect(Object.isFrozen(selected.artifact.assets![0]!)).toBe(true);
    expect(Reflect.set(selected.artifact.assets![0]!, "bytesBase64", "mutated")).toBe(false);

    expect([...selected.artifact.nfProto]).toEqual(nfBefore);
    expect(selected.artifact.assets![0]!.bytesBase64).toBe(assetBefore);
    expect(selected.releaseImageId).toBe(imageId);
    expect([...selected.operationCatalog.entries()]).toEqual(catalogBefore);
    expect(await releaseImageIdOfArtifact({ ...selected.artifact } as VersionArtifact)).toBe(
      imageId,
    );
  });

  it("refuses a store read whose server module bytes the read artifact cannot reproduce", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("named");
    const artifactRoot = await mkdtemp(join(tmpdir(), "karst-selected-operation-"));
    try {
      const store = new FsArtifactStore(artifactRoot);
      const publishedId = await store.publish(artifact);
      // A consistent image whose module is invalid UTF-8: the store reads it lossily into a string.
      const key = "serverModules/__karst/db-schema.js";
      const layout = serializeServedArtifactLayout(artifact).map((entry) =>
        entry.key === key ? { key, bytes: Uint8Array.of(0xff) } : entry,
      );
      const manifest = await releaseImageManifestOf(artifact, layout);
      const id = await releaseImageIdOf(manifest);
      const versionDir = join(artifactRoot, TENANT, artifact.v);
      await cp(join(versionDir, "images", publishedId), join(versionDir, "images", id), {
        recursive: true,
      });
      await writeFile(join(versionDir, "images", id, key), Uint8Array.of(0xff));
      await writeFile(
        join(versionDir, "images", id, IMAGE_RECORD_KEY),
        JSON.stringify({ releaseImageId: id, manifest }),
      );
      await writeFile(join(versionDir, IMAGE_POINTER_KEY), id);
      const read = await store.getImage(TENANT, artifact.v);
      expect(read.releaseImageId).toBe(id);
      await expect(
        admitSelectedArtifactForServing({
          artifact: read.artifact,
          authority: { releaseImageId: read.releaseImageId, artifactPins: PINS },
        }),
      ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" });
    } finally {
      await rm(artifactRoot, { recursive: true, force: true });
    }
  });

  it("installs the retained admitted interpreted record after the selected store image is replaced", async () => {
    const artifact = await selectedCrossFileOperationArtifact();
    const artifactRoot = await mkdtemp(join(tmpdir(), "karst-selected-operation-"));
    const selectedStore = new FsArtifactStore(artifactRoot);
    const imageId = await selectedStore.publish(artifact);
    const executor = new ModuleExecutor({
      artifactRoot,
      tenantId: TENANT,
      deadlineMs: 2_000,
    });
    try {
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: imageId,
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      });
      const nfBefore = [...selected.artifact.nfProto];
      selected.artifact.nfProto.fill(0xff);
      expect([...selected.artifact.nfProto]).toEqual(nfBefore);
      for (const key of ["routes.json", "nf.bin"]) {
        await writeFile(
          join(artifactRoot, TENANT, artifact.v, "images", imageId, key),
          "unqualified replacement",
        );
      }
      const interpreted = interpretedRecordOf(artifact)!;
      const disposition = await executor.activateVersion(
        imageId,
        artifact.serverModules,
        [...artifact.routes, ...interpretedRoutesOf(artifact)],
        artifact.serverPackages,
        artifact.v,
        interpreted,
        selected,
      );
      expect(disposition).toMatchObject({ kind: "created" });
      expect(disposition).toHaveProperty("interpreterInstanceId");
    } finally {
      await executor.disposeAll();
      await rm(artifactRoot, { recursive: true, force: true });
    }
  });

  it("refuses an interpreted record whose relaxed interpreter ABI differs at install (KST_EXECUTION_PROFILE_UNSUPPORTED)", async () => {
    // The producer refuses a foreign ABI at publish; the Worker install refuses a record whose
    // relaxed profile names an interpreter ABI other than the one it runs.
    const artifact = await nfArtifact({
      v: "interpreted-profile-mismatch",
      tenantId: TENANT,
      source:
        'export async function echo(value: string): Promise<string> { "use server"; return value; }\n',
    });
    const issued = interpretedRecordOf(artifact)!;
    expect(issued.record.profile.relaxed.interpreterAbi).toBe(NF_TEST_PROFILE.interpreterAbi);
    const interpreted = {
      ...issued,
      record: {
        ...issued.record,
        profile: {
          ...issued.record.profile,
          relaxed: { ...issued.record.profile.relaxed, interpreterAbi: "interpreter/0" },
        },
      },
    };
    const artifactRoot = await mkdtemp(join(tmpdir(), "karst-interpreted-profile-"));
    const imageId = await new FsArtifactStore(artifactRoot).publish(artifact);
    const executor = new ModuleExecutor({ artifactRoot, tenantId: TENANT, deadlineMs: 2_000 });
    try {
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: PACKAGE_MATERIAL },
      });
      await expect(
        executor.activateVersion(
          imageId,
          artifact.serverModules,
          [...artifact.routes, ...interpretedRoutesOf(artifact)],
          artifact.serverPackages,
          artifact.v,
          interpreted,
          selected,
        ),
      ).rejects.toMatchObject({
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        reason: "profile-descriptor-mismatch",
      });
    } finally {
      await executor.disposeAll();
      await rm(artifactRoot, { recursive: true, force: true });
    }
  });

  it("HRD-026 · admission re-derives cross-file calls and transitive effects and refuses a forged `calls `-prefixed entry", async () => {
    // Native operations only: an interpreted operation's effects are issuer facts of its record.
    const admitted = await selectedCrossFileOperationArtifact("esm");
    expect(Object.keys(admitted.serverModules ?? {})).toContain(
      serverModuleOutputPathOf("app/linked.tsx"),
    );
    await expect(
      admitSelectedArtifactForServing({
        artifact: admitted,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(admitted),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).resolves.toMatchObject({ releaseImageId: await releaseImageIdOfArtifact(admitted) });
    const row = admitted.serverOperations![0] as ServerOperationArtifactRow<ServerCallableContract>;
    const forged = {
      ...admitted,
      serverOperations: [
        {
          ...row,
          contract: {
            ...row.contract,
            effects: {
              direct: ["calls no-such-callable (exact)"],
              transitive: ["reads secret (exact)"],
            },
          },
        },
      ],
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: forged,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forged),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({ message: expect.stringContaining("operation-row-forged") }),
      ],
    });
  });

  /** HRD-027 operation half: wire v2 makes same-carrier exportedness witnessable. */

  /**
   * HRD-267 remains filed for the surviving structural-preview operation path.
   * Selected-image admission independently binds executable native authority.
   */
});

/**
 * The project-service child admits a successor bound to the issuer's signed digest. Its
 * operation rows, effects, versions and route authority are the issuer's data and are not
 * re-derived; the store-path refusals above keep the re-derivation. Pins, bindings and image
 * identity are host values or selection identity and are still checked.
 */
describe("signed successor operation authority", () => {
  /** Deeply freeze plain data; byte arrays cannot be frozen and stay as they are. */
  function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
    for (const child of Object.values(value)) deepFreeze(child);
    return Object.freeze(value);
  }

  /** The signed decoder's record: preview-admitted as issuer-signed data, by exact object. */
  function issuerSigned(artifact: VersionArtifact): VersionArtifact {
    const signed = structuredClone(artifact);
    // The signed decoder binds the cloned native index to its declared part closure.
    if (artifact.nativeSolidDataOperations !== undefined) {
      bindNativeSolidDataOperationsPiecesV1(
        signed.nativeSolidDataOperations!,
        nativeSolidDataOperationsPiecesV1(artifact.nativeSolidDataOperations),
      );
    }
    deepFreeze(signed);
    recordPreviewAdmission(signed, "issuer-signed");
    expect(previewAdmissionOf(signed)).toBe("issuer-signed");
    return signed;
  }

  async function analyses(admit: () => Promise<unknown>): Promise<number> {
    let count = 0;
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: () => undefined,
      span: (name: string) => {
        if (name === "server-host.analyze-project-callables") count += 1;
      },
      mark: () => undefined,
    };
    try {
      await admit();
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    return count;
  }

  it("admits issuer-derived operation facts without re-analyzing the project", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("factory");
    const signed = issuerSigned(artifact);
    let selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>> | undefined;
    expect(
      await analyses(async () => {
        selected = await admitSelectedArtifactForServing({
          artifact: signed,
          authority: { releaseImageId: await releaseImageIdOfArtifact(signed), artifactPins: PINS },
        });
      }),
    ).toBe(0);
    expect([...selected!.operationCatalog.keys()]).toEqual(["app/main.tsx#echo"]);
    expect(
      await analyses(() =>
        admitSelectedArtifactForServing({
          artifact: { ...artifact },
          authority: { releaseImageId: selected!.releaseImageId, artifactPins: PINS },
        }),
      ),
    ).toBeGreaterThan(0);
  });

  it("keeps the artifact-pin, route binding and image identity checks", async () => {
    const artifact = await selectedRetainedClientCallableArtifact("named");
    const pinned = issuerSigned({
      ...artifact,
      operationPins: { ...PINS, activationId: "activation:other" },
    });
    await expect(
      admitSelectedArtifactForServing({
        artifact: pinned,
        authority: { releaseImageId: await releaseImageIdOfArtifact(pinned), artifactPins: PINS },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({ message: expect.stringContaining("operation-pins-mismatch") }),
      ],
    });
    const rebound = issuerSigned({
      ...artifact,
      routes: artifact.routes.map((route) => ({
        ...route,
        handler: { ...route.handler, export: "other" } as typeof route.handler,
      })),
    });
    await expect(
      admitSelectedArtifactForServing({
        artifact: rebound,
        authority: { releaseImageId: await releaseImageIdOfArtifact(rebound), artifactPins: PINS },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({ message: expect.stringContaining("operation-row-forged") }),
      ],
    });
    const signed = issuerSigned(artifact);
    await expect(
      admitSelectedArtifactForServing({
        artifact: signed,
        authority: { releaseImageId: await releaseImageIdOfArtifact(rebound), artifactPins: PINS },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" });
  });
});
