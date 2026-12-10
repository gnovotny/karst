import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId, hashContentBytes } from "@karst/crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsControl = vi.hoisted(() => ({
  installCollisionBeforeLink: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (
      oldPath: Parameters<typeof actual.link>[0],
      newPath: Parameters<typeof actual.link>[1],
    ) => {
      const source = String(oldPath);
      const physicalSource = fsControl.installCollisionBeforeLink
        ? await actual.realpath(source)
        : source;
      if (
        fsControl.installCollisionBeforeLink &&
        physicalSource.includes("/images/") &&
        String(newPath).endsWith("/routes.json")
      ) {
        fsControl.installCollisionBeforeLink = false;
        await actual.copyFile(source, String(newPath));
        await actual.appendFile(String(newPath), "torn");
        throw Object.assign(new Error("simulated same-image link collision"), { code: "EEXIST" });
      }
      return actual.link(oldPath, newPath);
    },
  };
});
import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";
import {
  UI_ARTIFACT_ENTRY_KEY,
  UI_ARTIFACT_PIECE_PREFIX,
  admitUiPlanV1,
  authoredSiteRoster,
  encodeUiArtifactV1,
  decodeUiArtifactV1,
  nativeSolidDataOperationsEntryDigestV1,
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsPieceEntryKeyV1,
  releaseImageIdOf,
  clientModuleUrl,
} from "@karst/atlas";
import type { Signature } from "@karst/nf-effects";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import { projectShape } from "@karst/db/shape";
import type { NfProjectEnvelope } from "@karst/nf-core";
import {
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  ArtifactImageError,
  FsArtifactStore,
  IMAGE_POINTER_KEY,
  IMAGE_RECORD_KEY,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  SERVED_ARTIFACT_LAYOUT_ABI,
  releaseImageIdOfArtifact,
  releaseImageManifestOf,
  serializeServedArtifactLayout,
  type AssetEntry,
  type VersionArtifact,
} from "@karst/app-host";
import { decodeServedManifest } from "../src/served-manifest-pieces.js";
import * as artifactImage from "../src/artifact-image.js";
import {
  snapshotVersionArtifactForServing,
  versionArtifactReadViewForServing,
} from "../src/selected-artifact-admission.js";

import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const sig = (name: string): Signature => ({ name, effects: [] });

const DEFAULT_ROUTES: VersionArtifact["routes"] = [
  {
    path: "tasks:add",
    handler: { kind: "module", module: "app/main.js", export: "add", id: "nf:decl:add@module-id" },
    envelope: sig("tasks:add"),
  },
  {
    path: "tasks:list",
    handler: {
      kind: "module",
      module: "app/main.js",
      export: "list",
      id: "nf:decl:list@module-id",
    },
    envelope: sig("tasks:list"),
    argsSchema: {
      type: "object",
      properties: { cursor: { type: "string" } },
      required: ["cursor"],
    },
  },
];

/** The server-module projection the default module routes name. */
const DEFAULT_SERVER_PROJECTION = {
  serverModules: { "app/main.js": "export const add = () => 1;\nexport const list = () => [];\n" },
  serverPackages: [],
  serverTableEntities: {},
} satisfies Partial<VersionArtifact>;

function fixture(overrides: Partial<VersionArtifact> = {}): VersionArtifact {
  const routes = overrides.routes ?? DEFAULT_ROUTES;
  const defaultProjection =
    !("serverModules" in overrides) && routes.some((route) => route.handler.kind === "module");
  return {
    v: "blake3-abc123",
    tenantId: "tenant-a",
    emitterAbi: TEST_EMITTER_ABI,
    routes: DEFAULT_ROUTES,
    residue: [],
    nfProto: new Uint8Array([0, 1, 2, 3, 255, 128, 64]),
    ...(defaultProjection ? DEFAULT_SERVER_PROJECTION : {}),
    ...(defaultProjection || overrides.serverModules !== undefined
      ? { serverCollectionFacts: projectShape([]).collectionFacts }
      : {}),
    ...overrides,
  };
}

function nativeEntry(path = "/"): Uint8Array {
  return nativeSolidDataOperationsEntryBytesOf(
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
        routes: [{ routeId: "root", pathContract: path, children: [], preloadQueryUseSiteIds: [] }],
      },
      routes: [{ routeId: "root", pathContract: path }],
    }),
  );
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-artifact-"));
});

afterEach(async () => {
  fsControl.installCollisionBeforeLink = false;
  await rm(root, { recursive: true, force: true });
});

describe("FsArtifactStore round-trip", () => {
  it("round-trips nested server modules, package links, module routes, and capability aliases", async () => {
    const artifact = fixture({
      emitterAbi: "server-module-emitter/2",
      routes: [
        {
          path: "loadTask",
          handler: {
            kind: "module",
            module: "app/main.js",
            export: "loadTask",
            id: "nf:decl:loadTask@module-id",
          },
          envelope: sig("loadTask"),
          capabilityImports: [{ local: "Store", path: ["db"] }],
          tableImports: [{ local: "tasks", entity: "Task" }],
          drizzleOperatorImports: [{ local: "equals", operator: "eq" }],
        },
      ],
      residue: [],
      serverModules: {
        "app/main.js":
          'import { helper } from "./nested/helper.js";\nexport const loadTask = helper;\n',
        "app/nested/helper.js": "export const helper = 1;\n",
        "__karst/capabilities/db.js":
          'import { createDatabase } from "../runtime.js";\nexport const DB = createDatabase(["db"]);\n',
      },
      serverPackages: ["drizzle-orm", "zod"],
      serverPackageIdentity: "test-dependency-state",
      serverTableEntities: {
        "public.user": "User",
        "public.task": "Task",
      },
    });
    const store = new FsArtifactStore(root);

    const imageId = await store.publish(artifact);

    await expect(store.get(artifact.tenantId, artifact.v)).resolves.toEqual(artifact);
    const imageRoot = join(root, artifact.tenantId, artifact.v, "images", imageId);
    await expect(
      readFile(join(imageRoot, "serverModules", "app", "nested", "helper.js"), "utf8"),
    ).resolves.toBe(artifact.serverModules!["app/nested/helper.js"]);
    expect((await store.get(artifact.tenantId, artifact.v)).serverTableEntities).toEqual({
      "public.task": "Task",
      "public.user": "User",
    });
    expect(
      await releaseImageIdOfArtifact({
        ...artifact,
        serverTableEntities: { ...artifact.serverTableEntities, "public.task": "WorkItem" },
      }),
    ).not.toBe(imageId);
    const routesManifest = JSON.parse(await readFile(join(imageRoot, "routes.json"), "utf8")) as {
      serverTableEntities: Record<string, string>;
    };
    expect(Object.keys(routesManifest.serverTableEntities)).toEqual(["public.task", "public.user"]);
    const layoutKeys = serializeServedArtifactLayout(artifact).map(({ key }) => key);
    expect(layoutKeys).toEqual([
      "routes.json",
      "nf.bin",
      "serverModules/__karst/capabilities/db.js",
      "serverModules/app/main.js",
      "serverModules/app/nested/helper.js",
      ...layoutKeys.filter((key) => key.startsWith("manifest-parts/")),
    ]);
    expect(layoutKeys.filter((key) => key.startsWith("manifest-parts/"))).toHaveLength(1);
  });

  it("retains served owner bodies and refuses missing or substituted pieces on cold restart", async () => {
    const routes = Array.from({ length: 32 }, (_, index) =>
      Object.freeze({
        path: `owner-${index}`,
        handler: Object.freeze({
          kind: "module" as const,
          module: "app/main.js",
          export: "add",
          id: `owner-${index}`,
        }),
        envelope: Object.freeze({ name: `owner-${index}`, effects: Object.freeze([]) }),
      }),
    );
    const artifact = fixture({ routes });
    const first = serializeServedArtifactLayout(artifact);
    await releaseImageManifestOf(artifact, first);
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const next = { ...artifact, v: "next", routes: [...routes] };
      const layout = serializeServedArtifactLayout(next);
      await releaseImageManifestOf(next, layout);
      expect(counts.get("server-host.artifact-piece-encode.bytes") ?? 0).toBe(0);
      expect(counts.get("server-host.artifact-blob-hash.bytes") ?? 0).toBe(0);
      const index = layout.find((entry) => entry.key === "routes.json")!;
      expect(counts.get("server-host.entry-blake3.bytes")).toBe(index.bytes.length);
      for (const entry of layout.filter((entry) => entry.key.startsWith("manifest-parts/"))) {
        expect(entry.bytes).toBe(first.find((prior) => prior.key === entry.key)!.bytes);
      }
    } finally {
      delete global.__karstWorkSinkV1;
    }
    const changed = serializeServedArtifactLayout({
      ...artifact,
      routes: routes.map((route, index) => (index === 4 ? { ...route, path: "changed" } : route)),
    });
    expect(
      changed.filter(
        (entry) =>
          entry.key.startsWith("manifest-parts/") &&
          !first.some((prior) => prior.key === entry.key),
      ),
    ).toHaveLength(1);
    const store = new FsArtifactStore(root);
    const imageId = await store.publish(artifact);
    expect(await new FsArtifactStore(root).get(artifact.tenantId, artifact.v)).toEqual(artifact);
    const part = first.find((entry) => entry.key.startsWith("manifest-parts/"))!;
    const path = join(root, artifact.tenantId, artifact.v, "images", imageId, part.key);
    await writeFile(path, "substituted");
    await expect(
      new FsArtifactStore(root).get(artifact.tenantId, artifact.v),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
    await rm(path);
    await expect(
      new FsArtifactStore(root).get(artifact.tenantId, artifact.v),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
    expect(
      await readFile(join(root, artifact.tenantId, artifact.v, IMAGE_POINTER_KEY), "utf8"),
    ).toBe(imageId);
  });

  it("preserves the explicit carrier independently from the served image version", async () => {
    const artifact = fixture({
      v: `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      carrier: {
        path: "app/main.tsx",
        moduleId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      },
    });
    const store = new FsArtifactStore(root);

    await store.publish(artifact);

    await expect(store.get(artifact.tenantId, artifact.v)).resolves.toMatchObject({
      v: artifact.v,
      carrier: artifact.carrier,
    });
  });

  it("pins optional manifest fields as absent, empty, and populated in the canonical piece index", async () => {
    const absent = fixture({
      v: "layout-optionals",
      routes: [],
      residue: [],
      nfProto: new Uint8Array([9]),
    });
    const empty = fixture({
      ...absent,
      assets: [],
      entities: [],
      serverOperations: [],
      nativeSolidDataOperations: nativeEntry(),
    });
    const populated = fixture({
      ...absent,
      assets: [
        {
          path: "index.html",
          contentType: "text/html",
          bytesBase64: "PGgxPkhlbGxvPC9oMT4=",
          contentId: hashCanonicalId("b3:", Buffer.from("PGgxPkhlbGxvPC9oMT4=", "base64")),
        },
      ],
      entities: [
        {
          stmt: "entity",
          name: "Task",
          fields: { title: { type: { kind: "string" } } },
        },
      ],
      serverOperations: [
        {
          capabilityImports: [],
          declarationId: "operation-decl",
          callableId: "createTask",
          operationVersion: "operation-v1",
          contract: { kind: "operation-contract" },
          projection: {
            kind: "server-function-ref",
            callableId: "createTask",
          },
        },
      ],
      operationPins: { programId: "program:layout", activationId: "activation:layout" },
      nativeSolidDataOperations: nativeEntry("/tasks"),
    });
    for (const artifact of [absent, empty, populated]) {
      const layout = serializeServedArtifactLayout(artifact);
      const routes = layout.find(({ key }) => key === "routes.json")!;
      const raw = JSON.parse(new TextDecoder().decode(routes.bytes));
      expect(Object.keys(raw)).toEqual(Object.keys(raw).sort());
      const decoded = (
        await decodeServedManifest(
          routes.bytes,
          async (key) => layout.find((entry) => entry.key === key)!.bytes,
        )
      ).value as Record<string, unknown>;
      for (const field of ["entities", "serverOperations"] as const) {
        expect(decoded[field]).toEqual(artifact[field]);
        expect(Object.hasOwn(raw, field)).toBe(Object.hasOwn(artifact, field));
        for (const row of raw[field] ?? []) expect(Object.keys(row)).toEqual(["$piece"]);
      }
      expect(raw.operationPins).toEqual(artifact.operationPins);
      const native = serializeServedArtifactLayout(artifact).find(
        ({ key }) => key === NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
      );
      expect(native?.bytes).toEqual(
        artifact.nativeSolidDataOperations === undefined
          ? undefined
          : Uint8Array.from(artifact.nativeSolidDataOperations),
      );
    }
  });

  it("preserves an absent argsSchema as absent (not null)", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    await store.publish(a);
    const got = await store.get(a.tenantId, a.v);
    expect("argsSchema" in got.routes[0]).toBe(false);
    expect(got.routes[1].argsSchema).toEqual({
      type: "object",
      properties: { cursor: { type: "string" } },
      required: ["cursor"],
    });
  });

  it("round-trips projection metadata while preserving absent route keys", async () => {
    const store = new FsArtifactStore(root);
    const base = fixture();
    const a = fixture({
      routes: [
        base.routes[0]!,
        {
          ...base.routes[1]!,
          params: ["cursor", "limit"],
          projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
        },
      ],
    });
    await store.publish(a);
    const got = await store.get(a.tenantId, a.v);

    expect("params" in got.routes[0]!).toBe(false);
    expect("projectionVersion" in got.routes[0]!).toBe(false);
    expect(got.routes[1]!.params).toEqual(["cursor", "limit"]);
    expect(got.routes[1]!.projectionVersion).toBe(AUTHORED_ARGUMENT_PROJECTION_VERSION);
  });
});

describe("FsArtifactStore round-trip — entities", () => {
  it("round-trips entities deep-equal; preserves absence when entities key is absent", async () => {
    const store = new FsArtifactStore(root);
    const withEntities = fixture({
      v: "blake3-with-entities",
      entities: [
        {
          stmt: "entity",
          name: "Company",
          fields: {
            name: { type: { kind: "string" } },
            stage: { type: { kind: "enum", values: ["lead", "won"] }, default: "lead" },
            owner: { type: { kind: "reference", entity: "User" }, optional: true },
            email: { type: { kind: "string" }, unique: true },
          },
        },
        {
          stmt: "entity",
          name: "User",
          fields: { id: { type: { kind: "string" } } },
        },
      ],
    });
    await store.publish(withEntities);
    const got = await store.get(withEntities.tenantId, withEntities.v);
    expect(got).toEqual(withEntities);
    expect(got.entities).toEqual(withEntities.entities);

    // entity-free artifact still round-trips without an entities key
    const plain = fixture({ v: "blake3-no-entities" });
    await store.publish(plain);
    const plainGot = await store.get(plain.tenantId, plain.v);
    expect("entities" in plainGot).toBe(false);
    expect(plainGot.entities).toBeUndefined();
    expect(plainGot).toEqual(plain);
  });

  it("round-trips the analysis-only canonical project and binds it into image identity", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "src/schema.ts",
          source: 'export const Task = { name: "task", fields: { title: "string" } };\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const canonicalProject: NfProjectEnvelope = {
      files: normalized.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(normalized.files),
    };
    const artifact = fixture({
      v: "canonical-project-witness",
      routes: [],
      canonicalProject,
    });
    const withoutWitness = fixture({ v: artifact.v, routes: [] });
    const store = new FsArtifactStore(root);

    const imageId = await store.publish(artifact);

    expect(await store.get(artifact.tenantId, artifact.v)).toEqual(artifact);
    expect(imageId).not.toBe(await releaseImageIdOfArtifact(withoutWitness));
  });
});

describe("FsArtifactStore", () => {
  // The private `Manifest` is the on-disk shape:
  // a field it omits is silently dropped, and a dropped row reads back as a
  // MISSING projection — indistinguishable from a forged partial artifact at
  // admission. Three distinct states must survive: absent (never derived),
  // empty (derived, nothing declared), and populated.
  it("round-trips the operation catalog and canonical native-data entry", async () => {
    const store = new FsArtifactStore(root);
    const populated = fixture({
      v: "blake3-with-dark-rows",
      serverOperations: [
        {
          capabilityImports: [{ local: "Store", path: ["db"] }],
          declarationId: "b3:echo-decl",
          callableId: "echo",
          operationVersion: "b3:echo-version",
          contract: {
            callableId: "echo",
            version: "b3:echo-version",
            args: { elements: [{ kind: "string" }] },
            result: { kind: "string" },
            meaning: "echo",
            effects: { direct: [], transitive: [] },
            authorization: { narrowing: ["activation", "tenant"] },
            execution: {
              vehicle: "interpreted-rpc-shell",
              meteringPolicy: "tenant-default",
            },
          },
          projection: { kind: "server-function-ref", callableId: "echo" },
        },
      ],
      operationPins: { programId: "program:todo", activationId: "activation:1" },
      nativeSolidDataOperations: nativeEntry("/tasks"),
    });
    const imageId = await store.publish(populated);
    const got = await new FsArtifactStore(root).get(populated.tenantId, populated.v);
    expect(got).toEqual(populated);
    // Named explicitly: a `toEqual` on the whole artifact would still pass if
    // BOTH sides lost the rows, so assert the payload itself survived.
    expect(got.serverOperations).toEqual(populated.serverOperations);
    expect(got.operationPins).toEqual(populated.operationPins);
    expect(got.nativeSolidDataOperations).toEqual(populated.nativeSolidDataOperations);

    const expectedNative = decodeNativeSolidDataOperations(populated.nativeSolidDataOperations);
    expect(decodeNativeSolidDataOperations(got.nativeSolidDataOperations)).toEqual(expectedNative);
    const snapshot = snapshotVersionArtifactForServing(got);
    const view = versionArtifactReadViewForServing(snapshot);
    const detached = view.nativeSolidDataOperations!;
    expect(decodeNativeSolidDataOperations(detached)).toEqual(expectedNative);
    detached.fill(0);
    expect(() => decodeNativeSolidDataOperations(detached)).toThrow();
    expect(decodeNativeSolidDataOperations(view.nativeSolidDataOperations)).toEqual(expectedNative);
    got.nativeSolidDataOperations!.fill(0);
    expect(decodeNativeSolidDataOperations(snapshot.nativeSolidDataOperations)).toEqual(
      expectedNative,
    );

    const pieces = nativeSolidDataOperationsPiecesV1(populated.nativeSolidDataOperations!);
    expect(pieces).toHaveLength(1);
    const piece = pieces[0]!;
    const piecePath = join(
      root,
      populated.tenantId,
      populated.v,
      "images",
      imageId,
      nativeSolidDataOperationsPieceEntryKeyV1(piece.id),
    );
    expect(await readFile(piecePath)).toEqual(Buffer.from(piece.bytes));
    await writeFile(piecePath, "corrupt native module");
    await expect(
      new FsArtifactStore(root).get(populated.tenantId, populated.v),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
    await rm(piecePath);
    await expect(
      new FsArtifactStore(root).get(populated.tenantId, populated.v),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
    // The accepted pointer is retained; refusal never rewrites or regenerates the missing part.
    expect(
      (
        await readFile(join(root, populated.tenantId, populated.v, IMAGE_POINTER_KEY), "utf8")
      ).trim(),
    ).toBe(imageId);

    // An empty canonical entry remains distinct from an absent entry.
    const empty = fixture({
      v: "blake3-derived-empty",
      serverOperations: [],
      nativeSolidDataOperations: nativeEntry(),
    });
    await store.publish(empty);
    const emptyGot = await store.get(empty.tenantId, empty.v);
    expect(emptyGot.serverOperations).toEqual([]);
    expect(decodeNativeSolidDataOperations(emptyGot.nativeSolidDataOperations).queries).toEqual([]);
    expect("serverOperations" in emptyGot).toBe(true);
    expect("nativeSolidDataOperations" in emptyGot).toBe(true);

    // Never derived stays absent — not null, not [].
    const absent = fixture({ v: "blake3-no-dark-rows" });
    await store.publish(absent);
    const absentGot = await store.get(absent.tenantId, absent.v);
    expect("serverOperations" in absentGot).toBe(false);
    expect("operationPins" in absentGot).toBe(false);
    expect("nativeSolidDataOperations" in absentGot).toBe(false);
    expect(absentGot).toEqual(absent);
  });
});

describe("FsArtifactStore UI piece closure", () => {
  it("reopens the exact UI carrier and refuses a missing owner piece", async () => {
    const native = nativeEntry();
    const hash = (text: string) => hashContentBytes(new TextEncoder().encode(text));
    const roster = authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "s",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${(await hash("project")).slice(3)}`,
      },
      rows: [],
    });
    const source = "export default function Page() { return null; }\n";
    const server = {
      entryKey: "uiModules/server.js",
      exportName: "default",
      declarationSlot: "app.tsx#Page",
    };
    const uiArtifact = encodeUiArtifactV1({
      sourceRoster: roster,
      plan: admitUiPlanV1({
        revision: 1,
        sourceRosterId: roster.rosterId,
        compilerInputId: await hash("inputs"),
        nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(native),
        entry: { server, client: null },
        modules: [{ entryKey: server.entryKey, digest: await hash(source), side: "server" }],
        sites: [],
        slots: [],
        regions: [],
        routeIds: ["root"],
        queryUseSiteIds: [],
        renderAuthority: "permissive-node-managed-reads",
        retention: "ineligible",
      }),
      serverModules: { [server.entryKey]: source },
    });
    const artifact = fixture({ nativeSolidDataOperations: native, uiArtifact });
    const imageId = await new FsArtifactStore(root).publish(artifact);
    const imageDir = join(root, artifact.tenantId, artifact.v, "images", imageId);
    expect(new Uint8Array(await readFile(join(imageDir, UI_ARTIFACT_ENTRY_KEY)))).toEqual(
      uiArtifact,
    );
    const loaded = await new FsArtifactStore(root).get(artifact.tenantId, artifact.v);
    expect(loaded.uiArtifact).toEqual(uiArtifact);
    expect(decodeUiArtifactV1(loaded.uiArtifact!)).toEqual(decodeUiArtifactV1(uiArtifact));
    expect(await releaseImageIdOfArtifact(loaded)).toBe(imageId);
    const part = serializeServedArtifactLayout(artifact).find((entry) =>
      entry.key.startsWith(UI_ARTIFACT_PIECE_PREFIX),
    )!;
    await rm(join(imageDir, part.key));
    await expect(
      new FsArtifactStore(root).get(artifact.tenantId, artifact.v),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
  });
});

describe("FsArtifactStore round-trip — preview assets", () => {
  it("round-trips assets; preserves absence when none are present", async () => {
    const store = new FsArtifactStore(root);
    const body = Buffer.from("<!doctype html>", "utf8");
    const contentId = hashCanonicalId("b3:", body);
    const base = fixture();
    const withPreview: VersionArtifact = {
      ...base,
      v: "blake3-with-preview",
      routes: [
        {
          path: "tasks:add",
          handler: DEFAULT_ROUTES[0]!.handler,
          envelope: sig("tasks:add"),
        },
        {
          path: "tasks:list",
          handler: DEFAULT_ROUTES[1]!.handler,
          envelope: sig("tasks:list"),
        },
      ],
      assets: [
        {
          path: "index.html",
          contentType: "text/html",
          bytesBase64: body.toString("base64"),
          contentId,
        },
      ],
    };
    await store.publish(withPreview);
    const got = await store.get(withPreview.tenantId, withPreview.v);
    expect(got).toEqual(withPreview);
    expect(got.assets).toEqual(withPreview.assets);
    const imageId = await store.imageOf(withPreview.tenantId, withPreview.v);
    expect(
      await readFile(
        join(root, withPreview.tenantId, withPreview.v, "images", imageId, "assets", "index.html"),
      ),
    ).toEqual(body);
    // nfProto remains a plain Uint8Array, byte-identical (not re-encoded)
    expect(got.nfProto).toBeInstanceOf(Uint8Array);
    expect(Array.from(got.nfProto)).toEqual(Array.from(withPreview.nfProto));

    // assets-free artifact still round-trips without an assets key
    const plain = fixture({ v: "blake3-no-assets" });
    await store.publish(plain);
    const plainGot = await store.get(plain.tenantId, plain.v);
    expect("assets" in plainGot).toBe(false);
    expect(plainGot).toEqual(plain);
  });
});

describe("FsArtifactStore process-scoped root", () => {
  it("publishes and activates without fsync and reads back the same image", async () => {
    const probe = await open(join(root, "probe"), "w");
    const handle = Object.getPrototypeOf(probe) as { sync(): Promise<void> };
    await probe.close();
    const sync = vi.spyOn(handle, "sync");
    try {
      const store = new FsArtifactStore(root, { durable: false });
      const a = fixture();
      await store.publish(a);
      await store.setActive(a.tenantId, a.v);
      expect(sync).not.toHaveBeenCalled();
      expect(await new FsArtifactStore(root).get(a.tenantId, a.v)).toEqual(a);
      expect(await store.getActive(a.tenantId)).toBe(a.v);

      await new FsArtifactStore(root).publish(fixture({ v: "v2" }));
      expect(sync).toHaveBeenCalled();
    } finally {
      sync.mockRestore();
    }
  });
});

describe("FsArtifactStore ACTIVE pointer", () => {
  it("getActive is null before any setActive", async () => {
    const store = new FsArtifactStore(root);
    await store.publish(fixture());
    expect(await store.getActive("tenant-a")).toBeNull();
  });

  it("flips atomically via tmp+rename — no partial ACTIVE file mid-flip", async () => {
    const store = new FsArtifactStore(root);
    await store.publish(fixture({ v: "v1" }));
    await store.publish(fixture({ v: "v2" }));
    await store.setActive("tenant-a", "v1");
    await store.setActive("tenant-a", "v2");
    // The final read is exactly one of the written values, never a truncated blend.
    expect(await store.getActive("tenant-a")).toBe("v2");
    // No leftover temp files in the tenant dir.
    const entries = await readdir(join(root, "tenant-a"));
    expect(entries.some((e) => e.includes(".tmp"))).toBe(false);
  });
});

describe("FsArtifactStore unknown version", () => {
  it("get() of an unknown v throws coded KST_VERSION_NOT_FOUND (system fault)", async () => {
    const store = new FsArtifactStore(root);
    await store.publish(fixture());
    await expect(store.get("tenant-a", "does-not-exist")).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
      fault: "system",
    });
  });

  it("get() of an unknown tenant throws coded KST_VERSION_NOT_FOUND", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.get("no-such-tenant", "v1")).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
      fault: "system",
    });
  });

  it("KST_VERSION_NOT_FOUND error message names the version", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.get("tenant-a", "ghost-v")).rejects.toThrow(/ghost-v/);
  });
});

describe("FsArtifactStore path-segment guard (defense-in-depth)", () => {
  it("refuses decoded traversal and incomplete server-module projections", async () => {
    const store = new FsArtifactStore(root);
    await expect(
      store.publish(
        fixture({
          serverModules: { "app/%2E%2E/escape.js": "export {};" },
          serverPackages: [],
          serverTableEntities: {},
        }),
      ),
    ).rejects.toThrow(/decoded segment escapes/);
    await expect(
      store.publish(
        fixture({
          serverModules: { "app/main.js": "export {};" },
        }),
      ),
    ).rejects.toThrow(
      /serverModules, serverPackages, serverTableEntities, and serverCollectionFacts/,
    );
    await expect(
      store.publish(
        fixture({
          routes: [
            {
              path: "missing",
              handler: {
                kind: "module",
                module: "app/missing.js",
                export: "missing",
                id: "nf:decl:missing@module-id",
              },
              envelope: sig("missing"),
            },
          ],
          residue: [],
          serverModules: {},
          serverPackages: [],
          serverTableEntities: {},
        }),
      ),
    ).rejects.toThrow(/names missing server module/);
  });

  it("get with a v containing '..' throws before touching the fs", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.get("tenant-a", "../../x")).rejects.toThrow(/invalid v/);
  });

  it("setActive with a tenantId containing '..' throws", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.setActive("..sneaky..", "v1")).rejects.toThrow(/invalid tenantId/);
    await expect(store.setActive("../tenant", "v1")).rejects.toThrow(/invalid tenantId/);
  });

  it("getActive with a path-separator or empty tenantId throws", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.getActive("a/b")).rejects.toThrow(/invalid tenantId/);
    await expect(store.getActive("a\\b")).rejects.toThrow(/invalid tenantId/);
    await expect(store.getActive("")).rejects.toThrow(/invalid tenantId/);
  });
});

describe("FsArtifactStore layout", () => {
  it("tolerates a pre-existing directory (mkdir recursive)", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    await writeFile(join(root, "stray"), "x");
    await store.publish(a);
    expect(await store.getActive("tenant-a")).toBeNull();
  });
});

describe("FsArtifactStore served images (ReleaseImageId)", () => {
  it("commits the exact lane executor environment ABI into native module identity", async () => {
    const native = fixture({
      emitterAbi: TEST_EMITTER_ABI,
      residue: [],
      routes: [
        {
          path: "run",
          handler: { kind: "module", module: "app/main.js", export: "run", id: "run" },
          envelope: sig("run"),
        },
      ],
      serverModules: { "app/main.js": "export const run = () => 1;\n" },
      serverPackages: [],
      serverTableEntities: {},
    });
    const nativeManifest = await releaseImageManifestOf(native);

    expect(nativeManifest.abi.emitter).toBe(TEST_EMITTER_ABI);
    expect(nativeManifest.abi.loader).toBe(MODULE_EXECUTOR_ENVIRONMENT_ABI);
    expect(await releaseImageIdOf(nativeManifest)).toBe(await releaseImageIdOfArtifact(native));
    expect(
      await releaseImageIdOf({
        ...nativeManifest,
        abi: { ...nativeManifest.abi, loader: `${MODULE_EXECUTOR_ENVIRONMENT_ABI}:changed` },
      }),
    ).not.toBe(await releaseImageIdOfArtifact(native));
    expect(
      await releaseImageIdOf({
        ...nativeManifest,
        abi: { ...nativeManifest.abi, emitter: `${TEST_EMITTER_ABI}:changed` },
      }),
    ).not.toBe(await releaseImageIdOfArtifact(native));
  });

  it("publishes against an explicitly selected runtime environment ABI", async () => {
    const targetAbi = `${MODULE_EXECUTOR_ENVIRONMENT_ABI};target=runtime-image`;
    const targetStore = new FsArtifactStore(root, {
      moduleExecutorEnvironmentAbi: targetAbi,
    });
    const artifact = fixture();

    const id = await targetStore.publish(artifact);
    const imageDir = join(root, artifact.tenantId, artifact.v, "images", id);
    const record = JSON.parse(await readFile(join(imageDir, IMAGE_RECORD_KEY), "utf8")) as {
      manifest: { abi: { loader: string } };
    };

    expect(record.manifest.abi.loader).toBe(targetAbi);
    await expect(targetStore.get(artifact.tenantId, artifact.v)).resolves.toEqual(artifact);
    await expect(
      new FsArtifactStore(root).get(artifact.tenantId, artifact.v),
    ).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      params: { reason: "record-mismatch" },
    });
  });

  it("publish returns the ReleaseImageId, writes images/<id>/ with image.json, and points IMAGE at it", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    expect(id).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(id).toBe(await releaseImageIdOfArtifact(a));
    const imageDir = join(root, a.tenantId, a.v, "images", id);
    const record = JSON.parse(await readFile(join(imageDir, IMAGE_RECORD_KEY), "utf8")) as {
      releaseImageId: string;
    };
    expect(record.releaseImageId).toBe(id);
    expect((await readFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), "utf8")).trim()).toBe(
      id,
    );
    expect((await readdir(imageDir)).sort()).toEqual(
      ["image.json", "manifest-parts", "nf.bin", "routes.json", "serverModules"].sort(),
    );
  });

  it("republishing identical bytes is idempotent: same id, no mtime changes under images/<id>/, IMAGE unchanged", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    const imageDir = join(root, a.tenantId, a.v, "images", id);
    const files = [
      join(imageDir, "routes.json"),
      join(imageDir, "nf.bin"),
      join(imageDir, IMAGE_RECORD_KEY),
    ];
    const past = new Date("2020-01-01T00:00:00Z");
    for (const file of files) await utimes(file, past, past);
    const before = await Promise.all(files.map(async (file) => (await stat(file)).mtimeMs));
    expect(await store.publish(a)).toBe(id);
    const after = await Promise.all(files.map(async (file) => (await stat(file)).mtimeMs));
    expect(after).toEqual(before);
    expect((await readFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), "utf8")).trim()).toBe(
      id,
    );
  });

  it("imageOf returns the pointed id; equals releaseImageIdOfArtifact(get(...))", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    expect(await store.imageOf(a.tenantId, a.v)).toBe(id);
    expect(await store.imageOf(a.tenantId, a.v)).toBe(
      (await readFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), "utf8")).trim(),
    );
    expect(await store.imageOf(a.tenantId, a.v)).toBe(
      await releaseImageIdOfArtifact(await store.get(a.tenantId, a.v)),
    );
  });

  it("imageOf returns the verified IMAGE pointer and does not re-derive via releaseImageIdOfArtifact", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    const spy = vi
      .spyOn(artifactImage, "releaseImageIdOfArtifact")
      .mockRejectedValue(new Error("must not re-derive"));
    try {
      expect(await store.imageOf(a.tenantId, a.v)).toBe(id);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("get refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE record-mismatch when image.json disagrees with the bytes", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    const recordPath = join(root, a.tenantId, a.v, "images", id, IMAGE_RECORD_KEY);
    const rec = JSON.parse(await readFile(recordPath, "utf8")) as {
      releaseImageId: string;
      manifest: unknown;
    };
    rec.releaseImageId = "b3:" + "e".repeat(CANONICAL_DIGEST_HEX_LENGTH);
    await writeFile(recordPath, JSON.stringify(rec));
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch" },
    });
  });

  it("get refuses a self-consistent record carrying a stale native executor ABI", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture({
      residue: [],
      serverModules: { "app/main.js": "export const run = () => 1;\n" },
      serverPackages: [],
      serverTableEntities: {},
    });
    const entries = serializeServedArtifactLayout(a);
    const current = await releaseImageManifestOf(a, entries);
    const stale = { ...current, abi: { ...current.abi, loader: "module-executor/old" } };
    const staleId = await releaseImageIdOf(stale);
    const imageDir = join(root, a.tenantId, a.v, "images", staleId);
    for (const entry of entries) {
      const path = join(imageDir, entry.key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, entry.bytes);
    }
    await writeFile(
      join(imageDir, IMAGE_RECORD_KEY),
      JSON.stringify({ releaseImageId: staleId, manifest: stale }),
    );
    await writeFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), staleId);

    await expect(store.getImage(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch" },
    });
  });

  it("get refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE record-mismatch when IMAGE names a directory whose bytes recompute to another id", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    await writeFile(
      join(root, a.tenantId, a.v, "images", id, "nf.bin"),
      new Uint8Array([99, 98, 97]),
    );
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch", pointed: id },
    });
  });

  it("publish refuses KST_SERVED_IMAGE_IDENTITY_MISMATCH when images/<id>/ exists but its bytes do not recompute to <id> (planted tamper)", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    await writeFile(
      join(root, a.tenantId, a.v, "images", id, "nf.bin"),
      new Uint8Array([99, 98, 97]),
    );
    await expect(store.publish(a)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
      fault: "system",
      params: { imageId: id },
    });
    // The refusal returns after its other writes settle, leaving no write in progress.
    const names = await readdir(join(root, a.tenantId, a.v, "images", id), { recursive: true });
    expect(names.filter((name) => name.includes(".karst-"))).toEqual([]);
    expect((await readFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), "utf8")).trim()).toBe(
      id,
    );
  });

  it("publish of an artifact with empty emitterAbi refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE identity-inputs-missing", async () => {
    const store = new FsArtifactStore(root);
    await expect(store.publish(fixture({ emitterAbi: "" }))).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "identity-inputs-missing" },
    });
    await expect(readdir(root)).resolves.toEqual([]);
  });

  it("a leftover empty <v>/ directory is absent: publish succeeds into it, get before that refuses as unknown v (existing behaviour, KST_VERSION_NOT_FOUND path)", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    await mkdir(join(root, a.tenantId, a.v), { recursive: true });
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
      fault: "system",
    });
    const id = await store.publish(a);
    expect(id).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    await expect(store.get(a.tenantId, a.v)).resolves.toEqual(a);
  });

  it("a foreign in-progress image temp stays invisible and is never reaped by another publisher", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const crashed = join(
      root,
      a.tenantId,
      a.v,
      "images",
      `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.tmp-x`,
    );
    await mkdir(crashed, { recursive: true });
    await writeFile(join(crashed, "routes.json"), "torn");
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
      fault: "system",
    });
    const id = await store.publish(a);
    expect(await store.get(a.tenantId, a.v)).toEqual(a);
    expect((await readFile(join(root, a.tenantId, a.v, IMAGE_POINTER_KEY), "utf8")).trim()).toBe(
      id,
    );
    expect(await readFile(join(crashed, "routes.json"), "utf8")).toBe("torn");
  });

  it("a same-image no-replace link loser never deletes the winner's conflicting bytes", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await releaseImageIdOfArtifact(a);
    fsControl.installCollisionBeforeLink = true;

    await expect(store.publish(a)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
    });
    expect(fsControl.installCollisionBeforeLink).toBe(false);
    expect(
      await readFile(join(root, a.tenantId, a.v, "images", id, "routes.json"), "utf8"),
    ).toContain(a.tenantId);
  });

  it("refuses a self-consistent image copied under a different logical version directory", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture({ v: "v2" });
    await store.publish(a);
    await cp(join(root, a.tenantId, "v2"), join(root, a.tenantId, "v1"), { recursive: true });

    await expect(store.get(a.tenantId, "v1")).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      params: { reason: "record-mismatch", artifactVersion: "v2" },
    });
  });

  it("IMAGE naming an image directory that is not on disk refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE, not a bare ENOENT", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    await rm(join(root, a.tenantId, a.v, "images", id), { recursive: true, force: true });
    await expect(store.get(a.tenantId, a.v)).rejects.toBeInstanceOf(ArtifactImageError);
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch", pointed: id },
    });
  });

  it("IMAGE present but image.json missing refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE, not a bare ENOENT", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await store.publish(a);
    await rm(join(root, a.tenantId, a.v, "images", id, IMAGE_RECORD_KEY));
    await expect(store.get(a.tenantId, a.v)).rejects.toBeInstanceOf(ArtifactImageError);
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
    });
  });
});

describe("FsArtifactStore fail-closed image layout", () => {
  async function published(overrides: Partial<VersionArtifact> = {}) {
    const store = new FsArtifactStore(root);
    const a = fixture(overrides);
    const id = await store.publish(a);
    const imageDir = join(root, a.tenantId, a.v, "images", id);
    const pointer = join(root, a.tenantId, a.v, IMAGE_POINTER_KEY);
    return { store, a, id, imageDir, pointer };
  }

  it("publish of custom-emitter/probe round-trips that exact string", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture({ emitterAbi: "custom-emitter/probe" });
    const id = await store.publish(a);
    const got = await store.get(a.tenantId, a.v);
    expect(got.emitterAbi).toBe("custom-emitter/probe");
    expect(got).toEqual(a);
    const routes = JSON.parse(
      await readFile(join(root, a.tenantId, a.v, "images", id, "routes.json"), "utf8"),
    ) as { emitterAbi: string };
    const rec = JSON.parse(
      await readFile(join(root, a.tenantId, a.v, "images", id, IMAGE_RECORD_KEY), "utf8"),
    ) as { manifest: { abi: { emitter: string } } };
    expect(routes.emitterAbi).toBe("custom-emitter/probe");
    expect(rec.manifest.abi.emitter).toBe("custom-emitter/probe");
  });

  it.each([
    { name: "image.json = null", file: IMAGE_RECORD_KEY, body: "null" },
    { name: "image.json truncated", file: IMAGE_RECORD_KEY, body: "{" },
    { name: "image.json = number", file: IMAGE_RECORD_KEY, body: "1" },
    { name: "routes.json = not-json", file: "routes.json", body: "not-json" },
    { name: "routes.json = []", file: "routes.json", body: "[]" },
  ] as const)(
    "get refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE when $name; IMAGE and dir stay",
    async ({ file, body }) => {
      const { store, a, id, imageDir, pointer } = await published();
      await writeFile(join(imageDir, file), body);
      await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
        code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
        fault: "system",
      });
      expect((await readFile(pointer, "utf8")).trim()).toBe(id);
      expect((await readdir(join(root, a.tenantId, a.v, "images"))).sort()).toEqual([id]);
    },
  );

  it("get refuses KST_SERVED_IMAGE_IDENTITY_UNREADABLE when image.json is missing abi", async () => {
    const { store, a, id, imageDir, pointer } = await published();
    const rec = JSON.parse(await readFile(join(imageDir, IMAGE_RECORD_KEY), "utf8")) as {
      releaseImageId: string;
      manifest: { abi?: unknown };
    };
    delete rec.manifest.abi;
    await writeFile(join(imageDir, IMAGE_RECORD_KEY), JSON.stringify(rec));
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
    });
    expect((await readFile(pointer, "utf8")).trim()).toBe(id);
  });

  it.each([
    { name: "image.json = null", file: IMAGE_RECORD_KEY, body: "null" },
    { name: "image.json truncated", file: IMAGE_RECORD_KEY, body: "{" },
    { name: "image.json = number", file: IMAGE_RECORD_KEY, body: "1" },
    { name: "routes.json = not-json", file: "routes.json", body: "not-json" },
    { name: "routes.json = []", file: "routes.json", body: "[]" },
  ] as const)(
    "publish refuses KST_SERVED_IMAGE_IDENTITY_MISMATCH when $name on existing dest; IMAGE unflipped",
    async ({ file, body }) => {
      const { store, a, id, imageDir, pointer } = await published();
      await writeFile(join(imageDir, file), body);
      await expect(store.publish(a)).rejects.toMatchObject({
        code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
        fault: "system",
        params: { imageId: id },
      });
      expect((await readFile(pointer, "utf8")).trim()).toBe(id);
      expect((await readdir(join(root, a.tenantId, a.v, "images"))).sort()).toEqual([id]);
    },
  );

  it("publish refuses KST_SERVED_IMAGE_IDENTITY_MISMATCH when existing dest image.json is missing abi; IMAGE unflipped", async () => {
    const { store, a, id, imageDir, pointer } = await published();
    const rec = JSON.parse(await readFile(join(imageDir, IMAGE_RECORD_KEY), "utf8")) as {
      releaseImageId: string;
      manifest: { abi?: unknown };
    };
    delete rec.manifest.abi;
    await writeFile(join(imageDir, IMAGE_RECORD_KEY), JSON.stringify(rec));
    await expect(store.publish(a)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
      fault: "system",
      params: { imageId: id },
    });
    expect((await readFile(pointer, "utf8")).trim()).toBe(id);
  });

  it("finishes an interrupted image using immutable missing-file installation without replacing its directory", async () => {
    const store = new FsArtifactStore(root);
    const a = fixture();
    const id = await releaseImageIdOfArtifact(a);
    const dest = join(root, a.tenantId, a.v, "images", id);
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "nf.bin"), a.nfProto);
    const directoryBefore = await stat(dest);
    const fileBefore = await stat(join(dest, "nf.bin"));
    await expect(store.publish(a)).resolves.toBe(id);
    expect((await stat(dest)).ino).toBe(directoryBefore.ino);
    expect((await stat(join(dest, "nf.bin"))).ino).toBe(fileBefore.ino);
    await expect(store.get(a.tenantId, a.v)).resolves.toEqual(a);
  });

  it("empty and whitespace IMAGE refuse KST_SERVED_IMAGE_IDENTITY_UNREADABLE, not a bare throw", async () => {
    const { store, a, pointer } = await published();
    await writeFile(pointer, "   \n");
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch" },
    });
    await writeFile(pointer, "");
    await expect(store.get(a.tenantId, a.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch" },
    });
  });

  it("idempotent republish does not rewrite IMAGE when the pointer already names this id", async () => {
    const { store, a, id, pointer } = await published();
    const past = new Date("2020-01-01T00:00:00Z");
    await utimes(pointer, past, past);
    const before = (await stat(pointer)).mtimeMs;
    expect(await store.publish(a)).toBe(id);
    expect((await stat(pointer)).mtimeMs).toBe(before);
    expect((await readFile(pointer, "utf8")).trim()).toBe(id);
  });

  it("publish of an unpaired surrogate in emitterAbi refuses KST_SERVED_IMAGE_IDENTITY_MISMATCH and writes nothing", async () => {
    const store = new FsArtifactStore(root);
    await expect(
      store.publish(fixture({ emitterAbi: `x${String.fromCharCode(0xd800)}y` })),
    ).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
      params: { reason: "manifest-shape" },
    });
    await expect(readdir(root)).resolves.toEqual([]);
  });
});

describe("FsArtifactStore client-module image entries", () => {
  function clientAsset(path: string, bytes: Uint8Array): AssetEntry {
    return {
      path,
      contentType: "text/javascript",
      bytesBase64: Buffer.from(bytes).toString("base64"),
      contentId: hashCanonicalId("b3:", bytes),
    };
  }

  async function emitted(source: string): Promise<{
    bytes: Uint8Array;
    hash: string;
    url: string;
    map: Uint8Array;
    entry: AssetEntry;
  }> {
    const bytes = new TextEncoder().encode(source);
    const hash = await hashContentBytes(bytes);
    const path = clientModuleUrl(hash).slice(1);
    return { bytes, hash, url: `/${path}`, map: new Uint8Array(), entry: clientAsset(path, bytes) };
  }

  it("ReleaseImageId changes when client module bytes change and not when only serving order does", async () => {
    const a = await emitted("export const a = 1;\n");
    const b = await emitted("export const b = 2;\n");
    const aNext = await emitted("export const a = 3;\n");
    const first = fixture({ assets: [a.entry, b.entry] });
    const swapped = fixture({ assets: [b.entry, a.entry] });
    const changed = fixture({ assets: [aNext.entry, b.entry] });

    expect(serializeServedArtifactLayout(first)).toEqual(serializeServedArtifactLayout(swapped));
    const firstId = await releaseImageIdOfArtifact(first);
    expect(firstId).toBe(await releaseImageIdOfArtifact(swapped));
    expect(await releaseImageIdOfArtifact(changed)).not.toBe(firstId);

    const store = new FsArtifactStore(root);
    expect(await store.publish(first)).toBe(firstId);
    expect(await store.publish(swapped)).toBe(firstId);
    const stored = JSON.parse(
      new TextDecoder().decode(
        serializeServedArtifactLayout(first).find(({ key }) => key === "routes.json")!.bytes,
      ),
    ) as { assets: Pick<AssetEntry, "path" | "contentType" | "contentId">[] };
    expect(stored.assets).toEqual(
      [a.entry, b.entry].map(({ path, contentType, contentId }) => ({
        path,
        contentType,
        contentId,
      })),
    );
    expect((await store.get(first.tenantId, first.v)).assets).toEqual([a.entry, b.entry]);
    const imageDir = join(root, first.tenantId, first.v, "images", firstId);
    expect(await readFile(join(imageDir, "assets", a.entry.path))).toEqual(Buffer.from(a.bytes));
    await writeFile(join(imageDir, "assets", a.entry.path), "changed");
    await expect(store.get(first.tenantId, first.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
    });
  });

  it("binds the canonical native-data entry into ReleaseImageId", async () => {
    const absent = fixture();
    const present = fixture({ nativeSolidDataOperations: nativeEntry("/tasks") });
    const changedPins = fixture({
      nativeSolidDataOperations: nativeEntry("/changed"),
    });
    const absentId = await releaseImageIdOfArtifact(absent);
    const presentId = await releaseImageIdOfArtifact(present);
    expect(presentId).not.toBe(absentId);
    expect(await releaseImageIdOfArtifact(changedPins)).not.toBe(presentId);
  });

  it("ReleaseImageId of a mixed artifact erases client/html interleaving (sort-all deferred)", async () => {
    const client = await emitted("export const mixed = 1;\n");
    const html: AssetEntry = {
      path: "index.html",
      contentType: "text/html",
      bytesBase64: Buffer.from("<html>shell</html>").toString("base64"),
      contentId: hashCanonicalId("b3:", Buffer.from("<html>shell</html>")),
    };
    const htmlThenClient = fixture({ assets: [html, client.entry] });
    const clientThenHtml = fixture({ assets: [client.entry, html] });
    expect(serializeServedArtifactLayout(htmlThenClient)).toEqual(
      serializeServedArtifactLayout(clientThenHtml),
    );
    expect(await releaseImageIdOfArtifact(htmlThenClient)).toBe(
      await releaseImageIdOfArtifact(clientThenHtml),
    );
    const stored = JSON.parse(
      new TextDecoder().decode(
        serializeServedArtifactLayout(clientThenHtml).find(({ key }) => key === "routes.json")!
          .bytes,
      ),
    ) as { assets: AssetEntry[] };
    expect(stored.assets.map((e) => e.path)).toEqual(["index.html", client.entry.path]);
    expect(SERVED_ARTIFACT_LAYOUT_ABI).toBe("served-artifact-layout/21");
  });
});

describe("FsArtifactStore server partitions", () => {
  it("the dependency identity of linked server packages is part of ReleaseImageId and survives the store", async () => {
    // Same server modules and package names over another installed tree (octokit@1 -> @2) are
    // another image, so no executor reuses the old image's links.
    const linked = (serverPackageIdentity: string) =>
      fixture({
        ...DEFAULT_SERVER_PROJECTION,
        serverPackages: ["octokit"],
        serverPackageIdentity,
        serverCollectionFacts: projectShape([]).collectionFacts,
      });
    const first = linked(`b3:${"1".repeat(64)}`);
    const second = linked(`b3:${"2".repeat(64)}`);
    expect(await releaseImageIdOfArtifact(first)).not.toBe(await releaseImageIdOfArtifact(second));
    const store = new FsArtifactStore(root);
    await store.publish(second);
    expect(await store.get(second.tenantId, second.v)).toEqual(second);
    // The identity is present exactly when packages are linked.
    expect(() =>
      serializeServedArtifactLayout({
        ...fixture(),
        serverPackageIdentity: first.serverPackageIdentity,
      }),
    ).toThrow(/serverPackageIdentity/u);
    const { serverPackageIdentity: _identity, ...unnamed } = first;
    expect(() => serializeServedArtifactLayout(unnamed)).toThrow(/serverPackageIdentity/u);
  });

  it("changing the interpreter ABI or Worker loader ABI changes ReleaseImageId", async () => {
    const artifact = fixture();
    const manifest = await releaseImageManifestOf(artifact);
    const imageId = await releaseImageIdOfArtifact(artifact);
    expect(manifest.abi.loader).toBe(MODULE_EXECUTOR_ENVIRONMENT_ABI);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("module-executor-environment/2");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`interpreter=${INTERPRETER_ABI}`);
    expect(
      await releaseImageIdOf({
        ...manifest,
        abi: {
          ...manifest.abi,
          loader: manifest.abi.loader.replace(INTERPRETER_ABI, "interpreter/0"),
        },
      }),
    ).not.toBe(imageId);
    expect(
      await releaseImageIdOf({
        ...manifest,
        abi: {
          ...manifest.abi,
          loader: manifest.abi.loader.replace(
            "module-executor-environment/2",
            "module-executor-environment/1",
          ),
        },
      }),
    ).not.toBe(imageId);
  });

  it("refuses a self-consistent stored image whose routes.json carries an interpreted route", async () => {
    // Interpreted routes are rows of the server NF record the image names; a stored
    // `nf` row is never served, even when the image identity recomputes.
    async function plant(artifact: VersionArtifact): Promise<void> {
      const entries = serializeServedArtifactLayout(artifact);
      const manifest = await releaseImageManifestOf(artifact, entries);
      const id = await releaseImageIdOf(manifest);
      const imageDir = join(root, artifact.tenantId, artifact.v, "images", id);
      for (const entry of entries) {
        const path = join(imageDir, entry.key);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, entry.bytes);
      }
      await writeFile(
        join(imageDir, IMAGE_RECORD_KEY),
        JSON.stringify({ releaseImageId: id, manifest }),
      );
      await writeFile(join(root, artifact.tenantId, artifact.v, IMAGE_POINTER_KEY), id);
    }
    const store = new FsArtifactStore(root);
    const control = fixture({ v: "module-only" });
    await plant(control);
    await expect(store.get(control.tenantId, control.v)).resolves.toEqual(control);

    const interpreted = fixture({
      v: "interpreted-row",
      routes: [
        {
          path: "tasks:add",
          handler: {
            kind: "nf",
            partitionId: "nf",
            entryId: "add",
            id: "nf:decl:add@module-id",
          },
          envelope: sig("tasks:add"),
        },
      ],
    });
    await plant(interpreted);
    await expect(store.get(interpreted.tenantId, interpreted.v)).rejects.toMatchObject({
      code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
      fault: "system",
      params: { reason: "record-mismatch" },
    });
  });
});
